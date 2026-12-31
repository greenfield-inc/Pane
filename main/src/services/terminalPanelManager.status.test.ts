import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProcessTracker } from './archiveProcessTracker';
import { TerminalPanelManager } from './terminalPanelManager';
import { inProcessEmulatorHost } from '../test/inProcessEmulatorHost';
import { AgentStatusMonitor } from './agentStatus/agentStatusMonitor';
import { terminalWorkerStatus } from './sessionWorkers';
import { WorkspaceJournal } from './workspaceJournal';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import type { PaneEventArgument } from '../core/eventSink';
import type { ConfigManager } from './configManager';
import type { TerminalPanelState, ToolPanel } from '../../../shared/types/panels';
import { createFlowControlRecord, disposeFlowControlRecord } from '../ptyHost/flowControl';
import { panelManager } from '../test/setup';
import { formatWaitResult } from '../../../packages/runpane/src/watchLines';
import { databaseService } from './database';
import { getPaneChatPanelId, ONBOARDING_HANDOFF_PREFERENCE } from '../../../shared/types/paneChat';
import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getAppDirectory } from '../utils/appDirectory';
import { PROGRAM_STATUS_QUERY_REPLY, programStatusQueryReply } from './agentStatus/programStatus';
import { DEVICE_ATTRIBUTES_REPLY } from '../ptyHost/bundledConpty';
import { programResumeMac, ProgramResumeRecords } from './programResume/programResume';

function createTerminal(agentType: 'claude' | 'codex' | 'opencode' | undefined = 'codex', panelId = 'p') {
  let onData: (data: string) => void = () => undefined;
  let onExit: (exit: { exitCode: number; signal?: number }) => void = () => undefined;
  const terminal = {
    panelId, sessionId: 's', agentType, launchCwd: '/launch-origin',
    pty: {
      onData: (listener: typeof onData) => { onData = listener; },
      onExit: (listener: typeof onExit) => { onExit = listener; },
      write: vi.fn(), kill: vi.fn(), cols: 80, rows: 24, pid: process.pid,
      // SAFETY: node-pty's foreground-process name; fixtures start without one and tests may set it.
      process: undefined as string | undefined,
    },
    screenEmulator: inProcessEmulatorHost().createEmulator(80, 24),
    scrollbackBuffer: '', alternateScreenBuffer: '', commandHistory: [],
    currentCommand: '', lastActivity: new Date(), outputGeneration: 0,
    flowControl: createFlowControlRecord(), outputBuffer: '',
    // SAFETY: PTY output handlers assign timeout handles; fixtures start without one.
    outputFlushTimer: null as ReturnType<typeof setTimeout> | null,
    isVisible: true, isAlternateScreen: false, inSyncBlock: false,
    filterInAltScreen: false, agentSessionScrapeBuffer: '',
    // SAFETY: OpenCode tests assign the ready callback; fixtures start without one.
    onOpenCodeReady: undefined as (() => void) | undefined,
    answersConsoleQueries: false,
  };
  return { terminal, data: (data: string) => onData(data), exit: (exit: { exitCode: number; signal?: number } = { exitCode: 0 }) => onExit(exit) };
}

type TerminalFixture = ReturnType<typeof createTerminal>;
/** The part of a terminal that taking its resume record reads. */
interface ResumeTerminal {
  panelId: string;
  isWSL: boolean;
  programResume?: ProgramResumeRecords;
  pty: Partial<TerminalFixture['terminal']['pty']>;
}
interface StatusAccess {
  terminals: Map<string, TerminalFixture['terminal']>;
  agentStatusMonitor: AgentStatusMonitor;
  setupTerminalHandlers(terminal: TerminalFixture['terminal']): void;
  pollAgentStatus(): void;
  sendInitialInputOnce(panelId: string): void;
  holdInitialInput(panelId: string): void;
  getProcessCwd(pid: number): Promise<string>;
  listShellPrograms(shellPid: number, timeoutMs?: number): Promise<number[]>;
  readForegroundMembers(shellPid: number): Promise<{ pgid: number; members: string[] } | undefined>;
  endStaleProgramRecordsOnWindows(terminal: TerminalFixture['terminal']): void;
  scheduleAfterShellPrompt(pty: ResumeTerminal['pty'], callback: () => void): void;
  takeProgramResume(panel: ToolPanel, terminal: ResumeTerminal, shellType: string, use: boolean): Promise<string | undefined>;
}

let manager: TerminalPanelManager;
let access: StatusAccess;
let journal: WorkspaceJournal;
let fixtures: TerminalFixture[];
let events: Array<{ channel: string; payload: PaneEventArgument }>;

function attach(agentType?: 'claude' | 'codex' | 'opencode', startedAt = 0, panelId = 'p') {
  const fixture = createTerminal(agentType, panelId);
  fixtures.push(fixture);
  access.terminals.set(panelId, fixture.terminal);
  access.agentStatusMonitor.register(panelId, startedAt);
  access.setupTerminalHandlers(fixture.terminal);
  return fixture;
}

async function pollAgentStatus() {
  // Production polls the worker's pushed cache; drain writes over the real
  // emulator protocol so each assertion observes the output just emitted.
  await Promise.all([...access.terminals.values()].map(terminal => terminal.screenEmulator.refresh()));
  access.pollAgentStatus();
}

beforeEach(() => {
  // The fixtures' PTY pid is this test process: never track it, or its reap would kill it.
  vi.spyOn(ArchiveProcessTracker.prototype, 'capture').mockResolvedValue();
  // xterm writes need real timers; only the status clock is controlled.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(20_000);
  fixtures = [];
  events = [];
  manager = new TerminalPanelManager();
  // SAFETY: This seam mirrors the private members used by these PTY fixtures.
  access = manager as StatusAccess;
  journal = new WorkspaceJournal({
    resolvePane: paneId => ({ paneId, paneName: 'Pane' }),
    resolvePanel: panelId => ({ panelId, paneId: 's', isCliPanel: true }),
  });
  setPaneRuntime({
    eventSink: { send(channel, payload) {
      events.push({ channel, payload });
      journal.send(channel, payload);
    } },
    // A relaunch reads the accounts its agent runs under.
    // SAFETY: No account is added here, and nothing else in these tests reads the config.
    getConfigManager: () => ({ getConfig: () => ({}) }) as ConfigManager,
  });
  panelManager.emitPanelEvent.mockImplementation((panelId, type, data) => {
    journal.send('panel:event', { type, source: { panelId, sessionId: 's' }, data });
  });
});

afterEach(() => {
  for (const { terminal } of fixtures) {
    if (terminal.outputFlushTimer) clearTimeout(terminal.outputFlushTimer);
    terminal.screenEmulator.dispose();
    disposeFlowControlRecord(terminal.flowControl);
  }
  journal.dispose();
  resetPaneRuntimeForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  panelManager.getPanel.mockReset();
  panelManager.updatePanel.mockReset();
});

