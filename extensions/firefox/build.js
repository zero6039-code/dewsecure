import esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';

const watch = process.argv.includes('--watch');

const buildOptions = {
    entryPoints: ['src/background.js', 'src/content.js', 'src/inject.js'],
    outbase: '.', 
    bundle: true,
    outdir: 'dist',
    format: 'esm',
    target: 'firefox115',
    sourcemap: watch,
    minify: !watch,
    nodePaths: [path.join('..', 'chrome', 'node_modules')] // 🛡️ 借用 Chrome 的依赖
};

function syncFromChrome() {
    console.log('📦 正在从 Chrome 同步最新源码...');
    if (fs.existsSync('dist')) fs.rmSync('dist', { recursive: true, force: true });
    if (fs.existsSync('src')) fs.rmSync('src', { recursive: true, force: true });
    if (fs.existsSync('popup')) fs.rmSync('popup', { recursive: true, force: true });
    if (fs.existsSync('rules')) fs.rmSync('rules', { recursive: true, force: true });
    if (fs.existsSync('icons')) fs.rmSync('icons', { recursive: true, force: true });

    const filterFn = (src) => !src.endsWith('.bak') && !src.includes('.bak.');
    if (fs.existsSync('../chrome/src')) fs.cpSync('../chrome/src', 'src', { recursive: true, force: true, filter: filterFn });
    if (fs.existsSync('../chrome/popup')) fs.cpSync('../chrome/popup', 'popup', { recursive: true, force: true, filter: filterFn });
    if (fs.existsSync('../chrome/rules')) fs.cpSync('../chrome/rules', 'rules', { recursive: true, force: true, filter: filterFn });
    if (fs.existsSync('../chrome/icons')) fs.cpSync('../chrome/icons', 'icons', { recursive: true, force: true, filter: filterFn });
    if (fs.existsSync('../chrome/_locales')) fs.cpSync('../chrome/_locales', '_locales', { recursive: true, force: true });
    if (fs.existsSync('../chrome/warning.html')) fs.copyFileSync('../chrome/warning.html', 'warning.html');
    if (fs.existsSync('../chrome/warning.js'))   fs.copyFileSync('../chrome/warning.js',   'warning.js');
    console.log('✅ 同步完成！');
}

function generateFirefoxManifest() {
    const chromeManifestPath = path.join('..', 'chrome', 'manifest.json');
    if (!fs.existsSync(chromeManifestPath)) return;
    
    const chrome = JSON.parse(fs.readFileSync(chromeManifestPath, 'utf8'));
    
    // 移除 Chrome 专属配置
    delete chrome.offscreen; 
    delete chrome.side_panel;
    delete chrome.externally_connectable;
    delete chrome.key; // Firefox 通过 gecko.id 识别，不支持 key
    if (chrome.web_accessible_resources) {
        chrome.web_accessible_resources = chrome.web_accessible_resources.map(r => {
            delete r.use_dynamic_url; // Chrome 专属，Firefox 不支持会报警告
            return r;
        });
    }
    if (chrome.permissions) {
        chrome.permissions = chrome.permissions.filter(p => p !== 'offscreen' && p !== 'sidePanel');
        // 🦊 为 Firefox 动态添加 webRequest 权限（支持实时统计与拦截）
        if (!chrome.permissions.includes('webRequest')) chrome.permissions.push('webRequest');
        if (!chrome.permissions.includes('webRequestBlocking')) chrome.permissions.push('webRequestBlocking');
    }
    
    // 添加 Firefox 专属配置
    chrome.sidebar_action = {
        "default_panel": "popup/index.html",
        "default_icon": chrome.icons
    };
    chrome.browser_specific_settings = {
        "gecko": {
            "id": "dewsecure@dewsecure.com",
            "strict_min_version": "115.0",
            "data_collection_permissions": {
                "required": ["none"]
            }
        }
    };
    // Firefox 对 MV3 的 background 写法要求
    if (chrome.background && chrome.background.service_worker) {
        const sw = chrome.background.service_worker;
        chrome.background = {
            "scripts": [sw],
            "type": "module"
        };
    }

    fs.writeFileSync('manifest.json', JSON.stringify(chrome, null, 2));
    console.log('✅ 已从 Chrome 自动生成 Firefox manifest.json');
}


// Firefox 的静态规则上限是 30,000 条、最多同时启用 20 个规则集。
// 按文件切成很多小块时只有前 20 块能启用，大部分规则实际不生效。
// 这里把条件相同的 "||域名^" 规则合并为 requestDomains 分组（匹配语义一致），再按类别打包。
const MAX_BYTES = 3_500_000;

function mergeDomainRules(rules) {
    const groups = new Map();
    const rest = [];
    for (const rule of rules) {
        const { urlFilter, requestDomains, ...other } = rule.condition || {};
        const match = /^\|\|([a-z0-9-]+(?:\.[a-z0-9-]+)+)\^$/.exec(urlFilter || '');
        const domains = match && !requestDomains ? [match[1]] : (urlFilter ? null : requestDomains);
        if (!domains) { rest.push(rule); continue; }
        const key = JSON.stringify([rule.priority, rule.action, other]);
        if (!groups.has(key)) groups.set(key, { priority: rule.priority, action: rule.action, condition: other, domains: new Set() });
        domains.forEach((d) => groups.get(key).domains.add(d));
    }
    const merged = [];
    for (const g of groups.values()) {
        const all = [...g.domains].sort();
        for (let i = 0; i < all.length; i += 20000) {
            merged.push({ priority: g.priority, action: g.action, condition: { ...g.condition, requestDomains: all.slice(i, i + 20000) } });
        }
    }
    return [...merged, ...rest];
}

