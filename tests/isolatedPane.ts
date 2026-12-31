import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

/** What `app.evaluate` hands its code: the app's `require('electron')`. */
type ElectronModule = typeof import('electron');

/**
 * A fully isolated Pane for end-to-end journeys (D-288): its own PANE_DIR, Electron profile,
 * HOME, CLAUDE_CONFIG_DIR and CODEX_HOME under one throwaway folder, OS integration and
 * Tailscale off, and nothing inherited from the terminal that runs the tests (PANE_*, RUNPANE_*,
 * CLAUDE*, AGENT_FARM*). It refuses to start when any of it resolves to the real ~/.pane.
 */
declare global {
  /** In the app's main process: the answers `evaluateInMain` keeps. */
  var __answers: Map<string, Promise<unknown>> | undefined;
  interface Window {
    /** The Session activity recorders the journeys install: each Session's icon changes, with times. */
    __activity?: Record<string, Array<{ state: string; at: number }>>;
    __real?: Array<{ state: string; at: number }>;
  }
}

export interface IsolatedPane {
  root: string;
  paneDir: string;
  home: string;
  env: Record<string, string>;
}

const REAL_PANE = path.join(homedir(), '.pane');
const INHERITED = /^(PANE_|RUNPANE_|CLAUDE|AGENT_FARM|CODEX_|ELECTRON_RUN_AS_NODE$|ZDOTDIR$)/;

function assertNotRealPane(env: Record<string, string>): void {
  for (const [key, value] of Object.entries(env)) {
    for (const entry of value.split(path.delimiter)) {
      if (entry === REAL_PANE || entry.startsWith(`${REAL_PANE}${path.sep}`)) {
        throw new Error(`Refusing to launch: ${key} resolves to the real ${REAL_PANE} (${entry}). Nothing was started.`);
      }
    }
  }
}

/**
 * `agentLogin` (the approved real-agent run, J17 only) lets real Claude Code and Codex sign in
 * from the throwaway HOME: this Mac's keychain linked in (Claude finds its login there only
 * without CLAUDE_CONFIG_DIR, so ~/.claude is the throwaway HOME's), and a read-only copy of
 * ~/.codex/auth.json in CODEX_HOME. Nothing else of the real home is read.
 */
export function isolatedPane(prefix: string, extra: Record<string, string> = {}, options: { agentLogin?: boolean } = {}): IsolatedPane {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), `${prefix}-`)));
  const paneDir = path.join(root, 'pane');
  const home = path.join(root, 'home');
  for (const dir of [paneDir, home, path.join(home, '.claude'), path.join(home, '.codex')]) mkdirSync(dir, { recursive: true });
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || INHERITED.test(key)) continue;
    env[key] = value;
  }
  env.PATH = (env.PATH ?? '').split(path.delimiter).filter(entry => !entry.startsWith(REAL_PANE)).join(path.delimiter);
  Object.assign(env, {
    PANE_DIR: paneDir,
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    CODEX_HOME: path.join(home, '.codex'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    PANE_DISABLE_OS_INTEGRATION: '1',
    // A fresh profile's first launch plays the launch animation over the app; journeys start past it.
    PANE_DISABLE_LAUNCH_INTRO: '1',
    // No Tailscale discovery: a test Pane never probes the person's real machines (D-288).
    PANE_DISABLE_TAILSCALE: '1',
    // Never takes focus from the app the person is in.
    PANE_TEST_NO_ACTIVATE: '1',
    NODE_ENV: 'development',
    ...extra,
  });
  if (options.agentLogin) {
    // The test runner puts the repository's node_modules/.bin first; real agents come from the install.
    env.PATH = env.PATH.split(path.delimiter).filter(entry => !entry.includes(`${path.sep}node_modules${path.sep}`)).join(path.delimiter);
    delete env.CLAUDE_CONFIG_DIR;
    mkdirSync(path.join(home, 'Library'), { recursive: true });
    symlinkSync(path.join(homedir(), 'Library', 'Keychains'), path.join(home, 'Library', 'Keychains'));
    // Onboarding done, and everything under the throwaway root trusted, so no first-run screen.
    writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
      hasCompletedOnboarding: true, bypassPermissionsModeAccepted: true, autoUpdates: false,
      projects: Object.fromEntries([root, path.join(root, 'repo')].map(dir => [dir, { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true }])),
    }));
    const auth = path.join(home, '.codex', 'auth.json');
    copyFileSync(path.join(homedir(), '.codex', 'auth.json'), auth);
    chmodSync(auth, 0o400);
    writeFileSync(path.join(home, '.codex', 'config.toml'), `check_for_update_on_startup = false\n[projects."${root}"]\ntrust_level = "trusted"\n`);
  }
  assertNotRealPane(env);
  return { root, paneDir, home, env };
}

/**
 * `app.evaluate`, for code that must run once and whose answer must arrive. Electron's inspector loses
 * an answer when V8 collects garbage just as the code finishes: the code has run, but the call fails with
 * "Resulting promise was garbage collected". So the app keeps each answer, and a lost one is asked for
 * again without running the code again.
 */
