import { getSettings, LOG_KEY } from '../settings.js';
import { recordBlock, getMatchedStats } from '../stats.js';
import { cleanExpiredTempWhitelist } from '../tempWhitelistManager.js';
import { isValidWhitelistDomain, getETLD1 } from './validators.js';
import { getInstallationId } from '../../anonymousDevice.js';
import { missedShape } from '../reportShape.js';


export async function handleDomAdHidden(message) {
    try {
        const host = new URL(message.url).hostname;
        let settings = await getSettings();
        settings = await cleanExpiredTempWhitelist(settings);
        const isWhitelisted = (settings.whitelist || []).some(d => host === d || host.endsWith('.' + d)) || (settings.tempWhitelist || []).some(d => host === d || host.endsWith('.' + d));
        if (!isWhitelisted) await recordBlock(host + '/dom-hidden', 'dom-hidden');
    } catch(e) {}
    return { ok: true };
}
export async function handleGetLogs() {
    let { [LOG_KEY]: rawLogs } = await chrome.storage.local.get(LOG_KEY);
    return Array.isArray(rawLogs) ? rawLogs : [];
}
export async function handleGetStats() {
    const stats = await getMatchedStats();
    let sStats = await getSettings();
    sStats = await cleanExpiredTempWhitelist(sStats);
    return { stats: stats, settings: sStats };
}
export async function handleReportFeedback(message) {
    try {
        let host = message.domain;
        let tab = null;
        if (!host) {
            [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (!tab || !tab.url) return { ok: false };
            host = new URL(tab.url).hostname;
        }
        if (!message.domain && tab?.url && tab.url.includes('warning.html')) {
            const urlParams = new URL(tab.url).searchParams;
            const realDomain = urlParams.get('domain') || urlParams.get('url');
            if (realDomain && realDomain !== 'Known Malicious Site') {
                try { host = new URL(realDomain.startsWith('http') ? realDomain : `https://${realDomain}`).hostname; } catch(e) { host = realDomain; }
            }
        }
        if (host === chrome.runtime.id || !host.includes('.')) return { ok: false, error: 'Invalid domain' };
        if (!isValidWhitelistDomain(getETLD1(host))) return { ok: false, error: 'Invalid domain' };
        const domainOnly = getETLD1(host);
        const anonymousId = await getInstallationId();
        // 严格按 supabase/functions/submit-report/validate.ts 契约构造
        const type = message.feedbackType === 'missed' ? 'missed' : 'false_block';
        // 根据当前 tab host 推断平台；服务端 validate.ts 目前不校验也不消费该字段，仅作客户端埋点预备
        let platform = 'web';
        try {
            const h = new URL(tab?.url || `https://${host}`).hostname;
            if (/(^|\.)youtube\.com$/.test(h)) platform = 'youtube';
        } catch (_) {}
        // 漏拦：带上点中的元素；抓不到时 rules 为空，只报网站
        const report_shape = type === 'missed'
            ? missedShape({ host, selector: message.selector, adHost: message.adHost, path: message.path })
            : { symptoms: ['blocked_page'], matched: [] };

        const res = await fetch(
            `https://uvbaioqqjqseapcancvi.supabase.co/functions/v1/submit-report`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    v: 2,
                    userConfirmed: true,
                    anonymous_id: anonymousId,
                    domain: domainOnly,
                    type,
                    report_shape,
                    platform,
                }),
            }
        );
        let data = null;
        try { data = await res.json(); } catch (_) {}
        return { ok: res.ok, status: res.status, error: data && data.error ? data.error : null };
    } catch (err) { return { ok: false, status: 0, error: err && err.message ? err.message : 'network' }; }
}
