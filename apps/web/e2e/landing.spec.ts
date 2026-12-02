import { expect, test } from '@playwright/test';

test('validates the sign-in form and toggles password visibility by keyboard', async ({ page }) => {
  await page.goto('/');
  const signIn = page.getByRole('button', { name: 'Sign in', exact: true });
  await signIn.click();
  await expect(page.getByText('Login ID is required', { exact: true })).toBeVisible();
  await page.getByLabel('Login ID').fill('example');
  await signIn.click();
  await expect(page.getByText('Password is required', { exact: true })).toBeVisible();

  const password = page.getByLabel('Password', { exact: true });
  await password.fill('placeholder');
  await page.getByRole('button', { name: 'Show password' }).press('Enter');
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide password' }).press('Space');
  await expect(password).toHaveAttribute('type', 'password');
  await expect(page.getByRole('button', { name: /Sign in with LDAP/ })).toBeDisabled();
});

test('uses the system theme and keeps an explicit choice after reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  const switchToLight = page.getByRole('button', { name: 'Switch to light mode' });
  await expect(switchToLight).toBeVisible();
  await expect(page.locator('main')).toHaveCSS('background-color', 'rgb(23, 21, 34)');
  await switchToLight.press('Enter');
  await expect(page.locator('main')).toHaveCSS('background-color', 'rgb(243, 242, 239)');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Switch to dark mode' })).toBeVisible();
});

for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
  test(`landing page fits a ${viewport.width}px viewport in both themes`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    for (const theme of ['dark', 'light']) {
      await page.getByRole('button', { name: `Switch to ${theme} mode` }).click();
      await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeInViewport();
      const dimensions = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
        scroll: scrollY,
      }));
      expect(dimensions.width).toBe(viewport.width);
      expect(dimensions.scroll).toBe(0);
      if (viewport.width > 900) expect(dimensions.height).toBe(viewport.height);
    }
  });
}
