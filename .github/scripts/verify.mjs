import fs from 'node:fs';
import { chromium } from 'playwright';

const reports = JSON.parse(fs.readFileSync('reports.json', 'utf8'));
const browser = await chromium.launch({
  headless: true,
  args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
});
const out = [];

for (const r of reports) {
  const shape = typeof r.report_shape === 'string' ? JSON.parse(r.report_shape) : (r.report_shape || {});
  const rules = Array.isArray(shape.rules) ? shape.rules : [];
  let topStatus = 0;
  const ctx = await browser.newContext({
    ignoreHTTPSErrors: true,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const page = await ctx.newPage();
  // 阻断常见反调试 alert/debugger 弹窗
  page.on('dialog', d => d.dismiss().catch(() => {}));
  const requests = [];
  page.on('request', req => requests.push(req.url()));

  let verdict = 'needs_review';
  let evidence = '';
  let dom_evidence = { images: [], iframes: [], adScripts: [], suspiciousHosts: [] };

  try {
    let resp;
    try { resp = await page.goto('https://' + r.domain, { waitUntil: 'domcontentloaded', timeout: 20000 }); }
    catch { resp = await page.goto('http://' + r.domain, { waitUntil: 'domcontentloaded', timeout: 20000 }); }
    topStatus = resp?.status() ?? 0;
    const topTitle = await page.title().catch(()=> '');
    if (topStatus >= 400 || /Port Not Bind|AAA-CDN/i.test(topTitle)) {
      out.push({ id:r.id, domain:r.domain, type:r.type, verdict:'unverifiable', evidence:`cdn_entry_${topStatus}: ${topTitle}`, rules, dom_evidence:{entry_status:topStatus,title:topTitle} });
      await ctx.close();
      continue;
    }
    await page.waitForTimeout(2500); // 等动态广告注入

    const hideRules = rules.filter(x => x.type === 'hide' && x.selector);
    let matched = 0;
    for (const h of hideRules) matched += await page.locator(h.selector).count().catch(() => 0);

    // 采集 DOM/网络证据供模型推理修复方案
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
      verdict = matched > 0 ? 'plausible' : 'needs_review';
      evidence = matched > 0 ? `matched ${matched}` : 'selector matched 0; inspect dom_evidence';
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
