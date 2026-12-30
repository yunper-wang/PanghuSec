import { expect, test } from '@playwright/test';
import { installAllMocks } from './mock-all.mjs';

/**
 * 裁剪溢出再修回归（2026-12-30 长官截图三连 + / 调用技能）：
 * 1) 对话会话筛选下拉文字不裁剪；控制条 summary/高级不竖排。
 * 2) 资产卡内工具栏左右内缩，不贴卡片边缘。
 * 3) 对话框输入 / 弹出技能列表，键盘选择插入 chip，发送 body 带 skills。
 */
test('对话筛选与控制条不裁剪不竖排 @1024/1440', async ({ page }) => {
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await installAllMocks(page);
    await page.goto('./#/chat');
    await expect(page.locator('h1').first()).toBeVisible();
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => {
      const sels = [...document.querySelectorAll('.chat-sess-filter .select')]
        .map(el => ({ w: el.getBoundingClientRect().width, cw: el.clientWidth,
          pl: parseFloat(getComputedStyle(el).paddingLeft),
          pr: parseFloat(getComputedStyle(el).paddingRight),
          fs: parseFloat(getComputedStyle(el).fontSize),
          text: el.options[el.selectedIndex]?.text || '' }));
      const summary = document.querySelector('.chat-console-summary');
      const adv = document.querySelector('.chat-advanced-btn');
      return { sels,
        summaryH: summary?.getBoundingClientRect().height,
        summaryW: summary?.getBoundingClientRect().width,
        advH: adv?.getBoundingClientRect().height,
        advW: adv?.getBoundingClientRect().width,
        docSW: document.documentElement.scrollWidth, vw: innerWidth };
    });
    for (const s of r.sels) {
      // 文字宽 ≈ 字数 × 字号（中文全宽），加左右内边距须 ≤ 控件宽
      expect(s.text.length * s.fs + s.pl + s.pr, `${s.text} @${width}`).toBeLessThanOrEqual(s.w + 2);
    }
    expect(r.summaryH).toBeLessThan(40);
    expect(r.advW).toBeGreaterThan(r.advH);
    expect(r.docSW).toBeLessThanOrEqual(r.vw + 1);
  }
});

test('资产工具栏左右内缩不贴边 @1440/390', async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await installAllMocks(page);
    await page.goto('./#/assets');
    await expect(page.locator('h1').first()).toBeVisible();
    await page.waitForTimeout(500);
    const rows = await page.evaluate(() => [...document.querySelectorAll('.card .toolbar')]
      .filter(tb => !tb.closest('.rp-filter-band') && !tb.closest('.card-head'))
      .map(tb => {
        const card = tb.closest('.card').getBoundingClientRect();
        const kids = [...tb.children].filter(k => k.getBoundingClientRect().width > 0);
        return { cardX: card.x, cardRight: card.right,
          firstX: Math.min(...kids.map(k => k.getBoundingClientRect().x)),
          lastRight: Math.max(...kids.map(k => k.getBoundingClientRect().right)) };
      }));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.firstX - row.cardX).toBeGreaterThanOrEqual(14);
      expect(row.cardRight - row.lastRight).toBeGreaterThanOrEqual(14);
    }
  }
});

test('对话框 / 调用技能：列表、选择、chip、发送带 skills', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await installAllMocks(page);
  let sentBody = null;
  await page.route('**/api/agent/stream', async route => {
    sentBody = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: 'text/event-stream',
      body: 'data: {"type":"done"}\n\n' });
  });
  await page.goto('./#/chat');
  await expect(page.locator('h1').first()).toBeVisible();
  const composer = page.getByLabel('消息输入框');
  await composer.click();
  await composer.pressSequentially('/');
  await expect(page.getByRole('listbox', { name: '调用技能' })).toBeVisible();
  await expect(page.getByRole('option', { name: /web-recon/ })).toBeVisible();
  await composer.pressSequentially('web');
  await composer.press('Enter');
  await expect(page.locator('.chat-skill-chip')).toContainText('/web-recon');
  await composer.pressSequentially('扫描 example.com');
  await composer.press('Enter');
  await expect.poll(() => sentBody?.skills).toEqual(['web-recon']);
  expect(sentBody.message).toContain('扫描 example.com');
});
