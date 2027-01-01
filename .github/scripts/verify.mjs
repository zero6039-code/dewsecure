import fs from 'node:fs';
import { chromium } from 'playwright';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const PRIVATE_V4 = [
  /^0\./, /^10\./, /^127\./, /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

function isPrivateIP(ip) {
  const v = isIP(ip);
  if (v === 4) return PRIVATE_V4.some(re => re.test(ip));
  if (v === 6) {
    const low = ip.toLowerCase();
    if (low === '::1' || low === '::') return true;
    if (/^f[cd][0-9a-f]{2}:/.test(low)) return true;       // fc00::/7
    if (/^fe[89ab][0-9a-f]:/.test(low)) return true;       // fe80::/10
    const m = low.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);  // IPv4-mapped
    if (m) return PRIVATE_V4.some(re => re.test(m[1]));
    return false;
  }
  return true;
}

// 与 validate.ts 的 normalizeHost 语义保持一致（Deno 端用 tldts，这里内联最小实现）
function normalizeHost(raw) {
  if (typeof raw !== 'string') return null;
  const h = raw.trim().toLowerCase().replace(/[.]$/, '');
  if (h.length < 4 || h.length > 253) return null;
  const labels = h.split('.');
  if (labels.length < 2 || !labels.every(l => LABEL.test(l))) return null;
  if (isIP(h)) return null;                              // 拒绝纯 IP / [::1]
  return h;
}

async function hostIsPublic(host) {
  try {
    const addrs = await lookup(host, { all: true, verbatim: true });
    if (!addrs.length) return false;
    return addrs.every(a => !isPrivateIP(a.address));
  } catch { return false; }
}

const reports = JSON.parse(fs.readFileSync('reports.json', 'utf8'));
const browser = await chromium.launch({
  headless: true,
  // 访问的是用户上报的不可信网站：保留 Chromium 沙箱（Playwright 默认会关掉它）
  chromiumSandbox: true,
  args: ['--disable-blink-features=AutomationControlled'],
});
const out = [];

for (const r of reports) {
  const shape = typeof r.report_shape === 'string' ? JSON.parse(r.report_shape) : (r.report_shape || {});
  const rules = Array.isArray(shape.rules) ? shape.rules : [];
  let topStatus = 0;

  // 入口域名先规范化 + 预解析，阻断 evil.com@127.0.0.1 / 0x7f.1 / 2130706433 / DNS→169.254.x
  const host = normalizeHost(r.domain);
  if (!host || !(await hostIsPublic(host))) {
    out.push({ id:r.id, domain:r.domain, type:r.type, verdict:'unverifiable',
               evidence:'invalid or private domain', rules,
               dom_evidence:{ entry_status:0, title:'' } });
    continue;
  }
  r.domain = host;
  // 打开被上报的具体页面；子域名和路径来自用户，校验后才使用
  const sub = normalizeHost(shape.host);
  const target = sub && sub.endsWith('.' + host) && await hostIsPublic(sub) ? sub : host;
  const path = typeof shape.path === 'string' && /^\/(?!\/)[^\s\\]{0,199}$/.test(shape.path) ? shape.path : '';

  const ctx = await browser.newContext({
    ignoreHTTPSErrors: true,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const page = await ctx.newPage();
  page.on('dialog', d => d.dismiss().catch(() => {}));
  const requests = [];
  page.on('request', req => requests.push(req.url()));

  // 全量路由拦截：重定向 / iframe / 子资源都过一遍私网检查
  await page.route('**/*', async route => {
    try {
      const u = new URL(route.request().url());
      if (u.protocol === 'data:') return route.continue();
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return route.abort();
      if (isIP(u.hostname) ? isPrivateIP(u.hostname) : !(await hostIsPublic(u.hostname))) return route.abort();
      return route.continue();
    } catch { return route.abort(); }
  });

  let verdict = 'needs_review';
  let evidence = '';
  let dom_evidence = { images: [], iframes: [], adScripts: [], suspiciousHosts: [] };

  try {
    let resp;
    try { resp = await page.goto('https://' + target + path, { waitUntil: 'domcontentloaded', timeout: 20000 }); }
    catch { resp = await page.goto('http://' + target + path, { waitUntil: 'domcontentloaded', timeout: 20000 }); }
    topStatus = resp?.status() ?? 0;
    const topTitle = await page.title().catch(()=> '');
    if (topStatus >= 400 || /Port Not Bind|AAA-CDN/i.test(topTitle)) {
      out.push({ id:r.id, domain:r.domain, type:r.type, verdict:'unverifiable',
                 evidence:`cdn_entry_${topStatus}: ${topTitle}`, rules,
                 dom_evidence:{ entry_status:topStatus, title:topTitle } });
      await ctx.close();
      continue;
    }
    await page.waitForTimeout(2500);

    const hideRules = rules.filter(x => x.type === 'hide' && x.selector);
    let matched = 0, invalidSelectors = 0;
    for (const hr of hideRules) {
      try { matched += await page.locator(hr.selector).count(); }
      catch { invalidSelectors += 1; }
    }

    dom_evidence = await page.evaluate(() => ({
      title: document.title,
      url: location.href,
      images: [...document.querySelectorAll('img')].slice(0, 30).map(el => ({
        src: el.currentSrc || el.src, class: el.className, id: el.id,
        width: el.naturalWidth, height: el.naturalHeight, alt: el.alt,
      })),
      iframes: [...document.querySelectorAll('iframe')].slice(0, 20).map(el => ({
        src: el.src, class: el.className, id: el.id,
      })),
      adScripts: [...document.scripts].map(s => s.src).filter(Boolean).slice(0, 30),
      suspiciousHosts: [...new Set([...performance.getEntriesByType('resource')].map(x => {
        try { return new URL(x.name).host; } catch { return ''; }
      }).filter(h => h && h !== location.host))].slice(0, 30),
      bodyTextSample: document.body?.innerText?.slice(0, 300) || '',
    }));

    if (r.type === 'missed') {
      if (matched > 0) { verdict = 'plausible'; evidence = `matched ${matched}`; }
      else if (invalidSelectors > 0) { verdict = 'needs_review'; evidence = `invalid selector(s): ${invalidSelectors}`; }
      else if ((dom_evidence.suspiciousHosts || []).length || (dom_evidence.adScripts || []).length) {
        verdict = 'needs_review';
        evidence = 'selector matched 0 but suspicious hosts/scripts present; inspect dom_evidence';
      } else {
        verdict = 'needs_review';
        evidence = 'selector matched 0; inspect dom_evidence';
      }
    }
  } catch (e) {
    verdict = 'unverifiable';
    evidence = 'playwright: ' + String(e.message || e);
  } finally {
    await ctx.close();
  }
  out.push({ id: r.id, domain: r.domain, type: r.type, verdict, evidence, rules, dom_evidence });
}

await browser.close();
fs.writeFileSync('verify_result.json', JSON.stringify(out, null, 2));
