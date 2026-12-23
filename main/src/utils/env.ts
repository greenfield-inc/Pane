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

export function isAppImage(env: NodeJS.ProcessEnv = process.env): boolean {
  return nonEmpty(env.APPIMAGE) !== undefined;
}

/** An AppImage's execPath is a per-launch mount; APPIMAGE is the stable file. */
export function getAppExecutablePath(fallback: string = process.execPath, env: NodeJS.ProcessEnv = process.env): string {
  return nonEmpty(env.APPIMAGE) ?? fallback;
}

/** The port the Vite dev server listens on. */
export function getViteDevPort(env: NodeJS.ProcessEnv = process.env): string {
  return nonEmpty(env.VITE_PORT) ?? nonEmpty(env.PORT) ?? '4521';
}
