'use strict';

/**
 * 全局快捷键工具（纯函数，不依赖 Electron）。
 * 主进程用于注册 / 持久化，scripts/selftest.js 用于回环校验。
 */

const DEFAULT_HOTKEY = 'Ctrl+Alt+Q';
const FALLBACK_HOTKEYS = ['Ctrl+Alt+W', 'Ctrl+Alt+L', 'Ctrl+Alt+M', 'Ctrl+Alt+Space'];

const MODIFIER_ALIASES = {
  ctrl: 'Ctrl', control: 'Ctrl', commandorcontrol: 'Ctrl',
  cmd: 'Meta', command: 'Meta', meta: 'Meta', super: 'Meta', win: 'Meta',
  alt: 'Alt', option: 'Alt',
  shift: 'Shift',
};
const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Meta'];

const KEY_ALIASES = {
  ' ': 'Space', space: 'Space', spacebar: 'Space',
  esc: 'Escape', escape: 'Escape', return: 'Enter', enter: 'Enter',
  del: 'Delete', delete: 'Delete', ins: 'Insert', insert: 'Insert',
  backspace: 'Backspace', tab: 'Tab',
  arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right',
  up: 'Up', down: 'Down', left: 'Left', right: 'Right',
  plus: 'Plus', minus: 'Minus',
};
const NAMED_KEYS = [
  'Space', 'Escape', 'Enter', 'Delete', 'Insert', 'Backspace', 'Tab',
  'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown',
  'Plus', 'Minus', 'PrintScreen', 'NumLock', 'ScrollLock', 'Pause',
];

function canonicalKey(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  if (KEY_ALIASES[lower]) return KEY_ALIASES[lower];
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower.toUpperCase();
  if (/^digit[0-9]$/.test(lower)) return lower.slice(5);
  if (/^key[a-z]$/.test(lower)) return lower.slice(3).toUpperCase();
  if (s.length === 1) return s.toUpperCase();
  const named = NAMED_KEYS.find((k) => k.toLowerCase() === lower);
  return named || (s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
}

/** 把用户输入的组合键统一成 "Ctrl+Alt+K" 形式；非法返回 null */
function normalizeHotkey(input) {
  const parts = String(input || '').split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const mods = new Set();
  let main = null;
  for (const part of parts) {
    const mod = MODIFIER_ALIASES[part.toLowerCase()];
    if (mod) { mods.add(mod); continue; }
    if (main) return null; // 不允许多个主键
    main = canonicalKey(part);
  }
  if (!main || mods.size === 0) return null;
  const ordered = MODIFIER_ORDER.filter((m) => mods.has(m));
  return [...ordered, main].join('+');
}

/** 校验并给出可直接落盘的规范化值 */
function validateHotkey(input) {
  const value = normalizeHotkey(input);
  if (!value) {
    return {
      ok: false,
      value: '',
      reason: '格式无效：需至少一个修饰键（Ctrl / Alt / Shift）加一个按键，例如 Ctrl+Alt+K',
    };
  }
  return { ok: true, value, reason: '' };
}

/** 转成 Electron globalShortcut 能识别的 accelerator */
function toAccelerator(text) {
  const normalized = normalizeHotkey(text) || DEFAULT_HOTKEY;
  return normalized.split('+').map((part) => {
    if (part === 'Ctrl') return 'CommandOrControl';
    if (part === 'Meta') return 'Command';
    return part;
  }).join('+');
}

module.exports = {
  DEFAULT_HOTKEY, FALLBACK_HOTKEYS,
  normalizeHotkey, validateHotkey, toAccelerator, canonicalKey,
};
