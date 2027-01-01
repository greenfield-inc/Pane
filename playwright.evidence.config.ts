import { defineConfig, devices } from '@playwright/test';

// Capture rigs and benchmarks, one project each: none is a CI suite, so always pass
// `--project`. Each loads the renderer from the Vite dev server with the Electron API
// mocked. Only the renderer is needed, so this starts Vite directly instead of
// `pnpm electron-dev`, on its own port so it never fights another worktree's dev server.
//
//   approval-switch  tests/approval-switch-evidence.spec.ts: the approval switch motion,
//                    frames stepped on a virtual clock.
//   nbr              tests/nbr-ui-bench.spec.ts: wire-byte and frame-latency benchmark.
const PORT = Number.parseInt(process.env.PANE_EVIDENCE_PORT ?? '4531', 10);

export default defineConfig({
  testDir: './tests',
  expect: { timeout: 15000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL: `http://localhost:${PORT}`, trace: 'off', screenshot: 'off', video: 'off' },
  projects: [
    {
      name: 'approval-switch',
      testMatch: ['**/approval-switch-evidence.spec.ts'],
      timeout: 240 * 1000,
      outputDir: 'tmp/approval-switch/raw',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
    },
    {
      name: 'nbr',
      testMatch: ['**/nbr-ui-bench.spec.ts'],
      timeout: 120 * 1000,
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'pnpm run --filter frontend dev',
    port: PORT,
    reuseExistingServer: true,
    timeout: 120 * 1000,
    env: { PORT: String(PORT), VITE_PORT: String(PORT) },
  },
});
