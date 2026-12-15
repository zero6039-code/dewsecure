import { state } from './content/state.js';
import { initPerformanceMonitor } from './content/performance.js';
import { analyzePageForPhishing, checkBitB } from './content/heuristics.js';
import { initQRScanner } from './content/qrScanner.js';
import { sanitizeForLLM } from './content/sanitizeForLLM.js';
(function () {
    'use strict';

    const hostname = window.location.hostname;
    const inList = (h, list) => list.some(d => h === d || h.endsWith('.' + d));
    if (
        hostname === 'dewsecure.com' || hostname.endsWith('.dewsecure.com') ||
        hostname === 'localhost' || hostname === '127.0.0.1'
    ) {
        console.log('[DewSecure] 官方域名与本地环境，已自动跳过内容清理。');
        return;
    }

    // isolated world 防重复（页面不可探测）
    if (window.__dewsecureInjected) return;

    const SPA_SAFE_LIST = ['wired.com', 'forbes.com'];
    if (inList(window.location.hostname, SPA_SAFE_LIST)) {
        console.warn('[DewSecure] 检测到复杂 SPA 站点，已自动豁免 DOM 清理以防止白屏。');
        return;
    }

    window.__dewsecureInjected = true;

    // 私有通道握手状态：收到主世界 ACK 前持续重试
    let portAcked = false;

    function connectPage() {
        if (state.toPage && portAcked) return;
        try {
            const ch = new MessageChannel();
            state.toPage = ch.port1;
            ch.port1.onmessage = (ev) => {
                if (ev.data && ev.data.type === 'DEWSECURE_PORT_ACK') {
                    portAcked = true;
                    return;
                }
                if (ev.data && ev.data.type === 'DEWSECURE_STAT_INCREMENT') {
                    safeSendMessage({ type: 'DOM_AD_HIDDEN', url: window.location.href });
                }
            };
            const targetOrigin = location.origin === 'null' ? '*' : location.origin;
            window.postMessage({ type: 'DEWSECURE_PORT_INIT' }, targetOrigin, [ch.port2]);
        } catch (e) {
            console.warn('[DewSecure] 建立私有通道失败:', e);
        }
    }

    window.addEventListener('message', (e) => {
        if (e.source === window && e.data && e.data.type === 'DEW_HELLO') {
            if (!portAcked) connectPage();
        }
    }, { once: false });

    connectPage();
    // 重试直到收到 ack（主世界晚于内容脚本执行时兜底）
    const retryTimer = setInterval(() => {
        if (portAcked) { clearInterval(retryTimer); return; }
        connectPage();
    }, 200);
    setTimeout(() => clearInterval(retryTimer), 5000);

    function safeSendMessage(msg) {
        try {
            if (chrome.runtime && chrome.runtime.id) {
                chrome.runtime.sendMessage(msg).catch(() => {});
            }
        } catch (e) {}
    }

    initPerformanceMonitor(safeSendMessage);

    async function init() {
        const hostname = window.location.hostname;
        const QR_SKIP_HOSTS = [
            'accounts.google.com',
            'login.microsoftonline.com',
            'appleid.apple.com',
            'github.com'
        ];
        const shouldSkipQR = QR_SKIP_HOSTS.some(d => hostname === d || hostname.endsWith('.' + d));

        const skipDomains = ['google.com', 'youtube.com', 'facebook.com', 'twitter.com', 'x.com', 'instagram.com', 'wired.com'];
        const isSkipDomain = skipDomains.some(d => window.location.hostname === d || window.location.hostname === 'www.' + d);

        if (isSkipDomain) {
            console.log('[DewSecure] 核心站点豁免 DOM 清理，防止 SPA 崩溃。');
            return;
        }

        let __wlHit = false;
        try {
            const __wlGet = await chrome.storage.local.get('dewsecure_settings');
            const __wlSet = __wlGet.dewsecure_settings || {};
            const __wlHost = window.location.hostname;
            const __wlMatch = d => __wlHost === d || __wlHost.endsWith('.' + d);
            if ((__wlSet.whitelist || []).some(__wlMatch) || (__wlSet.tempWhitelist || []).some(__wlMatch)) {
                document.documentElement.setAttribute('data-dewsecure-paused', 'true');
                console.log('[DewSecure] 命中白名单（前置），跳过 GET_SETTINGS。');
                if (state.toPage) state.toPage.postMessage({ type: 'DEWSECURE_PAUSE' });
                __wlHit = true;
            }
        } catch (e) {}
        if (!__wlHit) try {
            chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, async (settings) => {
                if (chrome.runtime.lastError || !settings) return;

                const host = window.location.hostname;
                const m = d => host === d || host.endsWith('.' + d);
                if ((settings.whitelist || []).some(m) || (settings.tempWhitelist || []).some(m)) {
                    document.documentElement.setAttribute('data-dewsecure-paused', 'true');
                    console.log('[DewSecure] 命中白名单，已停止注入 CSS 与 Hook。');
                    if (state.toPage) state.toPage.postMessage({ type: 'DEWSECURE_PAUSE' });
                    return;
                }

                const safeSettings = {
                    antiHijackEnabled: settings.antiHijackEnabled,
                    antiBypassEnabled: settings.antiBypassEnabled,
                    blockSocialTrackers: settings.blockSocialTrackers
                };
                if (state.toPage) state.toPage.postMessage({ type: 'DEWSECURE_SETTINGS', settings: safeSettings });

                chrome.runtime.sendMessage({ type: 'GET_I18N_DICT' }, (r) => {
                    if (chrome.runtime.lastError || !r?.dict) return;
                    state.contentDict = r.dict;
                    if (state.toPage) state.toPage.postMessage({ type: 'DEWSECURE_I18N', dict: state.contentDict });
                });

                setTimeout(() => {
                    try { analyzePageForPhishing(); } catch (e) { console.warn(e); }
                }, 1000);

                let timer;
                const observer = new MutationObserver(() => {
                    clearTimeout(timer);
                    timer = setTimeout(() => {
                        try {
                            checkBitB();
                            analyzePageForPhishing();
                        } catch (e) {}
                    }, 500);
                });
                observer.observe(document.documentElement, { childList: true, subtree: true });

                setTimeout(() => {
                    const FINANCE = ['bank', 'paypal', 'chase', 'visa', 'mastercard', 'stripe', 'alipay', 'binance', 'coinbase'];
                    const isFinance = FINANCE.some(k => host.includes(k));

                    if ((settings.hideCookieNotices !== false || settings.hideAdPlaceholders !== false) && !isFinance) {
                        const link = document.createElement('link');
                        link.rel = 'stylesheet';
                        link.href = chrome.runtime.getURL('src/content.css');
                        link.id = '__dewsecure_style_all';
                        document.head.appendChild(link);

                        setTimeout(() => {
                            if (document.body && window.getComputedStyle(document.body).overflow === 'hidden') {
                                document.body.style.setProperty('overflow', 'auto', 'important');
                                document.documentElement.style.setProperty('overflow', 'auto', 'important');
                            }
                        }, 1000);
                    }
                }, 100);

                if (!shouldSkipQR) {
                    initQRScanner();
                }
            });
        } catch(e) {}

        try {
            if (!shouldSkipQR) {
                initQRScanner();
            }
        } catch (e) {
            console.error('[DewSecure] 启动二维码扫描器失败:', e);
        }
    }

    init();
})();
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'TOGGLE_PROTECTION') {
        if (msg.enabled === false) {
            document.documentElement.setAttribute('data-dewsecure-paused', 'true');
            const s1 = document.getElementById('__dewsecure_style_all');
            if (s1) s1.remove();
            if (document.body) {
                document.body.style.setProperty('overflow', 'auto', 'important');
                document.documentElement.style.setProperty('overflow', 'auto', 'important');
            }
            console.warn('[DewSecure] 已动态挂起，还原网页状态。');
        } else {
            location.reload();
        }
        sendResponse({ ok: true });
    }

    if (msg.type === 'I18N_CHANGED') {
        (async () => {
            try {
                const dict = await new Promise(resolve => {
                    chrome.runtime.sendMessage({ type: 'GET_I18N_DICT' }, r => {
                        if (chrome.runtime.lastError || !r?.dict) resolve(null);
                        else resolve(r.dict);
                    });
                });
                if (dict) {
                    state.contentDict = dict;
                    if (state.toPage) state.toPage.postMessage({ type: 'DEWSECURE_I18N', dict: state.contentDict });
                    console.log('[DewSecure] 网站端警告语言已实时更新');
                }
            } catch (e) {
                console.warn('[DewSecure] 语言切换失败', e);
            }
            sendResponse({ ok: true });
        })();
        return true;
    }
});
