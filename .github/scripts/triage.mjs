import fs from 'node:fs';

const keys = [process.env.NVIDIA_API_KEY_1, process.env.NVIDIA_API_KEY_2].filter(Boolean);
if (!keys.length) throw new Error('No NVIDIA_API_KEY configured');
const API = 'https://integrate.api.nvidia.com/v1';

const PREFERRED = [
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'google/gemma-3-12b-it',
  'z-ai/glm-5.3-flash',
  'minimaxai/minimax-m3.1-flash',
];
const BANNED = /embed|rerank|reward|guard|safety|translate|riva|whisper|parakeet|cosmos|sdxl|vila|audio|speech|tts|asr|ocr|diffusion|clip|pii|detector|retriev|calibration|topic|content|arctic|gliner|nemoretriever|nvclip|synthetic|video|vision|vl|decider|starcoder/i;

async function listModels() {
  for (const key of keys) {
    const res = await fetch(`${API}/models`, { headers: { Authorization: `Bearer ${key}` } });
    if (res.ok) return (await res.json()).data.map(m => m.id);
  }
  throw new Error('listModels failed');
}

async function chat(model, messages) {
  let lastErr;
  for (let i = 0; i < keys.length * 2; i++) {
    const key = keys[i % keys.length];
    const res = await fetch(`${API}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, temperature: 0.1, messages }),
    });
    if (res.status === 404 || res.status === 410) { const e = new Error('GONE'); e.skipModel = true; throw e; }
    if (res.status === 429 || res.status >= 500) { lastErr = new Error(`HTTP ${res.status}`); await new Promise(r => setTimeout(r, 1500 * (i + 1))); continue; }
    if (!res.ok) { const e = new Error(await res.text()); e.skipModel = true; throw e; }
    return await res.json();
  }
  throw lastErr;
}

const items = JSON.parse(fs.readFileSync('verify_result.json', 'utf8'));
if (!items.length) { console.log('No items'); process.exit(0); }

const available = await listModels();
const candidates = [
  ...PREFERRED.filter(m => available.includes(m)),
  ...available.filter(m => !BANNED.test(m) && /instruct|chat|flash|lightning|glm/i.test(m) && !PREFERRED.includes(m))
].slice(0, 5);

const sys = `You audit adblock reports. Return strict JSON:
{"reasoning":"...","verdict_suggestion":"plausible|unverifiable|needs_review|rejected","evidence":"...","fix_suggestion":{"action":"hide|block_domain|scriptlet|none","selector":"...","domain":"...","scriptlet":"...","reason":"..."}}
Rules:
- NEVER use English for "reasoning" and "evidence". They MUST be in Simplified Chinese (简体中文) to help human moderators review faster.
- Never propose bare "img","div","a","iframe","video","span" selectors.
- Prefer block_domain for ad/third-party hosts.
- If selector matched 0 because anti-headless/dynamic load, say so and propose domain block or precise class/id selector from dom_evidence.
- Never auto-approve.`;

let out = null, used = null;
for (const model of candidates) {
  try {
    const raw = await chat(model, [
      { role: 'system', content: sys },
      { role: 'user', content: JSON.stringify(items) },
    ]);
    const content = raw?.choices?.[0]?.message?.content ?? '';
    console.log('=== TRIAGE MODEL ===\n' + model);
    console.log('=== TRIAGE CONTENT === [redacted, ' + content.length + ' chars]');
    out = { model, content, raw };
    used = model;
    break;
  } catch (e) {
    console.error(`skip ${model}: ${e.message}`);
  }
}
if (!out) throw new Error('All models failed');
fs.writeFileSync('triage_result.json', JSON.stringify(out, null, 2));
