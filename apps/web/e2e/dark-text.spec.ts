import { expect, test, type Locator, type Page } from '@playwright/test';

async function setup(page: Page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    sessionStorage.setItem('smartbook_token', 'dark-text-fixture');
    localStorage.setItem('theme', 'dark');
  });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/me') return route.fulfill({ json: { id: 'test', name: 'Test Administrator', email: 'test@example.com', domainId: 'test', role: 'ADMIN' } });
    if (path.includes('/settings/')) return route.fulfill({ status: 404, json: {} });
    if (path === '/api/companies') return route.fulfill({ json: [{ id: 'company-1', name: 'Example Company', code: 'EX', active: true }] });
    return route.fulfill({ json: [] });
  });
  await page.goto('/');
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
}

async function expectLightText(locator: Locator) {
  const color = await locator.evaluate(el => getComputedStyle(el).color);
  const rgb = color.match(/\d+/g)!.slice(0, 3).map(Number);
  const luminance = rgb.map(v => { const n = v / 255; return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  // Text must contrast at least 4.5:1 against the common slate-800 dark surface.
  expect(luminance, `${color} is too dark against a dark surface`).toBeGreaterThanOrEqual(0.275);
}

test('dark admin tabs, forms and hover labels remain readable', async ({ page }) => {
  await setup(page);
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Admin & Settings' }).click();
  await page.getByRole('button', { name: 'Company & Dept' }).click();
  const departments = page.getByRole('button', { name: 'Departments', exact: true });
  await departments.hover();
  await expectLightText(departments);
  await departments.click();
  await page.getByTitle('Add Department').click();
  await expectLightText(page.getByText('New Department', { exact: true }));
  await expectLightText(page.getByText('Assign to Companies', { exact: false }).first());
  const designations = page.getByRole('button', { name: 'Designations', exact: true });
  await designations.hover();
  await expectLightText(designations);
  await designations.click();
  await page.getByTitle('Add Designation').click();
  await expectLightText(page.getByText('New Designation', { exact: true }));
});

test('dark navigation and common filters stay readable on hover', async ({ page }) => {
  await setup(page);
  const nav = page.getByRole('navigation', { name: 'Workspace' });
  for (const [name, path] of [['My Bookings', '/my-bookings'], ['All Bookings', '/all-bookings'], ['Room Requests', '/room-requests'], ['IT Queue', '/it-tasks'], ['Admin Services', '/admin-services']]) {
    await nav.getByRole('button', { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    const filters = page.locator('main button[class*="hover:text-slate-700"]');
    if (await filters.count()) {
      const filter = filters.first();
      await filter.hover();
      await expectLightText(filter);
    }
  }
});
