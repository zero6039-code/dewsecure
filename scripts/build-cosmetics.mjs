#!/usr/bin/env node
// 把过滤列表里的按站点元素隐藏规则编译成 rules/cosmetic.json
// 用法: node scripts/build-cosmetics.mjs easylist.txt easylistchina.txt ...
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const PROCEDURAL = /:(has-text|contains|upward|nth-ancestor|matches-css|matches-attr|matches-path|matches-media|xpath|min-text-length|watch-attr|remove|style|others|if|if-not|-abp-)\b|:-abp-|\[-ext-/;

// 拒绝一切可能“吃掉”后续 CSS 或注入声明的选择器
export function isSafeSelector(s) {
  if (!s || s.length > 300 || /[{}@\\<\n]|\/\*/.test(s) || s.startsWith('+js(') || PROCEDURAL.test(s)) return false;
  let quote = '';
  const stack = [];
  for (const c of s) {
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') stack.push(c === '(' ? ')' : ']');
    else if (c === ')' || c === ']') { if (stack.pop() !== c) return false; }
  }
  if (quote || stack.length) return false;
  return !/^\s*(\*|html|body|:root)\s*$/i.test(s);
}

export function compile(text, table = {}) {
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('!')) continue;
    const m = /^([^#\s$]+)(#@?#)(.+)$/.exec(line);
    if (!m) continue; // 通用规则（无域名）和网络规则不收录
    const [, domains, sep, raw] = m;
    const selector = raw.trim();
    if (!isSafeSelector(selector)) continue;
    const list = domains.toLowerCase().split(',');
    const excluded = list.filter((d) => d.startsWith('~')).map((d) => d.slice(1));
    const included = list.filter((d) => HOST.test(d));
    if (!included.length) continue;
    const add = (d, key) => {
      if (!HOST.test(d)) return;
      const e = (table[d] ||= {});
      if (!(e[key] ||= []).includes(selector)) e[key].push(selector);
    };
    for (const d of included) add(d, sep === '##' ? 'hide' : 'show');
    if (sep === '##') for (const d of excluded) add(d, 'show');
  }
  return table;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const inputs = process.argv.slice(2);
  if (!inputs.length) { console.error('用法: node scripts/build-cosmetics.mjs <list.txt> [...]'); process.exit(1); }
  const table = {};
  for (const f of inputs) compile(fs.readFileSync(f, 'utf8'), table);
  const domains = Object.keys(table).length;
  if (!domains) { console.error('没有解析出任何规则，拒绝覆盖现有数据'); process.exit(1); }
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extensions');
  for (const b of ['chrome', 'firefox', 'opera']) {
    fs.writeFileSync(path.join(root, b, 'rules', 'cosmetic.json'), JSON.stringify(table));
  }
  console.log(`已生成 ${domains} 个站点的元素隐藏规则`);
}
