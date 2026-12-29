import test from 'node:test';
import assert from 'node:assert/strict';
import { assess, decideNavigation, isSafeHost } from '../src/background/phishingDetector.js';
import { fuse } from '../src/background/phishFusion.js';

const blocked = (url, ai = 0.99) => !isSafeHost(url) && decideNavigation(url, assess(url), ai).block;

const BENIGN = [
    'https://medium.com/@dev/how-google-scales-search',
    'https://someone.github.io/apple-style-ui/',
    'https://www.google-analytics.com/',
    'https://apple-orchard-farm.com/',
    'https://grab.example-shop.com/deals',
    'https://www.grab-a-coffee.co/',
    'https://amazon-rainforest-trust.org/',
    'https://microsoft.wd1.myworkdayjobs.com/External',
    'https://apple.stackexchange.com/questions/1',
    'https://google.github.io/styleguide/',
    'https://en.wordpress.com/tag/facebook/',
    'https://my-bank-portal.com/login',
    'https://docs.google.com/document/d/abc123/edit',
    'https://www.apple.com.cn/shop',
    'http://192.168.1.1/login',
    'https://amazonas.gov.br/login',
    'https://hotelamazonas.com/account',
];
const PHISH = [
    'https://paypal-secure-login.xyz/verify',
    'https://paypalsecurelogin.com/',
    'https://appleid.apple.com.verify-acc.top/signin',
    'https://sites.google.com/view/maybank-verify/login',
    'https://paypal-login.s3.amazonaws.com/index.html',
    'https://micros0ft-login.web.core.windows.net/',
    'https://maybank2u.secure-my.com/login',
    'http://203.0.113.7/login',
    'https://g00gle.com/',
    'https://netflix-payment.com/',
];

for (const u of BENIGN) test('放行 ' + u, () => assert.equal(blocked(u), false));
for (const u of PHISH) test('拦截 ' + u, () => assert.equal(blocked(u), true));

const facts = (o) => ({
    host: 'shop.example.com', formHosts: [], formDataUrl: false, claimText: 'example shop', iconHosts: [], imgHosts: [],
    linkCount: 10, deadLinkRatio: 0, sameHostLinkRatio: 1, inlineScriptBytes: 0, obfuscated: false, hasSeed: false, ...o,
});
test('第三方登录 + 跨域认证表单不告警', () =>
    assert.equal(fuse(facts({ claimText: 'sign in with google | example shop', formHosts: ['pay.gateway.com'] }), { p: 0.99 }).warn, false));
test('引用 S3 图片的普通登录页不告警', () =>
    assert.equal(fuse(facts({ claimText: 'sign in with google', imgHosts: ['bucket.s3.amazonaws.com'] }), null).warn, false));
test('冒充标题 + 跨域收集表单告警', () =>
    assert.equal(fuse(facts({ claimText: 'paypal - log in', formHosts: ['collector.evil.example'] }), null).warn, true));
test('冒充标题 + 盗链品牌图标 + 模型高分告警', () =>
    assert.equal(fuse(facts({ claimText: 'paypal - log in', iconHosts: ['www.paypal.com'] }), { p: 0.9 }).warn, true));

test('免费托管平台 + 密码框 + 模型高分：页面内提示', () =>
    assert.equal(fuse(facts({ host: 'x1.pages.dev', hasPw: true }), { p: 0.99 }).warn, true));
test('同样页面没有敏感输入框不提示', () =>
    assert.equal(fuse(facts({ host: 'x1.pages.dev' }), { p: 0.99 }).warn, false));
test('自有域名的登录页不因模型高分提示', () =>
    assert.equal(fuse(facts({ host: 'my-bank-portal.com', hasPw: true }), { p: 0.99 }).warn, false));
test('钓鱼页用 “Sign in with X” 标题不能绕过', () =>
    assert.equal(fuse(facts({ claimText: 'sign in with microsoft', hasPw: true, formHosts: ['c.evil.example'] }), { p: 0.99 }).warn, true));
