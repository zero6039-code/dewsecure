import { getSettings } from './settings.js';
import { isFinancialSite } from './cosmeticRules.js';
export function initCssInjector() {
  chrome.webNavigation.onCommitted.addListener(async (d) => {
    if (d.frameId !== 0 || !/^https?:/.test(d.url)) return;
    const host = new URL(d.url).hostname;
    const s = await getSettings();
    const match = (x) => host === x || host.endsWith('.' + x);
    if ((s.whitelist||[]).some(match) || (s.tempWhitelist||[]).some(match) || isFinancialSite(host)) return;
    const files = [];
    if (s.hideAdPlaceholders !== false) files.push('src/css/ads.css');
    if (s.hideCookieNotices !== false) files.push('src/css/cookie.css');
    if (!files.length) return;
    chrome.scripting.insertCSS({ target: { tabId: d.tabId, allFrames: true }, files, origin: 'USER' }).catch(() => {});
  });
}
