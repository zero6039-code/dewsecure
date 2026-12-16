(() => {
  'use strict';
  let enabled = true;
  window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'DS_YT_ENABLED') enabled = e.data.enabled !== false;
  });

  const hookedFns = window[Symbol.for('__dewsecure_hookedFns__')];
  const mark = (fn) => { try { if (hookedFns && typeof fn === 'function') hookedFns.add(fn); } catch (_) {} };

  const CFG = {
    pruneKeys: ['adPlacements', 'playerAds', 'adSlots', 'adBreakHeartbeatParams'],
    api: /[/]youtubei[/]v1[/](player|next|get_watch|reel[/]reel_watch_sequence)/
  };

  const DIAG = {
    pruned: 0, hits: { parse: 0, fetchJson: 0, fetchText: 0, xhr: 0, setter: 0 },
    errors: [], lastAt: 0, lastPath: null, lastKeys: null,
    apiHits: 0, apiMisses: 0, startedAt: Date.now()
  };
  const flush = () => { try { window.postMessage({ __dsyt: 'main', data: JSON.stringify(DIAG) }, '*'); } catch (_) {} };
  setInterval(flush, 3000);

  const noteHit = (path, keys) => {
    DIAG.pruned++; DIAG.hits[path] = (DIAG.hits[path] || 0) + 1;
    DIAG.lastAt = Date.now(); DIAG.lastPath = path; DIAG.lastKeys = keys;
  };
  const noteErr = (path, e) => {
    const msg = String((e && e.message) || e);
    DIAG.errors.push({ path, msg, at: Date.now() });
    if (DIAG.errors.length > 20) DIAG.errors.shift();
    try { console.error('[DS-YT] err', path, msg); } catch (_) {}
  };
  const hitKeysOf = (o) => {
    if (!o || typeof o !== 'object') return [];
    const ks = [];
    for (const k of CFG.pruneKeys) if (k in o) ks.push(k);
    return ks;
  };

  const prune = (o, d = 0) => {
    if (!enabled) return o;
    if (!o || typeof o !== 'object' || d > 6) return o;
    if (Array.isArray(o)) { for (const x of o) prune(x, d + 1); return o; }
    for (const k of CFG.pruneKeys) if (k in o) { try { delete o[k]; } catch (_) {} }
    if (o.playerResponse) prune(o.playerResponse, d + 1);
    if (o.response) prune(o.response, d + 1);
    return o;
  };

  let initial;
  try {
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      get: () => initial,
      set: (v) => {
        try {
          if (!enabled) { initial = v; return; }
          const ks = hitKeysOf(v); initial = prune(v); if (ks.length) noteHit('setter', ks);
        } catch (e) { noteErr('setter', e); initial = v; }
      }
    });
  } catch (e) { noteErr('defineProperty', e); }

  const nativeParse = JSON.parse;
  JSON.parse = new Proxy(nativeParse, {
    apply(t, a, args) {
      const r = Reflect.apply(t, a, args);
      if (!enabled) return r;
      try {
        if (r && typeof r === 'object' && ('adPlacements' in r || 'playerAds' in r || 'playerResponse' in r)) {
          const ks = hitKeysOf(r); prune(r); if (ks.length) noteHit('parse', ks);
        }
      } catch (e) { noteErr('parse', e); }
      return r;
    }
  });
  mark(JSON.parse);

  const nativeJson = Response.prototype.json;
  Response.prototype.json = function () {
    const p = nativeJson.call(this);
    if (!enabled) return p;
    if (!CFG.api.test(this.url)) { DIAG.apiMisses++; return p; }
    DIAG.apiHits++;
    return p.then((j) => {
      try { const ks = hitKeysOf(j); prune(j); if (ks.length) noteHit('fetchJson', ks); }
      catch (e) { noteErr('fetchJson', e); }
      return j;
    });
  };
  mark(Response.prototype.json);

  const nativeText = Response.prototype.text;
  Response.prototype.text = function () {
    const p = nativeText.call(this);
    if (!enabled) return p;
    if (!CFG.api.test(this.url)) { DIAG.apiMisses++; return p; }
    DIAG.apiHits++;
    return p.then((t) => {
      try {
        const j = nativeParse(t); const ks = hitKeysOf(j); prune(j);
        if (ks.length) noteHit('fetchText', ks);
        return JSON.stringify(j);
      } catch (e) { noteErr('fetchText', e); return t; }
    });
  };
  mark(Response.prototype.text);

  const urls = new WeakMap();
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...rest) { urls.set(this, String(u)); return open.call(this, m, u, ...rest); };
  mark(XMLHttpRequest.prototype.open);

  for (const prop of ['response', 'responseText']) {
    const desc = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, prop);
    if (!desc || !desc.get) continue;
    Object.defineProperty(XMLHttpRequest.prototype, prop, {
      configurable: true,
      get() {
        const v = desc.get.call(this);
        if (!enabled) return v;
        if (this.readyState !== 4 || typeof v !== 'string' || !CFG.api.test(urls.get(this) || '')) return v;
        try {
          const j = nativeParse(v); const ks = hitKeysOf(j); prune(j);
          if (ks.length) noteHit('xhr', ks);
          return JSON.stringify(j);
        } catch (e) { noteErr('xhr', e); return v; }
      }
    });
    mark(desc.get);
  }
})();
