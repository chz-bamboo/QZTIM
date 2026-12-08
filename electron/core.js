'use strict';

const net = require('net');
const { EventEmitter } = require('events');
const { Store } = require('./store/db');
const { AVATARS } = require('./assets/avatars');
const { loadConfig, saveConfig, systemUserName } = require('./store/config');
const { Discovery, localIPv4Addresses } = require('./protocol/discovery');
const { Messenger } = require('./protocol/messenger');
const { FileTransfer } = require('./protocol/filetransfer');
const { CMD, DEFAULT_MCAST_ADDR } = require('./protocol/constants');
const { nextPacketNo } = require('./protocol/packet');
const i18n = require('./i18n');
const {
  FEIQ_MCAST_ADDR, groupIdToHex, groupIdToDec,
  buildGroupPlaintext, buildGroupPacket,
} = require('./protocol/feiqgroup');

// 探测端口是否可用于 TCP 监听（Windows 上原版客户端常占用 2425）
function probePort(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '0.0.0.0', () => s.close(() => resolve(true)));
  });
}

/**
 * 选择本地绑定端口：
 *  - 空闲时直接使用协议端口 2425
 *  - 被占用时选一个备用端口作为发包源端口，同时额外旁听 2425 接收原版客户端广播
 *    广播目标始终是 2425，原版客户端会按源端口单播应答，因此仍可互通
 */
async function choosePorts(protocolPort) {
  for (let p = protocolPort; p < protocolPort + 9; p++) {
    if (await probePort(p)) {
      return { bindPort: p, listenPorts: p === protocolPort ? [] : [protocolPort] };
    }
  }
  return { bindPort: 0, listenPorts: [protocolPort] }; // 0 = 系统随机分配
}

