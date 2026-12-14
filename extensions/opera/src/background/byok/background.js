import { buildMessages } from './prompt.js';
import { chatJSON } from './llmClient.js';
import { validateLLMOutput } from './ruleSchema.js';
import { tokenMeter } from './tokenMeter.js';

const MENU_AI     = 'dewsecure-byok-ai';
const MENU_MANUAL = 'dewsecure-byok-manual';
let initialized = false;

function isHttpPage(info, tab) {
  const url = (info && info.pageUrl) || (tab && tab.url) || '';
  return /^https?:\/\//i.test(url);
}

async function rebuildMenus() {
  try { await chrome.contextMenus.removeAll(); } catch (e) {}
  chrome.contextMenus.create({
    id: MENU_AI,
    title: '用 AI 分析并修复（漏拦）',
    contexts: ['all'],
    documentUrlPatterns: ['http://*/*', 'https://*/*']
  }, () => void chrome.runtime.lastError);
  chrome.contextMenus.create({
    id: MENU_MANUAL,
    title: '报告漏拦（不用 AI）',
    contexts: ['all'],
    documentUrlPatterns: ['http://*/*', 'https://*/*']
  }, () => void chrome.runtime.lastError);
}

function onClicked(info, tab) {
  if (!tab || typeof tab.id !== 'number') return;
  let mode = info.menuItemId === MENU_AI ? 'ai' : (info.menuItemId === MENU_MANUAL ? 'manual' : null);
  if (!mode || !isHttpPage(info, tab)) return;
  const frameId = (typeof info.frameId === 'number') ? info.frameId : 0;
  chrome.tabs.sendMessage(tab.id, { type: 'BYOK_TRIGGER', mode }, { frameId }, () => {
    if (chrome.runtime.lastError) return;
  });
}

// 这个函数会被 messaging.js 调用
export async function handleByokMessage(msg, sender) {
  if (msg.type === 'BYOK_ANALYZE') {
    // 1. 读取设置
    const res = await chrome.storage.local.get('byok_settings');
    const config = res.byok_settings || {};
    if (!config.apiKey || !config.model) {
      return { ok: false, error: '请先在设置中配置 API Key 和模型', code: 'not_configured' };
    }

    // 2. 检查限额
    if (await tokenMeter.overLimit(config.dailyLimit)) {
      return { ok: false, error: '已达到每日 Token 限额', code: 'daily_limit' };
    }

    // 3. 构造消息并请求
    try {
      const messages = buildMessages(msg.snapshot);
      const llmRes = await chatJSON({
        baseUrl: config.baseUrl || 'https://api.openai.com/v1',
        apiKey: config.apiKey,
        model: config.model,
        messages,
        maxTokens: 400
      });

      await tokenMeter.add(llmRes.usage, true);
      const validation = validateLLMOutput(llmRes.text, { pageHost: msg.snapshot.pageHost });
      
      if (!validation.ok) {
        return { ok: false, error: 'AI 返回内容不符合要求', code: 'bad_llm_output' };
      } else {
        return { ok: true, data: validation };
      }
    } catch (e) {
      await tokenMeter.add(null, false);
      return { ok: false, error: e.message, code: e.code };
    }
  }

  if (msg.type === 'BYOK_SAVE') {
    console.log('[BYOK] 收到保存请求:', msg.rules, '来自站点:', msg.host);
    return { ok: true };
  }
  
  // 其他 BYOK_USAGE 等消息占位
  return { ok: true, mock: true };
}

export function initByok() {
  if (initialized) return;
  initialized = true;
  if (!chrome || !chrome.contextMenus) return;
  
  rebuildMenus();
  chrome.contextMenus.onClicked.addListener(onClicked);
}
