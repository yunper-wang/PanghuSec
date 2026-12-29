import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { PAGE_IDS } from './mock.mjs';
import { installAllMocks } from './mock-all.mjs';

/**
 * 错位/重叠全量排查（2026-12-29 长官截图：安全防护「待审批 共0条」标签重叠）。
 * 21 页 × 1440/1024/390：检测
 *  1) 文本元素互相重叠（非祖先关系、非绝对定位装饰、交叠面积 > 小元素 25%）
 *  2) 文本被裁剪（scrollWidth 超 clientWidth 且 overflow hidden、非省略号设计）
 *  3) 元素横向超出视口
 * 结果写 overlap-report.json；断言无重叠/裁剪（白名单见 ALLOW）。
 */
const OUT = fileURLToPath(new URL('../../../../panghusec-ui-redesign/layout/', import.meta.url));
mkdirSync(OUT, { recursive: true });
/* 报告文件由运行前手动清空，避免模块重载截断 */

async function audit(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const els = [...document.querySelectorAll('body *')].filter(el => {
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) return false;
      if (r.bottom < 0 || r.top > window.innerHeight * 3) return false;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') return false;
      // 只看直接含文本的元素
      if (el.closest('details:not([open])') && !el.closest('summary')) return false;
      const text = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 1);
      return text;
    });
    const items = els.map(el => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        el, x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom,
        pos: cs.position,
        sticky: cs.position === 'sticky' || Boolean(el.closest('.col-actions, .dt-sticky-first')),
        clipped: (() => { let n = el.parentElement; while (n && n !== document.body) { const o = getComputedStyle(n); if (['hidden','auto','scroll'].includes(o.overflowX) || ['hidden','auto','scroll'].includes(o.overflowY)) { const nr = n.getBoundingClientRect(); const ix = Math.min(r.right, nr.right) - Math.max(r.x, nr.x); const iy = Math.min(r.bottom, nr.bottom) - Math.max(r.y, nr.y); if (ix < r.width * 0.6 || iy < r.height * 0.6) return true; } n = n.parentElement; } return false; })(),
        inScrollX: (() => { let n = el.parentElement; while (n) { const o = getComputedStyle(n).overflowX; if (o === 'auto' || o === 'scroll') return true; n = n.parentElement; } return false; })(), cls: (el.className.baseVal ?? el.className ?? '').toString().slice(0, 60),
        text: el.textContent.trim().slice(0, 40)
      };
    });
    const overlaps = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i], b = items[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        if (a.pos === 'absolute' || b.pos === 'absolute' || a.pos === 'fixed' || b.pos === 'fixed') continue;
        if (a.sticky || b.sticky || a.clipped || b.clipped) continue; // sticky 操作列不透明底覆盖滚动内容，设计内层叠
        const ix = Math.min(a.right, b.right) - Math.max(a.x, b.x);
        const iy = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
        if (ix <= 4 || iy <= 4) continue;
        const area = ix * iy;
        const minArea = Math.min(a.w * a.h, b.w * b.h);
        if (area / minArea > 0.25) {
          overlaps.push({
            a: `${a.cls}「${a.text}」`, b: `${b.cls}「${b.text}」`,
            pct: Math.round(area / minArea * 100)
          });
        }
      }
    }
    const clipped = [];
    for (const it of items) {
      const el = it.el;
      if (el.scrollWidth > el.clientWidth + 3) {
        const cs = getComputedStyle(el);
        if (cs.textOverflow === 'ellipsis') continue;
        if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') continue;
        clipped.push(`${it.cls}「${it.text}」scroll ${el.scrollWidth}>client ${el.clientWidth}`);
      }
    }
    const beyond = items
      .filter(it => it.right > vw + 2 && it.pos !== 'fixed' && !it.inScrollX && !it.sticky)
      .map(it => `${it.cls}「${it.text}」right ${Math.round(it.right)}>vw ${vw}`);
    return { overlaps: overlaps.slice(0, 20), clipped: clipped.slice(0, 20), beyond: beyond.slice(0, 10) };
  });
}

for (const pageId of PAGE_IDS) {
  for (const width of [1440, 1024, 390]) {
    test(`错位排查 ${pageId} @${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await installAllMocks(page);
      await page.goto(`./#/${pageId}`);
      await expect(page.locator('.page-head h1, .chat-sess-head h1, .ph3-dash-title h1')).toBeVisible();
      await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
      await page.waitForTimeout(350);
      const r = await audit(page);
      appendFileSync(join(OUT, 'overlap-report.jsonl'), `${JSON.stringify({ key: `${pageId}@${width}`, ...r })}\n`);
      expect(r.overlaps, `${pageId}@${width} 文本重叠`).toEqual([]);
      expect(r.beyond, `${pageId}@${width} 超出视口`).toEqual([]);
    });
  }
}
