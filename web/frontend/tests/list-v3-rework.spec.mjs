import { expect, test } from '@playwright/test';
import { installAllMocks } from './mock-all.mjs';

/**
 * 子任务 #27 返工回归：代码评审 B1（计数口径）+ 安全评审 B1/B2/B3
 * （资产 OR 权限、插件工作区深链接、页码上界）。
 */

async function installWithPermissions(page, permissions, overrides = {}) {
  const session = {
    token: 'mock-token',
    expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    appVersion: 'mock',
    user: { id: 'u-limited', username: 'limited', display_name: '受限用户' },
    roles: [],
    permissions,
    scope: null
  };
  await installAllMocks(page, {
    'GET /auth/validate': {
      token: session.token,
      expires_at: session.expiresAt,
      app_version: 'mock',
      user: session.user,
      roles: [],
      permissions,
      scope: null
    },
    ...overrides
  });
  // 后注册的 init script 后执行，覆盖全权限 mock 会话
  await page.addInitScript(s => {
    sessionStorage.setItem('panghusec-auth', JSON.stringify(s));
    sessionStorage.setItem('cyberstrike-auth', JSON.stringify(s));
  }, session);
}

function trackRequests(page) {
  const urls = [];
  page.on('request', req => urls.push(`${req.method()} ${new URL(req.url()).pathname}`));
  return urls;
}

test('B1 ResourcePage 无 total：分页与页头不冒充总数', async ({ page }) => {
  await installAllMocks(page);
  // mock 的 GET /c2/listeners 本就无 total 字段
  await page.goto('./#/c2?tab=listeners');
  await expect(page.locator('[data-list-count]').first()).toBeVisible();
  await expect(page.locator('[data-list-count]').first()).toContainText('本页');
  const pagination = page.locator('.dt-page-total').first();
  await expect(pagination).toContainText('本页');
  await expect(pagination).toContainText('总数未知');
  await expect(pagination).not.toContainText('共');
  // C2 三面 hideTitle 不渲染页头统计；断言无「总记录」冒充文案即可，
  // 页头统计口径（本页记录）由 ResourcePage 代码路径保证。
  await expect(page.getByText('总记录')).toHaveCount(0);
});

test('安全B1 仅 fofa:execute：默认落信息收集，不请求 /assets、无资产库页签', async ({ page }) => {
  const requests = trackRequests(page);
  await installWithPermissions(page, ['dashboard:read', 'fofa:execute']);
  await page.goto('./#/assets');
  await expect(page.getByRole('tab', { name: '信息收集' }))
    .toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: '资产库' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: '资产概览' })).toHaveCount(0);
  await page.waitForTimeout(800);
  expect(requests.filter(u => u === 'GET /api/assets')).toEqual([]);
  expect(requests.filter(u => u.startsWith('GET /api/assets/'))).toEqual([]);
});

test('安全B1 仅 mcp:read 深链接资产库：落 ASM，不请求 /assets、无导出入口', async ({ page }) => {
  const requests = trackRequests(page);
  await installWithPermissions(page, ['dashboard:read', 'mcp:read']);
  await page.goto('./#/assets?tab=library&id=a1');
  await expect(page.getByRole('tab', { name: 'ASM 扫描' }))
    .toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: /导出/ })).toHaveCount(0);
  await expect(page.getByText('选择全部结果')).toHaveCount(0);
  await page.waitForTimeout(800);
  expect(requests.filter(u => u === 'GET /api/assets')).toEqual([]);
});

test('安全B2 无 plugins:use 深链接 app：门禁且不签发 embed 会话', async ({ page }) => {
  const requests = trackRequests(page);
  await installWithPermissions(page, ['dashboard:read', 'plugins:read', 'plugins:manage']);
  await page.goto('./#/plugin-hub?tab=installed&app=inst1');
  await expect(page.getByText('无插件使用权限')).toBeVisible();
  await page.waitForTimeout(800);
  expect(requests.filter(u => u.includes('embed-sessions'))).toEqual([]);
});

test('安全B3 超大 page 深链接回落首页，不把溢出页码发给接口', async ({ page }) => {
  const urls = [];
  page.on('request', req => urls.push(req.url()));
  await installAllMocks(page);
  await page.goto('./#/c2?tab=tasks&page=100000000000000000');
  await expect(page.locator('[data-list-count]').first()).toBeVisible();
  await page.goto('./#/vulnerabilities?page=100000000000000000');
  await expect(page.locator('[data-list-count]').first()).toBeVisible();
  await page.waitForTimeout(500);
  expect(urls.filter(u => u.includes('100000000000000000'))).toEqual([]);
});
