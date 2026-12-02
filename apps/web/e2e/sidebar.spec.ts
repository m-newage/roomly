import { expect, test, type Page } from '@playwright/test';

async function openFixture(page: Page, theme: 'light' | 'dark', collapsed = false) {
  await page.addInitScript(({ theme, collapsed }) => {
    sessionStorage.setItem('smartbook_token', 'sidebar-fixture');
    localStorage.setItem('theme', theme);
    localStorage.setItem('sidebar-collapsed', String(collapsed));
  }, { theme, collapsed });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/me') return route.fulfill({ json: { id: 'fixture-admin', name: 'Test Administrator', email: 'test@example.com', domainId: 'test', role: 'ADMIN' } });
    if (path.includes('/settings/')) return route.fulfill({ status: 404, json: {} });
    return route.fulfill({ json: [] });
  });
  await page.goto('/');
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  await expect(page.getByRole('navigation', { name: 'Workspace', includeHidden: true }).getByRole('button', { name: 'Dashboard', includeHidden: true })).toBeAttached();
}

for (const theme of ['light', 'dark'] as const) {
  test(`desktop navigation, account menu and text contrast in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await openFixture(page, theme);
    const nav = page.getByRole('navigation', { name: 'Workspace' });
    await expect(nav.getByRole('button', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
    await nav.getByRole('button', { name: 'My Bookings' }).click();
    await expect(nav.getByRole('button', { name: 'My Bookings' })).toHaveAttribute('aria-current', 'page');
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
    await page.getByRole('button', { name: /Test Administrator/ }).click();
    const menu = page.getByRole('menu', { name: 'Account' });
    await expect(menu.getByText('test@example.com')).toBeVisible();
    await expect(menu.getByText('Administrator', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await expect(nav.getByRole('button', { name: 'Dashboard' })).toBeVisible();
    const colors = await nav.getByRole('button', { name: 'Dashboard' }).evaluate(el => ({ color: getComputedStyle(el).color, surface: getComputedStyle(el.closest('aside')!).getPropertyValue('--surface') }));
    const foreground = colors.color.match(/\d+/g)!.slice(0, 3).map(Number);
    const hex = colors.surface.trim().slice(1);
    const background = (hex.length === 3 ? [...hex].map(x => x + x) : hex.match(/.{2}/g)!).map(x => parseInt(x, 16));
    const luminance = (c: number[]) => c.map(v => { const n = v / 255; return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const [a, b] = [luminance(foreground), luminance(background)].sort((x, y) => y - x);
    expect((a + 0.05) / (b + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
}

test('mobile navigation is hidden when closed and works after desktop collapse', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFixture(page, 'light', true);
  const nav = page.getByRole('navigation', { name: 'Workspace', includeHidden: true });
  await expect(nav).toBeHidden();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(nav.getByRole('button', { name: 'My Bookings' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeHidden();
  await nav.getByRole('button', { name: 'My Bookings' }).click();
  await expect(nav).toBeHidden();
  await expect(page).toHaveURL(/\/my-bookings$/);
});
