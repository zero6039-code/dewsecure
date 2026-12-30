// 按站点的元素隐藏（EasyList / AdGuard 的 domain##selector 规则）。
// 数据由 scripts/build-cosmetics.mjs 生成到 rules/cosmetic.json；文件不存在时什么也不做。
let cache;

function load() {
  if (!cache) {
    cache = fetch(chrome.runtime.getURL('rules/cosmetic.json'))
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
  }
  return cache;
}

export function selectorsFor(table, host) {
  const labels = host.split('.');
  const out = new Set();
  const excluded = new Set();
  for (let i = 0; i < labels.length - 1; i++) {
    const e = table[labels.slice(i).join('.')];
    if (!e) continue;
    for (const s of e.hide || []) out.add(s);
    for (const s of e.show || []) excluded.add(s);
  }
  return [...out].filter((s) => !excluded.has(s));
}

export async function siteCssFor(host) {
  // 每个选择器单独一条规则：某一条浏览器不认识时不会连累其他规则
  return selectorsFor(await load(), host).map((s) => `${s}{display:none!important}`).join('\n');
}