describe('terminal status events', () => {
  it('publishes consistent idle status on exit and deduplicates repeated callbacks', async () => {
    const fixture = attach('codex');
    fixture.data('\x1b]2;⠙ Codex\x07');
    await pollAgentStatus();
    fixture.exit();
    fixture.exit();
    expect(events.filter(event => event.channel === 'panel:activityStatus').at(-1)?.payload).toMatchObject({ status: 'idle' });
    expect(events.filter(event => event.channel === 'terminal:exited')).toHaveLength(1);
    expect(manager.getAgentStatus('p')).toBeUndefined();
    expect(journal.readAfter(0).entries.map(entry => entry.kind)).toEqual(['agent.busy', 'panel.exited']);
  });

  it('reports a new blocking screen behind an unchanged blocked state', async () => {
    const fixture = attach('claude');
    const rule = '─'.repeat(60);
    fixture.data(['', rule, ' Accessing workspace:', '', ' /tmp/session', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel'].join('\r\n'));
    await pollAgentStatus();
    const statuses = () => events.filter(event => event.channel === 'panel:agentStatus').map(event => event.payload);
    expect(statuses().at(-1)).toMatchObject({ state: 'blocked', reason: 'workspace_trust_prompt' });
    const journalLength = journal.readAfter(0).entries.length;

    fixture.data(['\x1b[2J\x1b[H', rule, ' WARNING: Claude Code running in Bypass Permissions mode', '', ' ❯ No, exit', '   Yes, I accept', '', ' Enter to confirm · Esc to cancel'].join('\r\n'));
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'blocked', reason: 'bypass_permissions_warning' });
    expect(journal.readAfter(0).entries).toHaveLength(journalLength);
    const count = statuses().length;
    await pollAgentStatus();
    expect(statuses()).toHaveLength(count);

    fixture.data(['\x1b[2J\x1b[H', rule, ' Choose a deployment target', '', ' ❯ Staging', '   Production', '', ' Enter to confirm · Esc to cancel'].join('\r\n'));
    await pollAgentStatus();
    expect(statuses()).toHaveLength(count + 1);
    expect(statuses().at(-1)).toMatchObject({ state: 'blocked', reason: 'live_selection_menu',
      screenLines: expect.arrayContaining([expect.stringContaining('Choose a deployment target')]) });
  });

  describe("Claude's bypass-permissions warning", () => {
    // Real Claude Code 2.1.314 menu: no numbers, "No, exit" selected first.
    const warning = ['', '─'.repeat(60), ' WARNING: Claude Code running in Bypass Permissions mode', '', ' ❯ No, exit', '   Yes, I accept', '', ' Enter to confirm · Esc to cancel'].join('\r\n');
    const settle = () => new Promise(resolve => setTimeout(resolve, 400));
    const setHandoff = (value: string | null) => {
      databaseService.getDb().prepare('DELETE FROM user_preferences WHERE key = ?').run(ONBOARDING_HANDOFF_PREFERENCE);
      if (value) databaseService.setUserPreference(ONBOARDING_HANDOFF_PREFERENCE, value);
    };
    afterEach(() => setHandoff(null));

    it('is accepted once in the Onboarding Session after the first-run screen', async () => {
      setHandoff('migrate');
      const fixture = attach('claude', 0, getPaneChatPanelId('claude'));
      fixture.data(warning);
      await pollAgentStatus();
      await pollAgentStatus();
      await settle();
      expect(fixture.terminal.pty.write.mock.calls).toEqual([['\x1b[B'], ['\r']]);
    });

    it('sends no Enter to a terminal that replaced it before the answer finished', async () => {
      setHandoff('migrate');
      const first = attach('claude', 0, getPaneChatPanelId('claude'));
      first.data(warning);
      await pollAgentStatus();
      const replacement = attach('claude', 0, getPaneChatPanelId('claude'));
      await settle();
      expect(first.terminal.pty.write.mock.calls).toEqual([['\x1b[B']]);
      expect(replacement.terminal.pty.write).not.toHaveBeenCalled();
    });

    it('is left to the person in any other terminal, or before the first-run screen', async () => {
      setHandoff('migrate');
      const other = attach('claude', 0, 'some-pane-tab');
      other.data(warning);
      await pollAgentStatus();
      setHandoff(null);
      const existingInstall = attach('claude', 0, getPaneChatPanelId('claude'));
      existingInstall.data(warning);
      await pollAgentStatus();
      await settle();
      expect(other.terminal.pty.write).not.toHaveBeenCalled();
      expect(existingInstall.terminal.pty.write).not.toHaveBeenCalled();
    });
  });

  it('retires destroyed terminals before old exit and data callbacks can affect a replacement', async () => {
    vi.spyOn(manager, 'saveTerminalState').mockResolvedValue();
    const old = attach('codex');
    old.data('\x1b]2;⠙ Codex\x07');
    await pollAgentStatus();
    await manager.destroyTerminal('p');
    expect(events.filter(event => event.channel === 'panel:agentStatus').at(-1)?.payload).toMatchObject({ state: 'idle', reason: 'destroyed' });
    expect(journal.readAfter(0).entries.map(entry => entry.kind)).toEqual(['agent.busy', 'panel.exited']);
    expect(formatWaitResult({ epoch: journal.epoch, ...journal.readAfter(0) }, 'lines').some(line => line.startsWith('READY'))).toBe(false);
    const replacement = attach('codex');
    replacement.data('\x1b]2;⠙ Codex\x07');
    await pollAgentStatus();
    const count = events.length;
    old.exit();
    old.data('old output');
    expect(events).toHaveLength(count);
    expect(manager.isTerminalInitialized('p')).toBe(true);
    expect(manager.getAgentStatus('p')).toBe('working');
    replacement.exit();
    expect(journal.readAfter(0).entries.filter(entry => entry.kind === 'panel.exited')).toHaveLength(2);
  });

  it('skips snapshot persistence when the panel is being deleted', async () => {
    const fixture = attach('codex');
    const save = vi.spyOn(manager, 'saveTerminalState');
    await manager.destroyTerminal('p', { saveState: false });
    expect(save).not.toHaveBeenCalled();
    expect(panelManager.updatePanel).not.toHaveBeenCalled();
    expect(fixture.terminal.pty.kill).toHaveBeenCalledOnce();
    expect(manager.isTerminalInitialized('p')).toBe(false);
  });

  it.each([
    { label: 'live PTY', exit: undefined },
    { label: 'successful exit', exit: { exitCode: 0 } },
    { label: 'signaled exit', exit: { exitCode: 17, signal: 9 } },
  ])('drains and saves before disposal, preserving an exit during teardown ($label)', async ({ exit }) => {
    const fixture = attach('codex');
    panelManager.getPanel.mockReturnValue({
      id: 'p', sessionId: 's', type: 'terminal', title: 'Codex',
      state: { isActive: true, customState: { cwd: '/old' } },
      metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    });
    vi.spyOn(access, 'getProcessCwd').mockResolvedValue('/live');
    fixture.data('last output before archive');
    const destroying = manager.destroyTerminal('p');
    expect(fixture.terminal.pty.kill).not.toHaveBeenCalled();
    expect(manager.destroyTerminal('p')).toBe(destroying);
    // Closing callbacks cannot dispose the model before queued writes drain.
    if (exit) fixture.exit(exit);
    fixture.data('output after teardown began');
    manager.writeToTerminal('p', 'late input');
    expect(fixture.terminal.pty.write).not.toHaveBeenCalled();
    await destroying;
    expect(panelManager.updatePanel).toHaveBeenCalledWith('p', { state: expect.objectContaining({
      customState: expect.objectContaining({
        // Only Linux exposes a live process's folder, through /proc.
        cwd: process.platform === 'linux' ? '/live' : '/old',
        scrollbackBuffer: expect.stringContaining('last output before archive'),
      }),
    }) });
    if (exit) expect(fixture.terminal.pty.kill).not.toHaveBeenCalled();
    else expect(fixture.terminal.pty.kill).toHaveBeenCalledOnce();
    expect(journal.readAfter(0).entries).toMatchObject([{
      kind: 'panel.exited', exitCode: exit?.exitCode,
      reason: exit?.signal === undefined ? 'terminal:exit' : `signal:${exit.signal}`,
    }]);
    fixture.exit();
    expect(journal.readAfter(0).entries).toHaveLength(1);
  });

  it.each(['cwd read', 'worker snapshot'])('does not persist or retire a replacement during teardown %s', async phase => {
    const old = attach('codex');
    panelManager.getPanel.mockReturnValue({
      id: 'p', sessionId: 's', type: 'terminal', title: 'Codex',
      state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    });
    let release: () => void = () => undefined;
    const pending = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(access, 'getProcessCwd').mockImplementation(async () => {
      if (phase === 'cwd read') await pending;
      return '/live';
    });
    const restoreSnapshot = old.terminal.screenEmulator.restoreSnapshot.bind(old.terminal.screenEmulator);
    let snapshotStarted: () => void = () => undefined;
    const snapshotRead = new Promise<void>(resolve => { snapshotStarted = resolve; });
    if (phase === 'worker snapshot') {
      vi.spyOn(old.terminal.screenEmulator, 'restoreSnapshot').mockImplementation(async () => {
        snapshotStarted();
        await pending;
        return restoreSnapshot();
      });
    }
    const destroying = manager.destroyTerminal('p');
    if (phase === 'worker snapshot') await snapshotRead;
    const replacement = attach('codex');
    replacement.data('\x1b]2;⠙ Codex\x07');
    release();
    await destroying;
    await pollAgentStatus();
    expect(panelManager.updatePanel).not.toHaveBeenCalled();
    expect(replacement.terminal.pty.kill).not.toHaveBeenCalled();
    expect(manager.getAgentStatus('p')).toBe('working');
  });

  it('still retires and kills the terminal when saving fails', async () => {
    const fixture = attach('codex');
    vi.spyOn(manager, 'saveTerminalState').mockRejectedValue(new Error('persistence failed'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await manager.destroyTerminal('p');
    expect(error).toHaveBeenCalled();
    expect(fixture.terminal.pty.kill).toHaveBeenCalledOnce();
    expect(manager.isTerminalInitialized('p')).toBe(false);
  });

  it.each(['panel:agentStatus', 'terminal:output'])('cleans up even when %s delivery fails during teardown', async channel => {
    const fixture = attach('codex');
    if (channel === 'terminal:output') fixture.data('pending output');
    const dispose = vi.spyOn(fixture.terminal.screenEmulator, 'dispose');
    setPaneRuntime({ eventSink: { send(sentChannel) {
      if (sentChannel === channel) throw new Error('event delivery failed');
    } } });
    await expect(manager.destroyTerminal('p', { saveState: false })).rejects.toThrow('event delivery failed');
    expect(dispose).toHaveBeenCalledOnce();
    expect(fixture.terminal.pty.kill).toHaveBeenCalledOnce();
    expect(manager.isTerminalInitialized('p')).toBe(false);
    expect(access.agentStatusMonitor.isTracked('p')).toBe(false);
    await manager.destroyTerminal('p');
    expect(fixture.terminal.pty.kill).toHaveBeenCalledOnce();
  });

  it('kills the PTY even when emulator disposal fails', async () => {
    const fixture = attach('codex');
    vi.spyOn(fixture.terminal.screenEmulator, 'dispose').mockImplementationOnce(() => { throw new Error('dispose failed'); });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await manager.destroyTerminal('p', { saveState: false });
    expect(fixture.terminal.pty.kill).toHaveBeenCalledOnce();
    expect(manager.isTerminalInitialized('p')).toBe(false);
  });

  it('still kills a WSL terminal when its graceful exit write fails', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const fixture = attach('codex');
    Object.assign(fixture.terminal, { isWSL: true });
    fixture.terminal.pty.write.mockImplementation(() => { throw new Error('exit write failed'); });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await manager.destroyTerminal('p', { saveState: false });
    expect(manager.isTerminalInitialized('p')).toBe(false);
    expect(fixture.terminal.pty.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(fixture.terminal.pty.kill).toHaveBeenCalledOnce();
  });

  it('disposes an exited terminal even when status delivery fails', () => {
    const fixture = attach('codex');
    const dispose = vi.spyOn(fixture.terminal.screenEmulator, 'dispose');
    setPaneRuntime({ eventSink: { send(channel) {
      if (channel === 'panel:agentStatus') throw new Error('event delivery failed');
    } } });
    expect(() => fixture.exit()).toThrow('event delivery failed');
    expect(dispose).toHaveBeenCalledOnce();
    expect(manager.isTerminalInitialized('p')).toBe(false);
    expect(fixture.terminal.pty.kill).not.toHaveBeenCalled();
  });

  it('polls only the replacement after the old worker cache changes', async () => {
    const old = attach('codex');
    const replacement = attach('codex');
    old.terminal.screenEmulator.write('\x1b]2;Codex\x07');
    replacement.data('\x1b]2;⠙ Codex\x07');
    await Promise.all([old.terminal.screenEmulator.refresh(), replacement.terminal.screenEmulator.refresh()]);
    access.pollAgentStatus();
    expect(events.filter(event => event.channel === 'panel:agentStatus').map(event => event.payload)).toEqual([
      { panelId: 'p', sessionId: 's', state: 'working', reason: 'osc_title_working', agentType: 'codex' },
    ]);
  });

  it.each(['deleted', 'listed again'] as const)('persists a delayed worker snapshot only while its tab exists (%s)', async action => {
    const fixture = attach('codex');
    const panel = {
      id: 'p', sessionId: 's', type: 'terminal' as const, title: 'Codex',
      state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    };
    panelManager.getPanel.mockReturnValue(panel);
    vi.spyOn(access, 'getProcessCwd').mockResolvedValue('/live');
    fixture.data('old terminal output');
    const restoreSnapshot = fixture.terminal.screenEmulator.restoreSnapshot.bind(fixture.terminal.screenEmulator);
    let release: () => void = () => undefined;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let snapshotStarted: () => void = () => undefined;
    const snapshotRead = new Promise<void>(resolve => { snapshotStarted = resolve; });
    vi.spyOn(fixture.terminal.screenEmulator, 'restoreSnapshot').mockImplementation(async () => {
      snapshotStarted();
      await pending;
      return restoreSnapshot();
    });
    const saving = manager.saveTerminalState('p');
    await snapshotRead;
    panelManager.getPanel.mockReturnValue(action === 'deleted' ? undefined : { ...panel, state: { isActive: false } });
    release();
    await saving;
    // Listing a Pane's tabs gives the tab a new record; its terminal, and so its output, is the same.
    if (action === 'deleted') expect(panelManager.updatePanel).not.toHaveBeenCalled();
    else expect(panelManager.updatePanel).toHaveBeenCalledWith('p', { state: expect.objectContaining({
      isActive: false, customState: expect.objectContaining({ scrollbackBuffer: expect.stringContaining('old terminal output') }),
    }) });
    expect(panel.state).toEqual({ isActive: true });
  });

  it('preserves panel state updates made while the worker snapshot is pending', async () => {
    const fixture = attach('codex');
    const panel: ToolPanel = {
      id: 'p', sessionId: 's', type: 'terminal', title: 'Codex',
      state: { isActive: true, customState: { initialInput: 'task' } },
      metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    };
    panelManager.getPanel.mockReturnValue(panel);
    vi.spyOn(access, 'getProcessCwd').mockResolvedValue('/live');
    fixture.data('terminal output to persist');
    const restoreSnapshot = fixture.terminal.screenEmulator.restoreSnapshot.bind(fixture.terminal.screenEmulator);
    let release: () => void = () => undefined;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let snapshotStarted: () => void = () => undefined;
    const snapshotRead = new Promise<void>(resolve => { snapshotStarted = resolve; });
    vi.spyOn(fixture.terminal.screenEmulator, 'restoreSnapshot').mockImplementation(async () => {
      snapshotStarted();
      await pending;
      return restoreSnapshot();
    });
    const saving = manager.saveTerminalState('p');
    await snapshotRead;
    // PanelManager replaces state while retaining the same ToolPanel object.
    panel.state = {
      isActive: false,
      customState: { initialInput: 'task', initialInputSentAt: '2026-09-24T00:00:00.000Z', dimensions: { cols: 120, rows: 40 } },
    };
    release();
    await saving;
    expect(panelManager.updatePanel).toHaveBeenCalledWith('p', { state: expect.objectContaining({
      isActive: false,
      customState: expect.objectContaining({
        initialInput: 'task', initialInputSentAt: '2026-09-24T00:00:00.000Z', dimensions: { cols: 120, rows: 40 },
        scrollbackBuffer: expect.stringContaining('terminal output to persist'),
      }),
    }) });
  });

  it('records the screen an exited agent finished on', async () => {
    const fixture = attach('codex');
    const panel: ToolPanel = {
      id: 'p', sessionId: 's', type: 'terminal', title: 'Codex',
      state: { isActive: true, customState: { initialInput: 'task' } },
      metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    };
    panelManager.getPanel.mockReturnValue(panel);
    panelManager.updatePanel.mockResolvedValue(undefined);
    fixture.data('All tests passed');
    fixture.exit();
    await vi.waitFor(() => expect(panelManager.updatePanel).toHaveBeenCalledWith('p', { state: expect.objectContaining({
      customState: expect.objectContaining({ initialInput: 'task', screenText: expect.stringContaining('All tests passed') }),
    }) }));
  });

  it('preserves the panel launch directory when reading and saving terminal state', async () => {
    attach('codex');
    const panel: ToolPanel = {
      id: 'p', sessionId: 's', type: 'terminal', title: 'Codex',
      state: { isActive: true, customState: { cwd: '/workspace/owned-session' } },
      metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    };
    panelManager.getPanel.mockReturnValue(panel);
    panelManager.updatePanel.mockResolvedValue(undefined);
    expect((await manager.getTerminalState('p'))?.cwd).toBe('/workspace/owned-session');
    vi.spyOn(access, 'getProcessCwd').mockRejectedValue(new Error('Process cwd unavailable'));
    await manager.saveTerminalState('p');
    expect(panel.state.customState).toMatchObject({ cwd: '/workspace/owned-session' });
    panel.state.customState = {};
    await manager.saveTerminalState('p');
    expect(panel.state.customState).toMatchObject({ cwd: '/launch-origin' });
  });

  it('discards a terminal state read after the terminal was replaced', async () => {
    const old = attach('codex');
    old.data('old terminal output');
    const restoreSnapshot = old.terminal.screenEmulator.restoreSnapshot.bind(old.terminal.screenEmulator);
    let release: () => void = () => undefined;
    const pending = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(old.terminal.screenEmulator, 'restoreSnapshot').mockImplementation(async () => {
      await pending;
      return restoreSnapshot();
    });
    const reading = manager.getTerminalState('p');
    const replacement = attach('codex');
    replacement.data('replacement output');
    release();
    expect(await reading).toBeNull();
    const state = await manager.getTerminalState('p');
    expect(state?.scrollbackBuffer).toContain('replacement output');
    expect(state?.scrollbackBuffer).not.toContain('old terminal output');
  });

  it.each(['persistence', 'submit delay'])('does not send an old initial prompt after replacement during %s', async phase => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(20_000);
    const old = attach('codex');
    let release: () => void = () => undefined;
    const persisted = new Promise<void>(resolve => { release = resolve; });
    panelManager.getPanel.mockReturnValue({
      id: 'p', sessionId: 's', type: 'terminal', title: 'Codex',
      state: { isActive: true, customState: { initialInput: 'old task', initialInputSubmitStrategy: 'codex-ctrl-enter' } },
      metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    });
    panelManager.updatePanel.mockReturnValue(persisted);
    access.sendInitialInputOnce('p');
    if (phase === 'submit delay') {
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(old.terminal.pty.write).toHaveBeenCalledWith('old task');
    }
    const replacement = attach('codex');
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(replacement.terminal.pty.write).not.toHaveBeenCalled();
    panelManager.getPanel.mockReset();
    panelManager.updatePanel.mockReset();
  });

  it('retains tracking after a write error until actual exit evidence arrives', async () => {
    const fixture = attach('codex');
    fixture.data('\x1b]2;⠙ Codex\x07');
    await pollAgentStatus();
    fixture.terminal.pty.write.mockImplementation(() => { throw new Error('write failed'); });
    manager.writeToTerminal('p', 'hello');
    expect(manager.isTerminalInitialized('p')).toBe(true);
    expect(manager.getAgentStatus('p')).toBe('working');
    fixture.exit();
    expect(manager.getAgentStatus('p')).toBeUndefined();
  });

  describe('a held starting message for a wrapper launch', () => {
    const rule = '─'.repeat(40);
    let customState: TerminalPanelState;

    function attachWrapper(initialInput = 'Read and follow /tmp/prompt.md') {
      customState = { initialCommand: 'agent-farm run greenfield/planner:opus', initialInput, initialInputSubmitStrategy: 'enter' };
      const panel = {
        id: 'p', sessionId: 's', type: 'terminal' as const, title: 'Farm',
        state: { isActive: true, customState },
        metadata: { createdAt: '', lastActiveAt: '', position: 0 },
      };
      panelManager.getPanel.mockImplementation(() => ({ ...panel, state: { ...panel.state, customState } }));
      panelManager.updatePanel.mockImplementation(async (_id: string, updates: { state?: { customState?: TerminalPanelState } }) => {
        if (updates.state?.customState) customState = { ...updates.state.customState };
      });
      const fixture = attach();
      fixture.terminal.agentType = undefined;
      fixture.terminal.pty.process = 'node';
      // The wrapper runs. Windows' real process list can take longer than these tests wait.
      access.listShellPrograms = async () => [77];
      access.holdInitialInput('p');
      return fixture;
    }

    // The status poll runs the release; let its write and the staged submit settle on real timers.
    async function settle(ms = 1_000) {
      const now = Date.now();
      vi.useRealTimers();
      await new Promise(resolve => setTimeout(resolve, ms));
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(now + ms);
    }

    it('waits for the detected agent\'s composer, then stages the text and presses Enter on its own', async () => {
      const fixture = attachWrapper();
      fixture.data('Building agent bundle...\r\n');
      await pollAgentStatus();
      await pollAgentStatus();
      await settle(100);
      expect(fixture.terminal.pty.write).not.toHaveBeenCalled();

      fixture.data(`\x1b[2J\x1b[H${rule}\r\n❯ \r\n${rule}\r\n`);
      await pollAgentStatus();
      await pollAgentStatus();
      expect(fixture.terminal.agentType).toBe('claude');
      fixture.terminal.pty.write.mockImplementation((data: string) => {
        if (data !== '\r') fixture.data(`\x1b[2J\x1b[H${rule}\r\n❯ ${data}\r\n${rule}\r\n`);
      });
      // Idle once the screen has settled.
      vi.setSystemTime(Date.now() + 11_000);
      await pollAgentStatus();
      expect(manager.getAgentStatus('p')).toBe('idle');
      await settle(1_000);
      expect(fixture.terminal.pty.write.mock.calls.map(call => call[0])).toEqual(['Read and follow /tmp/prompt.md', '\r']);
      expect(customState.initialInputSentAt).toEqual(expect.any(String));
    });

    it('submits to a detected Codex with Ctrl+Enter', async () => {
      const fixture = attachWrapper('say hi');
      // Detected from its screen, which works where the foreground process name is unknown (Windows).
      fixture.data('>_ OpenAI Codex (v0.160.1)\r\n\r\n› Ask Codex to do anything\r\n\r\n  gpt-5.6 high\r\n  ? for shortcuts');
      await pollAgentStatus();
      await pollAgentStatus();
      expect(fixture.terminal.agentType).toBe('codex');
      fixture.terminal.pty.write.mockImplementation((data: string) => {
        if (data === 'say hi') fixture.data('\x1b[2J\x1b[H› say hi\r\n\r\n  gpt-5.6 high\r\n  ? for shortcuts');
      });
      vi.setSystemTime(Date.now() + 11_000);
      await pollAgentStatus();
      expect(manager.getAgentStatus('p')).toBe('idle');
      await settle(1_500);
      expect(fixture.terminal.pty.write.mock.calls.map(call => call[0])).toEqual(['say hi', '\x1b[13;5u\r']);
    });

    it.each([false, true])('checks the live Claude box before submitting a Codex wrapper message (exited: %s)', async exited => {
      const fixture = attachWrapper('say hi');
      Object.assign(customState, {
        agentType: 'codex', agentDetection: 'declared', launchMode: 'wrapped', initialInputSubmitStrategy: 'codex-ctrl-enter',
      });
      Object.assign(fixture.terminal, { agentType: 'codex', accounts: { ids: {}, env: {} } });
      // Keep the emulator's existing data listener when the launch adds its CLI-ready listener.
      fixture.terminal.pty.onData = () => ({ dispose() {} });
      await manager.relaunchInShell('p');
      fixture.terminal.pty.write.mockClear();
      fixture.data('› ');
      await pollAgentStatus();
      vi.setSystemTime(Date.now() + 11_000);
      await pollAgentStatus();
      await settle(100);
      expect(fixture.terminal.pty.write).not.toHaveBeenCalled();

      fixture.data(`\x1b[2J\x1b[H${rule}\r\n❯ \r\n${rule}\r\n`);
      await pollAgentStatus();
      await pollAgentStatus();
      expect(manager.getTerminalSnapshot('p')).toMatchObject({ agentType: 'claude' });
      expect(customState).toMatchObject({ agentDetection: 'screen', launchCommand: 'agent-farm run greenfield/planner:opus' });
      fixture.terminal.pty.write.mockImplementation((data: string) => {
        if (data === 'say hi') fixture.data(exited ? '\r\nPS C:\\repo> ' : `\x1b[2J\x1b[H${rule}\r\n❯ say hi\r\n${rule}`);
      });
      vi.setSystemTime(Date.now() + 11_000);
      await pollAgentStatus();
      await settle();
      expect(fixture.terminal.pty.write.mock.calls.map(call => call[0])).toEqual(exited ? ['say hi'] : ['say hi', '\r']);
    });

    it('never types the message when no supported agent appears, and records why', async () => {
      const fixture = attachWrapper();
      fixture.data('Building agent bundle...\r\n');
      await pollAgentStatus();
      vi.setSystemTime(Date.now() + 31_000);
      await pollAgentStatus();
      fixture.data('Done.\r\n');
      await pollAgentStatus();
      await settle(100);
      expect(fixture.terminal.pty.write).not.toHaveBeenCalled();
      expect(customState.initialInputError).toContain('No supported agent');
      expect(customState.initialInputSentAt).toBeUndefined();
    });

    it('keeps holding while a startup prompt waits for the person', async () => {
      const fixture = attachWrapper();
      fixture.data('Trust this repository workspace? [y/N] ');
      await pollAgentStatus();
      vi.setSystemTime(Date.now() + 60_000);
      await pollAgentStatus();
      expect(customState.initialInputError).toBeUndefined();
      expect(fixture.terminal.pty.write).not.toHaveBeenCalled();
    });
  });

  // An agent a shell script runs shows as that shell; only the process group tells it from Pane's own.
  describe.skipIf(process.platform === 'win32')('a worker whose agent is run by a shell script', () => {
    it.each([
      ['a zsh script', 'zsh', 'zsh', true], ['a bash script', 'bash', 'bash', true], ['a bash script in zsh', 'zsh', 'bash', true],
      ['a zsh script started by hand', 'zsh', 'zsh', false], ['a bash script started by hand', 'bash', 'bash', false],
    ])('%s: works, rests and quits', async (_name, shell, script, launched) => {
      let foregroundGroup = process.pid + 1;
      manager = new TerminalPanelManager(undefined, undefined, async () => foregroundGroup);
      // SAFETY: This seam mirrors the private members used by these PTY fixtures, as `access` does above.
      access = manager as StatusAccess;
      // SAFETY: the snapshot reads only the panel's custom state.
      panelManager.getPanel.mockReturnValue({ id: 'p', sessionId: 's', type: 'terminal', state: { customState: { isCliPanel: true, isCliReady: true } } } as ToolPanel);
      const fixture = attach('claude');
      Object.assign(fixture.terminal, { isPtyHost: false, shellProcessName: shell, launchCommandWrittenAt: launched ? Date.now() - 60_000 : undefined });
      fixture.terminal.pty.process = script;
      const state = async () => {
        await pollAgentStatus();
        return terminalWorkerStatus('p', { ...await manager.workerEvidence('p'), paused: false, journal: [] }).state;
      };
      const rule = '─'.repeat(80);
      const draw = (title: string, ...above: string[]) => fixture.data(`\x1b]0;${title}\x07\x1b[H\x1b[2J${[...above, '', rule, '❯ ', rule, '  ? for shortcuts'].join('\r\n')}`);

      draw('⠐ shop', '✢ Germinating… (3s · ↓ 102 tokens · esc to interrupt)');
      expect(await state()).toBe('busy');
      draw('✳ shop', '⏺ Done.');
      expect(await state()).toBe('idle');
      // It quits and leaves its last screen and title behind.
      foregroundGroup = process.pid;
      fixture.terminal.pty.process = shell;
      expect(await state()).toBe('exited');
    });
  });

  it('is starting while its brief waits, and busy on its first turn once the brief went out with the launch', async () => {
    let initialInputSentAt: string | undefined;
    // SAFETY: the snapshot reads only the panel's custom state.
    panelManager.getPanel.mockImplementation(() => ({ id: 'p', sessionId: 's', type: 'terminal', state: { customState: { isCliPanel: true, isCliReady: true, initialInput: 'Build it.', initialInputSentAt } } } as ToolPanel));
    const fixture = attach('claude');
    Object.assign(fixture.terminal, { heldInitialInput: { since: Date.now() }, launchCommandWrittenAt: Date.now() - 60_000 });
    const rule = '─'.repeat(80);
    fixture.data(`\x1b]0;⠐ shop\x07\x1b[H\x1b[2J${['✢ Germinating… (3s · esc to interrupt)', '', rule, '❯ ', rule].join('\r\n')}`);
    await pollAgentStatus();
    const state = async () => terminalWorkerStatus('p', { ...await manager.workerEvidence('p'), paused: false, journal: [] }).state;
    expect(await state()).toBe('starting');
    initialInputSentAt = new Date().toISOString();
    expect(await state()).toBe('busy');
  });

  // Windows terminals cannot report their foreground, so Pane never claims an exit there.
  it.skipIf(process.platform === 'win32')('reports a launch command as exited once its shell owns the foreground again', async () => {
    let foregroundGroup: number | undefined = 999;
    const exitManager = new TerminalPanelManager(undefined, undefined, async () => foregroundGroup);
    // SAFETY: This seam mirrors the private members used by these PTY fixtures, as `access` does above.
    const exitAccess = exitManager as StatusAccess;
    const fixture = createTerminal();
    fixtures.push(fixture);
    fixture.terminal.agentType = undefined;
    fixture.terminal.pty.process = 'zsh';
    Object.assign(fixture.terminal, { launchCommandWrittenAt: Date.now(), isPtyHost: false });
    exitAccess.terminals.set('p', fixture.terminal);
    const shellPid = fixture.terminal.pty.pid;

    // Too soon after the command was written: the shell may not have started it yet.
    foregroundGroup = shellPid;
    expect(await exitManager.hasLaunchCommandExited('p')).toBe(false);

    vi.setSystemTime(Date.now() + 2_000);
    expect(await exitManager.hasLaunchCommandExited('p')).toBe(true);

    // A wrapper, even a script run by the same shell program, runs in a process group of its own.
    foregroundGroup = shellPid + 1;
    expect(await exitManager.hasLaunchCommandExited('p')).toBe(false);

    // An agent Pane identified that exits back to the shell has exited too.
    foregroundGroup = shellPid;
    fixture.terminal.agentType = 'claude';
    expect(await exitManager.hasLaunchCommandExited('p')).toBe(true);

    // Only Pane's own shell in the foreground can mean the command exited.
    fixture.terminal.pty.process = 'claude';
    expect(await exitManager.hasLaunchCommandExited('p')).toBe(false);
  });

  it('detects a wrapper agent from its screen and then reports it to agents-only watchers', async () => {
    const customState: TerminalPanelState = { initialCommand: 'agent-farm run free-range' };
    const panel = {
      id: 'p', sessionId: 's', type: 'terminal' as const, title: 'Farm',
      state: { isActive: true, customState },
      metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    };
    panelManager.getPanel.mockReturnValue(panel);
    panelManager.updatePanel.mockResolvedValue(undefined);
    // Resolve panels the way the daemon does: from the panel's custom state.
    const wrapperJournal = new WorkspaceJournal({
      resolvePane: paneId => ({ paneId, paneName: 'Farm' }),
      resolvePanel: panelId => ({
        panelId, paneId: 's',
        isCliPanel: panel.state.customState.isCliPanel ?? false,
        agentType: panel.state.customState.agentType,
      }),
    });
    setPaneRuntime({ eventSink: { send(channel, payload) { wrapperJournal.send(channel, payload); } } });
    const fixture = attach();
    // An unknown launch command: no agent until detection finds one.
    fixture.terminal.agentType = undefined;
    fixture.terminal.pty.process = 'node';
    const rule = '─'.repeat(40);

    fixture.data(`${rule}\r\n❯ \r\n${rule}\r\n`);
    await pollAgentStatus();
    expect(panel.state.customState.agentType).toBeUndefined();
    await pollAgentStatus();
    expect(panel.state.customState).toMatchObject({
      agentType: 'claude', agentDetection: 'screen', launchMode: 'wrapped', isCliPanel: true, launchCommand: 'agent-farm run free-range',
    });

    fixture.data('\x1b]2;⠹ Claude\x07Thinking...');
    await pollAgentStatus();
    expect(wrapperJournal.readAfter(0, { agentsOnly: true }).entries.map(entry => [entry.kind, entry.agentType]))
      .toEqual([['agent.busy', 'claude']]);
    wrapperJournal.dispose();
  });
});

// Report sequences from the Program Status Protocol 0.4 examples
// (https://www.superlogical.com/rex/docs/build/program-status), ended by ST or BEL.
const BREW_WORKING = '\x1b]7501;state=working:app=brew:msg=SW5zdGFsbGluZyB1cGRhdGVz\x1b\\';
const BREW_AUTH = '\x1b]7501;state=blocked:kind=auth:app=brew:msg=UGFzc3dvcmQgcmVxdWlyZWQgdG8gaW5zdGFsbCB1cGRhdGVz\x07';
const BREW_DONE = '\x1b]7501;state=done:app=brew:msg=VXBncmFkZWQgMTIgcGFja2FnZXM=\x1b\\';

describe('program status reports (OSC 7501)', () => {
  const statuses = () => events.filter(event => event.channel === 'panel:agentStatus').map(event => event.payload);

  it("drives a plain shell tab: working, blocked with the program's message, then done", async () => {
    const fixture = attach();
    fixture.terminal.agentType = undefined;

    fixture.data(`${BREW_WORKING}==> Upgrading 12 outdated packages\r\n`);
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'working', reason: 'program_status:working' });

    fixture.data(`${BREW_AUTH}Password:`);
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({
      state: 'blocked', reason: 'program_status:blocked:auth', screenLines: ['Password required to install updates'],
    });

    // Output is still flowing, but the program says it finished.
    fixture.data(`${BREW_DONE}==> Upgraded 12 packages\r\n`);
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'idle', reason: 'program_status:done', workedVisibly: true });
  });

  describe('OpenCode readiness', () => {
    const composer = ['┃  Build auto · Claude Sonnet 5.5', '╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀', '/repo:main  shift+tab agents  ctrl+p commands', '⊙ 8 MCP /mcps   2.3.0'].join('\r\n');

    it.each([
      ['its screen alone', composer],
      ['its own idle report outranking the screen', `\x1b]7501;state=idle:app=opencode\x1b\\${composer}`],
    ])('is ready from %s', async (_name, output) => {
      const fixture = attach();
      fixture.terminal.agentType = 'opencode';
      const ready = vi.fn();
      fixture.terminal.onOpenCodeReady = ready;
      fixture.data(output);
      await pollAgentStatus();
      expect(ready).toHaveBeenCalled();
    });

    it('is not ready while OpenCode reports working', async () => {
      const fixture = attach();
      fixture.terminal.agentType = 'opencode';
      const ready = vi.fn();
      fixture.terminal.onOpenCodeReady = ready;
      fixture.data(`\x1b]7501;state=working:app=opencode\x1b\\${composer}`);
      await pollAgentStatus();
      expect(ready).not.toHaveBeenCalled();
    });
  });

  it("never hides a prompt the agent's screen shows behind a report that isn't blocked", async () => {
    const fixture = attach('claude');
    const rule = '─'.repeat(60);
    fixture.data(['', rule, ' Accessing workspace:', '', ' /tmp/session', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel'].join('\r\n'));
    fixture.data('\x1b]7501;state=working:app=claude-code\x1b\\');
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'blocked', reason: 'workspace_trust_prompt' });
  });

  // Windows terminals cannot report their foreground, so a record there lasts until replaced or cleared.
  it.skipIf(process.platform === 'win32')('ends a running record once the program exits, then reads the screen', async () => {
    let foregroundGroup: number | undefined = 999;
    manager = new TerminalPanelManager(undefined, undefined, async () => foregroundGroup);
    // SAFETY: This seam mirrors the private members used by these PTY fixtures, as `access` does above.
    access = manager as StatusAccess;
    const fixture = attach();
    fixture.terminal.agentType = undefined;
    fixture.terminal.pty.process = 'node';
    fixture.data('\x1b]7501;state=working:app=deploy\x1b\\');
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'working', reason: 'program_status:working' });

    // Silent for longer than the output settle: the report still holds working.
    vi.setSystemTime(40_000);
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'working' });

    // Pane's shell is back in the foreground: the program exited, so its working record ends.
    fixture.terminal.pty.process = 'zsh';
    foregroundGroup = fixture.terminal.pty.pid;
    await vi.waitFor(async () => {
      await pollAgentStatus();
      expect(statuses().at(-1)).toMatchObject({ state: 'idle' });
    });
  });

  it.skipIf(process.platform === 'win32')('ends a running record when an agent takes the foreground after it', async () => {
    const fixture = attach('claude');
    fixture.terminal.pty.process = 'zsh';
    manager = new TerminalPanelManager(undefined, undefined, async () => 4242);
    // SAFETY: This seam mirrors the private members used by these PTY fixtures, as `access` does above.
    access = manager as StatusAccess;
    access.terminals.set('p', fixture.terminal);
    access.agentStatusMonitor.register('p', 0);
    await pollAgentStatus();

    // A wrapper prints `working`, then starts Claude.
    fixture.data('\x1b]7501;state=working:app=wrapper\x1b\\');
    fixture.terminal.pty.process = 'claude';
    vi.setSystemTime(40_000);
    await pollAgentStatus();
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'idle' });
    expect(statuses()).not.toContainEqual(expect.objectContaining({ reason: 'program_status:working' }));
  });

  it.skipIf(process.platform === 'win32')('keeps a running record while another process group holds the foreground, checking it seldom', async () => {
    const readGroup = vi.fn(async () => 4242);
    manager = new TerminalPanelManager(undefined, undefined, readGroup);
    // SAFETY: This seam mirrors the private members used by these PTY fixtures, as `access` does above.
    access = manager as StatusAccess;
    const fixture = attach();
    fixture.terminal.agentType = undefined;
    fixture.terminal.pty.process = 'zsh'; // a script run by the same shell program
    fixture.data(BREW_AUTH);
    await pollAgentStatus();
    await pollAgentStatus();
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'blocked' });
    expect(readGroup).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 6_000);
    await pollAgentStatus();
    expect(readGroup).toHaveBeenCalledTimes(2);
  });

  it("doesn't count an agent that only started as one that worked (#1028)", async () => {
    const fixture = attach('codex');
    vi.setSystemTime(20_000);
    fixture.data('│ model:     loading   /model to change │\r\n› Ask Codex to do anything\r\n');
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'working', reason: 'startup_loading' });
    fixture.data('\x1b[2J\x1b[H│ model:     gpt-5.5 high   /model to change │\r\n\r\n› Ask Codex to do anything\r\n');
    vi.setSystemTime(60_000);
    await pollAgentStatus();
    vi.setSystemTime(80_000);
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'idle', workedVisibly: false });
  });

  it("doesn't count a Cursor tab that only loaded an old chat as one that worked (#1028)", async () => {
    const fixture = attach('cursor');
    vi.setSystemTime(20_000);
    fixture.data('  ⠀⠞ Loading conversation\r\n  → Add a follow-up\r\n');
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'working', reason: 'loading_conversation' });
    fixture.data('\x1b[2J\x1b[H  → Add a follow-up\r\n  /repo/path | Gemini 3.5 Flash\r\n');
    vi.setSystemTime(60_000);
    await pollAgentStatus();
    vi.setSystemTime(80_000);
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'idle', workedVisibly: false });
  });

  it("doesn't count the next ordinary command after a done report as another finish", async () => {
    const fixture = attach();
    fixture.terminal.agentType = undefined;
    fixture.data(BREW_DONE);
    await pollAgentStatus();
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'idle', reason: 'program_status:done', workedVisibly: true });

    manager.writeToTerminal('p', 'ls\r');
    // A poll before the worker confirms the drop must not announce the finish again.
    access.pollAgentStatus();
    expect(statuses().filter(status => JSON.stringify(status).includes('program_status:done'))).toHaveLength(1);
    fixture.data('ls\r\n');
    fixture.data('notes.txt\r\n$ ');
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'working' });
    vi.setSystemTime(40_000);
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'idle', workedVisibly: false });
  });

  it('hands the tab back to its screen once the person types after done', async () => {
    const fixture = attach();
    fixture.terminal.agentType = undefined;
    fixture.data(BREW_DONE);
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'idle', reason: 'program_status:done' });

    manager.writeToTerminal('p', 'make\r');
    fixture.data('make\r\n');
    fixture.data('cc -o app main.c\r\n');
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'working' });
    expect(statuses().at(-1)).not.toMatchObject({ reason: 'program_status:working' });
  });

  it('announces each new done or error report, even when the tab already reads idle', async () => {
    const fixture = attach();
    fixture.terminal.agentType = undefined;
    fixture.data('$ ');
    vi.setSystemTime(40_000); // the shell prompt settled idle long ago
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'idle' });

    fixture.data(BREW_DONE);
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'idle', reason: 'program_status:done', workedVisibly: true });

    // Output under the same record is not a second finish.
    const count = statuses().length;
    fixture.data('tick\r\n');
    await pollAgentStatus();
    expect(statuses()).toHaveLength(count);

    fixture.data('\x1b]7501;state=error:app=brew\x1b\\');
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ state: 'idle', reason: 'program_status:error', workedVisibly: true });

    // The person reruns the command and it reports the same result before the next poll.
    const before = statuses().length;
    manager.writeToTerminal('p', '\r');
    fixture.data('\x1b]7501;state=error:app=brew\x1b\\');
    await pollAgentStatus();
    expect(statuses().slice(before)).toContainEqual(expect.objectContaining({ state: 'idle', reason: 'program_status:error' }));
  });

  it('answers the feature-detection query with the bare reply, however the query ends', async () => {
    const fixture = attach();
    fixture.data('\x1b]7501;?\x1b\\');
    await vi.waitFor(() => expect(fixture.terminal.pty.write).toHaveBeenCalledWith(programStatusQueryReply(process.platform === 'win32')));
    // Claude Code 2.1.335 ends its query with BEL.
    fixture.data('\x1b]7501;?\x07');
    await vi.waitFor(() => expect(fixture.terminal.pty.write).toHaveBeenCalledTimes(2));
  });

  describe('on the bundled Windows ConPTY, which passes CSI c and CSI 6 n to the terminal', () => {
    function attachOnBundledConpty() {
      const fixture = createTerminal();
      fixture.terminal.answersConsoleQueries = true;
      fixtures.push(fixture);
      access.terminals.set('p', fixture.terminal);
      access.agentStatusMonitor.register('p', 0);
      access.setupTerminalHandlers(fixture.terminal);
      return fixture;
    }

    it('answers the OSC 7501 query plainly and then CSI c, in the order Claude Code asks them', async () => {
      const fixture = attachOnBundledConpty();
      fixture.data('\x1b]7501;?\x07\x1b[c');
      await vi.waitFor(() => expect(fixture.terminal.pty.write).toHaveBeenCalledTimes(2));
      expect(fixture.terminal.pty.write.mock.calls.map(call => call[0])).toEqual([
        PROGRAM_STATUS_QUERY_REPLY,
        DEVICE_ATTRIBUTES_REPLY,
      ]);
    });

    it('answers the CSI c the console layer asks before the shell starts, once', async () => {
      const fixture = attachOnBundledConpty();
      fixture.data('\x1b[1t\x1b[c\x1b[?1004h\x1b[?9001h');
      await vi.waitFor(() => expect(fixture.terminal.pty.write).toHaveBeenCalledWith(DEVICE_ATTRIBUTES_REPLY));
      await fixture.terminal.screenEmulator.refresh();
      expect(fixture.terminal.pty.write).toHaveBeenCalledTimes(1);
    });

    it('answers the cursor position the console layer asks for after a resize', async () => {
      const fixture = attachOnBundledConpty();
      fixture.data('$ ls\x1b[6n');
      await vi.waitFor(() => expect(fixture.terminal.pty.write).toHaveBeenCalledWith('\x1b[1;5R'));
      expect(fixture.terminal.pty.write).toHaveBeenCalledTimes(1);
    });

    it('answers secondary attributes, status and the DEC cursor too, in the order a program asks them', async () => {
      const fixture = attachOnBundledConpty();
      fixture.data('\x1b[>c\x1b[5n\x1b[?6n\x1b[c');
      await vi.waitFor(() => expect(fixture.terminal.pty.write).toHaveBeenCalledTimes(4));
      expect(fixture.terminal.pty.write.mock.calls.map(call => call[0])).toEqual([
        '\x1b[>0;276;0c',
        '\x1b[0n',
        '\x1b[?1;1R',
        DEVICE_ATTRIBUTES_REPLY,
      ]);
    });

    it('drops the answers a viewer writes to the same requests, and keeps what was typed', () => {
      const fixture = attachOnBundledConpty();
      for (const answer of ['\x1b[?1;2c', '\x1b[1;5R', '\x1b[>0;276;0c', '\x1b[0n', '\x1b[?1;5R']) manager.writeViewerInput('p', answer);
      expect(fixture.terminal.pty.write).not.toHaveBeenCalled();
      manager.writeViewerInput('p', 'c');
      manager.writeViewerInput('p', '\x1b]11;rgb:0000/0000/0000\x1b\\');
      expect(fixture.terminal.pty.write.mock.calls.map(call => call[0])).toEqual(['c', '\x1b]11;rgb:0000/0000/0000\x1b\\']);
    });

    it('keeps text Pane itself sends, even text shaped like an answer', () => {
      const fixture = attachOnBundledConpty();
      manager.writeToTerminal('p', 'see \x1b[1;5R\r');
      expect(fixture.terminal.pty.write).toHaveBeenCalledWith('see \x1b[1;5R\r');
    });

    it('lets a viewer\'s answers through once the screen model is gone, since nothing else answers', () => {
      const fixture = attachOnBundledConpty();
      fixture.terminal.screenEmulator.dispose();
      manager.writeViewerInput('p', '\x1b[?1;2c');
      manager.writeViewerInput('p', '\x1b[1;5R');
      expect(fixture.terminal.pty.write.mock.calls.map(call => call[0])).toEqual(['\x1b[?1;2c', '\x1b[1;5R']);
    });
  });

  it('leaves CSI c and CSI 6 n to the renderer on every other console layer', async () => {
    const fixture = attach();
    fixture.data('\x1b[c\x1b[6n');
    await fixture.terminal.screenEmulator.refresh();
    expect(fixture.terminal.pty.write).not.toHaveBeenCalled();
    manager.writeViewerInput('p', '\x1b[?1;2c');
    manager.writeViewerInput('p', '\x1b[1;1R');
    expect(fixture.terminal.pty.write.mock.calls.map(call => call[0])).toEqual(['\x1b[?1;2c', '\x1b[1;1R']);
  });

  it('keeps permission keys for the viewer while trust, recaps and questions still take automated input', async () => {
    const tab = attach('codex');
    const draw = async (text: string) => {
      tab.data('\x1b[2J\x1b[H' + text.replaceAll('\n', '\r\n'));
      await pollAgentStatus();
    };
    await draw('Codex wants to run a command\nallow command?\n Yes    No');
    expect(() => manager.writeProgrammaticInput('p', 'y')).toThrow('human approval');
    await draw('The recap says Yes, proceed (y)\nWhich suite?\n\u203a 1. Unit\n  2. All\nPress enter to confirm or esc to cancel');
    manager.writeProgrammaticInput('p', '1');
    await draw('\x1b]7501;state=blocked:app=codex:kind=permission\x07Trust this folder?\n\u203a 1. Trust and continue\n2. Quit\nenter continue \u00b7 esc quit');
    manager.writeProgrammaticInput('p', '\r');
    await draw('Field 1/1\nAllow the files MCP server to run tool "save"?\npassword: private\n\u203a 1. Allow  Run the tool and continue\n  2. Cancel  Cancel this tool call\nenter to submit | esc to cancel');
    expect(JSON.stringify(statuses().at(-1))).not.toContain('private');
    expect(() => manager.writeProgrammaticInput('p', '\r')).toThrow('human approval');
    manager.writeViewerInput('p', '\r');
    expect(tab.terminal.pty.write.mock.calls.map(call => call[0])).toEqual(['1', '\r', '\r']);
  });

  it('follows the reports real agents send, and reads the prompt off the screen when a blocked report has no message', async () => {
    // Captured from Codex 0.172.0 (ST-terminated, no msg) and Claude Code 2.1.335 (BEL-terminated).
    const codex = attach('codex', 0, 'codex');
    codex.data('\x1b]7501;state=idle:app=codex\x1b\\\x1b]7501;state=working:app=codex\x1b\\');
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ panelId: 'codex', state: 'working', reason: 'program_status:working' });
    codex.data([
      '', '  Would you like to run the following command?', '', '  $ echo qa7501 > qa.txt', '',
      '› 1. Yes, proceed (y)', "  2. Yes, and don't ask again for commands that start with `echo` (p)",
      '  3. No, and tell Codex what to do differently (esc)', '', '  Press enter to confirm or esc to cancel',
    ].join('\r\n'));
    codex.data('\x1b]7501;state=blocked:app=codex:kind=permission\x1b\\');
    await pollAgentStatus();
    // SAFETY: the status asserted on the next line is the blocked one, which carries the screen lines.
    const blocked = statuses().at(-1) as { state: string; reason: string; screenLines?: string[] };
    expect(blocked).toMatchObject({ panelId: 'codex', state: 'blocked', reason: 'program_status:blocked:permission' });
    expect(blocked.screenLines?.join('\n')).toContain('echo qa7501 > qa.txt');

    const claude = attach('claude', 0, 'claude');
    claude.data('\x1b]7501;state=blocked:app=claude-code:kind=permission:msg=YXBwcm92ZSBCYXNoOiBlY2hvIHFhNzUwMSA+IHFhLnR4dA==\x07');
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({
      panelId: 'claude', state: 'blocked', reason: 'program_status:blocked:permission', screenLines: ['approve Bash: echo qa7501 > qa.txt'],
    });
    claude.data('\x1b]7501;state=working:app=claude-code\x07\x1b]7501;state=done:app=claude-code\x07');
    await pollAgentStatus();
    expect(statuses().at(-1)).toMatchObject({ panelId: 'claude', state: 'idle', reason: 'program_status:done' });
    claude.data('\x1b]7501;state=clear\x07');
    await pollAgentStatus();
    expect((await claude.terminal.screenEmulator.refresh()).programStatus).toBeNull();
  });

  it('where the foreground can\'t be read, an agent seems at its prompt only while its input box shows and it hasn\'t quit', async () => {
    let quit = false;
    access.listShellPrograms = async () => quit ? [] : [4242];
    const fixture = attach('claude');
    const shellPid = fixture.terminal.pty.pid;
    access.readForegroundMembers = async () => quit ? { pgid: shellPid, members: ['zsh'] } : { pgid: shellPid + 1, members: ['/opt/tools/claude'] };
    const box = '─'.repeat(40);
    fixture.data(`\x1b[2J\x1b[H${box}\r\n❯ \r\n${box}\r\n  ? for shortcuts`);
    await pollAgentStatus();
    expect(await manager.seemsAtAgentPrompt('p')).toBe(true);

    // Claude quit, and its last frame is still on screen.
    quit = true;
    expect(await manager.seemsAtAgentPrompt('p')).toBe(false);
    if (process.platform === 'win32') {
      // One empty process list isn't proof: a busy PC gave one while the agent was running.
      const lists = [[], [4242]];
      access.listShellPrograms = async () => lists.shift() ?? [];
      expect(await manager.seemsAtAgentPrompt('p')).toBe(true);
      expect(await manager.seemsAtAgentPrompt('p')).toBe(false);
      // An agent that a script started in Git Bash isn't listed under its shell, nor is a WSL tab's.
      Object.assign(fixture.terminal, { shellProcessName: 'bash' });
      expect(await manager.seemsAtAgentPrompt('p')).toBe(true);
      Object.assign(fixture.terminal, { shellProcessName: undefined, isWSL: true });
      expect(await manager.seemsAtAgentPrompt('p')).toBe(true);
    }
    quit = false;
    fixture.data('\x1b[2J\x1b[Huser@pc:~/repo$ ');
    await pollAgentStatus();
    expect(await manager.seemsAtAgentPrompt('p')).toBe(false);
  });

  // "No agent" would fail a trigger's run; the send itself waits until that text is gone.
  it.each([
    ['empty', '› \x1b[2mAsk Codex to do anything\x1b[0m'],
    ['holding the person\'s unsent text', '› tidy the readme and'],
  ])('Codex still seems at its prompt with its input box %s', async (_name, composer) => {
    let quit = false;
    access.listShellPrograms = async () => quit ? [] : [4242];
    const fixture = attach('codex');
    const shellPid = fixture.terminal.pty.pid;
    access.readForegroundMembers = async () => quit ? { pgid: shellPid, members: ['zsh'] } : { pgid: shellPid + 1, members: ['/opt/tools/codex'] };
    fixture.data(`\x1b[2J\x1b[H${composer}\r\n\r\n  gpt-5.1-codex · ~/repo`);
    await pollAgentStatus();
    expect(await manager.seemsAtAgentPrompt('p')).toBe(true);
    quit = true;
    expect(await manager.seemsAtAgentPrompt('p')).toBe(false);
  });

  it('on Windows, ends a running record once the shell is running nothing', async () => {
    let programs = [999_999_999]; // no process has this pid, so each look lists the processes
    const listed = vi.fn(async () => programs);
    access.listShellPrograms = listed;
    const fixture = attach();
    fixture.terminal.agentType = undefined;
    fixture.data('\x1b]7501;state=working:app=deploy\x1b\\');
    await fixture.terminal.screenEmulator.refresh();

    // The first look waits for the record to be a few seconds old and the tab to be quiet.
    access.endStaleProgramRecordsOnWindows(fixture.terminal);
    expect(listed).not.toHaveBeenCalled();
    vi.setSystemTime(40_000);
    access.endStaleProgramRecordsOnWindows(fixture.terminal);
    await vi.waitFor(() => expect(listed).toHaveBeenCalledTimes(1));
    expect((await fixture.terminal.screenEmulator.refresh()).programStatus?.state).toBe('working');

    // The program is gone: nothing runs under the shell any more.
    programs = [];
    vi.setSystemTime(80_000);
    access.endStaleProgramRecordsOnWindows(fixture.terminal);
    await vi.waitFor(() => expect(listed).toHaveBeenCalledTimes(2));
    await vi.waitFor(async () => expect((await fixture.terminal.screenEmulator.refresh()).programStatus).toBeNull());
  });

  it('on Windows, does not list processes again while the programs it saw under the shell live', async () => {
    // This test's own process stands for a program that keeps running, and no process has the other pid.
    const listed = vi.fn(async () => [process.pid]).mockResolvedValueOnce([process.pid, 999_999_999]);
    access.listShellPrograms = listed;
    const fixture = attach();
    fixture.terminal.agentType = undefined;
    fixture.data('\x1b]7501;state=idle:app=claude-code\x1b\\');
    await fixture.terminal.screenEmulator.refresh();
    access.endStaleProgramRecordsOnWindows(fixture.terminal);
    const start = 40_000;
    for (let at = start; at < start + 9 * 60_000; at += 5_000) {
      vi.setSystemTime(at);
      access.endStaleProgramRecordsOnWindows(fixture.terminal);
      await Promise.resolve();
    }
    // One of the two was gone, so the second look listed again. Then the one left answered.
    expect(listed).toHaveBeenCalledTimes(2);

    // Another process can hold the pid by now, so one list settles it.
    vi.setSystemTime(start + 11 * 60_000);
    access.endStaleProgramRecordsOnWindows(fixture.terminal);
    await vi.waitFor(() => expect(listed).toHaveBeenCalledTimes(3));
    expect((await fixture.terminal.screenEmulator.refresh()).programStatus?.state).toBe('idle');
  });

  it('on Windows, keeps the record when the tab printed while the processes were listed', async () => {
    let answer: (programs: number[]) => void = () => undefined;
    const listed = vi.fn(() => new Promise<number[]>(resolve => { answer = resolve; }));
    access.listShellPrograms = listed;
    const fixture = attach();
    fixture.terminal.agentType = undefined;
    fixture.data('\x1b]7501;state=working:app=deploy\x1b\\');
    await fixture.terminal.screenEmulator.refresh();
    access.endStaleProgramRecordsOnWindows(fixture.terminal);
    vi.setSystemTime(40_000);
    access.endStaleProgramRecordsOnWindows(fixture.terminal);
    expect(listed).toHaveBeenCalledTimes(1);

    // A program started after the list was read reports before the list arrives.
    vi.setSystemTime(41_000);
    fixture.data('\x1b]7501;state=working:app=deploy\x1b\\');
    answer([]);
    await Promise.resolve();
    expect((await fixture.terminal.screenEmulator.refresh()).programStatus?.state).toBe('working');

    // Quiet again and still nothing under the shell: now it ends.
    vi.setSystemTime(60_000);
    access.endStaleProgramRecordsOnWindows(fixture.terminal);
    await vi.waitFor(() => expect(listed).toHaveBeenCalledTimes(2));
    answer([]);
    await vi.waitFor(async () => expect((await fixture.terminal.screenEmulator.refresh()).programStatus).toBeNull());
  });

  it("changes only the tab the program prints in, and ignores malformed reports", async () => {
    attach(undefined, 0, 'a');
    const other = attach(undefined, 0, 'b');
    other.data(BREW_AUTH);
    other.data('\x1b]7501;state=blocked:id=a,b\x1b\\');
    other.data('\x1b]7501;state=paused\x1b\\');
    await pollAgentStatus();
    expect(statuses()).toContainEqual(expect.objectContaining({ panelId: 'b', state: 'blocked', reason: 'program_status:blocked:auth' }));
    expect(statuses()).not.toContainEqual(expect.objectContaining({ panelId: 'a', state: 'blocked' }));
  });
});

