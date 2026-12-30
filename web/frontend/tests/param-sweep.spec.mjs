import { expect, test } from '@playwright/test';
import { installAllMocks } from './mock-all.mjs';

/**
 * 低级 BUG 全量摸排回归（2026-12-30 长官截图）：
 * 对话筛选「未归属项目」曾传 project_unassigned=1，后端 bool 只认
 * true/false，整页 400「请求参数格式不正确」。前端须传 true，
 * 后端另有宽容解析兜底（Rust 单测 lenient_query_params）。
 */
test('对话未归属项目筛选传 project_unassigned=true 不报错', async ({ page }) => {
  const urls = [];
  page.on('request', req => {
    if (req.url().includes('/api/conversations')) urls.push(req.url());
  });
  await installAllMocks(page);
  await page.goto('./#/chat');
  await expect(page.locator('h1').first()).toBeVisible();
  await page.waitForTimeout(500);
  const sel = page.locator('.chat-sess-filter .select').first();
  await sel.selectOption('__unassigned__');
  await page.waitForTimeout(800);
  const hit = urls.filter(u => u.includes('project_unassigned'));
  expect(hit.length).toBeGreaterThan(0);
  for (const u of hit) expect(u).toContain('project_unassigned=true');
  await expect(page.getByText('加载失败')).toHaveCount(0);
});
