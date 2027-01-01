import esbuild from 'esbuild';
import { mergeDomainRules } from '../../scripts/merge-dnr.mjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes('--watch');

const buildOptions = {
    entryPoints: [
        'src/background.js',
        'src/content.js',
        'src/inject.js',
        'popup/popup.js',
    ],
    bundle: true,
    outdir: 'dist',
    format: 'esm',
    target: 'chrome110',
    platform: 'browser', // 🌟 强制指定为浏览器环境
    mainFields: ['browser', 'module', 'main'], // 🌟 优先解析 ESM 导出
    conditions: ['browser', 'import', 'default'],
    sourcemap: watch,
    minify: !watch,
    pure: watch ? [] : ['console.log', 'console.debug', 'console.info'],
    drop: watch ? [] : ['debugger'],
    logLevel: 'info',
};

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
    // 根治增量残留：每次构建前全量清空 dist，防止旧文件被打包
    if (fs.existsSync('dist')) {
        fs.rmSync('dist', { recursive: true, force: true });
    }
    const ctx = await esbuild.context(buildOptions);
    if (watch) {
        await ctx.watch();
        console.log('Watching for changes...');
    } else {
        await ctx.rebuild();
        await ctx.dispose();
        copyStatic();
        await buildScriptlets();
        compactRules();
    }
}

// MAIN world 内容脚本必须是单文件 IIFE；替身资源来自同一个 npm 包
async function buildScriptlets() {
    await esbuild.build({
        entryPoints: ['src/scriptlets/runtime.js'], outfile: 'dist/src/scriptlets/runtime.js',
        bundle: true, format: 'iife', target: 'chrome110', minify: true, allowOverwrite: true,
    });
    await esbuild.build({
        entryPoints: ['src/cosmetic/extended.js'], outfile: 'dist/src/cosmetic/extended.js',
        bundle: true, format: 'iife', target: 'chrome110', minify: true, allowOverwrite: true,
    });
    fs.cpSync('node_modules/@adguard/scriptlets/dist/redirect-files', 'dist/redirects', { recursive: true });
    // 已打进上面的单文件，源码不进发布包；click2load 没有实现
    for (const f of ['dist/src/generated', 'dist/src/scriptlets/match.js', 'dist/redirects/click2load.html']) {
        fs.rmSync(f, { recursive: true, force: true });
    }
}

function copyStatic() {
    // 1. 基础文件拷贝
    // 自动处理 manifest.json 剥离 key 字段
    if (fs.existsSync('manifest.json')) {
        const manifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
        delete manifest.key; // 商店不允许出现 key
        fs.mkdirSync('dist', { recursive: true });
        fs.writeFileSync('dist/manifest.json', JSON.stringify(manifest, null, 2));
    }

    const files = [
        // 移除原有的 manifest 自动拷贝

        ['popup/index.html', 'dist/popup/index.html'],
        ['popup/popup.css', 'dist/popup/popup.css'],
        ['popup/i18n.js', 'dist/popup/i18n.js'],
        ['warning.html', 'dist/warning.html'],
        ['warning.js', 'dist/warning.js'],
    ];
    for (const [src, dest] of files) {
        if (fs.existsSync(src)) {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(src, dest);
        }
    }

    // 2. 目录全量拷贝（修复模块缺失问题）
    const dirs = [
        ['rules', 'dist/rules'],
        ['icons', 'dist/icons'],
        ['models', 'dist/models'],
        ['popup/locales', 'dist/popup/locales'],
        ['popup/modules', 'dist/popup/modules'], // 🌟 补全 modules 目录
    ];
    for (const [src, dest] of dirs) {
        if (fs.existsSync(src) && fs.statSync(src).isDirectory()) {
            if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
            fs.cpSync(src, dest, { 
                recursive: true,
                filter: (file) => !file.endsWith('.bak') && !file.includes('.bak')
            });
        }
    }

    // 3. 全量拷贝 src 目录下的非入口模块（防止动态 import 找不到文件）
    const srcFiles = fs.readdirSync('src');
    for (const file of srcFiles) {
        if (!['background.js', 'content.js', 'inject.js'].includes(file)) {
            const srcPath = path.join('src', file);
            const destPath = path.join('dist/src', file);
            if (fs.statSync(srcPath).isDirectory()) {
                fs.cpSync(srcPath, destPath, { recursive: true, force: true });
            } else {
                fs.mkdirSync(path.dirname(destPath), { recursive: true });
                fs.copyFileSync(srcPath, destPath);
            }
        }
    }

    // 4. WASM 文件拷贝
    const ortDist = 'node_modules/onnxruntime-web/dist';
    const wasmDest = 'dist/wasm';
    const neededFiles = ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs'];
    if (fs.existsSync(ortDist)) {
        fs.mkdirSync(wasmDest, { recursive: true });
        for (const f of neededFiles) {
            const src = path.join(ortDist, f);
            if (fs.existsSync(src)) fs.copyFileSync(src, path.join(wasmDest, f));
        }
    }

    // 🌟 清理 Chrome 自动生成的编译缓存，防止被打包进商店 ZIP
    const metaDir = path.join('dist', '_metadata');
    if (fs.existsSync(metaDir)) {
        fs.rmSync(metaDir, { recursive: true, force: true });
    }
        // 复制 _locales（幂等，供任何调用方）
        const localesSrc = path.join('_locales');
        const localesDest = path.join('dist', '_locales');
        if (fs.existsSync(localesSrc)) {
            fs.mkdirSync('dist', { recursive: true });
            fs.rmSync(localesDest, { recursive: true, force: true });
            fs.cpSync(localesSrc, localesDest, { recursive: true });
            console.log('✅ _locales 已拷贝到 dist');
        }

    console.log('Build complete!');
}

build().catch((e) => {
    console.error(e);
    process.exit(1);
});

// 复制 zxing wasm
const wasmSrc = path.join('node_modules', 'zxing-wasm', 'dist', 'reader', 'zxing_reader.wasm');
const wasmDest = path.join('dist', 'zxing_reader.wasm');
if (fs.existsSync(wasmSrc)) {
    fs.mkdirSync('dist', { recursive: true });
    fs.copyFileSync(wasmSrc, wasmDest);
    console.log('✅ Chrome zxing_reader.wasm 已拷贝到 dist');
}

