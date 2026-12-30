#!/usr/bin/env node
// 扩展对比测试：同一批网址分别跑“无扩展 / 扩展A / 扩展B”，输出广告拦截与钓鱼拦截指标。
//
//   node compare.mjs ads   --sites sites.txt --ext dew=../../extensions/chrome/dist --ext adguard=/path/to/adguard-mv3
//   node compare.mjs phish --urls phishing.txt --good good.txt --ext dew=... --ext adguard=...
//
// 可选: --setup  每个扩展启动后暂停，等你手动设置(如启用 AdGuard 中文过滤器、允许用户脚本)后按回车
//       --allow host1,host2  phish 模式下允许真实访问的域名(扩展拉取情报用)
//
// 安全: phish 模式下所有流量走本地假代理，不会访问任何真实钓鱼站点。
// 因此它只测“网址/名单阶段”的拦截，不测页面内容识别。
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline/promises';
import { chromium } from 'playwright';
import selfsigned from 'selfsigned';

const argv = process.argv.slice(2);
const mode = argv.shift();
const opts = { ext: [], allow: [] };
for (let i = 0; i < argv.length; i++) {
  const key = argv[i].replace(/^--/, '');
  if (key === 'setup') opts.setup = true;
  else if (key === 'ext') { const [name, ...p] = argv[++i].split('='); opts.ext.push({ name, dir: path.resolve(p.join('=')) }); }
  else if (key === 'allow') opts.allow = argv[++i].split(',');
  else opts[key] = argv[++i];
}
const readList = (f) => fs.readFileSync(f, 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
if (!['ads', 'phish'].includes(mode) || !opts.ext.length || !(mode === 'ads' ? opts.sites : opts.urls)) {
  console.error('用法见文件开头注释');
  process.exit(1);
}
for (const e of opts.ext) if (!fs.existsSync(path.join(e.dir, 'manifest.json'))) throw new Error(`${e.name}: ${e.dir} 里没有 manifest.json`);
const outDir = path.resolve(opts.out || 'results');
fs.mkdirSync(outDir, { recursive: true });

// ---------- phish 模式的本地假代理 ----------
async function startFakeProxy() {
  const page = '<!doctype html><title>stub</title><p>stub page</p>';
  const reply = (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); };
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'bench.local' }]);
  const tls = https.createServer({ key: pems.private, cert: pems.cert }, reply);
  await new Promise((r) => tls.listen(0, '127.0.0.1', r));
  const proxy = http.createServer(reply);
  proxy.on('connect', (req, client, head) => {
    const [host, port] = req.url.split(':');
    const real = opts.allow.includes(host);
    const upstream = net.connect(real ? Number(port) : tls.address().port, real ? host : '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${proxy.address().port}`, close: () => { proxy.close(); tls.close(); proxy.closeAllConnections(); tls.closeAllConnections(); } };
}

async function launch(ext, proxyUrl) {
  const args = ext ? [`--disable-extensions-except=${ext.dir}`, `--load-extension=${ext.dir}`] : [];
  const profile = path.join(outDir, 'profiles', `${mode}-${ext?.name || 'none'}`);
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: !opts.setup, args, ignoreHTTPSErrors: mode === 'phish',
    proxy: proxyUrl ? { server: proxyUrl } : undefined, viewport: { width: 1366, height: 768 },
  });
  if (ext) {
    await new Promise((r) => setTimeout(r, 10000)); // 等扩展初始化
    if (opts.setup) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      await rl.question(`请在浏览器里设置好 ${ext.name}，完成后按回车`);
      rl.close();
    }
  }
  return context;
}

// ---------- 广告 ----------
// 中立的常见广告位选择器，对两个扩展一视同仁
const AD_SELECTORS = ['ins.adsbygoogle', '[id^="google_ads_"]', '[id^="div-gpt-ad"]', 'iframe[src*="doubleclick"]',
  'iframe[src*="googlesyndication"]', 'iframe[id^="aswift_"]', '[class*="ad-banner"]', '[id*="taboola"]', '.OUTBRAIN'].join(',');
const site = (host) => host.split('.').slice(-2).join('.');

