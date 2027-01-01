import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../shared/types/panels';
import { writeUpdateJson } from '../../../packages/runpane/src/updateOperation';
import { UpdatePanelRestorer } from '../services/updateRestoration';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import { registerUpdateOperationHandlers } from './updateOperation';
import { getChatTabManager } from '../services/chatTabs';

interface RestoreFixture { root: string; panel?: ToolPanel; initialized: boolean; initialize: ReturnType<typeof vi.fn>; verify: ReturnType<typeof vi.fn> }
const fixture: RestoreFixture = { root: '', initialized: false, initialize: vi.fn(), verify: vi.fn() };
let restorer: UpdatePanelRestorer;
beforeEach(() => {
  fixture.root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-update-restore-'));
  fixture.initialized = false;
  fixture.panel = { id: 'panel', sessionId: 'session', type: 'terminal', title: 'Agent', state: { isActive: false, customState: { agentSessionId: 'recorded', updateResumeHold: 'operation' } }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
  fixture.initialize.mockReset().mockImplementation(async () => { fixture.initialized = true; });
  fixture.verify.mockReset().mockResolvedValue({ pid: 123 });
  writeUpdateJson(path.join(fixture.root, 'updates/operation/checkpoint.json'), { bootId: 'before', panels: [{ panelId: 'panel', sessionId: 'session', resumeId: 'recorded', cwd: fixture.root, activity: 'working', priorState: { agentSessionId: 'recorded' }, eligible: true, reason: 'recorded' }] });
  restorer = new UpdatePanelRestorer(id => path.join(fixture.root, 'updates', id), 'current-boot', {
    getPanel: () => fixture.panel,
    updatePanel: async (_id, update) => { if (fixture.panel) Object.assign(fixture.panel, update); },
    isInitialized: () => fixture.initialized,
    initialize: fixture.initialize,
    verify: fixture.verify,
  });
});
afterEach(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
const restore = () => restorer.restore('operation');

describe('durable panel restoration', () => {
  it('does not report resumed before the harness confirms identity and readiness', async () => {
    let reject!: (error: Error) => void;
    fixture.verify.mockImplementation(() => new Promise((_resolve, failure) => { reject = failure; }));
    expect(await restore()).toMatchObject({ complete: false, restored: [] });
    await vi.waitFor(() => expect(fixture.verify).toHaveBeenCalledOnce());
    expect(JSON.parse(fs.readFileSync(path.join(fixture.root, 'updates/operation/restoration.json'), 'utf8'))[0].phase).toBe('claimed');
    reject(new Error('Harness rejected the conversation'));
    await vi.waitFor(async () => expect(await restore()).toMatchObject({ complete: true, restored: [{ outcome: 'needs-attention', reason: 'Harness rejected the conversation' }] }));
  });
  it('returns durable results after helper retries without spawning or re-holding the panel', async () => {
    await restore();
    await vi.waitFor(async () => expect(await restore()).toMatchObject({ complete: true, restored: [{ outcome: 'resumed' }] }));
    const first = await restore();
    expect(await restore()).toEqual(first);
    expect(fixture.initialize).toHaveBeenCalledOnce();
    expect(fixture.panel?.state.customState).not.toHaveProperty('updateResumeHold', 'operation');
  });
  it('never replays an ambiguous launch claim after a host crash', async () => {
    writeUpdateJson(path.join(fixture.root, 'updates/operation/restoration.json'), [{ panelId: 'panel', sessionId: 'session', resumeId: 'recorded', bootId: 'previous-host', phase: 'claimed', outcome: 'pending', reason: 'launch not acknowledged' }]);
    await restore();
    await vi.waitFor(async () => expect(await restore()).toMatchObject({ complete: true, restored: [{ outcome: 'needs-attention' }] }));
    expect(fixture.initialize).not.toHaveBeenCalled();
  });
  it('does not reuse a successful launch acknowledgment from an earlier host boot', () => {
    writeUpdateJson(path.join(fixture.root, 'updates/operation/restoration.json'), [{ panelId: 'panel', sessionId: 'session', resumeId: 'recorded', bootId: 'previous-host', phase: 'finished', outcome: 'resumed', reason: 'previously verified', pid: 123 }]);
    expect(restore()).toMatchObject({ complete: true, restored: [{ outcome: 'needs-attention', reason: expect.stringContaining('restarted') }] });
    expect(fixture.initialize).not.toHaveBeenCalled();
    expect(fixture.verify).not.toHaveBeenCalled();
    expect(restore().restored[0].outcome).toBe('needs-attention');
  });
});

describe('the built-in update runpane hands off to', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const argv = process.argv;
  const updater = { checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn() };
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    vi.stubEnv('APPIMAGE', '/home/me/.local/bin/pane');
    vi.useFakeTimers();
    updater.checkForUpdates.mockReset().mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: '2.4.202' } });
    updater.downloadUpdate.mockReset();
    updater.quitAndInstall.mockReset();
    vi.spyOn(getChatTabManager(), 'runningPanelIds').mockReturnValue(['working', 'asking', 'idle']);
    vi.spyOn(getChatTabManager(), 'busy').mockImplementation(panelId => panelId !== 'idle');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    process.argv = argv;
    vi.restoreAllMocks();
    Object.defineProperty(process, 'platform', platform);
  });
  const update = (...args: Array<{ yes: boolean }>) => {
    const registry = new PaneCommandRegistry();
    // SAFETY: the in-app update reads only the version and the Panes' tabs.
    registerUpdateOperationHandlers({ app: { getVersion: () => '2.4.201', isPackaged: true }, databaseService: { getAllSessions: () => [] } } as AppServices, registry, () => updater);
    return registry.invoke('runpane:update:in-app', args);
  };

  it('leaves system packages and headless daemons to their own installer and launcher', async () => {
    vi.stubEnv('APPIMAGE', undefined);
    await expect(update({ yes: true })).rejects.toMatchObject({ code: 'ERR_UPDATE_IN_APP_UNAVAILABLE', next: expect.stringContaining('sudo apt install') });
    vi.stubEnv('APPIMAGE', '/home/me/.local/bin/pane');
    process.argv = ['pane', '--daemon-headless', '--pane-dir', '/home/me/.pane_remote'];
    await expect(update()).rejects.toMatchObject({ code: 'ERR_UPDATE_IN_APP_UNAVAILABLE', next: expect.stringContaining('systemctl --user restart') });
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('downloads nothing while chats work or wait for an answer, until the person says yes', async () => {
    await expect(update({ yes: false })).rejects.toMatchObject({ code: 'ERR_UPDATE_STOPS_AGENTS', message: expect.stringContaining('2 agents'), next: expect.stringContaining('--yes') });
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(await update({ yes: true })).toEqual({ state: 'installing', fromVersion: '2.4.201', version: '2.4.202' });
  });

  it('keeps running when an agent started during the download', async () => {
    const busy = vi.spyOn(getChatTabManager(), 'busy').mockReturnValue(false);
    updater.downloadUpdate.mockImplementation(async () => { busy.mockImplementation(panelId => panelId === 'working'); });
    await expect(update({ yes: false })).rejects.toMatchObject({ code: 'ERR_UPDATE_STOPS_AGENTS', message: expect.stringContaining('1 agent that is') });
    vi.runAllTimers();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    await update({ yes: true });
    vi.runAllTimers();
    expect(updater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it('says a current Pane is current whether or not agents work', async () => {
    updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: false });
    expect(await update({ yes: false })).toEqual({ state: 'current', fromVersion: '2.4.201', version: '2.4.201' });
  });

  it('still installs for an older runpane, which cannot say yes', async () => {
    expect(await update()).toMatchObject({ state: 'installing' });
  });
});
