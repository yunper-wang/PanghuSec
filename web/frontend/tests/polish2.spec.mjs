import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { installAllMocks } from './mock-all.mjs';

const DIR = fileURLToPath(new URL('../../../../screenshots-v3/polish2/', import.meta.url));
test.beforeAll(async () => { await mkdir(DIR, { recursive: true }); });

async function goto(page, id) {
  await installAllMocks(page);
  await page.goto(`./#/${id}`);
  // v24 窄屏图标轨收进抽屉、.nav-item.active 不可见是预期行为；
  // 就绪判定与 smoke.spec 一致：桌面看 .nav-item.active，
  // 窄屏看顶栏「打开导航」按钮。
  if (page.viewportSize()?.width > 900) {
    await expect(page.locator('.nav-item.active:visible').first()).toBeVisible();
  } else {
    await expect(page.getByRole('button', { name: '打开导航', exact: true }))
      .toBeVisible();
  }
  await expect(page.locator('.skeleton-rows')).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(350);
}

for (const id of ['chat', 'dashboard', 'vulnerabilities', 'assets', 'security',
  'settings', 'api-docs', 'webshell']) {
  test(`polish2 shot ${id}`, async ({ page }) => {
    await goto(page, id);
    await page.screenshot({ path: join(DIR, `${id}-light-1440.png`) });
    expect(page.__unmocked).toEqual([]);
  });
}

test('chat 示例填入不覆盖草稿且输入框自适应增高', async ({ page }) => {
  await goto(page, 'chat');
  const input = page.getByPlaceholder(/输入目标或问题/);
  await input.fill('我的草稿');
  const example = page.locator('.chat-example, .example-chip').first();
  if (await example.count()) {
    await example.click();
    await expect(input).toHaveValue(/我的草稿/);
  }
  const h1 = await input.evaluate(el => el.getBoundingClientRect().height);
  await input.fill(Array.from({ length: 8 }, (_, i) => `第${i + 1}行内容`).join('\n'));
  await page.waitForTimeout(200);
  const h2 = await input.evaluate(el => el.getBoundingClientRect().height);
  expect(h2).toBeGreaterThan(h1);
  await page.screenshot({ path: join(DIR, 'chat-composer-grown.png') });
});

test('会话菜单方向键打开即聚焦菜单项', async ({ page }) => {
  await goto(page, 'chat');
  const more = page.locator('.chat-sess-more').first();
  await page.locator('.chat-sess').first().hover();
  await more.focus();
  await more.press('ArrowDown');
  await expect(page.getByRole('menu')).toBeVisible();
  const focused = await page.evaluate(() => document.activeElement?.getAttribute('role'));
  expect(focused).toBe('menuitem');
  await page.screenshot({ path: join(DIR, 'chat-session-menu-keyboard.png') });
  await page.keyboard.press('Escape');
});

test('抽屉表单在第二个字段打字不被抢焦点', async ({ page }) => {
  await goto(page, 'vulnerabilities');
  await page.getByRole('button', { name: /新建漏洞/ }).first().click();
  const drawer = page.locator('.drawer, [role="dialog"]').last();
  await expect(drawer).toBeVisible();
  const inputs = drawer.locator('input:not([type="checkbox"]):not([type="radio"]), textarea');
  const count = await inputs.count();
  expect(count).toBeGreaterThan(1);
  await inputs.nth(1).click();
  await inputs.nth(1).pressSequentially('focus-stays-here');
  await page.waitForTimeout(300);
  const still = await inputs.nth(1).evaluate(el => document.activeElement === el);
  expect(still).toBe(true);
  await page.screenshot({ path: join(DIR, 'vuln-drawer-form.png') });
});

test('窄屏 390 对话与设置不横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const id of ['chat', 'settings']) {
    await goto(page, id);
    // v24 窄屏导航形态：图标轨默认隐藏，经顶栏「打开导航」展开抽屉
    // （全部页面 .drawer-item，当前页高亮），Esc 收起。
    await expect(page.locator('.nav-item.active')).toBeHidden();
    await page.getByRole('button', { name: '打开导航', exact: true }).click();
    await expect(page.locator('.drawer-item.active')).toBeVisible();
    await expect(page.locator('.drawer-item.active'))
      .toHaveAttribute('aria-current', 'page');
    await page.keyboard.press('Escape');
    // 抽屉以 translateX 移出屏幕（非 display:none），以 open 类判定关闭
    await expect(page.locator('#app-sidebar')).not.toHaveClass(/open/);
    await expect(page.getByRole('button', { name: '打开导航', exact: true }))
      .toHaveAttribute('aria-expanded', 'false');
    const overflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: join(DIR, `${id}-narrow-390.png`) });
  }
});
