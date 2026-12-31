#!/usr/bin/env node
// 编译 $popup 规则。DNR 无法表达弹窗，由后台监听新开标签页后关闭（src/background/popupBlocker.js）
// 用法: node scripts/build-popups.mjs <含 2.txt 3.txt 224.txt 的目录>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

// 返回 { allow, domain } 或 { allow, rule: [pattern, include, exclude, party] }
export function parsePopup(line) {
  const allow = line.startsWith('@@');
  let pattern = allow ? line.slice(2) : line;
  const at = pattern.lastIndexOf('$');
  if (at < 0 || /#[@$%?]*#/.test(line)) return null;
  const options = pattern.slice(at + 1).split(',');
  pattern = pattern.slice(0, at);
  if (!options.includes('popup') && !(allow && options.includes('document'))) return null;
  const include = [], exclude = [];
  let party = 0;
  for (const o of options) {
    if (o === 'popup' || o === 'document' || o === 'important' || o === 'all' || o === 'subdocument') continue;
    if (o === 'third-party' || o === '3p') party = 3;
    else if (o === '~third-party' || o === '1p') party = 1;
    else if (o.startsWith('domain=')) {
      for (const d of o.slice(7).toLowerCase().split('|')) {
        const host = d.replace(/^~/, '');
        if (!HOST.test(host)) { if (d.startsWith('~')) return null; continue; }
        (d.startsWith('~') ? exclude : include).push(host);
      }
      if (!include.length && !exclude.length) return null;
    } else return null; // 不认识的修饰符宁可放过
  }
  if (pattern === '*') pattern = '';
  const domain = /^\|\|([a-z0-9.-]+)\^?$/.exec(pattern)?.[1];
  if (domain && HOST.test(domain) && !include.length && !exclude.length && !party) return { allow, domain };
  const regex = pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/');
  if (regex) { try { new RegExp(pattern.slice(1, -1)); } catch { return null; } }
  // 匹配一切的弹窗规则只在指定了来源网站时接受；过短的子串容易误关
  else if (!pattern ? !include.length : pattern.replace(/[*^|]/g, '').length < 4 && !include.length) return null;
  return { allow, rule: [pattern, include, exclude, party] };
}

export function compilePopups(texts, { protectedDomains = new Set() } = {}) {
  const out = { block: { domains: new Set(), rules: [] }, allow: { domains: new Set(), rules: [] } };
  const seen = new Set();
  for (const raw of texts.join('\n').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('!') || seen.has(line)) continue;
    seen.add(line);
    const p = parsePopup(line);
    if (!p) continue;
    const bucket = out[p.allow ? 'allow' : 'block'];
    if (p.domain) { if (p.allow || !protectedDomains.has(p.domain)) bucket.domains.add(p.domain); }
    else bucket.rules.push(p.rule);
  }
  for (const b of Object.values(out)) b.domains = [...b.domains].sort();
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) { console.error('用法: node scripts/build-popups.mjs <dir>'); process.exit(1); }
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extensions', 'chrome');
  const protectedSource = fs.readFileSync(path.join(root, '..', '..', 'scripts', 'protected.py'), 'utf8');
  const protectedDomains = new Set([...protectedSource.matchAll(/"([a-z0-9.-]+\.[a-z]{2,})"/g)].map((m) => m[1]));
  const out = compilePopups(['2.txt', '224.txt', '3.txt'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8')), { protectedDomains });
  const total = out.block.domains.length + out.block.rules.length;
  if (total < 500) throw new Error('弹窗规则过少，拒绝覆盖现有数据');
  fs.writeFileSync(path.join(root, 'src', 'generated', 'popupRules.js'),
    '// 由 scripts/build-popups.mjs 从 AdGuard 过滤列表 (GPL-3.0) 生成，勿手改\nexport default ' + JSON.stringify(out) + ';\n');
  console.log(`弹窗规则：拦截 ${out.block.domains.length} 个域名 + ${out.block.rules.length} 条模式；例外 ${out.allow.domains.length + out.allow.rules.length}`);
}
