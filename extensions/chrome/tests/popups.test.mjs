import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePopup, compilePopups } from '../../../scripts/build-popups.mjs';
import { matchesPopup } from '../src/background/popupBlocker.js';

const table = () => compilePopups([`
||adsite.com^$popup
||redir.net/go/*$popup,third-party
/clickunder$popup,domain=video.example
$popup,third-party,domain=stream.example
||safe.org^$popup
@@||adsite.com/legit$popup
@@||trusted.example^$document
||x.com^$popup,unknownoption
`], { protectedDomains: new Set(['safe.org']) });

test('popup 规则解析', () => {
  assert.equal(parsePopup('||a.com^'), null);
  assert.equal(parsePopup('$popup'), null);
  assert.equal(parsePopup('||a.com^$popup,redirect=noop'), null);
  assert.deepEqual(parsePopup('||a.com^$popup'), { allow: false, domain: 'a.com' });
});

test('popup 匹配与例外', () => {
  const t = table();
  const src = 'https://news.example/';
  assert.ok(matchesPopup(t, 'https://cdn.adsite.com/x', src));
  assert.ok(!matchesPopup(t, 'https://adsite.com/legit', src), '目标例外');
  assert.ok(!matchesPopup(t, 'https://adsite.com/x', 'https://trusted.example/'), '来源站例外');
  assert.ok(matchesPopup(t, 'https://redir.net/go/1', src));
  assert.ok(!matchesPopup(t, 'https://redir.net/go/1', 'https://redir.net/'), '第一方放行');
  assert.ok(matchesPopup(t, 'https://any.test/clickunder', 'https://video.example/'));
  assert.ok(!matchesPopup(t, 'https://any.test/clickunder', src));
  assert.ok(matchesPopup(t, 'https://other.test/', 'https://stream.example/'));
  assert.ok(!matchesPopup(t, 'https://stream.example/next', 'https://stream.example/'));
  assert.ok(!matchesPopup(t, 'https://safe.org/', src), '受保护域名');
  assert.ok(!matchesPopup(t, 'https://x.com/', src), '不认识的修饰符');
  assert.ok(!matchesPopup(t, 'about:blank', 'https://stream.example/'));
});
