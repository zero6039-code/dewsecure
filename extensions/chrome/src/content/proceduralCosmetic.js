export function initProcedural(rules, host) {
  const mine = rules.filter((r) => r.hosts.some((h) => host === h || host.endsWith('.' + h)));
  if (!mine.length) return;
  const compiled = mine.map((r) => ({ ...r, re: new RegExp(r.text, 'i') }));
  const done = new WeakSet();
  let timer = 0, runs = 0;
  const apply = () => {
    timer = 0;
    if (++runs > 60) return;
    for (const r of compiled) {
      let els; try { els = document.querySelectorAll(r.selector); } catch { continue; }
      for (const el of els) {
        if (done.has(el) || !r.re.test((el.textContent || '').slice(0, 200))) continue;
        let target = el;
        if (r.hide !== 'self') { try { target = el.closest(r.hide); } catch { target = null; } }
        if (target) { target.style.setProperty('display', 'none', 'important'); done.add(el); }
      }
    }
  };
  const schedule = () => { if (!timer) timer = setTimeout(apply, 300); };
  schedule();
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
}