function newGroupId() {
  return `g${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

class AppCore extends EventEmitter {
  constructor() {
    super();
    this.config = null;
    this.store = null;
    this.discovery = null;
    this.messenger = null;
    this.fileTransfer = null;
    // 群消息同时走组播和单播兜底，按 packetNo 去掉重复投递
    this.seenGroupPackets = new Map();
  }

  emitUI(type, payload) {
    this.emit('ui-event', { type, payload });
  }

  /** 按当前语言翻译可见文案 */
  t(key, vars) {
    return i18n.t(this.config && this.config.locale, key, vars);
  }

  async init() {
    this.config = loadConfig();
    this.store = new Store();
    await this.store.init(this.config.dataDir);

    const c = this.config;
    const { bindPort, listenPorts } = await choosePorts(c.port);
    this.bindPort = bindPort;
    this.discovery = new Discovery({
      port: c.port,
      bindPort,
      listenPorts,
      targetPort: c.port,
      filePort: bindPort,
      user: c.user,
      host: c.host,
      nickname: c.nickname,
      group: c.group,
      avatar: c.avatar,
      encoding: c.encoding,
      extEnabled: c.extEnabled,
      broadcastAddrs: c.broadcastAddrs,
      rooms: this.broadcastRooms(),
      mcastAddr: c.mcastAddr || DEFAULT_MCAST_ADDR,
      mcastPort: c.mcastPort || c.port,
      feiqMac: c.feiqMac || '',
      feiqGroupEnabled: c.feiqGroupEnabled !== false,
    });
    this.messenger = new Messenger(this.discovery, { encoding: c.encoding, port: c.port });
    this.fileTransfer = new FileTransfer({
      port: bindPort || c.port,
      user: c.user,
      host: c.host,
      encoding: c.encoding,
      downloadDir: c.downloadDir,
    });

    this.bindEvents();
    this.fileTransfer.on('error', (err) => this.emit('debug', `file server: ${err.message}`));
    await this.fileTransfer.start().catch((err) => {
      this.emitUI('toast', { level: 'warn', text: this.t('status.filePortBusy', { err: err.message }) });
    });
    if (this.fileTransfer.port) this.discovery.filePort = this.fileTransfer.port;
    await this.discovery.start().catch((err) => {
      this.emitUI('toast', { level: 'error', text: this.t('status.udpBindFail', { err: err.message }) });
    });
    const actual = this.discovery.bindPort;
    if (actual && actual !== c.port) {
      this.emitUI('toast', {
        level: 'warn',
        text: this.t('status.portBusy', { port: c.port, actual }),
      });
    }
    this.emitUI('status', {
      text: this.t('status.online', {
        compat: actual !== c.port ? this.t('status.compat', { port: actual }) : '',
        ips: localIPv4Addresses().join(' / ') || this.t('status.noIp'),
      }),
      online: true,
    });
    return this.bootstrap();
  }

  bindEvents() {
    this.discovery.on('peer', (peer) => {
      this.store.upsertPeer(peer);
      const added = this.syncRoomsFromPeer(peer);
      this.emitUI('peer', peer);
      if (added) this.publishGroupList();
      else this.emitUI('room-members', this.listGroups());
    });
    this.discovery.on('peer-update', (peer) => {
      this.store.upsertPeer(peer);
      const added = this.syncRoomsFromPeer(peer);
      this.emitUI('peer', peer);
      if (added) this.publishGroupList();
      else this.emitUI('room-members', this.listGroups());
    });
    this.discovery.on('peer-offline', ({ id }) => {
      this.store.setPeerOffline(id);
      this.emitUI('peer-offline', { id });
      this.emitUI('room-members', this.listGroups());
    });
    this.discovery.on('error', (err) => {
      this.emitUI('toast', { level: 'warn', text: this.t('status.network', { err: err.message }) });
    });
    this.discovery.on('debug', (msg) => this.emit('debug', msg));
    // 原版加密群消息（226.81.9.8 加密组播）
    this.discovery.on('feiq-group-message', (msg) => this.onFeiqGroupMessage(msg));
    this.discovery.on('send-error', ({ addr, err }) => {
      // 某些网卡不允许定向广播/组播，忽略即可（群消息还有单播兜底）
      this.emit('debug', `send ${addr}: ${err.message}`);
    });

    this.messenger.on('message', (msg) => this.onIncomingMessage(msg));
    this.messenger.on('ack', ({ packetNo }) => {
      this.store.setMessageStatus(packetNo, 'sent');
      this.emitUI('message-status', { packetNo, status: 'sent' });
    });
    this.messenger.on('read', ({ packetNo }) => {
      this.store.setMessageStatus(packetNo, 'read');
      this.emitUI('message-status', { packetNo, status: 'read' });
    });

    this.fileTransfer.on('progress', (p) => {
      this.emitUI('file-progress', { ...p, direction: 'down' });
    });
    this.fileTransfer.on('upload-progress', (p) => {
      this.emitUI('file-progress', { ...p, direction: 'up' });
    });
  }

  /** 统一写库并推送给界面（收/发都走这里） */
  recordMessage(m) {
    const id = this.store.insertMessage(m);
    this.emitUI('message', {
      id,
      peerId: m.peerId,
      direction: m.direction,
      type: m.type,
      content: m.content,
      packetNo: m.packetNo,
      status: m.status,
      sender: m.sender || '',
      at: m.at,
    });
    return id;
  }

  /** 群消息经组播 + 单播兜底可能重复到达，按包号去重 */
  isDuplicateGroupPacket(packetNo) {
    const now = Date.now();
    for (const [k, t] of this.seenGroupPackets) {
      if (now - t > 60 * 1000) this.seenGroupPackets.delete(k);
    }
    if (this.seenGroupPackets.has(packetNo)) return true;
    this.seenGroupPackets.set(packetNo, now);
    return false;
  }

  /** 收到其它 QZTIM 的群消息时自动建立 / 加入同名群聊室 */
  ensureRemoteGroup(g, fromPeer) {
    const existing = this.store.getGroup(g.id);
    if (existing) {
      if (Number(existing.joined) === 0) {
        this.store.setRoomJoined(g.id, true);
        this.publishRooms();
        this.publishGroupList();
      }
      return existing;
    }
    const owner = g.owner || g.senderId || fromPeer.id;
    const created = this.store.createGroup({
      id: g.id,
      name: g.name || this.t('chat.groupDefault'),
      owner,
      origin: owner,
      open: g.open !== false,
      mcast: g.mcast || '',
      joined: true,
      members: [{ id: fromPeer.id, name: fromPeer.nickname || fromPeer.user || '' }],
    });
    this.publishRooms();
    this.publishGroupList();
    return created;
  }

  async onIncomingMessage(msg) {
    const group = msg.group;
    if (group && this.isDuplicateGroupPacket(msg.packetNo)) return;
    const peerId = group ? `grp:${group.id}` : msg.peer.id;
    const sender = group ? (group.sender || msg.peer.nickname || msg.peer.user || '') : '';
    this.store.upsertPeer(msg.peer);
    if (group) this.ensureRemoteGroup(group, msg.peer);
    const at = msg.at || Date.now();

    if (msg.text) {
      this.recordMessage({
        peerId, direction: 0, type: 'text', content: msg.text,
        packetNo: msg.packetNo, status: 'sent', sender, at,
      });
    }

    for (const f of msg.files) {
      const meta = {
        packetNo: msg.packetNo,
        fileId: f.id,
        name: f.name,
        size: f.size,
        ip: msg.peer.ip,
        port: msg.peer.filePort || msg.peer.port || this.config.port,
        localPath: '',
      };
      const id = this.recordMessage({
        peerId, direction: 0, type: 'file', content: JSON.stringify(meta),
        packetNo: msg.packetNo, status: 'sent', sender, at,
      });
      if (this.config.autoDownload) {
        this.downloadFile({ peerId, packetNo: msg.packetNo, fileId: f.id, name: f.name, size: f.size, messageId: id }).catch(() => {});
      }
    }
  }

  // ---- 原版加密群聊室（226.81.9.8 组播 + blowfish） ----
  isFeiqGroup(groupId) {
    const g = this.store.getGroup(groupId);
    return !!(g && g.kind === 'feiq');
  }

  /** 收到兼容群消息：自动登记群、按包号去重、写入会话 */
  onFeiqGroupMessage(msg) {
    if (!msg || !msg.groupIdDec) return;
    const groupId = msg.groupIdDec;
    if (this.isDuplicateGroupPacket(`feiq:${msg.packetNo}`)) return;
    const g = this.store.upsertFeiqGroup(groupId, this.t('group.compatName', { id: groupId }));
    if (!g) return;
    this.publishGroupList();
    // 只接收我已加入的兼容群，避免陌生群刷屏；默认收到即自动加入便于直接验证
    const sender = msg.user || msg.host || msg.mac;
    this.recordMessage({
      peerId: `grp:${groupId}`, direction: 0, type: 'text', content: msg.text,
      packetNo: Number(msg.packetNo) || 0, status: 'sent', sender, at: Date.now(),
    });
  }

  /** 主动加入 / 登记一个兼容群（群号为原版客户端 UI 显示的十进制，如 332464220） */
  joinFeiqGroup(groupId) {
    const id = String(groupId == null ? '' : groupId).trim();
    if (!/^\d+$/.test(id)) throw new Error(this.t('group.idInvalid'));
    const hex = groupIdToHex(id);
    const g = this.store.upsertFeiqGroup(id, this.t('group.compatName', { id }));
    this.store.setRoomJoined(id, true);
    this.publishGroupList();
    return { ...this.getGroup(id), hex };
  }

  /** 向兼容群发加密组播消息 */
  sendFeiqGroupText(groupId, text) {
    const id = String(groupId == null ? '' : groupId).trim();
    const hex = groupIdToHex(id);
    if (!hex) throw new Error(this.t('group.invalidId'));
    const mac = this.discovery.feiqMac || '000000000000';
    const packetNo = nextPacketNo();
    const seq = this.feiqSeq();
    // 原版各客户端对群号字段进制不一致（有_hex/有十进制），两种形式都发一遍提高兼容性；
    // 两种包用不同包号，接收端各按自己群号展示，不会重复到同一群。
    const variants = [...new Set([hex, id])];
    let ok = false;
    for (const gidField of variants) {
      const plain = buildGroupPlaintext(gidField, text, seq, '*');
      const buf = buildGroupPacket({
        packetNo: nextPacketNo(), user: this.config.user, host: this.config.host, mac, plaintext: plain,
      });
      ok = this.discovery.sendFeiqGroup(buf) || ok;
    }
    const rec = this.recordMessage({
      peerId: `grp:${id}`, direction: 1, type: 'text', content: text,
      packetNo, status: ok ? 'sent' : 'failed', sender: this.config.nickname, at: Date.now(),
    });
    return { id: rec, packetNo, ok };
  }

  feiqSeq() {
    this._feiqSeq = (this._feiqSeq || 0) + 1;
    return this._feiqSeq;
  }

  bootstrap() {
    return {
      config: this.config,
      peers: this.store.listPeers(),
      conversations: this.store.listConversations(),
      localIps: localIPv4Addresses(),
      stats: this.store.stats(),
      systemUser: systemUserName(),
      hotkey: this.config.hotkey,
      avatars: AVATARS,
      groups: this.listGroups(),
      mcastAddr: this.config.mcastAddr || DEFAULT_MCAST_ADDR,
      product: { nameZh: '群智讯', nameEn: 'QZTIM' },
    };
  }

  /** 只更新配置并落盘，不触发协议层广播（用于快捷键这类纯本地设置） */
  saveConfigPatch(patch) {
    const next = { ...this.config, ...patch };
    saveConfig(next);
    this.config = next;
    return next;
  }

  updateConfig(patch) {
    const before = { ...this.config };
    const next = { ...this.config, ...patch };
    // 数据目录变更：旧目录保留一个指向新目录的 config.json，重启后仍能找到
    const dirChanged = next.dataDir !== before.dataDir;
    if (dirChanged) {
      saveConfig({ ...before, dataDir: next.dataDir }, before.dataDir);
      saveConfig(next);
    } else {
      saveConfig(next);
    }
    this.config = next;

    this.discovery.updateProfile({
      nickname: next.nickname,
      group: next.group,
      avatar: next.avatar,
      encoding: next.encoding,
      extEnabled: next.extEnabled,
      broadcastAddrs: next.broadcastAddrs,
      mcastAddr: next.mcastAddr,
    });
    this.messenger.setEncoding(next.encoding);
    this.fileTransfer.configure({ downloadDir: next.downloadDir, encoding: next.encoding });

    // 个人资料变更立即广播一次，让对端刷新头像/昵称/群列表
    this.discovery.broadcast(CMD.BR_ENTRY, this.discovery.selfExtra());

    if (dirChanged) {
      this.emitUI('toast', { level: 'warn', text: this.t('status.dataDirChanged') });
    }
    if (next.port !== before.port || next.mcastPort !== before.mcastPort || next.mcastAddr !== before.mcastAddr) {
      this.emitUI('toast', { level: 'warn', text: this.t('status.portChanged') });
    }
    return next;
  }

  refreshPeers() {
    this.publishRooms();
    this.discovery.refresh();
  }

  getPeer(peerId) {
    return this.discovery.getPeer(peerId) || this.store.getPeer(peerId);
  }

  sendText(peerId, text) {
    if (this.store.isGroupPeerId(peerId)) {
      const gid = this.store.groupIdOf(peerId);
      if (this.isFeiqGroup(gid)) return this.sendFeiqGroupText(gid, text);
      return this.sendGroupText(gid, text);
    }
    const peer = this.getPeer(peerId);
    if (!peer || !peer.ip) throw new Error(this.t('error.noAddr'));
    const packetNo = this.messenger.sendText(peer, text, { readCheck: true });
    const id = this.recordMessage({
      peerId, direction: 1, type: 'text', content: text,
      packetNo, status: 'sending', at: Date.now(),
    });
    return { id, packetNo };
  }

  broadcastText(text) {
    const packetNo = this.messenger.broadcastText(text);
    return { packetNo };
  }

  sendFiles(peerId, filePaths, text = '') {
    if (this.store.isGroupPeerId(peerId)) {
      return this.sendGroupFiles(this.store.groupIdOf(peerId), filePaths, text);
    }
    const peer = this.getPeer(peerId);
    if (!peer || !peer.ip) throw new Error(this.t('error.noAddr'));
    const { packetNo, entries } = this.fileTransfer.registerFiles(filePaths);
    // 纯标准 IPMSG 附件包，IPMSG / iptux / 飞鸽都能正常解析
    this.messenger.sendMessageWithFiles(peer, text, entries, packetNo);
    const ids = [];
    if (text) {
      ids.push(this.recordMessage({ peerId, direction: 1, type: 'text', content: text, packetNo, status: 'sending', at: Date.now() }));
    }
    for (const e of entries) {
      const meta = { packetNo, fileId: e.id, name: e.name, size: e.size, ip: 'local', localPath: e.path, uploaded: true };
      ids.push(this.recordMessage({ peerId, direction: 1, type: 'file', content: JSON.stringify(meta), packetNo, status: 'sending', at: Date.now() }));
    }
    return { packetNo, ids, count: entries.length };
  }

  // ---- 群聊室（组播： + 可搜索加入 + 成员自动同步） ----
  selfPeerId() {
    return `${this.config.user}@${this.config.host}`;
  }

  /** 我已加入且对外宣告的群（写进广播扩展，别人据此发现群、同步成员） */
  broadcastRooms() {
    return this.store.listJoinedGroups().map((g) => ({
      id: g.id,
      name: g.name,
      owner: g.origin || g.owner || '',
      mcast: g.mcast || '',
      open: Number(g.open) !== 0,
    }));
  }

  /** 群信息变化后立即广播，让局域网内其它 QZTIM 刷新群列表与成员 */
  publishRooms() {
    if (!this.discovery) return;
    this.discovery.updateProfile({ rooms: this.broadcastRooms() });
    this.discovery.broadcast(CMD.BR_ENTRY, this.discovery.selfExtra());
  }

  publishGroupList() {
    this.emitUI('groups', this.listGroups());
  }

  /** 从对端广播里登记它宣告的群，返回是否新增了群 */
  syncRoomsFromPeer(peer) {
    let added = false;
    for (const r of (peer.rooms || [])) {
      if (!r || !r.id) continue;
      if (!this.store.getGroup(r.id)) added = true;
      this.store.upsertRemoteRoom({
        id: r.id,
        name: r.name,
        owner: r.owner,
        mcast: r.mcast,
        open: r.open !== false,
      });
    }
    return added;
  }

  /** 某群的在线成员：QZTIM 由广播自动同步，其余为手动邀请的原版客户端/iptux 用户 */
  roomMembers(groupId) {
    const selfId = this.selfPeerId();
    const found = new Map();
    for (const peer of this.discovery.listPeers()) {
      if (!peer.ip || peer.id === selfId) continue;
      if ((peer.rooms || []).some((r) => r && r.id === groupId)) {
        found.set(peer.id, { peer, isQztim: true });
      }
    }
    for (const m of this.store.listLegacyMembers(groupId)) {
      if (m.peer_id === selfId || found.has(m.peer_id)) continue;
      const peer = this.getPeer(m.peer_id);
      if (!peer || !peer.ip) continue;
      found.set(m.peer_id, { peer, isQztim: !!(peer.isLinux || peer.is_linux) });
    }
    return [...found.values()];
  }

  memberSummaries(groupId) {
    const self = { id: this.selfPeerId(), name: this.config.nickname, online: true, isQztim: true };
    const rest = this.roomMembers(groupId).map((t) => ({
      id: t.peer.id,
      name: t.peer.nickname || t.peer.user || t.peer.id,
      online: true,
      isQztim: t.isQztim,
    }));
    return [self, ...rest];
  }

  listGroups() {
    return this.store.listGroups().map((g) => ({
      ...g,
      members: this.memberSummaries(g.id),
      memberCount: this.memberSummaries(g.id).length,
    }));
  }

  getGroup(id) {
    const g = this.store.getGroup(id);
    return g ? { ...g, members: this.memberSummaries(id), memberCount: this.memberSummaries(id).length } : null;
  }

  /** 手动邀请的成员（存库，仅用于降级发送；QZTIM 成员以广播同步为准） */
  legacyMemberSummaries(memberIds = []) {
    return (memberIds || []).filter((id) => id && id !== this.selfPeerId()).map((pid) => {
      const p = this.getPeer(pid);
      return { id: pid, name: (p && (p.nickname || p.user)) || pid };
    });
  }

  createGroup({ name, memberIds = [], open = true, mcast = '' } = {}) {
    const owner = this.selfPeerId();
    const g = this.store.createGroup({
      id: newGroupId(),
      name: String(name || '').trim() || this.t('group.defaultNewName'),
      owner,
      origin: owner,
      open: open !== false,
      mcast: String(mcast || ''),
      joined: true,
      members: this.legacyMemberSummaries(memberIds),
    });
    this.publishRooms();
    const full = this.getGroup(g.id);
    this.emitUI('groups', this.listGroups());
    return full;
  }

  updateGroup(id, patch = {}) {
    if (!this.store.getGroup(id)) throw new Error(this.t('group.notFound'));
    this.store.updateGroup(id, {
      name: patch.name,
      open: patch.open,
      mcast: patch.mcast,
      members: patch.memberIds ? this.legacyMemberSummaries(patch.memberIds) : undefined,
    });
    this.publishRooms();
    const full = this.getGroup(id);
    this.emitUI('groups', this.listGroups());
    return full;
  }

  /** 加入局域网里发现的群 */
  joinGroup(id) {
    const g = this.store.getGroup(id);
    if (!g) throw new Error(this.t('group.notFound'));
    if (Number(g.open) === 0) throw new Error(this.t('group.closedError'));
    this.store.setRoomJoined(id, true);
    this.publishRooms();
    const full = this.getGroup(id);
    this.emitUI('groups', this.listGroups());
    return full;
  }

  /** 退出群（保留群记录，之后还能重新加入） */
  leaveGroup(id) {
    if (!this.store.getGroup(id)) throw new Error(this.t('group.notFound'));
    this.store.setRoomJoined(id, false);
    this.publishRooms();
    this.emitUI('groups', this.listGroups());
    return { id, joined: false };
  }

  deleteGroup(id) {
    this.store.deleteGroup(id);
    this.publishRooms();
    this.emitUI('groups', this.listGroups());
    this.emitUI('group-deleted', { id });
    return { id };
  }

  groupPayload(groupId) {
    const g = this.store.getGroup(groupId);
    if (!g) throw new Error(this.t('group.notFound'));
    return {
      id: groupId,
      name: g.name,
      sender: this.config.nickname,
      senderId: this.selfPeerId(),
      owner: g.origin || g.owner || '',
      mcast: g.mcast || this.config.mcastAddr || DEFAULT_MCAST_ADDR,
      open: Number(g.open) !== 0,
    };
  }

  sendGroupText(groupId, text) {
    const g = this.store.getGroup(groupId);
    if (!g) throw new Error(this.t('group.notFound'));
    const payload = this.groupPayload(groupId);
    const packetNo = nextPacketNo();
    // 1) 组播一份：加入该组播组的所有 QZTIM 同时收到（发一次全群收到）
    const multicast = this.messenger.sendMulticast(text, payload, packetNo, payload.mcast);
    // 2) 单播兜底：组播被交换机 / WiFi 丢弃时仍能送达；接收端按 packetNo 去重
    const targets = this.roomMembers(groupId);
    for (const t of targets) {
      if (t.isQztim) {
        this.messenger.sendText(t.peer, text, { group: payload, packetNo });
      } else {
        // 原版客户端 / iptux 不支持群聊室，降级为带群名前缀的普通单聊消息
        this.messenger.sendText(t.peer, `[${payload.name}] ${text}`, { packetNo });
      }
    }
    if (!targets.length && !multicast) throw new Error(this.t('group.noMembersError'));
    const id = this.recordMessage({
      peerId: `grp:${groupId}`, direction: 1, type: 'text', content: text,
      packetNo, status: 'sending', sender: this.config.nickname, at: Date.now(),
    });
    return { id, packetNo, count: targets.length, multicast };
  }

  sendGroupFiles(groupId, filePaths, text = '') {
    const g = this.store.getGroup(groupId);
    if (!g) throw new Error(this.t('group.notFound'));
    const payload = this.groupPayload(groupId);
    const targets = this.roomMembers(groupId);
    if (!targets.length) throw new Error(this.t('group.noMembersError'));
    const peerId = `grp:${groupId}`;
    const ids = [];
    let packetNo = 0;
    for (const t of targets) {
      const reg = this.fileTransfer.registerFiles(filePaths);
      // QZTIM 附带群段（显示在群会话）；非 QZTIM 用纯标准附件包，绝不夹带私有段
      const body = t.isQztim ? text : `[${payload.name}] ${text}`;
      this.messenger.sendMessageWithFiles(t.peer, body, reg.entries, reg.packetNo,
        t.isQztim ? payload : null);
      if (packetNo) continue; // 本地只记录一份，避免群里出现重复气泡
      packetNo = reg.packetNo;
      if (text) {
        ids.push(this.recordMessage({
          peerId, direction: 1, type: 'text', content: text, packetNo,
          status: 'sending', sender: this.config.nickname, at: Date.now(),
        }));
      }
      for (const e of reg.entries) {
        const meta = { packetNo, fileId: e.id, name: e.name, size: e.size,
          ip: 'local', localPath: e.path, uploaded: true };
        ids.push(this.recordMessage({
          peerId, direction: 1, type: 'file', content: JSON.stringify(meta), packetNo,
          status: 'sending', sender: this.config.nickname, at: Date.now(),
        }));
      }
    }
    return { packetNo, ids, count: targets.length };
  }

  async downloadFile({ peerId, packetNo, fileId, name, size, messageId }) {
    const peer = this.getPeer(peerId);
    const meta = this.findFileMessage(messageId, packetNo, fileId);
    const ip = (meta && meta.ip && meta.ip !== 'local') ? meta.ip : (peer && peer.ip);
    if (!ip) throw new Error(this.t('error.noDownloadAddr'));
    const result = await this.fileTransfer.requestFile({
      ip,
      port: (meta && meta.port) || (peer && peer.port) || this.config.port,
      packetNo, fileId, name, size,
    });
    if (meta && meta.rowId) {
      const updated = { ...meta, localPath: result.path, downloaded: true };
      this.store.run('UPDATE messages SET content = ? WHERE id = ?', [JSON.stringify(updated), meta.rowId]);
      this.emitUI('file-done', { rowId: meta.rowId, packetNo, fileId, localPath: result.path });
    }
    return result;
  }

  findFileMessage(messageId, packetNo, fileId) {
    let row = null;
    if (messageId) row = this.store.get('SELECT * FROM messages WHERE id = ?', [messageId]);
    if (!row) {
      row = this.store.get('SELECT * FROM messages WHERE packet_no = ? AND type = ? ORDER BY id DESC LIMIT 1', [packetNo, 'file']);
    }
    if (!row) return null;
    try {
      const meta = JSON.parse(row.content);
      // 一条消息带多个文件时，按 fileId 精确定位
      if (meta.fileId && meta.fileId !== fileId) {
        row = this.store.all('SELECT * FROM messages WHERE packet_no = ? AND type = ?', [packetNo, 'file'])
          .find((r) => { try { return JSON.parse(r.content).fileId === fileId; } catch (_) { return false; } }) || row;
        return { ...JSON.parse(row.content), rowId: row.id };
      }
      return { ...meta, rowId: row.id };
    } catch (_) {
      return null;
    }
  }

  getHistory(peerId, beforeId) {
    return this.store.listMessages(peerId, 200, beforeId || 0);
  }

  markRead(peerId) {
    this.store.markRead(peerId);
    // 对最近一条收到的消息发已读回执
    const last = this.store.get('SELECT * FROM messages WHERE peer_id = ? AND direction = 0 ORDER BY id DESC LIMIT 1', [peerId]);
    const peer = this.getPeer(peerId);
    if (last && last.packet_no && peer && peer.ip) {
      this.messenger.sendReadNotify(peer, last.packet_no);
    }
  }

  clearHistory(peerId) {
    this.store.clearHistory(peerId);
  }

  openDataDir() {
    return this.config.dataDir;
  }

  shutdown() {
    try { this.discovery && this.discovery.stop(); } catch (_) { /* ignore */ }
    try { this.fileTransfer && this.fileTransfer.stop(); } catch (_) { /* ignore */ }
    try { this.store && this.store.flush(); } catch (_) { /* ignore */ }
  }
}

module.exports = { AppCore, choosePorts, probePort };
