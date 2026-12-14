// ==========================================
//  BYOK Token 统计与限额
// ==========================================

const KEY = 'dew_byok_usage';

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

async function getStore() {
  const res = await chrome.storage.local.get(KEY);
  let d = res[KEY];
  const today = todayStr();
  
  if (!d || typeof d !== 'object') {
    d = { date: today, prompt: 0, completion: 0, calls: 0, failed: 0, total: { prompt: 0, completion: 0, calls: 0 } };
  }
  if (d.date !== today) {
    d.date = today;
    d.prompt = 0;
    d.completion = 0;
    d.calls = 0;
    d.failed = 0;
  }
  return d;
}

async function setStore(d) {
  await chrome.storage.local.set({ [KEY]: d });
}

export const tokenMeter = {
  async add(usage, ok = true) {
    const d = await getStore();
    if (ok) {
      const p = Math.max(0, Number(usage?.prompt_tokens) || 0);
      const c = Math.max(0, Number(usage?.completion_tokens) || 0);
      d.prompt += p;
      d.completion += c;
      d.calls += 1;
      d.total.prompt += p;
      d.total.completion += c;
      d.total.calls += 1;
    } else {
      d.failed += 1;
    }
    await setStore(d);
    return d;
  },

  async get() {
    return await getStore();
  },

  async overLimit(limit) {
    if (!limit || limit <= 0) return false;
    const d = await getStore();
    return (d.prompt + d.completion) >= limit;
  }
};
