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
  let important = false, popup = false, documentWide = false;
  for (let opt of options ? options.split(',') : []) {
    const [rawName, value] = opt.trim().split('=');
    const negated = rawName.startsWith('~');
    let name = ALIASES[rawName.replace(/^~/, '')] || rawName.replace(/^~/, '');
    if (negated) name = name.startsWith('~') ? name.slice(1) : '~' + name;
    const bare = name.replace(/^~/, '');
    if (TYPES[bare]) (name.startsWith('~') ? notTypes : types).push(TYPES[bare]);
    else if (bare === 'third-party') condition.domainType = name.startsWith('~') ? 'firstParty' : 'thirdParty';
    else if (name === 'important') important = true;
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
  if (domain && HOST.test(domain)) return { allow, important, domain, condition };
  if (!pattern) {
    // 空模式只有在限定了来源网站和资源类型时才安全
    if (!include.length || !types.length) return null;
  } else {
    if (!/^[\x21-\x7e]+$/.test(pattern) || pattern.startsWith('||*')) return null;
    if (pattern.replace(/[*^|]/g, '').length < 4 && !include.length) return null;
    condition.urlFilter = pattern;
  }
  return { allow, important, domain: null, condition };
}

export function compile(texts, { protectedDomains = new Set(), alreadyBlocked = new Set(), domainsOnly = false } = {}) {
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
    if (!r || (domainsOnly && !r.allow && !r.domain)) { skipped++; continue; }
    if (!r.allow && r.domain) {
      if (!r.condition.initiatorDomains && protectedDomains.has(r.domain)) { skipped++; continue; }
      if (covered(r.domain)) continue;
    }
    const priority = (r.allow ? 2 : 1) + (r.important ? 100 : 0);
    const type = r.allow ? 'allow' : 'block';
    if (r.domain) {
      const key = JSON.stringify([priority, type, r.condition]);
      if (!groups.has(key)) groups.set(key, { priority, type, condition: r.condition, domains: new Set() });
      groups.get(key).domains.add(r.domain);
    } else {
      singles.set(JSON.stringify([priority, type, r.condition]), { priority, type, condition: r.condition });
    }
  }
  const rules = [];
  const push = (priority, type, condition) => rules.push({ id: rules.length + 1, priority, action: { type }, condition });
  for (const g of groups.values()) push(g.priority, g.type, { ...g.condition, requestDomains: [...g.domains].sort() });
  for (const s of singles.values()) push(s.priority, s.type, s.condition);
  return { rules, skipped };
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
  for (const { out, rules, skipped } of results) {
    for (const b of ['chrome', 'firefox', 'opera']) {
      fs.writeFileSync(path.join(ROOT, 'extensions', b, 'rules', out), JSON.stringify(rules));
    }
    const domains = rules.reduce((n, r) => n + (r.condition.requestDomains?.length || 0), 0);
    console.log(`${out}: ${rules.length} 条规则 / ${domains} 个分组域名（跳过 ${skipped} 行）`);
  }
}
