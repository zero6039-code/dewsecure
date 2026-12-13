import { updateSiteSwitch, disableSiteSwitch } from '../views.js';

// 🛡️ S-13 修复：HTML 实体转义，防止恶意 URL 注入 XSS
function escapeHTML(str) {
    if (!str) return '';
    return String(str).replace(/[&<>'"]/g, 
        tag => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[tag])
    );
}


// 🛡️ M-6 终极修复：兼容历史遗留的缺失 domain 的旧数据
function extractDomain(log) {
    if (log.domain && log.domain !== '未知') return log.domain;
    if (!log.url) return '未知';
    try {
        if (log.url.startsWith('http')) return new URL(log.url).hostname;
        return log.url.split('/')[0];
    } catch (e) {
        return '未知';
    }
}

export function getTypeText(type) { 
    const t = window.t || (window.i18n && window.i18n.t) || ((k) => k); 
    const map = { dnr: "type_dnr", tracker: "type_tracker", ad: "type_ad", "dom-hidden": "type_dom_hidden" }; 
    const key = map[type]; 
    return (key && t(key)) ? t(key) : type; 
}

let siteInfoReqId = 0;
export async function updateSiteInfo() {
    const currentReqId = ++siteInfoReqId;
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.url && /^https?:/.test(tab.url)) {
            const host = new URL(tab.url).hostname;
            const { dewsecure_settings: settings } = await chrome.storage.local.get('dewsecure_settings');
            const finalSettings = settings || {};
            const matchDomain = (d) => host === d || host.endsWith('.' + d);
            const isWhitelisted = (finalSettings.whitelist || []).some(matchDomain);
            const isTempWhitelisted = (finalSettings.tempWhitelist || []).some(matchDomain);
            
            if (currentReqId !== siteInfoReqId) return; 
            updateSiteSwitch(!isWhitelisted && !isTempWhitelisted, host);
            document.getElementById('siteDomain').textContent = host;
            document.getElementById('siteDomain').removeAttribute('data-i18n');
        } else {
            if (currentReqId !== siteInfoReqId) return;
            disableSiteSwitch();
            document.getElementById('siteDomain').setAttribute('data-i18n', 'site_this');
            document.getElementById('siteDomain').textContent = window.t('site_this');
        }
    } catch (e) {
        console.error("❌ updateSiteInfo 执行出错:", e);
        disableSiteSwitch();
    }
}

