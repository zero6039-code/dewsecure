export function initPerformanceMonitor(safeSendMessage) {
    try {
        const seenHosts = new Set();
        const observer = new PerformanceObserver((list) => {
            const newHosts = [];
            for (const entry of list.getEntries()) {
                try {
                    const host = new URL(entry.name).hostname;
                    if (host && !seenHosts.has(host)) {
                        seenHosts.add(host);
                        newHosts.push(host);
                    }
                } catch (e) {}
            }
            if (newHosts.length > 0) {
                const MAX_BATCH = 20;
                for (let i = 0; i < newHosts.length; i += MAX_BATCH) {
                    safeSendMessage({ type: 'THIRD_PARTY_HOSTS', hosts: newHosts.slice(i, i + MAX_BATCH) });
                }
            }
        });
        observer.observe({ type: 'resource', buffered: true });
    } catch (e) {}
}
