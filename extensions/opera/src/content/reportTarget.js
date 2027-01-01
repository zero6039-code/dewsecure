// 右键“漏拦”上报：记录右键点中的元素，生成尽量稳定、只命中广告本身的 CSS 选择器。
// 抓不到时返回 selector: null，上报回退为只报网站。
const NAME = /^-?[A-Za-z_][\w-]{1,39}$/;
const GENERATED = /\d{4,}|[0-9a-f]{8,}|^(css|sc|jsx)-|__[\w-]{5}$/i;
const AD_LIKE = /(^|[-_])(ads?|adv|advert|banner|sponsor(ed)?|promo|gpt|adsense|adsbygoogle)([-_]|$)/i;
const MAX_MATCHES = 10;

const stable = (s) => NAME.test(s) && !GENERATED.test(s);

function hostOf(raw) {
  try {
    const u = new URL(raw, location.href);
    return /^https?:$/.test(u.protocol) ? u.hostname : null;
  } catch { return null; }
}
const site = (h) => h.split('.').slice(-2).join('.');
const foreign = (h) => !!h && site(h) !== site(location.hostname);

function candidates(el) {
  const tag = el.localName;
  const out = [];
  if (el.id && stable(el.id)) out.push(`#${el.id}`);
  const classes = [...el.classList].filter(stable).sort((a, b) => AD_LIKE.test(b) - AD_LIKE.test(a)).slice(0, 2);
  if (classes.length) out.push(`${tag}.${classes.join('.')}`);
  for (const a of ['data-ad-slot', 'data-ad', 'data-ad-client', 'data-ad-unit']) {
    if (el.hasAttribute(a)) out.push(`${tag}[${a}]`);
  }
  const attr = tag === 'a' ? 'href' : /^(iframe|img)$/.test(tag) ? 'src' : null;
  const host = attr && hostOf(el.getAttribute(attr));
  if (foreign(host)) out.push(`${tag}[${attr}*="${host}"]`);
  return out;
}

function tooBig(el) {
  const r = el.getBoundingClientRect();
  return r.width * r.height > 0.5 * innerWidth * innerHeight;
}

function usable(selector, el) {
  if (selector.length > 200) return false;
  const found = document.querySelectorAll(selector);
  return found.length > 0 && found.length <= MAX_MATCHES && [...found].includes(el);
}

export function buildSelector(target) {
  const chain = [];
  for (let n = target; n && n !== document.body && n !== document.documentElement && chain.length < 5; n = n.parentElement) {
    if (n.localName === 'main' || n.localName === 'article' || tooBig(n)) break;
    chain.push(n);
  }
  const first = (nodes) => {
    for (const n of nodes) {
      const s = candidates(n).find((c) => usable(c, n));
      if (s) return s;
    }
    return null;
  };
  // 向上只穿过“独生”包装层：父级一旦还有别的内容，藏父级就会误伤
  let top = target;
  while (chain.includes(top.parentElement) && top.parentElement.children.length === 1) top = top.parentElement;
  const own = chain.slice(0, chain.indexOf(top) + 1);
  // 带广告字样的外层容器优先，否则只在元素自身和包装层里找
  const adLike = chain.filter((n) => AD_LIKE.test(n.id) || [...n.classList].some((c) => AD_LIKE.test(c)) || n.hasAttribute('data-ad-slot'));
  const direct = first(adLike) || first(own);
  if (direct) return direct;
  // 没有可用特征：用最近的有特征祖先 + 结构路径
  let path = '';
  for (let n = top; n && n.parentElement && n !== document.body; n = n.parentElement) {
    const index = [...n.parentElement.children].filter((c) => c.localName === n.localName).indexOf(n) + 1;
    path = ` > ${n.localName}:nth-of-type(${index})${path}`;
    const anchor = candidates(n.parentElement).find((c) => /^[#a-z]/i.test(c));
    if (anchor && usable(anchor + path, top)) return anchor + path;
  }
  return null;
}

function adHostOf(el) {
  const link = el.closest('a[href]');
  const inner = el.querySelector?.('iframe[src], img[src], a[href]');
  return [el.getAttribute('src'), link?.getAttribute('href'), inner?.getAttribute('src'), inner?.getAttribute('href')]
    .filter(Boolean).map(hostOf).find(foreign) || null;
}

export function initReportTarget() {
  let last = null;
  document.addEventListener('contextmenu', (e) => {
    const t = e.composedPath()[0];
    last = t && t.nodeType === 1 ? t : null;
  }, { capture: true, passive: true });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type !== 'DEW_CAPTURE_TARGET') return false;
    // 在广告框里右键时，顶层页面按框的域名找到对应的 iframe
    const el = msg.frameHost
      ? [...document.querySelectorAll('iframe[src]')].find((f) => hostOf(f.getAttribute('src')) === msg.frameHost)
      : last;
    sendResponse(el && el.isConnected ? { selector: buildSelector(el), adHost: adHostOf(el) } : { selector: null, adHost: null });
    return false;
  });
}
