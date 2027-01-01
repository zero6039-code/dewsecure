import { state } from './content/state.js';
import { initPerformanceMonitor } from './content/performance.js';
import { analyzePageForPhishing, checkBitB } from './content/heuristics.js';
import { initQRScanner } from './content/qrScanner.js';
import { sanitizeForLLM } from './content/sanitizeForLLM.js';
import { isFinancialSite } from './background/cosmeticRules.js';
import { autoRejectCookies } from './content/autoConsent.js';
import { initOverlayCleaner } from './content/overlayCleaner.js';
import { initUnwrapLinks } from './content/unwrapLinks.js';
import { initProcedural } from './content/proceduralCosmetic.js';
import { initDeviceCodeWarning } from './content/deviceCode.js';
import { initReportTarget } from './content/reportTarget.js';

initReportTarget();
(function () {
    'use strict';

    initDeviceCodeWarning();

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
            if (!globalThis.__DS_SETTINGS_CACHE) {
                try {
                    const __s = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
                    globalThis.__DS_SETTINGS_CACHE = __s || {};
                } catch (_) { globalThis.__DS_SETTINGS_CACHE = {}; }
                chrome.storage.onChanged.addListener((ch, area) => {
                    if (area === 'local' && ch.dewsecure_settings) {
                        globalThis.__DS_SETTINGS_CACHE = ch.dewsecure_settings.newValue || {};
                    }
                });
            }
            const __wlSet = globalThis.__DS_SETTINGS_CACHE;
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

                if (window.top === window) {
                    if (globalThis.__DS_I18N_CACHE) {
                        state.contentDict = globalThis.__DS_I18N_CACHE;
                        if (state.toPage) state.toPage.postMessage({ type: 'DEWSECURE_I18N', dict: state.contentDict });
                    } else {
                        chrome.runtime.sendMessage({ type: 'GET_I18N_DICT' }, (r) => {
                            if (chrome.runtime.lastError || !r?.dict) return;
                            globalThis.__DS_I18N_CACHE = r.dict;
                            state.contentDict = r.dict;
                            if (state.toPage) state.toPage.postMessage({ type: 'DEWSECURE_I18N', dict: state.contentDict });
                        });
                    }
                }

                setTimeout(() => {
                    try { analyzePageForPhishing(); } catch (e) { console.warn(e); }
                }, 1000);

                let timer, __phishRuns = 0;
                const __MAX_PHISH_RUNS = 5;
                const __PHISH_SEL = 'input[type="password"],form,iframe';
                const __isPhishTrigger = (n) => {
                    if (!n || n.nodeType !== 1) return false;
                    if (n.matches && n.matches(__PHISH_SEL)) return true;
                    if (n.style && n.style.position === 'fixed' && n.offsetWidth > 300 && n.offsetHeight > 200) return true;
                    return false;
                };
                const observer = new MutationObserver((muts) => {
                    if (__phishRuns >= __MAX_PHISH_RUNS) { observer.disconnect(); return; }
                    let hit = false;
                    for (const m of muts) {
                        for (const n of m.addedNodes) { if (__isPhishTrigger(n)) { hit = true; break; } }
                        if (hit) break;
                    }
                    if (!hit) return;
                    clearTimeout(timer);
                    timer = setTimeout(() => {
                        __phishRuns++;
                        try { checkBitB(); analyzePageForPhishing(); } catch (e) {}
                    }, 500);
                });
                observer.observe(document.documentElement, { childList: true, subtree: true });

                // CSS 注入已迁移到 background/cssInjector.js（webNavigation.onCommitted）
                try {
                    if (window.top === window) {
                        initUnwrapLinks();
                        initOverlayCleaner({ isPaused: () => document.documentElement.hasAttribute('data-dewsecure-paused') });
                        chrome.runtime.sendMessage({ type: 'GET_CMP_RULES' }, async (r) => {
                            if (chrome.runtime.lastError || !r) return;
                            if (!isFinancialSite(host) && settings.hideCookieNotices !== false
                                && Array.isArray(r.cmp_rules) && r.cmp_rules.length) {
                                const out = await autoRejectCookies(r.cmp_rules);
                                if (!out.ok && out.name) {
                                    document.documentElement.classList.add('dew-cookie-fallback', 'dew-scroll-unlock');
                                }
                            }
                            if (Array.isArray(r.procedural_rules) && r.procedural_rules.length) {
                                initProcedural(r.procedural_rules, host);
                            }
                        });
                    }
                } catch (e) { console.warn('[DewSecure] 新模块接线失败:', e); }

                if (!shouldSkipQR && settings && settings.qrEnabled !== false &&
                    (document.querySelector('img,canvas'))) {
                    (window.requestIdleCallback || (cb => setTimeout(cb, 200)))(() => {
                        if (!globalThis.__DS_QR_INITED) { globalThis.__DS_QR_INITED = true; initQRScanner(); }
                    });
                }
            });
        } catch(e) {}

        try {
            const __qrOn = (globalThis.__DS_SETTINGS_CACHE?.qrEnabled !== false);
            if (!shouldSkipQR && __qrOn && (document.querySelector('img,canvas'))) {
                (window.requestIdleCallback || (cb => setTimeout(cb, 200)))(() => {
                    if (!globalThis.__DS_QR_INITED) { globalThis.__DS_QR_INITED = true; initQRScanner(); }
                });
            }
        } catch (e) {
            console.error('[DewSecure] 启动二维码扫描器失败:', e);
        }
    }

    init();
