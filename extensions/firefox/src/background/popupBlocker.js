// $popup 规则：网页脚本打开的新标签页/窗口匹配规则时关掉它
import { getDomain } from 'tldts';
import data from '../generated/popupRules.js';
import { getSettings } from './settings.js';

const WATCH_MS = 5000;

const under = (host, domains) => domains.some((d) => host === d || host.endsWith('.' + d));

export function toRegex(pattern) {
  if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) return new RegExp(pattern.slice(1, -1), 'i');
  let p = pattern, head = '', tail = '';
  if (p.startsWith('||')) { head = '^[a-z-]+://([^/?#]*\\.)?'; p = p.slice(2); }
  else if (p.startsWith('|')) { head = '^'; p = p.slice(1); }
  if (p.endsWith('|')) { tail = '$'; p = p.slice(0, -1); }
  const body = p.replace(/[.+?${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\^/g, '(?:[^a-zA-Z0-9_.%-]|$)');
  return new RegExp(head + body + tail, 'i');
}

const compiled = new WeakMap();
const regexOf = (rule) => compiled.get(rule) || compiled.set(rule, toRegex(rule[0])).get(rule);

export function matchesPopup(table, url, sourceUrl) {
  let target, source;
  try { target = new URL(url); source = new URL(sourceUrl); } catch { return false; }
  if (!/^https?:$/.test(target.protocol)) return false;
  const th = target.hostname, sh = source.hostname;
  const third = (getDomain(th) || th) !== (getDomain(sh) || sh);
  const hit = (bucket) => {
    const labels = th.split('.');
    bucket.set ||= new Set(bucket.domains);
    if (labels.some((_, i) => bucket.set.has(labels.slice(i).join('.')))) return true;
    return bucket.rules.some((rule) => {
      const [pattern, include, exclude, party] = rule;
      if ((party === 3 && !third) || (party === 1 && third)) return false;
      if ((include.length && !under(sh, include)) || under(sh, exclude)) return false;
      return !pattern || regexOf(rule).test(url);
    });
  };
  // 例外规则既可能针对目标地址，也可能是 @@||来源站$popup / $document
  return hit(table.block) && !hit(table.allow) && !under(sh, table.allow.domains);
}

export function initPopupBlocker() {
  const watched = new Map(); // tabId -> { source, until }

  const check = async (tabId, url) => {
    const entry = watched.get(tabId);
    if (!entry) return;
    if (Date.now() > entry.until) { watched.delete(tabId); return; }
    if (!matchesPopup(data, url, entry.source)) return;
    watched.delete(tabId);
    await chrome.tabs.remove(tabId).catch(() => {});
  };

  chrome.webNavigation.onCreatedNavigationTarget.addListener(async (d) => {
    const entry = { source: '', until: Date.now() + WATCH_MS };
    // 先占位：读来源页地址是异步的，期间的跳转事件要等它
    entry.ready = (async () => {
      const s = await getSettings();
      if (s.dnrEnabled === false) return false;
      const get = (frameId) => chrome.webNavigation.getFrame({ tabId: d.sourceTabId, frameId }).catch(() => null);
      let frame = await get(d.sourceFrameId);
      if (!/^https?:/.test(frame?.url || '')) frame = await get(0);
      if (!/^https?:/.test(frame?.url || '')) return false;
      const top = new URL((await get(0))?.url || frame.url).hostname;
      if (under(top, [...(s.whitelist || []), ...(s.tempWhitelist || [])])) return false;
      entry.source = frame.url;
      return true;
    })();
    watched.set(d.tabId, entry);
    if (await entry.ready) await check(d.tabId, d.url);
    else watched.delete(d.tabId);
  });

  // 覆盖“先开空白页再跳转”和重定向链
  const follow = async (d) => {
    const entry = watched.get(d.tabId);
    if (d.frameId !== 0 || !entry) return;
    if (await entry.ready) await check(d.tabId, d.url);
  };
  chrome.webNavigation.onBeforeNavigate.addListener(follow);
  chrome.webNavigation.onCommitted.addListener(follow);
  chrome.tabs.onRemoved.addListener((tabId) => watched.delete(tabId));
}