export async function renderTodayLogs() {
    try {
        const { dewsecure_logs: logs, dewsecure_stats: stats } = await chrome.storage.local.get(['dewsecure_logs', 'dewsecure_stats']);
        const todayLogs = (logs || []).filter(l => new Date(l.ts).toDateString() === new Date().toDateString());
        
        let count = todayLogs.length;
        if (stats && stats.date === new Date().toDateString() && stats.todayBlocked > 0) count = stats.todayBlocked;
        
        const badge = document.getElementById('logCountBadge');
        if (badge) badge.textContent = `${count} ${window.t("log_items") || "items"}`;
        
        const listEl = document.getElementById('logsList');
        if (!listEl) return;
        
        if (todayLogs.length === 0) {
            listEl.innerHTML = `<div style="text-align: center; color: #9ca3af; font-size: 12px; padding: 40px 20px;">${window.t("logs_empty") || "暂无拦截记录"}</div>`;
            return;
        }

        const grouped = {};
        todayLogs.forEach(l => {
            const domain = l.domain || '未知';
            if (!grouped[domain]) grouped[domain] = [];
            grouped[domain].push(l);
        });

        const groupList = Object.keys(grouped).map(domain => {
            const records = grouped[domain].reverse();
            const firstRecord = records[0];
            const time = new Date(firstRecord.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            
            const innerHTML = records.map(r => {
                const rTime = new Date(r.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                // 使用单行截断代替硬换行，防止长链接变成一坨乱码
                return `<div class="logs-url-row">
                    <span class="logs-url-text" title="${r.url || ''}">${r.url || '未知路径'}</span>
                    <span class="logs-url-time">${rTime}</span>
                </div>`;
            }).join('');

            return `
            <details class="logs-item">
                <summary class="logs-summary">
                    <div class="logs-summary-content">
                        <div style="flex: 1; overflow: hidden;">
                            <div class="logs-domain">${domain}</div>
                            <div class="logs-type">${firstRecord.type || 'dnr'}</div>
                        </div>
                        <div class="logs-meta">
                            <span class="logs-badge">${records.length} ${window.t("log_times") || 'times'}</span>
                            <span class="logs-time">${time}</span>
                        </div>
                    </div>
                </summary>
                <div class="logs-details-content">
                    ${innerHTML}
                </div>
            </details>`;
        }).sort((a, b) => b.length - a.length).join('');

        listEl.innerHTML = groupList;
    } catch (e) {
        console.error("Render logs error:", e);
    }
}


export async function renderTotalStats() {
    const res = await chrome.storage.local.get('dewsecure_logs');
    const logs = Array.isArray(res.dewsecure_logs) ? res.dewsecure_logs : [];
    const statsRes = await chrome.storage.local.get('dewsecure_stats');
    const totalBlocked = statsRes.dewsecure_stats?.totalBlocked || logs.length;

    const totalEl = document.getElementById('totalStatsValue');
    if (totalEl) totalEl.textContent = totalBlocked;

    const domainCounts = {};
    logs.forEach(log => {
        const d = extractDomain(log);
        if (d && d !== '未知') {
            domainCounts[d] = (domainCounts[d] || 0) + 1;
        }
    });

    const topDomains = Object.entries(domainCounts).sort((a, b) => b[1] - a[1]).slice(0, 10);
    const list = document.getElementById('topDomainsList');
    if (!list) return;

    if (topDomains.length === 0) {
        list.innerHTML = `<div style="text-align: center; color: #9ca3af; font-size: 12px; padding: 10px;">暂无数据</div>`;
        return;
    }

    list.innerHTML = topDomains.map((item, index) => {
        return `<div class="hover-card" style="display: flex; justify-content: space-between; align-items: center; padding: 10px; background: rgba(255,255,255,0.6); border-radius: 8px;">
            <div style="font-size: 13px; font-weight: 500; color: #1c1c1e;">
                <span style="color: #6b7280; margin-right: 5px;">${index + 1}</span> ${escapeHTML(item[0])}
            </div>
            <div style="font-size: 13px; font-weight: bold; color: #58a6ff;">${item[1]}</div>
        </div>`;
    }).join('');
}

export async function updateUserUI(user) {
    const allToggleMap = {
        'dnrToggle': 'dnrEnabled', 'antiHijackToggle': 'antiHijackEnabled',
        'trackerToggle': 'blockTrackers', 'antiBypassToggle': 'antiBypassEnabled',
        'cookieToggle': 'hideCookieNotices', 'placeholderToggle': 'hideAdPlaceholders',
        'socialToggle': 'blockSocialTrackers',
        'phishingToggle': 'phishingEnabled', 'intelToggle': 'intelEnabled',
        'aiFourToggle': 'aiFourEnabled'
    };
    const { dewsecure_settings: settings } = await chrome.storage.local.get('dewsecure_settings');
    const s = settings || {};
    for (const [id, key] of Object.entries(allToggleMap)) {
        const el = document.getElementById(id);
        if (el && s[key] !== undefined) el.checked = s[key] !== false;
    }
}


// ==========================================
// 📊 流量节省数据渲染 (V4 域名聚合版)
// ==========================================
export function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 KB';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function formatDate(dateStr) {
    if (!dateStr) return '';
    const [y, m, d] = dateStr.split('-');
    return `${d}/${m}/${y.slice(2)}`;
}

function getLocalDateStr() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

export async function renderSavings() {
    try {
        const today = getLocalDateStr();
        const { savings = {}, savingsLogs = {} } = await chrome.storage.local.get(['savings', 'savingsLogs']);
        
        const todayData = savings[today] || { req: 0, bytes: 0 };
        let totalBytes = 0;
        Object.values(savings).forEach(d => totalBytes += (d.bytes || 0));

        const todayStr = formatBytes(todayData.bytes);
        const totalStr = formatBytes(totalBytes);

        // 1. 更新首页卡片
        const todayEl = document.getElementById('todaySaved');
        const totalEl = document.getElementById('totalSaved');
        if (todayEl) todayEl.textContent = todayStr;
        if (totalEl) totalEl.textContent = totalStr;

        // 2. 更新详情页卡片
        const dTodayEl = document.getElementById('detailsTodaySaved');
        const dTotalEl = document.getElementById('detailsTotalSaved');
        const dTodayDate = document.getElementById('detailsTodayDate');
        const dTotalDate = document.getElementById('detailsTotalDate');

        if (dTodayEl) dTodayEl.textContent = todayStr;
        if (dTotalEl) dTotalEl.textContent = totalStr;
        
        if (dTodayDate) dTodayDate.textContent = formatDate(today);
        
        const sortedDates = Object.keys(savings).sort();
        if (dTotalDate) {
            if (sortedDates.length > 0) {
                dTotalDate.textContent = `From ${formatDate(sortedDates[0])} to now`;
            } else {
                dTotalDate.textContent = `From ${formatDate(today)} to now`;
            }
        }

        // 3. 渲染明细列表 (聚合逻辑)
        const listContainer = document.getElementById('savingsListContainer');
        if (!listContainer) return;

        const logs = savingsLogs[today] || [];
        if (logs.length === 0) {
            listContainer.innerHTML = `
                <div style="text-align: center; color: #9ca3af; font-size: 13px; padding: 40px 20px; line-height: 1.6;">
                    <div data-i18n="savings_no_data_title">${window.t('savings_no_data_title') || 'No traffic savings yet.'}</div>
                    <div data-i18n="savings_no_data_desc" style="font-size: 12px;">${window.t('savings_no_data_desc') || 'Try browsing some ad-heavy websites.'}</div>
                </div>`;
            return;
        }

        // 🌟 聚合相同域名
        const grouped = {};
        logs.forEach(item => {
            if (!grouped[item.domain]) {
                grouped[item.domain] = { domain: item.domain, bytes: 0, count: 0, latestTime: item.time };
            }
            grouped[item.domain].bytes += item.bytes;
            grouped[item.domain].count += 1;
            // 因为 logs 是按时间顺序推入的，最新的在数组末尾
            grouped[item.domain].latestTime = item.time; 
        });

        // 转为数组并反转顺序（最新拦截的在上面）
        const groupedList = Object.values(grouped).reverse();

        listContainer.innerHTML = groupedList.map(item => `
            <div class="savings-list-item" style="display: flex; justify-content: space-between; align-items: center; padding: 14px 20px; border-bottom: 1px solid rgba(0,0,0,0.06); transition: background 0.2s; box-sizing: border-box; width: 100%;">
                <div style="flex: 1; overflow: hidden;">
                    <div class="saving-domain" style="font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${item.domain}</div>
                    <div class="saving-time" style="font-size: 11px; margin-top: 2px;">${item.latestTime} · ${item.count} ${window.t('log_times') || 'times'}</div>
                </div>
                <div style="font-size: 13px; font-weight: 700; color: #10b981; margin-left: 10px;">
                    - ${formatBytes(item.bytes)}
                </div>
            </div>
        `).join('');
        
        if (window.applyI18n) window.applyI18n();
    } catch (e) {
        console.warn('⚠️ [UI] 渲染流量节省失败:', e);
    }
}
