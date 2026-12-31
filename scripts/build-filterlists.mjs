#!/usr/bin/env node
// 把 AdGuard 过滤器编译成静态 DNR 规则:
//   rules/regional.json       AdGuard 中文过滤器 (224) 全部可表达的网络规则
//   rules/ads-extra.json      AdGuard Base (2) 里现有规则没有的域名 + 例外规则
//   rules/trackers-extra.json AdGuard Tracking (3) 里现有规则没有的域名 + 例外规则
// 用法: node scripts/build-filterlists.mjs <含 2.txt 3.txt 224.txt 的目录>
// 来源: https://github.com/AdguardTeam/FiltersRegistry/tree/master/platforms/extension/chromium/filters (GPL-3.0)
// 只做网络层规则；遇到无法等价表达的修饰符时整条跳过，宁可漏拦也不错拦。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = {
  script: 'script', image: 'image', stylesheet: 'stylesheet', xmlhttprequest: 'xmlhttprequest',
  subdocument: 'sub_frame', media: 'media', font: 'font', ping: 'ping', websocket: 'websocket',
  object: 'object', other: 'other',
};
const ALIASES = { '3p': 'third-party', '1p': '~third-party', 'first-party': '~third-party', xhr: 'xmlhttprequest', css: 'stylesheet', frame: 'subdocument' };
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export function parseRule(line) {
  if (!line || line.startsWith('!') || line.startsWith('[')) return null;
  if (/#[@$%?]*#|\$\$|\$@\$/.test(line)) return null; // 元素隐藏 / 脚本 / HTML 过滤
  const allow = line.startsWith('@@');
  let pattern = allow ? line.slice(2) : line;
  if (pattern.startsWith('/') && /\/(\$[^/]*)?$/.test(pattern)) return null; // 正则规则
  let options = '';
  const at = pattern.lastIndexOf('$');
  if (at >= 0) { options = pattern.slice(at + 1); pattern = pattern.slice(0, at); }

  const condition = {};
  const types = [], notTypes = [], include = [], exclude = [];
  let important = false, popup = false, documentWide = false, redirect = null;
  for (let opt of options ? options.split(',') : []) {
    const [rawName, value] = opt.trim().split('=');
    const negated = rawName.startsWith('~');
    let name = ALIASES[rawName.replace(/^~/, '')] || rawName.replace(/^~/, '');
    if (negated) name = name.startsWith('~') ? name.slice(1) : '~' + name;
    const bare = name.replace(/^~/, '');
    if (TYPES[bare]) (name.startsWith('~') ? notTypes : types).push(TYPES[bare]);
    else if (bare === 'third-party') condition.domainType = name.startsWith('~') ? 'firstParty' : 'thirdParty';
    else if (name === 'important') important = true;
    else if (name === 'redirect' && value && !allow) redirect = value;
    else if (name === 'match-case') condition.isUrlFilterCaseSensitive = true;
    else if (name === 'popup') popup = true;
    else if (name === 'all' && !allow) documentWide = true;
    else if (name === 'domain' && value) {
      for (const d of value.toLowerCase().split('|')) {
        const not = d.startsWith('~');
        const host = not ? d.slice(1) : d;
        if (!HOST.test(host)) { if (not) return null; continue; } // 通配域名无法表达
        (not ? exclude : include).push(host);
      }
      if (!include.length && !exclude.length) return null;
    } else if (name === 'denyallow' && value) {
      condition.excludedRequestDomains = value.toLowerCase().split('|').filter((d) => HOST.test(d));
    } else return null;
  }
  // 弹窗规则 DNR 无法表达
  if (popup && !types.length && !documentWide) return null;

  if (include.length) condition.initiatorDomains = include;
  if (exclude.length) condition.excludedInitiatorDomains = exclude;
  if (types.length) condition.resourceTypes = [...new Set(types)];
  else if (notTypes.length) condition.excludedResourceTypes = [...new Set(['main_frame', ...notTypes])];

  if (pattern === '*') pattern = '';
  const domain = /^\|\|([a-z0-9.-]+)\^$/.exec(pattern)?.[1];
  if (domain && HOST.test(domain)) return { allow, important, domain, condition, redirect };
  if (!pattern) {
    // 空模式只有在限定了来源网站和资源类型时才安全
    if (!include.length || !types.length) return null;
  } else {
    if (!/^[\x21-\x7e]+$/.test(pattern) || pattern.startsWith('||*')) return null;
    if (pattern.replace(/[*^|]/g, '').length < 4 && !include.length) return null;
    condition.urlFilter = pattern;
  }
  return { allow, important, domain: null, condition, redirect };
}

// mode: 'all' 全部网络规则；'domains' 只要域名规则和例外；'redirects' 只要 $redirect 替身规则
export function compile(texts, { protectedDomains = new Set(), alreadyBlocked = new Set(), domainsOnly = false, mode, redirectFiles } = {}) {
  mode ||= domainsOnly ? 'domains' : 'all';
  const lines = texts.join('\n').split(/\r?\n/).map((l) => l.trim());
  const disabled = new Set();
  for (const l of lines) {
    if (!/[$,]badfilter(,|$)/.test(l)) continue;
    disabled.add(l.replace(/,badfilter(?=,|$)/, '').replace(/\$badfilter,/, '$').replace(/\$badfilter$/, ''));
  }
  const groups = new Map();
  const singles = new Map();
  const covered = (d) => d.split('.').some((_, i, a) => i < a.length - 1 && alreadyBlocked.has(a.slice(i).join('.')));
  let skipped = 0;
  for (const line of lines) {
    if (disabled.has(line) || /[$,]badfilter(,|$)/.test(line)) continue;
    const r = parseRule(line);
    if (!r || (mode === 'domains' && !r.allow && !r.domain)) { skipped++; continue; }
    if (mode === 'redirects' ? !r.redirect : r.redirect) { skipped++; continue; }
    const file = r.redirect && redirectFiles?.get(r.redirect);
    if (r.redirect && !file) { skipped++; continue; }
    if (!r.allow && r.domain) {
      if (!r.condition.initiatorDomains && protectedDomains.has(r.domain)) { skipped++; continue; }
      if (!file && covered(r.domain)) continue; // 替身规则即使域名已被拦截也要保留
    }
    // DNR 同优先级时 allow > block > redirect，所以替身要比普通拦截高一级、且不超过例外规则
    const priority = (r.allow || file ? 2 : 1) + (r.important ? 100 : 0);
    const type = r.allow ? 'allow' : file ? 'redirect' : 'block';
    if (r.domain) {
      const key = JSON.stringify([priority, type, file, r.condition]);
      if (!groups.has(key)) groups.set(key, { priority, type, file, condition: r.condition, domains: new Set() });
      groups.get(key).domains.add(r.domain);
    } else {
      singles.set(JSON.stringify([priority, type, file, r.condition]), { priority, type, file, condition: r.condition });
    }
  }
  const rules = [];
  const push = (priority, type, file, condition) => rules.push({
    id: rules.length + 1, priority,
    action: file ? { type, redirect: { extensionPath: '/redirects/' + file } } : { type },
    condition,
  });
  for (const g of groups.values()) push(g.priority, g.type, g.file, { ...g.condition, requestDomains: [...g.domains].sort() });
  for (const s of singles.values()) push(s.priority, s.type, s.file, s.condition);
  return { rules, skipped };
}

// 替身名（含别名）→ 文件名；数据来自打包用的同一个 @adguard/scriptlets 版本
export function readRedirectFiles() {
  const base = path.join(ROOT, 'extensions', 'chrome', 'node_modules', '@adguard', 'scriptlets', 'dist');
  const files = fs.readdirSync(path.join(base, 'redirect-files'));
  const map = new Map();
  for (const { title, aliases = [] } of JSON.parse(fs.readFileSync(path.join(base, 'redirects.json'), 'utf8'))) {
    const file = files.find((f) => f === title) || files.find((f) => f.replace(/\.[a-z0-9]+$/, '') === title);
    if (!file || file === 'click2load.html') continue; // click2load 需要与后台通信，这里没有实现
    for (const name of [title, ...aliases]) map.set(name, file);
  }
  return map;
}

// Base 列表的路径级拦截规则。静态额度有限：条件相同的合并来源站点，全站生效的优先
export function compilePaths(texts, { alreadyBlocked = new Set(), budget = 3500 } = {}) {
  const { rules } = compile(texts, { mode: 'all' });
  const merged = new Map();
  for (const r of rules) {
    const { urlFilter, initiatorDomains, ...rest } = r.condition;
    if (r.action.type !== 'block' || !urlFilter) continue;
    const host = /^\|\|([a-z0-9.-]+)/.exec(urlFilter)?.[1];
    if (host && host.split('.').some((_, i, a) => i < a.length - 1 && alreadyBlocked.has(a.slice(i).join('.')))) continue;
    const key = JSON.stringify([r.priority, urlFilter, rest]);
    const prev = merged.get(key);
    if (!prev) merged.set(key, { priority: r.priority, action: r.action, condition: { urlFilter, ...rest }, initiators: initiatorDomains ? new Set(initiatorDomains) : null });
    else if (!initiatorDomains) prev.initiators = null;
    else if (prev.initiators) initiatorDomains.forEach((d) => prev.initiators.add(d));
  }
  const rank = (r) => (r.initiators ? 2 : r.condition.urlFilter.startsWith('||') ? 0 : 1);
  return [...merged.values()].sort((a, b) => rank(a) - rank(b)).slice(0, budget).map(({ initiators, ...r }, i) => ({
    id: i + 1, ...r,
    condition: initiators ? { ...r.condition, initiatorDomains: [...initiators].sort() } : r.condition,
  }));
}

function readProtected() {
  const roots = fs.readFileSync(path.join(ROOT, 'scripts', 'protected_domains.txt'), 'utf8')
    .split('\n').map((l) => l.trim().toLowerCase()).filter((l) => l && !l.startsWith('#'));
  return new Set([...roots, ...roots.map((d) => 'www.' + d)]);
}

// 现有静态规则里已经无条件拦截的域名，不重复收录
function readAlreadyBlocked(pattern) {
  const dir = path.join(ROOT, 'extensions', 'chrome', 'rules');
  const set = new Set();
  for (const f of fs.readdirSync(dir)) {
    if (!pattern.test(f)) continue;
    for (const r of JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))) {
      const keys = Object.keys(r.condition || {});
      if (r.action.type !== 'block' || keys.length !== 1) continue;
      const m = /^\|\|([a-z0-9.-]+)\^$/.exec(r.condition.urlFilter || '');
      for (const d of m ? [m[1]] : r.condition.requestDomains || []) set.add(d);
    }
  }
  return set;
}