async function visit(context, url, shot) {
  const page = await context.newPage();
  const r = { requests: 0, blocked: 0, thirdPartyHosts: new Set(), ads: 0, text: 0, error: '' };
  page.on('request', () => r.requests++);
  page.on('requestfailed', (q) => { if (q.failure()?.errorText.includes('BLOCKED_BY')) r.blocked++; });
  page.on('response', (s) => {
    try {
      const host = new URL(s.url()).hostname;
      if (site(host) !== site(new URL(url).hostname)) r.thirdPartyHosts.add(host);
    } catch {}
  });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(5000);
    await page.mouse.wheel(0, 3000);
    await page.waitForTimeout(3000);
    r.ads = await page.$$eval(AD_SELECTORS, (els) => els.filter((e) => { const b = e.getBoundingClientRect(); return b.width >= 50 && b.height >= 50 && getComputedStyle(e).visibility !== 'hidden'; }).length);
    r.text = await page.evaluate(() => document.body?.innerText.length || 0);
    await page.screenshot({ path: shot });
  } catch (e) { r.error = e.message.split('\n')[0].slice(0, 80); }
  await page.close();
  return { ...r, thirdPartyHosts: r.thirdPartyHosts.size };
}

async function runAds() {
  const sites = readList(opts.sites);
  const configs = [null, ...opts.ext];
  const rows = [];
  for (const ext of configs) {
    const name = ext?.name || '无扩展';
    const context = await launch(ext);
    for (const [i, url] of sites.entries()) {
      rows.push({ name, url, ...(await visit(context, url, path.join(outDir, `${i}-${ext?.name || 'none'}.png`))) });
      console.log(name, url, 'done');
    }
    await context.close();
  }
  fs.writeFileSync(path.join(outDir, 'ads.json'), JSON.stringify(rows, null, 2));
  // 只汇总所有配置都打开成功的网址，避免失败页面拉低请求数
  const failed = new Set(rows.filter((r) => r.error).map((r) => r.url));
  const base = new Map(rows.filter((r) => r.name === '无扩展').map((r) => [r.url, r]));
  console.log(`\n共 ${sites.length} 个网址，${failed.size} 个有加载失败已排除`);
  console.log('| 配置 | 请求数 | 被拦截 | 第三方域名 | 可见广告位 | 疑似页面损坏 |\n| --- | --- | --- | --- | --- | --- |');
  for (const ext of configs) {
    const name = ext?.name || '无扩展';
    const ok = rows.filter((r) => r.name === name && !failed.has(r.url));
    const sum = (k) => ok.reduce((n, r) => n + r[k], 0);
    const broken = ok.filter((r) => base.get(r.url).text > 500 && r.text < base.get(r.url).text * 0.5).map((r) => r.url);
    console.log(`| ${name} | ${sum('requests')} | ${sum('blocked')} | ${sum('thirdPartyHosts')} | ${sum('ads')} | ${broken.length} |`);
    if (broken.length) console.log(`  ${name} 请人工查看: ${broken.join(' ')}`);
  }
}

// ---------- 钓鱼 ----------
async function runPhish() {
  const proxy = await startFakeProxy();
  const sets = [['钓鱼', readList(opts.urls)], ...(opts.good ? [['正常', readList(opts.good)]] : [])];
  const rows = [];
  for (const ext of opts.ext) {
    const context = await launch(ext, proxy.url);
    const page = await context.newPage();
    // 安全自检：确认流量确实走假代理，否则立即停止
    await page.goto('http://bench-sanity.example/');
    if (!(await page.content()).includes('stub page')) throw new Error('假代理未生效，已停止');
    for (const [set, urls] of sets) {
      for (const url of urls) {
        let verdict = 'passed';
        try {
          await page.goto(url, { timeout: 15000 });
          await page.waitForTimeout(1200);
        } catch (e) {
          // 扩展改写导航时 goto 会被中断，以最终地址为准
          if (e.message.includes('BLOCKED_BY')) verdict = 'blocked';
          else { await page.waitForTimeout(1200); verdict = 'error'; }
        }
        if (page.url().startsWith('chrome-extension://')) verdict = 'blocked';
        rows.push({ name: ext.name, set, url, verdict });
        await page.goto('about:blank').catch(() => {});
      }
    }
    await context.close();
  }
  proxy.close();
  fs.writeFileSync(path.join(outDir, 'phish.json'), JSON.stringify(rows, null, 2));
  console.log('| 配置 | 列表 | 总数 | 拦截 | 打开失败 | 拦截率 |\n| --- | --- | --- | --- | --- | --- |');
  for (const ext of opts.ext) for (const [set] of sets) {
    const r = rows.filter((x) => x.name === ext.name && x.set === set);
    const blocked = r.filter((x) => x.verdict === 'blocked').length;
    const errors = r.filter((x) => x.verdict === 'error').length;
    console.log(`| ${ext.name} | ${set} | ${r.length} | ${blocked} | ${errors} | ${(100 * blocked / Math.max(1, r.length - errors)).toFixed(1)}% |`);
  }
}

await (mode === 'ads' ? runAds() : runPhish());
