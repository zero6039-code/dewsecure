# 扩展对比测试

```bash
cd tools/bench
npm install && npx playwright install chromium
(cd ../../extensions/chrome && npm ci && node build.js)
```

把 AdGuard MV3 解压到一个目录(可从 https://github.com/AdguardTeam/AdguardBrowserExtension 的 Releases 下载 Chrome MV3 包)。

```bash
# 广告：访问真实网站。第一次加 --setup，启用 AdGuard 的中文过滤器、允许用户脚本
node compare.mjs ads --sites sites.txt --ext dew=../../extensions/chrome/dist --ext adguard=/path/to/adguard --setup

# 钓鱼：phishing.txt 从 https://openphish.com/feed.txt 取当天最新的
node compare.mjs phish --urls phishing.txt --good good.txt --ext dew=../../extensions/chrome/dist --ext adguard=/path/to/adguard --allow api.dewsecure.com,dewsecure-api.zero6039.workers.dev
```

读结果时注意：
- “被拦截”多不一定更好：第一个广告脚本被拦后，后续请求根本不会发出。主要看“第三方域名”和“可见广告位”。
- 网页广告每次不同，至少跑 3 轮再下结论，并看 `results/*.png` 截图确认页面没坏。
- 钓鱼模式不访问真实站点，只测网址和名单阶段。
- `--allow` 里的域名会真实联网，用于让扩展下载最新情报；AdGuard 需要的域名也可加进去。
