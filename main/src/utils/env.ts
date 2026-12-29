import os from 'node:os';
import path from 'node:path';

/**
 * The environment variables the main process reads, in one place. Each helper
 * takes the environment as a parameter so a caller or test can pass its own.
 */

function nonEmpty(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

/** The data directory named by PANE_DIR, or by the legacy FOOZOL_DIR. */
export function resolvePaneDirEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return nonEmpty(env.PANE_DIR) ?? nonEmpty(env.FOOZOL_DIR);
}

export function hasPaneDirEnvOverride(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(resolvePaneDirEnv(env));
}

/** Local update testing is on only for TEST_UPDATES=true. */
export function isTestUpdatesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.TEST_UPDATES === 'true';
}

/** The feed local update testing reads. */
export function getUpdateServerUrl(env: NodeJS.ProcessEnv = process.env): string {
  return nonEmpty(env.UPDATE_SERVER_URL) ?? 'http://localhost:8080';
}

export function isOsIntegrationDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PANE_DISABLE_OS_INTEGRATION === '1';
}

/**
 * Test and benchmark launches (PANE_TEST_NO_ACTIVATE=1) never come to the front: an agent's test
 * run must not pull the person out of the app they are in, full screen or not.
 */
export function launchesWithoutFocus(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PANE_TEST_NO_ACTIVATE === '1';
}

export function isTailscaleDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PANE_DISABLE_TAILSCALE === '1';
}

export function getClaudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return nonEmpty(env.CLAUDE_CONFIG_DIR) ?? path.join(os.homedir(), '.claude');
}

export function getCodexHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  return nonEmpty(env.CODEX_HOME) ?? path.join(os.homedir(), '.codex');
}

export function isAppImage(env: Record<string, string | undefined> = process.env): boolean {
  return nonEmpty(env.APPIMAGE) !== undefined;
}

/**
 * Variables the AppImage runtime sets for Pane itself. Children must not inherit them: zsh runs
 * every command with ARGV0 as its argv[0] (breaking mise and Python's sys.executable), and APPDIR
 * names a mount that disappears when Pane quits. Only stripped when APPIMAGE says Pane is an
 * AppImage, so a user's own variables with these names pass through everywhere else.
 */
const APPIMAGE_RUNTIME_ENV_KEYS = ['ARGV0', 'APPDIR', 'APPIMAGE', 'OWD'] as const;

/** A copy of `env` without the AppImage runtime's variables when Pane runs as an AppImage. */
export function withoutAppImageRuntimeEnv<T extends Record<string, string | undefined>>(env: T): T {
  if (!isAppImage(env)) return { ...env };
  const result = { ...env };
  for (const key of APPIMAGE_RUNTIME_ENV_KEYS) delete result[key];
  return result;
}

/**
 * Removes the AppImage runtime's variables, except APPIMAGE, from Pane's own environment, so the
 * commands Pane runs with a copy of process.env don't inherit them either. APPIMAGE stays: Pane
 * and electron-updater read it to find the AppImage file to replace on update.
 */
export function dropAppImageLaunchEnv(env: NodeJS.ProcessEnv = process.env): void {
  if (!isAppImage(env)) return;
  for (const key of APPIMAGE_RUNTIME_ENV_KEYS) {
    if (key !== 'APPIMAGE') delete env[key];
  }
}

/** An AppImage's execPath is a per-launch mount; APPIMAGE is the stable file. */
export function getAppExecutablePath(fallback: string = process.execPath, env: NodeJS.ProcessEnv = process.env): string {
  return nonEmpty(env.APPIMAGE) ?? fallback;
}

/** The port the Vite dev server listens on. */
export function getViteDevPort(env: NodeJS.ProcessEnv = process.env): string {
  return nonEmpty(env.VITE_PORT) ?? nonEmpty(env.PORT) ?? '4521';
}
