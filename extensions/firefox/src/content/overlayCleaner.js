const KW = /ad.?block|广告拦截|关闭.{0,6}拦截|disable.{0,20}(ad|block)|whitelist|allowlist|turn off/i;
export function initOverlayCleaner({ isPaused }) {
  const hidden = new WeakSet();
  let queued = false;
  function unlockScroll() {
    const de = document.documentElement, b = document.body;
    const locked = (e) => { const cs = getComputedStyle(e); return cs.overflow === 'hidden' || cs.overflowY === 'hidden' || cs.position === 'fixed'; };
    if (!locked(de) && !locked(b)) return;
    const top = parseInt(b.style.top, 10);
    de.classList.add('dew-scroll-unlock');
    if (Number.isFinite(top) && top < 0) requestAnimationFrame(() => scrollTo(0, -top));
  }
  function scan() {
    queued = false;
    if (isPaused() || !document.body) return;
    if (navigator.userActivation && navigator.userActivation.hasBeenActive) return;
    const probe = document.elementsFromPoint(innerWidth / 2, innerHeight / 2)[0];
    for (let n = probe; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      if (hidden.has(n)) return;
      const cs = getComputedStyle(n);
      if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
      const r = n.getBoundingClientRect();
      if (r.width * r.height < 0.6 * innerWidth * innerHeight) continue;
      if ((parseInt(cs.zIndex, 10) || 0) < 1000) continue;
      if (!KW.test((n.innerText || '').slice(0, 600))) continue;
      n.style.setProperty('display', 'none', 'important');
      hidden.add(n); unlockScroll(); return;
    }
  }
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(scan); } };
  const mo = new MutationObserver(schedule);
  const start = () => { mo.observe(document.body, { childList: true }); [1000,3000,6000].forEach((t) => setTimeout(schedule, t)); };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
  setTimeout(() => mo.disconnect(), 10000);
  addEventListener('pointerdown', () => mo.disconnect(), { once: true, capture: true });
}
