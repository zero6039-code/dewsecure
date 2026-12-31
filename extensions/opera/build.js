import esbuild from 'esbuild';
import { mergeDomainRules } from '../../scripts/merge-dnr.mjs';
import fs from 'fs';
import path from 'path';

const buildOptions = {
    entryPoints: ['src/background.js', 'src/content.js', 'src/inject.js'],
    outbase: '.',
    bundle: true,
    outdir: 'dist',
    format: 'esm',
    target: 'chrome100',
    minify: true,
};

function syncFromChrome() {
    console.log('📦 正在从 Chrome 同步最新源码...');
    if (fs.existsSync('dist')) fs.rmSync('dist', { recursive: true, force: true });

    const filterFn = (src) => !src.endsWith('.bak') && !src.includes('.bak.');
    if (fs.existsSync('src')) fs.rmSync('src', { recursive: true, force: true });
    if (fs.existsSync('popup')) fs.rmSync('popup', { recursive: true, force: true });
    if (fs.existsSync('_locales')) fs.rmSync('_locales', { recursive: true, force: true });
    if (fs.existsSync('../chrome/src')) fs.cpSync('../chrome/src', 'src', { recursive: true, force: true, filter: filterFn });
    if (fs.existsSync('../chrome/popup')) fs.cpSync('../chrome/popup', 'popup', { recursive: true, force: true, filter: filterFn });
    if (fs.existsSync('../chrome/rules')) fs.cpSync('../chrome/rules', 'rules', { recursive: true, force: true, filter: filterFn });
    if (fs.existsSync('../chrome/icons')) fs.cpSync('../chrome/icons', 'icons', { recursive: true, force: true, filter: filterFn });
    if (fs.existsSync('../chrome/_locales')) fs.cpSync('../chrome/_locales', '_locales', { recursive: true, force: true, filter: filterFn });
    if (fs.existsSync('../chrome/warning.html')) fs.copyFileSync('../chrome/warning.html', 'warning.html');
    if (fs.existsSync('../chrome/warning.js'))   fs.copyFileSync('../chrome/warning.js',   'warning.js');
}

// 合并域名规则（规则集 id 与文件名不变）
function compactRules() {
    const dir = path.join('dist', 'rules');
    let before = 0, after = 0;
    for (const file of fs.readdirSync(dir)) {
        if (!file.endsWith('.json')) continue;
        const full = path.join(dir, file);
        const rules = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (!Array.isArray(rules)) continue; // cosmetic.json 不是 DNR 规则
        const merged = mergeDomainRules(rules);
        before += rules.length;
        after += merged.length;
        fs.writeFileSync(full, JSON.stringify(merged));
    }
    if (after > 30000) throw new Error(`静态规则 ${after} 条，超过保证额度 30,000`);
    console.log(`✅ 静态规则合并: ${before} → ${after} 条`);
}

async function build() {
    syncFromChrome();
    const ctx = await esbuild.context(buildOptions);
    await ctx.rebuild();
    await ctx.dispose();
    copyStatic();
    await buildExtras();
    compactRules();
}

// 模型、scriptlet 脚本和重定向替身都来自 Chrome 目录
async function buildExtras() {
    const chromeDir = path.join('..', 'chrome');
    fs.cpSync(path.join(chromeDir, 'models'), 'dist/models', { recursive: true });
    await esbuild.build({
        entryPoints: ['src/cosmetic/extended.js'], outfile: 'dist/src/cosmetic/extended.js',
        bundle: true, format: 'iife', target: 'chrome100', minify: true, allowOverwrite: true,
        nodePaths: [path.join(chromeDir, 'node_modules')],
    });
    fs.cpSync(path.join(chromeDir, 'node_modules', '@adguard', 'scriptlets', 'dist', 'redirect-files'), 'dist/redirects', { recursive: true });
    await esbuild.build({
        entryPoints: ['src/scriptlets/runtime.js'], outfile: 'dist/src/scriptlets/runtime.js',
        bundle: true, format: 'iife', target: 'chrome100', minify: true, allowOverwrite: true,
    });
    // 已打进上面的单文件，源码不进发布包；click2load 没有实现
    for (const f of ['dist/src/generated', 'dist/src/scriptlets/match.js', 'dist/redirects/click2load.html']) {
        fs.rmSync(f, { recursive: true, force: true });
    }
}

