// ==========================================
//  BYOK 大模型客户端 (OpenAI 兼容)
// ==========================================

export const PRESETS = {
  groq:       { name: 'Groq',         baseUrl: 'https://api.groq.com/openai/v1' },
  nvidia:     { name: 'NVIDIA Build', baseUrl: 'https://integrate.api.nvidia.com/v1' },
  openrouter: { name: 'OpenRouter',   baseUrl: 'https://openrouter.ai/api/v1' },
  custom:     { name: 'Custom',       baseUrl: '' },
};

export class LLMError extends Error {
  constructor(code, message, extra = {}) {
    super(message || code);
    this.name = 'LLMError';
    this.code = code;
    Object.assign(this, extra);
  }
}

function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) throw new LLMError('not_configured', 'Base URL 为空');
  let u;
  try { u = new URL(s); } catch { throw new LLMError('bad_url', 'Base URL 格式错误'); }
  
  const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) {
    throw new LLMError('insecure_url', '仅允许 https 或本机 localhost');
  }
  return u.toString().replace(/\/$/, '');
}

export async function chatJSON({
  baseUrl, apiKey, model, messages,
  timeoutMs = 20000, maxTokens = 400,
  fetchImpl = globalThis.fetch, signal
} = {}) {
  if (!apiKey) throw new LLMError('not_configured', '未配置 API Key');
  if (!model) throw new LLMError('not_configured', '未配置模型名称');
  
  const base = normalizeBaseUrl(baseUrl);
  const url = base + '/chat/completions';

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  
  // 若外部传入 signal，则联动
  if (signal) {
    if (signal.aborted) ctl.abort();
    else signal.addEventListener('abort', () => ctl.abort(), { once: true });
  }

  let resp;
  try {
    resp = await fetchImpl(url, {
      method: 'POST',
      signal: ctl.signal,
      credentials: 'omit',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0,
        max_tokens: maxTokens,
        stream: false
      })
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new LLMError('timeout', '请求超时');
    throw new LLMError('network', e.message || '网络错误');
  } finally {
    clearTimeout(timer);
  }

  if (resp.status === 401 || resp.status === 403) {
    throw new LLMError('auth', 'Key 无效或无权限');
  }
  if (resp.status === 429) {
    const ra = Number(resp.headers.get('retry-after')) || 30;
    throw new LLMError('rate_limited', '触发限速', { retryAfter: ra });
  }
  if (!resp.ok) {
    throw new LLMError('http_' + resp.status, '服务返回 ' + resp.status);
  }

  let data;
  try {
    data = await resp.json();
  } catch {
    throw new LLMError('bad_response', '响应不是 JSON');
  }

  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== 'string') {
    throw new LLMError('bad_response', '响应缺少文本内容');
  }

  return { text, usage: data.usage || null };
}
