const INSTALLATION_KEY = 'dewsecure_installation_id';
const TOKEN_KEY = 'dewsecure_device_token';
const WORKER_API = 'https://api.dewsecure.com/api'

export async function getInstallationId() {
  let { [INSTALLATION_KEY]: id } = await chrome.storage.local.get(INSTALLATION_KEY);
  if (!id) {
    id = crypto.randomUUID();
    await chrome.storage.local.set({ [INSTALLATION_KEY]: id });
  }
  return id;
}

export async function getDeviceToken(forceRefresh = false) {
  if (!forceRefresh) {
    const { [TOKEN_KEY]: t } = await chrome.storage.local.get(TOKEN_KEY);
    if (t && t.exp > Date.now() + 60_000) return t.token;
  }
  const installationId = await getInstallationId();
  const res = await fetch(`${WORKER_API}/device-register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ installation_id: installationId, platform: 'chrome' })
  });
  if (!res.ok) throw new Error(`device-register failed: ${res.status}`);
  const data = await res.json();
  const exp = Date.now() + (data.expires_in || 86400) * 1000;
  await chrome.storage.local.set({ [TOKEN_KEY]: { token: data.device_token, exp } });
  return data.device_token;
}
