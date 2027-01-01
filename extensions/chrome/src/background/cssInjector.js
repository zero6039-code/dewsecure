import { getSettings } from './settings.js';
import { isFinancialSite } from './cosmeticRules.js';
import { siteRulesFor } from './siteCosmetics.js';

export function initCssInjector() {
  chrome.webNavigation.onCommitted.addListener(async (d) => {
    if (!/^https?:/.test(d.url)) return;
    const host = new URL(d.url).hostname;
    const s = await getSettings();
    // 白名单按顶层页面判断，规则按框架自己的域名匹配
    let top = host;
    if (d.frameId !== 0) {
      const frame = await chrome.webNavigation.getFrame({ tabId: d.tabId, frameId: 0 }).catch(() => null);
      try { top = new URL(frame.url).hostname; } catch { return; }
    }
    const allowed = [...(s.whitelist || []), ...(s.tempWhitelist || [])];
    const match = (h) => allowed.some((x) => h === x || h.endsWith('.' + x));
    if (match(top) || match(host) || isFinancialSite(top) || isFinancialSite(host)) return;
    const target = { tabId: d.tabId, frameIds: [d.frameId] };

    const files = [];
    if (d.frameId === 0) {
      if (s.hideAdPlaceholders !== false) files.push('src/css/ads.css');
      if (s.hideCookieNotices !== false) files.push('src/css/cookie.css');
    }
    if (files.length) chrome.scripting.insertCSS({ target: { tabId: d.tabId, allFrames: true }, files, origin: 'USER' }).catch(() => {});

    if (s.hideAdPlaceholders === false || s.dnrEnabled === false) return;
    const { css, ext } = await siteRulesFor(host);
    if (css) chrome.scripting.insertCSS({ target, css, origin: 'USER' }).catch(() => {});
    if (!ext.length) return;
    try {
      await chrome.scripting.executeScript({ target, files: ['src/cosmetic/extended.js'], injectImmediately: true });
      await chrome.scripting.executeScript({ target, func: (rules) => globalThis.__dewExtendedCss?.(rules), args: [ext], injectImmediately: true });
    } catch { /* 页面已跳走或不允许注入 */ }
  });
}
