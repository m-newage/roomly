import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    timezoneId: 'Asia/Kolkata',
    baseURL: process.env.ROOMLY_E2E_BASE_URL ?? 'http://localhost:3300',
    channel: process.env.ROOMLY_E2E_BROWSER_CHANNEL || undefined,
    trace: 'off',
    video: 'off',
  },
});
