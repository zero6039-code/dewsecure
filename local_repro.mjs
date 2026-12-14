import { chromium } from 'playwright';

const domain = '8.j7680xxx.cc';
const selectors = ['img']; // 你上报的 hide 规则

const browser = await chromium.launch({
  headless: true,
  args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
});

const ctx = await browser.newContext({
  ignoreHTTPSErrors: true,
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
});
const page = await ctx.newPage();
page.on('dialog', d => d.dismiss().catch(() => {}));

const requests = [];
page.on('request', req => {
  const url = req.url();
  if (/\.(jpg|jpeg|png|gif|webp|avif)(\?|$)/i.test(url)) {
    requests.push({ url, resourceType: req.resourceType() });
  }
});

try {
  const resp = await page.goto(`https://${domain}/`, {
    waitUntil: 'domcontentloaded',
    timeout: 20000,
  });
  await page.waitForTimeout(3000);
  const title = await page.title().catch(() => '');
  const matched = {};
  for (const sel of selectors) {
    matched[sel] = await page.locator(sel).count().catch(() => 0);
  }
  console.log(JSON.stringify({
    domain,
    httpStatus: resp?.status(),
    title,
    matched,
    imageRequests: requests,
  }, null, 2));
} catch (e) {
  console.log(JSON.stringify({ domain, error: String(e.message || e), imageRequests: requests }, null, 2));
} finally {
  await browser.close();
}
