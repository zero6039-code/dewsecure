// ============================================================================
// A3 修复：拦截 fetch / XHR / sendBeacon / WebSocket / 原生表单的跨域密码外传
// B-1/B-2 修复：精准 eTLD+1 判定，异步解析 Request/Blob 体
// ============================================================================
import { getDomain } from 'tldts';

(function() {
    'use strict';
    if (window.location.hostname === 'dewsecure.com' || window.location.hostname === 'localhost') return;

    // 🛡️ B-1 修复：使用 tldts 获取真实的注册域 (eTLD+1)，处理 co.uk / github.io
    const getSite = (hostname) => {
        try {
            return getDomain(hostname, { allowPrivateDomains: true }) || hostname;
        } catch(e) {
            return hostname;
        }
    };

    function showLeakWarning(targetHost) {
        if (document.getElementById('dewsecure-leak-warning')) return;
        const banner = document.createElement('div');
        banner.id = 'dewsecure-leak-warning';
        banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#dc2626;color:white;padding:12px 20px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:14px;display:flex;align-items:center;box-shadow:0 4px 6px rgba(0,0,0,0.3);';

        const dict = window.__dewsecureDict || {};
        const tTitle = dict['leak_title'] || 'Security Alert: DewSecure Blocked Data Leak';
        const tDesc = (dict['leak_desc'] || 'This page attempted to send your password to a third-party server ({host}), which has been blocked.').replace('{host}', targetHost);
        const tBtn = dict['leak_btn'] || 'Got it';

        const contentDiv = document.createElement('div');
        contentDiv.style.cssText = 'flex: 1; display: flex; align-items: center; gap: 12px;';
        
        // 🛡️ 添加品牌图标
        const iconSvg = document.createElement('div');
        iconSvg.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink: 0;"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"></path></svg>';
        iconSvg.style.cssText = 'display: flex; flex-shrink: 0; color: white;';
        contentDiv.appendChild(iconSvg.firstChild);

        const textDiv = document.createElement('div');
        textDiv.style.cssText = 'text-align: left;';
        const titleStrong = document.createElement('strong');
        titleStrong.textContent = tTitle;
        textDiv.appendChild(titleStrong);
        const descDiv = document.createElement('div');
        descDiv.style.cssText = 'font-size: 12px; opacity: 0.9; margin-top: 4px;';
        descDiv.textContent = tDesc;
        textDiv.appendChild(descDiv);
        
        contentDiv.appendChild(textDiv);

        const btn = document.createElement('button');
        btn.id = 'dewsecure-leak-ignore';
        btn.style.cssText = 'background: transparent; border: 1px solid white; color: white; padding: 6px 16px; border-radius: 4px; cursor: pointer; white-space: nowrap; font-size: 13px;';
        btn.textContent = tBtn;

        banner.appendChild(contentDiv);
        banner.appendChild(btn);
        (document.body || document.documentElement).appendChild(banner);
        btn.addEventListener('click', () => banner.remove());
    }

    // 🛡️ B-2 修复：异步提取 Body 文本
    async function bodyText(body) {
        if (body == null) return '';
        if (typeof body === 'string') return body;
        if (body instanceof URLSearchParams) return body.toString();
        if (body instanceof FormData) {
            let s = '';
            for (const [k, v] of body.entries()) s += k + '=' + (typeof v === 'string' ? v : '') + '&';
            return s;
        }
        if (body instanceof Blob) {
            return body.size < 1_000_000 ? await body.text().catch(() => '') : '';
        }
        if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
            return new TextDecoder().decode(body);
        }
        // 处理 Request 对象内部的 body 读取返回的 Promise
        if (body && typeof body.then === 'function') {
            try {
                const text = await body;
                return typeof text === 'string' ? text : '';
            } catch(e) { return ''; }
        }
        return '';
    }

    const passwords = () => Array.from(document.querySelectorAll('input[type="password"]'))
        .map(i => i.value).filter(v => v && v.length >= 4);

    // 能同步读出的请求体直接返回文本；Blob 返回 null
    function syncBodyText(body) {
        if (typeof body === 'string') return body;
        if (body instanceof URLSearchParams) return body.toString();
        if (body instanceof FormData) {
            let s = '';
            for (const [k, v] of body.entries()) s += k + '=' + (typeof v === 'string' ? v : '') + '&';
            return s;
        }
        if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new TextDecoder().decode(body);
        return null;
    }

    function checkLeak(url, text) {
        if (!url || !text) return false;
        try {
            const target = new URL(String(url), location.href);
            // 🛡️ B-1 修复：精准判定同站
            if (getSite(target.hostname) === getSite(location.hostname)) return false;
            // 原文、URL 编码、表单编码、JSON 转义都要匹配
            const hit = passwords().some(pw => [
                pw, encodeURIComponent(pw), new URLSearchParams({ p: pw }).toString().slice(2), JSON.stringify(pw).slice(1, -1)
            ].some(v => text.includes(v)));
            if (!hit) return false;
            console.warn('[DewSecure] 🚨 拦截到跨域密码外传! 目标:', target.hostname);
            showLeakWarning(target.hostname);
            return true;
        } catch (e) {
            console.error('[DewSecure] checkLeak 异常:', e);
            return false;
        }
    }

    async function isCredentialLeak(url, body) {
        let text = syncBodyText(body);
        if (text === null) {
            if (body instanceof Blob) text = body.size < 1_000_000 ? await body.text().catch(() => '') : '';
            else if (body && typeof body.then === 'function') text = await body.catch(() => '');
        }
        return checkLeak(url, text);
    }

    // 1. Hook fetch (支持 Request 对象深度解析)
    const nativeFetch = window.fetch;
    if (nativeFetch) {
        window.fetch = async function(input, init) {
            // 快速短路：页面无密码输入框时直接放行，避免每个 fetch 都走异步检测
            if (!document.querySelector('input[type="password"]')) {
                return nativeFetch.apply(this, arguments);
            }
            const req = input instanceof Request ? input : null;
            let url = req ? req.url : String(input);
            let body = init && init.body !== undefined ? init.body : null;

            if (body == null && req && req.method !== 'GET' && req.method !== 'HEAD') {
                try { body = req.clone().text(); } catch (_) {}
            }

            if (await isCredentialLeak(url, body)) {
                console.warn('[DewSecure] 🛑 拦截 Fetch 请求:', url);
                return Promise.reject(new TypeError('DewSecure: Blocked cross-origin credential transmission'));
            }
            return nativeFetch.apply(this, arguments);
        };
    }

    // 2. Hook XMLHttpRequest
    const nativeXHROpen = XMLHttpRequest.prototype.open;
    const nativeXHRSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(method, url) {
        this.__dw_url = url;
        return nativeXHROpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function(body) {
        // 必须在发送前同步判断：事后 abort() 时数据往往已经发出
        if (body != null && passwords().length > 0 && checkLeak(this.__dw_url, syncBodyText(body))) {
            throw new DOMException('DewSecure: Blocked cross-origin credential transmission', 'NetworkError');
        }
        return nativeXHRSend.apply(this, arguments);
    };

    // 3. Hook sendBeacon
    const nativeBeacon = navigator.sendBeacon;
    if (nativeBeacon) {
        navigator.sendBeacon = function(url, data) {
            // Beacon 只能同步判断（Blob 无法同步读取，不在此覆盖）
            if (data != null && passwords().length > 0 && checkLeak(url, syncBodyText(data))) return false;
            return nativeBeacon.apply(this, arguments);
        };
    }

    // 4. 🛡️ B-2 新增：Hook WebSocket.send
    if (window.WebSocket) {
        const nativeWsSend = WebSocket.prototype.send;
        WebSocket.prototype.send = function(data) {
            if (typeof data === 'string' && passwords().length > 0 && checkLeak(this.url.replace(/^ws/, 'http'), data)) {
                this.close();
                return;
            }
            return nativeWsSend.apply(this, arguments);
        };
    }

    // 5. 🛡️ B-2 新增：Hook 原生表单提交 (绕过 submit 事件的情况)
    const nativeFormSubmit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function() {
        const pw = this.querySelector('input[type="password"]');
        if (pw && pw.value) {
            const t = new URL(this.action || location.href, location.href);
            if (getSite(t.hostname) !== getSite(location.hostname)) {
                console.warn('[DewSecure] 🚨 拦截到原生表单跨域提交:', t.hostname);
                showLeakWarning(t.hostname);
                return; // 阻断
            }
        }
        return nativeFormSubmit.apply(this, arguments);
    };

    // 监听常规 submit 事件
    document.addEventListener('submit', e => {
        const f = e.target;
        if (!(f instanceof HTMLFormElement)) return;
        const pw = f.querySelector('input[type="password"]');
        if (!pw || !pw.value) return;
        const t = new URL(f.action || location.href, location.href);
        if (getSite(t.hostname) !== getSite(location.hostname)) {
            e.preventDefault();
            e.stopImmediatePropagation();
            showLeakWarning(t.hostname);
        }
    }, true);
})();