export async function evaluateInMain<Value, Arg = undefined>(app: ElectronApplication, run: (electron: ElectronModule, arg: Arg) => Value | Promise<Value>, arg?: Arg): Promise<Value> {
  const key = randomUUID();
  const isLost = (error: Error) => error.message.includes('Resulting promise was garbage collected');
  let answer = app.evaluate((electron, [key, source, arg]) => {
    // SAFETY: `source` is the text of `run`, which Playwright would send the same way.
    const code = (0, eval)(`(${source})`) as typeof run;
    // SAFETY: an `arg` left out is undefined here too, which is what `run` then takes.
    const kept = (async () => code(electron, arg as Arg))();
    kept.catch(() => undefined);
    (globalThis.__answers ??= new Map()).set(key, kept);
    return kept;
  }, [key, run.toString(), arg] as const);
  for (;;) {
    try {
      return await answer;
    } catch (error) {
      if (!(error instanceof Error) || !isLost(error)) throw error;
      console.log('[isolated Pane] the inspector lost an answer; asking for it again');
      // SAFETY: the app keeps, under this key, the promise made above.
      answer = app.evaluate((_electron, kept) => globalThis.__answers?.get(kept) as Promise<Value>, key);
    }
  }
}

/** The preload's API is on the page. */
async function bridgeReady(page: Page): Promise<void> {
  await page.waitForFunction(() => !!window.electronAPI?.orchestrationSessions, undefined, { timeout: 30_000, polling: 250 });
}

export async function launchIsolated(pane: IsolatedPane, baseURL: string | undefined, extra: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page }> {
  const env = { ...pane.env, VITE_PORT: new URL(baseURL ?? 'http://localhost:4521').port, ...extra };
  assertNotRealPane(env);
  console.log(`[isolated Pane] data dir ${env.PANE_DIR}, socket under it, HOME ${env.HOME}`);
  const app = await electron.launch({
    args: [path.resolve('main/dist/main/src/index.js'), `--user-data-dir=${path.join(pane.root, 'electron')}`, '--use-mock-keychain', '--password-store=basic'],
    env,
    // Playwright tells every page the system is light unless told not to; pages follow Pane.
    colorScheme: null,
  });
  // The app's own log, for a journey that fails: PANE_QA_LOG names a file to append it to.
  const logFile = process.env.PANE_QA_LOG;
  if (logFile) {
    const write = (chunk: Buffer) => appendFileSync(logFile, chunk);
    app.process().stdout?.on('data', write);
    app.process().stderr?.on('data', write);
  }
  const isMain = (candidate: Page): boolean => /^https?:|^file:/.test(candidate.url()) && !candidate.url().includes('notify.html');
  await expect.poll(() => app.windows().some(isMain), { timeout: 30_000 }).toBe(true);
  const page = app.windows().find(isMain)!;
  await bridgeReady(page);
  if (logFile) {
    page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') appendFileSync(logFile, `[renderer ${message.type()}] ${message.text()}\n`); });
    page.on('crash', () => appendFileSync(logFile, '[renderer] crashed\n'));
  }
  // app.close() is an ordinary quit, which would otherwise ask about the agents a journey left open.
  await page.evaluate(() => window.electronAPI.config.update({ quitBehavior: 'stop-agents' }));
  await evaluateInMain(app, ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(candidate => !candidate.webContents.getURL().includes('notify.html'));
    window?.setContentSize(1500, 950);
  });
  return { app, page };
}

/** What App.tsx reads before it opens onboarding, the welcome and the Support Pane dialog. */
const FIRST_RUN_PREFERENCES = ['onboarding_repo_setup', 'hide_welcome', 'onboarding_gh_prompt_shown'];

/**
 * Past the first-run dialogs and the keyboard shortcuts notice, which can open seconds after a launch.
 * Marks them seen and loads the window again, so none can open later; a Pane already marked (a
 * relaunch) only waits for its sidebar.
 */
export async function dismissDialogs(page: Page): Promise<void> {
  const marked = await page.evaluate(async keys => {
    const { config, preferences } = window.electronAPI;
    const values = await Promise.all(keys.map(key => preferences.get(key)));
    if (values.every(value => value === 'true')) return true;
    for (const key of keys) await preferences.set(key, 'true');
    await config.update({ keymapNotice: 'seen' });
    return false;
  }, FIRST_RUN_PREFERENCES);
  if (!marked) {
    await page.reload();
    await bridgeReady(page);
  }
  await expect(page.locator('.pane-sidebar-slot')).toBeVisible({ timeout: 30_000 });
}

/** The isolated Pane's bundled `runpane`, as an agent in the given tab would run it. */
export function runpane(pane: IsolatedPane, args: string[], from?: { paneId: string; panelId: string }): Promise<string> {
  const env = { ...pane.env };
  if (from) {
    env.PANE_SESSION_ID = from.paneId;
    env.PANE_PANEL_ID = from.panelId;
  }
  return new Promise((resolve, reject) => {
    // Windows cannot execute the `bin/runpane` shell shim, so there the bundled CLI runs through Node.
    const win = process.platform === 'win32';
    execFile(win ? process.execPath : path.join(pane.paneDir, 'bin', 'runpane'), win ? [path.resolve('main/dist/runpane/runpane.cjs'), ...args] : args, { env, timeout: 60_000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`runpane ${args.join(' ')} failed: ${stderr || error.message}`));
      else resolve(stdout);
    });
  });
}
