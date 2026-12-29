import { expect, test } from '@playwright/test';
import { installAllMocks } from './mock-all.mjs';
import { MOCK_PERMISSIONS, MOCK_SESSION } from './mock.mjs';

/**
 * 登录闪退回归（2026-12-29 长官真机：输入完闪一下就没了）：
 * 旧跨标签同步任何清会话都广播 userId=null，未登录旧标签页收到登录
 * 信号后回播 null，把刚登录成功的标签页踢回登录页。
 * 另覆盖：单端点 401 不踢会话、初始密码强制改密全流程。
 */

async function login(page, password = 'mock-password') {
  await page.goto('./');
  await page.getByPlaceholder('请输入用户名').fill('admin');
  await page.getByPlaceholder('请输入密码').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

test('双标签：旧未登录标签页不踢掉新登录会话', async ({ context }) => {
  const stale = await context.newPage();
  await installAllMocks(stale, {}, { authenticated: false });
  await stale.goto('./');
  await expect(stale.getByPlaceholder('请输入密码')).toBeVisible();

  const page = await context.newPage();
  await installAllMocks(page, {}, { authenticated: false });
  await login(page);
  await expect(page.locator('.nav-item.active')).toContainText('总览');
  // 等同步信号往返窗口，确认不闪退回登录页
  await page.waitForTimeout(2500);
  await expect(page.locator('.nav-item.active')).toContainText('总览');
  await expect(page.getByPlaceholder('请输入密码')).toHaveCount(0);
});

test('单端点 401 不踢会话（validate 复核通过保留登录）', async ({ page }) => {
  await installAllMocks(page, {
    'GET /assets/stats': route => route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'session expired' })
    })
  }, { authenticated: false });
  await login(page);
  await expect(page.locator('.nav-item.active')).toContainText('总览');
  await page.waitForTimeout(2500);
  await expect(page.locator('.nav-item.active')).toContainText('总览');
  await expect(page.getByPlaceholder('请输入密码')).toHaveCount(0);
});

test('初始密码登录强制改密，改密后回登录页用新密码进', async ({ page }) => {
  const mustChange = {
    token: MOCK_SESSION.token,
    expires_at: MOCK_SESSION.expiresAt,
    app_version: 'mock',
    user: MOCK_SESSION.user,
    roles: MOCK_SESSION.roles,
    permissions: MOCK_PERMISSIONS,
    scope: null,
    must_change_password: true
  };
  let changed = false;
  await installAllMocks(page, {
    'POST /auth/login': () => (changed
      ? { ...mustChange, must_change_password: false }
      : mustChange),
    'GET /auth/validate': () => (changed
      ? { ...mustChange, must_change_password: false }
      : mustChange),
    'POST /auth/change-password': () => {
      changed = true;
      return { message: '密码已更新，请使用新密码重新登录' };
    }
  }, { authenticated: false });

  await login(page, 'Admin@123');
  // 强制改密页：不进主界面
  await expect(page.getByRole('heading', { name: '首次登录请修改初始密码' }))
    .toBeVisible();
  await expect(page.locator('.nav-item.active')).toHaveCount(0);

  await page.getByPlaceholder('请输入初始密码').fill('Admin@123');
  await page.getByPlaceholder('至少 8 位，不能与初始密码相同').fill('my-own-pass-1');
  await page.getByPlaceholder('再次输入新密码').fill('my-own-pass-1');
  await page.getByRole('button', { name: '修改密码', exact: true }).click();

  // 回登录页带提示，用新密码登录进总览
  await expect(page.getByText('密码已修改，请使用新密码重新登录')).toBeVisible();
  await page.getByPlaceholder('请输入用户名').fill('admin');
  await page.getByPlaceholder('请输入密码').fill('my-own-pass-1');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.locator('.nav-item.active')).toContainText('总览');
});

test('人性化：记住登录状态后新标签页不用重复登录，用户名预填', async ({ context }) => {
  const page = await context.newPage();
  await installAllMocks(page, {}, { authenticated: false });
  await login(page);
  await expect(page.locator('.nav-item.active')).toContainText('总览');
  // 新开标签页（sessionStorage 不共享）：靠记住登录恢复会话
  const page2 = await context.newPage();
  await installAllMocks(page2, {}, { authenticated: false });
  await page2.goto('./');
  await expect(page2.locator('.nav-item.active')).toContainText('总览');
  await expect(page2.getByPlaceholder('请输入密码')).toHaveCount(0);
});

test('人性化：密码错误说人话不裸露英文', async ({ page }) => {
  await installAllMocks(page, {
    'POST /auth/login': route => route.fulfill({
      status: 401, contentType: 'application/json',
      body: JSON.stringify({ error: 'invalid username or password' })
    })
  }, { authenticated: false });
  await page.goto('./');
  await page.getByPlaceholder('请输入用户名').fill('admin');
  await page.getByPlaceholder('请输入密码').fill('wrong-pass');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByText(/用户名或密码不正确/)).toBeVisible();
  await expect(page.getByText(/invalid username/)).toHaveCount(0);
  await expect(page.getByText(/记住登录状态/)).toBeVisible();
});
