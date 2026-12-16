import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha512';
import { getDeviceToken } from './anonymousDevice.js';

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

const ED25519_PUBLIC_KEY_HEX = '7b4313716d43e3de7e94e7a6a73a84e88189b56ae6b1c2ff09c31778c286bc64';
const DB_NAME = 'dewsecure_models';
const DB_VERSION = 1;
const STORE_NAME = 'models';
const CACHE_META_KEY = 'latest_meta';
// TODO(audit): 待确认 R2 公网静态 CDN 域名后替换下面常量；审计要求改静态直链
const MODEL_CDN_BASE = 'https://api.dewsecure.com/api' // placeholder

let dbPromise = null;
function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE_NAME)) req.result.createObjectStore(STORE_NAME); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    return dbPromise;
}
async function dbGet(key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}
async function dbPut(key, value) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const req = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put(value, key);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
    });
}
async function computeSHA256(buffer) {
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}
export async function getCachedModel() {
    try {
        const cached = await dbGet('current_model');
        const meta = await dbGet(CACHE_META_KEY);
        if (cached && meta) return { weights: cached, meta };
    } catch (e) {}
    return null;
}
export async function clearModelCache() {
    try {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    } catch (e) {}
}
function parseVer(v) {
    if (!v) return 0;
    const s = String(v).trim();
    if (/^\d{10}$/.test(s)) return parseInt(s, 10);
    const m = s.match(/V?(\d+)/i);
    return m ? parseInt(m[1], 10) : 0;
}
const FEATURE_SPEC_VERSION = 1;
function isValidModelShape(modelJson, meta) {
    if (meta && meta.featureSpecVersion != null && Number(meta.featureSpecVersion) !== FEATURE_SPEC_VERSION) {
        console.warn(`[ModelManager] featureSpecVersion mismatch (remote=${meta.featureSpecVersion}, local=${FEATURE_SPEC_VERSION})，保留旧模型`);
        return false;
    }
    if (modelJson && modelJson.featureSpecVersion != null && Number(modelJson.featureSpecVersion) !== FEATURE_SPEC_VERSION) {
        console.warn(`[ModelManager] modelJson.featureSpecVersion mismatch`);
        return false;
    }
    if (!modelJson || typeof modelJson !== 'object') return false;
    const { coef, intercept } = modelJson;
    if (!Array.isArray(coef) || coef.length !== 3) return false;
    if (!Array.isArray(intercept) || intercept.length !== 3) return false;
    for (let i = 0; i < 3; i++) {
        if (!Array.isArray(coef[i]) || coef[i].length !== 16418) return false;
        for (let j = 0; j < coef[i].length; j++) if (!Number.isFinite(coef[i][j])) return false;
    }
    if (!intercept.every(Number.isFinite)) return false;
    return true;
}

export async function checkAndUpdateModel() {
    try {
        console.log('[ModelManager] 🔍 检查模型更新...');
        const localMeta = await dbGet(CACHE_META_KEY);
        
        let deviceToken;
        try {
            deviceToken = await getDeviceToken();
        } catch (e) {
            console.warn('[ModelManager] 设备注册失败，保留本地模型:', e.message);
            return { updated: false, meta: localMeta };
        }

        console.log('[ModelManager] 📥 请求云端验证授权并下载模型...');
        const doFetch = () => fetch(`${MODEL_CDN_BASE}/download-model?format=json`, {
            headers: { 'X-Device-Token': deviceToken },
            cache: 'no-store'
        });
        
        let modelResp = await doFetch();
        if (modelResp.status === 401) {
            try {
                deviceToken = await getDeviceToken(true);
                modelResp = await doFetch();
            } catch(e) {}
        }

        if (modelResp.status === 401 || modelResp.status === 403) {
            console.warn('[ModelManager] 鉴权失败，保留本地模型:', modelResp.status);
            return { updated: false, meta: localMeta };
        }
        if (modelResp.status === 429) {
            console.warn('[ModelManager] 触发速率限制，稍后重试。');
            return { updated: false, meta: localMeta };
        }
        if (!modelResp.ok) {
            console.warn('[ModelManager] 下载模型失败，保留本地模型:', modelResp.status);
            return { updated: false, meta: localMeta };
        }

        const remoteVersion = modelResp.headers.get('X-Model-Version') || 'unknown';
        const remoteSha256 = modelResp.headers.get('X-Model-Sha256');
        const signatureB64 = modelResp.headers.get('X-Model-Signature');

        if (remoteVersion === 'unknown' || !remoteSha256 || !signatureB64) {
            console.warn('[ModelManager] ❌ 拒绝更新：缺少版本号、哈希或签名头！(可能是跨域没暴露头)');
            return { updated: false, meta: localMeta, error: 'Missing security headers' };
        }

        if (localMeta && localMeta.trainedAt) {
            if (parseVer(remoteVersion) <= parseVer(localMeta.trainedAt)) {
                return { updated: false, meta: localMeta };
            }
        }

        const modelBuffer = await modelResp.arrayBuffer();
        if (await computeSHA256(modelBuffer) !== remoteSha256) {
            return { updated: false, meta: localMeta, error: 'SHA-256 mismatch' };
        }

        const modelJson = JSON.parse(new TextDecoder().decode(modelBuffer));
        if (!isValidModelShape(modelJson)) {
            return { updated: false, meta: localMeta, error: 'Invalid model shape' };
        }

        try {
            const msgBytes = new TextEncoder().encode(`${remoteVersion}:${remoteSha256}`);
            const sigBytes = Uint8Array.from(atob(signatureB64.trim()), c => c.charCodeAt(0));
            const pubKeyBytes = new Uint8Array(ED25519_PUBLIC_KEY_HEX.match(/.{1,2}/g).map(b => parseInt(b, 16)));
            if (!await ed.verifyAsync(sigBytes, msgBytes, pubKeyBytes)) {
                return { updated: false, meta: localMeta, error: 'Signature verification failed' };
            }
        } catch (sigErr) {
            return { updated: false, meta: localMeta, error: 'Invalid signature format' };
        }

        const newMeta = { trainedAt: remoteVersion, sha256: remoteSha256 };
        await dbPut('current_model', modelJson);
        await dbPut(CACHE_META_KEY, newMeta);

        chrome.runtime.sendMessage({ type: 'MODEL_UPDATED' }).catch(() => {});
        return { updated: true, meta: newMeta };
    } catch (e) {
        console.error('[ModelManager] 发生异常:', e);
        return { updated: false, meta: await dbGet(CACHE_META_KEY), error: String(e) };
    }
}
