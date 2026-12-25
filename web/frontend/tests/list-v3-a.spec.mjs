import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { installAllMocks } from './mock-all.mjs';

/**
 * 分区 A（L01–L16，含漏洞样板 L12）v3 列表模式截图 + 契约 E2E。
 * LIST_PHASE=before 拍改前；默认 after 拍改后并断言计数/页签存在。
 * 产物：workspace/panghusec-assets/list-v3/Lxx-{before,after}.png
 */
const DIR = fileURLToPath(new URL('../../../../panghusec-assets/list-v3/', import.meta.url));
const PHASE = process.env.LIST_PHASE === 'before' ? 'before' : 'after';

export const SURFACES_A = [
  { id: 'L01', hash: 'deep-assessments' },
  { id: 'L02', hash: 'security?tab=hitl', scrollText: '待审批' },
  { id: 'L03', hash: 'security?tab=hitl', scrollText: '免审批工具白名单' },
  { id: 'L04', hash: 'security?tab=hitl', scrollText: '审核日志' },
  { id: 'L05', hash: 'security?tab=tool-guard' },
  { id: 'L06', hash: 'projects' },
  { id: 'L07', hash: 'assets?tab=library' },
  { id: 'L08', hash: 'assets?tab=collection' },
  { id: 'L09', hash: 'assets?tab=asm&section=resources' },
  { id: 'L10', hash: 'assets?tab=asm&section=tasks' },
  { id: 'L11', hash: 'assets?tab=asm&section=continuations' },
  { id: 'L12', hash: 'vulnerabilities' },
  { id: 'L13', hash: 'tasks?tab=queues' },
  { id: 'L14', hash: 'tasks?tab=live' },
  { id: 'L15', hash: 'workflows?tab=list' },
  { id: 'L16', hash: 'workflows?tab=runs' }
];

async function gotoSurface(page, surface) {
  await page.goto(`./#/${surface.hash}`);
  await expect(page.locator('.nav-item.active:visible, .rail-domain.active:visible').first())
    .toBeVisible();
  await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(450);
  if (surface.scrollText) {
    const loc = page.getByText(surface.scrollText, { exact: false }).first();
    if (await loc.count()) {
      await loc.scrollIntoViewIfNeeded().catch(() => {});
      await page.waitForTimeout(250);
    }
  }
}

test.beforeAll(async () => { await mkdir(DIR, { recursive: true }); });

test(`分区A逐面截图（${PHASE}）`, async ({ page }) => {
  await installAllMocks(page);
  for (const surface of SURFACES_A) {
    await gotoSurface(page, surface);
    if (PHASE === 'after') {
      // 每面至少一处真实结果计数（共享组件 data-list-count）
      await expect(page.locator('[data-list-count]').first(),
        `${surface.id} 应有结果计数`).toBeVisible();
      const overflow = await page.evaluate(() =>
        Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
      expect(overflow, `${surface.id} 不应横向溢出`).toBe(0);
    }
    await page.screenshot({ path: join(DIR, `${surface.id}-${PHASE}.png`) });
  }
  expect(page.__unmocked, '不应有未 mock 请求').toEqual([]);
});

test('分区A URL筛选契约：深链接还原+chips清除+非法值回落', async ({ page }) => {
  test.skip(PHASE === 'before', '改前不跑契约断言');
  await installAllMocks(page);

  // 项目：status=archived 深链接 → 视图页签激活 + chip；清 chip 回默认进行中
  await page.goto('./#/projects?status=archived&q=不存在的项目xyz');
  await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
  await expect(page.getByRole('tab', { name: '已归档' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-list-chip="status"]')).toBeVisible();
  await page.locator('[data-list-chip="q"] button').click();
  await expect(page).toHaveURL(/#\/projects\?status=archived$/);
  await page.reload();
  await expect(page.getByRole('tab', { name: '已归档' })).toHaveAttribute('aria-selected', 'true');

  // 非法枚举回落默认，不崩页
  await page.goto('./#/projects?status=__bogus__&page=-3');
  await expect(page.getByRole('tab', { name: '进行中' })).toHaveAttribute('aria-selected', 'true');

  // 任务队列：状态视图 + 搜索进 URL
  await page.goto('./#/tasks?tab=queues&status=running');
  await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('[data-list-chip="status"]')).toBeVisible();

  // 工作流：启用视图
  await page.goto('./#/workflows?tab=list&status=enabled');
  await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('[data-list-chip="status"]')).toBeVisible();

  // 漏洞样板：非法 status 回落全部，sort 进 chip
  await page.goto('./#/vulnerabilities?status=__bogus__&sort=severity');
  await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
  await expect(page.getByRole('tab', { name: '全部' })).toHaveAttribute('aria-selected', 'true');

  expect(page.__unmocked).toEqual([]);
});
