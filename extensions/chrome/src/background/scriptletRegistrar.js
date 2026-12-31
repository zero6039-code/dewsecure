// 注册/注销 MAIN world 的 scriptlet 脚本，使它服从拦截开关和白名单
import { getSettings, SETTINGS_KEY } from './settings.js';

const ID = 'dew-scriptlets';

export function registrationFor(settings) {
  if (settings.dnrEnabled === false) return null;
  const exclude = [...(settings.whitelist || []), ...(settings.tempWhitelist || [])]
    .filter((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(d))
    .map((d) => (/^[\d.]+$/.test(d) || !d.includes('.') ? `*://${d}/*` : `*://*.${d}/*`));
  return {
    id: ID, matches: ['http://*/*', 'https://*/*'], js: ['src/scriptlets/runtime.js'],
    runAt: 'document_start', world: 'MAIN', allFrames: true, persistAcrossSessions: true,
    ...(exclude.length ? { excludeMatches: [...new Set(exclude)] } : {}),
  };
}

let queue = Promise.resolve();
export function syncScriptlets() {
  queue = queue.then(async () => {
    const wanted = registrationFor(await getSettings());
    const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [ID] });
    // 扩展更新后注册仍在但文件内容已换，无需重新注册；只有排除列表变化才需要
    if (current && JSON.stringify(current.excludeMatches || []) === JSON.stringify(wanted?.excludeMatches || []) && wanted) return;
    if (current) await chrome.scripting.unregisterContentScripts({ ids: [ID] });
    if (wanted) await chrome.scripting.registerContentScripts([wanted]);
  }).catch((e) => console.warn('[scriptlets] 注册失败:', e));
  return queue;
}

export function initScriptlets() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[SETTINGS_KEY]) syncScriptlets();
  });
  syncScriptlets();
}
