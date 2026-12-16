(() => {
  let enabled = true;
  const applyClass = () => { try { document.documentElement.classList.toggle('ds-yt-on', enabled); } catch (_) {} };
  try {
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (s) => {
      if (chrome.runtime.lastError || !s) return;
      enabled = s.ytAdblockEnabled !== false;
      applyClass();
    });
  } catch (_) {}
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.dewsecure_settings) {
        const nv = changes.dewsecure_settings.newValue || {};
        enabled = nv.ytAdblockEnabled !== false;
        applyClass();
      }
    });
  } catch (_) {}
  applyClass();

  const SKIP = '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern';
  const DIAG = { adsSeen: 0, skipClicked: 0, recovered: 0, errors: [], lastAt: 0, startedAt: Date.now() };
  const flush = () => { try { window.postMessage({ __dsyt: 'skip', data: JSON.stringify(DIAG) }, '*'); } catch (_) {} };
  setInterval(flush, 3000);
  const noteErr = (p, e) => {
    DIAG.errors.push({ path: p, msg: String((e && e.message) || e), at: Date.now() });
    if (DIAG.errors.length > 20) DIAG.errors.shift();
    try { console.error('[DS-YT-skip] err', p, e); } catch (_) {}
  };

  let saved = null, raf = 0, wasAd = false;
  const tick = () => {
    raf = 0;
    if (!enabled) return;
    try {
      const player = document.querySelector('.html5-video-player');
      const video = player && player.querySelector('video.html5-main-video');
      if (!player || !video) return;
      const showing = player.classList.contains('ad-showing');
      if (showing) {
        if (!wasAd) { wasAd = true; DIAG.adsSeen++; DIAG.lastAt = Date.now(); }
        if (!saved) saved = { muted: video.muted, rate: video.playbackRate };
        video.muted = true; video.playbackRate = 16;
        if (Number.isFinite(video.duration) && video.duration > 0) video.currentTime = video.duration;
        const btn = document.querySelector(SKIP);
        if (btn) { btn.click(); DIAG.skipClicked++; }
      } else {
        if (wasAd) { wasAd = false; DIAG.recovered++; DIAG.lastAt = Date.now(); }
        if (saved) { video.muted = saved.muted; video.playbackRate = saved.rate; saved = null; }
      }
    } catch (e) { noteErr('tick', e); }
  };
  new MutationObserver(() => { if (!raf) raf = requestAnimationFrame(tick); })
    .observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
})();
