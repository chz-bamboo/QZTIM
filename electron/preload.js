'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 注意：Electron 20+ 的 preload 默认运行在沙箱中，不能 require 本地模块。
// 内置头像由主进程通过 app:bootstrap 下发（见 core.js）。
contextBridge.exposeInMainWorld('qztim', {
  defaultHotkey: 'Ctrl+Alt+Q',
  updateHotkey: (h) => ipcRenderer.invoke('hotkey:update', h),
  getHotkey: () => ipcRenderer.invoke('hotkey:get'),
  suspendHotkey: () => ipcRenderer.invoke('hotkey:suspend'),
  resumeHotkey: () => ipcRenderer.invoke('hotkey:resume'),
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  updateConfig: (patch) => ipcRenderer.invoke('config:update', patch),
  refreshPeers: () => ipcRenderer.invoke('peers:refresh'),
  sendText: (peerId, text) => ipcRenderer.invoke('chat:send-text', peerId, text),
  broadcastText: (text) => ipcRenderer.invoke('chat:broadcast', text),
  sendFiles: (peerId, paths, text) => ipcRenderer.invoke('chat:send-files', peerId, paths, text),
  history: (peerId, beforeId) => ipcRenderer.invoke('chat:history', peerId, beforeId),
  markRead: (peerId) => ipcRenderer.invoke('chat:mark-read', peerId),
  clearHistory: (peerId) => ipcRenderer.invoke('chat:clear', peerId),
  listGroups: () => ipcRenderer.invoke('group:list'),
  getGroup: (id) => ipcRenderer.invoke('group:get', id),
  createGroup: (args) => ipcRenderer.invoke('group:create', args),
  updateGroup: (id, patch) => ipcRenderer.invoke('group:update', id, patch),
  joinGroup: (id) => ipcRenderer.invoke('group:join', id),
  leaveGroup: (id) => ipcRenderer.invoke('group:leave', id),
  deleteGroup: (id) => ipcRenderer.invoke('group:delete', id),
  joinFeiqGroup: (id) => ipcRenderer.invoke('group:join-feiq', id),
  downloadFile: (args) => ipcRenderer.invoke('file:download', args),
  openPath: (p) => ipcRenderer.invoke('file:open', p),
  pickFiles: () => ipcRenderer.invoke('dialog:pick-files'),
  pickDir: () => ipcRenderer.invoke('dialog:pick-dir'),
  openDataDir: () => ipcRenderer.invoke('app:open-data-dir'),
  onEvent: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('app:event', listener);
    return () => ipcRenderer.removeListener('app:event', listener);
  },
  rendererReady: () => ipcRenderer.invoke('app:renderer-ready'),
  // 语言包：列表 / 当前语言 / 切换（切换后主进程会广播 i18n 事件）
  i18nInfo: () => ipcRenderer.invoke('i18n:info'),
  setLocale: (locale) => ipcRenderer.invoke('i18n:set', locale),
});