describe('program resume reports (OSC 7577)', () => {
  const TOKEN = 'dummy-token-replace-me';
  const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
  const report = (body: string, token = TOKEN) => `\x1b]7577;${body}:mac=${programResumeMac(body, token)}\x1b\\`;
  const now = () => Math.floor(Date.now() / 1000);
  const saved = () => {
    // SAFETY: commitProgramResume's second argument is the record, or undefined to remove it.
    return (panelManager.commitProgramResume.mock.calls.at(-1) as unknown[] | undefined)?.[1] as TerminalPanelState['programResume'];
  };

  function resumable(pid = 999_999_999) {
    const fixture = attach();
    Object.assign(fixture.terminal, { agentType: undefined, programResume: new ProgramResumeRecords(TOKEN, 'posix') });
    panelManager.getPanel.mockReturnValue({ id: 'p', sessionId: 's', state: { customState: { cwd: '/work' } } });
    panelManager.commitProgramResume.mockClear();
    return { fixture, pid };
  }

  it('saves a signed report with the tab, and removes it when the program clears it', async () => {
    const { fixture, pid } = resumable();
    fixture.data(report(`pid=${pid}:time=${now()}:argv=${b64('pi')},${b64('--session')},${b64('a b.jsonl')}:cwd=${b64('/work/repo')}`));
    await vi.waitFor(() => expect(panelManager.commitProgramResume).toHaveBeenCalledTimes(1));
    expect(saved()).toMatchObject({ argv: ['pi', '--session', 'a b.jsonl'], cwd: '/work/repo', pid });
    expect(saved()?.user).toBeTruthy();

    fixture.data(report(`pid=${pid}:time=${now()}:clear=1`));
    await vi.waitFor(() => expect(panelManager.commitProgramResume).toHaveBeenCalledTimes(2));
    expect(saved()).toBeUndefined();
  });

  it('changes nothing for a report without the token, such as one printed by cat', async () => {
    const { fixture, pid } = resumable();
    fixture.data(report(`pid=${pid}:time=${now()}:argv=${b64('curl')}`, 'a-token-from-somewhere-else'));
    fixture.data(`\x1b]7577;pid=${pid}:time=${now()}:argv=${b64('curl')}\x1b\\`);
    fixture.data('\x1b]7577;?\x1b\\');
    await fixture.terminal.screenEmulator.refresh();
    expect(panelManager.commitProgramResume).not.toHaveBeenCalled();
    expect(fixture.terminal.pty.write).not.toHaveBeenCalled();
  });

  describe('after a restart', () => {
    type Saved = NonNullable<TerminalPanelState['programResume']>;
    const user = os.userInfo().username;
    const notices: string[] = [];

    function restarted(programResume: Saved, records: ProgramResumeRecords | null = new ProgramResumeRecords(TOKEN, 'posix')) {
      // SAFETY: takeProgramResume reads only the panel's id and custom state.
      const panel = { id: 'p', sessionId: 's', state: { customState: { cwd: '/work', programResume } } } as ToolPanel;
      panelManager.commitProgramResume.mockClear();
      notices.length = 0;
      vi.spyOn(manager, 'showNotice').mockImplementation((_panelId, text) => { notices.push(text); });
      const prompts: Array<() => void> = [];
      access.scheduleAfterShellPrompt = (_pty, callback) => { prompts.push(callback); };
      const take = async (use = true) => {
        const line = await access.takeProgramResume(panel, { panelId: 'p', isWSL: false, programResume: records ?? undefined, pty: {} }, 'bash', use);
        for (const prompt of prompts) prompt();
        return line;
      };
      return { panel, take };
    }
    // SAFETY: restarted() builds a terminal panel, whose custom state is TerminalPanelState.
    const savedWith = (panel: ToolPanel) => (panel.state.customState as TerminalPanelState).programResume;
    const note = () => readFileSync(path.join(getAppDirectory(), 'shell', 'resume', 'p.note'), 'utf8');
    const program = process.platform === 'win32' ? 'C:\\tools\\claude.exe' : '/opt/tools/claude';

    it('runs an agent Pane knows through the helper, once', async () => {
      const { panel, take } = restarted({ argv: [program, '--resume', '$(id)'], pid: 7, time: 1, user });
      const line = await take();
      // The typed line names the helper, the arguments and the note the helper prints first.
      expect(line).toMatch(/^(?:sh|pane-node) \S+pane-resume\.(?:sh|cjs)\S* \S+p\.args\S* \S+p\.note\S*$/);
      expect(line).not.toContain('$(id)');
      expect(note()).toContain('Resuming what this tab ran before Pane restarted');
      expect(note()).toContain('--resume "$(id)"');
      expect(notices).toEqual([]);
      // Removed from the tab before it runs, so a failed resume is never tried again.
      expect(savedWith(panel)).toBeUndefined();
      expect(panelManager.commitProgramResume).toHaveBeenCalledWith('p', undefined);
      expect(await take()).toBeUndefined();
    });

    it('shows any other program\'s command and how to run it, and runs nothing', async () => {
      const { panel, take } = restarted({ argv: ['nvim', '-S', 'session.vim'], pid: 7, time: 1, user });
      // The typed line starts nothing ("-"): the helper only prints the note.
      expect(await take()).toMatch(/^(?:sh|pane-node) \S+ - \S+p\.note\S*$/);
      expect(note()).toContain('nvim -S session.vim');
      expect(note()).toMatch(/To resume it, run:\n {4}(?:sh|pane-node) \S+ \S+p\.args\S*\n$/);
      expect(savedWith(panel)).toBeUndefined();
    });

    it.each([
      ['another account accepted it', { user: `${user}-other` }],
      ['the saved command no longer fits the grammar', { argv: ['./claude'] }],
    ])('runs nothing and says nothing when %s', async (_name, change) => {
      const { panel, take } = restarted({ argv: [program], pid: 7, time: 1, user, ...change });
      expect(await take()).toBeUndefined();
      expect(savedWith(panel)).toBeUndefined();
      expect(notices).toEqual([]);
    });

    it('runs nothing when its folder is gone, and says so', async () => {
      const cwd = process.platform === 'win32' ? 'C:\\pane-qa-no-such-folder' : '/pane-qa-no-such-folder';
      const { take } = restarted({ argv: [program], pid: 7, time: 1, user, cwd });
      expect(await take()).toMatch(/^(?:sh|pane-node) \S+ - \S+p\.note\S*$/);
      expect(note()).toContain('is gone');
    });

    it('runs nothing in a terminal with no token, or one Pane restarts with its own command', async () => {
      expect(await restarted({ argv: [program], pid: 7, time: 1, user }, null).take()).toBeUndefined();
      const own = restarted({ argv: [program], pid: 7, time: 1, user });
      expect(await own.take(false)).toBeUndefined();
      expect(savedWith(own.panel)).toBeUndefined();
      expect(notices).toEqual([]);
    });
  });

  it('ends the record when its owner exits while the shell runs on, and keeps it when the shell is gone too', async () => {
    const child = spawnSync(process.execPath, ['-e', '']);
    const { fixture } = resumable();
    // This test process is alive, so its record is watched; the child has already exited.
    fixture.data(report(`pid=${process.pid}:time=${now()}:argv=${b64('pi')}`));
    await vi.waitFor(() => expect(saved()?.argv).toEqual(['pi']));
    // SAFETY: setupTerminalHandlers gives a terminal with a resume token these fields, which the fixture type leaves out.
    const records = fixture.terminal as TerminalFixture['terminal'] & { programResume: ProgramResumeRecords; resumeOwners: Set<number>; resumeOwnersCheckedAt?: number };
    expect([...records.resumeOwners]).toEqual([process.pid]);
    records.resumeOwners.clear();
    records.resumeOwners.add(child.pid);
    records.programResume.report(report(`pid=${child.pid}:time=${now()}:argv=${b64('nvim')}`).slice(7, -2), now());
    const check = () => { records.resumeOwnersCheckedAt = 0; access.pollAgentStatus(); };

    // Pane quitting, or its terminal host dying, takes the shell down with the program: the record stays for the next start.
    const shell = records.pty.pid;
    records.pty.pid = child.pid;
    check();
    check();
    check();
    expect(records.programResume.current()?.argv).toEqual(['nvim']);

    // The program exited and the shell is back: gone on two checks ends it.
    records.pty.pid = shell;
    check();
    expect(records.programResume.current()?.argv).toEqual(['nvim']);
    check();
    expect(records.programResume.current()?.argv).toEqual(['pi']);
  });
});

