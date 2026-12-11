import os from 'node:os';
import path from 'node:path';

/**
 * The environment variables runpane reads, in one place. Each helper takes the
 * environment as a parameter so a caller or test can pass its own.
 */

function nonEmpty(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

/** The Pane data directory: --pane-dir, then PANE_DIR, then the legacy FOOZOL_DIR, then ~/.pane. */
export function resolvePaneDir(explicitPaneDir?: string, env: NodeJS.ProcessEnv = process.env): string {
  return nonEmpty(explicitPaneDir) ?? nonEmpty(env.PANE_DIR) ?? nonEmpty(env.FOOZOL_DIR) ?? path.join(os.homedir(), '.pane');
}

/** Whether the environment names a Pane data directory. */
export function hasPaneDirEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(nonEmpty(env.PANE_DIR) ?? nonEmpty(env.FOOZOL_DIR));
}

/** The tab this CLI runs in. */
export function getPanePanelId(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return nonEmpty(env.PANE_PANEL_ID);
}

/** The Pane this CLI runs in. */
export function getPaneSessionId(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return nonEmpty(env.PANE_SESSION_ID);
}

/** The Session this CLI orchestrates. */
export function getPaneOrchestrationSessionId(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return nonEmpty(env.PANE_ORCHESTRATION_SESSION_ID);
}

export function isOsIntegrationDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PANE_DISABLE_OS_INTEGRATION === '1';
}
