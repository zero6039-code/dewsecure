import { getSettings, SETTINGS_KEY } from '../settings.js';
import { cleanExpiredTempWhitelist } from '../tempWhitelistManager.js';
import { SIMPLE_KEYS } from './validators.js';
import { updateDNRRulesets } from './ruleset.js';

// 模块级缓存：lang -> locale dict（避免每个 frame 重复 fetch）
const i18nCache = new Map();

async function loadI18nDict(lang) {
    if (i18nCache.has(lang)) return i18nCache.get(lang);
    try {
        const res = await fetch(chrome.runtime.getURL(`popup/locales/${lang}.json`));
        if (res.ok) {
            const dict = await res.json();
            i18nCache.set(lang, dict);
            return dict;
        }
    } catch (e) {}
    return null;
}

export async function handleGetSettings() {
    let sGet = await getSettings();
    sGet = await cleanExpiredTempWhitelist(sGet);
    const { preferred_lang } = await chrome.storage.local.get('preferred_lang');
    let lang = preferred_lang || 'en';
    if (lang === 'zh_CN' || lang === 'zh-CN') lang = 'zh';
    sGet.preferred_lang = lang;
    // i18n_dict 不再随 GET_SETTINGS 下发（原每 frame 无缓存 fetch locale）
    return sGet;
}

// 按需拉 locale dict，走内存缓存
export async function handleGetI18nDict() {
    const { preferred_lang } = await chrome.storage.local.get('preferred_lang');
    let lang = preferred_lang || 'en';
    if (lang === 'zh_CN' || lang === 'zh-CN') lang = 'zh';
    const dict = await loadI18nDict(lang);
    return dict ? { dict, lang } : null;
}

export async function handleUpdateSettingKey(message) {
    if (!SIMPLE_KEYS.has(message.key) || typeof message.value !== 'boolean') return { ok: false, error: 'Unauthorized setting key or invalid type' };
    let s = await getSettings();
    s[message.key] = message.value;
    await chrome.storage.local.set({ [SETTINGS_KEY]: s });
    if (message.key === 'dnrEnabled' || message.key === 'blockTrackers') await updateDNRRulesets(s.dnrEnabled, s.blockTrackers);
    return { ok: true };
}

export async function handleUpdateSettings(message) {
    if (!message.settings || typeof message.settings !== 'object') return { ok: false, error: 'invalid settings' };
    let currentSettings = await getSettings();
    let hasDnrChange = false;
    for (const key of Object.keys(message.settings)) {
        if (SIMPLE_KEYS.has(key) && typeof message.settings[key] === 'boolean') {
            currentSettings[key] = message.settings[key];
            if (key === 'dnrEnabled' || key === 'blockTrackers') hasDnrChange = true;
        }
    }
    await chrome.storage.local.set({ [SETTINGS_KEY]: currentSettings });
    if (hasDnrChange) await updateDNRRulesets(currentSettings.dnrEnabled, currentSettings.blockTrackers);
    return { ok: true };
}

export async function handleGetCmpRules() {
    const { cmp_rules, procedural_rules } = await chrome.storage.local.get(['cmp_rules', 'procedural_rules']);
    return { cmp_rules: cmp_rules || [], procedural_rules: procedural_rules || [] };
}
