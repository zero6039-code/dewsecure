import { getSettings, SETTINGS_KEY } from '../settings.js';
import { getOrCreateRuleIdUnsafe, removeRuleIdMappingUnsafe, withLock, syncAllowlist, allowlistRule, navigationOnlyRule } from '../dnrOwner.js';
import { cleanExpiredTempWhitelist, removeTempWhitelist } from '../tempWhitelistManager.js';
import { isValidWhitelistDomain } from './validators.js';


export async function handleAddWhitelist(message) {
    let curSettings = await getSettings();
    if (!isValidWhitelistDomain(message.domain)) return { ok: false, error: '格式非法或公共后缀' };
    if (!curSettings.whitelist.includes(message.domain)) {
        curSettings.whitelist.push(message.domain);
        await chrome.storage.local.set({ [SETTINGS_KEY]: curSettings });
    }
    await syncAllowlist(curSettings.whitelist);
    return { ok: true, whitelist: curSettings.whitelist };
}
export async function handleRemoveWhitelist(message) {
    let remSettings = await getSettings();
    remSettings.whitelist = remSettings.whitelist.filter(d => d !== message.domain);
    await chrome.storage.local.set({ [SETTINGS_KEY]: remSettings });
    await syncAllowlist(remSettings.whitelist);
    return { ok: true, whitelist: remSettings.whitelist };
}
export async function handleAddTempWhitelist(message) {
    if (!isValidWhitelistDomain(message.domain)) return { ok: false, error: '格式非法或公共后缀' };
    return await withLock(async () => {
        try {
            let settings = await getSettings();
            settings = await cleanExpiredTempWhitelist(settings);
            if (!settings.tempWhitelistExpiry) settings.tempWhitelistExpiry = {};
            if (!settings.tempWhitelist.includes(message.domain)) settings.tempWhitelist.push(message.domain);
            settings.tempWhitelistExpiry[message.domain] = Date.now() + 10 * 60 * 1000;
            const navOnly = new Set(settings.tempNavOnly || []);
            if (message.scope === 'navigation') navOnly.add(message.domain); else navOnly.delete(message.domain);
            settings.tempNavOnly = [...navOnly];
            await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
            if (message.domain === 'dewsecure.com' || message.domain.endsWith('.dewsecure.com')) return { ok: true };
            const ruleId = await getOrCreateRuleIdUnsafe(message.domain);
            await chrome.declarativeNetRequest.updateSessionRules({
                removeRuleIds: [ruleId],
                addRules: [(navOnly.has(message.domain) ? navigationOnlyRule : allowlistRule)(ruleId, message.domain)]
            });
            return { ok: true };
        } catch (e) { return { ok: false, error: e.message }; }
    });
}
export async function handleRemoveTempWhitelist(message) {
    return await removeTempWhitelist(message.domain);
}
