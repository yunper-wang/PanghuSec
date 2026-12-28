import { expect, test } from '@playwright/test';
import { installAllMocks } from './mock-all.mjs';

/** v24 总览对齐：卡片标题与顺序逐项对齐小样 dashboard-design-v24。 */
test('总览卡片对齐 v24 顺序与标题', async ({ page }) => {
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', err => errors.push(err.message));
  await installAllMocks(page);
  await page.goto('./#/dashboard');
  await expect(page.getByRole('heading', { name: '态势总览', exact: true })).toBeVisible();
  await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
  const titles = await page.locator('.ph-panel-head h2').allTextContents();
  expect(titles.slice(0, 7)).toEqual([
    '安全态势与事件趋势', '攻击路径 Attack Path',
    'MITRE ATT&CK 战术分布', '优先处置队列',
    '高风险资产 Top 5', '漏洞处置流向', '系统状态'
  ]);
  const kpis = await page.locator('.ph-kpi-lab > span').allTextContents();
  expect(kpis).toEqual(['未修复漏洞', '活跃事件', '受管资产', '平均修复 MTTR']);
  // 无接口卡片诚实空状态，不造假
  await expect(page.getByText('暂无攻击路径数据')).toBeVisible();
  await expect(page.getByText('暂无 MITRE 战术数据')).toBeVisible();
  expect(page.__unmocked).toEqual([]);
  expect(errors).toEqual([]);
  await page.waitForTimeout(600);
  if (process.env.V24_SHOT) {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await page.waitForTimeout(700);
    await page.screenshot({ path: process.env.V24_SHOT });
  }
});
