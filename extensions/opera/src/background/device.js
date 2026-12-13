// ==========================================
// 📱 设备上报 + Firefox 侧边栏适配
// ==========================================

export function initDevice() {
    // 🌟 Firefox 侧边栏自动打开逻辑（加了严格判断）
    if (typeof chrome !== 'undefined' && chrome.sidebarAction && chrome.action && chrome.action.onClicked) {
        chrome.action.onClicked.addListener(() => {
            if (chrome.sidebarAction.open) {
                chrome.sidebarAction.open();
            }
        });
    }
}
