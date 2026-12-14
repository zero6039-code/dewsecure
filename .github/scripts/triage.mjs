import fs from 'node:fs';

const keys = [process.env.NVIDIA_API_KEY_1, process.env.NVIDIA_API_KEY_2].filter(Boolean);
if (!keys.length) throw new Error('No NVIDIA_API_KEY configured');

const API = 'https://integrate.api.nvidia.com/v1'\;

const PREFERRED = [
  'google/gemma-3-12b-it',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'z-ai/glm-5.3-flash',
  'minimaxai/minimax-m3.1-flash',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  'google/gemma-3-4b-it',
];

const BANNED = /embed|rerank|reward|guard|safety|translate|riva|whisper|parakeet|cosmos|sdxl|vila|audio|speech|tts|asr|ocr|diffusion|clip|pii|detector|retriev|calibration|topic|content|arctic|gliner|nemoretriever|nvclip|synthetic|video|vision|vl|decider|starcoder/i;
const TOO_BIG = /550b|1t|120b|ultra|mistral-large/i;
const TOO_SMALL = /(?:^|[-/])(4b|3b|1b|mini|small|xs|e4b)(?:[-/]|$)/i;

async function listModels() {
  let lastErr;
  for (const key of keys) {
    try {
      const res = await fetch(`${API}/models`, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return (data.data || []).map((m) => m.id);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Failed to list models');
}

function pickCandidates(available) {
  const set = new Set(available);
  const selected = [];
  for (const m of PREFERRED) {
    if (set.has(m)) selected.push(m);
  }
  const dynamic = available
    .filter((m) => !BANNED.test(m) && !TOO_BIG.test(m) && !TOO_SMALL.test(m))
    .filter((m) => !selected.includes(m));
  return [...selected, ...dynamic].slice(0, 6);
}

async function chat(model, payload) {
  let lastErr;
  for (let i = 0; i < keys.length * 2; i++) {
    const key = keys[i % keys.length];
    try {
      const res = await fetch(`${API}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model, temperature: 0.1, ...payload }),
      });
      if (res.status === 404 || res.status === 410) {
        const err = new Error(`MODEL_GONE:${model}:HTTP_${res.status}`);
        err.skipModel = true;
        throw err;
      }
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`RETRYABLE:${model}:HTTP_${res.status}`);
      }
      if (!res.ok) {
        const txt = await res.text();
        const err = new Error(`FATAL:${model}:HTTP_${res.status}:${txt.slice(0, 200)}`);
        err.skipModel = true;
        throw err;
      }
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (e.skipModel) throw e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastErr;
}

async function main() {
  const items = JSON.parse(fs.readFileSync('verify_result.json', 'utf8'));
  if (!Array.isArray(items) || items.length === 0) {
    console.log('No reports to triage');
    return;
  }

  const available = await listModels();
  console.log('Available models:', available.join(', '));

  const candidates = pickCandidates(available);
  console.log('Candidate order:', candidates.join(' > '));
  if (!candidates.length) throw new Error('No candidate model matched');

  const payload = {
    messages: [
      {
        role: 'system',
        content: 'You audit adblock feedback reports. Respond in strict JSON: {"reasoning":"...","verdict_suggestion":"plausible|unverifiable|needs_review|rejected","evidence":"..."}. Never auto-approve.',
      },
      { role: 'user', content: JSON.stringify(items) },
    ],
  };

  let chosenModel = null;
  let result = null;
  for (const model of candidates) {
    try {
      console.log('Trying model:', model);
      result = await chat(model, payload);
      chosenModel = model;
      break;
    } catch (e) {
      console.error(`Model ${model} failed: ${e.message}`);
    }
  }

  if (!result) throw new Error('All candidate models failed');

  const content = result?.choices?.[0]?.message?.content ?? '';
  console.log('=== TRIAGE MODEL ===\n' + chosenModel);
  console.log('=== TRIAGE RAW ===\n' + JSON.stringify(result, null, 2));
  console.log('=== TRIAGE CONTENT ===\n' + content);

  fs.writeFileSync(
    'triage_result.json',
    JSON.stringify({ model: chosenModel, content, raw: result }, null, 2)
  );
}

main().catch((e) => {
  console.error('TRIAGE FAILED:', e.stack || e.message);
  process.exitCode = 1;
});
