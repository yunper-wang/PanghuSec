import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { installAllMocks } from './mock-all.mjs';

/**
 * 真正全量深扫（2026-12-30 长官：设置里的都没修，你咋查的）。
 * 分母：21 页 + 设置 12 分区 + 各页子页签，逐个打开截图，
 * 查：卡片左/右边缘文字裁剪（贴边 <8px）、横向超视口、文本裁剪。
 * 抽屉/弹窗：每页点第一个「新建」类按钮打开后同查（能开的计入分母）。
 */
const OUT = fileURLToPath(new URL('../../../../panghusec-ui-redesign/layout/deep-sweep/', import.meta.url));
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
export const ROUTES = [
  ...PAGES,
  ...SETTINGS.map(s => `settings?section=${s}`),
  ...TABS
];

const AUDIT = () => {
  const vw = innerWidth;
  const bad = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6 || r.right < 0 || r.x > vw) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    const directText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    const interactive = /^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
    if (!directText && !interactive) continue;
    const text = (el.textContent || el.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    // 横向超视口（滚动容器内除外）
    let inScroll = false;
    for (let n = el.parentElement; n; n = n.parentElement) {
      const o = getComputedStyle(n).overflowX;
      if (o === 'auto' || o === 'scroll') { inScroll = true; break; }
    }
    if (!inScroll && (r.x < -1 || r.right > vw + 1)) {
      bad.push(`超视口「${text}」x=${Math.round(r.x)} right=${Math.round(r.right)} vw=${vw}`);
    }
    // 卡片边缘裁剪：文本/控件贴卡片左右边 <8px（表格/工具栏/表头除外）
    const card = el.closest('.card');
    if (card && directText && !el.closest('table, .toolbar, .card-head, .dt-wrap, .rp-filter-band, .tabs, [role="tablist"]')) {
      const cr = card.getBoundingClientRect();
      const pl = parseFloat(cs.paddingLeft) || 0;
      const pr = parseFloat(cs.paddingRight) || 0;
      if (cr.width > 200 && r.x + pl - cr.x < 8 && r.x >= cr.x - 1) {
        bad.push(`卡左贴边「${text}」距卡左=${Math.round(r.x - cr.x)}px`);
      }
      if (cr.width > 200 && cr.right - (r.right - pr) < 8 && r.right <= cr.right + 1
        && !interactive) {
        bad.push(`卡右贴边「${text}」距卡右=${Math.round(cr.right - r.right)}px`);
      }
    }
  }
  return [...new Set(bad)].slice(0, 12);
};

test('全量深扫：21页+设置12分区+子页签 边缘裁剪/超视口', async ({ page }) => {
  test.setTimeout(600000);
  const report = [];
  for (const route of ROUTES) {
    await installAllMocks(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`./#/${route}`);
    await page.waitForTimeout(450);
    const bad = await page.evaluate(AUDIT);
    const name = route.replace(/[/?=&]/g, '_');
    await page.screenshot({ path: join(OUT, `${name}.png`) });
    report.push({ route, bad });
    if (bad.length) console.log(route, bad);
  }
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  const failed = report.filter(r => r.bad.length);
  expect(failed, JSON.stringify(failed, null, 2)).toEqual([]);
});

test('抽屉/弹窗打开态：各页新建按钮逐个打开排查', async ({ page }) => {
  test.setTimeout(600000);
  const report = [];
  for (const route of PAGES) {
    await installAllMocks(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`./#/${route}`);
    await page.waitForTimeout(450);
    const btn = page.locator('main').getByRole('button', { name: /新建|添加|导入|创建/ }).first();
    if (!(await btn.count()) || !(await btn.isVisible().catch(() => false))) {
      report.push({ route, opened: false, bad: [] });
      continue;
    }
    await btn.click().catch(() => {});
    await page.waitForTimeout(500);
    const opened = await page.locator('.drawer, .modal, [role="dialog"]').first()
      .isVisible().catch(() => false);
    const bad = opened ? await page.evaluate(AUDIT) : [];
    await page.screenshot({ path: join(OUT, `drawer-${route}.png`) });
    report.push({ route, opened, bad });
    await page.keyboard.press('Escape').catch(() => {});
  }
  writeFileSync(join(OUT, 'drawer-report.json'), JSON.stringify(report, null, 2));
  console.log('drawer denominator', report.length,
    'opened', report.filter(r => r.opened).length);
  const failed = report.filter(r => r.bad.length);
  expect(failed, JSON.stringify(failed, null, 2)).toEqual([]);
});
