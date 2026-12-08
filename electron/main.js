'use strict';

const fs = require('fs');
const path = require('path');
const {
  app, BrowserWindow, ipcMain, dialog, shell,
  globalShortcut, Tray, Menu, nativeImage,
} = require('electron');
const { AppCore } = require('./core');
const i18n = require('./i18n');

const isDev = process.argv.includes('--dev');
let locale = i18n.DEFAULT_LOCALE;
const tr = (key, vars) => i18n.t(locale, key, vars);
const core = new AppCore();
const {
  DEFAULT_HOTKEY, FALLBACK_HOTKEYS, normalizeHotkey, validateHotkey, toAccelerator,
} = require('./hotkey');
let win = null;
let tray = null;
let readyPromise = null;
let rendererReady = false;
let isQuitting = false;
let activeHotkey = '';          // 当前实际生效的组合
let configuredHotkey = '';      // config.json 里保存的组合
let shortcutSuspended = false;  // 录制期间临时注销，避免按键被系统拦截
const pendingEvents = [];

function iconPath() {
  const p = path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  return fs.existsSync(p) ? p : undefined;
}

// 单实例：避免两个进程同时监听 UDP/TCP 2425
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.whenReady().then(async () => {
    createWindow();
    core.on('ui-event', ({ type, payload }) => sendEvent(type, payload));
    createTray();
    readyPromise = core.init().catch((err) => {
      sendEvent('toast', { level: 'error', text: tr('main.initFailMain', { err: err.message }) });
      return null;
    });
    // 必须等配置加载完成再注册：否则 core.config 尚未赋值，
    // 会永远回退到默认组合，导致用户在 config.json / 设置页里改的快捷键重启后失效。
    await readyPromise;
    configuredHotkey = normalizeHotkey(core.config && core.config.hotkey) || DEFAULT_HOTKEY;
    locale = core.config && core.config.locale ? core.config.locale : i18n.DEFAULT_LOCALE;
    refreshLocale();
    registerShortcut(configuredHotkey);
  });
}

/** 语言切换后同步主进程可见文案（窗口标题 / 托盘 / 菜单） */
function refreshLocale() {
  if (win && !win.isDestroyed()) win.setTitle(tr('app.title'));
  if (!tray || tray.isDestroyed()) return;
  updateTrayTooltip();
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: tr('main.trayToggle'), click: toggleWindow },
    { type: 'separator' },
    { label: tr('main.trayQuit', { app: tr('app.title') }), click: () => { isQuitting = true; app.quit(); } },
  ]));
}

function sendEvent(type, payload) {
  const evt = { type, payload };
  // 渲染进程尚未注册监听时先缓存，避免丢失上线/消息事件
  if (!rendererReady || !win || win.isDestroyed()) { pendingEvents.push(evt); return; }
  win.webContents.send('app:event', evt);
}

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (!win.isVisible()) win.show();
  if (win.isMinimized()) win.restore();
  win.focus();
}

function toggleWindow() {
  if (!win || win.isDestroyed()) return;
  // 类似微信：快捷键在「显示并置前」与「隐藏到托盘」之间切换
  if (win.isVisible() && win.isFocused()) win.hide();
  else showWindow();
}

/** 注册全局快捷键：优先使用用户设定，被占用时依次尝试备用组合 */
function registerShortcut(requested) {
  const wanted = normalizeHotkey(requested || configuredHotkey) || DEFAULT_HOTKEY;
  configuredHotkey = wanted;
  try { globalShortcut.unregisterAll(); } catch (_) { /* ignore */ }
  activeHotkey = '';
  if (!shortcutSuspended) {
    const candidates = [wanted, ...FALLBACK_HOTKEYS.filter((h) => h !== wanted)];
    for (const c of candidates) {
      let ok = false;
      try { ok = globalShortcut.register(toAccelerator(c), toggleWindow); } catch (_) { /* ignore */ }
      if (ok) { activeHotkey = c; break; }
    }
  }
  updateTrayTooltip();
  sendEvent('hotkey', { requested: wanted, active: activeHotkey, ok: !!activeHotkey, suspended: shortcutSuspended });
  if (shortcutSuspended) return false;
  if (!activeHotkey) {
    sendEvent('toast', { level: 'warn', text: tr('main.hotkeyAllBusy') });
  } else if (activeHotkey !== wanted) {
    sendEvent('toast', {
      level: 'warn',
      text: tr('main.hotkeyFallback', { wanted, active: activeHotkey }),
    });
  }
  return !!activeHotkey;
}

function updateTrayTooltip() {
  if (!tray || tray.isDestroyed()) return;
  const shown = activeHotkey || configuredHotkey || DEFAULT_HOTKEY;
  tray.setToolTip(tr('main.trayTooltip', { app: tr('app.title'), hotkey: shown }));
}

function createTray() {
  const p = iconPath();
  if (!p) return;
  try {
    const img = nativeImage.createFromPath(p);
    if (img.isEmpty()) return;
    tray = new Tray(img.resize({ width: 16, height: 16 }));
    updateTrayTooltip();
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: tr('main.trayToggle'), click: toggleWindow },
      { type: 'separator' },
      { label: tr('main.trayQuit', { app: tr('app.title') }), click: () => { isQuitting = true; app.quit(); } },
    ]));
    tray.on('double-click', toggleWindow);
  } catch (err) {
    // 部分 Linux 桌面缺少托盘实现，快捷键仍可用
    tray = null;
    console.warn('[qztim] 托盘不可用:', err.message);
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 920,
    minHeight: 600,
    title: tr('app.title'),
    icon: iconPath(),
    backgroundColor: '#f5f6f8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  if (isDev) win.webContents.openDevTools({ mode: 'detach' });

  // 点关闭按钮隐藏到托盘，不退出（托盘菜单里可真正退出）
  win.on('close', (e) => {
    if (!isQuitting) { e.preventDefault(); win.hide(); }
  });
  win.on('closed', () => { win = null; });
}

