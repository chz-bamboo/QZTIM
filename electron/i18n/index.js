'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_LOCALE = 'zh-CN';
const LOCALES_DIR = path.join(__dirname, 'locales');
const cache = new Map();

/** 列出可用语言：[{ code, name }]；新增语言只需在 locales/ 下放一个 <code>.json */
function list() {
  const out = [];
  try {
    for (const file of fs.readdirSync(LOCALES_DIR)) {
      if (!file.endsWith('.json')) continue;
      const code = file.slice(0, -5);
      const dict = load(code);
      if (dict) out.push({ code, name: dict['meta.name'] || code });
    }
  } catch (_) { /* ignore */ }
  return out;
}

function load(code) {
  const key = String(code || '');
  if (cache.has(key)) return cache.get(key);
  let dict = null;
  try {
    const file = path.join(LOCALES_DIR, `${key}.json`);
    if (fs.existsSync(file)) dict = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) { /* ignore */ }
  cache.set(key, dict);
  return dict;
}

function bundle(code) {
  return load(code) || load(DEFAULT_LOCALE) || {};
}

/** 翻译：{name} 占位符用 vars.name 替换；缺键回退默认语言，再缺则返回键名 */
function t(code, key, vars) {
  const dict = bundle(code);
  const base = load(DEFAULT_LOCALE) || {};
  let text = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : base[key];
  if (text === undefined) return key;
  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) {
      text = String(text).split(`{${k}}`).join(v == null ? '' : String(v));
    }
  }
  return text;
}

module.exports = { DEFAULT_LOCALE, LOCALES_DIR, list, load, bundle, t };
