// 按站点的元素隐藏、样式注入和过程式规则（AdGuard / EasyList 语法）。
// 数据由 scripts/build-cosmetics.mjs 生成；文件不存在时什么也不做。
import generic from '../generated/cosmeticGeneric.js';
import { keysFor } from '../scriptlets/match.js';
import { remoteElements } from './remoteElements.js';

let cache;

function load() {
  if (!cache) {
    cache = fetch(chrome.runtime.getURL('rules/cosmetic.json'))
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
  }
  return cache;
}

export function rulesFor(table, host, genericData = { excepted: [], noGeneric: [], noCosmetic: [] }, remote = {}) {
  const keys = keysFor(host);
  if (keys.some((k) => genericData.noCosmetic.includes(k))) return { hide: [], css: [], ext: [] };
  const entries = [table, remote].flatMap((t) => keys.filter((k) => Object.hasOwn(t, k)).map((k) => t[k]));
  const pick = (on, off, extra = []) => {
    const out = new Set(extra);
    for (const e of entries) for (const s of e[on] || []) out.add(s);
    for (const e of entries) for (const s of e[off] || []) out.delete(s);
    return [...out];
  };
  const shared = keys.some((k) => genericData.noGeneric.includes(k)) ? [] : genericData.excepted;
  return {
    hide: pick('hide', 'show', shared.filter(([, kind]) => kind === 'hide').map(([t]) => t)),
    css: pick('css', 'cssOff', shared.filter(([, kind]) => kind === 'css').map(([t]) => t)),
    ext: pick('ext', 'extOff'),
  };
}

export const selectorsFor = (table, host) => rulesFor(table, host).hide;

export async function siteRulesFor(host) {
  const { hide, css, ext } = rulesFor(await load(), host, generic, await remoteElements());
  // 每个选择器单独一条规则：某一条浏览器不认识时不会连累其他规则
  return { css: [...hide.map((s) => `${s}{display:none!important}`), ...css].join('\n'), ext };
}
