import { state } from './state.js';
import { triggerPhishingWarning } from './phishingUI.js';
import { collectPageFacts } from './pageFeatures.js';
import { getDomain } from 'tldts';

// 🔒 保留：BitB 假地址栏检测（与 PAGE_FACTS 互补，不受 hasPw 早退影响）
export function checkBitB() {
    if (state.phishingIgnored) return;
    const pwInputs = document.querySelectorAll('input[type="password"]');
    if (pwInputs.length === 0) return;
    for (const pw of pwInputs) {
        const box = pw.closest('[style*="fixed"], [style*="absolute"], dialog, [role=dialog]');
        if (!box) continue;
        const candidates = box.querySelectorAll('span, div, a, p, h1, h2, h3');
        for (const el of candidates) {
            if (el.contains(pw)) continue;
            const t = (el.textContent || '').trim();
            if (t.length === 0 || t.length > 120) continue;
            if (!/^(https?:\/\/)?[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(t)) continue;
            let shownHost;
            try { shownHost = new URL(t.startsWith('http') ? t : 'https://' + t).hostname; } catch(e) { continue; }
            if (shownHost !== location.hostname && shownHost.length > 3) {
                console.warn(`🚨 [DewSecure] BitB 假域名: ${shownHost}，真实: ${location.hostname}`);
                triggerPhishingWarning(100, [{ key: 'reason_bitb', arg: shownHost }]);
                return;
            }
        }
    }
}

// 🌐 保留 getBaseDomain 出口以防外部 import；内部改用 tldts（替换手写 7 项后缀表）
export function getBaseDomain(h) {
    if (!h) return '';
    return getDomain(h, { allowPrivateDomains: true }) || h;
}

// 📨 模块级计数：动态表单最多补发一次（避免依赖 state 是否可写）
let factsSentCount = 0;

// 🔗 采集一次页面事实 → 后台 fuse（URL 概率 + 页面证据一体化决策）
export function analyzePageForPhishing() {
    if (state.phishingIgnored) return;
    const f = collectPageFacts();
    // 🎯 无敏感输入就直接返回（OTP / 银行卡 / 助记词也算，不再只看密码框）
    if (!(f.hasPw || f.hasOtp || f.hasCard || f.hasSeed)) return;

    checkBitB();

    if (factsSentCount >= 2) return;
    factsSentCount++;

    chrome.runtime.sendMessage({ type: 'PAGE_FACTS', facts: f })
        .then((v) => { if (v && v.warn) triggerPhishingWarning(v.score, v.reasons); })
        .catch(() => {});
}