function splitRulesets() {
    console.log('✂️ 正在合并打包 Firefox 规则集...');
    const rulesDir = path.join('dist', 'rules');
    const files = fs.readdirSync(rulesDir)
        .filter(f => f.endsWith('.json') && !f.includes('.p') && f !== 'cosmetic.json' && f !== 'ruleset-index.json');

    const category = (f) => f.includes('allowlist') ? 'allowlist' : f.includes('tracker') ? 'trackers' : f.includes('annoyance') ? 'extra' : 'ads';
    const buckets = { allowlist: [], ads: [], trackers: [], extra: [] };
    for (const file of files) {
        // 解析失败直接让构建失败，避免悄悄丢掉一整类规则
        buckets[category(file)].push(...JSON.parse(fs.readFileSync(path.join(rulesDir, file), 'utf8')));
        fs.unlinkSync(path.join(rulesDir, file));
    }

    const index = { allowlist: [], ads: [], trackers: [], extra: [] };
    const resources = [];
    let total = 0;
    for (const [name, list] of Object.entries(buckets)) {
        const rules = mergeDomainRules(list);
        const chunks = [[]];
        let size = 0;
        for (const rule of rules) {
            const length = JSON.stringify(rule).length + 1;
            if (size + length > MAX_BYTES && chunks.at(-1).length) { chunks.push([]); size = 0; }
            chunks.at(-1).push(rule);
            size += length;
        }
        chunks.filter((c) => c.length).forEach((chunk, i) => {
            const id = `${name}__p${i + 1}`;
            const file = `${name}.p${i + 1}.json`;
            fs.writeFileSync(path.join(rulesDir, file), JSON.stringify(chunk.map((r, n) => ({ ...r, id: n + 1 }))));
            index[name].push(id);
            // 仅 allowlist 默认开启，其余由代码动态启用
            resources.push({ id, enabled: name === 'allowlist', path: `rules/${file}` });
        });
        total += rules.length;
    }
    if (total > 30000 || resources.length > 20) {
        throw new Error(`超出 Firefox 上限: ${total} 条规则 / ${resources.length} 个规则集`);
    }

    const manifestPath = path.join('dist', 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.declarative_net_request.rule_resources = resources;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    fs.writeFileSync(path.join(rulesDir, 'ruleset-index.json'), JSON.stringify(index, null, 2));
    console.log(`✅ 打包完成: ${total} 条规则 / ${resources.length} 个规则集`);
}

async function build() {
    syncFromChrome();
    generateFirefoxManifest();
    const ctx = await esbuild.context(buildOptions);
    if (watch) {
        await ctx.watch();
        console.log('Watching...');
    } else {
        await ctx.rebuild();
        await ctx.dispose();
        copyStatic();
    }
}

function copyStatic() {
    console.log('📦 正在拷贝静态资源...');
    
    if (fs.existsSync('manifest.json')) {
        fs.copyFileSync('manifest.json', 'dist/manifest.json');
    }
    if (fs.existsSync('popup')) fs.cpSync('popup', 'dist/popup', { recursive: true, force: true });
    if (fs.existsSync('icons')) fs.cpSync('icons', 'dist/icons', { recursive: true, force: true });
    if (fs.existsSync('_locales')) fs.cpSync('_locales', 'dist/_locales', { recursive: true, force: true });
    if (fs.existsSync('rules')) {
        fs.cpSync('rules', 'dist/rules', { recursive: true, force: true });
        splitRulesets();
    }
    if (fs.existsSync('warning.html')) fs.copyFileSync('warning.html', 'dist/warning.html');
    if (fs.existsSync('warning.js'))   fs.copyFileSync('warning.js',   'dist/warning.js');
    
    if (fs.existsSync('src')) {
        const srcFiles = fs.readdirSync('src');
        for (const file of srcFiles) {
            const srcPath = path.join('src', file);
            const destPath = path.join('dist/src', file);
            if (file === 'background.js' || file === 'content.js' || file === 'inject.js' || file === 'offscreen.js') continue;
            
            if (fs.statSync(srcPath).isDirectory()) {
                fs.cpSync(srcPath, destPath, { recursive: true, force: true });
            } else {
                fs.copyFileSync(srcPath, destPath);
            }
        }
    }

    // 🌟 核心修复：直接从 Chrome 目录借 AI wasm 文件
    const chromeWasmSrc = path.join('..', 'chrome', 'node_modules', 'onnxruntime-web', 'dist');
    const wasmDest = path.join('dist', 'wasm');
    const neededFiles = ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs'];
    
    if (fs.existsSync(chromeWasmSrc)) {
        fs.mkdirSync(wasmDest, { recursive: true });
        for (const f of neededFiles) {
            const src = path.join(chromeWasmSrc, f);
            if (fs.existsSync(src)) fs.copyFileSync(src, path.join(wasmDest, f));
        }
        console.log('✅ Firefox 已从 Chrome 借调 AI wasm 引擎文件');
    } else {
        console.error('❌ 找不到 Chrome 的 wasm 文件，请检查路径！');
    }

    console.log('Firefox 扩展构建完成!');
}

build().catch(console.error);

// 复制 zxing wasm
const wasmSrc = path.join('..', 'chrome', 'node_modules', 'zxing-wasm', 'dist', 'reader', 'zxing_reader.wasm');
const wasmDest = path.join('dist', 'zxing_reader.wasm');
if (fs.existsSync(wasmSrc)) {
    fs.mkdirSync('dist', { recursive: true });
    fs.copyFileSync(wasmSrc, wasmDest);
    console.log('✅ Firefox zxing_reader.wasm 已拷贝到 dist');
}
