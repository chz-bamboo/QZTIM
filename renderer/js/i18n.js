'use strict';

/**
 * 渲染进程语言包：文案全部来自 electron/i18n/locales/*.json（由主进程下发）。
 * 新增语言只需添加对应 JSON 文件，界面语言下拉框会自动出现，无需改动前端代码。
 */
(function () {
  let locale = 'zh-CN';
  let messages = {};
  let locales = [];
  const listeners = [];

  function t(key, vars) {
    let text = Object.prototype.hasOwnProperty.call(messages, key) ? messages[key] : key;
    if (vars && typeof vars === 'object') {
      for (const [k, v] of Object.entries(vars)) {
        text = String(text).split(`{${k}}`).join(v == null ? '' : String(v));
      }
    }
    return text;
  }

  function applyStatic() {
    document.title = t('app.title');
    document.documentElement.lang = locale;
    // 静态节点：data-i18n 文本，data-i18n-ph 占位符，data-i18n-title 提示
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml); });
    document.querySelectorAll('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); });
  }

  function setBundle(payload) {
    if (!payload) return;
    locale = payload.locale || locale;
    messages = payload.messages || messages;
    locales = payload.locales || locales;
    applyStatic();
    for (const fn of listeners.slice()) {
      try { fn(locale); } catch (_) { /* ignore */ }
    }
  }

  window.QZTI18n = {
    t,
    getLocale: () => locale,
    getLocales: () => locales.slice(),
    setBundle,
    applyStatic,
    onChange: (fn) => { listeners.push(fn); return () => {
      const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1);
    }; },
  };
})();