const OUTPUTS = [
  { out: 'regional.json', list: '224.txt', dedupe: /^ads-[1-4][ab]?\.json$/, domainsOnly: false, min: 500 },
  { out: 'ads-extra.json', list: '2.txt', dedupe: /^ads-[1-4][ab]?\.json$/, domainsOnly: true, min: 500 },
  { out: 'trackers-extra.json', list: '3.txt', dedupe: /^(ads-[1-4]|trackers-[12])[ab]?\.json$/, domainsOnly: true, min: 100 },
];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) { console.error('用法: node scripts/build-filterlists.mjs <dir>'); process.exit(1); }
  const protectedDomains = readProtected();
  // 全部编译成功后才写盘：上游下载不完整时不覆盖任何现有数据
  const results = OUTPUTS.map((o) => {
    const { rules, skipped } = compile([fs.readFileSync(path.join(dir, o.list), 'utf8')], {
      protectedDomains, alreadyBlocked: readAlreadyBlocked(o.dedupe), domainsOnly: o.domainsOnly,
    });
    if (rules.length < o.min) throw new Error(`${o.out}: 只得到 ${rules.length} 条规则，拒绝写入`);
    if (rules.length > 15000) throw new Error(`${o.out}: 规则数 ${rules.length} 超过预算`);
    return { ...o, rules, skipped };
  });
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  const redirects = compile(['2.txt', '3.txt', '224.txt'].map(read), { protectedDomains, mode: 'redirects', redirectFiles: readRedirectFiles() });
  const paths = compilePaths([read('2.txt')], { alreadyBlocked: readAlreadyBlocked(/^(ads-[1-4][ab]?|ads-extra|trackers-.*)\.json$/) });
  if (redirects.rules.length < 100 || paths.length < 500) throw new Error('替身或路径规则过少，拒绝写入');
  results.push({ out: 'redirects.json', ...redirects }, { out: 'paths.json', rules: paths, skipped: 0 });
  for (const { out, rules, skipped } of results) {
    for (const b of ['chrome', 'firefox', 'opera']) {
      fs.writeFileSync(path.join(ROOT, 'extensions', b, 'rules', out), JSON.stringify(rules));
    }
    const domains = rules.reduce((n, r) => n + (r.condition.requestDomains?.length || 0), 0);
    console.log(`${out}: ${rules.length} 条规则 / ${domains} 个分组域名（跳过 ${skipped} 行）`);
  }
}
