import * as claudeTranscripts from './claudeSessionTranscript';
import * as pty from '@lydell/node-pty';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAppDirectory } from '../utils/appDirectory';
import { quoteShellWord } from './agents/shellWord';
import type { ConfigManager } from './configManager';
import { resetPaneRuntimeForTests, setPaneRuntime, type PtyHostRuntime } from '../core/runtime';
import { createFanoutEventSink, type PaneEventArgument } from '../core/eventSink';
import { createFlowControlRecord, disposeFlowControlRecord, type FlowControlRecord } from '../ptyHost/flowControl';
import type { RemoteTerminalEmulator } from './terminalEmulatorClient';
import type { RestoreSnapshot } from './terminalEmulatorHost';
import { inProcessEmulatorHost } from '../test/inProcessEmulatorHost';
import type { TerminalPanelState, ToolPanel } from '../../../shared/types/panels';
import type { TerminalResizeOptions, TerminalSizeAnswer } from '../../../shared/types/terminalSize';
import { MISSION_CONTROL_VIEWER_PREFIX } from '../../../shared/types/missionControl';
import * as openCodeLaunch from './agents/opencodeLaunch';
import * as claudePrompts from './claudePrompts';

import { TerminalPanelManager, relaunchLogDetail } from './terminalPanelManager';
import { databaseService } from './database';
import { ShellDetector } from '../utils/shellDetector';
import * as shellPathUtils from '../utils/shellPath';
import { panelManager } from '../test/setup';
import { RunCommandManager } from './runCommandManager';
import type { DatabaseService } from '../database/database';
import * as processTree from '../utils/processTree';
import { ArchiveProcessTracker, type ArchiveProcessIdentity, type ArchiveProcessObservation } from './archiveProcessTracker';
import { spawnDetachedWorkerPty, type DetachedWorkerPty } from '../test/detachedWorkerPty';
import { newSessionFirstMessagePrompt } from '../../../shared/types/paneChat';

vi.spyOn(panelManager, 'emitPanelEvent');
vi.spyOn(panelManager, 'getPanel');
vi.spyOn(panelManager, 'updatePanel');

type TerminalUnderTest = {
  pty: {
    cols: number;
    rows: number;
    pause: ReturnType<typeof vi.fn>;
    resume: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    write: ReturnType<typeof vi.fn>;
    kill: ReturnType<typeof vi.fn>;
    pid?: number;
    process?: string;
    onExit: ReturnType<typeof vi.fn>;
  };
  isPtyHost: boolean;
  isWSL?: boolean;
  shellProcessName?: string;
  panelId: string;
  sessionId: string;
  scrollbackBuffer: string;
  alternateScreenBuffer: string;
  screenEmulator?: RemoteTerminalEmulator;
  lastActivity: Date;
  lastOutputAt?: Date;
  outputGeneration: number;
  wslContext: null;
  flowControl: FlowControlRecord;
  outputBuffer: string;
  outputFlushTimer: ReturnType<typeof setTimeout> | null;
  isVisible: boolean;
  isAlternateScreen: boolean;
  inSyncBlock: boolean;
  agentType?: 'claude' | 'codex' | 'cursor' | 'opencode' | 'agy' | 'pi';
  agentSessionScrapeBuffer: string;
  capturedAgentSessionId?: string;
  sessionIdLogFile?: string;
  agentSessionAnsiTail?: string;
  loggedSessionIdReadInFlight?: boolean;
  launchId?: string;
  launchCommandWrittenAt?: number;
  agentProbe?: unknown;
  bracketedPasteMode?: boolean;
  heldInput?: string[];
};

type FlushOutputBufferAccess = {
  flushOutputBuffer(terminal: TerminalUnderTest): void;
};

type VisibilityAccess = {
  terminals: Map<string, TerminalUnderTest>;
  setVisibility(panelId: string, isVisible: boolean, viewerId?: string): void;
  clearVisibilityViewersByPrefix(prefix: string): void;
  pruneVisibilityViewersByPrefix(prefix: string, staleAfterMs: number): void;
  acknowledgeBytes(panelId: string, bytesConsumed: number, viewerId?: string): void;
  writeTerminalReply(panelId: string, data: string, viewerId?: string): { delivered: boolean };
};

type SnapshotAccess = {
  terminals: Map<string, TerminalUnderTest>;
  getTerminalSnapshot(panelId: string): ReturnType<TerminalPanelManager['getTerminalSnapshot']>;
  getTerminalState(panelId: string): ReturnType<TerminalPanelManager['getTerminalState']>;
};

type ResizeAccess = {
  terminals: Map<string, TerminalUnderTest>;
  resizeTerminal(
    panelId: string,
    cols: number,
    rows: number,
    options?: TerminalResizeOptions & { label?: string },
  ): Promise<TerminalSizeAnswer | null>;
};

type InitialInputAccess = {
  /** Asks the system for the foreground program: a test with a made-up shell answers it. */
  isShellBackAtPrompt: () => Promise<boolean>;
  terminals: Map<string, TerminalUnderTest>;
  sendInitialInputOnce(panelId: string): void;
  deliverPendingInitialInput(panelId: string): void;
  registerAgentStatusPanel(terminal: TerminalUnderTest): void;
  pollAgentStatus(): void;
  getLastOutputAt(panelId: string): string | undefined;
  getOutputGeneration(panelId: string): number;
};

type HandlerAccess = {
  terminals: Map<string, TerminalUnderTest>;
  setupTerminalHandlers(terminal: TerminalUnderTest): void;
};

type LaunchCommandAccess = {
  resolveCliLaunchCommand(panelId: string, initialCommand: string, customState: TerminalPanelState, shellType?: string, isWSL?: boolean): {
    commandToRun: string;
    customState: TerminalPanelState;
    isCliCommand: boolean;
  };
};

type AgentSessionCaptureAccess = {
  terminals: Map<string, TerminalUnderTest>;
  captureAgentSessionId(terminal: TerminalUnderTest, output: string): void;
  saveTerminalState(panelId: string): Promise<void>;
};

type DestroyAllAccess = {
  terminals: Map<string, TerminalUnderTest>;
  destroyAllTerminals(): void;
  flushOutputBuffer(terminal: TerminalUnderTest): void;
};

type ShellPromptSchedulerAccess = {
  scheduleAfterShellPrompt(ptyProcess: TerminalUnderTest['pty'] & {
    onData(listener: (data: string) => void): { dispose(): void };
  }, callback: () => void): void;
};

type HeldInputAccess = {
  releaseHeldInput(terminal: TerminalUnderTest, first?: string): void;
};

function testAccess<Access>(manager: TerminalPanelManager | RunCommandManager): Access {
  // SAFETY: Each access type above mirrors the exact private members exercised
  // by its tests; this helper keeps that deliberate test-only seam in one place.
  return manager as Access;
}

function partialMock<Contract>(implementation: Partial<Contract>): Contract {
  // SAFETY: Each test stub implements every ConfigManager member reached by
  // the scenario; an unexpected call fails immediately instead of escaping.
  return implementation as Contract;
}

/** The agent echoes every staged write, as a TUI redraws its composer. */
function echoStagedWrites(terminal: TerminalUnderTest): void {
  terminal.pty.write.mockImplementation((data: string) => {
    if (data === '\r' || data === '\x1b[13;5u\r') return;
    terminal.outputGeneration += 1;
    terminal.lastOutputAt = new Date();
  });
}

// Direct Claude launches get Pane's --settings file (its hooks are tested in claudePrompts); these tests read the rest of the command.
beforeEach(() => {
  vi.spyOn(claudePrompts, 'withClaudePromptHooks').mockImplementation((_panelId, command) => command);
  // Launch resolution checks Claude transcripts on disk; keep the developer's ~/.claude out of it.
  vi.spyOn(claudeTranscripts, 'canReadClaudeTranscripts').mockReturnValue(false);
});

function createTerminal(overrides: Partial<TerminalUnderTest> = {}): TerminalUnderTest {
  return {
    pty: {
      cols: 80,
      rows: 24,
      pause: vi.fn(),
      resume: vi.fn(),
      resize: vi.fn(),
      write: vi.fn(),
      kill: vi.fn(),
      onExit: vi.fn(() => ({ dispose: vi.fn() })),
    },
    accounts: { ids: {}, env: {} },
    isPtyHost: false,
    panelId: 'panel-1',
    sessionId: 'session-1',
    scrollbackBuffer: '',
    alternateScreenBuffer: '',
    lastActivity: new Date(),
    outputGeneration: 0,
    wslContext: null,
    flowControl: createFlowControlRecord(),
    outputBuffer: 'hello from terminal',
    outputFlushTimer: null,
    isVisible: true,
    isAlternateScreen: false,
    inSyncBlock: false,
    agentSessionScrapeBuffer: '',
    ...overrides,
  };
}

describe('strict archive process teardown', () => {
  it('retains surviving descendants after real terminal/run-command map retirement and retries them', async () => {
    const manager = new TerminalPanelManager();
    const terminal = createTerminal({ outputBuffer: '' });
    terminal.pty.pid = 1000001;
    terminal.outputFlushTimer = setTimeout(() => {}, 60000);
    const dispose = vi.fn();
    terminal.screenEmulator = partialMock<RemoteTerminalEmulator>({ dispose });
    testAccess<SnapshotAccess>(manager).terminals.set(terminal.panelId, terminal);
    const commands = new RunCommandManager(partialMock<DatabaseService>({}));
    const runKill = vi.fn();
    // SAFETY: This fixture supplies precisely the process members consumed by
    // archive PID collection and retirement, without starting a real PTY host.
    const access = testAccess<{ processes: Map<string, Array<{ process: { pid: number; kill: () => void } }>> }>(commands);
    access.processes.set(terminal.sessionId, [{ process: { pid: 1000003, kill: runKill } }]);
    const birth = (n: number) => process.platform === 'win32' ? String(100 + n) : `2026-10-03T00:00:0${n}Z`;
    let table: ArchiveProcessObservation[] = [
      { pid: 1000001, parent: 0, started: birth(1), exited: false },
      { pid: 1000002, parent: 1000001, started: birth(2), exited: false },
      { pid: 1000003, parent: 0, started: birth(3), exited: false },
      { pid: 1000004, parent: 1000003, started: birth(4), exited: false },
    ];
    let persisted: ArchiveProcessIdentity[] = [];
    const save = (identities: ArchiveProcessIdentity[]) => { persisted = structuredClone(identities); };
    const read = async () => table;
    const failedKill = vi.fn(async () => {});
    const tracker = new ArchiveProcessTracker([], save, read, failedKill);
    await tracker.capture([
      ...(manager.getSessionPids().get(terminal.sessionId) ?? []),
      ...commands.getArchiveProcessPids(terminal.sessionId),
    ]);
    expect(persisted).toHaveLength(4);
    terminal.pty.kill.mockImplementation(() => { table = table.filter(item => item.pid !== 1000001); });
    runKill.mockImplementation(() => { table = table.filter(item => item.pid !== 1000003); });
    // destroyTerminal snapshots the real process table (PowerShell CIM on Windows); the archive tracker above owns these fake PIDs.
    const destroyCapture = vi.spyOn(ArchiveProcessTracker.prototype, 'capture').mockResolvedValue();
    try {
      await manager.retireSessionTerminalsForArchive(terminal.sessionId);
    } finally {
      destroyCapture.mockRestore();
    }
    await commands.retireRunCommandsForArchive(terminal.sessionId);
    expect(manager.getSessionPids().size).toBe(0);
    expect(commands.getArchiveProcessPids(terminal.sessionId)).toEqual([]);
    expect(dispose).toHaveBeenCalledOnce();
    expect(terminal.outputFlushTimer).toBeNull();
    await tracker.terminateSurvivors();
    await expect(tracker.verifyExited(0)).rejects.toThrow('1000002, 1000004');
    expect(persisted.map(item => item.pid)).toEqual([1000002, 1000004]);
    // Retry after restart has only persisted identities; maps are already empty.
    const retryKill = vi.fn(async (_identities: readonly ArchiveProcessIdentity[]) => { table = []; });
    const retry = new ArchiveProcessTracker(persisted, save, read, retryKill);
    await retry.terminateSurvivors();
    await retry.verifyExited(0);
    expect(retryKill.mock.calls[0][0].map((item: ArchiveProcessIdentity) => item.pid)).toEqual([1000004, 1000002]);
    expect(persisted).toEqual([]);
  });
});

