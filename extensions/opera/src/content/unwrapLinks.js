const WRAPPERS = [
  { host: /(^|[.])google[.][a-z.]+$/, path: '/url', params: ['q','url'] },
  { host: /^l[m]?[.]facebook[.]com$/, path: '/l.php', params: ['u'] },
  { host: /^(www[.])?youtube[.]com$/, path: '/redirect', params: ['q'] },
  { host: /^(www[.])?linkedin[.]com$/, path: '/safety/go', params: ['url'] }
];
function unwrap(a) {
  if (a.hasAttribute('ping')) a.removeAttribute('ping');
  let u; try { u = new URL(a.href); } catch { return; }
  const w = WRAPPERS.find((x) => x.host.test(u.hostname) && u.pathname.startsWith(x.path));
  if (!w) return;
  for (const p of w.params) {
    const raw = u.searchParams.get(p); if (!raw) continue;
    let t; try { t = new URL(raw); } catch { continue; }
    if (t.protocol !== 'https:' && t.protocol !== 'http:') continue;
    a.href = t.href; return;
  }
}
export function initUnwrapLinks() {
  const handler = (e) => { const a = e.target && e.target.closest ? e.target.closest('a[href]') : null; if (a) unwrap(a); };
  for (const ev of ['pointerdown','mousedown','click','auxclick','keydown','contextmenu','touchstart'])
    document.addEventListener(ev, handler, { capture: true, passive: true });
}
