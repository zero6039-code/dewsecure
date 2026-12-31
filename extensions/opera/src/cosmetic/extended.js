// 过程式选择器（:has-text、:upward、:matches-css 等）与 remove 规则。
// 只在有此类规则的页面由 cssInjector 注入到 isolated world。
import { ExtendedCss } from '@adguard/extended-css';

globalThis.__dewExtendedCss = (rules) => {
  // 逐条校验：一条写错的规则不能让整页的规则都失效
  const valid = rules.filter((r) => {
    try { return ExtendedCss.validate(r.slice(0, r.lastIndexOf('{')).trim()).ok; } catch { return false; }
  });
  if (!valid.length) return 0;
  new ExtendedCss({ cssRules: valid }).apply();
  return valid.length;
};
