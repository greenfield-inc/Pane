const DEFAULT_PLAYWRIGHT_PORT = 4521;

interface PlaywrightServerEnvironment {
  [name: string]: string;
}

export function getPlaywrightPort(): number {
  const rawPort = process.env.PLAYWRIGHT_PORT || process.env.VITE_PORT || process.env.PORT;
  if (!rawPort) {
    return DEFAULT_PLAYWRIGHT_PORT;
  }

  const port = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid Playwright dev server port: ${rawPort}`);
  }

  return port;
}

export function getPlaywrightBaseURL(port = getPlaywrightPort()): string {
  return `http://localhost:${port}`;
}

/** Serves frontend/dist (`pnpm build:frontend`), the renderer people run, for the timing suites. */
export function getPlaywrightPreviewServer(port = getPlaywrightPort()) {
  return {
    command: `pnpm --filter frontend exec vite preview --port ${port} --strictPort`,
    port,
    reuseExistingServer: false,
    timeout: 45 * 1000,
    env: getPlaywrightServerEnv(port),
  };
}

/** Builds the renderer into frontend/dist, then serves it: for suites that start from the source alone. */
export function getPlaywrightBuiltServer(port = getPlaywrightPort()) {
  const preview = getPlaywrightPreviewServer(port);
  return {
    ...preview,
    command: `pnpm --filter frontend exec vite build --logLevel error && ${preview.command}`,
    timeout: 120 * 1000,
  };
}

export function getPlaywrightServerEnv(
  port = getPlaywrightPort(),
  extraEnv: PlaywrightServerEnvironment = {},
): PlaywrightServerEnvironment {
  return {
    // A fresh PANE_DIR's first launch plays the launch animation over the app; tests start past it.
    PANE_DISABLE_LAUNCH_INTRO: '1',
    // A config whose server launches the app (electron-dev): it never takes focus from the person's app.
    PANE_TEST_NO_ACTIVATE: '1',
    ...extraEnv,
    PORT: String(port),
    VITE_PORT: String(port),
  };
}
