import { expect, test } from '@playwright/test';
import { installAllMocks } from './mock-all.mjs';

/**
 * v24 左侧轨回归：桌面轨只有 9 项（总览/对话/测评/资产/漏洞/任务/
 * 工作流 + 分隔线 + 能力/设置）+ spacer，几何逐项对小样 .rail 规格；
 * 乙版拆筐：测评/任务/能力/设置二级栏收纳其余 16 页（236px 挤开
 * 主内容），能力只留 6 核心；移动抽屉列全部 21 页。
 * 截图路径可由 V24FIX_SHOT 指定（默认 test-results/）。
 */
const SHOT = process.env.V24FIX_SHOT || 'test-results/v24fix-dashboard.png';
const RAIL_LABELS = ['总览', '对话', '测评', '资产', '漏洞', '任务', '工作流', '能力', '设置'];

test('v24 轨：9 项、几何对小样、无溢出，二级栏收纳其余页', async ({ page }) => {
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(e.message));
  await installAllMocks(page);
  await page.goto('./#/dashboard');
  await expect(page.locator('.rail-item.active')).toBeVisible();
  await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(350);

  const m = await page.evaluate(() => {
    const rail = document.querySelector('.ph24-rail');
    const items = [...document.querySelectorAll('.rail-nav .rail-item')];
    const cs = getComputedStyle(rail);
    const first = items[0];
    const fcs = getComputedStyle(first);
    const svg = first.querySelector('svg');
    const sep = document.querySelector('.rail-sep');
    const spacer = document.querySelector('.rail-spacer');
    const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
    return {
      rail: rect(rail),
      railPadding: cs.padding, railBg: cs.backgroundColor, railGap: cs.gap,
      labels: items.map(i => i.querySelector('.rail-label')?.textContent),
      item: rect(first),
      itemPadding: fcs.padding, itemGap: fcs.gap, itemRadius: fcs.borderRadius,
      itemFont: `${fcs.fontSize}/${fcs.fontWeight}`, itemColor: fcs.color,
      activeBg: getComputedStyle(document.querySelector('.rail-item.active')).backgroundColor,
      activeColor: getComputedStyle(document.querySelector('.rail-item.active')).color,
      svg: { w: svg.getAttribute('width'), h: svg.getAttribute('height'), sw: svg.getAttribute('stroke-width') },
      sepCount: document.querySelectorAll('.rail-sep').length,
      sep: sep ? { h: rect(sep).h, margin: getComputedStyle(sep).margin } : null,
      sepIndex: [...document.querySelector('.rail-nav').children]
        .findIndex(el => el.classList.contains('rail-sep')),
      spacerH: spacer ? rect(spacer).h : 0,
      lastItemBottom: rect(items[items.length - 1]).y + rect(items[items.length - 1]).h,
      docOverflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth)
    };
  });
  console.log('RAIL_MEASURE', JSON.stringify(m));
  expect(m.labels).toEqual(RAIL_LABELS);
  expect(m.rail.w).toBe(80);
  expect(m.railPadding).toBe('18px 10px');
  expect(m.itemPadding).toBe('12px 0px 10px'); // 布局重构 v2 呼吸感左轨项距
  expect(m.itemGap).toBe('6px');
  expect(m.itemRadius).toBe('12px');
  expect(m.itemFont).toBe('11.5px/600'); // 首项为选中态
  expect(m.svg).toEqual({ w: '21', h: '21', sw: '1.7' });
  expect(m.activeBg).toBe('rgb(239, 244, 255)'); // #eff4ff
  expect(m.activeColor).toBe('rgb(23, 92, 211)'); // #175cd3
  expect(m.sepCount).toBe(1);
  expect(m.sep.h).toBe(1);
  expect(m.sep.margin).toBe('12px 14px'); // v2 呼吸感
  expect(m.sepIndex).toBe(7); // 7 项之后
  expect(m.spacerH).toBeGreaterThan(0);
  expect(m.docOverflow).toBe(0);
  await page.screenshot({ path: SHOT });

  // 乙版：能力二级栏 6 核心；测评 3（深度测评/WebShell/C2）；
  // 任务 3（任务/项目/文件）；设置 4；合计 5 直达 + 16 = 21
  await page.getByRole('button', { name: /能力，共 6 页/ }).click();
  const flyout = page.locator('.rail-secondary');
  await expect(flyout).toBeVisible();
  await expect(flyout.locator('.rail-secondary-item')).toHaveCount(6);
  await page.screenshot({ path: SHOT.replace(/dashboard\.png$/, 'dashboard-capability-secondary.png') });
  await page.getByRole('button', { name: /测评，共 3 页/ }).click();
  await expect(flyout.locator('.rail-secondary-item')).toHaveCount(3);
  await flyout.getByRole('button', { name: 'WebShell 管理' }).click();
  await expect(page).toHaveURL(/#\/webshell/);
  await expect(page.locator('.rail-item.active .rail-label')).toHaveText('测评');
  await page.getByRole('button', { name: /任务，共 3 页/ }).click();
  await expect(flyout.locator('.rail-secondary-item')).toHaveCount(3);
  await flyout.getByRole('button', { name: '文件管理' }).click();
  await expect(page).toHaveURL(/#\/chat-files/);
  await expect(page.locator('.rail-item.active .rail-label')).toHaveText('任务');

  await page.getByRole('button', { name: /设置，共 4 页/ }).click();
  await expect(page.locator('.rail-secondary .rail-secondary-item')).toHaveCount(4);
  await page.locator('.rail-secondary').getByRole('button', { name: '系统设置' }).click();
  await expect(page).toHaveURL(/#\/settings/);
  await expect(page.locator('.rail-item.active .rail-label')).toHaveText('设置');
  expect(errors).toEqual([]);
  expect(page.__unmocked).toEqual([]);
});

test('v24 移动抽屉：全部 21 页全名、无溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installAllMocks(page);
  await page.goto('./#/dashboard');
  await expect(page.locator('.page-head h1, .ph3-dash-title h1')).toBeVisible();
  await page.getByRole('button', { name: '打开导航' }).click();
  const drawer = page.locator('.drawer-nav');
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('.drawer-item')).toHaveCount(21);
  await expect(page.locator('.rail-nav')).toBeHidden();
  const overflow = await page.evaluate(() =>
    Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
  expect(overflow).toBe(0);
  await page.screenshot({ path: SHOT.replace(/dashboard\.png$/, 'dashboard-mobile-drawer.png') });
});
