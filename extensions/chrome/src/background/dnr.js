import { getSettings, SETTINGS_KEY } from './settings.js';
import { allowlistRule, navigationOnlyRule, syncAllowlist } from './dnrOwner.js';

// 🔒 M-5 修复：持久化自增规则 ID 映射，避免哈希碰撞
async function getOrCreateRuleId(domain) {
    const { ruleIdMap = {}, nextRuleId = 10000 } = await chrome.storage.local.get(['ruleIdMap', 'nextRuleId']);
    if (ruleIdMap[domain]) return ruleIdMap[domain];
    
    const newId = nextRuleId;
    ruleIdMap[domain] = newId;
    await chrome.storage.local.set({ ruleIdMap, nextRuleId: newId + 1 });
    return newId;
}

export async function applySessionRuleForDomain(domain, shouldAllow, navOnly = false) {
    if (domain === 'dewsecure.com' || domain.endsWith('.dewsecure.com')) return;
    
    try {
        const ruleId = await getOrCreateRuleId(domain);
        if (shouldAllow) {
            await chrome.declarativeNetRequest.updateSessionRules({
                removeRuleIds: [ruleId],
                addRules: [(navOnly ? navigationOnlyRule : allowlistRule)(ruleId, domain)]
            });
        } else {
            await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] });
        }
    } catch (e) { console.warn('规则更新失败:', e); }
}

export async function restoreSessionRules() {
    let settings = await getSettings();
    let changed = false;
    const now = Date.now();
    const expiry = settings.tempWhitelistExpiry || {};
    
    // 🔒 H-3 修复：清理过期临时白名单
    if (settings.tempWhitelist) {
        settings.tempWhitelist = settings.tempWhitelist.filter(domain => {
            if (expiry[domain] && expiry[domain] < now) {
                delete expiry[domain];
                changed = true;
                return false;
            }
            return true;
        });
        settings.tempWhitelistExpiry = expiry;
        if (changed) {
            await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
        }
    }

    // 迁移/修复：让已有的永久白名单在网络层生效
    await syncAllowlist(settings.whitelist);

    // 恢复所有未过期的临时白名单规则
    if (settings.tempWhitelist && settings.tempWhitelist.length > 0) {
        for (const d of settings.tempWhitelist) {
            await applySessionRuleForDomain(d, true, (settings.tempNavOnly || []).includes(d));
        }
    }
}