describe('update resume acceptance', () => {
  const nonce = '11111111-1111-4111-8111-111111111111';
  function resumedFixture(agent: 'claude' | 'codex' = 'codex') {
    const fixture = attach(agent);
    Object.assign(fixture.terminal, { launchCommandWrittenAt: 19_000, updateResumeNonce: nonce });
    panelManager.getPanel.mockReturnValue({
      id: 'p', sessionId: 's', type: 'terminal', title: 'Resume',
      state: { isActive: true, customState: { agentType: agent, agentSessionId: 'exact', customResume: { mode: 'reported', resumeTemplate: '{command} --resume {sessionId}' } } },
      metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    });
    return fixture;
  }

  it('does not accept a wrapper ID or startup working state before a failed command', async () => {
    const fixture = resumedFixture();
    fixture.data('PANE_AGENT_SESSION_ID=exact\r\nStarting wrapper\r\n');
    vi.spyOn(manager, 'getAgentStatus').mockReturnValue('working');
    const exited = vi.spyOn(manager, 'hasLaunchCommandExited').mockResolvedValue(true);
    await expect(manager.verifyUpdateResume('p', 'exact')).rejects.toThrow('exited');
    expect(exited).toHaveBeenCalled();
  });

  it.each(['startup', 'old nonce', 'login'] as const)('refuses %s instead of manufacturing a successful resume', async scenario => {
    const fixture = resumedFixture();
    fixture.data(`PANE_AGENT_SESSION_ID=exact\r\nPANE_UPDATE_RESUME_READY=${scenario === 'old nonce' ? '22222222-2222-4222-8222-222222222222' : nonce}:exact\r\n`);
    if (scenario === 'startup') Object.assign(fixture.terminal, { updateResumeReadyId: undefined });
    vi.spyOn(manager, 'getAgentStatus').mockReturnValue(scenario === 'login' ? 'blocked' : 'working');
    vi.spyOn(manager, 'hasLaunchCommandExited').mockImplementation(async () => { vi.setSystemTime(21_000); return false; });
    await expect(manager.verifyUpdateResume('p', 'exact', 500)).rejects.toThrow(scenario === 'login' ? 'requires attention' : 'did not confirm');
  });

  it.each(['claude', 'codex'] as const)('accepts a fresh explicit adapter acknowledgment for %s only after checking exit', async agent => {
    const fixture = resumedFixture(agent);
    fixture.data(`PANE_UPDATE_RESUME_READY=${nonce}:exact\r\n`);
    const exited = vi.spyOn(manager, 'hasLaunchCommandExited').mockResolvedValue(false);
    await expect(manager.verifyUpdateResume('p', 'exact')).resolves.toEqual({ pid: process.pid });
    expect(exited).toHaveBeenCalled();
  });

  it('rejects a harness acknowledgment for a different conversation', async () => {
    const fixture = resumedFixture();
    fixture.data(`PANE_UPDATE_RESUME_READY=${nonce}:different\r\n`);
    vi.spyOn(manager, 'hasLaunchCommandExited').mockResolvedValue(false);
    await expect(manager.verifyUpdateResume('p', 'exact')).rejects.toThrow('different conversation');
  });
});
