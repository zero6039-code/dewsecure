#!/usr/bin/env node
// 编译 AdGuard 的 scriptlet 规则和 $removeparam 规则
//   src/generated/scriptletTable.js  #%#//scriptlet(...)（来自 2、224、3）
//   src/generated/removeParams.js    $removeparam（来自 17 URL Tracking）
// 用法: node scripts/build-scriptlets.mjs <含 2.txt 3.txt 17.txt 224.txt 的目录>
// 不收 trusted-* scriptlet（可写任意内容，权限过大）和 #%# 裸 JavaScript。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.([a-z0-9-]+|\*)$/;

// 'name', 'a\'b', "c" → ['name', "a'b", 'c']；格式不对返回 null
export function parseArgs(body) {
  const out = [];
  let i = 0;
  const space = () => { while (/\s/.test(body[i] || '')) i++; };
  for (space(); i < body.length; space()) {
    const quote = body[i++];
    if (quote !== "'" && quote !== '"') return null;
    let value = '';
    while (i < body.length && body[i] !== quote) {
      if (body[i] === '\\' && body[i + 1] === quote) i++;
      value += body[i++];
    }
    if (body[i++] !== quote) return null;
    out.push(value);
    space();
    if (i < body.length && body[i++] !== ',') return null;
  }
  return out;
}

export function compileScriptlets(texts) {
  const rules = [], index = new Map(), domains = {}, except = {}, off = new Set(), generic = new Set();
  const add = (map, key, value) => { (map[key] ||= []).includes(value) || map[key].push(value); };
  const idOf = (args) => {
    const key = JSON.stringify(args);
    if (!index.has(key)) index.set(key, rules.push(args) - 1);
    return index.get(key);
  };
  for (const raw of texts.join('\n').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('!') || line.startsWith('[$')) continue;
    const exemption = /^@@\|\|([a-z0-9.-]+)\^\$(.+)$/.exec(line);
    if (exemption && exemption[2].split(',').some((o) => o === 'jsinject' || o === 'document')) { off.add(exemption[1]); continue; }
    const m = /^([^#$\s]*)#(@?)%#\/\/scriptlet\((.*)\)$/.exec(line);
    if (!m) continue;
    const [, list, exception, body] = m;
    const args = parseArgs(body);
    if (!args || (!exception && (!args.length || args[0].startsWith('trusted-')))) continue;
    const hosts = list ? list.toLowerCase().split(',') : [];
    const include = hosts.filter((h) => DOMAIN.test(h));
    const exclude = hosts.filter((h) => h.startsWith('~') && DOMAIN.test(h.slice(1))).map((h) => h.slice(1));
    if (hosts.length && !include.length && !exclude.length) continue;
    if (exception) {
      // 不带参数 = 该站点全部关闭；只有名字 = 关闭同名；否则只关闭完全一致的那条
      for (const d of include.length ? include : ['*']) add(except, d, JSON.stringify(args));
      continue;
    }
    const id = idOf(args);
    if (include.length) include.forEach((d) => add(domains, d, id));
    else generic.add(id);
    exclude.forEach((d) => add(except, d, JSON.stringify(args)));
  }
  return { rules, generic: [...generic], domains, except, off: [...off].sort() };
}

export function compileRemoveParams(text) {
  const generic = new Set(), domains = {}, exclude = new Set();
  const PARAM = /^[A-Za-z0-9_.[\]-]+$/;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('!') || !/[$,]removeparam/.test(line)) continue;
    const allow = line.startsWith('@@');
    const m = /^(.*?)\$(.*)$/.exec(allow ? line.slice(2) : line);
    if (!m) continue;
    const [, pattern, options] = m;
    const opts = options.split(',');
    const param = opts.find((o) => o === 'removeparam' || o.startsWith('removeparam='))?.slice('removeparam='.length);
    const limit = opts.find((o) => o.startsWith('domain='))?.slice(7).split('|') || [];
    const host = /^\|\|([a-z0-9-]+(?:\.[a-z0-9-]+)+)/.exec(pattern)?.[1];
    if (allow) {
      // 例外宁可放宽：整个主机都不做 AdGuard 的参数清理
      [host, ...limit.filter((d) => !d.startsWith('~'))].forEach((d) => d && exclude.add(d));
      continue;
    }
    const others = opts.filter((o) => !/^(removeparam|domain=)/.test(o) && !/^(document|doc|subdocument)$/.test(o));
    if (!param || !PARAM.test(param) || others.length || limit.some((d) => d.startsWith('~'))) continue;
    const targets = /^\|\|[a-z0-9.-]+\^$/.test(pattern) ? [host] : !pattern || pattern === '*' ? limit : null;
    if (!targets || (pattern && pattern !== '*' && limit.length)) continue;
    if (!targets.length) generic.add(param);
    else for (const d of targets) if (DOMAIN.test(d) && !d.endsWith('*')) (domains[d] ||= new Set()).add(param);
  }
  return {
    generic: [...generic].sort(),
    domains: Object.fromEntries(Object.entries(domains).map(([d, s]) => [d, [...s].sort()])),
    exclude: [...exclude].sort(),
  };
}

