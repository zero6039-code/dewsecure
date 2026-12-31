// ClickFix 判定：命令本身 + 页面语境。
// HARD：正常网页没有理由让你复制的写法，任何页面都拦。
// SOFT：“下载即执行”也是 rustup、bun、scoop 等的官方安装方式，只有页面同时在诱导操作时才拦。
const HARD = [
    [/(powershell|pwsh)(\.exe)?\b.*(\s-(e|ec|en|enc|enco[a-z]*)\s+[a-z0-9+\/=]{16,}|\s-w(indowstyle)?\s+h(id(den)?)?\b|downloadfile)/i, 'powershell'],
    [/\bmshta(\.exe)?\s+["']?(https?:|vbscript:|javascript:)/i, 'mshta'],
    [/\b(certutil|bitsadmin|regsvr32|rundll32)\b.*(https?:|\\\\)/i, 'lolbin'],
    [/\bosascript\s+-e\b|\bbase64\s+(-d|--decode)\b.*\|\s*(ba|z)?sh\b/i, 'macos-shell'],
    [/\bwscript(\.exe)?\s+.*\.(vbs|js)\b/i, 'wscript'],
    [/\bmsiexec(\.exe)?\b.*\s\/(i|package)\s*["']?(https?:|\\\\)/i, 'msiexec'],
    [/\bconhost(\.exe)?\s+--headless\b/i, 'conhost'],
];
const SOFT = [
    [/(powershell|pwsh)(\.exe)?\b.*(\biex\b|invoke-expression|downloadstring|\b(irm|iwr|invoke-restmethod|invoke-webrequest)\b.*https?:)/i, 'powershell'],
    [/\b(irm|iwr)\b\s+["']?https?:[^|\n]*\|\s*(iex|invoke-expression)\b/i, 'powershell'],
    [/\b(curl|wget)\b[^|\n]*\|\s*(sudo\s+)?(ba|z)?sh\b/i, 'pipe-to-shell'],
    [/(\/bin\/)?(ba|z)?sh\s+-c\s+["']?\$\((curl|wget)\b/i, 'pipe-to-shell'],
    [/(\bcmd(\.exe)?|%comspec%)\s*\/[ck]\s+/i, 'cmd'],
    [/\bmsiexec(\.exe)?\b.*(https?:|\\\\|\.msi)/i, 'msiexec'],
];

export function classifyClipboard(text) {
    if (typeof text !== 'string' || text.length > 20000) return null;
    let s = text;
    try { s = text.normalize('NFKC'); } catch (e) {} // 全角字符
    s = s.replace(/\^|""|''|`(?=[a-z])/gi, '');       // p^ow""er`shell 之类的混淆
    for (const [re, tag] of HARD) if (re.test(s)) return { tag, level: 'hard' };
    for (const [re, tag] of SOFT) if (re.test(s)) return { tag, level: 'soft' };
    return null;
}

const RUN_DIALOG = /(\bwin(dows)?|⊞)(\s*(key|键|鍵))?\s*\+\s*[rx]\b|运行对话框|執行對話/i;
const VERIFY = /verify (that )?you('| a)re (a )?human|i'?m not a robot|captcha|human verification|验证您是(真人|人类)|人机验证|我不是机器人|sahkan anda (manusia|bukan robot)/i;
const PASTE = /(ctrl|⌘|cmd|command)\s*\+?\s*v\b|paste (it|this|the)|粘贴|貼上|tampal/i;

// visibleText：页面可见文字；clickedVerify：刚点过“我不是机器人”之类的控件
export function pageInduces(visibleText, clickedVerify) {
    return clickedVerify || RUN_DIALOG.test(visibleText) || (VERIFY.test(visibleText) && PASTE.test(visibleText));
}

export function shouldBlock(text, context) {
    const hit = classifyClipboard(text);
    if (!hit) return null;
    return hit.level === 'hard' || context() ? hit : null;
}
