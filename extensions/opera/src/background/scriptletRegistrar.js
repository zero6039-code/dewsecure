// 注册/注销 scriptlet 脚本和通用元素隐藏样式，使它们服从拦截开关和白名单
import { getSettings, SETTINGS_KEY } from './settings.js';
import generic from '../generated/cosmeticGeneric.js';
import { BRAND_DOMAINS } from './brands.js';
import { isFinancialSite } from './cosmeticRules.js';

const ID = 'dew-scriptlets';
const CSS_ID = 'dew-generic-css';

// 合法域名转成匹配模式；example.* 这类通配后缀无法用匹配模式表达
const patterns = (domains) => [...new Set(domains
  .filter((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(d))
  .map((d) => (/^[\d.]+$/.test(d) || !d.includes('.') ? `*://${d}/*` : `*://*.${d}/*`)))];
const allowlisted = (settings) => [...(settings.whitelist || []), ...(settings.tempWhitelist || [])];
// 银行和支付页面不做通用隐藏：误藏一个按钮的代价太高
const FINANCIAL = [...new Set(Object.values(BRAND_DOMAINS).flat())].filter(isFinancialSite)
  .concat(['maybank2u.com.my', 'cimbclicks.com.my', 'pbebank.com', 'rhbgroup.com', 'hlb.com.my', 'ambank.com.my', 'bankislam.biz']);

export function registrationFor(settings) {
  if (settings.dnrEnabled === false) return null;
  const exclude = patterns(allowlisted(settings));
  return {
    id: ID, matches: ['http://*/*', 'https://*/*'], js: ['src/scriptlets/runtime.js'],
    runAt: 'document_start', world: 'MAIN', allFrames: true, persistAcrossSessions: true,
    ...(exclude.length ? { excludeMatches: exclude } : {}),
  };
}

export function genericCssFor(settings) {
  if (settings.dnrEnabled === false || settings.hideAdPlaceholders === false) return null;
  return {
    id: CSS_ID, matches: ['http://*/*', 'https://*/*'], css: ['rules/generic.css'],
    runAt: 'document_start', allFrames: true, persistAcrossSessions: true,
    excludeMatches: patterns([...allowlisted(settings), ...generic.noGeneric, ...generic.noCosmetic, ...FINANCIAL]),
  };
}

async function apply(id, wanted) {
  const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  // 扩展更新后注册仍在但文件内容已换，无需重新注册；只有排除列表变化才需要
  if (current && wanted && JSON.stringify(current.excludeMatches || []) === JSON.stringify(wanted.excludeMatches || [])) return;
  if (current) await chrome.scripting.unregisterContentScripts({ ids: [id] });
  if (wanted) await chrome.scripting.registerContentScripts([wanted]);
}

let queue = Promise.resolve();
export function syncScriptlets() {
  queue = queue.then(async () => {
    const settings = await getSettings();
    for (const [id, wanted] of [[ID, registrationFor(settings)], [CSS_ID, genericCssFor(settings)]]) {
      await apply(id, wanted).catch((e) => console.warn('[content-scripts] 注册失败:', id, e));
    }
  }).catch((e) => console.warn('[content-scripts] 同步失败:', e));
  return queue;
}

export function initScriptlets() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[SETTINGS_KEY]) syncScriptlets();
  });
  syncScriptlets();
}
