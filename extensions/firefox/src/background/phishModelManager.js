// ==========================================
// 🧠 PhishScout AI 模型下载与热更新管理器
// ==========================================

import { validateTreeModel } from '../treeEval.js';
import { due } from './alarmHelper.js';
import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha512';
import { getDeviceToken } from '../anonymousDevice.js'; // 🌟 引入匿名设备凭证

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

const ED25519_PUBLIC_KEY_HEX = '7b4313716d43e3de7e94e7a6a73a84e88189b56ae6b1c2ff09c31778c286bc64';
// 🌟 改为统一的受控下载端点
// TODO(audit): 待确认 R2 公网静态 CDN 域名后替换
const PHISH_MODEL_CDN_URL = 'https://api.dewsecure.com/api/download-model?type=phish' // placeholder

export async function checkAndUpdatePhishModel({ force = false } = {}) {
    try {
        // 1. 节流控制
        if (!force && !(await due('phish_model_last_check', 6 * 3600e3))) {
            return false;
        }

        const { phish_model_etag } = await chrome.storage.local.get(['phish_model_etag']);

        let deviceToken;
        try {
            deviceToken = await getDeviceToken();
        } catch (e) {
            console.log('⚠️ [AI] 匿名设备注册失败，使用内置基础模型。', e.message);
            return false;
        }

        console.log('📡 [AI] 正在检查模型更新...');
        const headers = {
            'X-Device-Token': deviceToken // 🌟 使用匿名凭证
        };

        if (phish_model_etag) headers['If-None-Match'] = phish_model_etag;

        const doFetch = () => fetch(PHISH_MODEL_CDN_URL, { method: 'GET', headers, cache: 'no-cache' });
        
        let res = await doFetch();
        
        // 🌟 Token 过期处理
        if (res.status === 401) {
            try {
                deviceToken = await getDeviceToken(true);
                headers['X-Device-Token'] = deviceToken;
                res = await doFetch();
            } catch(e) {}
        }

        if (res.status === 304) {
            console.log('✅ [AI] 模型未更新（304），跳过解析。');
            return false;
        }
        if (!res.ok) throw new Error(`Worker returned HTTP ${res.status}`);

        // 2. 获取签名安全头
        const remoteVersion = res.headers.get('X-Model-Version') || 'unknown';
        const remoteSha256 = res.headers.get('X-Model-Sha256');
        const signatureB64 = res.headers.get('X-Model-Signature');

        if (!remoteSha256 || !signatureB64) {
            throw new Error('缺少安全签名头 (X-Model-Sha256 / X-Model-Signature)');
        }

        // 3. 读取原始文本并计算 SHA-256
        const modelText = await res.text();
        const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(modelText));
        const actualHash = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');

        if (actualHash !== remoteSha256) {
            throw new Error('模型 SHA-256 校验失败！(防中间人篡改)');
        }

        // 4. Ed25519 签名校验
        const msgStr = `${remoteVersion}:${remoteSha256}`;
        const msgBytes = new TextEncoder().encode(msgStr);
        const sigBytes = Uint8Array.from(atob(signatureB64.trim()), c => c.charCodeAt(0));
        const pubKeyBytes = new Uint8Array(ED25519_PUBLIC_KEY_HEX.match(/.{1,2}/g).map(byte => parseInt(byte, 16)));

        const isValid = await ed.verifyAsync(sigBytes, msgBytes, pubKeyBytes);
        if (!isValid) {
            throw new Error('Ed25519 签名校验失败！(拒绝恶意模型更新)');
        }
        console.log('✅ [AI] 模型签名校验通过！');

        // 5. 解析并校验结构
        const newModel = JSON.parse(modelText);
        if (!newModel || !validateTreeModel(newModel)) {
            throw new Error('Model schema validation failed');
        }

        // 6. 落盘缓存
        const newEtag = res.headers.get('ETag');
        await chrome.storage.local.set({
            phishscout_model_data: newModel,
            ...(newEtag ? { phish_model_etag: newEtag } : {})
        });
        console.log('🔄 [AI] PhishScout 模型热更新成功');
        chrome.runtime.sendMessage({ type: 'PHISH_MODEL_UPDATED' }).catch(() => {});
        return true;

    } catch (e) {
        console.warn('⚠️ [AI] 模型热更新拉取/校验失败，静默使用内置基础模型:', e.message);
        return false;
    }
}

export async function getPhishModelData() {
    const { phishscout_model_data: cached } = await chrome.storage.local.get('phishscout_model_data');
    let bundled = null;
    // 🛡️ baseline fallback：全新安装无云端缓存时回退到随包 GPL 基础模型
    try {
        const res = await fetch(chrome.runtime.getURL("models/baseline_tree.json"));
        if (res.ok) bundled = await res.json();
    } catch (e) { console.warn("[AI] baseline model load failed", e); }
    return pickModel(cached, bundled);
}

// 云端缓存只有比随包模型新时才用；否则以前下载过的旧模型会永远盖住扩展更新带来的新模型
export function pickModel(cached, bundled) {
    if (!cached) return bundled;
    // 旧流水线的模型（没有 canonicalUrl）即使日期更新，也带着协议泄漏，不能盖住修好的随包模型
    if (bundled?.canonicalUrl && !cached.canonicalUrl) return bundled;
    return String(cached.trainedAt || '') >= String(bundled?.trainedAt || '') ? cached : bundled;
}
