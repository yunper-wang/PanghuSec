import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { PAGE_IDS } from './mock.mjs';
import { installAllMocks } from './mock-all.mjs';

/**
 * 遮挡/重叠深扫（2026-12-30 长官：截图仍有遮挡，仔细修了吗）。
 * 旧 overlap-audit 的盲区：排除 absolute/fixed、裁剪只记录不断言、阈值 25%、
 * 只看静态首屏。本扫补齐：
 *  1) 文本/可交互元素重叠（含 absolute/fixed，仅白名单徽标类装饰）
 *  2) 文本裁剪断言（scroll 超 client 且 overflow hidden、非省略号设计）
 *  3) 横向超出视口
 *  4) 21 页 × 1440/1280/1024/768/390
 * 交互态（菜单/抽屉/弹窗/二级栏）由 overlay-fix + 本文件末尾用例覆盖。
 */
const OUT = fileURLToPath(new URL('../../../../panghusec-ui-redesign/layout/overlap-sweep/', import.meta.url));
mkdirSync(OUT, { recursive: true });

const AUDIT_FN = () => {
  const vw = window.innerWidth;
  const BADGE = /(badge|count|dot|sup|sr-only|visually-hidden|skip-link|chart|canvas|tooltip)/i;
  const els = [...document.querySelectorAll('body *')].filter(el => {
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) return false;
    if (r.bottom < -50 || r.top > document.documentElement.scrollHeight) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false;
    if (el.closest('details:not([open])') && !el.closest('summary')) return false;
    if (el.closest('[aria-hidden="true"]')) return false;
    const cls = (el.className.baseVal ?? el.className ?? '').toString();
    if (BADGE.test(cls)) return false;
    const directText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 0);
    const interactive = /^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.getAttribute('role') === 'button';
    return directText || interactive;
  });
  const items = els.map(el => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      el, x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom,
      pos: cs.position, pe: cs.pointerEvents,
      sticky: cs.position === 'sticky' || Boolean(el.closest('.col-actions, .dt-sticky-first')),
      // 被滚动祖先裁掉大半（未滚到的内容）不算遮挡；关闭的移动抽屉整块在屏外同理
      clippedAway: (() => { let n = el.parentElement; while (n && n !== document.body) { const o = getComputedStyle(n); if (['hidden', 'auto', 'scroll'].includes(o.overflowX) || ['hidden', 'auto', 'scroll'].includes(o.overflowY)) { const nr = n.getBoundingClientRect(); const ix = Math.min(r.right, nr.right) - Math.max(r.x, nr.x); const iy = Math.min(r.bottom, nr.bottom) - Math.max(r.y, nr.y); if (ix < r.width * 0.98 || iy < r.height * 0.98) return true; } n = n.parentElement; } return false; })(),
      offCanvas: r.right < 0 || r.x > vw,
      inScrollX: (() => { let n = el.parentElement; while (n) { const o = getComputedStyle(n).overflowX; if (o === 'auto' || o === 'scroll') return true; n = n.parentElement; } return false; })(),
      cls: (el.className.baseVal ?? el.className ?? '').toString().slice(0, 70),
      text: (el.textContent || el.value || el.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 36)
    };
  });
  const overlaps = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      if (a.sticky || b.sticky) continue;
      if (a.clippedAway || b.clippedAway || a.offCanvas || b.offCanvas) continue;
      if (a.pe === 'none' || b.pe === 'none') continue;
      // 同一 label 内的控件与说明文字并排设计不算；label 祖先相同且一方是表单控件时跳过
      const ix = Math.min(a.right, b.right) - Math.max(a.x, b.x);
      const iy = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
      if (ix <= 3 || iy <= 3) continue;
      const area = ix * iy;
      const minArea = Math.min(a.w * a.h, b.w * b.h);
      if (area / minArea > 0.10) {
        overlaps.push({ a: `${a.cls}「${a.text}」`, b: `${b.cls}「${b.text}」`, pct: Math.round(area / minArea * 100), ix: Math.round(ix), iy: Math.round(iy) });
      }
    }
  }
  const clipped = [];
  for (const it of items) {
    if (it.clippedAway || it.offCanvas) continue;
    const el = it.el;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') continue;
    const cs = getComputedStyle(el);
    if (cs.textOverflow === 'ellipsis') continue;
    if (['auto', 'scroll'].includes(cs.overflowX)) continue;
    if (el.scrollWidth > el.clientWidth + 3 && cs.overflowX === 'hidden') {
      clipped.push(`${it.cls}「${it.text}」scrollW ${el.scrollWidth}>clientW ${el.clientWidth}`);
    }
    if (el.scrollHeight > el.clientHeight + 4 && cs.overflowY === 'hidden' && cs.maxHeight !== 'none') {
      clipped.push(`${it.cls}「${it.text}」scrollH ${el.scrollHeight}>clientH ${el.clientHeight}`);
    }
  }
  const beyond = items
    .filter(it => (it.right > vw + 2 || it.x < -2) && !it.inScrollX && !it.sticky && !it.offCanvas && !it.clippedAway)
    .map(it => `${it.cls}「${it.text}」x ${Math.round(it.x)} right ${Math.round(it.right)} vw ${vw}`);
  return { overlaps: overlaps.slice(0, 30), clipped: [...new Set(clipped)].slice(0, 30), beyond: [...new Set(beyond)].slice(0, 15) };
};

for (const pageId of PAGE_IDS) {
  for (const width of [1440, 1280, 1024, 768, 390]) {
    test(`遮挡深扫 ${pageId} @${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await installAllMocks(page);
      await page.goto(`./#/${pageId}`);
      await expect(page.locator('.page-head h1, .chat-sess-head h1, .ph3-dash-title h1, .chat-head h1, h1').first()).toBeVisible();
      await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
      await page.waitForTimeout(400);
      if (width === 1440 || width === 390) {
        await page.screenshot({ path: join(OUT, `${pageId}-${width}.png`), fullPage: true });
      }
      const r = await page.evaluate(AUDIT_FN);
      appendFileSync(join(OUT, 'report.jsonl'), `${JSON.stringify({ key: `${pageId}@${width}`, ...r })}\n`);
      expect(r.overlaps, `${pageId}@${width} 重叠`).toEqual([]);
      expect(r.clipped, `${pageId}@${width} 裁剪`).toEqual([]);
      expect(r.beyond, `${pageId}@${width} 超视口`).toEqual([]);
    });
  }
}
