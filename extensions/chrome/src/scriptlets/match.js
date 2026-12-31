// 按主机名挑出要运行的 scriptlet。支持 example.com（含子域）和 example.*（任意后缀）
export function keysFor(host) {
  const labels = host.toLowerCase().split('.');
  const keys = [];
  for (let i = 0; i < labels.length; i++) {
    const tail = labels.slice(i);
    keys.push(tail.join('.'));
    // example.* ：依次把末尾 1~2 段当作后缀（.com、.com.my）
    for (let drop = 1; drop <= 2 && tail.length > drop; drop++) keys.push(tail.slice(0, -drop).join('.') + '.*');
  }
  return keys;
}

// 表的格式见 scripts/build-scriptlets.mjs 的 pack()
function lookup(lines, key) {
  const at = lines.indexOf(`\n${key}\t`);
  if (at < 0) return [];
  const start = at + key.length + 2;
  return JSON.parse(lines.slice(start, lines.indexOf('\n', start)));
}

export function matchScriptlets(table, host) {
  const keys = keysFor(host);
  if (keys.some((k) => table.off.includes(`\n${k}\n`))) return [];
  const ids = new Set(table.generic);
  const disabled = new Set();
  for (const k of [...keys, '*']) {
    for (const id of lookup(table.domains, k)) ids.add(id);
    for (const e of lookup(table.except, k)) disabled.add(e);
  }
  if (disabled.has('[]') || !ids.size) return [];
  const rules = table.rules.split('\n');
  return [...ids].map((id) => JSON.parse(rules[id]))
    .filter((r) => !disabled.has(JSON.stringify(r)) && !disabled.has(JSON.stringify([r[0]])));
}
