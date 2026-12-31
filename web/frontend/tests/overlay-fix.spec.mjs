import { expect, test } from '@playwright/test';
import { installAllMocks } from './mock-all.mjs';

/**
 * 交互遮挡 12 项回归（OVERLAY-AUDIT）：二级栏在流展开不浮盖、计数齐全、
 * 顶栏/表格菜单视口钳制、批量条内嵌、Toast 位置、命令面板单层、
 * 移动抽屉计数。截图目录由 OVERLAY_SHOT_DIR 指定（默认 test-results/）。
 */
const SHOT = process.env.OVERLAY_SHOT_DIR || 'test-results/overlay-fix';

async function gotoReady(page, hash = 'dashboard') {
  await page.goto(`./#/${hash}`);
  await expect(page.locator('.topbar-brand')).toBeVisible();
  await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
}

test('#1 二级栏在流展开挤开主内容：计数/双高亮/再点收起', async ({ page }) => {
  await installAllMocks(page);
  await gotoReady(page);
  const mainBefore = await page.locator('.app-content').boundingBox();
  const capBtn = page.getByRole('button', { name: /能力，共 6 页/ });
  await expect(capBtn.locator('.rail-count')).toHaveText('6');
  await expect(page.getByRole('button', { name: /设置，共 4 页/ })
    .locator('.rail-count')).toHaveText('4');
  await capBtn.click();
  const sub = page.locator('.rail-secondary');
  await expect(sub).toBeVisible();
  await expect(sub.locator('h2')).toContainText('能力');
  await expect(sub.locator('.rail-secondary-total')).toHaveText('共 6 项');
  await expect(sub.locator('.rail-secondary-count')).toHaveText(['6']);
  await expect(sub.locator('.rail-secondary-item')).toHaveCount(6);
  const geo = await page.evaluate(() => {
    const s = document.querySelector('.rail-secondary').getBoundingClientRect();
    const m = document.querySelector('.app-content').getBoundingClientRect();
    return {
      subW: s.width, subRight: s.right, mainLeft: m.left,
      position: getComputedStyle(document.querySelector('.rail-secondary')).position,
      overlap: Math.max(0, s.right - m.left)
    };
  });
  expect(geo.subW).toBe(236);
  expect(geo.position).toBe('static'); // 在流，非浮层
  expect(geo.overlap).toBeLessThanOrEqual(1);
  const mainAfter = await page.locator('.app-content').boundingBox();
  expect(mainAfter.x - mainBefore.x).toBeGreaterThanOrEqual(235);
  await page.screenshot({ path: `${SHOT}/desktop-capability-secondary.png` });

  // 点子项：父+子双高亮，二级栏保持展开
  await sub.getByRole('button', { name: '技能' }).click();
  await expect(page).toHaveURL(/#\/skills/);
  await expect(page.locator('.rail-item.active .rail-label')).toHaveText('能力');
  await expect(sub.locator('.rail-secondary-item.active')).toContainText('技能');
  // 再点左轨收起
  await page.getByRole('button', { name: /能力，共 6 页，收起/ }).click();
  await expect(sub).toHaveCount(0);

  // 乙版拆筐：WebShell/C2 归测评（3 项），项目/文件归任务（3 项）
  await page.getByRole('button', { name: /测评，共 3 页/ }).click();
  await expect(sub.locator('.rail-secondary-item')).toHaveCount(3);
  await sub.getByRole('button', { name: 'WebShell 管理' }).click();
  await expect(page).toHaveURL(/#\/webshell/);
  await expect(page.locator('.rail-item.active .rail-label')).toHaveText('测评');
  await page.getByRole('button', { name: /任务，共 3 页/ }).click();
  await expect(sub.locator('.rail-secondary-item')).toHaveCount(3);
  await sub.getByRole('button', { name: '项目管理' }).click();
  await expect(page).toHaveURL(/#\/projects/);
  await expect(page.locator('.rail-item.active .rail-label')).toHaveText('任务');
  await page.getByRole('button', { name: /任务，共 3 页，收起/ }).click();
  await expect(sub).toHaveCount(0);

  // 设置二级栏 4 项
  await page.getByRole('button', { name: /设置，共 4 页/ }).click();
  await expect(sub.locator('.rail-secondary-item')).toHaveCount(4);
  await expect(sub.locator('.rail-secondary-count')).toHaveText(['3', '1']);
  await page.screenshot({ path: `${SHOT}/desktop-settings-secondary.png` });
  // Esc 收起并回焦
  await page.keyboard.press('Escape');
  await expect(sub).toHaveCount(0);
  expect(page.__unmocked).toEqual([]);
});

test('#1 矮屏二级栏滚动渐隐 + #8 命令面板单层关二级栏/菜单', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await installAllMocks(page);
  await gotoReady(page);
  await page.getByRole('button', { name: /能力，共 6 页/ }).click();
  const scroll = page.locator('.rail-secondary-scroll');
  await expect(scroll).toBeVisible();
  const m = await scroll.evaluate(el => ({
    scrollable: el.scrollHeight > el.clientHeight,
    mask: getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage
  }));
  expect(m.scrollable).toBe(true);
  expect(m.mask).toContain('linear-gradient');
  await page.screenshot({ path: `${SHOT}/short-capability-secondary.png` });
  // 打开通知菜单后再开命令面板：菜单与二级栏都应关闭（单层）
  await page.getByRole('button', { name: /^通知/ }).click();
  await expect(page.locator('.notification-menu')).toBeVisible();
  await expect(page.locator('.notification-head')).toContainText(/共 \d+ 条 · 未读 \d+ 条/);
  await page.keyboard.press('Control+k');
  await expect(page.locator('.palette-item').first()).toBeVisible();
  await expect(page.locator('.notification-menu')).toHaveCount(0);
  await expect(page.locator('.rail-secondary')).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('#1 <1100px 二级栏覆盖式 + scrim + 关闭钮', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await installAllMocks(page);
  await gotoReady(page);
  await page.getByRole('button', { name: /设置，共 4 页/ }).click();
  await expect(page.locator('.secondary-scrim')).toBeVisible();
  const pos = await page.locator('.rail-secondary').evaluate(el =>
    getComputedStyle(el).position);
  expect(pos).toBe('fixed');
  await page.screenshot({ path: `${SHOT}/narrow-settings-overlay.png` });
  await page.getByRole('button', { name: '关闭设置二级栏' }).click();
  await expect(page.locator('.rail-secondary')).toHaveCount(0);
  await expect(page.locator('.secondary-scrim')).toHaveCount(0);
});

test('#2/#3/#4/#5 菜单钳制、列计数、批量条内嵌、Toast 左下避抽屉按钮', async ({ page }) => {
  await installAllMocks(page);
  await gotoReady(page, 'vulnerabilities');
  // 列按钮显示已选数，菜单在视口内
  const colBtn = page.getByRole('button', { name: /^列设置 · \d+\/\d+$/ }).first();
  await expect(colBtn).toBeVisible();
  await colBtn.click();
  const dtMenu = page.locator('.dt-menu');
  await expect(dtMenu).toBeVisible();
  const box = await dtMenu.boundingBox();
  const vp = page.viewportSize();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
  await page.screenshot({ path: `${SHOT}/desktop-table-columns-menu.png` });
  await page.keyboard.press('Escape');
  // 批量条内嵌：C2 任务表勾选一行，批量条 static 且不盖分页
  await gotoReady(page, 'c2?tab=tasks');
  const check = page.locator('tbody .dt-check').first();
  await expect(check).toBeVisible();
  await check.check();
  const bulk = page.locator('.dt-bulk-inline');
  await expect(bulk).toBeVisible();
  const bulkPos = await bulk.evaluate(el => getComputedStyle(el).position);
  expect(bulkPos).toBe('static');
  const bulkBox = await bulk.boundingBox();
  const pager = page.locator('.dt-pagination');
  if (await pager.count()) {
    const pagerBox = await pager.boundingBox();
    expect(bulkBox.y + bulkBox.height).toBeLessThanOrEqual(pagerBox.y + 1);
  }
  await page.screenshot({ path: `${SHOT}/desktop-bulk-inline.png` });
  // Toast 桌面左下（不盖右下抽屉主按钮）
  const toastPos = await page.locator('.toast-stack').evaluate(el => {
    const cs = getComputedStyle(el);
    return { bottom: cs.bottom, left: cs.left, top: cs.top };
  });
  expect(toastPos.bottom).toBe('16px');
  expect(toastPos.left).toBe('96px');
  // 顶栏用户菜单钳制在视口内
  await page.getByRole('button', { name: /用户菜单/ }).click();
  const userMenu = page.locator('.user-menu');
  await expect(userMenu).toBeVisible();
  const ub = await userMenu.boundingBox();
  expect(ub.x + ub.width).toBeLessThanOrEqual(vp.width);
  await page.keyboard.press('Escape');
});

test('#10/#2/#5 移动抽屉分组计数、通知钳制、Toast 安全区', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installAllMocks(page);
  await gotoReady(page);
  await page.getByRole('button', { name: '打开导航' }).click();
  const drawer = page.locator('.drawer-nav');
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('.drawer-item')).toHaveCount(21);
  const counts = await drawer.locator('.drawer-group-count').allTextContents();
  expect(counts.reduce((n, c) => n + Number(c), 0)).toBe(21);
  const mask = await drawer.evaluate(el =>
    getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage);
  expect(mask).toContain('linear-gradient');
  await page.screenshot({ path: `${SHOT}/mobile-drawer-counts.png` });
  await page.keyboard.press('Escape');
  // 通知菜单不溢出视口
  await page.getByRole('button', { name: /^通知/ }).click();
  const menu = page.locator('.notification-menu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('.notification-head')).toContainText(/共 \d+ 条 · 未读 \d+ 条/);
  const box = await menu.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: `${SHOT}/mobile-notification.png` });
  await page.keyboard.press('Escape');
  const toastTop = await page.locator('.toast-stack').evaluate(el =>
    getComputedStyle(el).top);
  expect(toastTop).toBe('72px');
  const overflow = await page.evaluate(() =>
    Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
  expect(overflow).toBe(0);
});

test('#6/#7 Confirm 危险红+取消默认焦点、sheet 头尾 sticky', async ({ page }) => {
  await installAllMocks(page);
  await gotoReady(page, 'projects');
  const row = page.locator('tr', { hasText: '示例项目' }).first();
  await row.getByRole('button', { name: '删除', exact: true }).click();
  const modal = page.locator('.modal');
  await expect(modal).toBeVisible();
  const danger = modal.locator('.confirm-danger-btn');
  await expect(danger).toBeVisible();
  const bg = await danger.evaluate(el => getComputedStyle(el).backgroundColor);
  expect(bg).not.toBe('rgba(0, 0, 0, 0)');
  // 取消为默认焦点（防误触）
  await expect(modal.getByRole('button', { name: '取消' })).toBeFocused();
  const sticky = await modal.evaluate(el => ({
    head: getComputedStyle(el.querySelector('.sheet-head')).position,
    foot: getComputedStyle(el.querySelector('.sheet-foot')).position
  }));
  expect(sticky).toEqual({ head: 'sticky', foot: 'sticky' });
  await page.screenshot({ path: `${SHOT}/desktop-confirm-danger.png` });
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
});