app.on('window-all-closed', () => {
  // 常驻托盘，不自动退出；macOS 也保持一致行为
});
app.on('before-quit', () => {
  isQuitting = true;
  try { globalShortcut.unregisterAll(); } catch (_) { /* ignore */ }
  if (tray) { try { tray.destroy(); } catch (_) { /* ignore */ } tray = null; }
  core.shutdown();
});

function register(channel, handler) {
  ipcMain.handle(channel, async (_e, ...args) => {
    if (readyPromise) await readyPromise;
    return handler(...args);
  });
}

ipcMain.handle('hotkey:update', async (_e, hotkey) => {
  const v = validateHotkey(hotkey);
  if (!v.ok) {
    return {
      ok: false, active: activeHotkey, value: configuredHotkey,
      reason: v.reason === 'format' ? tr('settings.hotkeyInvalid') : v.reason,
    };
  }
  if (readyPromise) await readyPromise;
  // 统一在这里落盘：避免只改了运行时注册，重启后又回到旧值
  try {
    core.saveConfigPatch({ hotkey: v.value });
  } catch (err) {
    return { ok: false, active: activeHotkey, value: configuredHotkey, reason: tr('main.saveHotkeyFail', { err: err.message }) };
  }
  shortcutSuspended = false;
  const ok = registerShortcut(v.value);
  return { ok, active: activeHotkey, value: v.value, reason: ok ? '' : tr('main.allBusy') };
});

ipcMain.handle('hotkey:get', () => ({ configured: configuredHotkey, active: activeHotkey }));

// 录制期间临时注销全局快捷键，否则按下当前生效的组合会被系统直接拦截，录不到按键
ipcMain.handle('hotkey:suspend', () => {
  shortcutSuspended = true;
  try { globalShortcut.unregisterAll(); } catch (_) { /* ignore */ }
  activeHotkey = '';
  updateTrayTooltip();
  sendEvent('hotkey', { requested: configuredHotkey, active: '', ok: false, suspended: true });
  return true;
});

ipcMain.handle('hotkey:resume', () => {
  shortcutSuspended = false;
  return registerShortcut(configuredHotkey);
});

ipcMain.handle('app:renderer-ready', () => {
  rendererReady = true;
  if (win && !win.isDestroyed()) {
    for (const evt of pendingEvents) win.webContents.send('app:event', evt);
  }
  pendingEvents.length = 0;
  return true;
});

register('i18n:info', () => ({
  locale,
  locales: i18n.list(),
  messages: i18n.bundle(locale),
}));

// 切换语言：落盘 → 主进程文案同步 → 通知渲染进程即时重绘
register('i18n:set', (code) => {
  const next = String(code || '');
  if (!i18n.load(next)) return { ok: false, locale };
  locale = next;
  core.saveConfigPatch({ locale: next });
  refreshLocale();
  const payload = { locale, locales: i18n.list(), messages: i18n.bundle(locale) };
  sendEvent('locale', payload);
  return { ok: true, ...payload };
});

register('app:bootstrap', () => core.bootstrap());
register('config:update', (patch) => core.updateConfig(patch));
register('peers:refresh', () => { core.refreshPeers(); return true; });
register('chat:send-text', (peerId, text) => core.sendText(peerId, text));
register('chat:broadcast', (text) => core.broadcastText(text));
register('chat:send-files', (peerId, paths, text) => core.sendFiles(peerId, paths, text));
register('chat:history', (peerId, beforeId) => core.getHistory(peerId, beforeId));
register('chat:mark-read', (peerId) => { core.markRead(peerId); return true; });
register('chat:clear', (peerId) => { core.clearHistory(peerId); return true; });
register('group:list', () => core.listGroups());
register('group:get', (id) => core.getGroup(id));
register('group:create', (args) => core.createGroup(args || {}));
register('group:update', (id, patch) => core.updateGroup(id, patch || {}));
register('group:join', (id) => core.joinGroup(id));
register('group:leave', (id) => core.leaveGroup(id));
register('group:delete', (id) => core.deleteGroup(id));
register('group:join-feiq', (id) => core.joinFeiqGroup(id));
register('file:download', (args) => core.downloadFile(args));
register('file:open', async (p) => {
  if (!p) return tr('main.openFileEmpty');
  const r = await shell.openPath(p);
  return r || 'ok';
});
register('app:open-data-dir', () => {
  const dir = core.openDataDir();
  shell.openPath(dir);
  return dir;
});
register('dialog:pick-files', async () => {
  if (!win) return [];
  const r = await dialog.showOpenDialog(win, {
    title: tr('main.pickFilesTitle'),
    properties: ['openFile', 'multiSelections'],
  });
  return r.canceled ? [] : r.filePaths;
});
register('dialog:pick-dir', async () => {
  if (!win) return '';
  const r = await dialog.showOpenDialog(win, {
    title: tr('main.pickDirTitle'),
    properties: ['openDirectory', 'createDirectory'],
  });
  return r.canceled ? '' : r.filePaths[0];
});
