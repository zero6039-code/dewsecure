import { initNotificationHook } from './hooks/notification.js';
import { initWindowOpenHook } from './hooks/windowOpen.js';
import { initDomNavigationHook } from './hooks/domNavigation.js';
import { initDomCleanupHook } from './hooks/domCleanup.js';

(function() {
    // 全局 toString 劫持
    const hookedFns = new WeakSet();
    const nativeToString = Function.prototype.toString;

    Function.prototype.toString = function() {
        if (hookedFns.has(this)) {
            return `function ${this.name || ''}() { [native code] }`;
        }
        return nativeToString.call(this);
    };

    Object.defineProperty(Function.prototype.toString, 'toString', {
        value: function() { return 'function toString() { [native code] }'; },
        writable: false, configurable: false
    });

    // 供同源 MAIN world 脚本（yt-main.js）注册被钩函数，纳入 toString 伪装
    try {
        Object.defineProperty(window, Symbol.for('__dewsecure_hookedFns__'), {
            value: hookedFns, configurable: false, enumerable: false, writable: false
        });
    } catch (_) {}

    let pausedByExtension = false;
    const nativeWindowOpen = window.open;
    let dwSettings = { antiHijackEnabled: true, antiBypassEnabled: true, blockSocialTrackers: true };
    let port = null;
    let portAccepted = false;   // 端口只接受一次，之后忽略所有 DEWSECURE_PORT_INIT
    let dwDict = {};             // i18n 字典保存在闭包，不暴露到 window

    const isPaused = () => pausedByExtension;
    const AD_HOSTS = /(^|\.)(doubleclick\.net|googlesyndication\.com|propellerads\.com|adsterra\.com|1xbet\.com|1xlite\.com|omguk\.com|omgt3\.com)$/i;
    const AFFILIATE_PARAMS = ['mmp_pid', 'Allianceid', 'uls_trackid', 'a_aid', 'a_bid', 'affiliate_id', 'from_affiliate', 'tag_aff_id', 'tag_aff_type'];

    const isAdUrl = (raw) => {
        if (dwSettings.antiHijackEnabled === false) return false;
        if (raw == null || raw === '') return false;
        try {
            const u = new URL(String(raw), location.href);
            if (u.origin === location.origin) return false;
            return AD_HOSTS.test(u.hostname) || AFFILIATE_PARAMS.some((p) => u.searchParams.has(p));
        } catch (_) {
            return false;
        }
    };

    const ctx = {
        hookedFns,
        nativeWindowOpen,
        get port() { return port; },
        set port(val) { port = val; },
        get dwSettings() { return dwSettings; },
        set dwSettings(val) { dwSettings = val; },
        get dict() { return dwDict; },
        set dict(val) { dwDict = val; },
        isPaused,
        isAdUrl,
        AD_HOSTS,
        AFFILIATE_PARAMS
    };

    window.addEventListener('message', (e) => {
        if (e.source !== window) return;
        const targetOrigin = location.origin === 'null' ? '*' : location.origin;
        if (e.origin !== targetOrigin && targetOrigin !== '*') return;
        if (!e.data) return;

        if (e.data.type === 'DEWSECURE_PORT_INIT' && !portAccepted && e.ports && e.ports[0]) {
            e.stopImmediatePropagation();
            portAccepted = true;
            ctx.port = e.ports[0];
            ctx.port.onmessage = (msg) => {
                if (msg.data?.type === 'DEWSECURE_PAUSE') {
                    pausedByExtension = true;
                    try {
                        Object.defineProperty(window, 'open', { value: nativeWindowOpen, writable: true, configurable: true });
                    } catch (err) {
                        try { window.open = nativeWindowOpen; } catch (_) {}
                    }
                    console.log('[DewSecure Inject] 主世界已挂起，恢复原生 API');
                }
                if (msg.data?.type === 'DEWSECURE_SETTINGS') {
                    ctx.dwSettings = msg.data.settings || {};
                }
                if (msg.data?.type === 'DEWSECURE_I18N') {
                    ctx.dict = msg.data.dict || {};
                }
            };
            // 通过私有端口回 ACK，内容脚本据此停止重试
            ctx.port.postMessage({ type: 'DEWSECURE_PORT_ACK' });
        }
    }, true);

    const hello = () => { if (!portAccepted) window.postMessage({ type: 'DEW_HELLO' }, '*'); };
    hello(); setTimeout(hello, 50); setTimeout(hello, 250);

    (function() {
        'use strict';
        if (window.location.hostname === 'dewsecure.com' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
            return;
        }
        // 防重复执行：用不可枚举 Symbol 标记，不再写 window.__dewsecureInjected
        const LOADED = Symbol.for('__dewsecure_mw_loaded__');
        if (window[LOADED]) return;
        Object.defineProperty(window, LOADED, { value: true, configurable: false, enumerable: false, writable: false });

        initNotificationHook(ctx);
        initWindowOpenHook(ctx);
        initDomNavigationHook(ctx);
        initDomCleanupHook(ctx);
    })();
})();
