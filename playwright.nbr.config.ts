import { defineConfig, devices } from '@playwright/test';

const PORT = Number.parseInt(process.env.PANE_NBR_PORT ?? '4533', 10);

export default defineConfig({
  testDir: './tests',
  testMatch: ['**/nbr-ui-bench.spec.ts'],
  timeout: 120 * 1000,
  expect: { timeout: 15000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'pnpm run --filter frontend dev',
    port: PORT,
    reuseExistingServer: true,
    timeout: 120 * 1000,
    env: { PORT: String(PORT), VITE_PORT: String(PORT) },
  },
});
