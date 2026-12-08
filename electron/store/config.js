'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { randomAvatar } = require('../assets/avatars');

function systemUserName() {
  try { return os.userInfo().username || ''; } catch (_) { return ''; }
}

// 旧版数据目录名，仅用于升级迁移（不再作为品牌露出）
const LEGACY_DIR_NAME = 'LanQ';

function dataDirFor(name) {
  if (process.platform === 'linux') {
    return process.env.XDG_CONFIG_HOME
      ? path.join(process.env.XDG_CONFIG_HOME, name)
      : path.join(os.homedir(), '.config', name);
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), name);
  }
  return path.join(os.homedir(), `.${name}`);
}

function defaultDataDir() {
  const dir = dataDirFor('QZTIM');
  // 旧版升级：新目录尚未创建时沿用旧目录，避免历史消息丢失
  try {
    const legacy = dataDirFor(LEGACY_DIR_NAME);
    if (!fs.existsSync(dir) && fs.existsSync(legacy)) return legacy;
  } catch (_) { /* ignore */ }
  return dir;
}

const DEFAULTS = {
  nickname: systemUserName() || '用户',   // 未设置时默认使用系统登录用户名
  avatar: '',                       // dataURL，为空时初始化随机选一个内置头像
  group: '',                        // 分组名（IPMSG 标准字段，IPMSG/iptux 按此分组显示）
  user: systemUserName() || 'user',
  host: os.hostname(),
  port: 2425,
  encoding: 'gbk',                  // gbk = 兼容原版兼容客户端中文；utf8 = 对端支持 UTF8OPT 时可用
  broadcastAddrs: [],               // 额外广播地址（跨网段/特殊网络时手动添加）
  mcastAddr: '239.255.42.42',       // 群聊室组播地址（组播式群聊，发一次全群收到）
  mcastPort: 0,                     // 0 = 跟随 port；组播不通时自动降级为逐成员单播
  feiqGroupEnabled: true,           // 原版兼容客户端加密群聊室（226.81.9.8 组播）收发
  feiqMac: '',                      // 兼容加密群加密 key（12 位 MAC，留空 = 自动取本机网卡 MAC）
  downloadDir: path.join(os.homedir(), 'Downloads', 'QZTIM'),
  // QZTIM_DATA_DIR 可覆盖默认数据目录（兼容旧 LANQ_DATA_DIR；便携运行 / 自动化测试用）
  dataDir: process.env.QZTIM_DATA_DIR || process.env.LANQ_DATA_DIR || defaultDataDir(),
  extEnabled: true,                 // 广播包携带昵称/头像扩展（关闭可提升与原版客户端的兼容纯净度）
  hotkey: 'Ctrl+Alt+Q',             // 全局快捷键（被占用时自动尝试备用组合）
  autoDownload: false,              // 收到文件是否自动下载
  theme: 'light',
  locale: 'zh-CN',                  // 界面语言；详见 electron/i18n/locales/
};

function configPath(dataDir) {
  return path.join(dataDir || DEFAULTS.dataDir, 'config.json');
}

function readConfig(dir) {
  try {
    const file = configPath(dir);
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch (_) {
    // 配置损坏时不阻塞启动，回退默认值
  }
  return {};
}

function loadConfig(dataDir) {
  const base = dataDir || DEFAULTS.dataDir;
  let stored = readConfig(base);
  // 默认目录里的 config.json 可作为「数据目录指针」，指向用户改过的实际目录
  const target = stored.dataDir || base;
  if (target !== base) stored = { ...stored, ...readConfig(target) };
  const cfg = { ...DEFAULTS, ...stored, dataDir: dataDir || stored.dataDir || DEFAULTS.dataDir };
  // 首次运行：昵称回退到登录用户名，头像随机选一个内置卡通头像，并立即持久化
  let dirty = false;
  if (!cfg.nickname) { cfg.nickname = systemUserName() || '用户'; dirty = true; }
  if (!cfg.avatar) { cfg.avatar = randomAvatar(); dirty = true; }
  // 旧版默认下载目录迁移（仅在仍指向旧默认值时）
  if (cfg.downloadDir === path.join(os.homedir(), 'Downloads', LEGACY_DIR_NAME)) {
    cfg.downloadDir = DEFAULTS.downloadDir;
    dirty = true;
  }
  if (dirty) saveConfig(cfg);
  return cfg;
}

function saveConfig(config, targetDir) {
  const dir = targetDir || config.dataDir || DEFAULTS.dataDir;
  fs.mkdirSync(dir, { recursive: true });
  const file = configPath(dir);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

module.exports = { DEFAULTS, defaultDataDir, configPath, loadConfig, saveConfig, systemUserName };