// 打包成几个大字符串：每个框架启动时不需要解析整张表，用 indexOf 查自己的域名即可
export function pack({ rules, generic, domains, except, off }) {
  const lines = (map) => '\n' + Object.entries(map).map(([k, v]) => `${k}\t${JSON.stringify(v)}`).join('\n') + '\n';
  return {
    rules: rules.map((r) => JSON.stringify(r)).join('\n'),
    generic,
    domains: lines(domains),
    except: lines(except),
    off: '\n' + off.join('\n') + '\n',
  };
}

// 只导出规则里用到的 scriptlet 函数：整个库约 600KB，且要注入到每个框架
export async function emitFunctions(table) {
  const lib = path.join(ROOT, 'extensions', 'chrome', 'node_modules', '@adguard', 'scriptlets', 'dist', 'index.js');
  const { scriptlets } = await import(lib);
  const fns = new Map(), names = {};
  for (const [name] of table.rules) {
    if (Object.hasOwn(names, name)) continue;
    let fn;
    try { fn = scriptlets.getScriptletFunction(name); } catch { continue; }
    if (typeof fn !== 'function' || /^trusted/i.test(fn.name)) continue;
    fns.set(fn.name, fn.toString());
    names[name] = fn.name;
  }
  // 删掉库里不认识（或别名指向 trusted-*）的规则
  const keep = new Map();
  const rules = [];
  table.rules.forEach((r, i) => { if (Object.hasOwn(names, r[0])) keep.set(i, rules.push(r) - 1); });
  const remap = (ids) => ids.filter((i) => keep.has(i)).map((i) => keep.get(i));
  const domains = Object.fromEntries(Object.entries(table.domains).map(([d, ids]) => [d, remap(ids)]).filter(([, ids]) => ids.length));
  const code = [...fns.values()].join('\n')
    + `\nexport const fns = { ${Object.entries(names).map(([alias, fn]) => `${JSON.stringify(alias)}: ${fn}`).join(', ')} };\n`;
  return { table: { ...table, rules, generic: remap(table.generic), domains }, code };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) { console.error('用法: node scripts/build-scriptlets.mjs <dir>'); process.exit(1); }
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  const { table, code } = await emitFunctions(compileScriptlets(['2.txt', '224.txt', '3.txt'].map(read)));
  const params = compileRemoveParams(read('17.txt'));
  if (table.rules.length < 1000 || params.generic.length < 50) throw new Error('解析结果过少，拒绝覆盖现有数据');
  const out = path.join(ROOT, 'extensions', 'chrome', 'src', 'generated');
  const head = '// 由 scripts/build-scriptlets.mjs 从 AdGuard 过滤列表 (GPL-3.0) 生成，勿手改\nexport default ';
  fs.writeFileSync(path.join(out, 'scriptletTable.js'), head + JSON.stringify(pack(table)) + ';\n');
  fs.writeFileSync(path.join(out, 'scriptletFns.js'), head.replace('export default ', '') + code);
  fs.writeFileSync(path.join(out, 'removeParams.js'), head + JSON.stringify(params) + ';\n');
  console.log(`scriptlet ${table.rules.length} 种 / ${Object.keys(table.domains).length} 个站点；去参 通用 ${params.generic.length}，站点 ${Object.keys(params.domains).length}，例外 ${params.exclude.length}`);
}
