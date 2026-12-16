const q = (s, r = document) => r.querySelectorAll(s);
const hostOf = (u) => { try { return new URL(u, location.href).hostname.toLowerCase(); } catch { return ''; } };

export function collectPageFacts() {
  const forms = [...q('form')];
  const links = [...q('a[href]')];
  const scripts = [...q('script')];
  const inline = scripts.filter((s) => !s.src);
  const seedHint = /seed|mnemonic|recovery.?phrase|助记词|私钥/i;
  const hasSeed = [...q('textarea, input[type=text]')].some((e) =>
    seedHint.test((e.name || '') + ' ' + (e.placeholder || '') + ' ' + (e.getAttribute('aria-label') || '')));
  const meta = (sel) => (document.querySelector(sel) && document.querySelector(sel).content) || '';
  const sameHost = links.filter((a) => hostOf(a.href) === location.hostname).length;
  const dead = links.filter((a) => ['', '#', 'javascript:void(0)'].includes(a.getAttribute('href') || '')).length;

  return {
    host: location.hostname.toLowerCase(),
    isTop: window.top === window,
    hasPw: q('input[type=password]').length > 0,
    hasOtp: q('input[autocomplete=one-time-code]').length > 0,
    hasCard: q('input[autocomplete=cc-number], input[name*=card i], input[name*=cvv i]').length > 0,
    hasSeed,
    formCount: forms.length,
    formHosts: [...new Set(forms.map((f) => hostOf(f.getAttribute('action') || '')).filter(Boolean))].slice(0, 5),
    formDataUrl: forms.some((f) => /^(data|blob|javascript):/i.test(f.getAttribute('action') || '')),
    claimText: (document.title + ' ' + meta('meta[property="og:site_name"]') + ' ' + meta('meta[name="application-name"]')).toLowerCase().slice(0, 300),
    iconHosts: [...new Set([...q('link[rel~=icon]')].map((l) => hostOf(l.href)).filter(Boolean))].slice(0, 3),
    imgHosts: [...new Set([...q('img[src]')].map((i) => hostOf(i.src)).filter((h) => h && h !== location.hostname))].slice(0, 12),
    linkCount: links.length,
    deadLinkRatio: links.length ? dead / links.length : 0,
    sameHostLinkRatio: links.length ? sameHost / links.length : 1,
    inlineScriptBytes: inline.reduce((n, s) => n + s.textContent.length, 0),
    obfuscated: inline.some((s) => /atob[(]|eval[(]|String[.]fromCharCode/.test(s.textContent.slice(0, 20000))),
    noContextMenu: typeof document.oncontextmenu === 'function'
  };
}
