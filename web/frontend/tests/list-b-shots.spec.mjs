import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { installAllMocks } from './mock-all.mjs';

/** 分区 B 列表面改前/改后截图 + URL 契约 E2E（设计 §7/§8，L1=42 口径）。
 *  LIST_PHASE=before|after，默认 before；产物 workspace/panghusec-assets/list-v3/Lxx-<phase>.png
 *  after 阶段逐面断言结果计数存在、无横向溢出、无未 mock 请求。 */
const DIR = fileURLToPath(new URL('../../../../panghusec-assets/list-v3/', import.meta.url));
const PHASE = process.env.LIST_PHASE || 'before';

// 设计 §9 分区乙 24 面 + ResourcePage 三面（L18/L20/L23，设计第 2 步）
export const FACES_B = [
  ['L17', 'webshell'],
  ['L18', 'c2?tab=listeners'],
  ['L19', 'c2?tab=sessions'],
  ['L20', 'c2?tab=tasks'],
  ['L21', 'c2?tab=payloads', '本次构建产物'],
  ['L22', 'c2?tab=events'],
  ['L23', 'c2?tab=profiles'],
  ['L24', 'chat-files'],
  ['L25', 'plugin-hub?tab=installed'],
  ['L26', 'plugin-hub?tab=market'],
  ['L27', 'mcp?tab=monitor'],
  ['L28', 'mcp?tab=management'],
  ['L29', 'mcp?tab=management', '工具清单'],
  ['L30', 'mcp?tab=evidence'],
  ['L31', 'knowledge?tab=management'],
  ['L32', 'knowledge?tab=retrieval-logs'],
  ['L33', 'skills?tab=monitor'],
  ['L34', 'skills?tab=management'],
  ['L35', 'agents?tab=catalog'],
  ['L36', 'agents?tab=missions'],
  ['L37', 'roles-management'],
  ['L38', 'platform-rbac?tab=roles'],
  ['L39', 'platform-rbac?tab=users'],
  ['L40', 'platform-rbac?tab=assignments'],
  ['L41', 'settings?section=audit'],
  ['L42', 'api-docs']
];

async function gotoFace(page, route, scrollText) {
  await page.goto(`./#/${route}`);
  await expect(page.locator('.nav-item.active')).toBeVisible();
  await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(500);
  if (scrollText) {
    const loc = page.getByText(scrollText, { exact: false }).first();
    if (await loc.count()) {
      // 强制居中滚动：标题在首屏底部露头时 scrollIntoViewIfNeeded 不滚动，
      // 计数仍在折叠线下（L21 返工 B2）
      await loc.evaluate(el => el.scrollIntoView({ block: 'center' })).catch(() => {});
      await page.waitForTimeout(250);
    }
  }
}

test.beforeAll(async () => { await mkdir(DIR, { recursive: true }); });

for (const [id, route, scrollText] of FACES_B) {
  test(`${id} ${route} ${PHASE} 截图`, async ({ page }) => {
    await installAllMocks(page);
    await gotoFace(page, route, scrollText);
    if (PHASE === 'after') {
      await expect(page.locator('[data-list-count]').first(),
        `${id} 应有结果计数`).toBeVisible();
      const overflow = await page.evaluate(() =>
        Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
      expect(overflow, `${id} 不应横向溢出`).toBe(0);
    }
    const unmocked = await page.evaluate(() => window.__unmocked || []);
    expect(unmocked, `${id} 未 mock 请求`).toEqual([]);
    await page.screenshot({ path: join(DIR, `${id}-${PHASE}.png`) });
  });
}

test('分区B URL筛选契约：深链接还原+chips清除+非法值回落', async ({ page }) => {
  test.skip(PHASE === 'before', '改前不跑契约断言');
  await installAllMocks(page);

  // L37 角色：enabled+q 深链接 → 页签激活 + chips；清 q chip 保留 enabled
  await page.goto('./#/roles-management?enabled=disabled&q=不存在的角色xyz');
  await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
  await expect(page.getByRole('tab', { name: '已停用' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-list-chip="enabled"]')).toBeVisible();
  await page.locator('[data-list-chip="q"] button').click();
  await expect(page).toHaveURL(/#\/roles-management\?enabled=disabled$/);
  await page.reload();
  await expect(page.getByRole('tab', { name: '已停用' })).toHaveAttribute('aria-selected', 'true');

  // L27 MCP 执行记录：状态深链接 chip；非法枚举回落无 chip 不崩页
  await page.goto('./#/mcp?tab=monitor&exec_status=failed');
  await expect(page.locator('[data-list-chip="status"]')).toBeVisible();
  await page.goto('./#/mcp?tab=monitor&exec_status=bogus');
  await expect(page.locator('[data-list-chip="status"]')).toHaveCount(0);
  await expect(page.locator('[data-list-count]').first()).toBeVisible();

  // L20 C2 任务：外部筛选 chip 经 ResourcePage extraChips 呈现
  await page.goto('./#/c2?tab=tasks&task_status=failed');
  await expect(page.locator('[data-list-chip="status"]')).toBeVisible();
  await page.locator('[data-list-chip="status"] button').click();
  await expect(page).not.toHaveURL(/task_status/);

  // L41 审计：已应用筛选 chip + 结果视图
  await page.goto('./#/settings?section=audit&au_result=failure');
  await expect(page.locator('[data-list-chip="result"]')).toBeVisible();
  await expect(page.getByRole('tab', { name: '失败' })).toHaveAttribute('aria-selected', 'true');

  // L42 API 文档：method 深链接 chip，op 深链接保留
  await page.goto('./#/api-docs?method=POST');
  await expect(page.locator('[data-list-chip="method"]')).toBeVisible();
  await page.locator('[data-list-chip="method"] button').click();
  await expect(page).not.toHaveURL(/method=/);

  // L39 平台成员：面内前缀键 + 更多筛选折叠角标
  await page.goto('./#/platform-rbac?tab=users&u_enabled=disabled');
  await expect(page.locator('[data-list-chip="enabled"]')).toBeVisible();
  await expect(page.getByRole('tab', { name: '已禁用' })).toHaveAttribute('aria-selected', 'true');

  // L17 WebShell：type 视图深链接，id 深链接不受筛选清除影响
  await page.goto('./#/webshell?type=php');
  await expect(page.locator('[data-list-chip="type"]')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'PHP' })).toHaveAttribute('aria-selected', 'true');

  const unmocked = await page.evaluate(() => window.__unmocked || []);
  expect(unmocked, '不应有未 mock 请求').toEqual([]);
});
