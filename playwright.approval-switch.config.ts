import { defineConfig, devices } from '@playwright/test';

// Approval-switch motion evidence (tests/approval-switch-evidence.spec.ts): the renderer from Vite
// with the Electron API mocked, frames stepped on a virtual clock. Not a CI suite.
const PORT = Number.parseInt(process.env.APPROVAL_SWITCH_PORT ?? '4587', 10);

export default defineConfig({
  testDir: './tests',
  testMatch: ['**/approval-switch-evidence.spec.ts'],
  timeout: 240 * 1000,
  expect: { timeout: 15000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: 'tmp/approval-switch/raw',
  use: { baseURL: `http://localhost:${PORT}`, trace: 'off', screenshot: 'off', video: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 } }],
  webServer: {
    command: 'pnpm run --filter frontend dev',
    port: PORT,
    reuseExistingServer: true,
    timeout: 120 * 1000,
    env: { PORT: String(PORT), VITE_PORT: String(PORT) },
  },
});
