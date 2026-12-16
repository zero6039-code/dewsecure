const wait = (sel, ms = 2000) => new Promise((resolve) => {
  const hit = () => { const e = document.querySelector(sel); return e && e.getClientRects().length ? e : null; };
  const now = hit(); if (now) return resolve(now);
  const mo = new MutationObserver(() => { const e = hit(); if (e) { mo.disconnect(); resolve(e); } });
  mo.observe(document.documentElement, { childList: true, subtree: true });
  setTimeout(() => { mo.disconnect(); resolve(null); }, ms);
});
async function runSequence(seq) {
  for (const sel of seq) { const el = await wait(sel); if (!el) return false; el.click(); }
  return true;
}
export async function autoRejectCookies(rules) {
  const deadline = performance.now() + 8000;
  const tried = new Set();
  while (performance.now() < deadline) {
    for (const r of rules) {
      if (tried.has(r.name) || !document.querySelector(r.detect)) continue;
      tried.add(r.name);
      for (const seq of r.steps) if (await runSequence(seq)) return { ok: true, name: r.name };
      return { ok: false, name: r.name };
    }
    await new Promise((res) => setTimeout(res, 400));
  }
  return { ok: false };
}
