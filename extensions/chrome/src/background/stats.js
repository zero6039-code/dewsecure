import { STATS_KEY, LOG_KEY } from './settings.js';
import { addSavings } from './savings.js';

let memoryStats = { totalBlocked: 0, todayBlocked: 0, date: '' };
let domainStats = {};
let memoryLogs = [];
let loadPromise = null;
let saveTimeout = null;
let logSaveTimeout = null;

async function ensureLoaded() {
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
        const res = await chrome.storage.local.get([STATS_KEY, LOG_KEY, 'domainStats']);
        if (res.domainStats) domainStats = res.domainStats;
        if (res[STATS_KEY]) memoryStats = res[STATS_KEY];
        if (res[LOG_KEY]) memoryLogs = res[LOG_KEY];

        const todayStr = new Date().toDateString();
        if (memoryStats.date !== todayStr) {
            memoryStats.todayBlocked = 0;
            memoryStats.date = todayStr;
        }

        // 🌟 强制一致性检查：如果 domainStats 总和远小于历史总拦截，说明旧数据存在丢失，强制从 logs 重建
        const currentDomainSum = memoryStats.domainStats ? Object.values(memoryStats.domainStats).reduce((a, b) => a + b, 0) : 0;

        if (!memoryStats.domainStats || currentDomainSum < memoryStats.totalBlocked) {
            if (memoryLogs.length > 0) {
                memoryStats.domainStats = {};
                memoryLogs.forEach(l => {
                    if (l.domain && l.domain !== '未知') {
                        memoryStats.domainStats[l.domain] = (memoryStats.domainStats[l.domain] || 0) + 1;
                    }
                });
                domainStats = memoryStats.domainStats;
                scheduleSave();
            } else {
                memoryStats.domainStats = {};
                domainStats = {};
            }
        } else {
            domainStats = memoryStats.domainStats;
        }
    })();
    return loadPromise;
}

// 聚合计数：5s 节流（轻量）
function scheduleSave() {
    if (saveTimeout) return;
    saveTimeout = setTimeout(async () => {
        saveTimeout = null;
        await chrome.storage.local.set({
            [STATS_KEY]: { ...memoryStats, domainStats }
        });
    }, 5000);
}

// 日志：60s 低频落盘，避免 5000 条日志每 5s 写回
function scheduleLogSave() {
    if (logSaveTimeout) return;
    logSaveTimeout = setTimeout(async () => {
        logSaveTimeout = null;
        await chrome.storage.local.set({ [LOG_KEY]: memoryLogs });
    }, 60000);
}

