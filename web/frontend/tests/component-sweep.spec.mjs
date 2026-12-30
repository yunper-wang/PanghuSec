import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { PAGE_IDS } from './mock.mjs';
import { installAllMocks } from './mock-all.mjs';

/**
 * 交互组件全量摸排（2026-12-30 长官：页面所有前端交互组件、按钮都摸排了吗，
 * 确定没有显示和布局问题吗）。
 * 逐页枚举全部按钮/链接/输入/下拉/开关/页签/菜单等交互元素，检查：
 *  1) 静态：尺寸过小、文字裁剪、超视口、无可访问名、交互元素互相重叠、
 *     禁用态无视觉区别
 *  2) hover：布局位移（尺寸/位置跳动）、hover 出现的浮层超视口
 *  3) focus：无焦点指示（outline/box-shadow 均无变化）
 *  4) 展开态：菜单/下拉/页签/新建抽屉打开后浮层超视口、内部元素裁剪/重叠
 * 21 页 × 1440/390。mock 数据。
 */
const OUT = fileURLToPath(new URL('../../../../panghusec-ui-redesign/layout/component-sweep/', import.meta.url));
mkdirSync(OUT, { recursive: true });

const INTERACTIVE = 'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="menuitem"], [role="option"]';

const AUDIT_STATIC = (sel) => {
  const vw = window.innerWidth;
  const els = [...document.querySelectorAll(sel)].filter(el => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false;
    if (el.closest('[aria-hidden="true"]')) return false;
    if (el.closest('details:not([open])') && !el.closest('summary')) return false;
    return true;
  });
  const name = el => (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || el.title || el.labels?.[0]?.innerText || document.getElementById(el.getAttribute('aria-labelledby') || '')?.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 30);
  const cls = el => (el.className.baseVal ?? el.className ?? '').toString().slice(0, 50);
  const inScrollX = el => { let n = el.parentElement; while (n) { const o = getComputedStyle(n).overflowX; if (o === 'auto' || o === 'scroll') return true; n = n.parentElement; } return false; };
  const clippedAway = el => { const r = el.getBoundingClientRect(); let n = el.parentElement; while (n && n !== document.body) { const o = getComputedStyle(n); if (['hidden', 'auto', 'scroll'].includes(o.overflowX) || ['hidden', 'auto', 'scroll'].includes(o.overflowY)) { const nr = n.getBoundingClientRect(); const ix = Math.min(r.right, nr.right) - Math.max(r.x, nr.x); const iy = Math.min(r.bottom, nr.bottom) - Math.max(r.y, nr.y); if (ix < r.width * 0.98 || iy < r.height * 0.98) return true; } n = n.parentElement; } return false; };
  const findings = [];
  const boxes = [];
  for (const el of els) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const tag = el.tagName.toLowerCase();
    const type = el.getAttribute('type') || '';
    const label = `${tag}${type ? `[${type}]` : ''}.${cls(el)}「${name(el)}」`;
    const away = clippedAway(el);
    boxes.push({ el, r, label, away });
    if (away) continue;
    // 尺寸：可点区域过小（原生 checkbox/radio 由 label 承接点击，豁免；隐藏文件输入豁免）
    const nativeCheck = tag === 'input' && ['checkbox', 'radio', 'file', 'hidden'].includes(type);
    if (!nativeCheck && (r.height < 24 || r.width < 24)) {
      findings.push(`尺寸过小 ${label} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    // 文字裁剪
    if (!['input', 'textarea', 'select'].includes(tag) && cs.textOverflow !== 'ellipsis') {
      if (el.scrollWidth > el.clientWidth + 3 && cs.overflowX === 'hidden') {
        findings.push(`文字横向裁剪 ${label} scrollW ${el.scrollWidth}>clientW ${el.clientWidth}`);
      }
      if (el.scrollHeight > el.clientHeight + 4 && cs.overflowY === 'hidden' && cs.maxHeight !== 'none') {
        findings.push(`文字纵向裁剪 ${label} scrollH ${el.scrollHeight}>clientH ${el.clientHeight}`);
      }
    }
    // 超视口
    if ((r.right > vw + 2 || r.x < -2) && !inScrollX(el)) {
      findings.push(`超视口 ${label} x ${Math.round(r.x)} right ${Math.round(r.right)} vw ${vw}`);
    }
    // 无可访问名
    if (!name(el) && !el.getAttribute('aria-labelledby')) {
      findings.push(`无可访问名 ${label}`);
    }
    // 禁用态无视觉区别：disabled 且 opacity=1 且 cursor 非 not-allowed/default 区分
    const disabled = el.disabled || el.getAttribute('aria-disabled') === 'true';
    if (disabled && Number(cs.opacity) > 0.85 && cs.cursor !== 'not-allowed') {
      findings.push(`禁用态不明显 ${label} opacity ${cs.opacity} cursor ${cs.cursor}`);
    }
  }
  // 交互元素互相重叠
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      if (a.away || b.away) continue;
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      // 展开的菜单/抽屉/弹窗浮盖下层内容是正常展开态，只查同一浮层内部重叠
      const overlayOf = el => el.closest('[role="menu"], .ui-menu, .dt-menu, .user-menu, .chat-sess-menu, .drawer, .modal, .palette, .overlay');
      const oa = overlayOf(a.el), ob = overlayOf(b.el);
      if ((oa || ob) && oa !== ob) continue;
      // sticky 首列/操作列不透明底覆盖横滚滑入的列，设计内层叠（同 overlap-sweep）
      const stickyOf = el => el.closest('.dt-sticky-first, .col-actions');
      if (stickyOf(a.el) || stickyOf(b.el)) continue;
      const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.x, b.r.x);
      const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.y, b.r.y);
      if (ix <= 3 || iy <= 3) continue;
      const pct = (ix * iy) / Math.min(a.r.width * a.r.height, b.r.width * b.r.height);
      if (pct > 0.10) findings.push(`交互重叠 ${a.label} × ${b.label} ${Math.round(pct * 100)}%`);
    }
  }
  return { count: els.length, findings: [...new Set(findings)] };
};

async function auditPage(page, key) {
  const r = await page.evaluate(AUDIT_STATIC, INTERACTIVE);
  appendFileSync(join(OUT, 'report.jsonl'), `${JSON.stringify({ key, ...r })}\n`);
  return r;
}

for (const pageId of PAGE_IDS) {
  for (const width of [1440, 390]) {
    test(`组件摸排 ${pageId} @${width}`, async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await installAllMocks(page);
      await page.goto(`./#/${pageId}`);
      await expect(page.locator('h1').first()).toBeVisible();
      await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
      await page.waitForTimeout(400);
      await page.addStyleTag({ content: '*{transition:none!important;animation:none!important}' });

      const all = [];
      const base = await auditPage(page, `${pageId}@${width}:static`);
      all.push(...base.findings.map(f => `[静态] ${f}`));
      await page.screenshot({ path: join(OUT, `${pageId}-${width}.png`), fullPage: false });

      // hover 位移：逐个可见按钮 hover 前后比对自身盒子
      const btns = page.locator('button:visible, a[href]:visible, [role="tab"]:visible');
      const nBtn = Math.min(await btns.count(), 60);
      for (let i = 0; i < nBtn; i++) {
        const b = btns.nth(i);
        try {
          const before = await b.boundingBox({ timeout: 1000 });
          if (!before || before.y > 1000) continue;
          await b.hover({ timeout: 600, force: true });
          await page.waitForTimeout(30);
          const after = await b.boundingBox({ timeout: 1000 });
          if (after && (Math.abs(after.width - before.width) > 2 || Math.abs(after.height - before.height) > 2)) {
            const t = (await b.innerText().catch(() => '')).trim().slice(0, 20);
            all.push(`[hover] 尺寸跳动「${t}」${Math.round(before.width)}x${Math.round(before.height)}→${Math.round(after.width)}x${Math.round(after.height)}`);
          }
        } catch { /* hover 不可达由静态重叠检查覆盖 */ }
      }
      await page.mouse.move(0, 0);

      // focus 指示：逐个聚焦检查 outline/box-shadow
      const focusFindings = await page.evaluate((sel) => {
        const out = [];
        const els = [...document.querySelectorAll(sel)].filter(el => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return r.width >= 2 && r.height >= 2 && cs.visibility !== 'hidden' && cs.display !== 'none'
            && !el.disabled && el.tabIndex >= 0 && !el.closest('[aria-hidden="true"]')
            && !(el.closest('details:not([open])') && !el.closest('summary'));
        }).slice(0, 80);
        for (const el of els) {
          const before = getComputedStyle(el);
          const anc = []; let n = el.parentElement;
          while (n && anc.length < 4) { anc.push(getComputedStyle(n).boxShadow); n = n.parentElement; }
          const bOut = `${before.outlineStyle}/${before.outlineWidth}/${before.boxShadow}/${before.borderColor}`;
          el.focus({ preventScroll: true });
          const after = getComputedStyle(el);
          const ancAfter = []; n = el.parentElement;
          while (n && ancAfter.length < 4) { ancAfter.push(getComputedStyle(n).boxShadow); n = n.parentElement; }
          const ancRing = ancAfter.some((v, i) => v !== anc[i] && v !== 'none');
          const aOut = `${after.outlineStyle}/${after.outlineWidth}/${after.boxShadow}/${after.borderColor}`;
          const ring = (after.outlineStyle !== 'none' && parseFloat(after.outlineWidth) > 0) || after.boxShadow !== 'none';
          if ((!ring && !ancRing) || (aOut === bOut && !ancRing && after.outlineStyle === 'none')) {
            const label = (el.getAttribute('aria-label') || el.innerText || el.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 24);
            out.push(`无焦点指示 ${el.tagName.toLowerCase()}.${(el.className.baseVal ?? el.className ?? '').toString().slice(0, 40)}「${label}」`);
          }
          el.blur();
        }
        return [...new Set(out)];
      }, INTERACTIVE);
      all.push(...focusFindings.map(f => `[focus] ${f}`));

      // 展开态：菜单触发器逐个打开审计
      const menus = page.locator('[aria-haspopup]:visible, .ui-menu-trigger:visible, .dt-menu-trigger:visible');
      const nMenu = Math.min(await menus.count(), 12);
      for (let i = 0; i < nMenu; i++) {
        try {
          await menus.nth(i).click({ timeout: 2000 });
          await page.waitForTimeout(250);
          const r = await auditPage(page, `${pageId}@${width}:menu${i}`);
          // 只报展开后新增的菜单相关问题（超视口/重叠/裁剪）
          const fresh = r.findings.filter(f => !base.findings.includes(f));
          all.push(...fresh.map(f => `[菜单${i}] ${f}`));
          if (i === 0) await page.screenshot({ path: join(OUT, `${pageId}-${width}-menu.png`) });
          await page.keyboard.press('Escape');
          await page.waitForTimeout(150);
        } catch { await page.keyboard.press('Escape').catch(() => {}); }
      }

      // 页签逐个切换审计
      const tabs = page.locator('[role="tab"]:visible');
      const nTab = Math.min(await tabs.count(), 8);
      for (let i = 1; i < nTab; i++) {
        try {
          await tabs.nth(i).click({ timeout: 2000 });
          await page.waitForTimeout(300);
          const r = await auditPage(page, `${pageId}@${width}:tab${i}`);
          all.push(...r.findings.map(f => `[页签${i}] ${f}`));
        } catch { /* ignore */ }
      }

      // 新建/添加抽屉打开审计（只打开不提交）
      const createBtn = page.locator('button:visible', { hasText: /^(＋|\+)?\s*(新建|添加|创建|导入)/ }).first();
      if (await createBtn.count()) {
        try {
          await createBtn.click({ timeout: 2000 });
          await page.waitForTimeout(400);
          const r = await auditPage(page, `${pageId}@${width}:drawer`);
          all.push(...r.findings.map(f => `[抽屉] ${f}`));
          await page.screenshot({ path: join(OUT, `${pageId}-${width}-drawer.png`) });
          await page.keyboard.press('Escape');
          await page.waitForTimeout(200);
        } catch { await page.keyboard.press('Escape').catch(() => {}); }
      }

      appendFileSync(join(OUT, 'report.jsonl'), `${JSON.stringify({ key: `${pageId}@${width}:ALL`, count: base.count, findings: [...new Set(all)] })}\n`);
      expect([...new Set(all)], `${pageId}@${width} 组件问题`).toEqual([]);
    });
  }
}
