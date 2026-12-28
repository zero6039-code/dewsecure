// YouTube OTA 配置读取 + 诊断写入（content 通过 sendMessage 代理，绕过 setAccessLevel TRUSTED_CONTEXTS）
const RING = 30;

export async function handleGetYtOta() {
    const { youtube_ota } = await chrome.storage.local.get('youtube_ota');
    return { cfg: youtube_ota || null };
}

export async function handleYtDiagWrite(message) {
    const kind = message.kind === 'skip' ? 'skip' : 'main';
    if (typeof message.detail !== 'string' || message.detail.length > 4096) return { ok: false, error: 'invalid detail' };
    let data;
    try { data = JSON.parse(message.detail); } catch { return { ok: false, error: 'parse fail' }; }
    const g = await chrome.storage.local.get('youtube_diag');
    const cur = g.youtube_diag || { main: [], skip: [], updatedAt: 0 };
    const arr = kind === 'skip' ? cur.skip : cur.main;
    arr.push({ at: Date.now(), data });
    if (arr.length > RING) arr.splice(0, arr.length - RING);
    cur.updatedAt = Date.now();
    await chrome.storage.local.set({ youtube_diag: cur });
    return { ok: true };
}