export function initStatsListener() {
    // 0. SW 休眠前落盘日志（兜底，避免内存日志丢失）
    if (chrome.runtime?.onSuspend) {
        chrome.runtime.onSuspend.addListener(() => {
            chrome.storage.local.set({ [LOG_KEY]: memoryLogs }).catch(() => {});
        });
    }

    // 1. 角标接管（所有平台）
    if (chrome.declarativeNetRequest?.setExtensionActionOptions) {
        chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: true }).catch(() => {});
    }

    // 3. 兜底：开发版 onRuleMatchedDebug
    if (chrome.declarativeNetRequest?.onRuleMatchedDebug) {
        try {
            chrome.declarativeNetRequest.onRuleMatchedDebug.addListener(async (info) => {
                if (info.request?.url && !info.request.url.includes('dewsecure.com')) {
                    await recordBlock(info.request.url, 'dnr-debug');
                }
            });
        } catch(e) {}
    }

    // 4. Firefox 生产计数：webRequest.onBeforeRequest（不依赖 about:config）
    if (!chrome.declarativeNetRequest?.getMatchedRules || typeof browser !== 'undefined') {
        const filter = { urls: ['<all_urls>'] };
        chrome.webRequest.onBeforeRequest.addListener(
            (details) => {
                if (details.url && !details.url.includes('dewsecure.com')) {
                    recordBlock(details.url, 'webrequest-intercept');
                }
            },
            filter,
            ['blocking']
        );
        return; // 跳过 getMatchedRules 分支
    }

    // 4. 游标与节流持久化，按规则过滤
    if (chrome.declarativeNetRequest?.getMatchedRules) {
        const BLOCK_RULESET_PREFIXES = ['ads_', 'trackers_'];
        const BLOCK_RULESETS_EXACT = new Set(['anti_affiliate', 'annoyances', 'malware']);
        const isBlockRule = ({ rulesetId, ruleId }) =>
            BLOCK_RULESET_PREFIXES.some(p => (rulesetId || '').startsWith(p)) ||
            BLOCK_RULESETS_EXACT.has(rulesetId) ||
            (rulesetId === '_dynamic' && ((ruleId >= 900000 && ruleId < 901000) || ruleId >= 1000000));

        let isFetching = false;
        const fetchDNRStats = async () => {
            if (isFetching) return;
            isFetching = true;
            try {
                const sess = await chrome.storage.session.get(['dnrStatCursor', 'dnrLastFetch']);
                let statCursor = sess.dnrStatCursor || 0;
                const lastFetch = sess.dnrLastFetch || 0;

                // 节流 5s → 30s：远离 20 次/10min 配额墙
                if (Date.now() - lastFetch < 30000) return;
                await chrome.storage.session.set({ dnrLastFetch: Date.now() });

                const queryTime = Date.now();
                const matched = await chrome.declarativeNetRequest.getMatchedRules({ minTimeStamp: statCursor + 1 });

                // 无论是否有匹配，都先推进游标到查询时间，防止空窗期漏算
                await chrome.storage.session.set({ dnrStatCursor: queryTime });

                if (matched?.rulesMatchedInfo?.length > 0) {
                    const newest = Math.max(...matched.rulesMatchedInfo.map(r => r.timeStamp));
                    await chrome.storage.session.set({ dnrStatCursor: newest }); // 有数据则推到最新时间

                    await ensureLoaded();
                    const todayStr = new Date().toDateString();

                    // O(1) 去重：本轮已见 URL 缓存（替换原 O(n²) 的 memoryLogs.some）
                    const recentUrls = new Set();
                    for (const l of memoryLogs) {
                        if (l.ts >= statCursor) recentUrls.add(l.url);
                    }
                    const newRulesMatched = matched.rulesMatchedInfo.filter(info => {
                        if (!isBlockRule(info.rule || {})) return false;
                        const url = info.request?.url;
                        if (!url || url.includes('dewsecure.com')) return false;
                        if (recentUrls.has(url)) return false;
                        recentUrls.add(url);
                        return true;
                    });

                    if (newRulesMatched.length > 0) {
                        memoryStats.totalBlocked += newRulesMatched.length;
                        memoryStats.todayBlocked += newRulesMatched.length;

                        newRulesMatched.forEach(info => {
                            const url = info.request.url;
                            let domain = '未知';
                            try { domain = new URL(url).hostname; } catch (e) {}
                            if (domain !== '未知') {
                                domainStats[domain] = (domainStats[domain] || 0) + 1;
                            }
                            memoryLogs.push({ domain, url, type: 'dnr-intercept', date: todayStr, ts: Date.now() });
                        });

                        if (memoryLogs.length > 5000) memoryLogs.splice(0, memoryLogs.length - 5000);
                        scheduleSave();
                        scheduleLogSave();

                        const details = newRulesMatched.map(info => ({
                            domain: (() => { try { return new URL(info.request.url).hostname; } catch { return '未知'; } })(),
                            url: info.request.url,
                            type: info.request.type || 'other'
                        }));
                        addSavings(newRulesMatched.length, details).catch(e => console.warn('Savings error:', e));
                    }
                }
            } catch (e) {
                if (e.message && e.message.includes('quota')) {
                    await chrome.storage.session.set({ dnrLastFetch: Date.now() + 30000 });
                }
            } finally {
                isFetching = false;
            }
        };

        // 触发时机 1：标签页加载状态改变
        chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
            if (changeInfo.status === 'complete') fetchDNRStats();
        });

        // 触发时机 2：主框架导航提交
        if (chrome.webNavigation?.onCommitted) {
            chrome.webNavigation.onCommitted.addListener((details) => {
                if (details.frameId === 0) fetchDNRStats();
            });
        }
    }
}

export async function getMatchedStats() {
    await ensureLoaded();
    return {
        totalBlocked: memoryStats.totalBlocked,
        todayBlocked: memoryStats.todayBlocked
    };
}

export async function recordBlock(url, type) {
    await ensureLoaded();

    const todayStr = new Date().toDateString();
    if (memoryStats.date !== todayStr) {
        memoryStats.todayBlocked = 0;
        memoryStats.date = todayStr;
    }

    memoryStats.totalBlocked += 1;
    memoryStats.todayBlocked += 1;

    let domain = '未知';
    try {
        if (url.startsWith('http')) {
            domain = new URL(url).hostname;
        } else {
            domain = url.split('/')[0];
        }
    } catch (e) {}

    if (domain !== '未知') domainStats[domain] = (domainStats[domain] || 0) + 1;
    memoryLogs.push({ domain, url, type, date: todayStr, ts: Date.now() });

    if (memoryLogs.length > 5000) {
        memoryLogs.splice(0, memoryLogs.length - 5000);
    }

    scheduleSave();
    scheduleLogSave();
    // 🛡️ 修复: 同步记录流量节省，防止 recordBlock 提前消耗日志导致 addSavings 饿死
    addSavings(1, [{ domain, url, type }]).catch(e => console.warn('Savings error:', e));
}
