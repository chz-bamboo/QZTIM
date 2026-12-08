'use strict';

/**
 * 协议与存储回环自测（纯 Node，不需要 Electron / 图形界面）
 * 覆盖：包编解码、GBK/UTF-8、广播扩展、消息与附件解析、
 *       真实 UDP 上线发现、真实 TCP 文件传输、SQLite 持久化、配置读写
 * 运行：npm run selftest
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const net = require('net');
const dgram = require('dgram');
const { EventEmitter } = require('events');

const { choosePorts } = require('../electron/core');
const { AVATARS } = require('../electron/assets/avatars');
const { CMD, OPT, EXT_TAG } = require('../electron/protocol/constants');
const { buildPacket, parsePacket, fixMisreadUtf8 } = require('../electron/protocol/packet');
const iconv = require('iconv-lite');
const { Discovery, parsePeerExtra } = require('../electron/protocol/discovery');
const { Messenger, parseFileEntry, formatFileEntry, groupSegment, parseGroupSegment } = require('../electron/protocol/messenger');
const { FileTransfer } = require('../electron/protocol/filetransfer');
const { Blowfish, encryptCBC, decryptCBC } = require('../electron/protocol/blowfish');
const FG = require('../electron/protocol/feiqgroup');
const { Store } = require('../electron/store/db');
const { loadConfig, saveConfig } = require('../electron/store/config');
const {
  DEFAULT_HOTKEY, normalizeHotkey, validateHotkey, toAccelerator,
} = require('../electron/hotkey');
const i18n = require('../electron/i18n');

const results = [];
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`${label} 超时`)), ms)),
  ]);
}
async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`  FAIL  ${name} :: ${err.message}`);
  }
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qztim-selftest-'));
  let dA, dB, ftA, ftB, dCompat, sender, blocker;
  const stores = [];

  console.log('\n群智讯 QZTIM 协议与存储自测\n');

  await test('语言包：目录自动发现、键集合一致、占位符替换与缺键回退', () => {
    const list = i18n.list();
    assert.ok(list.some((l) => l.code === 'zh-CN'));
    assert.ok(list.some((l) => l.code === 'en-US'));
    const zh = i18n.load('zh-CN');
    const en = i18n.load('en-US');
    assert.ok(zh && en);
    const zhKeys = Object.keys(zh).sort();
    assert.deepStrictEqual(Object.keys(en).sort(), zhKeys, '中英语言包键集合必须完全一致');
    const noHan = zhKeys.filter((k) => !k.startsWith('meta.') && !/[\u4e00-\u9fa5]/.test(zh[k]));
    assert.ok(noHan.length <= 1, `中文包不应有大量无中文文案：${noHan.join(', ')}`);
    assert.strictEqual(i18n.t('zh-CN', 'group.joinedToast', { id: '332464220' }), '已加入兼容群 332464220');
    assert.strictEqual(i18n.t('en-US', 'group.joinedToast', { id: '332464220' }), 'Joined compatible group 332464220');
    assert.strictEqual(i18n.t('en-US', 'not.a.key'), 'not.a.key');
    assert.strictEqual(i18n.t('not-a-locale', 'app.title'), zh['app.title'], '未知语言回退到默认语言');
  });

  await test('界面文案无硬编码品牌词与旧品牌名', () => {
    const files = [
      'renderer/index.html', 'renderer/js/app.js', 'renderer/js/i18n.js',
      'electron/main.js', 'electron/core.js', 'electron/store/config.js',
      'electron/store/db.js', 'package.json',
    ];
    for (const rel of files) {
      const text = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
      assert.ok(!/\u98de\u79cb|\u9f50\u8baf/.test(text), `${rel} 不应出现旧品牌词`);
    }
    const zhText = fs.readFileSync(path.join(__dirname, '..', 'electron/i18n/locales/zh-CN.json'), 'utf8');
    assert.ok(!/\u98de\u79cb|\u9f50\u8baf/.test(zhText), '可见文案不应出现旧品牌词');
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    assert.ok(pkg.description.includes('群智讯 QZTIM'));
  });

  await test('全局快捷键规范化与别名', () => {
    assert.strictEqual(DEFAULT_HOTKEY, 'Ctrl+Alt+Q');
    assert.strictEqual(normalizeHotkey('ctrl+alt+k'), 'Ctrl+Alt+K');
    assert.strictEqual(normalizeHotkey('Alt+Ctrl+F5'), 'Ctrl+Alt+F5');
    assert.strictEqual(normalizeHotkey('Ctrl+Shift+Space'), 'Ctrl+Shift+Space');
    assert.strictEqual(normalizeHotkey('CommandOrControl+Alt+Q'), 'Ctrl+Alt+Q');
    assert.strictEqual(normalizeHotkey('Ctrl+Alt'), null);
    assert.strictEqual(normalizeHotkey('A'), null);
  });

  await test('全局快捷键校验与 accelerator 转换', () => {
    const ok = validateHotkey('Ctrl+Alt+K');
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.value, 'Ctrl+Alt+K');
    assert.strictEqual(validateHotkey('Q').ok, false);
    assert.strictEqual(validateHotkey('Ctrl+').ok, false);
    assert.strictEqual(toAccelerator('Ctrl+Alt+K'), 'CommandOrControl+Alt+K');
    assert.strictEqual(toAccelerator('Ctrl+Alt+Space'), 'CommandOrControl+Alt+Space');
    assert.strictEqual(toAccelerator('Meta+Shift+F1'), 'Shift+Command+F1');
  });

  await test('自定义快捷键写入 config.json 后可重新读出', () => {
    const dir = path.join(tmp, 'hotkey');
    const c = loadConfig(dir);
    saveConfig({ ...c, hotkey: 'Ctrl+Alt+K' });
    assert.strictEqual(loadConfig(dir).hotkey, 'Ctrl+Alt+K');
  });

  await test('群消息私有扩展段编解码', () => {
    const g = {
      id: 'g1', name: '研发组', sender: '张三', senderId: 'zhangsan@pc',
      members: [{ id: 'lisi@pc', name: '李四' }],
    };
    const seg = groupSegment(g);
    assert.ok(seg.startsWith('QZTG1:'));
    const parsed = parseGroupSegment(seg);
    assert.strictEqual(parsed.id, 'g1');
    assert.strictEqual(parsed.name, '研发组');
    assert.strictEqual(parsed.members[0].name, '李四');
    assert.strictEqual(parseGroupSegment('普通文本'), null);
  });

  await test('收到群消息时解析出群信息与发送者', () => {
    const fakeDiscovery = new EventEmitter();
    fakeDiscovery.unicast = () => {};
    const m = new Messenger(fakeDiscovery, { encoding: 'gbk', port: 2425 });
    let got = null;
    m.on('message', (msg) => { got = msg; });
    const g = { id: 'g9', name: '测试群', sender: '王五', senderId: 'wangwu@pc', members: [] };
    const buf = buildPacket({
      user: 'wangwu', host: 'pc', cmd: CMD.SENDMSG,
      extra: `群里的消息\0${groupSegment(g)}`, encoding: 'gbk',
    });
    m.handlePacket(parsePacket(buf, 'gbk'),
      { address: '127.0.0.1', port: 2425 },
      { id: 'wangwu@pc', ip: '127.0.0.1', port: 2425, nickname: '王五' });
    assert.ok(got, '未触发 message 事件');
    assert.strictEqual(got.text, '群里的消息');
    assert.strictEqual(got.group.id, 'g9');
    assert.strictEqual(got.group.name, '测试群');
    assert.strictEqual(got.group.sender, '王五');
  });

  await test('群组存储：创建 / 成员 / 改名 / 解散', async () => {
    const dir = path.join(tmp, 'groups');
    const s = new Store();
    await s.init(dir);
    const g = s.createGroup({
      id: 'g1', name: '研发组', owner: 'u@h',
      members: [{ id: 'u@h', name: '我' }, { id: 'a@h', name: '甲' }],
    });
    assert.strictEqual(g.name, '研发组');
    assert.strictEqual(s.listGroupMembers('g1').length, 2);
    assert.strictEqual(s.listGroups()[0].legacy_count, 2);
    assert.strictEqual(s.isGroupPeerId('grp:g1'), true);
    assert.strictEqual(s.groupIdOf('grp:g1'), 'g1');

    s.insertMessage({ peerId: 'grp:g1', direction: 0, type: 'text', content: '群消息', sender: '甲', at: Date.now() });
    const conv = s.listConversations().find((c) => c.peer_id === 'grp:g1');
    assert.strictEqual(conv.nickname, '研发组');
    assert.strictEqual(Number(conv.is_group), 1);
    assert.strictEqual(s.listMessages('grp:g1')[0].sender, '甲');

    s.updateGroup('g1', { name: '研发二组' });
    assert.strictEqual(s.getGroup('g1').name, '研发二组');

    s.deleteGroup('g1');
    assert.strictEqual(s.getGroup('g1'), null);
    assert.strictEqual(s.listMessages('grp:g1').length, 0);
    stores.push(s);
  });

  await test('组播式群聊室：远端公告登记 / 主动加入 / 退出', async () => {
    const dir = path.join(tmp, 'rooms');
    const s = new Store();
    await s.init(dir);
    // 远端广播里发现一个群：默认未加入
    s.upsertRemoteRoom({ id: 'room-1', name: '项目组', owner: 'u@h', mcast: '239.255.42.42', open: true });
    const found = s.getGroup('room-1');
    assert.strictEqual(found.name, '项目组');
    assert.strictEqual(Number(found.joined), 0, '发现的群应默认未加入');
    assert.strictEqual(s.listJoinedGroups().length, 0);
    // 主动加入
    s.setRoomJoined('room-1', true);
    assert.strictEqual(s.listJoinedGroups().length, 1);
    // 远端再次公告不应把已加入的群踢成未加入
    s.upsertRemoteRoom({ id: 'room-1', name: '项目组二', owner: 'u@h', open: false });
    assert.strictEqual(Number(s.getGroup('room-1').joined), 1, '重复公告不应改变我的加入状态');
    assert.strictEqual(s.getGroup('room-1').name, '项目组二');
    assert.strictEqual(Number(s.getGroup('room-1').open), 0);
    // 退出
    s.setRoomJoined('room-1', false);
    assert.strictEqual(s.listJoinedGroups().length, 0);
    stores.push(s);
  });

  await test('Blowfish 官方向量 + 原版客户端 CBC（MAC 作 key）', () => {
    const hx = (s) => Buffer.from(s, 'hex');
    // Eric Young / 标准 Blowfish 测试向量
    const vectors = [
      ['0000000000000000', '0000000000000000', '4ef997456198dd78'],
      ['ffffffffffffffff', 'ffffffffffffffff', '51866fd5b85ecb8a'],
      ['3000000000000000', '1000000000000001', '7d856f9a613063f2'],
      ['4242424242424242', '2424242424242424', '88244d594c6555d6'],
    ];
    for (const [k, p, exp] of vectors) {
      const bf = new Blowfish(hx(k));
      const b = hx(p);
      bf.encryptBlock(b, 0);
      assert.strictEqual(b.toString('hex'), exp, `Blowfish 向量 ${k}/${p} 不符`);
    }
    const key = Buffer.from('080027090471', 'ascii');
    const plain = Buffer.from('QUNMSGMARK#13D1005C_1#test123{*}', 'utf8');
    const enc = encryptCBC(plain, key);
    assert.strictEqual(enc.length % 8, 0, '密文长度应为 8 的倍数');
    assert.strictEqual(decryptCBC(enc, key).toString('utf8'), plain.toString('utf8'));
  });

  await test('原版兼容客户端群：群号换算与加密包往返', () => {
    assert.strictEqual(FG.groupIdToHex('332464220'), '13D1005C');
    assert.strictEqual(FG.groupIdToDec('13D1005C'), '332464220');
    assert.strictEqual(FG.groupIdToHex('13d1005c'), '13D1005C');
    const plain = FG.buildGroupPlaintext('13D1005C', 'test123', 1);
    assert.strictEqual(plain, 'QUNMSGMARK#13D1005C_1#test123{*}');
    const buf = FG.buildGroupPacket({
      packetNo: '1466349191', user: 'vitrual', host: 'VB',
      mac: '080027090471', plaintext: plain,
    });
    const parsed = FG.parseGroupPacket(buf);
    assert.ok(parsed, '兼容加密群包应能解析');
    assert.strictEqual(parsed.mac, '080027090471');
    assert.strictEqual(parsed.cmd, FG.FEIQ_GROUP_CMD);
    const msg = FG.decodeGroupMessage(buf);
    assert.strictEqual(msg.groupIdDec, '332464220');
    assert.strictEqual(msg.text, 'test123');
    // 密文里不应出现明文群号或正文
    assert.strictEqual(buf.toString('latin1').includes('test123'), false, '群消息正文必须加密');
  });

  await test('IPMSG 包编解码（GBK 中文 + 附加数据含冒号）', () => {
    const buf = buildPacket({
      packetNo: 123456, user: '测试用户', host: 'ubuntu',
      cmd: CMD.SENDMSG, extra: '你好:世界\0附加:数据', encoding: 'gbk',
    });
    const p = parsePacket(buf, 'gbk');
    assert.strictEqual(p.version, 1);
    assert.strictEqual(p.packetNo, 123456);
    assert.strictEqual(p.user, '测试用户');
    assert.strictEqual(p.host, 'ubuntu');
    assert.strictEqual(p.cmdNo, CMD.SENDMSG);
    assert.strictEqual(p.extra, '你好:世界\0附加:数据');
  });

  await test('UTF8OPT 标志自动切换 UTF-8 解码', () => {
    const buf = buildPacket({
      user: 'u', host: 'h', cmd: CMD.SENDMSG | OPT.UTF8OPT,
      extra: '中文 UTF-8', encoding: 'utf8',
    });
    const p = parsePacket(buf, 'gbk'); // 默认编码是 GBK，但标志应强制 UTF-8
    assert.strictEqual(p.extra, '中文 UTF-8');
  });

  await test('未带标志的 UTF-8 正文自动纠错（部分原版客户端版本）', () => {
    const buf = buildPacket({
      user: 'u', host: 'h', cmd: CMD.BR_ENTRY,
      extra: '131XTS服务器\0', encoding: 'utf8',
    });
    const p = parsePacket(buf, 'gbk');
    assert.ok(p.extra.includes('服务器'), `解码结果异常：${p.extra}`);
    assert.ok(!p.extra.includes('鏈'), '不应残留 GBK 乱码字符');
  });

  await test('双重编码昵称（UTF-8 被按 GBK 再编码）反向还原', () => {
    const misread = iconv.decode(Buffer.from('131XTS服务器', 'utf8'), 'gbk');
    assert.ok(/[鏈嶅姟鍣]/.test(misread), '构造的乱码样本应含典型字符');
    const fixed = fixMisreadUtf8(misread);
    // 双重编码有损，能还原出可读中文主体即可
    assert.ok(fixed.startsWith('131XTS服务'), `还原失败：${fixed}`);
  });

  await test('广播包昵称/头像私有扩展解析', () => {
    const ext = `张三\0${EXT_TAG}\0${JSON.stringify({ v: 1, n: '张三', g: '研发部', a: 'data:image/png;base64,AAAA' })}\0`;
    const r = parsePeerExtra(ext);
    assert.strictEqual(r.nickname, '张三');
    assert.strictEqual(r.group, '研发部');
    assert.strictEqual(r.isLinux, true);
    assert.ok(r.avatar.startsWith('data:image'));
  });

  await test('更名后仍兼容旧版扩展标记 LNQ1 / LQF1', () => {
    const json = JSON.stringify({ v: 1, n: '旧版用户', g: '运维', a: 'data:image/png;base64,AAAA' });
    for (const tag of ['LNQ1', 'LQF1']) {
      const r = parsePeerExtra(`旧版用户\0${tag}\0${json}\0`);
      assert.strictEqual(r.nickname, '旧版用户');
      assert.strictEqual(r.group, '运维');
      assert.strictEqual(r.isLinux, true);
    }
  });

  await test('原版客户端广播包（无扩展）降级解析昵称', () => {
    const r = parsePeerExtra('兼容客户端用户\0其他字段');
    assert.strictEqual(r.nickname, '兼容客户端用户');
    assert.strictEqual(r.isLinux, false);
  });

  await test('文件附件条目编解码', () => {
    const entry = formatFileEntry({ id: '0001', name: '季度报告.txt', size: 123456, mtime: 1700000000, attr: 1 });
    const f = parseFileEntry(entry);
    assert.strictEqual(f.id, '0001');
    assert.strictEqual(f.name, '季度报告.txt');
    assert.strictEqual(f.size, 123456);
    assert.strictEqual(f.mtime, 1700000000);
  });

  await test('iptux 兼容：附件字段全十六进制、条目用 \\a 分隔、无私有段', () => {
    const fake = new EventEmitter();
    const sent = [];
    fake.unicast = (ip, cmd, extra) => sent.push({ ip, cmd, extra });
    const messenger = new Messenger(fake, { encoding: 'gbk' });
    // 文件大小 4096 = 0x1000；若写成十进制 "4096"，iptux 会按十六进制读成 16502 导致异常
    const entries = [{ id: '7', name: 'test.bin', size: 4096, mtime: 1700000000, attr: 1 }];
    messenger.sendMessageWithFiles({ ip: '192.168.1.8', id: 'a@h', port: 2425 }, '发你文件', entries, 123456);
    assert.strictEqual(sent.length, 1);
    const extra = sent[0].extra;
    assert.ok(extra.startsWith('发你文件\0'), '正文与附件之间必须是 \\0');
    assert.ok(extra.includes('\x07'), '附件条目之间必须用 \\a(0x07) 分隔');
    assert.ok(extra.includes(':1000:'), '文件大小必须是十六进制 1000，不能是十进制 4096');
    assert.ok(!extra.includes('QZTG1'), '给普通用户的附件包绝不能夹带群私有段');
    assert.ok(!extra.includes('{'), '附件包不能含 JSON 花括号');
    // fileid 必须是十进制，iptux 用 sscanf("%u") 解析后按该值回传
    const firstField = extra.split('\0')[1].split(':')[0];
    assert.strictEqual(firstField, '7', 'fileid 必须是十进制数字串');
  });

  await test('SENDMSG 文本 + 附件解析与 RECVMSG 回执', () => {
    const fake = new EventEmitter();
    const sent = [];
    fake.unicast = (ip, cmd, extra) => sent.push({ ip, cmd, extra });
    const messenger = new Messenger(fake, { encoding: 'gbk' });
    const received = [];
    messenger.on('message', (m) => received.push(m));
    const entry = formatFileEntry({ id: '0007', name: 'demo.bin', size: 42, mtime: 1700000000, attr: 1 });
    const buf = buildPacket({
      user: 'alice', host: 'pc-a', cmd: CMD.SENDMSG | OPT.FILEATTACHOPT,
      extra: `给你个文件\0${entry}\0`, encoding: 'gbk',
    });
    fake.emit('packet', parsePacket(buf, 'gbk'), { address: '192.168.1.8', port: 2425 },
      { id: 'alice@pc-a', ip: '192.168.1.8', port: 2425 });
    assert.strictEqual(received.length, 1);
    assert.strictEqual(received[0].text, '给你个文件');
    assert.strictEqual(received[0].files.length, 1);
    assert.strictEqual(received[0].files[0].name, 'demo.bin');
    assert.ok(sent.some((s) => s.cmd === CMD.RECVMSG), '应回复 RECVMSG');
  });

  await test('真实 UDP：两个实例互相发现并应答 ANSENTRY', async () => {
    dA = new Discovery({ port: 24250, user: 'alice', host: 'host-a', nickname: '爱丽丝', encoding: 'gbk' });
    dB = new Discovery({ port: 24251, user: 'bob', host: 'host-b', nickname: '鲍勃', encoding: 'gbk' });
    await dA.start();
    await dB.start();
    const gotOnB = new Promise((resolve) => dB.once('peer', resolve));
    const gotOnA = new Promise((resolve) => dA.once('peer', resolve));
    // 手动单播到对方端口，避开广播地址在回环网卡上的差异
    await dA.unicast('127.0.0.1', CMD.BR_ENTRY, dA.selfExtra(), 24251);
    const peerOnB = await withTimeout(gotOnB, 2000, 'B 发现 A');
    assert.strictEqual(peerOnB.user, 'alice');
    assert.strictEqual(peerOnB.nickname, '爱丽丝');
    const peerOnA = await withTimeout(gotOnA, 2000, 'A 收到 B 的 ANSENTRY');
    assert.strictEqual(peerOnA.user, 'bob');
  });

  await test('兼容加密群真实组播：加密包经 UDP 组播送达并解密出群号', async () => {
    const MC = '239.255.99.99';       // 独立组播组，避免与原版客户端 226.81.9.8:2425 冲突
    const PORT = 24350;
    const GID = '332464220';
    const MAC = '080027090471';
    const text = 'qztim-groupe-' + Date.now();
    const rx = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    await new Promise((res, rej) => { rx.once('error', rej); rx.bind(PORT, '0.0.0.0', res); });
    rx.addMembership(MC);
    const got = new Promise((resolve) => {
      rx.on('message', (buf) => {
        const m = FG.decodeGroupMessage(buf);
        if (m && m.groupIdDec === GID && m.text === text) resolve(m);
      });
    });
    await new Promise((r) => setTimeout(r, 100));
    const tx = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const plain = FG.buildGroupPlaintext(FG.groupIdToHex(GID), text, 1);
    const buf = FG.buildGroupPacket({ packetNo: String(Date.now()), user: 'tester', host: 'pc', mac: MAC, plaintext: plain });
    await new Promise((res, rej) => {
      tx.once('error', rej);
      tx.bind(0, () => tx.send(buf, PORT, MC, (e) => e ? rej(e) : res()));
    });
    const m = await withTimeout(got, 3000, '兼容加密群组播消息');
    assert.strictEqual(m.groupIdDec, GID);
    assert.strictEqual(m.text, text);
    assert.strictEqual(m.mac, MAC);
    rx.close(); tx.close();
  });

  await test('端口占用兼容模式：备用端口发包 + 旁听协议端口', async () => {
    const protocolPort = 24300;
    blocker = net.createServer();
    await new Promise((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(protocolPort, '0.0.0.0', () => resolve());
    });
    const { bindPort, listenPorts } = await choosePorts(protocolPort);
    assert.notStrictEqual(bindPort, protocolPort, '端口被占用时应改用备用端口');
    assert.ok(listenPorts.includes(protocolPort), '应额外旁听协议端口');

    dCompat = new Discovery({
      port: protocolPort, bindPort, listenPorts, targetPort: protocolPort,
      user: 'linux-user', host: 'ubuntu', nickname: 'Linux 用户', encoding: 'gbk',
    });
    await dCompat.start();
    assert.ok(dCompat.sockets.length >= 2, '应同时监听备用端口与协议端口');

    // 模拟原版兼容客户端向协议端口广播 BR_ENTRY，验证旁听 socket 能收到
    sender = dgram.createSocket('udp4');
    const got = new Promise((resolve) => dCompat.once('peer', resolve));
    const buf = buildPacket({
      user: 'legacy', host: 'win-pc', cmd: CMD.BR_ENTRY,
      extra: '原版兼容客户端用户\0', encoding: 'gbk',
    });
    sender.send(buf, protocolPort, '127.0.0.1');
    const peer = await withTimeout(got, 2000, '旁听广播');
    assert.strictEqual(peer.nickname, '原版兼容客户端用户');
    assert.strictEqual(peer.ip, '127.0.0.1');
  });

  await test('真实 TCP：GETFILEDATA 文件传输内容一致', async () => {
    const src = path.join(tmp, 'hello.txt');
    const payload = 'hello qztim 文件传输测试\n';
    fs.writeFileSync(src, payload, 'utf8');
    ftA = new FileTransfer({ port: 24252, user: 'alice', host: 'host-a', encoding: 'gbk', downloadDir: path.join(tmp, 'down') });
    ftB = new FileTransfer({ port: 24253, user: 'bob', host: 'host-b', encoding: 'gbk', downloadDir: path.join(tmp, 'down') });
    await ftA.start();
    const { packetNo, entries } = ftA.registerFiles([src]);
    const progress = [];
    ftB.on('progress', (p) => progress.push(p));
    const res = await withTimeout(ftB.requestFile({
      ip: '127.0.0.1', port: 24252, packetNo,
      fileId: entries[0].id, name: entries[0].name, size: entries[0].size,
    }), 4000, '文件下载');
    assert.strictEqual(fs.readFileSync(res.path, 'utf8'), payload);
    assert.ok(progress.length > 0, '应产生传输进度事件');
  });

  await test('SQLite 持久化：重启后仍能读到联系人与消息', async () => {
    const dir = path.join(tmp, 'data');
    const s1 = new Store();
    await s1.init(dir);
    stores.push(s1);
    s1.upsertPeer({
      id: 'bob@host-b', ip: '192.168.1.9', port: 2425, user: 'bob', host: 'host-b',
      nickname: '鲍勃', avatar: '', group: '研发部', isLinux: true,
    });
    s1.insertMessage({ peerId: 'bob@host-b', direction: 1, type: 'text', content: '持久化消息', packetNo: 999, at: Date.now() });
    s1.flush();

    const s2 = new Store();
    await s2.init(dir);
    stores.push(s2);
    assert.strictEqual(s2.listPeers().length, 1);
    assert.strictEqual(s2.listPeers()[0].nickname, '鲍勃');
    assert.strictEqual(s2.listMessages('bob@host-b')[0].content, '持久化消息');
    assert.strictEqual(s2.listConversations().length, 1);
    assert.ok(fs.existsSync(path.join(dir, 'qztim.db')));
  });

  await test('更名后兼容旧版 lanq.db 数据文件', async () => {
    const dir = path.join(tmp, 'legacy-db');
    fs.mkdirSync(dir, { recursive: true });
    const s0 = new Store();
    await s0.init(dir);
    s0.upsertPeer({ id: 'old@host', ip: '192.168.1.8', port: 2425, user: 'old', host: 'host', nickname: '旧版联系人', avatar: '', group: '', isLinux: true });
    s0.flush();
    s0.close();
    fs.renameSync(path.join(dir, 'qztim.db'), path.join(dir, 'lanq.db'));
    const s = new Store();
    await s.init(dir);
    stores.push(s);
    assert.ok(s.dbPath.endsWith('qztim.db'), '应复制为新文件名');
    assert.strictEqual(s.listPeers()[0].nickname, '旧版联系人', '历史联系人应保留');
  });

  await test('配置读写与自定义数据目录', () => {
    const dir = path.join(tmp, 'cfg');
    const c = loadConfig(dir);
    assert.strictEqual(c.port, 2425);
    saveConfig({ ...c, nickname: '新昵称' });
    assert.strictEqual(loadConfig(dir).nickname, '新昵称');
  });

  await test('默认资料：昵称取系统登录名、头像随机内置并持久化', () => {
    assert.strictEqual(AVATARS.length, 8, '应有 8 个内置原创头像');
    assert.ok(AVATARS.every((a) => a.dataUrl.startsWith('data:image/svg+xml;base64,')),
      '内置头像应为原创 SVG dataURL');
    const dir = path.join(tmp, 'profile');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'),
      JSON.stringify({ nickname: '', avatar: '', dataDir: dir }), 'utf8');
    const c = loadConfig(dir);
    assert.strictEqual(c.nickname, os.userInfo().username, '昵称应回退到系统登录用户名');
    assert.ok(c.avatar.startsWith('data:image/svg+xml;base64,'), '应随机分配内置头像');
    assert.strictEqual(loadConfig(dir).avatar, c.avatar, '随机头像应持久化，重启后不变');
  });

  await test('品牌名称与打包配置一致（群智讯 QZTIM）', () => {
    const pkg = require('../package.json');
    assert.strictEqual(pkg.name, 'qztim');
    assert.strictEqual(pkg.build.productName, 'QZTIM');
    assert.strictEqual(pkg.build.appId, 'top.qzyian.qztim');
    assert.ok(pkg.description.includes('群智讯 QZTIM'));
    assert.ok(pkg.build.nsis.artifactName.startsWith('QZTIM-'));
    assert.strictEqual(EXT_TAG, 'QZT1');
  });

  // 清理：先取消延迟写盘，避免定时器在临时目录删除后触发
  for (const s of stores) { try { s.close(); } catch (_) { /* ignore */ } }
  for (const d of [dA, dB, dCompat]) { try { d && d.stop(); } catch (_) { /* ignore */ } }
  for (const f of [ftA, ftB]) { try { f && f.stop(); } catch (_) { /* ignore */ } }
  try { sender && sender.close(); } catch (_) { /* ignore */ }
  try { blocker && blocker.close(); } catch (_) { /* ignore */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} 通过\n`);
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error('自测异常：', err);
  process.exit(1);
});
