// 云端下发的元素规则（随签名过的威胁情报包一起到达，见 threatIntel.js）。
// 格式：host##selector 隐藏；host#@#selector 撤销（也能撤销扩展内置的规则）。只是数据，不含代码。
export const REMOTE_ELEMENTS_KEY = 'remote_element_rules';
const MAX_LINES = 5000;
const LINE = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+)(##|#@#)(.+)$/;

export function safeRemoteSelector(s) {
  return s.length <= 200 && !/[{}@<\\\n]|\/\*|url\(|expression|javascript:|:-abp-|:has-text|:style\(|^\+js/i.test(s)
    && /[#.][A-Za-z_-]|\[[A-Za-z-]+/.test(s)
    && !/(^|,)\s*(\*|html|body|:root)([.#[:][^\s>+~,]*)?\s*(,|$)/i.test(s);
}

export function parseRemoteElements(lines) {
  const table = {};
  for (const line of Array.isArray(lines) ? lines.slice(0, MAX_LINES) : []) {
    const m = typeof line === 'string' && LINE.exec(line);
    if (!m || !safeRemoteSelector(m[3])) continue;
    const entry = (table[m[1]] ||= {});
    (entry[m[2] === '##' ? 'hide' : 'show'] ||= []).push(m[3]);
  }
  return table;
}

// 每次整体替换：云端删掉的规则，本机下次同步后也随之消失
export async function syncRemoteElements(lines) {
  await chrome.storage.local.set({ [REMOTE_ELEMENTS_KEY]: parseRemoteElements(lines) });
}

export async function remoteElements() {
  return (await chrome.storage.local.get(REMOTE_ELEMENTS_KEY))[REMOTE_ELEMENTS_KEY] || {};
}
