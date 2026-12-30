// Test setup file for Vitest
import { EventEmitter } from 'events';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, vi } from 'vitest';
import type { ToolPanel } from '../../../shared/types/panels';
import { guardFileState } from '../../../shared/testing/fileStateGuard';
import type { JsonValue } from '../../../shared/validation/boundaryDecoder';
import { gitCeiling } from './gitCeiling';
import { DEFAULT_WAIT_TIMEOUT_MS } from './waitTimeout';

// Isolation is off (vitest.config.ts), so one worker runs many test files and
// this file runs at the start of each. Do the module reset isolation would have
// done: every module an earlier file evaluated is evaluated again, including
// the cached results of its vi.mock factories ('mock:' entries), which
// vi.resetModules() keeps. Vitest 2 exposes the cache only on its worker state.
// This file is skipped because it is the module running now.
interface CachedModule {
  exports?: unknown;
}
interface ModuleCache {
  forEach(fn: (mod: CachedModule, id: string) => void): void;
  invalidateModule(mod: CachedModule): boolean;
}
// SAFETY: Vitest 2 sets __vitest_worker__ in every test worker before setup
// files run; its moduleCache is vite-node's ModuleCacheMap, typed here to the
// two members used.
const workerState = (globalThis as { __vitest_worker__?: { moduleCache: ModuleCache } }).__vitest_worker__;
workerState?.moduleCache.forEach((mod, id) => {
  if (/\/(vitest|vite-node)\/dist\/|\/src\/test\/setup\.ts$/.test(id)) return;
  workerState.moduleCache.invalidateModule(mod);
});

// Vitest has no setting for vi.waitFor's default limit, so it is set here. `vi` outlives each file
// and this one runs again for the next: only Vitest's own function is named waitFor, so it is wrapped once.
const { waitFor } = vi;
if (waitFor.name === 'waitFor') {
  vi.waitFor = (callback, options) =>
    waitFor(callback, options instanceof Object ? { timeout: DEFAULT_WAIT_TIMEOUT_MS, ...options } : options ?? DEFAULT_WAIT_TIMEOUT_MS);
}

// Every module that imports services/database opens `${PANE_DIR}/sessions.db`
// and runs the startup migrations at import time. Point that at a scratch
// directory so a test run can never touch the developer's live ~/.pane.
process.env.PANE_DIR = mkdtempSync(join(tmpdir(), 'pane-vitest-'));

process.env.GIT_CEILING_DIRECTORIES = gitCeiling();

// Voice and model provider keys fall back to these variables when config has
// none, so a key in the developer's shell would change what tests observe.
for (const name of ['OPENROUTER_API_KEY', 'DEEPGRAM_API_KEY', 'FAL_KEY']) {
  delete process.env[name];
}

// Analytics waits for the login shell to say whether DO_NOT_TRACK is set. A test that doesn't check that starts no shell.
process.env.DO_NOT_TRACK = '0';
delete process.env.RUNPANE_TELEMETRY_DISABLED;

export const app = {
  getPath: vi.fn(() => '/mock/path'),
  getName: vi.fn(() => 'Pane'),
  getVersion: vi.fn(() => '0.1.0'),
  on: vi.fn(),
  /** Tests have no running app, so what waits for it never runs. */
  whenReady: () => new Promise<void>(() => undefined),
  focus: vi.fn(),
  setBadgeCount: vi.fn(),
};

export const globalShortcut = {
  register: vi.fn(() => true),
  unregister: vi.fn(),
};

export const Notification = { isSupported: vi.fn(() => false) };

export class Tray {
  on = vi.fn();
  setImage = vi.fn();
  setToolTip = vi.fn();
  setContextMenu = vi.fn();
  destroy = vi.fn();
}

export const Menu = {
  buildFromTemplate: vi.fn(() => ({})),
  setApplicationMenu: vi.fn(),
};

export const nativeImage = {
  createFromPath: vi.fn(() => ({})),
};

export const ipcMain = {
  handle: vi.fn(),
  on: vi.fn(),
  removeHandler: vi.fn(),
};

export const powerSaveBlocker = {
  start: vi.fn(() => 1),
  stop: vi.fn(),
  isStarted: vi.fn(() => false),
};

export const powerMonitor = Object.assign(new EventEmitter(), {
  isOnBatteryPower: vi.fn(() => false),
});

/** One end of a `MessageChannelMain`: a posted frame reaches the other end's `message` listeners. */
class MessagePortMain extends EventEmitter {
  peer: MessagePortMain | null = null;
  start = vi.fn();
  close = vi.fn();
  postMessage(data: JsonValue): void {
    this.peer?.emit('message', { data, ports: [] });
  }
}

export class MessageChannelMain {
  port1 = new MessagePortMain();
  port2 = new MessagePortMain();
  constructor() {
    this.port1.peer = this.port2;
    this.port2.peer = this.port1;
  }
}

/** A forked process the test drives: emit `message` and `exit` on it, read its `postMessage` calls. */
export const utilityProcess = {
  fork: vi.fn(() => Object.assign(new EventEmitter(), { pid: 4242, kill: vi.fn(() => true), postMessage: vi.fn() })),
};

export const BrowserWindow = Object.assign(vi.fn(), { getAllWindows: vi.fn(() => []), fromWebContents: vi.fn(() => null) });

export const webContents = { fromId: vi.fn() };

export const protocol = { handle: vi.fn() };

export const session = { fromPartition: vi.fn(() => ({ setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), cookies: { on: vi.fn(), off: vi.fn() } })) };

export const WebContentsView = vi.fn();

export const nativeTheme = {
  // SAFETY: Test stub models Electron's writable three-value themeSource property.
  themeSource: 'system' as 'system' | 'light' | 'dark',
  shouldUseDarkColors: false,
  on: vi.fn(),
  removeListener: vi.fn(),
};

export const panelManager = {
  emitPanelEvent: vi.fn(),
  getPanel: vi.fn(),
  getPanelsForSession: vi.fn((): ToolPanel[] => []),
  updatePanel: vi.fn(),
  setProgress: vi.fn(),
  commitPaused: vi.fn(),
  updateCommand: vi.fn(),
  commitProgramResume: vi.fn(async () => {}),
  onPanelDeleted: vi.fn((_listener: (panelId: string) => void) => () => {}),
};

// Set up global test environment
global.console = {
  ...console,
  // Suppress logs during tests unless debugging
  log: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

guardFileState({ afterAll, vi });
