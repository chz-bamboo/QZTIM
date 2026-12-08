'use strict';

/**
 * GUI 冒烟测试：启动应用并通过 CDP 读取渲染页面状态，确认界面与本地 API 就绪。
 * 运行：npm run smoke
 * 无图形界面的 Ubuntu 服务器请用 xvfb-run -a npm run smoke
 */
const { spawn } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');
// 随机端口，避免上一轮调试端口处于 TIME_WAIT / 被残留实例占用
const port = 9300 + Math.floor(Math.random() * 300);
// QZTIM_EXE 可指向已打包的可执行文件，用于验证打包产物（否则从源码启动）
const packaged = process.env.QZTIM_EXE || process.env.LANQ_EXE;
const electronExe = packaged || require('electron'); // 纯 Node 下返回 Electron 可执行文件路径
const launchArgs = packaged
  ? [`--remote-debugging-port=${port}`]
  : [root, `--remote-debugging-port=${port}`];

const env = { ...process.env, ELECTRON_ENABLE_LOGGING: '1' };
delete env.ELECTRON_RUN_AS_NODE; // 宿主是 Electron 时会继承此变量，导致子进程以纯 Node 模式启动
delete env.NODE_OPTIONS;         // 打包应用不支持 NODE_OPTIONS，避免启动告警
if (!env.QZTIM_DATA_DIR) env.QZTIM_DATA_DIR = env.LANQ_DATA_DIR || path.join(root, '.smoke-data');

const child = spawn(electronExe, launchArgs, {
  env, stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => { log += d.toString(); });
child.stderr.on('data', (d) => { log += d.toString(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cdpEvaluate(wsUrl, expression, awaitPromise = false) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => { try { ws.close(); } catch (_) {} reject(new Error('CDP 响应超时')); }, 2500);
    ws.onopen = () => ws.send(JSON.stringify({
      id: 1, method: 'Runtime.evaluate',
      params: { expression, returnByValue: true, awaitPromise },
    }));
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result && msg.result.result ? msg.result.result.value : null);
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('CDP 连接失败')); };
  });
}

const expression = `JSON.stringify({
  api: typeof window.qztim,
  hotkey: (window.qztim && window.qztim.defaultHotkey) || '',
  title: document.title,
  status: (document.getElementById('statusBar') || {}).textContent,
  railItems: document.querySelectorAll('.rail-item').length,
  chatPanel: !!document.getElementById('chatView'),
  settingsPanel: !!document.getElementById('settingsModal'),
  groupsPanel: !!document.getElementById('listGroups') && !!document.getElementById('groupModal'),
  avatarRendered: !!document.querySelector('#myAvatarBtn .avatar'),
  hint: (document.getElementById('hintText') || {}).textContent,
  toasts: (document.getElementById('toastWrap') || {}).innerText
})`;