function copyStatic() {
    console.log('📦 生成 Opera 专属 manifest...');

    const chromeManifest = JSON.parse(fs.readFileSync('../chrome/manifest.json', 'utf8'));

    chromeManifest.name = "DewSecure - Content Optimizer (Opera)";
    delete chromeManifest.side_panel;

    chromeManifest.sidebar_action = {
        "default_title": "DewSecure",
        "default_panel": "popup/index.html",
        "default_icon": "icons/icon-48.png"
    };

    chromeManifest.background = {
        "service_worker": "src/background.js",
        "type": "module"
    };

    fs.mkdirSync('dist', { recursive: true });
    fs.writeFileSync('dist/manifest.json', JSON.stringify(chromeManifest, null, 2));

    if (fs.existsSync('popup')) fs.cpSync('popup', 'dist/popup', { recursive: true, force: true, filter: src => !src.includes('.bak') });
    if (fs.existsSync('icons')) fs.cpSync('icons', 'dist/icons', { recursive: true, force: true, filter: src => !src.includes('.bak') });
    if (fs.existsSync('rules')) fs.cpSync('rules', 'dist/rules', { recursive: true, force: true, filter: src => !src.includes('.bak') });
    if (fs.existsSync('_locales')) fs.cpSync('_locales', 'dist/_locales', { recursive: true, force: true, filter: src => !src.includes('.bak') });
    if (fs.existsSync('warning.html')) fs.copyFileSync('warning.html', 'dist/warning.html');
    if (fs.existsSync('warning.js'))   fs.copyFileSync('warning.js',   'dist/warning.js');

    if (fs.existsSync('src')) {
        const srcFiles = fs.readdirSync('src');
        for (const file of srcFiles) {
            const srcPath = path.join('src', file);
            const destPath = path.join('dist/src', file);
            if (file === 'background.js' || file === 'content.js' || file === 'inject.js' || file === 'offscreen.js') continue;

            if (fs.statSync(srcPath).isDirectory()) {
                fs.cpSync(srcPath, destPath, { recursive: true, force: true, filter: src => !src.includes('.bak') });
            } else {
                fs.copyFileSync(srcPath, destPath);
            }
        }
    }

    // 🌟 核心修复：只拷贝 AI 模型真正需要的 2 个文件，而不是全量拷贝！
    const wasmSource = path.join('node_modules', 'onnxruntime-web', 'dist');
    const wasmDest = path.join('dist', 'wasm');
    const neededFiles = [
        'ort-wasm-simd-threaded.wasm',
        'ort-wasm-simd-threaded.mjs',
    ];

    if (fs.existsSync(wasmSource)) {
        fs.mkdirSync(wasmDest, { recursive: true });
        for (const f of neededFiles) {
            const src = path.join(wasmSource, f);
            if (fs.existsSync(src)) {
                fs.copyFileSync(src, path.join(wasmDest, f));
            }
        }
        console.log('✅ 已精准复制 AI 模型 wasm 文件 (2个)');
    }

    console.log('Opera 扩展构建完成! (使用 MV3 + sidebar_action)');
}

build().catch((e) => {
    console.error(e);
    process.exit(1); // 构建失败必须让 CI 停下来，避免打包出残缺版本
});

// 复制 zxing wasm
const wasmSrc = path.join('..', 'chrome', 'node_modules', 'zxing-wasm', 'dist', 'reader', 'zxing_reader.wasm');
const wasmDest = path.join('dist', 'zxing_reader.wasm');
if (fs.existsSync(wasmSrc)) {
    fs.mkdirSync('dist', { recursive: true });
    fs.copyFileSync(wasmSrc, wasmDest);
    console.log('✅ Opera zxing_reader.wasm 已拷贝到 dist');
}
