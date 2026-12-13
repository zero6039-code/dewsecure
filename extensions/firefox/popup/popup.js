
import { updateStats as _updateStats } from './views.js';
import { updateSiteInfo, updateUserUI, renderTodayLogs, renderTotalStats, renderSavings } from './modules/ui-render.js';
import { bindMiscEvents } from './modules/events.js';

let renderTimeout = null;
let isSyncing = false;
window._deviceLimitReached = false;
const updateStats = (stats) => { if (typeof _updateStats === 'function') _updateStats(stats); };
window.updateStats = updateStats;

window.syncUserState = async function() {};

async function init() {
    bindMiscEvents();
    
    

    const { dewsecure_stats: stats } = await chrome.storage.local.get('dewsecure_stats');
    updateStats(stats);
    await updateSiteInfo();
    chrome.runtime.sendMessage({ type: 'CHECK_UPDATE' }).catch(() => {});
    

    // 🌗 主题切换逻辑
    const themeToggleBtn = document.getElementById('themeToggleBtn');
    const htmlEl = document.documentElement;

    // 加载保存的主题
    chrome.storage.local.get('theme', (res) => {
        const savedTheme = res.theme || 'light';
        htmlEl.setAttribute('data-theme', savedTheme);
        if (themeToggleBtn) themeToggleBtn.textContent = savedTheme === 'dark' ? '☀️' : '🌙';
    });

    if (themeToggleBtn) {
        themeToggleBtn.addEventListener('click', () => {
            const current = htmlEl.getAttribute('data-theme');
            const next = current === 'dark' ? 'light' : 'dark';
            htmlEl.setAttribute('data-theme', next);
            themeToggleBtn.textContent = next === 'dark' ? '☀️' : '🌙';
            chrome.storage.local.set({ theme: next });
        });
    }

    if (window.applyI18n) window.applyI18n();
    
    // 🛡️ N-9 修复：绑定隐私设置开关
    const privacyToggle = document.getElementById('shareThreatCandidatesToggle');
    if (privacyToggle) {
        // 初始化状态
        const { dewsecure_settings } = await chrome.storage.local.get('dewsecure_settings');
        privacyToggle.checked = dewsecure_settings?.shareThreatCandidates === true;
        
        // 监听变化
        privacyToggle.addEventListener('change', async (e) => {
            const enabled = e.target.checked;
            const { dewsecure_settings: s = {} } = await chrome.storage.local.get('dewsecure_settings');
            s.shareThreatCandidates = enabled;
            await chrome.storage.local.set({ dewsecure_settings: s });
            // 同步到后台（虽然 storage 已经改了，但触达一下 messageHandler 更好）
            chrome.runtime.sendMessage({ type: 'UPDATE_SETTING_KEY', key: 'shareThreatCandidates', value: enabled });
        });
    }
    
    // 启动时强制核实一次状态
    

    const versionSpan = document.getElementById('appVersion');
    // 📊 取消延时，在页面显示前直接同步等待渲染，杜绝 0 闪烁
    try { await renderSavings(); } catch(e) { console.warn('renderSavings failed', e); }

    if (versionSpan && chrome.runtime.getManifest) {
        versionSpan.textContent = 'v' + chrome.runtime.getManifest().version;
    }
}

chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'local') {
        // 📊 实时监听节省数据的变化，自动更新 UI
        if (changes['savings'] || changes['savingsLogs']) {
            try { renderSavings(); } catch(e) { console.warn('Auto render savings failed', e); }
        }
        if (changes['dewsecure_stats'] || changes['dewsecure_logs']) {
            if (renderTimeout) clearTimeout(renderTimeout);
            renderTimeout = setTimeout(() => {
                chrome.storage.local.get('dewsecure_stats').then(res => {
                    if (window.updateStats && res.dewsecure_stats) {
                        window.updateStats(res.dewsecure_stats);
                    }
                });

                const logsView = document.getElementById('logsView');
                if (logsView && !logsView.classList.contains('hidden')) renderTodayLogs();

                const statsView = document.getElementById('statsView');
                if (statsView && !statsView.classList.contains('hidden')) renderTotalStats();
            }, 300);
        }

        

        // 🔒 当后台保存设置后，实时同步给 UI，且不触发 change 事件
        if (changes['dewsecure_settings']) {
            const newSettings = changes['dewsecure_settings'].newValue || {};
            const oldSettings = changes['dewsecure_settings'].oldValue || {};
            
            // 🌟 核心修复：如果白名单或临时白名单发生变化，立刻刷新 "This Site" 区域的开关状态
            const newWl = JSON.stringify(newSettings.whitelist || []) + JSON.stringify(newSettings.tempWhitelist || []);
            const oldWl = JSON.stringify(oldSettings.whitelist || []) + JSON.stringify(oldSettings.tempWhitelist || []);
            if (newWl !== oldWl) {
                updateSiteInfo();
            }
            const toggleMap = {
                'dnrToggle': 'dnrEnabled', 'antiHijackToggle': 'antiHijackEnabled',
                'phishingToggle': 'phishingEnabled', 'intelToggle': 'intelEnabled', 'aiFourToggle': 'aiFourEnabled',
                'trackerToggle': 'blockTrackers', 'antiBypassToggle': 'antiBypassEnabled',
                'cookieToggle': 'hideCookieNotices', 'placeholderToggle': 'hideAdPlaceholders',
                'socialToggle': 'blockSocialTrackers'
            };
            // 🌟 绝对解耦：只有值真正发生改变的 key，才去更新 UI。绝不误伤其他开关！
            for (const [id, key] of Object.entries(toggleMap)) {
                if (newSettings[key] !== oldSettings[key]) {
                    const el = document.getElementById(id);
                    if (el && !el.disabled) {
                        el.checked = newSettings[key] !== false;
                    }
                }
            }
        }
    }
});

init().catch(console.error);

chrome.tabs.onActivated.addListener(() => updateSiteInfo());
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'complete' || changeInfo.url) updateSiteInfo();
});
chrome.windows.onFocusChanged.addListener((windowId) => {
    if (windowId !== chrome.windows.WINDOW_ID_NONE) {
        updateSiteInfo();
        // 🔒 移除 syncUserState()，防止高频网络请求导致 UI 覆盖
    }
});




// 🌟 动态注入版本号
document.addEventListener('DOMContentLoaded', () => {
    const version = chrome.runtime.getManifest().version;
    const mainView = document.getElementById('mainView');
    if (mainView && !document.getElementById('dew-version')) {
        const verDiv = document.createElement('div');
        verDiv.id = 'dew-version';
        // 字体加大到 12px，加粗，居中，并设置底部 margin 防止被 bottom-nav 遮挡
        verDiv.style.cssText = 'font-size: 12px; color: #9ca3af; text-align: center; width: 100%; margin-top: 16px; margin-bottom: 70px; font-weight: 500;';
        verDiv.textContent = 'Version ' + version;
        mainView.appendChild(verDiv);
    }
});