async function main() {
  let page = null;
  for (let i = 0; i < 14; i++) {
    await sleep(500);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json`);
      const targets = await r.json();
      page = targets.find((t) => t.type === 'page' && t.url.includes('index.html'));
      if (page) break;
    } catch (_) { /* 调试端口尚未就绪 */ }
  }
  if (!page) throw new Error('未检测到渲染页面（应用可能启动失败，或无图形显示环境）');
  // 轮询等待 bootstrap 完成（sql.js WASM 加载 + UDP/TCP 绑定需要一点时间）
  let state = {};
  for (let i = 0; i < 10; i++) {
    await sleep(700);
    const value = await cdpEvaluate(page.webSocketDebuggerUrl, expression);
    state = JSON.parse(value);
    if (state.avatarRendered && state.status && !state.status.includes('正在初始化')) break;
  }
  // 打开设置面板，确认内置原创头像网格、快捷键输入框与录制按钮已渲染
  try {
    await cdpEvaluate(page.webSocketDebuggerUrl, `document.getElementById('settingsBtn').click()`);
    await sleep(350);
    const count = await cdpEvaluate(page.webSocketDebuggerUrl,
      `document.querySelectorAll('#avatarGrid .avatar-option').length`);
    state.avatars = Number(count) || 0;
    state.hotkeyInput = await cdpEvaluate(page.webSocketDebuggerUrl,
      `(document.getElementById('cfgHotkey') || {}).value || ''`);
    state.hotkeyRecord = await cdpEvaluate(page.webSocketDebuggerUrl,
      `!!document.getElementById('cfgHotkeyRecord')`);
    state.hotkeyStatus = await cdpEvaluate(page.webSocketDebuggerUrl,
      `(document.getElementById('cfgHotkeyStatus') || {}).textContent || ''`);
    // 真正改一次快捷键，验证主进程校验 / 落盘 / 重注册链路，再改回默认值
    const changed = await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.qztim.updateHotkey('Ctrl+Alt+K').then(r => JSON.stringify(r))`, true);
    state.hotkeyUpdate = JSON.parse(changed || '{}');
    await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.qztim.updateHotkey('Ctrl+Alt+Q').then(() => true)`, true);
    await cdpEvaluate(page.webSocketDebuggerUrl, `document.getElementById('settingsClose').click()`);

    // 群组：创建 → 数量 +1 → 解散 → 恢复，验证主进程与 SQLite 链路
    const before = Number(await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.qztim.listGroups().then(gs => gs.length)`, true)) || 0;
    const gid = await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.qztim.createGroup({ name: '冒烟测试群', memberIds: [] }).then(g => g.id)`, true);
    const after = Number(await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.qztim.listGroups().then(gs => gs.length)`, true)) || 0;
    await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.qztim.deleteGroup(${JSON.stringify(gid || '')}).then(() => true)`, true);
    const final = Number(await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.qztim.listGroups().then(gs => gs.length)`, true)) || 0;
    state.groupId = gid || '';
    state.groupOk = !!gid && after === before + 1 && final === before;

    // 群组界面：切到群组 → 有新建入口 → 打开弹窗 → 成员列表渲染
    await cdpEvaluate(page.webSocketDebuggerUrl, `document.querySelector('.rail-item[data-view="groups"]').click()`);
    await sleep(250);
    state.groupListNew = await cdpEvaluate(page.webSocketDebuggerUrl,
      `!!document.querySelector('#listGroups [data-group-create]')`);
    await cdpEvaluate(page.webSocketDebuggerUrl, `document.querySelector('#listGroups [data-group-create]').click()`);
    await sleep(250);
    state.groupModalOpen = await cdpEvaluate(page.webSocketDebuggerUrl,
      `!document.getElementById('groupModal').classList.contains('hidden')`);
    state.groupPicker = Number(await cdpEvaluate(page.webSocketDebuggerUrl,
      `document.querySelectorAll('#groupMemberPicker .member-option').length`)) || 0;
    await cdpEvaluate(page.webSocketDebuggerUrl, `document.getElementById('groupCancelBtn').click()`);

    // 兼容加密群：加入入口存在 → 调用 API 加入 → 校验 kind=feiq → 清理
    state.feiqEntry = await cdpEvaluate(page.webSocketDebuggerUrl,
      `!!document.querySelector('#listGroups [data-group-join-feiq]')`);
    const fgid = await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.qztim.joinFeiqGroup('332464220').then(g => g && g.kind).then(() => '332464220')`, true);
    const fg = await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.qztim.listGroups().then(gs => gs.find(g => g.id === '332464220')).then(g => g ? g.kind : null)`, true);
    state.feiqGroupOk = !!fgid && fg === 'feiq';
    await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.qztim.deleteGroup('332464220').then(() => true)`, true);
    await cdpEvaluate(page.webSocketDebuggerUrl, `document.querySelector('.rail-item[data-view="chats"]').click()`);

    // 语言包：切到英文 → 校验标题 / 导航 / 动态文案 → 切回中文
    await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.qztim.setLocale('en-US').then(() => true)`, true);
    await sleep(450);
    state.localeEn = await cdpEvaluate(page.webSocketDebuggerUrl, `window.QZTI18n.getLocale()`);
    state.titleEn = await cdpEvaluate(page.webSocketDebuggerUrl, `document.title`);
    state.navEn = await cdpEvaluate(page.webSocketDebuggerUrl,
      `document.querySelector('.rail-item[data-view="chats"]').title`);
    state.groupNavEn = await cdpEvaluate(page.webSocketDebuggerUrl,
      `document.querySelector('.rail-item[data-view="groups"]').title`);
    state.localesCount = Number(await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.QZTI18n.getLocales().length`)) || 0;
    // 恢复中文，避免污染后续验证与用户配置
    await cdpEvaluate(page.webSocketDebuggerUrl,
      `window.qztim.setLocale('zh-CN').then(() => true)`, true);
    await sleep(350);
    state.titleZh = await cdpEvaluate(page.webSocketDebuggerUrl, `document.title`);
  } catch (_) { state.avatars = 0; }

  console.log('页面状态：', JSON.stringify(state, null, 2));
  const ok = state.api === 'object' && state.avatars >= 4
    && state.hotkey === 'Ctrl+Alt+Q' && state.hotkeyRecord === true
    && !!state.hotkeyInput && state.hotkeyUpdate && state.hotkeyUpdate.ok === true
    && state.hotkeyUpdate.value === 'Ctrl+Alt+K'
    && state.groupsPanel === true && state.groupOk === true
    && state.groupListNew === true && state.groupModalOpen === true
    && state.feiqEntry === true && state.feiqGroupOk === true
    && state.localeEn === 'en-US' && state.titleEn === 'QZTIM'
    && state.navEn === 'Chats' && state.groupNavEn === 'Groups'
    && state.localesCount >= 2 && state.titleZh === '群智讯 QZTIM'
    && state.railItems >= 3 && state.chatPanel
    && state.settingsPanel && state.avatarRendered
    && !!state.status && !state.status.includes('正在初始化') && !state.status.includes('失败');

  // 附带观察局域网发现结果（不影响通过判定）
  try {
    await cdpEvaluate(page.webSocketDebuggerUrl, `document.querySelector('[data-view="contacts"]').click()`);
    await sleep(900);
    const peers = await cdpEvaluate(page.webSocketDebuggerUrl,
      `JSON.stringify([...document.querySelectorAll('#listContacts .list-item')].map(e => e.innerText.replace(/\\n/g, ' | ')))`);
    console.log('发现的局域网用户：', peers);
  } catch (_) { /* 仅观察，忽略 */ }
  console.log(ok ? '\nPASS  界面与本地 API 已就绪' : '\nFAIL  界面状态异常');
  if (log.trim()) console.log('\n应用日志：\n' + log.trim());
  child.kill();
  setTimeout(() => process.exit(ok ? 0 : 1), 500);
}

main().catch((err) => {
  console.error('FAIL ', err.message);
  if (log.trim()) console.error('\n应用日志：\n' + log.trim());
  child.kill();
  setTimeout(() => process.exit(1), 500);
});
