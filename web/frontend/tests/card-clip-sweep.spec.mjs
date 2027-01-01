import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { installAllMocks } from './mock-all.mjs';

/**
 * 卡片裁剪全量复核（2026-12-31 长官截图：总览 KPI 环图与文字被右边缘切掉）。
 * 旧 deep-sweep 只查 .card 且要求元素 right 在卡内，.ph-kpi 不是 .card、
 * 溢出到卡外的元素反而被排除——本扫补齐：
 *  分母 = 21 页 + 设置 12 分区 + 子页签 24 = 57 路由 × 1440/1024/390。
 *  卡片类 = .card/.ph-kpi/.ph-panel/.hitl-card/.pgb-flex-card/.settings-nav-card。
 *  断言：卡内可见文本/控件/图表不得越出卡片左右边缘（>2px），
 *  也不得被自身 overflow:hidden 裁剪（省略号设计除外）；
 *  表格横滚区、菜单/弹窗/抽屉等浮层不计（各自有专项扫）。
 */
const OUT = fileURLToPath(new URL('../../../../panghusec-ui-redesign/layout/card-clip-sweep/', import.meta.url));
mkdirSync(OUT, { recursive: true });

const PAGES = ['dashboard', 'chat', 'deep-assessments', 'security', 'projects',
  'assets', 'vulnerabilities', 'tasks', 'workflows', 'webshell', 'c2',
  'chat-files', 'plugin-hub', 'mcp', 'knowledge', 'skills', 'agents',
  'roles-management', 'platform-rbac', 'settings', 'api-docs'];
const SETTINGS = ['basic', 'models', 'web-search', 'operations', 'backup',
  'knowledge', 'token-usage', 'storage', 'update', 'audit', 'alerts', 'appearance'];
const TABS = [
  ...['overview', 'library', 'collection', 'asm'].map(t => `assets?tab=${t}`),
  ...['listeners', 'sessions', 'tasks', 'payloads', 'events', 'profiles'].map(t => `c2?tab=${t}`),
  ...['catalog', 'missions'].map(t => `agents?tab=${t}`),
  ...['management', 'logs'].map(t => `knowledge?tab=${t}`),
  ...['monitor', 'management', 'evidence'].map(t => `mcp?tab=${t}`),
  ...['roles', 'users', 'assignments'].map(t => `platform-rbac?tab=${t}`),
  ...['installed', 'market'].map(t => `plugin-hub?tab=${t}`),
  ...['hitl', 'tool-guard'].map(t => `security?tab=${t}`)
];
const ROUTES = [...PAGES, ...SETTINGS.map(s => `settings?section=${s}`), ...TABS];
const CARD_SEL = '.card, .ph-kpi, .ph-panel, .hitl-card, .pgb-flex-card, .settings-nav-card';

const AUDIT = (cardSel) => {
  const bad = [];
  const skipCls = /(badge|count|dot|sr-only|visually-hidden|skip-link|tooltip|menu|popover|drawer|modal)/i;
  for (const card of document.querySelectorAll(cardSel)) {
    const cr = card.getBoundingClientRect();
    if (cr.width < 80 || cr.height < 30) continue;
    const ccs = getComputedStyle(card);
    if (ccs.display === 'none' || ccs.visibility === 'hidden') continue;
    for (const el of card.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
      if (el.closest('[aria-hidden="true"], details:not([open])')) continue;
      const cls = (el.className.baseVal ?? el.className ?? '').toString();
      if (skipCls.test(cls)) continue;
      // 表格/横滚区内部横向滚动是设计，不算卡片裁剪
      if (el.closest('table, .dt-wrap')) continue;
      let inScrollX = false;
      for (let n = el.parentElement; n && n !== card; n = n.parentElement) {
        const o = getComputedStyle(n).overflowX;
        if (o === 'auto' || o === 'scroll') { inScrollX = true; break; }
      }
      if (inScrollX) continue;
      const directText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      const interactive = /^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
      const media = /^(CANVAS|SVG|IMG)$/.test(el.tagName);
      if (!directText && !interactive && !media) continue;
      const text = (el.textContent || el.placeholder || el.getAttribute('aria-label') || '')
        .trim().replace(/\s+/g, ' ').slice(0, 28);
      if (r.x < cr.x - 2 || r.right > cr.right + 2) {
        bad.push(`越卡边 ${cls.slice(0, 40)}「${text}」x=${Math.round(r.x)} right=${Math.round(r.right)} 卡=${Math.round(cr.x)}..${Math.round(cr.right)}`);
      }
      if (directText && !interactive && cs.textOverflow !== 'ellipsis'
        && cs.overflowX === 'hidden' && el.scrollWidth > el.clientWidth + 3) {
        bad.push(`文本裁剪 ${cls.slice(0, 40)}「${text}」scrollW=${el.scrollWidth} clientW=${el.clientWidth}`);
      }
    }
  }
  return [...new Set(bad)].slice(0, 15);
};

test('卡片裁剪全量复核：57路由 × 1440/1024/390', async ({ page }) => {
  test.setTimeout(900000);
  const report = [];
  for (const width of [1440, 1024, 390]) {
    for (const route of ROUTES) {
      await installAllMocks(page);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await page.goto(`./#/${route}`);
      await expect(page.locator('h1').first()).toBeVisible({ timeout: 15000 });
      await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
      await page.waitForTimeout(400);
      const bad = await page.evaluate(AUDIT, CARD_SEL);
      if (route === 'dashboard') {
        await page.screenshot({ path: join(OUT, `dashboard-${width}.png`) });
      }
      report.push({ route, width, bad });
      if (bad.length) console.log(`${route} @${width}`, bad);
    }
  }
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  const failed = report.filter(r => r.bad.length);
  expect(failed, JSON.stringify(failed, null, 2)).toEqual([]);
});

test('总览 KPI 环图与说明完整在卡内 @1440/1280/1024/390', async ({ page }) => {
  for (const width of [1440, 1280, 1024, 390]) {
    await installAllMocks(page);
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('./#/dashboard');
    await expect(page.locator('.ph-kpi')).toHaveCount(4, { timeout: 15000 });
    await page.waitForTimeout(600);
    const rows = await page.evaluate(() => [...document.querySelectorAll('.ph-kpi')].map(card => {
      const cr = card.getBoundingClientRect();
      const parts = [...card.querySelectorAll('.ph-kpi-ringwrap, .ph-kpi-cap, .ph-chart-micro, .ph-dots, .ph-kpi-sub')]
        .map(el => {
          const r = el.getBoundingClientRect();
          return { cls: el.className.toString(), x: r.x, right: r.right, w: r.width };
        });
      return { label: card.querySelector('.ph-kpi-lab')?.textContent?.trim(), cr, parts };
    }));
    expect(rows.length, `@${width}`).toBe(4);
    for (const row of rows) {
      for (const p of row.parts) {
        expect(p.x, `${row.label} ${p.cls} 左 @${width}`).toBeGreaterThanOrEqual(row.cr.x + 8);
        expect(p.right, `${row.label} ${p.cls} 右 @${width}`).toBeLessThanOrEqual(row.cr.right - 8);
      }
    }
    await page.screenshot({ path: join(OUT, `kpi-${width}.png`) });
  }
});
