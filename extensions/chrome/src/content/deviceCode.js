// 设备码钓鱼：攻击者让受害者在“真正的”官方页面输入一串代码，从而授权攻击者的设备。
// 网址和页面都是真的，任何拦截规则都发现不了，只能在输入代码前提醒一句。
const PAGES = [
    ['login.microsoftonline.com', /^\/common\/oauth2(\/v2\.0)?\/deviceauth/],
    ['login.microsoft.com', /^\/device/],
    ['microsoft.com', /^\/(devicelogin|link)\b/],
    ['www.microsoft.com', /^\/(devicelogin|link)\b/],
    ['login.live.com', /^\/oauth20_remoteconnect\.srf/],
    ['google.com', /^\/device\b/],
    ['www.google.com', /^\/device\b/],
    ['accounts.google.com', /^\/o\/oauth2\/device/],
    ['github.com', /^\/login\/device\b/],
];

export const isDeviceCodePage = (host, path) => PAGES.some(([h, re]) => h === host && re.test(path));

export function initDeviceCodeWarning() {
    if (window.top !== window || !isDeviceCodePage(location.hostname, location.pathname)) return;
    const show = () => {
        const host = document.createElement('aside');
        host.style.cssText = 'all:initial;position:fixed;left:0;right:0;top:0;z-index:2147483647;display:block';
        const bar = document.createElement('div');
        bar.style.cssText = 'background:#b45309;color:#fff;font:14px/1.5 system-ui,sans-serif;padding:10px 16px;display:flex;gap:16px;justify-content:space-between;align-items:center';
        const text = document.createElement('span');
        text.textContent = chrome.i18n.getMessage('deviceCodeWarning');
        const close = document.createElement('button');
        close.textContent = '×';
        close.style.cssText = 'background:none;border:1px solid #fff;color:#fff;border-radius:4px;cursor:pointer;padding:0 10px';
        close.addEventListener('click', () => host.remove());
        bar.append(text, close);
        host.attachShadow({ mode: 'closed' }).append(bar);
        document.documentElement.append(host);
    };
    if (document.body) show(); else document.addEventListener('DOMContentLoaded', show, { once: true });
}