(function(){ if (location.protocol !== 'https:' && location.protocol !== 'http:') return; if (typeof chrome === 'undefined' || !chrome.runtime?.id) return; try { chrome.runtime.sendMessage({ type: 'GET_YT_OTA' }, (g) => { if (chrome.runtime.lastError || !g) return; const c = g.cfg; if (c && state.toPage) state.toPage.postMessage({ type: "YT_OTA", cfg: c }); }); } catch (_) {} })();
})();
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === "YT_OTA_UPDATE") { try { state.toPage && state.toPage.postMessage({ type: "YT_OTA", cfg: msg.cfg }); } catch (_) {} return; }
    if (msg.type === 'TOGGLE_PROTECTION') {
        if (msg.enabled === false) {
            document.documentElement.setAttribute('data-dewsecure-paused', 'true');
            chrome.runtime.sendMessage({ type: 'DEW_REMOVE_CSS' }).catch(() => {});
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

// === YouTube 诊断监听（MAIN world CustomEvent → storage）===
(() => {
  const RING = 30;
  const write = (kind, detail) => {
    // 生产关闭：需本地调试时手动打开
    // try { console.log("[DS-YT] write called", kind, detail); } catch (_) {}
    if (typeof chrome === 'undefined' || !chrome.runtime?.id) return;
    try { JSON.parse(detail); } catch (e) { try { console.warn('[DS-YT] diag parse fail', e); } catch (_) {} return; }
    try { chrome.runtime.sendMessage({ type: 'YT_DIAG_WRITE', kind, detail }).catch(() => {}); } catch (_) {}
  };
  // 🔒 只接受 YouTube 顶层页面自己发的、限长的诊断数据，防止任意网页写满扩展存储
  if (window.top !== window || !/(^|\.)youtube\.com$/.test(location.hostname)) return;
  let last = 0;
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const { __dsyt: kind, data } = e.data || {};
    if ((kind !== 'main' && kind !== 'skip') || typeof data !== 'string' || data.length > 4096) return;
    if (Date.now() - last < 2000) return;
    last = Date.now();
    write(kind, data);
  });
})();

// === YouTube Adblock 开关状态同步到页面世界 ===
(function(){
  if (location.protocol !== 'https:' && location.protocol !== 'http:') return;
  if (typeof chrome === 'undefined' || !chrome.runtime?.id) return;
  if (location.hostname !== 'youtube.com' && !location.hostname.endsWith('.youtube.com')) return;
  try {
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (s) => {
      if (chrome.runtime.lastError || !s) return;
      window.postMessage({ type: 'DS_YT_ENABLED', enabled: s.ytAdblockEnabled !== false }, '*');
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.dewsecure_settings) {
        const nv = changes.dewsecure_settings.newValue || {};
        window.postMessage({ type: 'DS_YT_ENABLED', enabled: nv.ytAdblockEnabled !== false }, '*');
      }
    });
  } catch (_) {}
})();
