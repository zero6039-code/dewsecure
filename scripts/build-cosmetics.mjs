#!/usr/bin/env node
// 把过滤列表里的元素隐藏 / CSS 注入 / 过程式规则编译给扩展使用
//   rules/cosmetic.json               按站点：hide / show（例外）/ css（样式注入）/ ext（过程式，交给 ExtendedCss）
//   rules/generic.css                 全站通用隐藏（没有任何站点例外的那部分，浏览器原生注入）
//   src/generated/cosmeticGeneric.js  有站点例外的通用选择器，以及关闭通用 / 全部元素隐藏的站点
// 用法: node scripts/build-cosmetics.mjs <2.txt> <224.txt>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.([a-z0-9-]+|\*)$/;
const PROCEDURAL = /:(has-text|contains|upward|nth-ancestor|matches-css|matches-attr|matches-property|matches-path|matches-media|xpath|min-text-length|watch-attr|remove|others|if|if-not|-abp-)\b|:-abp-|\[-ext-/;
const BAD_CSS = /url\s*\(|image-set|@|expression\s*\(|javascript:|<|\\|\/\*/i;

function balanced(s) {
  let quote = '';
  const stack = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') stack.push(c === '(' ? ')' : ']');
    else if (c === ')' || c === ']') { if (stack.pop() !== c) return false; }
  }
  return !quote && !stack.length;
}

const WHOLE_PAGE = /(^|,)\s*(\*|html|body|:root)\s*(,|$)/i;

// 拒绝一切可能“吃掉”后续 CSS 或注入声明的选择器
export function isSafeSelector(s) {
  if (!s || s.length > 300 || /[{}@\\<\n]|\/\*/.test(s) || s.startsWith('+js(') || PROCEDURAL.test(s) || /:style\(/.test(s)) return false;
  return balanced(s) && !WHOLE_PAGE.test(s);
}

// `选择器 { 声明 }`。允许作用于 html/body（解除滚动锁定要用），但不允许把整页藏掉
export function parseStyle(rule) {
  const m = /^([^{}]+?)\s*\{\s*([^{}]*?)\s*\}$/.exec(rule);
  if (!m) return null;
  const [, selector, decl] = m;
  if (!decl || selector.length > 300 || decl.length > 400 || BAD_CSS.test(selector) || BAD_CSS.test(decl) || !balanced(selector)) return null;
  if (WHOLE_PAGE.test(selector) && /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0|remove\s*:/i.test(decl)) return null;
  return { selector, decl };
}

// 返回 { kind: 'hide'|'css'|'ext', text }；不支持的返回 null
export function classify(marker, raw) {
  const body = raw.trim();
  if (marker.includes('%') || body.startsWith('+js(') || body.startsWith('^')) return null;
  if (marker.includes('$')) {
    const style = parseStyle(body);
    if (!style) return null;
    const text = `${style.selector} { ${style.decl} }`;
    return { kind: marker.includes('?') || PROCEDURAL.test(style.selector) || /remove\s*:/.test(style.decl) ? 'ext' : 'css', text };
  }
  const styled = /^(.+):style\((.+)\)$/.exec(body);
  if (styled) return classify(marker.replace('#', '#$'), `${styled[1]} { ${styled[2]} }`);
  if (marker.includes('?') || PROCEDURAL.test(body)) {
    if (body.length > 300 || /[{}<\n]|\/\*/.test(body) || !balanced(body) || WHOLE_PAGE.test(body)) return null;
    const removed = /^(.+):remove\(\)$/.exec(body);
    return { kind: 'ext', text: removed ? `${removed[1]} { remove: true }` : `${body} { display: none !important }` };
  }
  return isSafeSelector(body) ? { kind: 'hide', text: body } : null;
}

const MARKER = /^([^#\s$]*)(#@?\$?\??#)(.+)$/;
const KEYS = { hide: ['hide', 'show'], css: ['css', 'cssOff'], ext: ['ext', 'extOff'] };

export function compileAll(texts) {
  const sites = {}, generic = new Map(), excepted = new Set(), dropped = new Set();
  const noGeneric = new Set(), noCosmetic = new Set();
  const add = (d, key, value) => {
    if (!HOST.test(d)) return;
    const e = (sites[d] ||= {});
    if (!(e[key] ||= []).includes(value)) e[key].push(value);
  };
  for (const raw of texts.join('\n').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('!') || line.startsWith('[$')) continue;

    const exemption = /^@@\|\|([a-z0-9.-]+?)(?:\^|\/)[^$]*\$(.+)$/.exec(line);
    if (exemption) {
      const options = exemption[2].split(',');
      if (options.some((o) => o === 'elemhide' || o === 'document')) noCosmetic.add(exemption[1]);
      else if (options.includes('generichide') || options.includes('ghide')) noGeneric.add(exemption[1]);
      continue;
    }

    const m = MARKER.exec(line);
    if (!m) continue;
    const [, list, marker, body] = m;
    const exception = marker.includes('@');
    const rule = classify(marker.replace('@', ''), body);
    if (!rule) continue;
    const hosts = list ? list.toLowerCase().split(',') : [];
    const included = hosts.filter((d) => HOST.test(d));
    const excluded = hosts.filter((d) => d.startsWith('~')).map((d) => d.slice(1)).filter((d) => HOST.test(d));
    if (hosts.length && !included.length && !excluded.length) continue;
    const [on, off] = KEYS[rule.kind];

    if (exception) {
      if (!included.length) dropped.add(rule.text); // 无域名的例外：整条通用规则作废
      included.forEach((d) => add(d, off, rule.text));
    } else if (included.length) {
      included.forEach((d) => add(d, on, rule.text));
      excluded.forEach((d) => add(d, off, rule.text));
    } else if (rule.kind !== 'ext') { // 通用过程式规则要在每个页面上跑脚本，代价太大，不收
      generic.set(rule.text, rule.kind);
      excluded.forEach((d) => add(d, off, rule.text));
    }
  }
  dropped.forEach((t) => generic.delete(t));
  for (const e of Object.values(sites)) for (const t of [...(e.show || []), ...(e.cssOff || [])]) if (generic.has(t)) excepted.add(t);

  const css = [], selectors = [];
  for (const [text, kind] of generic) {
    if (excepted.has(text)) continue;
    css.push(kind === 'hide' ? `${text}{display:none!important}` : text);
    if (kind === 'hide') selectors.push(text);
  }
  return {
    sites,
    genericCss: css.join('\n') + '\n',
    selectors,
    genericData: {
      excepted: [...excepted].map((t) => [t, generic.get(t)]),
      noGeneric: [...noGeneric].sort(),
      noCosmetic: [...noCosmetic].sort(),
    },
  };
}

// 只取按站点的隐藏规则（测试用）
export function compile(text, table = {}) {
  return Object.assign(table, compileAll([text]).sites);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const inputs = process.argv.slice(2);
  if (!inputs.length) { console.error('用法: node scripts/build-cosmetics.mjs <list.txt> [...]'); process.exit(1); }
  const out = compileAll(inputs.map((f) => fs.readFileSync(f, 'utf8')));
  if (Object.keys(out.sites).length < 1000 || out.selectors.length < 1000) { console.error('解析结果过少，拒绝覆盖现有数据'); process.exit(1); }
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extensions');
  for (const b of ['chrome', 'firefox', 'opera']) {
    fs.writeFileSync(path.join(root, b, 'rules', 'cosmetic.json'), JSON.stringify(out.sites));
    fs.writeFileSync(path.join(root, b, 'rules', 'generic.css'), out.genericCss);
  }
  fs.writeFileSync(path.join(root, 'chrome', 'src', 'generated', 'cosmeticGeneric.js'),
    '// 由 scripts/build-cosmetics.mjs 从 AdGuard 过滤列表 (GPL-3.0) 生成，勿手改\nexport default ' + JSON.stringify(out.genericData) + ';\n');
  console.log(`元素隐藏：${Object.keys(out.sites).length} 个站点，通用 ${out.selectors.length} 条静态 + ${out.genericData.excepted.length} 条带例外；`
    + `关闭通用 ${out.genericData.noGeneric.length} 站，关闭全部 ${out.genericData.noCosmetic.length} 站`);
}