describe('TerminalPanelManager keyboard input', () => {
  it.each([
    '\x1b[1;3A', '\x1b[1;2D', '\x1b[1;2A', '\x1b[17~',
    '\x1b[38;72;0;1;258;1_', '\x1b[37;75;0;1;272;1_',
    '\x1b[38;72;0;1;272;1_', '\x1b[117;64;0;1;0;1_',
  ])('writes each complete input message exactly once: %j', (data) => {
    const manager = new TerminalPanelManager();
    const terminal = createTerminal();
    testAccess<SnapshotAccess>(manager).terminals.set(terminal.panelId, terminal);
    manager.writeToTerminal(terminal.panelId, data);
    expect(terminal.pty.write.mock.calls).toEqual([[data]]);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('holds input sent before the shell is ready and delivers it after the launch command', () => {
    const manager = new TerminalPanelManager();
    const terminal = createTerminal({ heldInput: [] });
    testAccess<SnapshotAccess>(manager).terminals.set(terminal.panelId, terminal);

    manager.writeToTerminal(terminal.panelId, 'p');
    manager.writeToTerminal(terminal.panelId, 'wd\r');
    expect(terminal.pty.write).not.toHaveBeenCalled();

    testAccess<HeldInputAccess>(manager).releaseHeldInput(terminal, 'claude\r');
    manager.writeToTerminal(terminal.panelId, 'ls\r');
    expect(terminal.pty.write.mock.calls).toEqual([['claude\r'], ['pwd\r'], ['ls\r']]);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('notes a message sent to an agent that reported done, once, and not an Enter that sends nothing', async () => {
    const manager = new TerminalPanelManager();
    const terminal = createTerminal({ agentType: 'claude', screenEmulator: inProcessEmulatorHost().createEmulator(40, 8) });
    testAccess<SnapshotAccess>(manager).terminals.set(terminal.panelId, terminal);
    const customState = { isCliReady: true, agentReport: { state: 'done', reportedAt: '2026-12-21T10:00:00.000Z' }, askedAt: undefined };
    const panel = partialMock<ToolPanel>({ id: terminal.panelId, state: { isActive: true, customState } });
    vi.mocked(panelManager.getPanel).mockReturnValue(panel);
    vi.mocked(panelManager.updatePanel).mockReset().mockResolvedValue(undefined);
    const show = async (...lines: string[]) => {
      terminal.screenEmulator!.write(`\x1b[H\x1b[2J${lines.join('\r\n')}`);
      await terminal.screenEmulator!.refresh();
    };
    const rule = '─'.repeat(40);
    try {
      await show(' Do you want to proceed?', ' ❯ 1. Yes', '   2. No');
      manager.writeToTerminal(terminal.panelId, '\r');
      await show('⏺ Done.', '', rule, '❯ ', rule, '  ? for shortcuts');
      manager.writeToTerminal(terminal.panelId, '\r');
      expect(panelManager.updatePanel).not.toHaveBeenCalled();
      // Enter can come before the screen shows what was typed.
      manager.writeToTerminal(terminal.panelId, 'go on');
      manager.writeToTerminal(terminal.panelId, '\r');
      manager.writeToTerminal(terminal.panelId, 'and this\r');
      expect(panelManager.updatePanel).toHaveBeenCalledOnce();
      expect(panel.state.customState).toMatchObject({ askedAt: expect.any(String) });
    } finally {
      vi.mocked(panelManager.getPanel).mockReset();
      vi.mocked(panelManager.updatePanel).mockReset();
      disposeFlowControlRecord(terminal.flowControl);
    }
  });

  it('keeps what the person types while Pane pastes and presses Enter, and delivers it after', async () => {
    const manager = new TerminalPanelManager();
    const terminal = createTerminal();
    testAccess<SnapshotAccess>(manager).terminals.set(terminal.panelId, terminal);

    const result = await manager.typeUndisturbed(terminal.panelId, async () => {
      manager.writeToTerminal(terminal.panelId, 'update');
      manager.writeViewerInput(terminal.panelId, 'my ');
      manager.writeViewerInput(terminal.panelId, 'draft');
      manager.writeToTerminal(terminal.panelId, '\r');
      return 'delivered';
    });
    expect(result).toBe('delivered');
    expect(terminal.pty.write.mock.calls).toEqual([['update'], ['\r'], ['my draft']]);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('types nothing just after the person pressed a key', async () => {
    const manager = new TerminalPanelManager();
    const terminal = createTerminal();
    testAccess<SnapshotAccess>(manager).terminals.set(terminal.panelId, terminal);
    manager.writeViewerInput(terminal.panelId, 'm');
    expect(await manager.typeUndisturbed(terminal.panelId, async () => 'delivered')).toBeUndefined();
    disposeFlowControlRecord(terminal.flowControl);
  });
});

describe('TerminalPanelManager terminal resize', () => {
  afterEach(() => {
    vi.mocked(panelManager.getPanel).mockReset();
    vi.mocked(panelManager.updatePanel).mockReset();
    vi.useRealTimers();
  });

  it('deduplicates ordinary same-size resizes but holds an actual redraw transition', async () => {
    vi.useFakeTimers();
    const manager = testAccess<ResizeAccess>(new TerminalPanelManager());
    const terminal = createTerminal({ outputBuffer: '' });
    manager.terminals.set(terminal.panelId, terminal);

    await manager.resizeTerminal(terminal.panelId, 80, 24);
    expect(terminal.pty.resize).not.toHaveBeenCalled();

    const redraw = manager.resizeTerminal(terminal.panelId, 80, 24, { force: true });
    expect(terminal.pty.resize).toHaveBeenNthCalledWith(1, 80, 23);
    expect(terminal.pty.resize).toHaveBeenCalledTimes(1);

    await vi.runAllTimersAsync();
    await redraw;
    expect(terminal.pty.resize).toHaveBeenNthCalledWith(2, 80, 24);
    disposeFlowControlRecord(terminal.flowControl);
  });
});

describe('TerminalPanelManager size ownership', () => {
  const DESKTOP = 'window-1';
  const PHONE_CONNECTION = 'remote:phone:run';
  const PHONE = `${PHONE_CONNECTION}:viewer:page-1`;

  afterEach(() => resetPaneRuntimeForTests());

  function onEvent(send: (channel: string, payload: PaneEventArgument) => void): void {
    setPaneRuntime({
      eventSink: { send }, daemonEventSink: { send: vi.fn() },
      getConfigManager: () => createConfigManagerStub(),
      getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map(),
    });
  }

  function open() {
    const manager = new TerminalPanelManager();
    const terminal = createTerminal({ outputBuffer: '' });
    // The fake PTY takes each size at once, as node-pty does.
    terminal.pty.resize.mockImplementation((cols: number, rows: number) => { Object.assign(terminal.pty, { cols, rows }); });
    testAccess<ResizeAccess>(manager).terminals.set(terminal.panelId, terminal);
    const sizes: PaneEventArgument[] = [];
    onEvent((channel, payload) => { if (channel === 'terminal:size') sizes.push(payload); });
    const size = () => `${terminal.pty.cols}x${terminal.pty.rows}`;
    const desktop = (claim: boolean, cols = 125, rows = 30) => manager.resizeTerminal(terminal.panelId, cols, rows, { viewerId: DESKTOP, claim, label: 'studio' });
    const phone = (claim: boolean, cols = 48, rows = 27) => manager.resizeTerminal(terminal.panelId, cols, rows, { viewerId: PHONE, claim, label: 'iPhone' });
    return { manager, terminal, panelId: terminal.panelId, sizes, size, desktop, phone };
  }

  it('fits the terminal to the screen used last and tells every screen', async () => {
    const { size, sizes, desktop, phone, panelId, terminal } = open();
    await expect(desktop(true)).resolves.toEqual({ cols: 125, rows: 30, viewerId: DESKTOP, label: 'studio', owned: true });
    await phone(true);
    expect(size()).toBe('48x27');
    await expect(desktop(false, 140, 40)).resolves.toEqual({ cols: 48, rows: 27, viewerId: 'page-1', label: 'iPhone', owned: false });
    expect(size()).toBe('48x27');
    await desktop(true, 140, 40);
    expect(size()).toBe('140x40');
    // No device or connection id is ever broadcast.
    expect(sizes).toEqual([
      { panelId, cols: 125, rows: 30, viewerId: DESKTOP, label: 'studio' },
      { panelId, cols: 48, rows: 27, viewerId: 'page-1', label: 'iPhone' },
      { panelId, cols: 140, rows: 40, viewerId: DESKTOP, label: 'studio' },
    ]);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('sends what was drawn for the old size before the new size, and then resizes', async () => {
    const { desktop, phone, terminal } = open();
    await desktop(true);
    const order: string[] = [];
    onEvent(channel => { order.push(channel); });
    terminal.pty.resize.mockImplementation(() => { order.push('resize'); });
    terminal.isVisible = true;
    terminal.outputBuffer = 'old frame';
    await phone(true);
    expect(order).toEqual(['terminal:output', 'terminal:size', 'resize']);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it.each([
    ['closes the tab', (manager: TerminalPanelManager, panelId: string) => manager.setVisibility(panelId, false, PHONE)],
    ['disconnects', (manager: TerminalPanelManager) => manager.clearVisibilityViewersByPrefix(PHONE_CONNECTION)],
  ])('gives the desktop its size back when the phone %s', async (_name, leave) => {
    const { manager, panelId, size, desktop, phone, terminal } = open();
    manager.setVisibility(panelId, true, DESKTOP);
    manager.setVisibility(panelId, true, PHONE);
    await desktop(true);
    await phone(true);
    expect(size()).toBe('48x27');
    leave(manager, panelId);
    expect(size()).toBe('125x30');
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('gives the size back when the phone goes silent', async () => {
    vi.useFakeTimers();
    try {
      const { manager, size, desktop, phone, terminal } = open();
      await desktop(true);
      await phone(true);
      vi.advanceTimersByTime(40_000);
      manager.releaseSilentScreens();
      expect(size()).toBe('48x27');
      vi.advanceTimersByTime(10_000);
      manager.releaseSilentScreens();
      expect(size()).toBe('125x30');
      disposeFlowControlRecord(terminal.flowControl);
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases a silent phone on its own, even one whose last resize came after its stream closed', async () => {
    vi.useFakeTimers();
    try {
      const { manager, size, desktop, phone, terminal } = open();
      await desktop(true);
      manager.clearVisibilityViewersByPrefix(PHONE_CONNECTION);
      await phone(true);
      expect(size()).toBe('48x27');
      vi.advanceTimersByTime(55_000);
      expect(size()).toBe('125x30');
      disposeFlowControlRecord(terminal.flowControl);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a resize for a tab that closed for good, and a grid too large for other screens to draw', async () => {
    const { manager, panelId, size, desktop, sizes, terminal } = open();
    await desktop(true);
    await expect(manager.resizeTerminal(panelId, 5_000, 30, { viewerId: PHONE, claim: true, label: 'iPhone' })).resolves.toBeNull();
    await expect(manager.resizeTerminal(panelId, 125, 2_000, { viewerId: PHONE, claim: true, label: 'iPhone' })).resolves.toBeNull();
    expect(size()).toBe('125x30');
    expect(sizes).toHaveLength(1);

    await manager.destroyTerminal(panelId, { saveState: false });
    vi.mocked(panelManager.getPanel).mockReturnValue(undefined);
    await expect(manager.resizeTerminal(panelId, 48, 27, { viewerId: PHONE, claim: true, label: 'iPhone' })).resolves.toBeNull();
    expect(testAccess<{ sizeOwners: { screenCount(id: string): number } }>(manager).sizeOwners.screenCount(panelId)).toBe(0);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('records nothing a screen asks while the terminal shuts down, and forgets a tab deleted for good', async () => {
    const { manager, panelId, desktop, terminal } = open();
    const owners = testAccess<{ sizeOwners: { screenCount(id: string): number } }>(manager).sizeOwners;
    await desktop(true);
    const deleted = vi.mocked(panelManager.onPanelDeleted).mock.calls.at(-1)![0];
    terminal.destroying = { finished: new Promise(() => {}) };
    await expect(desktop(false, 140, 40)).resolves.toBeNull();
    await expect(manager.resizeTerminal(panelId, 48, 27, { viewerId: PHONE, claim: true, label: 'iPhone' })).resolves.toBeNull();
    expect(owners.screenCount(panelId)).toBe(1);
    // A Pane moving away deletes its tabs without closing them first.
    deleted(panelId);
    expect(owners.screenCount(panelId)).toBe(0);
    terminal.destroying = undefined;
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('sends a snapshot with the size it was drawn at, reading again when a resize lands during the read', async () => {
    const { manager, panelId, desktop, phone, terminal } = open();
    await desktop(true);
    let reads = 0;
    const screens: string[] = [];
    terminal.screenEmulator = partialMock<RemoteTerminalEmulator>({
      restoreSnapshot: async () => {
        reads++;
        screens.push(`${terminal.pty.cols}x${terminal.pty.rows}`);
        // The phone takes the size while the first read is under way.
        if (reads === 1) await phone(true);
        return partialMock<RestoreSnapshot>({ serialized: `drawn at ${screens.at(-1)}`, isAlternateScreen: false });
      },
    });
    const state = await manager.getTerminalState(panelId);
    expect(reads).toBe(2);
    expect(state).toMatchObject({ grid: { cols: 48, rows: 27 }, scrollbackBuffer: 'drawn at 48x27' });
    terminal.screenEmulator = undefined;
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('lets a resize without a viewer, from an older client, take the size', async () => {
    const { panelId, manager, size, desktop, terminal } = open();
    await desktop(true);
    await manager.resizeTerminal(panelId, 48, 27);
    expect(size()).toBe('48x27');
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('does not undo a size another screen took while a forced redraw was under way', async () => {
    vi.useFakeTimers();
    try {
      const { manager, panelId, size, desktop, phone, terminal } = open();
      await desktop(true);
      const redraw = manager.resizeTerminal(panelId, 125, 30, { viewerId: DESKTOP, force: true });
      await phone(true);
      // Past the redraw's waits, and short of the phone going silent.
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(redraw).resolves.toMatchObject({ owned: false, cols: 48 });
      expect(size()).toBe('48x27');
      disposeFlowControlRecord(terminal.flowControl);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TerminalPanelManager shell prompt scheduling', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function createPromptPty() {
    let listener: ((data: string) => void) | undefined;
    const dispose = vi.fn();
    const terminal = createTerminal();
    return {
      pty: {
        ...terminal.pty,
        onData: vi.fn((nextListener: (data: string) => void) => {
          listener = nextListener;
          return { dispose };
        }),
      },
      emit(data: string) {
        listener?.(data);
      },
      dispose,
    };
  }

  it('waits for the shell to settle after detecting its prompt', async () => {
    vi.useFakeTimers();
    const manager = testAccess<ShellPromptSchedulerAccess>(new TerminalPanelManager());
    const promptPty = createPromptPty();
    const callback = vi.fn();

    manager.scheduleAfterShellPrompt(promptPty.pty, callback);
    promptPty.emit('user@host:~$ ');

    await vi.advanceTimersByTimeAsync(299);
    expect(callback).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(promptPty.dispose).toHaveBeenCalledTimes(1);
  });

  it('invokes once when repeated prompts race the fallback', async () => {
    vi.useFakeTimers();
    const manager = testAccess<ShellPromptSchedulerAccess>(new TerminalPanelManager());
    const promptPty = createPromptPty();
    const callback = vi.fn();

    manager.scheduleAfterShellPrompt(promptPty.pty, callback);
    promptPty.emit('\x1b[32m$\x1b[0m ');
    promptPty.emit('\x1b[32m$\x1b[0m ');

    await vi.runAllTimersAsync();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(promptPty.dispose).toHaveBeenCalledTimes(1);
  });

  it('detects a Git Bash prompt that ends with a window-title sequence', async () => {
    vi.useFakeTimers();
    const manager = testAccess<ShellPromptSchedulerAccess>(new TerminalPanelManager());
    const promptPty = createPromptPty();
    const callback = vi.fn();

    manager.scheduleAfterShellPrompt(promptPty.pty, callback);
    promptPty.emit('\x1b[32m\r\nme@host \x1b[35mMINGW64 \x1b[33m~\x1b[m\r\n$ \x1b]0;MINGW64:/c/Users/me\x07');

    await vi.advanceTimersByTimeAsync(300);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('declines the oh-my-zsh update prompt instead of typing the launch command into it', async () => {
    vi.useFakeTimers();
    const manager = testAccess<ShellPromptSchedulerAccess>(new TerminalPanelManager());
    const promptPty = createPromptPty();
    const callback = vi.fn();

    manager.scheduleAfterShellPrompt(promptPty.pty, callback);
    promptPty.emit('\x1b[1m[oh-my-zsh] Would you like to update?');
    promptPty.emit(' [Y/n] \x1b[0m');

    expect(promptPty.pty.write).toHaveBeenCalledTimes(1);
    expect(promptPty.pty.write).toHaveBeenCalledWith('n');
    expect(callback).not.toHaveBeenCalled();

    promptPty.emit('n\r\n[oh-my-zsh] You can update manually by running `omz update`\r\n');
    promptPty.emit('user@host ~ % ');
    await vi.advanceTimersByTimeAsync(300);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(promptPty.pty.write).toHaveBeenCalledTimes(1);
  });

  it('falls back after five seconds when no prompt is detected', async () => {
    vi.useFakeTimers();
    const manager = testAccess<ShellPromptSchedulerAccess>(new TerminalPanelManager());
    const promptPty = createPromptPty();
    const callback = vi.fn();

    manager.scheduleAfterShellPrompt(promptPty.pty, callback);
    promptPty.emit('loading shell configuration\r\n');

    await vi.advanceTimersByTimeAsync(4999);
    expect(callback).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(callback).toHaveBeenCalledTimes(1);
  });
});

function createConfigManagerStub(): ConfigManager {
  return partialMock<ConfigManager>({
    getUsePtyHost: () => false,
  });
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('TerminalPanelManager hidden output delivery', () => {
  afterEach(() => {
    resetPaneRuntimeForTests();
    vi.mocked(panelManager.getPanel).mockReset();
    vi.mocked(panelManager.updatePanel).mockReset();
    vi.useRealTimers();
  });

  function outputHarness(visible: boolean) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    const send = vi.fn();
    const daemonSend = vi.fn();
    setPaneRuntime({
      eventSink: { send }, daemonEventSink: { send: daemonSend },
      getConfigManager: () => createConfigManagerStub(),
      getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map(),
    });
    const manager = testAccess<HandlerAccess & TerminalPanelManager>(new TerminalPanelManager());
    let emit: (data: string) => void = () => {};
    const terminal = createTerminal({ outputBuffer: '', isVisible: visible });
    Object.assign(terminal.pty, {
      onData: (listener: (data: string) => void) => { emit = listener; return { dispose: vi.fn() }; },
    });
    manager.terminals.set(terminal.panelId, terminal);
    manager.setupTerminalHandlers(terminal);
    const sent = (sink: ReturnType<typeof vi.fn>) => sink.mock.calls
      .flatMap(([channel, payload]) => channel === 'terminal:output' ? [payload.output] : []);
    return { manager, terminal, emit: (data: string) => emit(data), rendered: () => sent(send), daemon: () => sent(daemonSend) };
  }

  it('sends a visible panel\'s output once reads pause after a quiet spell and batches what follows', () => {
    const { manager, terminal, emit, rendered } = outputHarness(true);
    // A redraw that arrives in reads 2 ms apart goes out whole, 3 ms after its last read.
    emit('top rows ');
    vi.advanceTimersByTime(2);
    emit('middle rows ');
    vi.advanceTimersByTime(2);
    emit('bottom rows');
    vi.advanceTimersByTime(2);
    expect(rendered()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(rendered()).toEqual(['top rows middle rows bottom rows']);
    emit('more output');
    vi.advanceTimersByTime(31);
    expect(rendered()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(rendered().at(-1)).toBe('more output');

    // Output that never pauses goes out one interval after it began.
    vi.advanceTimersByTime(100);
    for (let i = 0; i < 16; i++) { emit('.'); vi.advanceTimersByTime(2); }
    expect(rendered()).toHaveLength(3);
    expect(rendered().at(-1)).toBe('.'.repeat(16));

    vi.advanceTimersByTime(250);
    emit('streaming');
    vi.advanceTimersByTime(3);
    emit('pending');
    manager.writeToTerminal(terminal.panelId, 'x');
    expect(rendered().slice(-2)).toEqual(['streaming', 'pending']);
    emit('echo');
    vi.advanceTimersByTime(7);
    expect(rendered()).toHaveLength(5);
    vi.advanceTimersByTime(1);
    expect(rendered().at(-1)).toBe('echo');
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('holds a visible panel\'s synchronized frame until it closes', () => {
    const { terminal, emit, rendered } = outputHarness(true);
    emit('\x1b[?2026h\x1b[Hspin');
    vi.advanceTimersByTime(20);
    expect(rendered()).toEqual([]);
    // The end marker arrives split across two reads.
    emit('ner\x1b[?20');
    emit('26l');
    expect(rendered()).toEqual(['\x1b[?2026h\x1b[Hspinner\x1b[?2026l']);

    // A frame that closes sooner than the interactive interval after the last send waits out the rest of it.
    vi.advanceTimersByTime(3);
    emit('\x1b]0;✳ Claude Code\x07\x1b[?2026h\x1b[Hfirst ');
    emit('word\x1b[?2026l');
    vi.advanceTimersByTime(4);
    expect(rendered()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(rendered().at(-1)).toBe('\x1b]0;✳ Claude Code\x07\x1b[?2026h\x1b[Hfirst word\x1b[?2026l');

    // A frame that never closes goes out after a full interval.
    vi.advanceTimersByTime(100);
    emit('\x1b[?2026h\x1b[Hstuck');
    vi.advanceTimersByTime(31);
    expect(rendered()).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(rendered().at(-1)).toBe('\x1b[?2026h\x1b[Hstuck');
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('keeps a hidden panel on its slow cadence, off the renderer', () => {
    const { manager, terminal, emit, rendered, daemon } = outputHarness(false);
    emit('background');
    manager.writeToTerminal(terminal.panelId, 'x');
    vi.advanceTimersByTime(249);
    expect(daemon()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(daemon()).toEqual(['background']);
    expect(rendered()).toEqual([]);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('delivers keyboard input when a subscriber fails during the pending output flush', () => {
    const healthySend = vi.fn();
    setPaneRuntime({
      eventSink: createFanoutEventSink([
        { send: () => { throw new Error('output transport failed'); } },
        { send: healthySend },
      ]),
      getConfigManager: () => createConfigManagerStub(),
      getPtyHostRuntime: () => null,
      getWebviewContextMap: () => new Map(),
    });
    const manager = new TerminalPanelManager();
    const terminal = createTerminal({ outputBuffer: 'pending output', isVisible: true });
    testAccess<SnapshotAccess>(manager).terminals.set(terminal.panelId, terminal);

    expect(() => manager.writeToTerminal(terminal.panelId, 'x')).not.toThrow();
    manager.writeToTerminal(terminal.panelId, 'y');

    expect(terminal.pty.write.mock.calls).toEqual([['x'], ['y']]);
    expect(healthySend).toHaveBeenCalledTimes(1);
    expect(healthySend).toHaveBeenCalledWith('terminal:output', {
      panelId: terminal.panelId,
      sessionId: terminal.sessionId,
      output: 'pending output',
    });
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('keeps visible terminal output on the combined runtime sink', () => {
    const combinedSink = { send: vi.fn() };
    const daemonSink = { send: vi.fn() };
    setPaneRuntime({
      eventSink: combinedSink,
      daemonEventSink: daemonSink,
      getConfigManager: () => createConfigManagerStub(),
      getPtyHostRuntime: () => null,
      getWebviewContextMap: () => new Map(),
    });

    const manager = new TerminalPanelManager();
    const terminal = createTerminal();

    testAccess<FlushOutputBufferAccess>(manager).flushOutputBuffer(terminal);

    expect(combinedSink.send).toHaveBeenCalledWith('terminal:output', {
      sessionId: 'session-1',
      panelId: 'panel-1',
      output: 'hello from terminal',
    });
    expect(daemonSink.send).not.toHaveBeenCalled();
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('sends hidden terminal output to daemon subscribers without waking the renderer sink', () => {
    const combinedSink = { send: vi.fn() };
    const daemonSink = { send: vi.fn() };
    setPaneRuntime({
      eventSink: combinedSink,
      daemonEventSink: daemonSink,
      getConfigManager: () => createConfigManagerStub(),
      getPtyHostRuntime: () => null,
      getWebviewContextMap: () => new Map(),
    });

    const manager = new TerminalPanelManager();
    const terminal = createTerminal({ isVisible: false });

    testAccess<FlushOutputBufferAccess>(manager).flushOutputBuffer(terminal);

    expect(combinedSink.send).not.toHaveBeenCalled();
    expect(daemonSink.send).toHaveBeenCalledWith('terminal:output', {
      sessionId: 'session-1',
      panelId: 'panel-1',
      output: 'hello from terminal',
    });
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('flushes pending hidden output to daemon subscribers before making a panel visible', () => {
    const combinedSink = { send: vi.fn() };
    const daemonSink = { send: vi.fn() };
    setPaneRuntime({
      eventSink: combinedSink,
      daemonEventSink: daemonSink,
      getConfigManager: () => createConfigManagerStub(),
      getPtyHostRuntime: () => null,
      getWebviewContextMap: () => new Map(),
    });

    const manager = testAccess<VisibilityAccess>(new TerminalPanelManager());
    const terminal = createTerminal({
      isVisible: false,
      outputBuffer: 'hidden output',
      outputFlushTimer: setTimeout(() => undefined, 10_000),
    });
    manager.terminals.set(terminal.panelId, terminal);

    manager.setVisibility(terminal.panelId, true);

    expect(combinedSink.send).not.toHaveBeenCalled();
    expect(daemonSink.send).toHaveBeenCalledWith('terminal:output', {
      sessionId: 'session-1',
      panelId: 'panel-1',
      output: 'hidden output',
    });
    expect(terminal.outputBuffer).toBe('');
    expect(terminal.outputFlushTimer).toBeNull();
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('flushes buffered output to daemon subscribers before hiding a visible panel', () => {
    const combinedSink = { send: vi.fn() };
    const daemonSink = { send: vi.fn() };
    setPaneRuntime({
      eventSink: combinedSink,
      daemonEventSink: daemonSink,
      getConfigManager: () => createConfigManagerStub(),
      getPtyHostRuntime: () => null,
      getWebviewContextMap: () => new Map(),
    });

    const manager = testAccess<VisibilityAccess>(new TerminalPanelManager());
    const terminal = createTerminal({
      isVisible: true,
      outputBuffer: 'visible output',
      outputFlushTimer: setTimeout(() => undefined, 10_000),
    });
    manager.terminals.set(terminal.panelId, terminal);

    manager.setVisibility(terminal.panelId, false);

    expect(combinedSink.send).not.toHaveBeenCalled();
    expect(daemonSink.send).toHaveBeenCalledWith('terminal:output', {
      sessionId: 'session-1',
      panelId: 'panel-1',
      output: 'visible output',
    });
    expect(terminal.outputBuffer).toBe('');
    expect(terminal.outputFlushTimer).toBeNull();
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('keeps terminal visible until the last visible viewer hides', () => {
    const combinedSink = { send: vi.fn() };
    const daemonSink = { send: vi.fn() };
    setPaneRuntime({
      eventSink: combinedSink,
      daemonEventSink: daemonSink,
      getConfigManager: () => createConfigManagerStub(),
      getPtyHostRuntime: () => null,
      getWebviewContextMap: () => new Map(),
    });

    const manager = testAccess<VisibilityAccess>(new TerminalPanelManager());
    const terminal = createTerminal({
      isVisible: false,
      outputBuffer: '',
    });
    manager.terminals.set(terminal.panelId, terminal);

    manager.setVisibility(terminal.panelId, true, 'local:host');
    manager.setVisibility(terminal.panelId, true, 'remote:mac');
    manager.setVisibility(terminal.panelId, false, 'remote:mac');

    expect(terminal.isVisible).toBe(true);

    manager.setVisibility(terminal.panelId, false, 'local:host');

    expect(terminal.isVisible).toBe(false);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('clears remote viewer visibility by prefix on disconnect', () => {
    const manager = testAccess<VisibilityAccess>(new TerminalPanelManager());
    const terminal = createTerminal({
      isVisible: false,
      outputBuffer: '',
    });
    manager.terminals.set(terminal.panelId, terminal);

    manager.setVisibility(terminal.panelId, true, 'local:host');
    manager.setVisibility(terminal.panelId, true, 'remote:client-1:runtime-1:viewer:a');
    manager.clearVisibilityViewersByPrefix('remote:client-1:runtime-1');

    expect(terminal.isVisible).toBe(true);

    manager.setVisibility(terminal.panelId, false, 'local:host');

    expect(terminal.isVisible).toBe(false);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('prunes stale Mission Control viewers registered under the shared prefix', () => {
    const manager = testAccess<VisibilityAccess>(new TerminalPanelManager());
    const terminal = createTerminal({
      isVisible: false,
      outputBuffer: '',
    });
    manager.terminals.set(terminal.panelId, terminal);

    // The id a Mission Control tile actually registers, built from the same
    // constant the main-process sweep passes to the matcher.
    manager.setVisibility(terminal.panelId, true, `${MISSION_CONTROL_VIEWER_PREFIX}:8f1c`);
    expect(terminal.isVisible).toBe(true);

    // A sweep with no elapsed staleness leaves a fresh viewer alone.
    manager.pruneVisibilityViewersByPrefix(MISSION_CONTROL_VIEWER_PREFIX, 60_000);
    expect(terminal.isVisible).toBe(true);

    // Once the viewer is older than the window, the sweep clears it. This is the
    // assertion that fails if the prefix and the minted id ever diverge again.
    manager.pruneVisibilityViewersByPrefix(MISSION_CONTROL_VIEWER_PREFIX, -1);
    expect(terminal.isVisible).toBe(false);
    disposeFlowControlRecord(terminal.flowControl);
  });

  describe('flow-control acknowledgement', () => {
    const panelViewer = 'local:panel-viewer';
    const tileViewer = `${MISSION_CONTROL_VIEWER_PREFIX}:tile-1`;

    function armed() {
      const manager = testAccess<VisibilityAccess>(new TerminalPanelManager());
      const terminal = createTerminal({ isVisible: false, outputBuffer: '' });
      manager.terminals.set(terminal.panelId, terminal);
      terminal.flowControl.pendingBytes = 1000;
      return { manager, terminal };
    }

    it('credits the panel viewer and ignores a tile watching the same panel', () => {
      const { manager, terminal } = armed();
      manager.setVisibility(terminal.panelId, true, panelViewer);
      manager.setVisibility(terminal.panelId, true, tileViewer);

      manager.acknowledgeBytes(terminal.panelId, 100, panelViewer);
      expect(terminal.flowControl.pendingBytes).toBe(900);

      // The same chunk, acked again by the preview. Crediting it would drain
      // the counter at twice the rate the PTY debited it.
      manager.acknowledgeBytes(terminal.panelId, 100, tileViewer);
      expect(terminal.flowControl.pendingBytes).toBe(900);

      disposeFlowControlRecord(terminal.flowControl);
    });

    it('credits a tile when it is the only viewer, so the PTY still resumes', () => {
      const { manager, terminal } = armed();
      manager.setVisibility(terminal.panelId, true, tileViewer);

      manager.acknowledgeBytes(terminal.panelId, 100, tileViewer);
      expect(terminal.flowControl.pendingBytes).toBe(900);

      disposeFlowControlRecord(terminal.flowControl);
    });

    it('credits every viewer that is not a tile, so a viewer handoff cannot strand bytes', () => {
      const { manager, terminal } = armed();
      const remoteViewer = 'remote:client-1:viewer:phone';
      manager.setVisibility(terminal.panelId, true, remoteViewer);
      // The desktop panel appears while the phone's ack for earlier output is
      // still in flight. That ack covers bytes the panel never received.
      manager.setVisibility(terminal.panelId, true, panelViewer);

      manager.acknowledgeBytes(terminal.panelId, 100, remoteViewer);
      expect(terminal.flowControl.pendingBytes).toBe(900);

      disposeFlowControlRecord(terminal.flowControl);
    });

    it('resolves a bare ack id to the scoped id it registered under', () => {
      const { manager, terminal } = armed();
      // TerminalPanel mints a bare uuid. Registration used to be scoped by the
      // IPC layer while the ack was passed through raw, so the panel registered
      // as `local:<uuid>`, acked as `<uuid>`, and every ack was dropped: the
      // PTY jammed at the high watermark on the default (non-ptyHost) path.
      manager.setVisibility(terminal.panelId, true, 'local:8f1c');

      manager.acknowledgeBytes(terminal.panelId, 100, '8f1c');
      expect(terminal.flowControl.pendingBytes).toBe(900);

      disposeFlowControlRecord(terminal.flowControl);
    });

    it('credits callers that send no viewer id, since every ack path predates them', () => {
      const { manager, terminal } = armed();
      manager.setVisibility(terminal.panelId, true, panelViewer);

      manager.acknowledgeBytes(terminal.panelId, 100);
      expect(terminal.flowControl.pendingBytes).toBe(900);

      disposeFlowControlRecord(terminal.flowControl);
    });

    it('debits and credits multibyte output in UTF-8 bytes', () => {
      const manager = testAccess<VisibilityAccess & FlushOutputBufferAccess>(new TerminalPanelManager());
      const terminal = createTerminal({ isVisible: false, outputBuffer: '' });
      manager.terminals.set(terminal.panelId, terminal);
      manager.setVisibility(terminal.panelId, true, panelViewer);
      terminal.outputBuffer = 'A界🙂';

      manager.flushOutputBuffer(terminal);
      expect(terminal.flowControl.pendingBytes).toBe(8);

      manager.acknowledgeBytes(terminal.panelId, 8, panelViewer);
      expect(terminal.flowControl.pendingBytes).toBe(0);
      disposeFlowControlRecord(terminal.flowControl);
    });
  });

  describe('terminal query replies', () => {
    const panelViewer = 'local:panel-viewer';
    const tileViewer = `${MISSION_CONTROL_VIEWER_PREFIX}:tile-1`;
    /** DSR cursor-position report — what Codex reads its viewport origin from. */
    const CURSOR_POSITION_REPORT = '\x1b[24;80R';

    function armed() {
      const manager = testAccess<VisibilityAccess>(new TerminalPanelManager());
      const terminal = createTerminal({ outputBuffer: '' });
      manager.terminals.set(terminal.panelId, terminal);
      return { manager, terminal };
    }

    it('lets a tile answer when it is the only renderer left', () => {
      const { manager, terminal } = armed();
      // Mission Control unmounts the session's terminal panel, so the tile is
      // the only thing that can answer. Swallowing the query here is what made
      // a Codex pane wait on a reply that never came.
      manager.setVisibility(terminal.panelId, true, tileViewer);

      expect(manager.writeTerminalReply(terminal.panelId, 'y\r', tileViewer)).toEqual({ delivered: false });
      expect(manager.writeTerminalReply(terminal.panelId, CURSOR_POSITION_REPORT + '\r', tileViewer)).toEqual({ delivered: false });
      expect(terminal.pty.write).not.toHaveBeenCalled();
      expect(manager.writeTerminalReply(terminal.panelId, CURSOR_POSITION_REPORT, tileViewer))
        .toEqual({ delivered: true });
      expect(terminal.pty.write).toHaveBeenCalledWith(CURSOR_POSITION_REPORT);

      disposeFlowControlRecord(terminal.flowControl);
    });

    it('drops a tile reply while a real terminal panel is watching', () => {
      const { manager, terminal } = armed();
      manager.setVisibility(terminal.panelId, true, panelViewer);
      manager.setVisibility(terminal.panelId, true, tileViewer);

      // Two answers to one question move the agent's idea of where its screen
      // starts, and every redraw after that lands on the wrong lines.
      expect(manager.writeTerminalReply(terminal.panelId, CURSOR_POSITION_REPORT, tileViewer))
        .toEqual({ delivered: false });
      expect(terminal.pty.write).not.toHaveBeenCalled();

      expect(manager.writeTerminalReply(terminal.panelId, CURSOR_POSITION_REPORT, panelViewer))
        .toEqual({ delivered: true });
      expect(terminal.pty.write).toHaveBeenCalledTimes(1);

      disposeFlowControlRecord(terminal.flowControl);
    });

    it('picks one voice when two Mission Control windows watch the same panel', () => {
      const { manager, terminal } = armed();
      const otherWindow = `${MISSION_CONTROL_VIEWER_PREFIX}:tile-2`;
      manager.setVisibility(terminal.panelId, true, tileViewer);
      manager.setVisibility(terminal.panelId, true, otherWindow);

      const first = manager.writeTerminalReply(terminal.panelId, CURSOR_POSITION_REPORT, tileViewer);
      const second = manager.writeTerminalReply(terminal.panelId, CURSOR_POSITION_REPORT, otherWindow);

      expect([first.delivered, second.delivered].filter(Boolean)).toHaveLength(1);
      expect(terminal.pty.write).toHaveBeenCalledTimes(1);

      disposeFlowControlRecord(terminal.flowControl);
    });

    it('resolves a bare viewer id to the scoped id it registered under', () => {
      const { manager, terminal } = armed();
      manager.setVisibility(terminal.panelId, true, 'local:8f1c');

      expect(manager.writeTerminalReply(terminal.panelId, CURSOR_POSITION_REPORT, '8f1c'))
        .toEqual({ delivered: true });

      disposeFlowControlRecord(terminal.flowControl);
    });

    it('refuses an unidentified reply, unlike an ack', () => {
      const { manager, terminal } = armed();
      manager.setVisibility(terminal.panelId, true, tileViewer);

      // Acks accept a missing id because every ack path predates viewer ids.
      // Replies have no such history, so an anonymous one is a second voice
      // with nothing to arbitrate it.
      expect(manager.writeTerminalReply(terminal.panelId, CURSOR_POSITION_REPORT))
        .toEqual({ delivered: false });
      expect(terminal.pty.write).not.toHaveBeenCalled();

      disposeFlowControlRecord(terminal.flowControl);
    });

    it('drops a reply for a panel whose PTY is already gone', () => {
      const manager = testAccess<VisibilityAccess>(new TerminalPanelManager());
      expect(manager.writeTerminalReply('missing-panel', CURSOR_POSITION_REPORT, tileViewer))
        .toEqual({ delivered: false });
    });
  });

  it('returns emulated live screen and restore state for daemon and renderer reads', async () => {
    const manager = testAccess<SnapshotAccess>(new TerminalPanelManager());
    const screenEmulator = inProcessEmulatorHost().createEmulator(40, 5);
    screenEmulator.write('\x1b[?1049h\x1b[Hagent screen');
    await screenEmulator.refresh();
    const terminal = createTerminal({
      scrollbackBuffer: 'scrollback',
      alternateScreenBuffer: 'screen',
      screenEmulator,
      isAlternateScreen: true,
      capturedAgentSessionId: 'agent-session-1',
    });
    manager.terminals.set(terminal.panelId, terminal);
    vi.mocked(panelManager.getPanel).mockReturnValue({
      id: terminal.panelId,
      sessionId: terminal.sessionId,
      type: 'terminal',
      title: 'Codex',
      state: {
        isActive: true,
        customState: {
          isCliPanel: true,
          isCliReady: true,
          agentType: 'codex',
        },
      },
      metadata: {
        createdAt: '2026-01-01T00:00:00.000Z',
        lastActiveAt: '2026-01-01T00:01:00.000Z',
        position: 0,
      },
    });

    const snapshot = manager.getTerminalSnapshot(terminal.panelId);

    expect(snapshot).toMatchObject({
      initialized: true,
      scrollbackBuffer: 'scrollback',
      alternateScreenBuffer: 'screen',
      screenText: 'agent screen',
      isAlternateScreen: true,
      activityStatus: 'idle',
      isCliPanel: true,
      isCliReady: true,
      agentType: 'codex',
      agentSessionId: 'agent-session-1',
    });
    const restoreState = await manager.getTerminalState(terminal.panelId);
    expect(restoreState).toMatchObject({
      isAlternateScreen: true,
      scrollbackBuffer: 'scrollback',
    });
    expect(restoreState?.serializedBuffer).toContain('\x1b[?1049h');
    screenEmulator.dispose();
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('serves normal-buffer restore content from the rendered emulator, not the raw append log', async () => {
    const manager = testAccess<SnapshotAccess>(new TerminalPanelManager());
    const screenEmulator = inProcessEmulatorHost().createEmulator(40, 5);
    const frame = 'PR #363 state unchanged';
    // Live stream: the frame prints once, then forced-redraw repaints re-emit it
    // after cursor-home — the traffic that duplicated rows when the raw log was
    // replayed. The emulator overwrites in place, like a live terminal.
    const initial = `${frame}\r\n`;
    const repaint = `\x1b[H${frame}\x1b[K\r\n`;
    screenEmulator.write(initial);
    screenEmulator.write(repaint);
    screenEmulator.write(repaint);
    const terminal = createTerminal({
      scrollbackBuffer: initial + repaint + repaint,
      screenEmulator,
      isAlternateScreen: false,
    });
    manager.terminals.set(terminal.panelId, terminal);

    const restoreState = await manager.getTerminalState(terminal.panelId);
    const restored = restoreState?.scrollbackBuffer;
    expect(restored).toBeDefined();
    if (restored === undefined) throw new Error('Expected restored scrollback');
    expect(restored.split(frame).length - 1).toBe(1);
    expect(terminal.scrollbackBuffer.split(frame).length - 1).toBe(3);
    screenEmulator.dispose();
    disposeFlowControlRecord(terminal.flowControl);
  });

  it.each([
    ['history', false, 500_000],
    ['alternate screen', true, 100_000],
  ] as const)('does not copy a full %s again for every piece of output', (_name, isAlternateScreen, cap) => {
    const manager = testAccess<{ addToScrollback(terminal: TerminalUnderTest, data: string): void }>(new TerminalPanelManager());
    const terminal = createTerminal({ isAlternateScreen });
    const kept = () => (isAlternateScreen ? terminal.alternateScreenBuffer : terminal.scrollbackBuffer);
    const line = `${'x'.repeat(98)}\r\n`;
    manager.addToScrollback(terminal, line.repeat(cap / line.length));
    let cuts = 0;
    for (let i = 0; i < 2_000; i++) {
      const before = kept().length;
      manager.addToScrollback(terminal, line);
      if (kept().length < before + line.length) cuts += 1;
      expect(kept().length).toBeLessThanOrEqual(cap * 1.1);
    }
    // Each cut copies the whole log and makes room for a tenth of it.
    expect(cuts).toBeLessThanOrEqual(Math.ceil(2_000 * line.length / (cap / 10)));
    expect(kept().length).toBeGreaterThan(cap - 2 * line.length);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('submits Codex initial input through the composer sequence', async () => {
    vi.useFakeTimers();
    const manager = testAccess<InitialInputAccess>(new TerminalPanelManager());
    const terminal = createTerminal();
    manager.terminals.set(terminal.panelId, terminal);
    const panel = {
      id: terminal.panelId,
      sessionId: terminal.sessionId,
      type: 'terminal' as const,
      title: 'Codex',
      state: {
        isActive: true,
        customState: {
          initialInput: 'Read the Pane Chat guide and initialize yourself.',
          initialInputSubmitStrategy: 'codex-ctrl-enter' as const,
          agentType: 'codex' as const,
        },
      },
      metadata: {
        createdAt: '2026-01-01T00:00:00.000Z',
        lastActiveAt: '2026-01-01T00:01:00.000Z',
        position: 0,
      },
    };
    vi.mocked(panelManager.getPanel).mockReturnValue(panel);
    echoStagedWrites(terminal);

    manager.sendInitialInputOnce(terminal.panelId);
    await flushPromises();

    expect(terminal.pty.write).toHaveBeenCalledWith('Read the Pane Chat guide and initialize yourself.');
    expect(terminal.pty.write).not.toHaveBeenCalledWith('\x1b[13;5u\r');

    await vi.advanceTimersByTimeAsync(500);

    expect(terminal.pty.write).toHaveBeenCalledWith('\x1b[13;5u\r');
    expect(panelManager.updatePanel).toHaveBeenCalledWith(terminal.panelId, {
      state: expect.objectContaining({
        customState: expect.objectContaining({
          initialInputSentAt: expect.any(String),
          initialInputError: undefined,
        }),
      }),
    });
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('does not treat input writes as output freshness', () => {
    const manager = testAccess<InitialInputAccess & TerminalPanelManager>(new TerminalPanelManager());
    const terminal = createTerminal();
    manager.terminals.set(terminal.panelId, terminal);

    manager.writeToTerminal(terminal.panelId, 'typed input');

    expect(terminal.pty.write).toHaveBeenCalledWith('typed input');
    expect(manager.getLastOutputAt(terminal.panelId)).toBeUndefined();
    expect(manager.getOutputGeneration(terminal.panelId)).toBe(0);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('delivers pending ready initial input with the panel submit strategy', async () => {
    vi.useFakeTimers();
    const manager = testAccess<InitialInputAccess>(new TerminalPanelManager());
    manager.isShellBackAtPrompt = async () => false;
    const terminal = createTerminal({ agentType: 'codex', screenEmulator: inProcessEmulatorHost().createEmulator(40, 5) });
    manager.terminals.set(terminal.panelId, terminal);
    manager.registerAgentStatusPanel(terminal);
    // Held input goes only to an identified agent at idle, after its startup grace.
    vi.setSystemTime(Date.now() + 11_000);
    vi.mocked(panelManager.getPanel).mockReturnValue({
      id: terminal.panelId,
      sessionId: terminal.sessionId,
      type: 'terminal',
      title: 'Codex',
      state: {
        isActive: true,
        customState: {
          isCliReady: true,
          initialInput: '/do TM-x',
          initialInputSubmitStrategy: 'codex-ctrl-enter' as const,
        },
      },
      metadata: {
        createdAt: '2026-01-01T00:00:00.000Z',
        lastActiveAt: '2026-01-01T00:01:00.000Z',
        position: 0,
      },
    });

    terminal.screenEmulator?.write('\x1b]2;repo\x07› \x1b[2mAsk Codex to do anything\x1b[0m');
    await Promise.all([terminal.screenEmulator?.refresh(), vi.advanceTimersByTimeAsync(100)]);
    echoStagedWrites(terminal);
    manager.deliverPendingInitialInput(terminal.panelId);
    manager.pollAgentStatus();
    await flushPromises();

    expect(terminal.pty.write).toHaveBeenCalledTimes(1);
    expect(terminal.pty.write).toHaveBeenNthCalledWith(1, '/do TM-x');

    await vi.advanceTimersByTimeAsync(500);

    expect(terminal.pty.write).toHaveBeenCalledTimes(2);
    expect(terminal.pty.write).toHaveBeenNthCalledWith(2, '\x1b[13;5u\r');
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('delivers after a premark clear when the cliReady path already skipped', async () => {
    vi.useFakeTimers();
    const manager = testAccess<InitialInputAccess>(new TerminalPanelManager());
    const terminal = createTerminal({ agentType: 'claude', screenEmulator: inProcessEmulatorHost().createEmulator(40, 5) });
    manager.terminals.set(terminal.panelId, terminal);
    manager.registerAgentStatusPanel(terminal);
    vi.setSystemTime(Date.now() + 11_000);
    const panel = {
      id: terminal.panelId,
      sessionId: terminal.sessionId,
      type: 'terminal' as const,
      title: 'Codex',
      state: {
        isActive: true,
        customState: {
          isCliReady: true,
          initialInput: '/do TM-x',
          initialInputSentAt: '2026-01-01T00:02:00.000Z',
          initialInputSubmitStrategy: 'enter' as const,
        },
      },
      metadata: {
        createdAt: '2026-01-01T00:00:00.000Z',
        lastActiveAt: '2026-01-01T00:01:00.000Z',
        position: 0,
      },
    };
    vi.mocked(panelManager.getPanel).mockReturnValue(panel);

    manager.sendInitialInputOnce(terminal.panelId);
    await flushPromises();

    expect(terminal.pty.write).not.toHaveBeenCalled();
    delete panel.state.customState.initialInputSentAt;

    terminal.screenEmulator?.write(`${'─'.repeat(40)}\r\n❯ \r\n${'─'.repeat(40)}`);
    await Promise.all([terminal.screenEmulator?.refresh(), vi.advanceTimersByTimeAsync(100)]);
    echoStagedWrites(terminal);
    manager.deliverPendingInitialInput(terminal.panelId);
    manager.pollAgentStatus();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(500);

    // An agent gets the text, then the submit key as its own write.
    expect(terminal.pty.write.mock.calls).toEqual([['/do TM-x'], ['\r']]);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('delivers initial input exactly once when cliReady and explicit triggers race', async () => {
    const manager = testAccess<InitialInputAccess>(new TerminalPanelManager());
    const terminal = createTerminal();
    manager.terminals.set(terminal.panelId, terminal);
    const panel = {
      id: terminal.panelId,
      sessionId: terminal.sessionId,
      type: 'terminal' as const,
      title: 'Codex',
      state: {
        isActive: true,
        customState: {
          isCliReady: true,
          initialInput: '/do TM-x',
          initialInputSubmitStrategy: 'enter' as const,
        },
      },
      metadata: {
        createdAt: '2026-01-01T00:00:00.000Z',
        lastActiveAt: '2026-01-01T00:01:00.000Z',
        position: 0,
      },
    };
    vi.mocked(panelManager.getPanel).mockReturnValue(panel);

    manager.sendInitialInputOnce(terminal.panelId);
    manager.deliverPendingInitialInput(terminal.panelId);
    await flushPromises();

    expect(terminal.pty.write).toHaveBeenCalledTimes(1);
    expect(terminal.pty.write).toHaveBeenCalledWith('/do TM-x\r');
    expect(panelManager.updatePanel).toHaveBeenCalledTimes(1);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('passes fresh Codex initial input as a startup prompt argument', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'codex --yolo', {
      agentType: 'codex',
      initialInputMode: 'argument',
      initialInput: 'Read "the guide" and initialize `Pane Chat`.',
    });

    expect(result).toMatchObject({
      commandToRun: "codex --yolo 'Read \"the guide\" and initialize `Pane Chat`.'",
      isCliCommand: true,
      customState: {
        agentType: 'codex',
        isCliPanel: true,
        isCliReady: false,
        initialInputSentAt: expect.any(String),
        initialInputError: undefined,
      },
    });
  });

  it('passes a New Session first message as only what the person typed (T-118)', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'codex --yolo', {
      agentType: 'codex',
      initialInputMode: 'argument',
      initialInput: newSessionFirstMessagePrompt('How are you doing?'),
    });

    // The shell's own quoting: single quotes on POSIX, double on Windows.
    expect(result.commandToRun).toMatch(/^codex --yolo (['"])How are you doing\?\1$/);
  });

  it('opens a fresh Pi tab on a Pane-chosen --session-id and records it', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'pi', { agentType: 'pi' });

    const sessionId = result.customState.agentSessionId;
    expect(sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    expect(result.commandToRun).toBe(`pi --session-id ${sessionId}`);
    expect(result.isCliCommand).toBe(true);
    expect(result.customState).toMatchObject({ agentType: 'pi', agentDetection: 'command', isCliPanel: true, isCliReady: false, launchCommand: 'pi' });
  });

  it('reopens the same Pi session on every relaunch, interrupted or not', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const sessionId = '6f1d2c3a-1111-4222-8333-444455556666';

    for (const wasInterrupted of [undefined, true]) {
      const result = manager.resolveCliLaunchCommand('panel-1', 'pi', { agentType: 'pi', agentSessionId: sessionId, wasInterrupted });
      expect(result.commandToRun).toBe(`pi --session-id ${sessionId}`);
      expect(result.customState.agentSessionId).toBe(sessionId);
      expect(result.customState.wasInterrupted).toBeUndefined();
    }
  });

  it('types a Pi starting message instead of passing it as an argument', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'pi', {
      agentType: 'pi', initialInput: '@src/app.ts explain this', initialInputMode: 'argument',
    });

    expect(result.commandToRun).toMatch(/^pi --session-id [0-9a-f-]{36}$/u);
    expect(result.customState).toMatchObject({ initialInput: '@src/app.ts explain this' });
    expect(result.customState.initialInputSentAt).toBeUndefined();
  });

  it('refuses a Claude update reopen that would start fresh on the recorded --session-id', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const sessionId = '6f1d2c3a-1111-4222-8333-444455556666';

    // Without a known Claude session, the launch is `claude --session-id <id>`: a new conversation, not the recorded one.
    expect(() => manager.resolveCliLaunchCommand('panel', 'claude', {
      agentType: 'claude', agentSessionId: sessionId, updateResumeId: sessionId, wasInterrupted: true,
    })).toThrowError(expect.objectContaining({ code: 'ERR_UPDATE_CONVERSATION' }));
  });

  it('runs a Pi command that picks its own session unchanged', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    expect(manager.resolveCliLaunchCommand('panel-1', 'pi --continue', { agentType: 'pi' }).commandToRun).toBe('pi --continue');
    const chosen = manager.resolveCliLaunchCommand('panel-1', 'pi --session-id mine-1', { agentType: 'pi' });
    expect(chosen.commandToRun).toBe('pi --session-id mine-1');
    expect(chosen.customState.agentSessionId).toBe('mine-1');
  });

  it('resumes the exact recorded Pi update conversation without replaying input', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const sessionId = '6f1d2c3a-1111-4222-8333-444455556666';

    const result = manager.resolveCliLaunchCommand('panel', 'pi', {
      agentType: 'pi', agentSessionId: sessionId, updateResumeId: sessionId, wasInterrupted: true,
      initialInput: 'Do not replay this prompt', initialInputMode: 'stdin',
    });

    expect(result.commandToRun).toBe(`pi --session-id ${sessionId}`);
    expect(result.customState).toMatchObject({ agentSessionId: sessionId, initialInput: undefined, updateResumeId: undefined });
  });

  it('starts a fresh Antigravity launch bare, then reopens the captured conversation on restart and update recovery', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const logFile = path.join(getAppDirectory(), 'agent-id-logs', `${createHash('sha256').update('panel-agy').digest('hex').slice(0, 32)}.log`);
    const logWord = quoteShellWord(logFile, undefined);
    const fresh = manager.resolveCliLaunchCommand('panel-agy', 'agy --dangerously-skip-permissions', {});
    expect(fresh.commandToRun).toBe(`agy --dangerously-skip-permissions --log-file ${logWord}`);
    expect(fresh.isCliCommand).toBe(true);
    expect(fresh.customState).toMatchObject({
      agentType: 'agy',
      agentDetection: 'command',
      isCliPanel: true,
      launchCommand: 'agy --dangerously-skip-permissions',
    });
    expect(fresh.customState.agentSessionId).toBeUndefined();

    const conversationId = '9185c7d9-2fb6-4d7c-b961-60653809aee6';
    const resumed = manager.resolveCliLaunchCommand('panel-agy', 'agy --dangerously-skip-permissions', {
      agentSessionId: conversationId,
      wasInterrupted: true,
    });
    expect(resumed.commandToRun).toBe(`agy --dangerously-skip-permissions --conversation ${conversationId} --log-file ${logWord}`);
    expect(resumed.customState).toMatchObject({
      agentType: 'agy',
      agentSessionId: conversationId,
      wasInterrupted: undefined,
    });

    const updated = manager.resolveCliLaunchCommand('panel-agy', 'agy --dangerously-skip-permissions', {
      agentType: 'agy',
      agentSessionId: conversationId,
      updateResumeId: conversationId,
      wasInterrupted: true,
      initialInput: 'Do not replay this prompt',
      initialInputMode: 'stdin',
    });
    expect(updated.commandToRun).toBe(`agy --dangerously-skip-permissions --conversation ${conversationId} --log-file ${logWord}`);
    expect(updated.customState).toMatchObject({
      agentSessionId: conversationId,
      initialInput: undefined,
      updateResumeId: undefined,
    });
  });

  it('quotes the Antigravity panel --log-file per shell, skips non-direct commands, and recovers conversations synchronously after an abrupt reboot', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const panelId = 'panel-agy-reboot';
    const logFile = path.join(getAppDirectory(), 'agent-id-logs', `${createHash('sha256').update(panelId).digest('hex').slice(0, 32)}.log`);
    try {
      for (const shell of ['powershell', 'cmd', 'fish', 'bash']) {
        expect(manager.resolveCliLaunchCommand(panelId, 'agy --dangerously-skip-permissions', {}, shell).commandToRun)
          .toBe(`agy --dangerously-skip-permissions --log-file ${quoteShellWord(logFile, shell)}`);
      }
      expect(manager.resolveCliLaunchCommand(panelId, 'agy --continue', {}, 'powershell').commandToRun).toBe('agy --continue');
      expect(manager.resolveCliLaunchCommand(panelId, 'agy --log-file custom.log', {}, 'powershell').commandToRun).toBe('agy --log-file custom.log');
      expect(manager.resolveCliLaunchCommand(panelId, 'agy', { launchMode: 'wrapped', agentType: 'agy' }, 'powershell').commandToRun).toBe('agy');
      expect(manager.resolveCliLaunchCommand(panelId, 'agy', { sshHost: 'box' }, 'bash').commandToRun).toBe('agy');
      expect(manager.resolveCliLaunchCommand(panelId, 'agy', {}, 'bash', true).commandToRun).toBe('agy');
      expect(manager.resolveCliLaunchCommand(panelId, 'agy --dangerously-skip-permissions', {
        agentType: 'agy',
        customResume: { mode: 'reported', initialTemplate: '{command} --continue', resumeTemplate: '{command} --resume {sessionId}' },
      }, 'powershell').commandToRun).toBe('agy --dangerously-skip-permissions --continue');

      const createdId = '50743b39-f68c-4af7-86f5-e7aefd052f5f';
      const switchedId = 'b99b1be7-0c4e-4d1a-9f3e-2a6c8d7e5f10';
      mkdirSync(path.dirname(logFile), { recursive: true });
      writeFileSync(logFile, [
        `I1122 15:24:23.282096     979 server.go:1265] Created conversation ${createdId} (backend=BACKEND_TYPE_UNSPECIFIED)`,
        `I1122 15:31:02.101233     979 conversation_manager.go:210] Streaming conversation ${switchedId}`,
      ].join('\n'));

      const recovered = manager.resolveCliLaunchCommand(panelId, 'agy --dangerously-skip-permissions', {
        agentSessionId: createdId,
      }, 'powershell');
      expect(recovered.commandToRun).toBe(
        `agy --dangerously-skip-permissions --conversation ${switchedId} --log-file ${quoteShellWord(logFile, 'powershell')}`,
      );
      expect(recovered.customState.agentSessionId).toBe(switchedId);
    } finally {
      rmSync(path.dirname(logFile), { recursive: true, force: true });
    }
  });

  it('starts a fresh native OpenCode launch without a session selector', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'opencode --auto', {
      agentType: 'opencode',
    });

    expect(result.commandToRun).toBe('opencode --auto');
    expect(result.customState.agentSessionId).toBeUndefined();
    expect(result.customState).toMatchObject({
      agentType: 'opencode',
      isCliPanel: true,
      isCliReady: false,
      launchCommand: 'opencode --auto',
      wasInterrupted: undefined,
    });
  });

  it('reuses a persisted OpenCode id whether or not the panel was interrupted', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const sessionId = 'ses_Persisted123';

    for (const wasInterrupted of [undefined, true]) {
      const result = manager.resolveCliLaunchCommand('panel-1', 'opencode --auto', {
        agentType: 'opencode',
        agentSessionId: sessionId,
        wasInterrupted,
      });
      expect(result.commandToRun).toBe(`opencode --auto --session "${sessionId}"`);
      expect(result.customState.agentSessionId).toBe(sessionId);
      expect(result.customState.wasInterrupted).toBeUndefined();
    }
  });

  it.each([undefined, 'session'])('resumes the exact recorded OpenCode update conversation without replaying input (Session=%s)', orchestrationSessionId => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const state: TerminalPanelState = {
      agentType: 'opencode', agentSessionId: 'ses_Saved123', updateResumeId: 'ses_Saved123',
      orchestrationSessionId, preserveLaunchCommand: Boolean(orchestrationSessionId), wasInterrupted: true,
      initialInput: 'Do not replay this prompt', initialInputFile: '/saved/prompt.txt', initialInputMode: 'argument',
    };
    const before = structuredClone(state);

    const result = manager.resolveCliLaunchCommand('panel', 'opencode --auto', state);

    expect(result.commandToRun).toBe('opencode --auto --session "ses_Saved123"');
    expect(result.isCliCommand).toBe(true);
    expect(result.customState.agentSessionId).toBe(state.updateResumeId);
    expect(result.customState.initialInput).toBeUndefined();
    expect(result.customState.initialInputFile).toBeUndefined();
    expect(result.customState.updateResumeId).toBeUndefined();
    expect(state).toEqual(before);
  });

  it('refuses an OpenCode selector that differs from the recorded update conversation', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const state: TerminalPanelState = {
      agentType: 'opencode', agentSessionId: 'ses_Saved123', updateResumeId: 'ses_Saved12',
      initialInput: 'Do not replay this prompt', initialInputFile: '/saved/prompt.txt',
    };
    const before = structuredClone(state);

    expect(() => manager.resolveCliLaunchCommand('panel', 'opencode --auto', state)).toThrowError(expect.objectContaining({
      code: 'ERR_UPDATE_CONVERSATION', message: expect.stringContaining('No command or input was sent'),
    }));
    expect(state).toEqual(before);
  });

  it.each([
    { launchMode: 'wrapped' as const },
    { customResume: { mode: 'generated' as const, initialTemplate: '{command} {sessionId}', resumeTemplate: '{command} {sessionId}' } },
  ])('rejects incompatible OpenCode Session update launches before spawn: %j', async incompatibleState => {
    const manager = new TerminalPanelManager(inProcessEmulatorHost);
    const command = 'opencode --auto';
    const state: TerminalPanelState = {
      agentType: 'opencode', initialCommand: command, orchestrationSessionId: 'update-session',
      preserveLaunchCommand: true, agentSessionId: 'ses_Saved123', updateResumeId: 'ses_Saved123',
      customResumeStarted: true, wasInterrupted: true, ...incompatibleState,
    };
    const panel: ToolPanel = {
      id: 'update-panel', sessionId: 'session', type: 'terminal', title: 'OpenCode',
      state: { isActive: true, customState: state },
      metadata: { createdAt: '2026-10-19T00:00:00.000Z', lastActiveAt: '2026-10-19T00:00:00.000Z', position: 0 },
    };
    const before = structuredClone(state);
    const spawn = vi.fn(async () => { throw new Error('Unexpected PTY host spawn'); });
    setPaneRuntime({
      eventSink: { send: vi.fn() }, getWebviewContextMap: () => new Map(),
      getConfigManager: () => partialMock<ConfigManager>({ getPreferredShell: () => 'sh', getUsePtyHost: () => true }),
      getPtyHostRuntime: () => partialMock<PtyHostRuntime>({ spawn }),
    });
    vi.mocked(panelManager.getPanel).mockReturnValue(panel);
    const warmup = vi.spyOn(shellPathUtils, 'warmShellPath').mockResolvedValue();
    const shellPath = vi.spyOn(shellPathUtils, 'getShellPath').mockReturnValue(process.env.PATH ?? '');
    const shell = vi.spyOn(ShellDetector, 'getDefaultShell').mockReturnValue({ path: '/bin/sh', name: 'sh', args: [] });
    const resolve = vi.spyOn(openCodeLaunch, 'resolveOpenCodeLaunchCommand');
    const legacySpawn = vi.spyOn(pty, 'spawn').mockImplementation(() => { throw new Error('Unexpected legacy PTY spawn'); });
    try {
      const refusal = expect.objectContaining({ code: 'ERR_SESSION_OPENCODE_LAUNCH' });
      expect(() => testAccess<LaunchCommandAccess>(manager).resolveCliLaunchCommand('update-panel', command, state))
        .toThrowError(refusal);
      await expect(manager.initializeTerminal(panel, process.cwd())).rejects.toThrowError(refusal);
      expect(state).toEqual(before);
      expect(resolve).not.toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();
      expect(legacySpawn).not.toHaveBeenCalled();
      expect(panelManager.updatePanel).not.toHaveBeenCalled();
      expect(manager.getActiveTerminals()).toEqual([]);
    } finally {
      legacySpawn.mockRestore();
      resolve.mockRestore();
      shell.mockRestore();
      shellPath.mockRestore();
      warmup.mockRestore();
    }
  });

  it('adopts one explicit OpenCode selector without duplicating it', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const command = 'opencode --auto --session ses_Explicit123';

    const result = manager.resolveCliLaunchCommand('panel-1', command, {});

    expect(result.commandToRun).toBe(command);
    expect(result.customState.agentSessionId).toBe('ses_Explicit123');
    expect(result.commandToRun.match(/--session/g)).toHaveLength(1);
  });

  it('rejects conflicting OpenCode command and persisted selectors', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    expect(() => manager.resolveCliLaunchCommand(
      'panel-1',
      'opencode --session ses_Command123',
      { agentType: 'opencode', agentSessionId: 'ses_Persisted123' },
    )).toThrow('OpenCode command and persisted session ids differ');
  });

  it('keeps OpenCode initial input out of the launch command', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'opencode --auto', {
      agentType: 'opencode',
      initialInputMode: 'argument',
      initialInput: 'Review this change',
    });

    expect(result.commandToRun).not.toContain('Review this change');
    expect(result.commandToRun).not.toContain('--prompt');
    expect(result.customState.initialInputSentAt).toBeUndefined();
  });

  it('leaves wrapped OpenCode launches opaque without allocating an id', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const command = 'agent-farm run opencode';

    const result = manager.resolveCliLaunchCommand('panel-1', command, {
      agentType: 'opencode',
      launchMode: 'wrapped',
    });

    expect(result.commandToRun).toBe(command);
    expect(result.customState.agentSessionId).toBeUndefined();
  });

  it.each([
    'opencode --auto', '"/opt/agent tools/opencode" --auto',
    'PANE_TEST_FLAG=value opencode --auto', 'env PANE_TEST_FLAG=value opencode --auto',
  ])('routes direct OpenCode Session commands before preservation: %s', command => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const state: TerminalPanelState = {
      agentType: 'opencode', orchestrationSessionId: 'session', preserveLaunchCommand: true,
      agentSessionId: 'ses_Saved123', initialInputSentAt: '2026-10-06T12:00:00.000Z', initialInputError: 'Saved delivery error',
      scrollbackBuffer: 'Saved history', serializedBuffer: 'Saved screen',
    };
    const result = manager.resolveCliLaunchCommand('panel', command, state);
    expect(result.commandToRun).toBe(`${command} --session "ses_Saved123"`);
    expect(result.customState).toMatchObject({ ...state, preserveLaunchCommand: false, isCliPanel: true, isCliReady: false });
    expect(state.preserveLaunchCommand).toBe(true);
  });

  it.each(['claude', 'generated', 'reported'] as const)('rejects OpenCode custom resume before template allocation: %s', mode => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const state: TerminalPanelState = {
      agentType: 'claude', orchestrationSessionId: 'session', preserveLaunchCommand: true,
      customResume: { mode, initialTemplate: '{command} {sessionId}', resumeTemplate: '{command} {sessionId}' },
    };
    expect(() => manager.resolveCliLaunchCommand('panel', 'env FLAG=value opencode --auto', state)).toThrow(/OpenCode.*custom resume/i);
    expect(state.agentSessionId).toBeUndefined();
    expect(() => manager.resolveCliLaunchCommand('panel', 'my-launcher run', { ...state, agentType: 'opencode' })).toThrow(/OpenCode.*custom resume/i);
    expect(() => manager.resolveCliLaunchCommand('panel', 'env FLAG=value opencode --auto', state)).toThrowError(expect.objectContaining({
      code: 'ERR_SESSION_OPENCODE_LAUNCH', next: expect.stringContaining('opencode --auto'),
    }));
  });

  it('reports the OpenCode Session parser cause without changing state', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const state: TerminalPanelState = {
      agentType: 'opencode', orchestrationSessionId: 'session', agentSessionId: 'ses_Saved123',
      scrollbackBuffer: 'Saved history', initialInputSentAt: '2026-10-06T12:00:00.000Z',
    };
    const before = structuredClone(state);
    const resolve = vi.spyOn(openCodeLaunch, 'resolveOpenCodeLaunchCommand');
    expect(() => manager.resolveCliLaunchCommand('panel', 'opencode "unterminated', state)).toThrowError(expect.objectContaining({
      code: 'ERR_SESSION_OPENCODE_LAUNCH',
      message: expect.stringContaining('"OpenCode launch command has an unmatched quote"'),
      next: expect.stringContaining('opencode --auto'),
    }));
    expect(state).toEqual(before);
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each(['my-launcher run', 'bash -lc "opencode --auto"', 'env -i opencode --auto', 'command opencode --auto'])(
    'rejects unsupported OpenCode Session wrappers despite preservation: %s', command => {
      const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
      expect(() => manager.resolveCliLaunchCommand('panel', command, {
        agentType: 'opencode', orchestrationSessionId: 'session', preserveLaunchCommand: true,
      })).toThrow(/OpenCode.*wrapper/i);
    });

  it('rejects explicit wrapped OpenCode Sessions but keeps other-agent Session wrappers opaque', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    expect(() => manager.resolveCliLaunchCommand('panel', 'opencode --auto', {
      agentType: 'opencode', orchestrationSessionId: 'session', launchMode: 'wrapped',
    })).toThrow(/OpenCode.*wrapped/i);
    expect(() => manager.resolveCliLaunchCommand('panel', 'opencode --auto', {
      agentType: 'opencode', orchestrationSessionId: 'session', launchMode: 'wrapped',
    })).toThrowError(expect.objectContaining({
      code: 'ERR_SESSION_OPENCODE_LAUNCH', next: expect.stringContaining('opencode --auto'),
    }));
    const result = manager.resolveCliLaunchCommand('other-panel', 'my-launcher run', {
      agentType: 'claude', orchestrationSessionId: 'other-session', launchMode: 'wrapped', agentSessionId: 'saved-wrapper-id',
    });
    expect(result.commandToRun).toBe('my-launcher run');
    expect(result.customState.agentSessionId).toBe('saved-wrapper-id');
  });

  it.each([
    ['opencode --session ses_Other123', 'ids differ'],
    ['opencode --session ses_Saved123 -s ses_Other123', 'multiple session selectors'],
    ['opencode --continue', 'cannot use --continue'],
    ['opencode --prompt replay', 'avoid replaying'],
    ['opencode --session', 'selector is missing its operand'],
    ['opencode --session invalid', 'Invalid OpenCode session id from --session'],
  ])('rejects incompatible Session selectors despite preservation: %s', (command, error) => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const state: TerminalPanelState = {
      agentType: 'opencode', orchestrationSessionId: 'session', preserveLaunchCommand: true, agentSessionId: 'ses_Saved123',
    };
    const before = structuredClone(state);
    expect(() => manager.resolveCliLaunchCommand('panel', command, state)).toThrow(error);
    expect(() => manager.resolveCliLaunchCommand('panel', command, state)).toThrowError(expect.objectContaining({
      code: 'ERR_SESSION_OPENCODE_LAUNCH',
      message: expect.stringContaining(error), next: expect.stringContaining('opencode --auto'),
    }));
    expect(state).toEqual(before);
  });

  it('escapes shell-sensitive startup prompt arguments without changing ordinary prompts', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const unsafeCommandSubstitution = manager.resolveCliLaunchCommand('panel-1', 'codex --yolo', {
      agentType: 'codex',
      initialInputMode: 'argument',
      initialInput: 'BACKSLASH\\$(touch /tmp/pwned)',
    });
    const escapedShellSyntax = manager.resolveCliLaunchCommand('panel-2', 'codex --yolo', {
      agentType: 'codex',
      initialInputMode: 'argument',
      initialInput: 'plain $value and `cmd`',
    });
    const ordinaryPrompt = manager.resolveCliLaunchCommand('panel-3', 'codex --yolo', {
      agentType: 'codex',
      initialInputMode: 'argument',
      initialInput: 'Read the guide and initialize Pane Chat.',
    });

    expect(unsafeCommandSubstitution.commandToRun).toBe("codex --yolo 'BACKSLASH\\$(touch /tmp/pwned)'");
    expect(unsafeCommandSubstitution.commandToRun).not.toMatch(/(^|[^\\])(?:\\\\)*\$\(/);
    expect(escapedShellSyntax.commandToRun).toBe("codex --yolo 'plain $value and `cmd`'");
    expect(ordinaryPrompt.commandToRun).toBe("codex --yolo 'Read the guide and initialize Pane Chat.'");
  });

  it('never puts a startup prompt on a PowerShell or cmd command line, and drops it rather than typing it later', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    // Windows PowerShell drops the embedded quotes when it passes an argument to a native program,
    // which would turn this repository name into agent options; typed later, it could reach a shell.
    const prompt: TerminalPanelState = { initialInputMode: 'argument', initialInput: 'Repo demo" --dangerously-skip-permissions --append-system-prompt "$(Write-Output X);Write-Output Y' };

    for (const shellType of ['powershell', 'pwsh.exe', 'cmd']) {
      const codex = manager.resolveCliLaunchCommand('panel-1', 'codex --yolo', { agentType: 'codex', ...prompt }, shellType);
      const claude = manager.resolveCliLaunchCommand('11111111-1111-4111-8111-111111111111', 'claude', { agentType: 'claude', ...prompt }, shellType);

      expect(codex.commandToRun).toBe('codex --yolo');
      expect(claude.commandToRun).toBe('claude --session-id 11111111-1111-4111-8111-111111111111');
      for (const { customState } of [codex, claude]) {
        expect(customState.initialInput).toBeUndefined();
        expect(customState.initialInputSentAt).toBeUndefined();
        expect(customState.initialInputError).toContain('The starting message was not sent');
      }
    }
  });

  it('passes fresh Claude slash input as a quoted startup argument', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand(
      '11111111-1111-4111-8111-111111111111',
      'claude --dangerously-skip-permissions',
      {
        agentType: 'claude',
        initialInputMode: 'argument',
        initialInput: '/do TM-x',
      },
    );

    expect(result).toMatchObject({
      commandToRun: "claude --dangerously-skip-permissions --session-id 11111111-1111-4111-8111-111111111111 '/do TM-x'",
      isCliCommand: true,
      customState: {
        initialInputSentAt: expect.any(String),
        initialInputError: undefined,
      },
    });
  });

  it('preserves multiline Claude input in the quoted startup argument', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const input = 'First line\nSecond line with $value';

    const result = manager.resolveCliLaunchCommand(
      '11111111-1111-4111-8111-111111111111',
      'claude --dangerously-skip-permissions',
      {
        agentType: 'claude',
        initialInputMode: 'argument',
        initialInput: input,
      },
    );

    expect(result.commandToRun).toBe(
      "claude --dangerously-skip-permissions --session-id 11111111-1111-4111-8111-111111111111 'First line\nSecond line with $value'",
    );
    expect(result.customState.initialInputSentAt).toEqual(expect.any(String));
  });

  it('preserves custom native arguments on resume without submitting input', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const id = '22222222-2222-4222-8222-222222222222';
    const claude = manager.resolveCliLaunchCommand('panel', 'claude --model "my model" --permission-mode plan "implement the task"', {
      agentType: 'claude', agentSessionId: id, hasClaudeSessionId: true,
    });
    expect(claude.commandToRun).toBe(`claude --model "my model" --permission-mode plan --resume "${id}"`);
    expect(claude.customState.initialInputSentAt).toBeUndefined();
    const codex = manager.resolveCliLaunchCommand('panel', 'codex --model test --sandbox read-only', {
      agentType: 'codex', agentSessionId: id, wasInterrupted: true,
    });
    expect(codex.commandToRun).toBe(`codex --model test --sandbox read-only resume "${id}"`);
    expect(codex.customState.initialInputSentAt).toBeUndefined();
  });

  it('reopens an untouched Claude Session without resuming a nonexistent transcript', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const id = '00000000-0000-4000-8000-000000000001';
    const readable = vi.spyOn(claudeTranscripts, 'canReadClaudeTranscripts').mockReturnValue(true);
    const lookup = vi.spyOn(claudeTranscripts, 'findClaudeSessionTranscript').mockReturnValue(undefined);
    try {
      const result = manager.resolveCliLaunchCommand('panel', 'claude --model test', {
        agentType: 'claude', orchestrationSessionId: 'untouched', agentSessionId: id, hasClaudeSessionId: true,
      });
      expect(result.commandToRun).toBe(`claude --model test --session-id ${id}`);
      expect(result.customState.initialInputSentAt).toBeUndefined();
    } finally { readable.mockRestore(); lookup.mockRestore(); }
  });

  it('reopens an unused plain Claude tab with the same ID instead of resuming a nonexistent transcript (#1380)', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const id = '00000000-0000-4000-8000-000000001380';
    const readable = vi.spyOn(claudeTranscripts, 'canReadClaudeTranscripts').mockReturnValue(true);
    const lookup = vi.spyOn(claudeTranscripts, 'findClaudeSessionTranscript').mockReturnValue(undefined);
    try {
      const result = manager.resolveCliLaunchCommand(id, 'claude', {
        agentType: 'claude', agentSessionId: id, hasClaudeSessionId: true,
      });
      expect(lookup).toHaveBeenCalledWith(id);
      expect(result.commandToRun).toBe(`claude --session-id ${id}`);
      expect(result.customState.agentSessionId).toBe(id);
    } finally { readable.mockRestore(); lookup.mockRestore(); }
  });

  it('resumes a used plain Claude tab from its transcript', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const id = '00000000-0000-4000-8000-000000001381';
    const readable = vi.spyOn(claudeTranscripts, 'canReadClaudeTranscripts').mockReturnValue(true);
    const lookup = vi.spyOn(claudeTranscripts, 'findClaudeSessionTranscript').mockReturnValue('/claude/projects/old/transcript.jsonl');
    try {
      const result = manager.resolveCliLaunchCommand(id, 'claude --model test', {
        agentType: 'claude', agentSessionId: id, hasClaudeSessionId: true,
      });
      expect(result.commandToRun).toBe('claude --model test --resume "/claude/projects/old/transcript.jsonl"');
    } finally { readable.mockRestore(); lookup.mockRestore(); }
  });

  it.each([
    ['WSL', 'claude', true, true],
    ['unreadable transcripts', 'claude', false, false],
    // Pane looks in its own config dir; this Claude keeps its transcripts elsewhere.
    ['a command that sets its own CLAUDE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR=/elsewhere claude', false, true],
  ])('trusts the recorded Claude conversation when Pane cannot check transcripts (%s)', (_label, command, isWSL, readableTranscripts) => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const id = '00000000-0000-4000-8000-000000001382';
    const readable = vi.spyOn(claudeTranscripts, 'canReadClaudeTranscripts').mockReturnValue(readableTranscripts);
    const lookup = vi.spyOn(claudeTranscripts, 'findClaudeSessionTranscript').mockReturnValue(undefined);
    try {
      const result = manager.resolveCliLaunchCommand(id, command, {
        agentType: 'claude', agentSessionId: id, hasClaudeSessionId: true,
      }, undefined, isWSL);
      expect(lookup).not.toHaveBeenCalled();
      expect(result.commandToRun).toBe(`${command} --resume "${id}"`);
    } finally { readable.mockRestore(); lookup.mockRestore(); }
  });

  it.each(['claude --resume old', 'claude --session-id=mine', 'claude -c', 'agent-farm run team/lead'])(
    'keeps the WSL Session launch when the command owns its conversation: %s', command => {
      const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
      const launch = manager.resolveCliLaunchCommand('lead', command, {
        agentType: 'claude', orchestrationSessionId: 'session',
        customResume: { mode: 'reported', initialTemplate: '{command}', resumeTemplate: '{command} --resume {sessionId}' },
      }, 'bash', true);
      expect(launch.commandToRun).toBe(command);
      expect(launch.customState.agentSessionId).toBeUndefined();
    },
  );

  it('does not mistake a Codex option value for a subcommand on resume', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const command = 'codex -c model_instructions_file="/tmp/review.md"';
    const result = manager.resolveCliLaunchCommand('panel', command, { agentType: 'codex', agentSessionId: 'saved-thread', wasInterrupted: true });
    expect(result.commandToRun).toBe(`${command} resume "saved-thread"`);
  });

  it('pins resumed Codex Sessions to their managed directory without overriding user cwd arguments', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const state: TerminalPanelState = { agentType: 'codex', orchestrationSessionId: 'session', orchestrationWorkspace: '/tmp/new session', agentSessionId: 'saved-thread' };
    expect(manager.resolveCliLaunchCommand('panel', 'codex --yolo', state).commandToRun)
      .toBe(`codex -c project_doc_max_bytes=2147483647 --yolo resume "saved-thread" --cd '/tmp/new session'`);
    expect(manager.resolveCliLaunchCommand('panel', 'codex --cd /custom', state).commandToRun)
      .toBe('codex -c project_doc_max_bytes=2147483647 --cd /custom resume "saved-thread"');
  });

  describe('has Codex read a Session\'s whole AGENTS.md, past its 32 KiB default', () => {
    const limit = '-c project_doc_max_bytes=2147483647';
    const lead: TerminalPanelState = { agentType: 'codex', orchestrationSessionId: 'session' };
    const launch = (state: TerminalPanelState, command = 'codex --yolo', shell: string | undefined = undefined, isWSL = false) =>
      testAccess<LaunchCommandAccess>(new TerminalPanelManager()).resolveCliLaunchCommand('panel', command, state, shell, isWSL).commandToRun;

    it.each([['PowerShell', 'powershell', false], ['Git Bash', 'gitbash', false], ['WSL', 'bash', true]])('on a start and a resume (%s)', (_label, shell, isWSL) => {
      expect(launch(lead, 'codex --yolo', shell, isWSL)).toBe(`codex ${limit} --yolo`);
      expect(launch({ ...lead, agentSessionId: 'saved-thread' }, 'codex --yolo', shell, isWSL)).toBe(`codex ${limit} --yolo resume "saved-thread"`);
    });

    it('in a tab opened beside the Session\'s own agent, which names no Session itself', () => {
      vi.mocked(panelManager.getPanel).mockReturnValue(testAccess<ToolPanel>({ id: 'panel', sessionId: '__orchestration_session_1___terminal__' }));
      expect(launch({ agentType: 'codex' })).toBe(`codex ${limit} --yolo`);
    });

    it('through Agent Farm, by the agent its launch record names', () => {
      const home = path.join(os.tmpdir(), `pane-launch-record-${process.pid}`);
      // os.homedir() reads HOME on macOS and Linux and USERPROFILE on Windows.
      vi.stubEnv('HOME', home);
      vi.stubEnv('USERPROFILE', home);
      const records = path.join(home, '.local', 'state', 'agent-farm', 'launches');
      mkdirSync(records, { recursive: true });
      try {
        const run = 'agent-farm run greenfield/orchestrator';
        const resume = (harness: string) => {
          writeFileSync(path.join(records, 'launch-1.json'), JSON.stringify({ profile: 'greenfield/orchestrator', harness }));
          return launch({ ...lead, agentSessionId: 'launch-1', customResumeStarted: true, preserveLaunchCommand: true }, run);
        };
        expect(resume('codex')).toBe(`${run} --native-arg=--config --native-arg=project_doc_max_bytes=2147483647 --resume "launch-1"`);
        // The saved agent is stale: this conversation runs Claude, which would refuse Codex's flag.
        expect(resume('claude')).toBe(`${run} --resume "launch-1"`);
      } finally { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); }
    });

    it('and leaves a Codex tab in an ordinary Pane alone', () => {
      vi.mocked(panelManager.getPanel).mockReturnValue(testAccess<ToolPanel>({ id: 'panel', sessionId: 'pane-1' }));
      expect(launch({ agentType: 'codex' })).toBe('codex --yolo');
    });
  });

  describe('quotes the resumed Codex folder for the terminal\'s own shell', () => {
    // A legal folder name that each shell would expand if it were quoted for another shell.
    const hostile = 'C:\\repos\\a b\\$(Write-Output PANE_SECURITY_SENTINEL)\\it\'s ’q’ `tick\\wt';
    const resumeWord = (shellType: string | undefined, directory = hostile, field: 'resumeDirectory' | 'orchestrationWorkspace' = 'resumeDirectory'): string | undefined => {
      const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
      const state: TerminalPanelState = { agentType: 'codex', agentSessionId: 'saved-thread', [field]: directory };
      const { commandToRun } = manager.resolveCliLaunchCommand('panel', 'codex --yolo', state, shellType);
      const prefix = 'codex --yolo resume "saved-thread"';
      expect(commandToRun.startsWith(prefix)).toBe(true);
      const rest = commandToRun.slice(prefix.length);
      if (!rest) return undefined;
      expect(rest.startsWith(' --cd ')).toBe(true);
      return rest.slice(' --cd '.length);
    };

    it.each(['powershell', 'pwsh', 'powershell.exe', 'pwsh.exe'])('single-quotes it for %s, doubling straight and typographic single quotes', shell => {
      expect(resumeWord(shell)).toBe('\'C:\\repos\\a b\\$(Write-Output PANE_SECURITY_SENTINEL)\\it\'\'s ’’q’’ `tick\\wt\'');
      expect(resumeWord(shell, 'C:\\x‘y‚z‛w')).toBe('\'C:\\x‘‘y‚‚z‛‛w\'');
    });

    it('double-quotes it for cmd, and skips pinning a folder cmd would expand', () => {
      expect(resumeWord('cmd.exe')).toBe('"C:\\repos\\a b\\$(Write-Output PANE_SECURITY_SENTINEL)\\it\'s ’q’ `tick\\wt"');
      expect(resumeWord('cmd', 'C:\\repos\\%PATH%\\wt')).toBeUndefined();
      expect(resumeWord('cmd', 'C:\\repos\\a!b\\wt')).toBeUndefined();
      expect(resumeWord('cmd', 'C:\\repos\\a"b\\wt')).toBeUndefined();
      expect(resumeWord('cmd', 'C:\\repos\\a\nb\\wt')).toBeUndefined();
    });

    it('single-quotes it for fish, escaping backslashes and single quotes', () => {
      expect(resumeWord('fish')).toBe('\'C:\\\\repos\\\\a b\\\\$(Write-Output PANE_SECURITY_SENTINEL)\\\\it\\\'s ’q’ `tick\\\\wt\'');
    });

    it.each(['bash', 'zsh', 'sh', 'gitbash', '/bin/zsh', undefined])('single-quotes it for POSIX shells (%s)', shell => {
      expect(resumeWord(shell)).toBe('\'C:\\repos\\a b\\$(Write-Output PANE_SECURITY_SENTINEL)\\it\'\\\'\'s ’q’ `tick\\wt\'');
    });

    it('quotes a managed orchestration workspace the same way', () => {
      expect(resumeWord('powershell', hostile, 'orchestrationWorkspace')).toBe(resumeWord('powershell'));
    });

    it.skipIf(process.platform !== 'win32')('passes the folder through PowerShell as one literal word', () => {
      // A managed workspace takes the same path, and was quoted for a POSIX shell before.
      const word = resumeWord('powershell', hostile, 'orchestrationWorkspace');
      expect(word).toBeDefined();
      const result = spawnSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Write-Output ${word}`,
      ], { encoding: 'utf8' });
      expect(result.status).toBe(0);
      const stdout = result.stdout.replace(/\r?\n$/, '');
      expect(stdout).toBe(hostile);
      // The sentinel appears only inside the literal text, never as the output of an expansion.
      expect(stdout.split('PANE_SECURITY_SENTINEL').length).toBe(2);
      expect(stdout).toContain('$(Write-Output PANE_SECURITY_SENTINEL)');
    });
  });

  it('uses generic templates to allocate and resume a wrapper conversation without changing its saved command', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const command = 'my-launcher profile --label "review work"';
    const customResume = { mode: 'generated', initialTemplate: '{command} -- --session-id {sessionId}', resumeTemplate: '{command} -- --resume {sessionId}' } satisfies NonNullable<TerminalPanelState['customResume']>;
    const first = manager.resolveCliLaunchCommand('panel', command, { initialCommand: command, customResume });
    expect(first.customState.agentSessionId).toMatch(/^[a-f0-9-]{36}$/);
    expect(first.commandToRun).toBe(`${command} -- --session-id "${first.customState.agentSessionId}"`);
    expect(first.customState.initialCommand).toBe(command);
    const restarted = testAccess<LaunchCommandAccess>(new TerminalPanelManager()).resolveCliLaunchCommand('panel', command, first.customState);
    expect(restarted.commandToRun).toBe(`${command} -- --resume "${first.customState.agentSessionId}"`);
    expect(restarted.customState.initialInputSentAt).toBeUndefined();
  });

  it('resumes direct Claude only when the allocated conversation has a transcript', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const lookup = vi.spyOn(claudeTranscripts, 'findClaudeSessionTranscript').mockReturnValue(undefined);
    const readable = vi.spyOn(claudeTranscripts, 'canReadClaudeTranscripts').mockReturnValue(true);
    try {
      const command = 'claude --model sonnet';
      const first = manager.resolveCliLaunchCommand('panel', command, { initialCommand: command, customResume: {
        mode: 'claude', initialTemplate: '{command} -- --session-id {sessionId}', resumeTemplate: '{command} -- --resume {sessionId}',
      } });
      expect(manager.resolveCliLaunchCommand('panel', command, first.customState).commandToRun).toBe(first.commandToRun);
      lookup.mockReturnValue('/private/transcript.jsonl');
      expect(manager.resolveCliLaunchCommand('panel', command, first.customState).commandToRun)
        .toBe(`${command} -- --resume "${first.customState.agentSessionId}"`);
    } finally { lookup.mockRestore(); readable.mockRestore(); }
  });

  it('resumes wrapped Claude by its recorded conversation without assuming the app configuration matches its launcher', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const readable = vi.spyOn(claudeTranscripts, 'canReadClaudeTranscripts').mockReturnValue(true);
    try {
      const command = 'any-launcher my-profile';
      const first = manager.resolveCliLaunchCommand('panel', command, { initialCommand: command, customResume: {
        mode: 'claude', initialTemplate: '{command} -- --session-id {sessionId}', resumeTemplate: '{command} -- --resume {sessionId}',
      } });
      expect(manager.resolveCliLaunchCommand('panel', command, first.customState).commandToRun)
        .toBe(`${command} -- --resume "${first.customState.agentSessionId}"`);
    } finally { readable.mockRestore(); }
  });

  it('keeps an env prefix and home paths when resuming a Codex command with a prompt', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const result = manager.resolveCliLaunchCommand('panel', 'CODEX_HOME=~/codex-work codex --yolo "fix the bug"', {
      agentType: 'codex', agentSessionId: 'thread-1', wasInterrupted: true,
    });
    expect(result.commandToRun).toBe('CODEX_HOME=~/codex-work codex --yolo resume "thread-1"');
  });

  it.each([
    ['CODEX_HOME="/tmp/my codex" codex "fix bug"', 'CODEX_HOME="/tmp/my codex" codex resume "thread-1"'],
    ['codex --cd "$HOME/repo" "fix bug"', 'codex --cd "$HOME/repo" resume "thread-1"'],
    ['codex -- "fix bug"', 'codex resume "thread-1"'],
    ['codex -- "review"', 'codex resume "thread-1"'],
    ['codex --cd "$HOME/repo" -- "--model is broken"', 'codex --cd "$HOME/repo" resume "thread-1"'],
    ['codex --', 'codex resume "thread-1"'],
  ])('preserves shell argument spelling on resume: %s', (command, expected) => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    expect(manager.resolveCliLaunchCommand('panel', command, {
      agentType: 'codex', agentSessionId: 'thread-1', wasInterrupted: true,
    }).commandToRun).toBe(expected);
  });

  it.each([
    'claude --debug-file /tmp/claude.log',
    'claude --permission-prompt-tool mcp__pane-permissions__approve_permission',
    'claude --future-setting value',
  ])('keeps option operands on Claude resume: %s', command => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    expect(manager.resolveCliLaunchCommand('panel', command, {
      agentType: 'claude', agentSessionId: '22222222-2222-4222-8222-222222222222', hasClaudeSessionId: true,
    }).commandToRun).toBe(`${command} --resume "22222222-2222-4222-8222-222222222222"`);
  });

  it('allocates a Claude session when resume flags appear only inside an option value', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const command = 'claude --append-system-prompt "use -c for config"';
    const result = manager.resolveCliLaunchCommand('panel', command, { agentType: 'claude' });
    expect(result.commandToRun).toBe(`${command} --session-id ${result.customState.agentSessionId}`);
  });

  it('resumes wrapped Codex by captured ID and never guesses the latest conversation', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const command = 'another-wrapper run profile';
    const state: TerminalPanelState = { customResume: {
      mode: 'codex', initialTemplate: '{command}', resumeTemplate: '{command} -- resume {sessionId}',
    }, wasInterrupted: true };
    expect(manager.resolveCliLaunchCommand('panel', command, state).commandToRun).toBe(command);
    expect(manager.resolveCliLaunchCommand('panel', command, { ...state, agentSessionId: 'saved-thread' }).commandToRun)
      .toBe(`${command} -- resume "saved-thread"`);
  });

  it('rejects resume templates that cannot identify the saved conversation', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    expect(() => manager.resolveCliLaunchCommand('panel', 'wrapper', { customResume: {
      mode: 'reported', initialTemplate: '{command}', resumeTemplate: '{command} --latest',
    } })).toThrow('must contain {sessionId}');
  });

  it('passes Session wrapper commands through without appending agent flags or prompts', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const command = 'agent-farm run planner -- --model "my model"';
    const result = manager.resolveCliLaunchCommand('panel', command, {
      agentType: 'claude', preserveLaunchCommand: true, wasInterrupted: true,
      agentSessionId: '22222222-2222-4222-8222-222222222222', hasClaudeSessionId: true,
    });
    expect(result.commandToRun).toBe(command);
    expect(result.customState.initialInputSentAt).toBeUndefined();
  });

  it('keeps resumed Claude input composer-bound', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand(
      '11111111-1111-4111-8111-111111111111',
      'claude --dangerously-skip-permissions',
      {
        agentType: 'claude',
        hasClaudeSessionId: true,
        agentSessionId: '22222222-2222-4222-8222-222222222222',
        initialInputMode: 'argument',
        initialInput: '/do TM-x',
      },
    );

    expect(result.commandToRun).toBe(
      'claude --dangerously-skip-permissions --resume "22222222-2222-4222-8222-222222222222"',
    );
    expect(result.customState).not.toHaveProperty('initialInputSentAt');
  });

  it('launches a fresh Cursor panel through the create-chat compound', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'cursor-agent --force --trust', {
      agentType: 'cursor',
    });

    expect(result).toMatchObject({
      commandToRun:
        'if __PANE_CURSOR_CHAT="$(cursor-agent create-chat 2>/dev/null)" && [ -n "$__PANE_CURSOR_CHAT" ]; '
        + 'then printf \'\\npane-cursor-chat-id: %s\\n\' "$__PANE_CURSOR_CHAT"; '
        + 'cursor-agent --force --trust --resume "$__PANE_CURSOR_CHAT"; '
        + 'else cursor-agent --force --trust; fi',
      isCliCommand: true,
      customState: {
        agentType: 'cursor',
        isCliPanel: true,
        isCliReady: false,
      },
    });
  });

  it('passes fresh Cursor initial input as a startup prompt argument on both compound branches', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'cursor-agent --force --trust', {
      agentType: 'cursor',
      initialInputMode: 'argument',
      initialInput: 'Read "the guide" and initialize `Pane Chat`.',
    });

    const quoted = "'Read \"the guide\" and initialize `Pane Chat`.'";
    expect(result.commandToRun).toContain(`--resume "$__PANE_CURSOR_CHAT" ${quoted}; `);
    expect(result.commandToRun).toContain(`else cursor-agent --force --trust ${quoted}; fi`);
    expect(result.customState).toMatchObject({
      agentType: 'cursor',
      initialInputSentAt: expect.any(String),
      initialInputError: undefined,
    });
  });

  it('uses fish-compatible syntax for a fresh Cursor launch in fish', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'cursor-agent --force --trust', {
      agentType: 'cursor',
    }, 'fish');

    expect(result.commandToRun).toBe(
      'if set __PANE_CURSOR_CHAT (cursor-agent create-chat 2>/dev/null); and test -n "$__PANE_CURSOR_CHAT"; '
      + 'printf \'\\npane-cursor-chat-id: %s\\n\' "$__PANE_CURSOR_CHAT"; '
      + 'cursor-agent --force --trust --resume "$__PANE_CURSOR_CHAT"; '
      + 'else; cursor-agent --force --trust; end',
    );
  });

  it('resumes an interrupted Cursor panel with its captured chat id', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'cursor-agent --force --trust', {
      agentType: 'cursor',
      wasInterrupted: true,
      agentSessionId: '7403f755-6758-40d3-bb69-2cd356dd9bf0',
    });

    expect(result).toMatchObject({
      commandToRun: 'cursor-agent --force --trust --resume "7403f755-6758-40d3-bb69-2cd356dd9bf0"',
      isCliCommand: true,
      customState: {
        agentType: 'cursor',
        wasInterrupted: undefined,
      },
    });
  });

  it('continues the latest Cursor chat when an interrupted panel has no captured id', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'cursor-agent --force --trust', {
      agentType: 'cursor',
      wasInterrupted: true,
    });

    expect(result).toMatchObject({
      commandToRun: 'cursor-agent --force --trust --continue',
      isCliCommand: true,
      customState: {
        wasInterrupted: undefined,
      },
    });
  });

  it('keeps Codex launch options when resuming an interrupted panel', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const initialCommand = `codex --yolo -c 'agents.explorer.config_file="/data/.codex/agents/explorer.toml"'`;

    const result = manager.resolveCliLaunchCommand('panel-1', initialCommand, {
      agentType: 'codex',
      wasInterrupted: true,
      agentSessionId: 'thread-1',
    });

    expect(result).toMatchObject({
      commandToRun: `codex --yolo -c 'agents.explorer.config_file="/data/.codex/agents/explorer.toml"' resume "thread-1"`,
      isCliCommand: true,
    });
  });

  it('drops other Codex options, such as a prompt, when resuming', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'codex --yolo "fix the bug"', {
      agentType: 'codex',
      wasInterrupted: true,
      agentSessionId: 'thread-1',
    });

    expect(result).toMatchObject({ commandToRun: 'codex --yolo resume "thread-1"' });
  });

  it('keeps Enter as the default initial input submit strategy', async () => {
    const manager = testAccess<InitialInputAccess>(new TerminalPanelManager());
    const terminal = createTerminal();
    manager.terminals.set(terminal.panelId, terminal);
    vi.mocked(panelManager.getPanel).mockReturnValue({
      id: terminal.panelId,
      sessionId: terminal.sessionId,
      type: 'terminal',
      title: 'Tool',
      state: {
        isActive: true,
        customState: {
          initialInput: 'hello tool',
        },
      },
      metadata: {
        createdAt: '2026-01-01T00:00:00.000Z',
        lastActiveAt: '2026-01-01T00:01:00.000Z',
        position: 0,
      },
    });

    manager.sendInitialInputOnce(terminal.panelId);
    await flushPromises();

    expect(terminal.pty.write).toHaveBeenCalledWith('hello tool\r');
    disposeFlowControlRecord(terminal.flowControl);
  });
});

describe('TerminalPanelManager agent session capture', () => {
  const CURSOR_CHAT_ID = '7403f755-6758-40d3-bb69-2cd356dd9bf0';

  afterEach(() => {
    vi.mocked(panelManager.getPanel).mockReset();
    vi.mocked(panelManager.updatePanel).mockReset();
  });

  const mockPanel = (agentType: string, initialCommand: string, panelId = 'panel-1') => {
    vi.mocked(panelManager.updatePanel).mockResolvedValue(undefined);
    vi.mocked(panelManager.getPanel).mockReturnValue({
      id: panelId,
      sessionId: 'session-1',
      type: 'terminal',
      title: 'Agent',
      state: {
        isActive: true,
        customState: { agentType, initialCommand, isCliPanel: true },
      },
      metadata: {
        createdAt: '2026-01-01T00:00:00.000Z',
        lastActiveAt: '2026-01-01T00:01:00.000Z',
        position: 0,
      },
    });
  };

  it('persists the Cursor chat id scraped from the marker line', () => {
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager());
    const terminal = createTerminal({ agentType: 'cursor' });
    mockPanel('cursor', 'cursor-agent --force --trust');

    manager.captureAgentSessionId(terminal, `\r\npane-cursor-chat-id: ${CURSOR_CHAT_ID}\r\n`);

    expect(terminal.capturedAgentSessionId).toBe(CURSOR_CHAT_ID);
    expect(panelManager.updatePanel).toHaveBeenCalledWith('panel-1', {
      state: expect.objectContaining({
        customState: expect.objectContaining({ agentType: 'cursor', agentSessionId: CURSOR_CHAT_ID }),
      }),
    });
    disposeFlowControlRecord(terminal.flowControl);
  });

  it.each([undefined, 'claude', 'codex'] as const)('captures a reported ID with detected identity %s across output chunks', agentType => {
    const command = 'unknown-launcher';
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager());
    const terminal = createTerminal();
    terminal.agentType = agentType;
    mockPanel('claude', command);
    const panel = panelManager.getPanel('panel-1');
    if (!panel) throw new Error('Missing panel fixture');
    panel.state.customState = { initialCommand: command, agentType, customResume: {
      mode: 'reported', initialTemplate: '{command}', resumeTemplate: '{command} --continue {sessionId}',
    } };
    manager.captureAgentSessionId(terminal, `To continue, run codex resume ${CURSOR_CHAT_ID}\r\n`);
    expect(terminal.capturedAgentSessionId).toBeUndefined();
    manager.captureAgentSessionId(terminal, '\r\nPANE_AGENT_SESSION_');
    expect(terminal.capturedAgentSessionId).toBeUndefined();
    manager.captureAgentSessionId(terminal, 'ID=custom-thread-123\r\n');
    expect(terminal.capturedAgentSessionId).toBe('custom-thread-123');
    expect(panelManager.updatePanel).toHaveBeenCalledWith('panel-1', { state: expect.objectContaining({
      customState: expect.objectContaining({ agentSessionId: 'custom-thread-123' }),
    }) });
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('keeps an allocated custom resume ID after detecting Codex', () => {
    const manager = testAccess<AgentSessionCaptureAccess & LaunchCommandAccess>(new TerminalPanelManager());
    const terminal = createTerminal({ agentType: 'codex' });
    mockPanel('codex', 'wrapper');
    const panel = panelManager.getPanel('panel-1');
    if (!panel) throw new Error('Missing panel fixture');
    const customState: TerminalPanelState = {
      initialCommand: 'wrapper', agentType: 'codex', agentSessionId: 'allocated-thread', customResumeStarted: true,
      customResume: { mode: 'generated', initialTemplate: '{command} --id {sessionId}', resumeTemplate: '{command} --continue {sessionId}' },
    };
    panel.state.customState = customState;
    manager.captureAgentSessionId(terminal, `To continue, run codex resume ${CURSOR_CHAT_ID}\r\n`);
    expect(panelManager.updatePanel).not.toHaveBeenCalled();
    const launch = manager.resolveCliLaunchCommand('panel-1', 'wrapper', customState);
    expect(launch.commandToRun).toBe('wrapper --continue "allocated-thread"');
    expect(launch.customState.agentType).toBe('codex');
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('still captures Codex resume ids from screen output', () => {
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager());
    const terminal = createTerminal({ agentType: 'codex' });
    mockPanel('codex', 'codex --yolo');

    manager.captureAgentSessionId(terminal, `To continue, run codex resume ${CURSOR_CHAT_ID}\r\n`);

    expect(terminal.capturedAgentSessionId).toBe(CURSOR_CHAT_ID);
    expect(panelManager.updatePanel).toHaveBeenCalledWith('panel-1', {
      state: expect.objectContaining({
        customState: expect.objectContaining({ agentType: 'codex', agentSessionId: CURSOR_CHAT_ID }),
      }),
    });
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('ignores marker lines when the panel is not a cursor panel', () => {
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager());
    const terminal = createTerminal({ agentType: 'codex' });
    mockPanel('codex', 'codex --yolo');

    manager.captureAgentSessionId(terminal, `pane-cursor-chat-id: ${CURSOR_CHAT_ID}\r\n`);

    expect(terminal.capturedAgentSessionId).toBeUndefined();
    expect(panelManager.updatePanel).not.toHaveBeenCalled();
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('persists the captured session id for the terminal agent on state save', async () => {
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager());
    const terminal = createTerminal({ agentType: 'cursor', capturedAgentSessionId: CURSOR_CHAT_ID });
    manager.terminals.set(terminal.panelId, terminal);
    mockPanel('cursor', 'cursor-agent --force --trust');

    await manager.saveTerminalState(terminal.panelId);

    expect(panelManager.updatePanel).toHaveBeenCalledWith(terminal.panelId, {
      state: expect.objectContaining({
        customState: expect.objectContaining({ agentType: 'cursor', agentSessionId: CURSOR_CHAT_ID }),
      }),
    });
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('saves the conversation an Antigravity tab switched to with /resume after its first capture', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'agy-home-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    const first = '50743b39-f68c-4af7-86f5-e7aefd052f5f';
    const switched = 'b99b1be7-0c4e-4d1a-9f3e-2a6c8d7e5f10';
    const subagent = 'eddf6250-6b1e-4892-86d2-7857dfd9c089';
    const logFile = path.join(home, '.gemini/antigravity-cli/log/cli-20261122_152410.log');
    await mkdir(path.dirname(logFile), { recursive: true });
    await writeFile(logFile, [
      'I1122 15:24:10.205943      82 server.go:2650] Starting language server process with pid 4242',
      `I1122 15:24:23.282096     979 server.go:1265] Created conversation ${first} (backend=BACKEND_TYPE_UNSPECIFIED)`,
      `I1122 15:31:02.101233     979 conversation_manager.go:210] Streaming conversation ${switched}`,
      `I1122 15:31:05.440112    1024 server.go:1283] Starting conversation update stream for ${subagent}`,
    ].join('\n'));
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager(undefined, undefined, async () => 4242));
    const terminal = createTerminal({ agentType: 'agy', capturedAgentSessionId: first });
    manager.terminals.set(terminal.panelId, terminal);
    mockPanel('agy', 'agy');

    await manager.saveTerminalState(terminal.panelId);

    expect(terminal.capturedAgentSessionId).toBe(switched);
    expect(panelManager.updatePanel).toHaveBeenLastCalledWith(terminal.panelId, {
      state: expect.objectContaining({
        customState: expect.objectContaining({ agentType: 'agy', agentSessionId: switched }),
      }),
    });
    manager.terminals.delete(terminal.panelId);
    disposeFlowControlRecord(terminal.flowControl);
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  it('captures the Antigravity conversation id from its exit resume block and ignores indented TUI output', () => {
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager());
    const terminal = createTerminal({ agentType: 'agy' });
    const conversationId = 'e99fd591-681e-4d96-9191-4b7a786d5e25';
    const quotedId = '11111111-2222-3333-4444-555555555555';
    mockPanel('agy', 'agy --dangerously-skip-permissions');

    manager.captureAgentSessionId(
      terminal,
      `  Resume with -c (or command below):\r\n  agy --conversation=${quotedId}\r\n`,
    );
    expect(terminal.capturedAgentSessionId).toBeUndefined();
    expect(panelManager.updatePanel).not.toHaveBeenCalled();

    manager.captureAgentSessionId(
      terminal,
      `\x1b[J\x1b[?2004l\x1b[0 q\x1b]7501;state=idle:app=antigravity\x07\r\nResume with -c (or command below):\r\nagy --conversation=${conversationId}\r\n`,
    );

    expect(terminal.capturedAgentSessionId).toBe(conversationId);
    expect(panelManager.updatePanel).toHaveBeenCalledWith(
      'panel-1',
      expect.objectContaining({
        state: expect.objectContaining({
          customState: expect.objectContaining({
            agentType: 'agy',
            agentSessionId: conversationId,
          }),
        }),
      }),
    );
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('reads a running Antigravity tab\'s conversation id from its log, even when agy goes quiet right after replying', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'agy-home-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const conversationId = '50743b39-f68c-4af7-86f5-e7aefd052f5f';
    const logFile = path.join(home, '.gemini/antigravity-cli/log/cli-20261122_152410.log');
    await mkdir(path.dirname(logFile), { recursive: true });
    await writeFile(logFile, 'I1122 15:24:10.205943      82 server.go:2650] Starting language server process with pid 4242\n');
    const readForegroundGroup = vi.fn(async () => 4242);
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager(undefined, undefined, readForegroundGroup));
    const terminal = createTerminal({ agentType: 'agy' });
    manager.terminals.set('panel-1', terminal);
    mockPanel('agy', 'agy');

    // agy draws its prompt: no conversation yet.
    manager.captureAgentSessionId(terminal, '> ');
    await vi.waitFor(() => expect(readForegroundGroup).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(terminal.loggedSessionIdReadInFlight).toBe(false));
    expect(terminal.capturedAgentSessionId).toBeUndefined();

    // The first message creates the conversation; agy replies at once, then prints nothing more.
    await writeFile(logFile, `I1122 15:24:23.282096     979 server.go:1265] Created conversation ${conversationId} (backend=BACKEND_TYPE_UNSPECIFIED)\n`, { flag: 'a' });
    manager.captureAgentSessionId(terminal, 'Done.');
    expect(readForegroundGroup).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);

    await vi.waitFor(() => expect(terminal.capturedAgentSessionId).toBe(conversationId));
    expect(panelManager.updatePanel).toHaveBeenCalledWith('panel-1', {
      state: expect.objectContaining({
        customState: expect.objectContaining({ agentType: 'agy', agentSessionId: conversationId }),
      }),
    });
    manager.terminals.delete('panel-1');
    disposeFlowControlRecord(terminal.flowControl);
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  it('polls the panel --log-file without foreground pid lookup and updates across /new and /resume switches and post-exit saves', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-panel-log-'));
    const logFile = path.join(dir, 'panel.log');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const first = '50743b39-f68c-4af7-86f5-e7aefd052f5f';
    const second = 'b99b1be7-0c4e-4d1a-9f3e-2a6c8d7e5f10';
    const third = 'c41d8a22-91b3-4e07-8a11-7b3c9d0e1f22';
    await writeFile(logFile, `I1122 15:24:23.282096     979 server.go:1265] Created conversation ${first} (backend=BACKEND_TYPE_UNSPECIFIED)\n`);
    // Windows and post-Ctrl+C shells return undefined or a shell pid from readForegroundGroup.
    const readForegroundGroup = vi.fn(async () => undefined);
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager(undefined, undefined, readForegroundGroup));
    const terminal = createTerminal({ agentType: 'agy', sessionIdLogFile: logFile });
    manager.terminals.set('panel-1', terminal);
    mockPanel('agy', 'agy --dangerously-skip-permissions');

    manager.captureAgentSessionId(terminal, 'First reply');
    await vi.waitFor(() => expect(terminal.capturedAgentSessionId).toBe(first));
    expect(readForegroundGroup).not.toHaveBeenCalled();

    // User switches conversations via /new or /resume while the tab stays open.
    await writeFile(logFile, `I1122 15:31:02.204512     980 conversation_manager.go:210] Streaming conversation ${second}\n`, { flag: 'a' });
    manager.captureAgentSessionId(terminal, 'Switched reply');
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => expect(terminal.capturedAgentSessionId).toBe(second));

    // Another switch right before quit, saved after Ctrl+C already exited agy.
    await writeFile(logFile, `I1122 15:35:00.000000     980 server.go:1265] Created conversation ${third} (backend=BACKEND_TYPE_UNSPECIFIED)\n`, { flag: 'a' });
    await manager.saveTerminalState('panel-1');
    expect(terminal.capturedAgentSessionId).toBe(third);
    expect(panelManager.updatePanel).toHaveBeenLastCalledWith('panel-1', {
      state: expect.objectContaining({
        customState: expect.objectContaining({ agentType: 'agy', agentSessionId: third }),
      }),
    });

    manager.terminals.delete('panel-1');
    disposeFlowControlRecord(terminal.flowControl);
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });

  it('captures the Antigravity exit block across split ST OSC terminators, surrounding ST OSC prompts, TUI alt-screen spoofing, and manual shell reruns', async () => {
    const manager = testAccess<AgentSessionCaptureAccess & LaunchCommandAccess>(new TerminalPanelManager(undefined, undefined, async () => undefined));
    const panelId = 'panel-1';
    const logFile = path.join(getAppDirectory(), 'agent-id-logs', `${createHash('sha256').update(panelId).digest('hex').slice(0, 32)}.log`);
    const first = '50743b39-f68c-4af7-86f5-e7aefd052f5f';
    const spoofed = '22222222-2222-4222-8222-222222222222';
    const conversationId = 'e99fd591-681e-4d96-9191-4b7a786d5e25';
    mkdirSync(path.dirname(logFile), { recursive: true });
    writeFileSync(logFile, `I1122 15:24:23.282096     979 server.go:1265] Created conversation ${first} (backend=BACKEND_TYPE_UNSPECIFIED)\n`);
    const terminal = createTerminal({ agentType: 'agy', isAlternateScreen: true, sessionIdLogFile: logFile });
    manager.terminals.set(panelId, terminal);
    mockPanel('agy', 'agy --dangerously-skip-permissions');

    try {
      // Column-0 exit text displayed inside the full-screen TUI never spoofs the tab's conversation, while idLog still polls.
      manager.captureAgentSessionId(terminal, `\r\nResume with -c (or command below):\r\nagy --conversation=${spoofed}\r\n`);
      expect(terminal.capturedAgentSessionId).not.toBe(spoofed);
      await vi.waitFor(() => expect(terminal.capturedAgentSessionId).toBe(first));

      // Leaving the TUI with a split BEL OSC, then exiting a manual shell run with an ST-terminated OSC split
      // at `\x1b` + `\\` and followed by an ST-terminated OSC 7 + heavy ANSI shell prompt, keeps the manual run's id.
      terminal.isAlternateScreen = false;
      manager.captureAgentSessionId(terminal, '\x1b[?1049l\x1b]7501;state=idle');
      manager.captureAgentSessionId(terminal, `:app=antigravity\x07\r\nResume with -c (or command below):\r\nagy --conversation=${first}\r\n$ `);
      expect(terminal.capturedAgentSessionId).toBe(first);

      manager.captureAgentSessionId(terminal, '\x1b[?1049l\x1b]11;rgb:1e1e/1e1e/2e2e\x1b');
      const heavyAnsiPrompt = `\x1b]7;file://host/repo\x1b\\${'\x1b[38;2;120;180;240m\x1b[48;2;20;24;32m'.repeat(120)}PS C:\\repo> \x1b[0m`;
      expect(heavyAnsiPrompt.length).toBeGreaterThan(3000);
      manager.captureAgentSessionId(
        terminal,
        `\\Resume with -c (or command below):        \r\nagy --conversation=${conversationId}    \r\n${heavyAnsiPrompt}`,
      );

      expect(terminal.capturedAgentSessionId).toBe(conversationId);
      await manager.saveTerminalState(panelId);
      expect(terminal.capturedAgentSessionId).toBe(conversationId);
      expect(manager.resolveCliLaunchCommand(panelId, 'agy --dangerously-skip-permissions', {
        agentSessionId: conversationId,
      }, 'powershell').customState.agentSessionId).toBe(conversationId);
    } finally {
      manager.terminals.delete(panelId);
      disposeFlowControlRecord(terminal.flowControl);
      rmSync(path.dirname(logFile), { recursive: true, force: true });
    }
  });

  it('strips an OSC title wherever output chunks split it, and still reads a later resume id', () => {
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager());
    mockPanel('codex', 'codex --yolo');
    const switched = 'e99fd591-681e-4d96-9191-4b7a786d5e25';
    const title = '\x1b]0;Codex 😀\x1b\\';
    const line = `To continue, run codex ${title}resume ${CURSOR_CHAT_ID}\r\n`;

    for (let at = line.indexOf('\x1b') + 1; at < line.indexOf('resume'); at += 1) {
      const terminal = createTerminal({ agentType: 'codex' });
      manager.captureAgentSessionId(terminal, line.slice(0, at));
      expect(terminal.agentSessionScrapeBuffer).toBe('To continue, run codex ');
      expect(terminal.agentSessionAnsiTail).toBe(line.slice(line.indexOf('\x1b'), at));
      manager.captureAgentSessionId(terminal, line.slice(at));
      expect(terminal.agentSessionAnsiTail).toBeUndefined();
      expect(terminal.capturedAgentSessionId).toBe(CURSOR_CHAT_ID);

      manager.captureAgentSessionId(terminal, `${'x'.repeat(3000)}\r\ncodex resume ${switched}\r\n`);
      expect(terminal.capturedAgentSessionId).toBe(switched);
      expect(terminal.agentSessionScrapeBuffer.length).toBeLessThanOrEqual(2000);
      disposeFlowControlRecord(terminal.flowControl);
    }
  });

  it('holds an unclosed OSC of 4,096 characters and releases a longer one', () => {
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager());
    const terminal = createTerminal({ agentType: 'codex' });
    mockPanel('codex', 'codex --yolo');

    const longest = `\x1b]${'😀'.repeat(4096)}`;
    manager.captureAgentSessionId(terminal, longest);
    expect(terminal.agentSessionAnsiTail).toBe(longest);
    manager.captureAgentSessionId(terminal, 'x');
    expect(terminal.agentSessionAnsiTail).toBeUndefined();
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('releases a CSI sequence that never closes instead of holding its tail across chunks', () => {
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager(undefined, undefined, async () => undefined));
    const conversationId = 'e99fd591-681e-4d96-9191-4b7a786d5e25';
    const terminal = createTerminal({ agentType: 'agy' });
    manager.terminals.set('panel-1', terminal);
    mockPanel('agy', 'agy --dangerously-skip-permissions');

    try {
      // A CSI split across chunks is still held until it closes.
      manager.captureAgentSessionId(terminal, 'text\x1b[38;2;120');
      expect(terminal.agentSessionAnsiTail).toBe('\x1b[38;2;120');
      manager.captureAgentSessionId(terminal, ';180;240m');
      expect(terminal.agentSessionAnsiTail).toBeUndefined();

      // Parameter bytes with no final byte (a binary dump, say) are not held without limit.
      manager.captureAgentSessionId(terminal, `\x1b[${'1;'.repeat(4096)}`);
      manager.captureAgentSessionId(terminal, '1;'.repeat(4096));
      expect(terminal.agentSessionAnsiTail).toBeUndefined();

      manager.captureAgentSessionId(terminal, `\r\nResume with -c (or command below):\r\nagy --conversation=${conversationId}\r\n`);
      expect(terminal.capturedAgentSessionId).toBe(conversationId);
    } finally {
      manager.terminals.delete('panel-1');
      disposeFlowControlRecord(terminal.flowControl);
    }
  });
});

describe('TerminalPanelManager destroyAllTerminals', () => {
  afterEach(() => {
    vi.mocked(panelManager.getPanel).mockReset();
    vi.mocked(panelManager.updatePanel).mockReset();
  });

  it('kills every PTY even when one terminal fails to flush', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const manager = testAccess<DestroyAllAccess>(new TerminalPanelManager());
    const doomed = createTerminal({ panelId: 'panel-throws' });
    const healthy = createTerminal({ panelId: 'panel-ok' });
    manager.terminals.set(doomed.panelId, doomed);
    manager.terminals.set(healthy.panelId, healthy);
    // The production event-sink fanout rethrows its first subscriber error, so
    // one destroyed webContents is enough to make this throw during quit.
    vi.spyOn(manager, 'flushOutputBuffer').mockImplementation((terminal) => {
      if (terminal.panelId === doomed.panelId) throw new Error('event sink exploded');
    });

    manager.destroyAllTerminals();

    // The throwing terminal must still be killed: the map is cleared straight
    // after this loop, so a skipped kill leaves nothing able to reclaim it.
    expect(doomed.pty.kill).toHaveBeenCalled();
    expect(healthy.pty.kill).toHaveBeenCalled();
    expect(manager.terminals.size).toBe(0);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Final output flush failed'),
      expect.anything(),
    );
    warn.mockRestore();
  });
});

type AgentStatusAccess = {
  terminals: Map<string, TerminalUnderTest>;
  registerAgentStatusPanel(terminal: TerminalUnderTest): void;
  pollAgentStatus(): void;
  destroyTerminal(panelId: string, options?: { saveState?: boolean }): Promise<void> | void;
};

describe('TerminalPanelManager sign-in links', () => {
  const printed = (scrollbackBuffer: string) => {
    const manager = testAccess<AgentStatusAccess & Pick<TerminalPanelManager, 'printedSignInLinkTo'>>(new TerminalPanelManager());
    const terminal = createTerminal();
    terminal.scrollbackBuffer = scrollbackBuffer;
    manager.terminals.set(terminal.panelId, terminal);
    return (port: number, sessionId = terminal.sessionId) => manager.printedSignInLinkTo(sessionId, port);
  };

  it("finds the port a sign-in's answer comes back to, in this Pane's terminals only", () => {
    // What gcloud prints, coloured and wrapped by the terminal inside the port.
    const waits = printed('Your browser has been opened to visit:\r\n\r\n    \x1b[36mhttps://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A80\r\n85%2F&scope=openid\x1b[0m\r\n');
    expect(waits(8085)).toBe(true);
    expect(waits(80)).toBe(false);
    expect(waits(8086)).toBe(false);
    expect(waits(8085, 'another-pane')).toBe(false);
  });

  it('reads a link that is not encoded, and one to 127.0.0.1', () => {
    expect(printed('https://login.example.com/authorize?redirect_uri=http://localhost:1455/auth/callback')(1455)).toBe(true);
    expect(printed('https://login.example.com/authorize?redirect_uri=http%3a%2f%2f127.0.0.1%3a41234')(41234)).toBe(true);
  });

  it("takes no dev server's own address for a sign-in", () => {
    expect(printed('  Local:   http://localhost:5173/\r\n')(5173)).toBe(false);
  });

  it('forgets a link that much output has followed, such as one a dev server logged', () => {
    const link = 'GET https://login.example.com/authorize?redirect_uri=http://localhost:3000/callback\r\n';
    expect(printed(link)(3000)).toBe(true);
    expect(printed(`${link}${'compiled /page in 120 ms\r\n'.repeat(1_000)}`)(3000)).toBe(false);
  });

  it('reads a link a full-screen program shows', () => {
    const manager = testAccess<AgentStatusAccess & Pick<TerminalPanelManager, 'printedSignInLinkTo'>>(new TerminalPanelManager());
    const terminal = createTerminal();
    terminal.alternateScreenBuffer = '\x1b[2J\x1b[HOpen https://login.example.com/authorize?redirect_uri=http://localhost:1455/auth';
    manager.terminals.set(terminal.panelId, terminal);
    expect(manager.printedSignInLinkTo(terminal.sessionId, 1455)).toBe(true);
  });
});

describe('TerminalPanelManager latest output', () => {
  it('counts a terminal closing as output, so port reads notice its server is gone', async () => {
    // The fake shell pid may be a real process here: destroy must not read the process table or track it.
    const capture = vi.spyOn(ArchiveProcessTracker.prototype, 'capture').mockResolvedValue();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const manager = testAccess<AgentStatusAccess>(new TerminalPanelManager());
      const terminal = createTerminal();
      terminal.lastOutputAt = new Date('2026-11-13T10:00:00.000Z');
      manager.terminals.set(terminal.panelId, terminal);
      expect(manager.latestOutputAt()).toBe(Date.parse('2026-11-13T10:00:00.000Z'));

      vi.setSystemTime(new Date('2026-11-13T10:05:00.000Z'));
      await manager.destroyTerminal(terminal.panelId, { saveState: false });

      expect(manager.latestOutputAt()).toBe(Date.parse('2026-11-13T10:05:00.000Z'));
    } finally {
      vi.useRealTimers();
      capture.mockRestore();
    }
  });
});

describe('TerminalPanelManager agent status poll', () => {
  it('re-derives status when the screen changes and holds it while the screen is unchanged', async () => {
    const manager = testAccess<AgentStatusAccess>(new TerminalPanelManager());
    const screenEmulator = inProcessEmulatorHost().createEmulator(60, 10);
    const terminal = createTerminal({ agentType: 'claude', screenEmulator });
    manager.terminals.set(terminal.panelId, terminal);
    manager.registerAgentStatusPanel(terminal);

    screenEmulator.write('\x1b]2;⠹ Claude\x07Thinking...');
    await screenEmulator.refresh();
    manager.pollAgentStatus();
    expect(manager.getAgentStatus(terminal.panelId)).toBe('working');

    screenEmulator.write('\x1b]2;\x07\x1b[2J\x1b[HBash command\r\n  rm -rf build\r\n\r\nDo you want to proceed?\r\n');
    screenEmulator.write('❯ 1. Yes\r\n  2. No, tell Claude what to do differently (esc)\r\n');
    await screenEmulator.refresh();
    manager.pollAgentStatus();
    manager.pollAgentStatus();
    expect(manager.getAgentStatus(terminal.panelId)).toBe('blocked');

    manager.destroyTerminal(terminal.panelId);
  });

  it('holds typed initial input on the trust prompt and sends it once the agent is ready', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const manager = testAccess<AgentStatusAccess & InitialInputAccess>(new TerminalPanelManager());
    manager.isShellBackAtPrompt = async () => false;
    const screenEmulator = inProcessEmulatorHost().createEmulator(60, 10);
    const terminal = createTerminal({ agentType: 'claude', screenEmulator });
    manager.terminals.set(terminal.panelId, terminal);
    manager.registerAgentStatusPanel(terminal);
    vi.mocked(panelManager.getPanel).mockReturnValue({
      id: terminal.panelId,
      sessionId: terminal.sessionId,
      type: 'terminal',
      title: 'Claude',
      state: { isActive: true, customState: { isCliReady: true, initialInput: '/review' } },
      metadata: { createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:01:00.000Z', position: 0 },
    });
    const rule = '─'.repeat(40);

    screenEmulator.write(`${rule}\r\n Accessing workspace:\r\n\r\n ❯ No, exit\r\n   Yes, I trust this folder\r\n\r\n Enter to confirm · Esc to cancel`);
    await screenEmulator.refresh();
    manager.deliverPendingInitialInput(terminal.panelId);
    manager.pollAgentStatus();
    await flushPromises();
    expect(terminal.pty.write).not.toHaveBeenCalled();

    screenEmulator.write(`\x1b[2J\x1b[H${rule}\r\n❯ \r\n${rule}`);
    await screenEmulator.refresh();
    vi.setSystemTime(Date.now() + 3_000); // past the monitor's startup grace
    echoStagedWrites(terminal);
    manager.pollAgentStatus();
    await flushPromises();
    // The text goes first; Enter follows on its own once Claude has echoed it and gone quiet.
    expect(terminal.pty.write.mock.calls).toEqual([['/review']]);
    vi.setSystemTime(Date.now() + 400);
    await vi.waitFor(() => expect(terminal.pty.write.mock.calls).toEqual([['/review'], ['\r']]));

    manager.destroyTerminal(terminal.panelId);
    vi.useRealTimers();
  });
});

describe('TerminalPanelManager held starting message', () => {
  it('types nothing while the screen only reads idle, and sends once pi shows its input box', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const manager = testAccess<AgentStatusAccess & InitialInputAccess>(new TerminalPanelManager());
    manager.isShellBackAtPrompt = async () => false;
    const screenEmulator = inProcessEmulatorHost().createEmulator(80, 12);
    const terminal = createTerminal({ agentType: 'pi', screenEmulator });
    manager.terminals.set(terminal.panelId, terminal);
    manager.registerAgentStatusPanel(terminal);
    vi.mocked(panelManager.getPanel).mockReturnValue({
      id: terminal.panelId,
      sessionId: terminal.sessionId,
      type: 'terminal',
      title: 'Pi',
      state: { isActive: true, customState: { isCliReady: true, initialInput: 'explain this repo' } },
      metadata: { createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:01:00.000Z', position: 0 },
    });
    const rule = '─'.repeat(60);

    // A menu no rule knows (a reworded or future prompt) reads idle by fallback; Enter would choose its first option.
    screenEmulator.write(' Allow this folder?\r\n → Allow\r\n   Deny\r\n');
    await screenEmulator.refresh();
    manager.deliverPendingInitialInput(terminal.panelId);
    vi.setSystemTime(Date.now() + 3_000); // past the monitor's startup grace
    manager.pollAgentStatus();
    manager.pollAgentStatus();
    await flushPromises();
    expect(manager.getAgentStatus(terminal.panelId)).toBe('idle');
    expect(terminal.pty.write).not.toHaveBeenCalled();

    screenEmulator.write(`\x1b[2J\x1b[H${rule}\r\n\r\n${rule}\r\n/home/dev/repo\r\n0.0%/128k (auto)  (mock) mock-1`);
    await screenEmulator.refresh();
    echoStagedWrites(terminal);
    manager.pollAgentStatus();
    await flushPromises();
    expect(terminal.pty.write.mock.calls[0]).toEqual(['explain this repo']);

    manager.destroyTerminal(terminal.panelId);
    vi.useRealTimers();
  });
});

describe('TerminalPanelManager question on screen', () => {
  it('tells a question whose footer a narrow tab cuts off by the agent\'s window title', async () => {
    const manager = new TerminalPanelManager();
    const screenEmulator = inProcessEmulatorHost().createEmulator(30, 6);
    const terminal = createTerminal({ agentType: 'codex', screenEmulator });
    testAccess<AgentStatusAccess>(manager).terminals.set(terminal.panelId, terminal);
    screenEmulator.write('\x1b]2;[ ! ] Action Required | repo\x07› 1. Yes, proceed (y)\r\n  2. Yes, and don\'t ask ag');
    await screenEmulator.refresh();
    expect(manager.showsQuestion(terminal.panelId)).toBe(true);

    screenEmulator.write('\x1b]2;repo\x07');
    await screenEmulator.refresh();
    expect(manager.showsQuestion(terminal.panelId)).toBe(false);
    expect(manager.showsQuestion('no-such-panel')).toBe(false);

    testAccess<AgentStatusAccess>(manager).terminals.delete(terminal.panelId);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('presses no Enter when a question opens while the starting message is typed, and says so', async () => {
    const manager = testAccess<AgentStatusAccess & {
      stageAndSubmitInitialInput(terminal: TerminalUnderTest, input: string, submitStrategy: 'codex-ctrl-enter'): Promise<void>;
    }>(new TerminalPanelManager());
    const screenEmulator = inProcessEmulatorHost().createEmulator(80, 12);
    const terminal = createTerminal({ agentType: 'codex', screenEmulator });
    manager.terminals.set(terminal.panelId, terminal);
    const customState: TerminalPanelState = { initialInput: 'fix the build' };
    vi.mocked(panelManager.getPanel).mockReturnValue({
      id: terminal.panelId, sessionId: terminal.sessionId, type: 'terminal', title: 'Codex', state: { isActive: true, customState },
      metadata: { createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:01:00.000Z', position: 0 },
    });
    screenEmulator.write('› 1. Yes, proceed (y)\r\n  2. No (esc)\r\n\r\n  Press enter to confirm or esc to cancel');
    await screenEmulator.refresh();
    echoStagedWrites(terminal);

    await manager.stageAndSubmitInitialInput(terminal, 'fix the build', 'codex-ctrl-enter');

    expect(terminal.pty.write.mock.calls).toEqual([['fix the build']]);
    expect(customState.initialInputError).toContain('did not press Enter');
    manager.terminals.delete(terminal.panelId);
    disposeFlowControlRecord(terminal.flowControl);
  });
});

describe('TerminalPanelManager starting message after the agent exited', () => {
  type ExitAccess = AgentStatusAccess & InitialInputAccess & {
    isOwnShellInForeground: () => Promise<boolean>;
    listShellPrograms: (shellPid: number) => Promise<number[]>;
  };

  async function codexAtShell(screen: string, programs: number[], shellProcessName?: string, initialInput = 'fix the build\nrm -rf dist') {
    vi.useFakeTimers({ toFake: ['Date'] });
    const manager = testAccess<ExitAccess>(new TerminalPanelManager());
    const screenEmulator = inProcessEmulatorHost().createEmulator(80, 12);
    const terminal = createTerminal({ agentType: 'codex', screenEmulator, launchCommandWrittenAt: Date.now(), shellProcessName });
    terminal.pty.pid = process.pid;
    manager.isOwnShellInForeground = async () => programs.length === 0;
    manager.listShellPrograms = async () => programs;
    manager.terminals.set(terminal.panelId, terminal);
    manager.registerAgentStatusPanel(terminal);
    const customState: TerminalPanelState = { isCliReady: true, initialInput };
    vi.mocked(panelManager.getPanel).mockReturnValue({
      id: terminal.panelId, sessionId: terminal.sessionId, type: 'terminal', title: 'Codex', state: { isActive: true, customState },
      metadata: { createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:01:00.000Z', position: 0 },
    });
    screenEmulator.write(screen);
    await screenEmulator.refresh();
    echoStagedWrites(terminal);
    manager.deliverPendingInitialInput(terminal.panelId);
    vi.setSystemTime(Date.now() + 11_000);
    for (let poll = 0; poll < 3; poll += 1) {
      manager.pollAgentStatus();
      await flushPromises();
      vi.setSystemTime(Date.now() + 2_000);
    }
    const writes = [...terminal.pty.write.mock.calls];
    manager.terminals.delete(terminal.panelId);
    disposeFlowControlRecord(terminal.flowControl);
    vi.useRealTimers();
    return { writes, customState };
  }

  const prompt = '› \x1b[2mAsk Codex to do anything\x1b[0m\r\n';

  it('never types it at the shell prompt, and says that it was not sent', async () => {
    // The shell sets a window title of its own, and Codex's last frame is still on screen.
    const { writes, customState } = await codexAtShell(`\x1b]2;~/repo\x07${prompt}Update ran successfully! Please restart Codex.\r\n~/repo $ `, []);

    expect(writes).toEqual([]);
    expect(customState.initialInputError).toContain('Codex exited before it took the starting message');
  });

  it('does not take a window title or an answered menu for Codex\'s input box', async () => {
    const { writes } = await codexAtShell('\x1b]2;~/repo\x07› 1. Update now\r\n  2. Skip\r\nUpdate ran successfully! Please restart Codex.\r\n~/repo $ ', [4343]);

    expect(writes).toEqual([]);
  });

  it.each(['~/repo\r\n❯ ', 'dev@pc:~/repo$ ', 'PS C:\\repo> ', 'dev@pc ~/repo % ', '➜  repo git:(main) ✗ ', 'repo · main ❯ ', 'repo · main $ ', 'dev · ~/repo > ', 'dev · ~/repo # '])('never types it at the prompt %j where Pane can\'t tell that Codex exited', async (shell) => {
    const { writes, customState } = await codexAtShell(`${prompt}\r\n  gpt-5.1-codex · 45%\r\n${shell}`, [4343]);

    expect(writes).toEqual([]);
    expect(customState.initialInputError).toBeUndefined();
  });

  it.each(['gpt-5.1-codex · ~/src/C#', 'GPT-6-Astra medium · ~/src/C#', 'gpt-5.1-codex · ~/a$', 'gpt-5.5 default · ~/50 %'])('types it above the Codex footer %s', async (footer) => {
    const { writes } = await codexAtShell(`${prompt}\r\n  ${footer}`, [4343]);

    expect(writes[0]).toEqual(['fix the build\nrm -rf dist']);
  });

  it.each([
    ['2 tests fail, fix them', []],
    ['fix the 2 tests', [['fix the 2 tests']]],
  ])('holds a message whose first digit would choose in Codex\'s security banner: %s', async (message, typed) => {
    const banner = `  Set up security for Daybreak mode\r\n\r\n› 1. Set up security\r\n\r\n  Press a number to choose · esc to dismiss · type to continue\r\n\r\n${prompt}\r\n  gpt-5.1-codex · ~/repo`;
    const { writes } = await codexAtShell(banner, [4343], undefined, message);

    expect(writes.slice(0, 1)).toEqual(typed);
  });

  it('never types it at a shell prompt below the last status Codex reported', async () => {
    const { writes } = await codexAtShell(`\x1b]7501;state=done:app=codex\x07${prompt}\r\n~/repo $ `, [4343]);

    expect(writes).toEqual([]);
  });

  it.runIf(process.platform === 'win32').each([
    ['starts Codex again at the shell\'s prompt', 'PS C:\\repo> ', true],
    ['starts Codex again at a prompt with a dot in it', 'dev · ~/repo > ', true],
    ['leaves a shell alone that still loads its profile', 'Loading personal profile...', false],
  ])('%s on panels resume', async (_name, screen, restarts) => {
    const manager = new TerminalPanelManager();
    const access = testAccess<ExitAccess>(manager);
    const screenEmulator = inProcessEmulatorHost().createEmulator(80, 12);
    const terminal = createTerminal({ agentType: 'codex', screenEmulator, launchCommandWrittenAt: Date.now() - 5_000 });
    terminal.pty.pid = process.pid;
    access.terminals.set(terminal.panelId, terminal);
    access.listShellPrograms = async () => [];
    const relaunch = vi.spyOn(manager, 'relaunchInShell').mockResolvedValue();
    screenEmulator.write(screen);
    await screenEmulator.refresh();

    expect(await manager.relaunchIfExited(terminal.panelId)).toBe(restarts);
    expect(relaunch).toHaveBeenCalledTimes(restarts ? 1 : 0);
    access.terminals.delete(terminal.panelId);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it.runIf(process.platform === 'win32')('never says that Codex exited in Git Bash, where a running agent isn\'t found under the shell', async () => {
    const { writes, customState } = await codexAtShell(`${prompt}\r\n  gpt-5.1-codex · 45%`, [], 'bash');

    expect(writes[0]).toEqual(['fix the build\nrm -rf dist']);
    expect(customState.initialInputError).toBeUndefined();
  });

  it('sends it while Codex runs and shows its input box', async () => {
    const { writes } = await codexAtShell(`\x1b]2;repo\x07${prompt}`, [4343]);

    expect(writes[0]).toEqual(['fix the build\nrm -rf dist']);
  });
});

describe('TerminalPanelManager wrapper launches', () => {
  it('runs a declared wrapper command unchanged, with no Claude session id', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('11111111-1111-4111-8111-111111111111', 'agent-farm run free-range', {
      agentType: 'claude',
      agentDetection: 'declared',
      launchMode: 'wrapped',
      initialInput: 'Plan the work',
      initialInputMode: 'argument',
    });

    expect(result.commandToRun).toBe('agent-farm run free-range');
    expect(result.isCliCommand).toBe(true);
    expect(result.customState).toMatchObject({
      agentType: 'claude',
      agentDetection: 'declared',
      launchMode: 'wrapped',
      launchCommand: 'agent-farm run free-range',
      isCliPanel: true,
      isCliReady: false,
    });
    expect(result.customState).not.toHaveProperty('agentSessionId');
    expect(result.customState).not.toHaveProperty('initialInputSentAt');
  });

  it('relaunches an interrupted wrapper as given instead of resuming the agent directly', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'other-wrapper run free-range', {
      agentType: 'codex',
      agentDetection: 'process',
      launchMode: 'wrapped',
      agentSessionId: '019a0000-0000-7000-8000-000000000000',
      wasInterrupted: true,
    });

    expect(result.commandToRun).toBe('other-wrapper run free-range');
    expect(result.customState.wasInterrupted).toBeUndefined();
  });

  it('resumes an interrupted Agent Farm wrapper through Agent Farm with its saved ID', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'agent-farm run free-range', {
      agentType: 'codex',
      agentDetection: 'process',
      launchMode: 'wrapped',
      agentSessionId: '019a0000-0000-7000-8000-000000000000',
      wasInterrupted: true,
    });

    expect(result.commandToRun).toBe('agent-farm run free-range --resume "019a0000-0000-7000-8000-000000000000"');
    expect(result.customState.wasInterrupted).toBeUndefined();
  });

  it('records how a built-in agent command was identified', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    expect(manager.resolveCliLaunchCommand('panel-1', 'codex --yolo', {}).customState).toMatchObject({
      agentType: 'codex',
      agentDetection: 'command',
      launchCommand: 'codex --yolo',
    });
    expect(manager.resolveCliLaunchCommand('panel-1', 'my-codex-alias', { agentType: 'codex' }).customState).toMatchObject({
      agentType: 'codex',
      agentDetection: 'declared',
    });
  });
});

type DetectionAccess = AgentStatusAccess & {
  readAgentInputBox: TerminalPanelManager['readAgentInputBox'];
  getForegroundProcess(panelId: string): { name: string; isShell: boolean } | undefined;
  countRunning(): Promise<{ agents: number; programs: number }>;
  readShellsWithJobs: () => Promise<Set<number>>;
  readForegroundAgent(panelId: string): Promise<boolean | undefined>;
};

describe('TerminalPanelManager wrapper agent detection', () => {
  const rule = '─'.repeat(40);
  // The fake shell pid 4242 may be a real process here: destroy must not track it.
  let capture: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { capture = vi.spyOn(ArchiveProcessTracker.prototype, 'capture').mockResolvedValue(); });
  afterEach(() => { capture.mockRestore(); });

  function wrapperPanel(customState: TerminalPanelState = { initialCommand: 'agent-farm run free-range' }) {
    const panel = {
      id: 'panel-1',
      sessionId: 'session-1',
      type: 'terminal' as const,
      title: 'Farm',
      state: { isActive: true, customState },
      metadata: { createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:01:00.000Z', position: 0 },
    };
    vi.mocked(panelManager.getPanel).mockReturnValue(panel);
    vi.mocked(panelManager.updatePanel).mockResolvedValue(undefined);
    return panel;
  }

  function attachWrapper(
    processName: string | undefined,
    readForegroundExecutable: (shellPid: number) => Promise<string | undefined> = async () => undefined,
  ) {
    const manager = testAccess<DetectionAccess>(new TerminalPanelManager(undefined, readForegroundExecutable));
    const screenEmulator = inProcessEmulatorHost().createEmulator(60, 10);
    const terminal = createTerminal({ screenEmulator, shellProcessName: 'zsh' });
    terminal.pty.process = processName;
    terminal.pty.pid = 4242;
    manager.terminals.set(terminal.panelId, terminal);
    manager.registerAgentStatusPanel(terminal);
    return { manager, terminal, screenEmulator };
  }

  it.skipIf(process.platform === 'win32')('adopts the agent named by the foreground process', async () => {
    const panel = wrapperPanel();
    const { manager, terminal } = attachWrapper('codex');

    manager.pollAgentStatus();

    expect(terminal.agentType).toBe('codex');
    expect(panel.state.customState).toMatchObject({
      agentType: 'codex',
      agentDetection: 'process',
      launchMode: 'wrapped',
      launchCommand: 'agent-farm run free-range',
      isCliPanel: true,
      isCliReady: true,
    });
    expect(panelManager.updatePanel).toHaveBeenCalledWith('panel-1', { state: panel.state });
    manager.destroyTerminal(terminal.panelId);
  });

  it.skipIf(process.platform === 'win32')('resolves Claude\'s versioned native binary through its executable path', async () => {
    const panel = wrapperPanel();
    const readForegroundExecutable = vi.fn(async () => '/Users/me/.local/share/claude/versions/2.1.283');
    const { manager, terminal } = attachWrapper('2.1.283', readForegroundExecutable);

    manager.pollAgentStatus();
    manager.pollAgentStatus();
    await flushPromises();
    await flushPromises();

    expect(readForegroundExecutable).toHaveBeenCalledTimes(1);
    expect(readForegroundExecutable).toHaveBeenCalledWith(4242);
    expect(terminal.agentType).toBe('claude');
    expect(panel.state.customState).toMatchObject({ agentType: 'claude', agentDetection: 'process' });
    manager.destroyTerminal(terminal.panelId);
  });

  it('adopts an agent from its screen only after two consecutive matches', async () => {
    const panel = wrapperPanel();
    const { manager, terminal, screenEmulator } = attachWrapper('node');

    screenEmulator.write(`${rule}\r\n❯ \r\n${rule}`);
    await screenEmulator.refresh();
    manager.pollAgentStatus();
    expect(terminal.agentType).toBeUndefined();
    expect(panel.state.customState).not.toHaveProperty('agentType');

    manager.pollAgentStatus();
    expect(terminal.agentType).toBe('claude');
    expect(panel.state.customState).toMatchObject({ agentType: 'claude', agentDetection: 'screen', launchMode: 'wrapped' });
    manager.destroyTerminal(terminal.panelId);
  });

  describe('an agent the person typed into a plain shell', () => {
    const typed: TerminalPanelState = {
      cwd: '/repo', agentType: 'claude', agentDetection: 'process', isCliPanel: true, isCliReady: true, launchMode: 'wrapped', agentSessionId: 'conversation-1',
    };

    /** A quiet tab whose shell runs `programs`; the shell is this test's own process, which is alive. */
    function attachTyped(customState: TerminalPanelState, programs: number[], shellProcessName = 'zsh') {
      // Its own id: an earlier test's late save must not land in this tab.
      const panel = { ...wrapperPanel(customState), id: 'typed-panel' };
      vi.mocked(panelManager.getPanel).mockImplementation(id => (id === panel.id ? panel : undefined));
      const readForegroundGroup = async () => programs[0] ?? process.pid;
      const manager = testAccess<DetectionAccess & { listShellPrograms(pid: number): Promise<number[]> }>(
        new TerminalPanelManager(undefined, undefined, readForegroundGroup));
      manager.listShellPrograms = vi.fn(async () => [...programs]);
      const screenEmulator = inProcessEmulatorHost().createEmulator(60, 10);
      const terminal = createTerminal({ panelId: panel.id, screenEmulator, shellProcessName, agentType: 'claude', lastOutputAt: new Date(Date.now() - 60_000) });
      terminal.pty.process = programs.length > 0 ? 'claude' : 'zsh';
      terminal.pty.pid = process.pid;
      manager.terminals.set(terminal.panelId, terminal);
      manager.registerAgentStatusPanel(terminal);
      const end = () => {
        // destroyTerminal ends the shell's process, which here is this test.
        terminal.pty.pid = 4242;
        return manager.destroyTerminal(terminal.panelId);
      };
      return { panel, manager, terminal, screenEmulator, end };
    }

    it('clears progress when a wrapper exits to the shell before its agent is identified', async () => {
      const { panel, manager, terminal, end } = attachTyped({ initialCommand: 'run-checks' }, []);
      Object.assign(panel, { progress: 'Testing' });
      terminal.agentType = undefined;
      manager.pollAgentStatus();
      await vi.waitFor(() => expect(panelManager.setProgress).toHaveBeenCalledWith(panel.id));
      await end();
    });

    it('is forgotten once it exits, so the tab is a plain shell again', async () => {
      const { panel, manager, terminal, end } = attachTyped(typed, []);
      manager.pollAgentStatus();
      await vi.waitFor(() => expect(terminal.agentType).toBeUndefined());

      expect(panel.state.customState).toMatchObject({ cwd: '/repo' });
      for (const key of ['agentType', 'agentDetection', 'isCliPanel', 'launchMode', 'agentSessionId']) {
        expect(panel.state.customState).toHaveProperty(key, undefined);
      }
      expect(panelManager.updatePanel).toHaveBeenCalledWith(panel.id, { state: panel.state });
      end();
    });

    it('is kept while it runs, and for good in a tab Pane launched it in', async () => {
      const running = attachTyped(typed, [77]);
      running.manager.pollAgentStatus();
      await flushPromises();
      expect(running.terminal.agentType).toBe('claude');
      running.end();

      const launched = attachTyped({ ...typed, initialCommand: 'agent-farm run' }, []);
      launched.manager.pollAgentStatus();
      await flushPromises();
      expect(launched.terminal.agentType).toBe('claude');
      expect(launched.panel.state.customState).toMatchObject({ agentType: 'claude' });
      launched.end();
    });

    it.runIf(process.platform === 'win32')('is kept in Git Bash, where a running agent isn\'t found under the shell', async () => {
      const { manager, terminal, end } = attachTyped(typed, [], 'bash');
      manager.pollAgentStatus();
      await flushPromises();
      expect(manager.listShellPrograms).not.toHaveBeenCalled();
      expect(terminal.agentType).toBe('claude');
      end();
    });

    it.runIf(process.platform === 'win32')('is kept when one process list comes back empty while it runs', async () => {
      const { manager, terminal, end } = attachTyped(typed, [77]);
      manager.listShellPrograms = vi.fn(async (): Promise<number[]> => [77]).mockResolvedValueOnce([]);
      manager.pollAgentStatus();
      await new Promise(resolve => setImmediate(resolve));
      expect(manager.listShellPrograms).toHaveBeenCalledTimes(2);
      expect(terminal.agentType).toBe('claude');
      end();
    });

    it.runIf(process.platform === 'win32')('is kept when the process list can\'t be read, and forgotten once it can', async () => {
      const { manager, terminal, end } = attachTyped(typed, []);
      manager.listShellPrograms = vi.fn(async (): Promise<number[]> => []).mockRejectedValueOnce(new Error('no process list'));
      manager.pollAgentStatus();
      await new Promise(resolve => setImmediate(resolve));
      expect(terminal.agentType).toBe('claude');

      const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
      manager.pollAgentStatus();
      await vi.waitFor(() => expect(terminal.agentType).toBeUndefined());
      now.mockRestore();
      end();
    });

    it.runIf(process.platform === 'win32')('is looked for less and less often while nothing changes, as each look reads the process table', async () => {
      const now = vi.spyOn(Date, 'now');
      let time = Date.now();
      const looksInTwoMinutes = async ({ manager }: ReturnType<typeof attachTyped>, eachSecond?: (second: number) => void) => {
        vi.mocked(manager.listShellPrograms).mockClear();
        for (let second = 0; second < 120; second++) {
          now.mockReturnValue(time += 1_000);
          eachSecond?.(second);
          manager.pollAgentStatus();
          await flushPromises();
        }
        return vi.mocked(manager.listShellPrograms).mock.calls.length;
      };
      try {
        // It runs and prints every 8 seconds.
        const running = attachTyped(typed, [77]);
        expect(await looksInTwoMinutes(running, second => { if (second % 8 === 0) running.terminal.lastOutputAt = new Date(time); })).toBeLessThanOrEqual(5);
        expect(running.terminal.agentType).toBe('claude');
        running.end();

        // It exited, and the idle shell shows a frame that isn't the one it left.
        const left = attachTyped(typed, []);
        left.manager.pollAgentStatus();
        await vi.waitFor(() => expect(left.terminal.agentType).toBeUndefined());
        left.screenEmulator.write(`An older screen\r\n${rule}\r\n❯ \r\n${rule}`);
        await left.screenEmulator.refresh();
        expect(await looksInTwoMinutes(left)).toBeLessThanOrEqual(5);
        expect(left.terminal.agentType).toBeUndefined();
        left.end();
      } finally {
        now.mockRestore();
      }
    });

    it('is not found in the frame it left on screen, also under another program, and is found when it starts again', async () => {
      const programs: number[] = [];
      const { manager, terminal, screenEmulator, end } = attachTyped(typed, programs);
      screenEmulator.write(`All done.\r\n${rule}\r\n❯ \r\n${rule}\r\n`);
      await screenEmulator.refresh();
      manager.pollAgentStatus();
      await vi.waitFor(() => expect(terminal.agentType).toBeUndefined());

      const now = vi.spyOn(Date, 'now');
      try {
        let time = Date.now();
        const pollFourTimes = async () => {
          for (let poll = 1; poll <= 4; poll++) {
            now.mockReturnValue(time += 10_000);
            manager.pollAgentStatus();
            await flushPromises();
          }
        };
        await pollFourTimes();
        expect(terminal.agentType).toBeUndefined();

        // A narrower window wraps that frame while a dev server runs.
        programs.push(77);
        terminal.pty.process = 'node';
        screenEmulator.resize(24, 14);
        await screenEmulator.refresh();
        await pollFourTimes();
        expect(terminal.agentType).toBeUndefined();

        // The server prints below the old frame until its top rows are gone.
        for (const line of ['ready', 'GET /', 'GET /a', 'GET /b', 'GET /c', 'GET /d', 'GET /e']) {
          screenEmulator.write(`${line}\r\n`);
          await screenEmulator.refresh();
          await pollFourTimes();
          expect(terminal.agentType).toBeUndefined();
        }

        screenEmulator.write(`Welcome back\r\n${rule}\r\n❯ \r\n${rule}`);
        await screenEmulator.refresh();
        await pollFourTimes();
        expect(terminal.agentType).toBe('claude');
      } finally {
        now.mockRestore();
      }
      end();
    });
  });

  it('restarts the screen count when a frame does not match', async () => {
    wrapperPanel();
    const { manager, terminal, screenEmulator } = attachWrapper('node');

    screenEmulator.write(`${rule}\r\n❯ \r\n${rule}`);
    await screenEmulator.refresh();
    manager.pollAgentStatus();
    screenEmulator.write('\x1b[2J\x1b[Hbuilding…');
    await screenEmulator.refresh();
    manager.pollAgentStatus();
    screenEmulator.write(`\x1b[2J\x1b[H${rule}\r\n❯ \r\n${rule}`);
    await screenEmulator.refresh();
    manager.pollAgentStatus();

    expect(terminal.agentType).toBeUndefined();
    manager.destroyTerminal(terminal.panelId);
  });

  it.skipIf(process.platform === 'win32')('ignores an agent frame left on screen at Pane\'s own shell prompt', async () => {
    wrapperPanel({});
    const { manager, terminal, screenEmulator } = attachWrapper('-zsh');

    screenEmulator.write(`${rule}\r\n❯ \r\n${rule}\r\n$ `);
    await screenEmulator.refresh();
    manager.pollAgentStatus();
    manager.pollAgentStatus();
    manager.pollAgentStatus();

    expect(terminal.agentType).toBeUndefined();
    expect(manager.getForegroundProcess(terminal.panelId)).toEqual({ name: '-zsh', isShell: true });
    manager.destroyTerminal(terminal.panelId);
  });

  it.skipIf(process.platform === 'win32')('treats a shell-script wrapper as a program, not the prompt', () => {
    wrapperPanel();
    const { manager, terminal } = attachWrapper('bash');

    expect(manager.getForegroundProcess(terminal.panelId)).toEqual({ name: 'bash', isShell: false });
    manager.destroyTerminal(terminal.panelId);
  });

  const codexBox = `${rule}\r\n› Ask Codex to do anything\r\n${rule}\r\n  GPT-6.2-Astra low · ~/repo\r\n  ? for shortcuts`;
  it.each([
    ['claude', `${rule}\r\n❯ \r\n${rule}`, 'dev@host:~/repo$ '],
    ['codex', codexBox, 'PS C:\\repo> '],
    ['pi', `${rule}\r\n\r\n${rule}\r\n/home/dev/repo\r\n0.0%/128k (auto) mock-model`, 'repo λ pwd'],
    ['claude', `${rule}\r\n❯ \r\n${rule}`, '$ pwd'],
  ] as const)('requires a known %s and rejects the frame it leaves above a shell prompt (case %#)', async (agent, box, prompt) => {
    wrapperPanel();
    const { manager, terminal, screenEmulator } = attachWrapper(undefined);
    terminal.isWSL = true;
    const read = () => manager.readAgentInputBox(terminal.panelId);
    screenEmulator.write(box);
    await screenEmulator.refresh();
    expect(read()).toBe('none');
    terminal.agentType = agent;
    manager.pollAgentStatus();
    expect(read()).toBe('ready');
    screenEmulator.write(`\r\n${prompt}`);
    await screenEmulator.refresh();
    expect(read()).toBe('none');
    manager.destroyTerminal(terminal.panelId);
  });

  it('waits for the current frame even when a title or a previous scan says idle', async () => {
    wrapperPanel();
    const { manager, terminal, screenEmulator } = attachWrapper(undefined);
    terminal.isWSL = true;
    terminal.agentType = 'claude';
    screenEmulator.write(`${rule}\r\n❯ \r\n${rule}`);
    await screenEmulator.refresh();
    manager.pollAgentStatus();
    screenEmulator.write('\x1b[2J\x1b[H\x1b]2;✳ repo\x07Loading');
    await screenEmulator.refresh();
    expect(manager.readAgentInputBox(terminal.panelId)).toBe('waiting');
    manager.destroyTerminal(terminal.panelId);
  });

  it('only accepts a composer drawn after the latest WSL prompt marker', async () => {
    wrapperPanel();
    const { manager, terminal, screenEmulator } = attachWrapper(undefined);
    terminal.isWSL = true;
    terminal.agentType = 'codex';
    const read = () => manager.readAgentInputBox(terminal.panelId);
    screenEmulator.write(`${codexBox}\r\n\x1b]133;A\x07repo λ\r\n› `);
    await screenEmulator.refresh();
    expect(read()).toBe('none');
    screenEmulator.write('codex\r\nLoading');
    await screenEmulator.refresh();
    expect(read()).toBe('waiting');
    screenEmulator.write(`\r\n${codexBox}`);
    await screenEmulator.refresh();
    expect(read()).toBe('ready');
    screenEmulator.write('\x1b]7501;state=blocked:app=codex\x07');
    await screenEmulator.refresh();
    expect(read()).toBe('waiting');
    manager.destroyTerminal(terminal.panelId);
  });

  describe('readForegroundAgent', () => {
    function withGroup(group: { pgid: number; members: string[] } | undefined, processName = 'node') {
      wrapperPanel();
      const manager = testAccess<DetectionAccess>(new TerminalPanelManager(undefined, undefined, undefined, undefined, async () => group));
      const terminal = createTerminal({ screenEmulator: inProcessEmulatorHost().createEmulator(60, 10), shellProcessName: 'zsh' });
      terminal.pty.process = processName;
      terminal.pty.pid = 4242;
      manager.terminals.set(terminal.panelId, terminal);
      return { manager, terminal };
    }

    it.skipIf(process.platform === 'win32')('finds the agent a wrapper started in the same foreground group', async () => {
      // An agent-farm worker: `node telemetry.mjs` leads the group, `claude` is its child.
      const { manager, terminal } = withGroup({ pgid: 8080, members: ['/opt/node/bin/node', '/Users/me/.local/bin/claude'] });
      expect(await manager.readForegroundAgent(terminal.panelId)).toBe(true);
      manager.destroyTerminal(terminal.panelId);
    });

    it.skipIf(process.platform === 'win32')('takes Claude\'s versioned binary only in a tab Pane identified as Claude', async () => {
      const { manager, terminal } = withGroup({ pgid: 8080, members: ['2.1.319'] }, '2.1.319');
      expect(await manager.readForegroundAgent(terminal.panelId)).toBe(false);
      terminal.agentType = 'claude';
      expect(await manager.readForegroundAgent(terminal.panelId)).toBe(true);
      manager.destroyTerminal(terminal.panelId);
    });

    it.skipIf(process.platform === 'win32')('refuses a nested shell, ssh, a REPL, and Pane\'s own shell at its prompt', async () => {
      for (const members of [['/bin/bash'], ['/usr/bin/ssh'], ['/opt/homebrew/bin/python3']]) {
        const { manager, terminal } = withGroup({ pgid: 9090, members }, members[0]);
        terminal.agentType = 'claude';
        expect(await manager.readForegroundAgent(terminal.panelId)).toBe(false);
        manager.destroyTerminal(terminal.panelId);
      }
      // The shell's own group (its pid): the agent exited; a frame it left proves nothing.
      const { manager, terminal } = withGroup({ pgid: 4242, members: ['-zsh', '/Users/me/.local/bin/claude'] }, '-zsh');
      expect(await manager.readForegroundAgent(terminal.panelId)).toBe(false);
      manager.destroyTerminal(terminal.panelId);
    });

    it('cannot tell on a ptyHost terminal', async () => {
      const { manager, terminal } = withGroup({ pgid: 8080, members: ['claude'] });
      terminal.isPtyHost = true;
      expect(await manager.readForegroundAgent(terminal.panelId)).toBeUndefined();
      manager.destroyTerminal(terminal.panelId);
    });
  });

  it.skipIf(process.platform === 'win32')('counts what would end with Pane: open agents, idle ones too, and commands, never an empty shell', async () => {
    const atPrompt = new Set([1, 4, 6]);
    const manager = testAccess<DetectionAccess>(new TerminalPanelManager(undefined, undefined, async pid => atPrompt.has(pid) ? pid : pid + 1000));
    manager.readShellsWithJobs = async () => new Set([6]);
    const open = (pid: number, foreground: string, agentType?: 'claude' | 'codex') => {
      const terminal = createTerminal({ panelId: `panel-${pid}`, shellProcessName: 'zsh', agentType });
      terminal.pty.process = foreground;
      terminal.pty.pid = pid;
      manager.terminals.set(terminal.panelId, terminal);
    };
    open(1, '-zsh'); // an empty shell
    open(2, 'node'); // a dev server
    open(3, 'claude', 'claude');
    open(4, '-zsh', 'codex'); // Codex exited back to the shell
    open(5, 'zsh'); // a zsh script, in a group of its own
    open(6, '-zsh', 'claude'); // Claude exited, and a server started with & still runs

    expect(await manager.countRunning()).toEqual({ agents: 1, programs: 3 });
    manager.terminals.clear();
  });

  it('counts commands in WSL that Pane started, `runpane run` ones included, and not a plain WSL shell', async () => {
    const manager = testAccess<DetectionAccess>(new TerminalPanelManager());
    manager.readShellsWithJobs = async () => new Set();
    const open = (panelId: string, started: { launchCommandWrittenAt?: number; runsCommand?: boolean }) => {
      manager.terminals.set(panelId, createTerminal({ panelId, isWSL: true, ...started }));
    };
    open('wsl-server', { launchCommandWrittenAt: Date.parse('2026-12-10T10:00:00Z') });
    open('wsl-run', { runsCommand: true });
    open('wsl-shell', {});

    expect(await manager.countRunning()).toEqual({ agents: 0, programs: 2 });
    manager.terminals.clear();
  });

  it.runIf(process.platform === 'win32')('still counts the other tabs when one shell ended before the process table was read', async () => {
    const table = vi.spyOn(processTree, 'readProcessTable').mockResolvedValue([
      { pid: 2, parentPid: 1, uid: null, executable: 'C:\\Windows\\System32\\cmd.exe' },
      { pid: 20, parentPid: 2, uid: null, executable: 'C:\\Program Files\\nodejs\\node.exe' },
    ]);
    const manager = testAccess<DetectionAccess>(new TerminalPanelManager());
    for (const pid of [2, 3]) {
      const terminal = createTerminal({ panelId: `panel-${pid}` });
      terminal.pty.pid = pid;
      manager.terminals.set(terminal.panelId, terminal);
    }

    expect(await manager.countRunning()).toEqual({ agents: 0, programs: 1 });
    manager.terminals.clear();
    table.mockRestore();
  });

  it('cannot name the foreground process of a ptyHost terminal', () => {
    wrapperPanel();
    const { manager, terminal } = attachWrapper('ptyHost');
    terminal.isPtyHost = true;

    expect(manager.getForegroundProcess(terminal.panelId)).toBeUndefined();
    manager.destroyTerminal(terminal.panelId);
  });
});

describe('TerminalPanelManager long prompt delivery', () => {
  const promptFile = "/home/me/.pane/prompts/session-1/it's.md";
  const promptWord = `"$(cat '/home/me/.pane/prompts/session-1/it'\\''s.md')"`;
  const longPrompt = 'First line with ! and $HOME\nSecond line';

  afterEach(() => {
    resetPaneRuntimeForTests();
    vi.mocked(panelManager.getPanel).mockReset();
    vi.mocked(panelManager.updatePanel).mockReset();
    vi.useRealTimers();
  });

  it.each([
    ['claude', 'claude --dangerously-skip-permissions', `claude --dangerously-skip-permissions --session-id 11111111-1111-4111-8111-111111111111 ${promptWord}`],
    ['codex', 'codex --yolo', `codex --yolo ${promptWord}`],
  ] as const)('launches %s with the prompt read from its file, never typed into the shell', (agentType, command, expected) => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('11111111-1111-4111-8111-111111111111', command, {
      agentType,
      initialInputMode: 'argument',
      initialInput: longPrompt,
      initialInputFile: promptFile,
    }, 'zsh');

    expect(result.commandToRun).toBe(expected);
    expect(result.commandToRun).not.toContain('First line');
    expect(result.customState.initialInputSentAt).toEqual(expect.any(String));
  });

  it('launches Cursor with the prompt read from its file', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'cursor-agent --force', {
      agentType: 'cursor',
      initialInputMode: 'argument',
      initialInput: longPrompt,
      initialInputFile: promptFile,
    }, 'bash');

    expect(result.commandToRun).toContain(`--resume "$__PANE_CURSOR_CHAT" ${promptWord}; else cursor-agent --force ${promptWord}; fi`);
    expect(result.commandToRun).not.toContain('First line');
  });

  it('keeps a short prompt as a quoted argument', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());

    const result = manager.resolveCliLaunchCommand('panel-1', 'codex --yolo', {
      agentType: 'codex',
      initialInputMode: 'argument',
      initialInput: 'Plan issue 42',
    }, 'zsh');

    expect(result.commandToRun).toBe("codex --yolo 'Plan issue 42'");
  });

  it.each([
    ['zsh', true],
    ['bash', true],
    ['sh', true],
    ['fish', false],
    ['pwsh', false],
    ['powershell', false],
    ['cmd', false],
  ])('reads long prompts from a file only in POSIX shells (%s)', (shellName, expected) => {
    setPaneRuntime({
      eventSink: { send: vi.fn() },
      daemonEventSink: { send: vi.fn() },
      getConfigManager: () => partialMock<ConfigManager>({ getPreferredShell: () => 'auto' }),
      getPtyHostRuntime: () => null,
      getWebviewContextMap: () => new Map(),
    });
    const defaultShell = vi.spyOn(ShellDetector, 'getDefaultShell')
      .mockReturnValue({ path: `/bin/${shellName}`, name: shellName, args: [] });

    try {
      expect(new TerminalPanelManager().launchShellReadsPromptFile(null)).toBe(expected && process.platform !== 'win32');
    } finally {
      defaultShell.mockRestore();
    }
  });

  it.each([
    [true, '\x1b[200~First line\nSecond line\nThird line\x1b[201~'],
    [false, 'First line\nSecond line\nThird line'],
  ])('stages long held input for an agent as one paste when it asked for bracketed paste (%s), then sends Enter alone', async (bracketedPasteMode, staged) => {
    vi.useFakeTimers();
    const manager = testAccess<InitialInputAccess>(new TerminalPanelManager());
    const terminal = createTerminal({ agentType: 'claude', bracketedPasteMode });
    manager.terminals.set(terminal.panelId, terminal);
    vi.mocked(panelManager.getPanel).mockReturnValue({
      id: terminal.panelId,
      sessionId: terminal.sessionId,
      type: 'terminal',
      title: 'Claude',
      state: {
        isActive: true,
        customState: { agentType: 'claude', launchMode: 'wrapped', initialInput: 'First line\r\nSecond line\rThird line\r\n' },
      },
      metadata: { createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:01:00.000Z', position: 0 },
    });
    echoStagedWrites(terminal);

    manager.sendInitialInputOnce(terminal.panelId);
    await flushPromises();
    expect(terminal.pty.write.mock.calls).toEqual([[staged]]);

    // Still drawing the paste: no Enter yet.
    terminal.lastOutputAt = new Date();
    await vi.advanceTimersByTimeAsync(200);
    expect(terminal.pty.write).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(400);
    expect(terminal.pty.write.mock.calls).toEqual([[staged], ['\r']]);
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('tracks whether the program in the panel asked for bracketed paste', () => {
    vi.useFakeTimers();
    setPaneRuntime({
      eventSink: { send: vi.fn() },
      daemonEventSink: { send: vi.fn() },
      getConfigManager: () => createConfigManagerStub(),
      getPtyHostRuntime: () => null,
      getWebviewContextMap: () => new Map(),
    });
    const manager = testAccess<HandlerAccess & TerminalPanelManager>(new TerminalPanelManager());
    let emit: (data: string) => void = () => {};
    const terminal = createTerminal({ outputBuffer: '' });
    const pty = Object.assign(terminal.pty, {
      onData: vi.fn((listener: (data: string) => void) => {
        emit = listener;
        return { dispose: vi.fn() };
      }),
      onExit: vi.fn(() => ({ dispose: vi.fn() })),
    });
    manager.terminals.set(terminal.panelId, { ...terminal, pty });
    const live = manager.terminals.get(terminal.panelId);
    if (!live) throw new Error('terminal missing');
    manager.setupTerminalHandlers(live);

    expect(manager.isBracketedPasteEnabled(terminal.panelId)).toBe(false);
    emit('\x1b[?1049h\x1b[?2004');
    expect(manager.isBracketedPasteEnabled(terminal.panelId)).toBe(false);
    emit('hClaude Code');
    expect(manager.isBracketedPasteEnabled(terminal.panelId)).toBe(true);
    emit('frame without mode changes');
    expect(manager.isBracketedPasteEnabled(terminal.panelId)).toBe(true);
    emit('\x1b[?2004h\x1b[?');
    emit('2004');
    emit('l$ ');
    expect(manager.isBracketedPasteEnabled(terminal.panelId)).toBe(false);
    disposeFlowControlRecord(terminal.flowControl);
  });
});


describe('chat promotion shutdown', () => {
  it('accepts a live idle prompt while the sidebar status is still settling', async () => {
    const manager = new TerminalPanelManager();
    const screenEmulator = inProcessEmulatorHost().createEmulator(80, 24);
    screenEmulator.write('────────────────────\r\n❯ \r\n────────────────────\r\n  bypass permissions on');
    const terminal = createTerminal({ agentType: 'claude', screenEmulator });
    testAccess<VisibilityAccess>(manager).terminals.set(terminal.panelId, terminal);
    vi.spyOn(manager, 'getAgentStatus').mockReturnValue('working');
    vi.spyOn(manager, 'saveTerminalState').mockResolvedValue();
    let exit: (() => void) | undefined;
    terminal.pty.onExit.mockImplementation((callback: () => void) => { exit = callback; return { dispose: vi.fn() }; });
    terminal.pty.kill.mockImplementation(() => exit?.());
    try {
      await manager.stopForPromotion(terminal.panelId);
      expect(terminal.pty.kill).toHaveBeenCalledOnce();
    } finally {
      screenEmulator.dispose();
    }
  });

  it('rejects visible work even when the cached status is idle', async () => {
    const manager = new TerminalPanelManager();
    const screenEmulator = inProcessEmulatorHost().createEmulator(80, 24);
    screenEmulator.write('\x1b]0;⠋ Working\x07');
    const terminal = createTerminal({ agentType: 'claude', screenEmulator });
    testAccess<VisibilityAccess>(manager).terminals.set(terminal.panelId, terminal);
    vi.spyOn(manager, 'getAgentStatus').mockReturnValue('idle');
    try {
      await expect(manager.stopForPromotion(terminal.panelId)).rejects.toThrow('finish');
      expect(terminal.pty.kill).not.toHaveBeenCalled();
    } finally {
      screenEmulator.dispose();
      disposeFlowControlRecord(terminal.flowControl);
    }
  });

  it('saves output before killing and waits for the old process to exit', async () => {
    const manager = new TerminalPanelManager();
    const terminal = createTerminal();
    testAccess<VisibilityAccess>(manager).terminals.set(terminal.panelId, terminal);
    vi.spyOn(manager, 'getAgentStatus').mockReturnValue('idle');
    const order: string[] = [];
    vi.spyOn(manager, 'saveTerminalState').mockImplementation(async () => { order.push('saved'); });
    let exit: (() => void) | undefined;
    terminal.pty.onExit.mockImplementation((callback: () => void) => { exit = callback; return { dispose: vi.fn() }; });
    terminal.pty.kill.mockImplementation(() => order.push('killed'));
    const stopping = manager.stopForPromotion(terminal.panelId).then(() => order.push('finished'));
    await Promise.resolve();
    expect(order).toEqual(['saved', 'killed']);
    exit?.();
    await stopping;
    expect(order).toEqual(['saved', 'killed', 'finished']);
  });

  it('does not kill or save a working agent', async () => {
    const manager = new TerminalPanelManager();
    const terminal = createTerminal();
    testAccess<VisibilityAccess>(manager).terminals.set(terminal.panelId, terminal);
    vi.spyOn(manager, 'getAgentStatus').mockReturnValue('working');
    const save = vi.spyOn(manager, 'saveTerminalState');
    await expect(manager.stopForPromotion(terminal.panelId)).rejects.toThrow('finish');
    expect(save).not.toHaveBeenCalled();
    expect(terminal.pty.kill).not.toHaveBeenCalled();
  });
});

describe('TerminalPanelManager Agent Farm resume', () => {
  const FARM = 'agent-farm run greenfield/implementer:opus';
  const LAUNCH_ID = 'e6d42f7f-15b8-4e18-9e4c-7b2e64c7d675';

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(panelManager.getPanel).mockReset();
    vi.mocked(panelManager.updatePanel).mockReset();
  });

  const mockFarmPanel = (customState: TerminalPanelState) => {
    vi.mocked(panelManager.updatePanel).mockResolvedValue(undefined);
    vi.mocked(panelManager.getPanel).mockReturnValue({
      id: 'panel-1',
      sessionId: 'session-1',
      type: 'terminal',
      title: 'Agent Farm',
      state: { isActive: true, customState },
      metadata: { createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:01:00.000Z', position: 0 },
    });
  };

  it('runs the plain command first and never saves the derived config', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const result = manager.resolveCliLaunchCommand('panel-1', FARM, { initialCommand: FARM });
    expect(result.commandToRun).toBe(FARM);
    expect(result.isCliCommand).toBe(true);
    expect(result.customState).toMatchObject({ customResumeStarted: true, isCliPanel: true });
    expect(result.customState).not.toHaveProperty('customResume');
  });

  it('reopens the reported launch ID after a restart', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const state: TerminalPanelState = {
      initialCommand: FARM, agentType: 'claude', agentSessionId: LAUNCH_ID, customResumeStarted: true, wasInterrupted: true,
    };
    const result = manager.resolveCliLaunchCommand('panel-1', FARM, state);
    expect(result.commandToRun).toBe(`${FARM} --resume "${LAUNCH_ID}"`);
    expect(result.customState).toMatchObject({ agentType: 'claude', agentSessionId: LAUNCH_ID });
    expect(result.customState).not.toHaveProperty('customResume');
  });

  it('keeps a declared wrapper launch command and agent when resuming', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const result = manager.resolveCliLaunchCommand('panel-1', FARM, {
      initialCommand: FARM, agentType: 'claude', agentDetection: 'declared', launchMode: 'wrapped',
      agentSessionId: LAUNCH_ID, customResumeStarted: true,
    });
    expect(result.commandToRun).toBe(`${FARM} --resume "${LAUNCH_ID}"`);
    expect(result.customState).toMatchObject({
      agentType: 'claude', agentDetection: 'declared', launchMode: 'wrapped', launchCommand: FARM,
    });
  });

  it('uses an explicit config instead of the Agent Farm rule', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const customResume = {
      mode: 'generated', initialTemplate: '{command} --id {sessionId}', resumeTemplate: '{command} --continue {sessionId}',
    } as const;
    const state: TerminalPanelState = { initialCommand: FARM, customResume, agentSessionId: 'mine', customResumeStarted: true };
    expect(manager.resolveCliLaunchCommand('panel-1', FARM, state).commandToRun).toBe(`${FARM} --continue "mine"`);
  });

  it.each([
    `${FARM} --resume abc`,
    `${FARM} && echo done`,
    'agent-farm profiles list',
    'my-wrapper run greenfield/implementer',
  ])('leaves %s as it was', command => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const result = manager.resolveCliLaunchCommand('panel-1', command, {
      initialCommand: command, agentSessionId: LAUNCH_ID, customResumeStarted: true, wasInterrupted: true,
    });
    expect(result.commandToRun).toBe(command);
  });

  it('recovers the last ID line from an existing panel\'s saved buffer, once', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const buffers = vi.spyOn(databaseService, 'getPanelBuffers').mockReturnValue({
      scrollback: `$ ${FARM}\r\nPANE_AGENT_SESSION_ID=old-launch\r\n...\r\n$ ${FARM}\r\nPANE_AGENT_SESSION_ID=${LAUNCH_ID}\r\n\x1b[2Jworking`,
      serialized: '',
      alternate: '',
    });
    const result = manager.resolveCliLaunchCommand('panel-1', FARM, { initialCommand: FARM, agentType: 'claude' });
    expect(buffers).toHaveBeenCalledWith('panel-1');
    expect(result.commandToRun).toBe(`${FARM} --resume "${LAUNCH_ID}"`);
    expect(result.customState).toMatchObject({ agentSessionId: LAUNCH_ID, customResumeStarted: true });

    // A launch under the rule marks the panel, so it is never scanned again.
    buffers.mockClear();
    manager.resolveCliLaunchCommand('panel-1', FARM, { ...result.customState, agentSessionId: undefined });
    expect(buffers).not.toHaveBeenCalled();
  });

  it('starts fresh when the saved buffer has no ID line', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    vi.spyOn(databaseService, 'getPanelBuffers').mockReturnValue({ scrollback: `$ ${FARM}\r\nhello\r\n`, serialized: '', alternate: '' });
    const result = manager.resolveCliLaunchCommand('panel-1', FARM, { initialCommand: FARM });
    expect(result.commandToRun).toBe(FARM);
    expect(result.customState.agentSessionId).toBeUndefined();
  });

  it('does not scan buffers for an explicitly configured panel', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const buffers = vi.spyOn(databaseService, 'getPanelBuffers');
    manager.resolveCliLaunchCommand('panel-1', FARM, { initialCommand: FARM, customResume: {
      mode: 'reported', initialTemplate: '{command}', resumeTemplate: '{command} --resume {sessionId}',
    } });
    expect(buffers).not.toHaveBeenCalled();
  });

  it.each([undefined, 'claude'] as const)('captures the first ID line and ignores later ones (agent %s)', agentType => {
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager());
    const terminal = createTerminal();
    terminal.agentType = agentType;
    mockFarmPanel({ initialCommand: FARM, agentType: agentType === 'claude' ? 'claude' : undefined });

    manager.captureAgentSessionId(terminal, `PANE_AGENT_SESSION_ID=${LAUNCH_ID}\r\n`);
    expect(terminal.capturedAgentSessionId).toBe(LAUNCH_ID);
    const panel = panelManager.getPanel('panel-1');
    expect(panel?.state.customState).toMatchObject({ agentSessionId: LAUNCH_ID });
    expect(panel?.state.customState).not.toHaveProperty('customResume');

    // The agent later prints another ID line, for example while reading logs.
    terminal.agentType = 'claude';
    manager.captureAgentSessionId(terminal, '\r\nPANE_AGENT_SESSION_ID=other-launch\r\n');
    expect(terminal.capturedAgentSessionId).toBe(LAUNCH_ID);
    expect(panel?.state.customState).toMatchObject({ agentSessionId: LAUNCH_ID });
    disposeFlowControlRecord(terminal.flowControl);
  });

  // D-403: Agent Farm since #220 prints AGENT_FARM_SESSION_ID; older builds print PANE_AGENT_SESSION_ID.
  it.each([
    ['old name only', `PANE_AGENT_SESSION_ID=${LAUNCH_ID}\r\n`],
    ['new name only', `AGENT_FARM_SESSION_ID=${LAUNCH_ID}\r\n`],
    ['new line, then an old one', `AGENT_FARM_SESSION_ID=${LAUNCH_ID}\r\nPANE_AGENT_SESSION_ID=other-launch\r\n`],
    ['old line, then a new one', `PANE_AGENT_SESSION_ID=${LAUNCH_ID}\r\nAGENT_FARM_SESSION_ID=other-launch\r\n`],
  ])('captures an Agent Farm launch ID from the %s', (_case, output) => {
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager());
    const terminal = createTerminal();
    terminal.agentType = 'claude';
    mockFarmPanel({ initialCommand: FARM, agentType: 'claude' });
    manager.captureAgentSessionId(terminal, output);
    expect(terminal.capturedAgentSessionId).toBe(LAUNCH_ID);
    expect(panelManager.getPanel('panel-1')?.state.customState).toMatchObject({ agentSessionId: LAUNCH_ID });
    disposeFlowControlRecord(terminal.flowControl);
  });

  it.each([
    ['old name only', `PANE_AGENT_SESSION_ID=old-launch\r\n...\r\nPANE_AGENT_SESSION_ID=${LAUNCH_ID}\r\n`],
    ['new name only', `AGENT_FARM_SESSION_ID=old-launch\r\n...\r\nAGENT_FARM_SESSION_ID=${LAUNCH_ID}\r\n`],
    ['both names, newest last', `PANE_AGENT_SESSION_ID=old-launch\r\n...\r\nAGENT_FARM_SESSION_ID=${LAUNCH_ID}\r\n`],
  ])('recovers the last launch ID from a saved buffer with the %s', (_case, scrollback) => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    vi.spyOn(databaseService, 'getPanelBuffers').mockReturnValue({ scrollback: `$ ${FARM}\r\n${scrollback}working`, serialized: '', alternate: '' });
    const result = manager.resolveCliLaunchCommand('panel-1', FARM, { initialCommand: FARM, agentType: 'claude' });
    expect(result.commandToRun).toBe(`${FARM} --resume "${LAUNCH_ID}"`);
  });

  it('records a SessionStart report for the running launch, and a later launch ID line does not undo it (D-269)', async () => {
    const manager = testAccess<AgentSessionCaptureAccess & { currentLaunchId(panelId: string): string | undefined; recordConversationReport(panelId: string, id: string, source?: string): Promise<boolean> }>(new TerminalPanelManager());
    const terminal = createTerminal({ launchId: 'launch-1' });
    terminal.agentType = 'claude';
    manager.terminals.set('panel-1', terminal);
    mockFarmPanel({ initialCommand: FARM, agentType: 'claude', agentSessionId: LAUNCH_ID });

    await expect(manager.recordConversationReport('panel-1', 'after-clear', 'clear')).resolves.toBe(true);
    const panel = panelManager.getPanel('panel-1');
    expect(panel?.state.customState).toMatchObject({ agentSessionId: 'after-clear', conversationReport: { id: 'after-clear', source: 'clear', launchId: 'launch-1' } });
    expect(manager.currentLaunchId('panel-1')).toBe('launch-1');

    // The launch's own ID line, read after the report, is not the conversation any more.
    manager.captureAgentSessionId(terminal, `PANE_AGENT_SESSION_ID=${LAUNCH_ID}\r\n`);
    expect(panel?.state.customState).toMatchObject({ agentSessionId: 'after-clear' });
    expect(terminal.capturedAgentSessionId).toBe('after-clear');
    disposeFlowControlRecord(terminal.flowControl);
  });

  it('gives a direct Claude launch the settings file with the conversation hook, and a wrapped launch none', () => {
    const manager = testAccess<LaunchCommandAccess>(new TerminalPanelManager());
    const hooks = vi.mocked(claudePrompts.withClaudePromptHooks).mockImplementation((_panelId, command) => `${command} --settings pane.json`);
    expect(manager.resolveCliLaunchCommand('panel-1', 'claude', { initialCommand: 'claude', agentType: 'claude' }, 'bash').commandToRun).toContain('--settings pane.json');
    hooks.mockClear();
    manager.resolveCliLaunchCommand('panel-1', FARM, { initialCommand: FARM, agentType: 'claude', launchMode: 'wrapped' }, 'bash');
    expect(hooks).not.toHaveBeenCalled();
  });

  it('records nothing for a tab with no running launch', async () => {
    const manager = testAccess<{ recordConversationReport(panelId: string, id: string, source?: string): Promise<boolean>; currentLaunchId(panelId: string): string | undefined }>(new TerminalPanelManager());
    mockFarmPanel({ initialCommand: FARM, agentType: 'claude' });
    await expect(manager.recordConversationReport('panel-1', 'conv', 'startup')).resolves.toBe(false);
    expect(manager.currentLaunchId('panel-1')).toBeUndefined();
    expect(panelManager.updatePanel).not.toHaveBeenCalled();
  });

  it('captures from a declared Claude wrapper panel whose terminal is Codex-detected later', () => {
    const manager = testAccess<AgentSessionCaptureAccess>(new TerminalPanelManager());
    const terminal = createTerminal();
    terminal.agentType = 'codex';
    mockFarmPanel({ initialCommand: FARM, agentType: 'claude', launchMode: 'wrapped', agentDetection: 'declared' });
    manager.captureAgentSessionId(terminal, `PANE_AGENT_SESSION_ID=${LAUNCH_ID}\r\n`);
    expect(terminal.capturedAgentSessionId).toBe(LAUNCH_ID);
    disposeFlowControlRecord(terminal.flowControl);
  });
});

type DestroyTerminalAccess = {
  terminals: Map<string, TerminalUnderTest>;
  stoppingProcesses: Map<string, ArchiveProcessTracker>;
  destroyTerminal(panelId: string): Promise<void>;
  terminateAllTerminals(): Promise<void>;
  flushOutputBuffer(terminal: TerminalUnderTest): void;
};

describe('TerminalPanelManager destroyTerminal teardown', () => {
  afterEach(() => {
    vi.mocked(panelManager.getPanel).mockReset();
  });

  it('arms the WSL kill even when the graceful exit write throws', async () => {
    const manager = testAccess<DestroyTerminalAccess>(new TerminalPanelManager());
    const terminal = createTerminal({ isWSL: true, outputBuffer: '' });
    terminal.pty.write.mockImplementation(() => { throw new Error('EPIPE'); });
    manager.terminals.set(terminal.panelId, terminal);

    await manager.destroyTerminal(terminal.panelId).catch(() => undefined);
    expect(terminal.pty.write).toHaveBeenCalledWith('exit\r');
    await new Promise(resolve => setTimeout(resolve, 600));

    expect(terminal.pty.kill).toHaveBeenCalled();
    expect(manager.terminals.has(terminal.panelId)).toBe(false);
  });

  it('kills the PTY when the final output flush throws', async () => {
    const manager = testAccess<DestroyTerminalAccess>(new TerminalPanelManager());
    const terminal = createTerminal({ outputBuffer: '' });
    manager.terminals.set(terminal.panelId, terminal);
    vi.spyOn(manager, 'flushOutputBuffer').mockImplementation(() => { throw new Error('event sink exploded'); });

    await expect(manager.destroyTerminal(terminal.panelId)).rejects.toThrow('event sink exploded');

    expect(terminal.pty.kill).toHaveBeenCalled();
    expect(manager.terminals.has(terminal.panelId)).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('TerminalPanelManager orphan reaping', () => {
  const terminals: DetachedWorkerPty[] = [];
  const bystanders: ChildProcess[] = [];

  afterEach(() => {
    for (const terminal of terminals.splice(0)) {
      terminal.close();
      if (processTree.isProcessAlive(terminal.workerPid)) process.kill(terminal.workerPid, 'SIGKILL');
    }
    for (const bystander of bystanders.splice(0)) bystander.kill('SIGKILL');
  });

  /** A real PTY shell with a worker that double-forked away from it, open in `panelId`. */
  async function openTerminal(manager: DestroyTerminalAccess, panelId: string): Promise<DetachedWorkerPty> {
    const terminal = await spawnDetachedWorkerPty();
    terminals.push(terminal);
    const record = createTerminal({ panelId, outputBuffer: '' });
    record.pty.pid = terminal.shellPid;
    record.pty.kill.mockImplementation(() => terminal.close());
    manager.terminals.set(panelId, record);
    return terminal;
  }

  /** An unrelated process, plus a leftover entry naming its pid with another process's start time. */
  function bystanderWithStaleEntry() {
    const bystander = spawn('sleep', ['600'], { stdio: 'ignore' });
    bystanders.push(bystander);
    // SAFETY: spawn of an existing binary yields a pid synchronously.
    const pid = bystander.pid!;
    return { pid, stale: new ArchiveProcessTracker([{ pid, parent: 1, started: 'Thu Jan  1 00:00:00 2015' }], () => undefined) };
  }

  it('on tab delete, kills what the terminal left running, but not a stale pid that now belongs to another process', async () => {
    const manager = testAccess<DestroyTerminalAccess>(new TerminalPanelManager());
    // A panel whose terminal was destroyed earlier, leaving an entry whose pid was since reused.
    const bystander = bystanderWithStaleEntry();
    manager.stoppingProcesses.set('panel-old', bystander.stale);
    const terminal = await openTerminal(manager, 'panel-1');

    await manager.destroyTerminal('panel-old');
    await manager.destroyTerminal('panel-1');

    await vi.waitFor(() => expect(manager.stoppingProcesses.has('panel-1')).toBe(false), { timeout: 15_000 });
    expect(processTree.isProcessAlive(terminal.workerPid)).toBe(false);
    expect(processTree.isProcessAlive(bystander.pid)).toBe(true);
  }, 30_000);

  it('on quit, kills what outlived the hangup, but not a stale pid that now belongs to another process', async () => {
    const manager = testAccess<DestroyTerminalAccess>(new TerminalPanelManager());
    const bystander = bystanderWithStaleEntry();
    manager.stoppingProcesses.set('panel-deleted', bystander.stale);
    const terminal = await openTerminal(manager, 'panel-1');

    await manager.terminateAllTerminals();

    expect(manager.terminals.size).toBe(0);
    expect(processTree.isProcessAlive(terminal.workerPid)).toBe(false);
    expect(processTree.isProcessAlive(bystander.pid)).toBe(true);
  }, 30_000);
});

describe('relaunchLogDetail (review F-1)', () => {
  it('names the conversation and never the launch command, which can carry credentials or a prompt', () => {
    const state: TerminalPanelState = { initialCommand: 'env ANTHROPIC_API_KEY=sk-secret claude "fix the login bug"', agentSessionId: 'conv-1' };
    const line = relaunchLogDetail(state);
    expect(line).toBe('on conversation conv-1');
    expect(line).not.toContain('sk-secret');
    expect(relaunchLogDetail({})).toBe('with no saved conversation');
  });
});
