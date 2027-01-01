import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import * as pty from '@lydell/node-pty';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPaneRuntimeForTests, setPaneRuntime, type PtyHandleLike, type PtyHostRuntime } from '../core/runtime';
import type { PaneEventArgument } from '../core/eventSink';
import type { PtyHostSpawnOpts } from '../ptyHost/types';
import type { TerminalPanelState, TerminalPausedMark, ToolPanel } from '../../../shared/types/panels';
import { PANE_CHAT_MIGRATE_OFFER_OPENING } from '../../../shared/types/paneChat';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { DatabaseService, PANEL_STATE_CEILING_BYTES } from '../database/database';
import { splitPanelBufferState } from '../database/panelBuffers';
import { trimAnsiSafe } from '../utils/ansiTrim';
import { ConfigManager } from './configManager';
import { PowerSaveManager } from './powerSaveManager';
import { databaseService } from './database';
import { panelManager as panelManagerMock } from '../test/setup';
import { inProcessEmulatorHost } from '../test/inProcessEmulatorHost';
import { SessionManager } from './sessionManager';
import { MAX_RESTORE_PAYLOAD_SIZE, TerminalPanelManager, terminalPanelManager } from './terminalPanelManager';
import { OrchestrationSessionStore } from './orchestrationSessionStore';
import { getAppDirectory } from '../utils/appDirectory';
import { sessionWorkspacePath } from './sessionWorkspace';
import * as wslUtils from '../utils/wslUtils';
import { commandExecutor } from '../utils/commandExecutor';
import * as shellPathUtils from '../utils/shellPath';
import { ShellDetector } from '../utils/shellDetector';
import * as openCodeLaunch from './agents/opencodeLaunch';
import * as claudePrompts from './claudePrompts';
import * as claudeTranscripts from './claudeSessionTranscript';
import * as processTree from '../utils/processTree';
import { ArchiveProcessTracker } from './archiveProcessTracker';
import { ExpectedReportTracker } from './expectedReports';
import { WorkspaceJournal } from './workspaceJournal';
import { writeUpdateJson } from '../../../packages/runpane/src/updateOperation';

/** In-process stand-in for a ptyHost PTY: output is whatever the test emits. */
class FakePtyHandle implements PtyHandleLike {
  readonly pid = 4242;
  readonly written: string[] = [];
  private readonly listeners = new Set<(data: string) => void>();

  constructor(readonly id: string) {}

  onData(listener: (data: string) => void) {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  onExit() {
    return { dispose: () => undefined };
  }

  async write(data: string): Promise<void> {
    this.written.push(data);
  }

  async resize(): Promise<void> {}
  async kill(): Promise<void> {}
  async pause(): Promise<void> {}
  async resume(): Promise<void> {}

  emit(data: string): void {
    for (const listener of this.listeners) listener(data);
  }
}

class FakeLegacyPty {
  readonly pid = 4343;
  readonly process = 'fake-shell';
  readonly written: string[] = [];
  cols = 80;
  rows = 30;
  handleFlowControl = false;
  private readonly listeners = new Set<(data: string) => void>();

  onData(listener: (data: string) => void) {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  onExit() {
    return { dispose: () => undefined };
  }

  write(data: string | Buffer): void {
    this.written.push(Buffer.isBuffer(data) ? data.toString() : data);
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
  }

  clear(): void {}
  kill(): void {}
  pause(): void {}
  resume(): void {}

  emit(data: string): void {
    for (const listener of this.listeners) listener(data);
  }
}

class FakePtyHost implements PtyHostRuntime {
  readonly handles = new Map<string, FakePtyHandle>();
  readonly spawnOptions: PtyHostSpawnOpts[] = [];
  onSpawn?: () => void;
  spawnError?: Error;

  async spawn(opts: PtyHostSpawnOpts): Promise<{ ptyId: string; pid: number }> {
    this.spawnOptions.push(opts);
    this.onSpawn?.();
    if (this.spawnError) throw this.spawnError;
    const ptyId = `pty-${this.handles.size + 1}`;
    const handle = new FakePtyHandle(ptyId);
    this.handles.set(ptyId, handle);
    return { ptyId, pid: handle.pid };
  }

  async write(): Promise<void> {}
  async resize(): Promise<void> {}
  async kill(): Promise<void> {}
  async ack(): Promise<void> {}
  async pause(): Promise<void> {}
  async resume(): Promise<void> {}

  getHandle(ptyId: string): PtyHandleLike | undefined {
    return this.handles.get(ptyId);
  }

  latest(): FakePtyHandle {
    const handle = Array.from(this.handles.values()).at(-1);
    if (!handle) throw new Error('no pty spawned');
    return handle;
  }
}

interface RendererEvent {
  channel: string;
  args: PaneEventArgument[];
}

const persistedStateSchema = boundary.object({
  customState: boundary.object({
    scrollbackBuffer: boundary.optional(boundary.union(boundary.string, boundary.array(boundary.string))),
    alternateScreenBuffer: boundary.optional(boundary.string),
    serializedBuffer: boundary.optional(boundary.string),
    isAlternateScreen: boundary.optional(boundary.boolean),
    lastActivityTime: boundary.optional(boundary.string),
  }),
});

const restoreCustomStateSchema = boundary.object({
  cwd: boundary.optional(boundary.string),
  lastActivityTime: boundary.optional(boundary.string),
});

const outputEventSchema = boundary.object({ panelId: boundary.string, output: boundary.string });

function makePanel(id: string): ToolPanel {
  return {
    id,
    sessionId: 'session',
    type: 'terminal',
    title: 'Terminal',
    state: { isActive: false, hasBeenViewed: true, customState: {} },
    metadata: { createdAt: '2026-09-11T00:00:00.000Z', lastActiveAt: '2026-09-11T00:00:00.000Z', position: 0 },
  };
}

// Direct Claude launches get Pane's --settings file (tested in claudePrompts); these tests read the rest of the command.
beforeEach(() => { vi.spyOn(claudePrompts, 'withClaudePromptHooks').mockImplementation((_panelId, command) => command); });

describe('terminal panel persistence', () => {
  let tempDir: string;
  let ptyHost: FakePtyHost;
  let events: RendererEvent[];
  let managers: TerminalPanelManager[];
  let lastPersisted: ToolPanel['state'] | null;
  let configManager: ConfigManager;

  beforeEach(() => {
    // The fake PTY pids may belong to real processes here: never track them.
    vi.spyOn(ArchiveProcessTracker.prototype, 'capture').mockResolvedValue();
    vi.spyOn(processTree, 'isProcessAlive').mockReturnValue(false);
    // Launch resolution checks Claude transcripts on disk; keep the developer's ~/.claude out of it.
    vi.spyOn(claudeTranscripts, 'canReadClaudeTranscripts').mockReturnValue(false);
    // One shell on every machine: Git Bash, a Windows default, gets its command lines with a space in front.
    vi.spyOn(ShellDetector, 'getDefaultShell').mockReturnValue({ path: 'sh', name: 'sh', args: [] });
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-terminal-persistence-'));
    ptyHost = new FakePtyHost();
    events = [];
    managers = [];
    lastPersisted = null;
    configManager = new ConfigManager();
    vi.spyOn(configManager, 'getUsePtyHost').mockReturnValue(true);
    setPaneRuntime({
      eventSink: {
        send: (channel, ...args) => {
          events.push({ channel, args });
        },
      },
      getConfigManager: () => configManager,
      getPtyHostRuntime: () => ptyHost,
      getWebviewContextMap: () => new Map(),
    });
    panelManagerMock.updatePanel.mockImplementation(async (panelId: string, updates: Partial<ToolPanel>) => {
      if (updates.state) {
        lastPersisted = updates.state;
        databaseService.updatePanel(panelId, { state: updates.state });
      }
    });
    if (!databaseService.getSession('session')) {
      databaseService.createSession({
        id: 'session', name: 'session', initial_prompt: '', worktree_name: 'session',
        worktree_path: tempDir, project_id: null, tool_type: 'none',
      });
    }
  });

  afterEach(async () => {
    // A test that timed out never reached its own finally: don't leave its fake clock to the next test.
    vi.useRealTimers();
    for (const manager of managers) {
      for (const panelId of manager.getActiveTerminals()) await manager.destroyTerminal(panelId);
    }
    panelManagerMock.updatePanel.mockReset();
    panelManagerMock.getPanel.mockReset();
    resetPaneRuntimeForTests();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function startTerminal(panel: ToolPanel, visible = true, cwd = tempDir): Promise<{ manager: TerminalPanelManager; handle: FakePtyHandle }> {
    const manager = new TerminalPanelManager(inProcessEmulatorHost);
    managers.push(manager);
    panelManagerMock.getPanel.mockReturnValue(panel);
    if (!databaseService.getPanel(panel.id)) {
      databaseService.createPanel({ id: panel.id, sessionId: panel.sessionId, type: 'terminal', title: panel.title, state: panel.state });
    }
    await manager.initializeTerminal(panel, cwd);
    if (visible) manager.setVisibility(panel.id, true);
    return { manager, handle: ptyHost.latest() };
  }

  function addProjectFolders(panel: ToolPanel, folders: Array<{ path: string; editable: boolean }>, managed = true) {
    const worktree = path.join(tempDir, 'repo', 'feature');
    fs.mkdirSync(worktree, { recursive: true });
    const project = databaseService.createProject(panel.id, managed ? path.dirname(worktree) : worktree);
    databaseService.updateProject(project.id, { extra_directories: folders });
    panel.sessionId = panel.id + '-session';
    databaseService.createSession({ id: panel.sessionId, name: panel.id, initial_prompt: '', worktree_name: 'feature',
      worktree_path: worktree, is_main_repo: !managed, project_id: project.id, tool_type: 'none' });
    return worktree;
  }

  function terminalOutput() {
    return events.filter(event => event.channel === 'terminal:output')
      .map(event => decodeBoundary(event.args[0], outputEventSchema).output).join('');
  }

  it('gives staged agents project folders, notices and flags without duplicating Session access', async () => {
    const sessionFolder = path.join(tempDir, 'Session');
    const library = path.join(tempDir, 'library');
    const missing = path.join(tempDir, 'missing');
    fs.mkdirSync(sessionFolder);
    fs.mkdirSync(library);
    const panel = makePanel('project-folders');
    const cwd = addProjectFolders(panel, [
      { path: sessionFolder, editable: true }, { path: library, editable: false }, { path: missing, editable: false },
    ]);
    panel.state.customState = { launchCommand: 'claude', agentType: 'claude', sessionFolder };
    const { manager, handle } = await startTerminal(panel, true, cwd);
    expect(JSON.parse(ptyHost.spawnOptions[0].env.PANE_EXTRA_DIRECTORIES)).toEqual([{ path: library, editable: false }]);
    handle.emit('$ ');
    await expect.poll(terminalOutput).toContain(missing);
    await manager.stageInitialCommand(panel.id, 'claude');
    expect(claudePrompts.withClaudePromptHooks).toHaveBeenCalledWith(panel.id, expect.stringContaining('--session-id'), expect.anything(), expect.anything(),
      expect.objectContaining({ permissions: expect.objectContaining({ additionalDirectories: [library] }) }));
  });

  it.each([
    { launcher: 'native OpenCode', notice: 'only share paths' },
    { launcher: 'a wrapper', notice: 'launcher controls folder access' },
  ])('exports project folders as JSON and warns about path-only access for $launcher', async ({ launcher, notice }) => {
    const panel = launcher === 'native OpenCode'
      ? makeOpenCodePanel('opencode-project-folders')
      : makeOpenCodePanel('wrapped-project-folders', { initialCommand: 'custom-launcher', launchMode: 'wrapped' });
    const library = path.join(tempDir, 'library');
    fs.mkdirSync(library);
    const cwd = addProjectFolders(panel, [{ path: library, editable: false }]);
    const { handle } = await startTerminal(panel, true, cwd);
    handle.emit('$ ');
    await expect.poll(terminalOutput).toContain(notice);
    expect(JSON.parse(ptyHost.spawnOptions[0].env.PANE_EXTRA_DIRECTORIES)).toEqual([{ path: library, editable: false }]);
  });

  it.each([true, false])('keeps read-only access across aliases and skips worktree overlaps (editable first = %s)', async editableFirst => {
    const panel = makePanel('overlap-' + editableFirst);
    panel.state.customState = { launchCommand: 'claude', agentType: 'claude' };
    const parent = path.join(tempDir, 'repo');
    const child = path.join(parent, 'feature', 'child');
    const library = path.join(tempDir, 'library');
    const alias = path.join(tempDir, 'alias');
    fs.mkdirSync(child, { recursive: true });
    fs.mkdirSync(library);
    fs.symlinkSync(library, alias, 'junction');
    const editable = { path: alias, editable: true };
    const reference = { path: library, editable: false };
    const cwd = addProjectFolders(panel, [
      { path: parent, editable: false }, { path: child, editable: false },
      ...(editableFirst ? [editable, reference] : [reference, editable]),
    ], false);
    const { handle } = await startTerminal(panel, true, cwd);
    expect(JSON.parse(ptyHost.spawnOptions[0].env.PANE_EXTRA_DIRECTORIES)).toEqual([reference]);
    handle.emit('$ ');
    await expect.poll(terminalOutput).toContain(alias);
    expect(terminalOutput()).toContain('"' + child + '"');
    expect(terminalOutput()).toContain('"' + parent + '"');
  });

  it('starts a plain shell where the person had typed an agent before Pane restarted', async () => {
    const panel = makePanel('typed-agent');
    panel.state.customState = { cwd: tempDir, agentType: 'claude', agentDetection: 'screen', isCliPanel: true, launchMode: 'wrapped', agentSessionId: 'conversation-1' };
    await startTerminal(panel);
    expect(panel.state.customState).toMatchObject({ agentType: undefined, agentDetection: undefined, isCliPanel: undefined, agentSessionId: undefined });
    // SAFETY: the test wrote this terminal panel's state above.
    expect(databaseService.getPanel(panel.id)?.state.customState as TerminalPanelState).not.toHaveProperty('agentType');
  });

  it('does not spawn a panel closed during PATH warmup', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    let finishProbe: () => void = () => {};
    const warmup = vi.spyOn(shellPathUtils, 'warmShellPath').mockImplementation(() =>
      new Promise<void>(resolve => { finishProbe = resolve; }));
    const spawn = vi.spyOn(ptyHost, 'spawn');
    const panel = makePanel('closed-during-path-probe');
    const manager = new TerminalPanelManager(inProcessEmulatorHost);
    managers.push(manager);
    panelManagerMock.getPanel.mockReturnValue(panel);
    try {
      const startup = manager.initializeTerminal(panel, tempDir);
      await vi.waitFor(() => expect(warmup).toHaveBeenCalledOnce());
      panelManagerMock.getPanel.mockReturnValue(undefined);
      finishProbe();
      await startup;
      expect(spawn).not.toHaveBeenCalled();
      expect(manager.getActiveTerminals()).toEqual([]);
    } finally {
      warmup.mockRestore();
      platform.mockRestore();
    }
  });

  function makeOpenCodePanel(id: string, customState: Partial<TerminalPanelState> = {}): ToolPanel {
    const panel = makePanel(id);
    panel.state.customState = {
      agentType: 'opencode',
      initialCommand: 'opencode --auto',
      ...customState,
    };
    return panel;
  }

  function createPanelFixture(panel: ToolPanel): void {
    if (!databaseService.getPanel(panel.id)) {
      databaseService.createPanel({ id: panel.id, sessionId: panel.sessionId, type: 'terminal', title: panel.title, state: panel.state });
    }
  }

function emitOpenCodeIdleFrame(handle: FakePtyHandle, transparent = false): void {
  handle.emit('\x1b[2J\x1b[H\x1b]2;OpenCode\x07');
  handle.emit('  ┃\r\n  ┃  Ask anything…\r\n  ┃\r\n  ┃  Build\r\n');
  handle.emit(transparent ? '                                               \r\n' : `  ╹${'▀'.repeat(44)}\r\n`);
  handle.emit('  [project]         shift+tab agents  ctrl+p commands\r\n');
}

  it('persists a saved OpenCode id before the PTY host observes spawn', async () => {
    const panel = makeOpenCodePanel('opencode-before-spawn', { agentSessionId: 'ses_BeforeSpawn123' });
    let stateAtSpawn: ToolPanel['state'] | null = null;
    ptyHost.onSpawn = () => { stateAtSpawn = lastPersisted; };

    await startTerminal(panel);

    expect(stateAtSpawn?.customState).toMatchObject({
      agentType: 'opencode',
      agentSessionId: 'ses_BeforeSpawn123',
    });
    expect(panel.state.customState?.agentSessionId).toBe('ses_BeforeSpawn123');
  });

  it.each([true, false].flatMap(usePtyHost => [true, false].map(saved => ({ usePtyHost, saved }))))(
    'hard-persists preserved native OpenCode Session state before spawn (host=$usePtyHost, saved=$saved)', async ({ usePtyHost, saved }) => {
      const panel = makeOpenCodePanel(`opencode-session-spawn-${usePtyHost}-${saved}`, {
        orchestrationSessionId: 'named-session', preserveLaunchCommand: true,
        agentSessionId: saved ? 'ses_SessionSaved123' : undefined,
      });
      createPanelFixture(panel);
      panelManagerMock.getPanel.mockReturnValue(panel);
      vi.spyOn(configManager, 'getUsePtyHost').mockReturnValue(usePtyHost);
      let observedId: string | undefined;
      const observeSpawn = () => {
        observedId = lastPersisted?.customState?.agentSessionId;
        expect(observedId).toBe(saved ? 'ses_SessionSaved123' : undefined);
        const persisted = databaseService.getPanel(panel.id)?.state.customState;
        expect(persisted).toMatchObject({ orchestrationSessionId: 'named-session', preserveLaunchCommand: false });
        expect(persisted?.agentSessionId).toBe(observedId);
        expect(panel.state.customState?.agentSessionId).toBe(observedId);
      };
      ptyHost.onSpawn = observeSpawn;
      const legacySpawn = vi.spyOn(pty, 'spawn').mockImplementation(() => {
        observeSpawn();
        // SAFETY: FakeLegacyPty implements the IPty methods this initialization fixture exercises.
        return new FakeLegacyPty() as pty.IPty;
      });
      const manager = new TerminalPanelManager(inProcessEmulatorHost);
      managers.push(manager);
      try {
        await manager.initializeTerminal(panel, tempDir);
        expect(observedId).toBe(panel.state.customState?.agentSessionId);
        expect(ptyHost.spawnOptions).toHaveLength(usePtyHost ? 1 : 0);
        expect(legacySpawn).toHaveBeenCalledTimes(usePtyHost ? 0 : 1);
      } finally {
        legacySpawn.mockRestore();
      }
    },
  );

  it.each([true, false].flatMap(usePtyHost => [true, false].map(throws => ({ usePtyHost, throws }))))(
    'does not spawn a preserved OpenCode Session after failed hard persistence (host=$usePtyHost, throws=$throws)', async ({ usePtyHost, throws }) => {
      const panel = makeOpenCodePanel(`opencode-session-persist-failure-${usePtyHost}-${throws}`, {
        orchestrationSessionId: 'named-session', preserveLaunchCommand: true, agentSessionId: 'ses_DurableSession123',
      });
      createPanelFixture(panel);
      panelManagerMock.getPanel.mockReturnValue(panel);
      vi.spyOn(configManager, 'getUsePtyHost').mockReturnValue(usePtyHost);
      const durableWrite = vi.spyOn(databaseService, 'updatePanel');
      if (throws) durableWrite.mockImplementation(() => { throw new Error('Session database unavailable'); });
      else durableWrite.mockReturnValue(false);
      // SAFETY: FakeLegacyPty implements the IPty methods this initialization fixture exercises.
      const legacySpawn = vi.spyOn(pty, 'spawn').mockImplementation(() => new FakeLegacyPty() as pty.IPty);
      const manager = new TerminalPanelManager(inProcessEmulatorHost);
      managers.push(manager);
      try {
        await expect(manager.initializeTerminal(panel, tempDir)).rejects.toThrow(
          throws ? 'Session database unavailable' : 'OpenCode session persistence was not acknowledged',
        );
        expect(durableWrite).toHaveBeenCalled();
        expect(databaseService.getPanel(panel.id)?.state.customState?.agentSessionId).toBe('ses_DurableSession123');
        expect(ptyHost.spawnOptions).toHaveLength(0);
        expect(legacySpawn).not.toHaveBeenCalled();
        expect(manager.getActiveTerminals()).toEqual([]);
      } finally {
        durableWrite.mockRestore();
        legacySpawn.mockRestore();
      }
    },
  );

  it.each([true, false].flatMap(usePtyHost => [
    { initialCommand: 'bash -lc "opencode --auto"' },
    { launchMode: 'wrapped' as const },
    ...(['generated', 'claude', 'reported'] as const).map(mode => ({
      customResume: { mode, initialTemplate: '{command} {sessionId}', resumeTemplate: '{command} {sessionId}' },
    })),
  ].map((customState, index) => ({ usePtyHost, customState, index }))))(
    'rejects incompatible OpenCode Session metadata before spawn/allocation (host=$usePtyHost): $customState', async ({ usePtyHost, customState, index }) => {
      const panel = makeOpenCodePanel(`opencode-session-invalid-metadata-${usePtyHost}-${index}`, {
        orchestrationSessionId: 'named-session', preserveLaunchCommand: true,
        agentSessionId: 'ses_KeepSaved123', customResumeStarted: true, wasInterrupted: true,
        initialInputSentAt: '2026-10-06T12:00:00.000Z', initialInputError: 'Retain saved delivery error',
        scrollbackBuffer: 'Retain saved history', serializedBuffer: 'Retain saved screen', ...customState,
      });
      createPanelFixture(panel);
      panelManagerMock.getPanel.mockReturnValue(panel);
      const savedPanel = structuredClone(panel);
      const savedRow = structuredClone(databaseService.getPanel(panel.id));
      const savedBuffers = structuredClone(databaseService.getPanelBuffers(panel.id));
      vi.spyOn(configManager, 'getUsePtyHost').mockReturnValue(usePtyHost);
      const nativeResolver = vi.spyOn(openCodeLaunch, 'resolveOpenCodeLaunchCommand');
      // SAFETY: FakeLegacyPty implements the IPty methods this initialization fixture exercises.
      const legacySpawn = vi.spyOn(pty, 'spawn').mockImplementation(() => new FakeLegacyPty() as pty.IPty);
      const manager = new TerminalPanelManager(inProcessEmulatorHost);
      managers.push(manager);
      try {
        await expect(manager.initializeTerminal(panel, tempDir)).rejects.toThrow(/OpenCode.*(?:wrapper|wrapped|custom resume)/i);
        expect(nativeResolver).not.toHaveBeenCalled();
        expect(panelManagerMock.updatePanel).not.toHaveBeenCalled();
        expect(panel).toEqual(savedPanel);
        expect(databaseService.getPanel(panel.id)).toEqual(savedRow);
        expect(databaseService.getPanelBuffers(panel.id)).toEqual(savedBuffers);
        expect(ptyHost.spawnOptions).toHaveLength(0);
        expect(legacySpawn).not.toHaveBeenCalled();
        expect(manager.getActiveTerminals()).toEqual([]);
      } finally {
        nativeResolver.mockRestore();
        legacySpawn.mockRestore();
      }
    },
  );

  it('uses the selected Windows shell when validating an absolute OpenCode path', async () => {
    vi.useFakeTimers();
    const shell = vi.spyOn(ShellDetector, 'getDefaultShell').mockReturnValue({ path: 'powershell.exe', name: 'powershell', args: [] });
    try {
      const panel = makeOpenCodePanel('opencode-windows-path', { initialCommand: String.raw`C:\Tools\opencode --auto`, agentSessionId: 'ses_WindowsPath' });
      const { handle } = await startTerminal(panel);
      handle.emit('PS C:\\> ');
      await vi.advanceTimersByTimeAsync(1000);
      expect(handle.written.join('')).toContain(String.raw`C:\Tools\opencode --auto --session "ses_WindowsPath"`);
      expect(databaseService.getPanel(panel.id)?.state.customState?.agentSessionId).toBe('ses_WindowsPath');
    } finally {
      shell.mockRestore();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  describe('which Windows ConPTY a Git Bash tab starts on', () => {
    beforeEach(() => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
      vi.spyOn(ShellDetector, 'getDefaultShell').mockReturnValue({ path: 'bash.exe', name: 'gitbash', args: [] });
    });

    async function startedOnBundledConpty(id: string, customState: TerminalPanelState): Promise<boolean | undefined> {
      const panel = makePanel(id);
      panel.state.customState = customState;
      await startTerminal(panel);
      return ptyHost.spawnOptions.at(-1)?.bundledConpty;
    }

    it('keeps a plain terminal on the built-in one', async () => {
      expect(await startedOnBundledConpty('plain-git-bash', {})).toBe(false);
    });

    it('keeps a plain terminal on the built-in one after the person ran an agent in it by hand', async () => {
      // What Pane saves when it notices the agent: no launch command of its own.
      const detected: TerminalPanelState = { agentType: 'claude', agentDetection: 'process', isCliPanel: true, isCliReady: true, launchMode: 'wrapped' };
      expect(await startedOnBundledConpty('hand-run-agent', detected)).toBe(false);
      expect(await startedOnBundledConpty('hand-run-agent-screen', { ...detected, agentDetection: 'screen' })).toBe(false);
      expect(databaseService.getPanel('hand-run-agent')?.state.customState?.agentLaunch).toBeUndefined();
    });

    it('starts a tab Pane launches an agent in on the bundled one, and saves that with the tab', async () => {
      expect(await startedOnBundledConpty('agent-tab', { initialCommand: 'claude' })).toBe(true);
      expect(databaseService.getPanel('agent-tab')?.state.customState?.agentLaunch).toBe('claude');
    });

    it('keeps a wrapper-launched agent tab on the bundled one after a restart, when detection has replaced how the agent is known', async () => {
      const wrapper: TerminalPanelState = { initialCommand: 'my-launcher run', agentType: 'codex', agentDetection: 'declared', launchMode: 'wrapped' };
      expect(await startedOnBundledConpty('wrapper-tab', wrapper)).toBe(true);
      const saved = databaseService.getPanel('wrapper-tab')?.state.customState;
      expect(saved?.agentLaunch).toBe('my-launcher run');
      expect(await startedOnBundledConpty('wrapper-tab-restarted', { ...saved, agentDetection: 'process' })).toBe(true);
    });
  });

  describe('command lines Pane types at a prompt after a resize', () => {
    const REAL_GIT_BASH = path.join(process.env.PROGRAMFILES ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe');

    function useShell(platform: NodeJS.Platform, shellPath: string, name: string): void {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
      vi.spyOn(ShellDetector, 'getDefaultShell').mockReturnValue({ path: shellPath, name, args: [] });
    }

    /** Real Git Bash loses the first byte it reads after a resize, however long it waits. Returns what it read. */
    function losesByteAfterResize(handle: FakePtyHandle): () => string {
      let read = '';
      let resized = false;
      vi.spyOn(handle, 'resize').mockImplementation(async () => { resized = true; });
      vi.spyOn(handle, 'write').mockImplementation(async data => {
        read += resized ? data.slice(1) : data;
        resized = false;
      });
      return () => read;
    }

    async function initialize(panel: ToolPanel, cwd: string, wslContext?: wslUtils.WSLContext): Promise<TerminalPanelManager> {
      databaseService.createPanel({ id: panel.id, sessionId: panel.sessionId, type: 'terminal', title: panel.title, state: panel.state });
      panelManagerMock.getPanel.mockReturnValue(panel);
      const manager = new TerminalPanelManager(inProcessEmulatorHost);
      managers.push(manager);
      await manager.initializeTerminal(panel, cwd, wslContext);
      return manager;
    }

    async function startAtPrompt(id: string, customState: TerminalPanelState) {
      const panel = makePanel(id);
      panel.state.customState = customState;
      const { manager, handle } = await startTerminal(panel);
      const read = losesByteAfterResize(handle);
      handle.emit('$ ');
      await manager.resizeTerminal(panel.id, 100, 40);
      return { panel, manager, handle, read };
    }

    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.clearAllTimers(); });

    it('launches and relaunches the whole command in Git Bash', async () => {
      useShell('win32', 'bash.exe', 'gitbash');
      const { panel, manager, handle, read } = await startAtPrompt('git-bash-launch', { initialCommand: 'npm run dev' });
      await vi.advanceTimersByTimeAsync(500);
      expect(read().trimStart()).toBe('npm run dev\r');

      handle.emit('$ ');
      await manager.resizeTerminal(panel.id, 120, 30);
      await manager.relaunchInShell(panel.id);
      expect(read().split('\r').map(line => line.trimStart())).toEqual(['npm run dev', 'npm run dev', '']);
    });

    it('stages the whole command in Git Bash', async () => {
      useShell('win32', 'bash.exe', 'gitbash');
      const { panel, manager, read } = await startAtPrompt('git-bash-stage', {});
      await vi.advanceTimersByTimeAsync(500);
      await manager.stageInitialCommand(panel.id, 'npm run dev');
      expect(read().trimStart()).toBe('npm run dev');
    });

    it('types a plain tab\'s whole starting command in Git Bash', async () => {
      useShell('win32', 'bash.exe', 'gitbash');
      const { read } = await startAtPrompt('git-bash-initial-input', { initialInput: 'git status' });
      await vi.advanceTimersByTimeAsync(1_500);
      expect(read().trimStart()).toBe('git status\r');
    });

    it('types the whole resume line for a program\'s saved record in Git Bash', async () => {
      useShell('win32', 'bash.exe', 'gitbash');
      const { read } = await startAtPrompt('git-bash-program-resume', {
        programResume: { argv: ['claude', '--resume', 'abc'], pid: 7, time: 1, user: os.userInfo().username },
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(read().trimStart()).toMatch(/^sh .*pane-resume\.sh.*\r$/);
    });

    it('leaves what a person types in Git Bash as it is', async () => {
      useShell('win32', 'bash.exe', 'gitbash');
      const panel = makePanel('git-bash-typed');
      const { manager, handle } = await startTerminal(panel);
      manager.writeToTerminal(panel.id, 'l');
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      manager.writeToTerminal(panel.id, 's\r');
      expect(handle.written).toEqual(['l', 's\r']);
    });

    it.each<[string, NodeJS.Platform, string, string]>([
      ['PowerShell', 'win32', 'powershell.exe', 'PS C:\\> '],
      ['PowerShell 7', 'win32', 'pwsh.exe', 'PS C:\\> '],
      ['cmd', 'win32', 'cmd.exe', 'C:\\>'],
      ['bash on macOS', 'darwin', '/bin/bash', '$ '],
      ['bash on Linux', 'linux', '/bin/bash', '$ '],
    ])('sends %s the exact command', async (_name, platform, shellPath, prompt) => {
      useShell(platform, shellPath, path.basename(shellPath, '.exe'));
      const panel = makePanel(`exact-${platform}-${path.basename(shellPath)}`);
      panel.state.customState = { initialCommand: 'npm run dev' };
      const { manager, handle } = await startTerminal(panel);
      handle.emit(prompt);
      await vi.advanceTimersByTimeAsync(500);
      await manager.relaunchInShell(panel.id);
      await manager.stageInitialCommand(panel.id, 'npm run dev');
      expect(handle.written).toEqual(['npm run dev\r', 'npm run dev\r', 'npm run dev']);
    });

    it('sends WSL the exact command', async () => {
      useShell('win32', 'bash.exe', 'gitbash');
      vi.spyOn(wslUtils, 'listWSLDistributions').mockResolvedValue(['Ubuntu']);
      const panel = makePanel('exact-wsl');
      panel.state.customState = { initialCommand: 'npm run dev' };
      const manager = await initialize(panel, '/home/me', { enabled: true, distribution: 'Ubuntu', linuxPath: '/home/me' });
      const handle = ptyHost.latest();
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      await manager.relaunchInShell(panel.id);
      expect(handle.written).toEqual(['npm run dev\r', 'npm run dev\r']);
    });

    // A tab Pane starts an agent in runs on the bundled ConPTY, any other Git Bash tab on the one built into Windows.
    it.runIf(process.platform === 'win32' && fs.existsSync(REAL_GIT_BASH)).each<[string, TerminalPanelState]>([
      ['a plain tab', {}],
      ['an agent tab', { agentType: 'agy', agentDetection: 'declared', launchMode: 'wrapped' }],
    ])('runs every launch and relaunch whole in real Git Bash, in %s', async (name, tab) => {
      vi.useRealTimers();
      vi.spyOn(configManager, 'getUsePtyHost').mockReturnValue(false);
      vi.spyOn(ShellDetector, 'getDefaultShell').mockReturnValue({ path: REAL_GIT_BASH, name: 'gitbash', args: ['--noprofile', '--norc', '-i'] });
      const panel = makePanel(`real-git-bash-${name}`);
      // The typed line shows `$((`, so only its output reads `ran-1.`.
      panel.state.customState = { ...tab, initialCommand: 'echo ran-$((++pane_runs)).' };
      // Not in tempDir: Windows can't delete a folder a shell is still leaving.
      const manager = await initialize(panel, os.tmpdir());
      // Windows may draw the space after the prompt's `$` as a cursor move.
      const promptAfter = (text: string) => vi.waitFor(() => {
        const output = manager.getTerminalSnapshot(panel.id)?.scrollbackBuffer ?? '';
        expect(output).toContain(text);
        expect(output.slice(output.indexOf(text) + text.length)).toMatch(/\$(?: |.\[1C)/);
      }, { timeout: 15_000, interval: 10 });

      await promptAfter('');
      await manager.resizeTerminal(panel.id, 100, 40);
      await promptAfter('ran-1.');
      for (let run = 2; run <= 20; run += 1) {
        await (run % 2 ? manager.resizeTerminal(panel.id, 94, 50) : manager.resizeTerminal(panel.id, 80, 30));
        await manager.relaunchInShell(panel.id);
        await promptAfter(`ran-${run}.`);
      }
    }, 45_000);
  });

  it.each([
    { command: 'bash -lc "opencode --auto"', usePtyHost: true },
    { command: 'env -- opencode --auto', usePtyHost: true },
    { command: 'bash -lc "opencode --auto"', usePtyHost: false },
    { command: 'env -- opencode --auto', usePtyHost: false },
  ])('rejects $command before native persistence or PTY spawn (host: $usePtyHost)', async ({ command, usePtyHost }) => {
    const panel = makePanel('unsupported-opencode-wrapper');
    panel.state.customState = { initialCommand: command };
    createPanelFixture(panel);
    panelManagerMock.getPanel.mockReturnValue(panel);
    vi.spyOn(configManager, 'getUsePtyHost').mockReturnValue(usePtyHost);
    // SAFETY: FakeLegacyPty implements the IPty methods this initialization fixture exercises.
    const legacySpawn = vi.spyOn(pty, 'spawn').mockImplementation(() => new FakeLegacyPty() as pty.IPty);
    const manager = new TerminalPanelManager(inProcessEmulatorHost);
    managers.push(manager);
    try {
      await expect(manager.initializeTerminal(panel, tempDir)).rejects.toThrow(/unsupported.*wrapper/i);
      expect(panel.state.customState?.agentSessionId).toBeUndefined();
      expect(databaseService.getPanel(panel.id)?.state.customState?.agentSessionId).toBeUndefined();
      expect(lastPersisted).toBeNull();
      expect(ptyHost.spawnOptions).toHaveLength(0);
      expect(legacySpawn).not.toHaveBeenCalled();
    } finally {
      legacySpawn.mockRestore();
    }
  });

  it.each(['bash -lc "opencode --auto"', 'env -- opencode --auto'])(
    'rejects a staged unsupported OpenCode wrapper before persistence or terminal write: %s', async (command) => {
      const panel = makePanel('staged-opencode-wrapper');
      const { manager, handle } = await startTerminal(panel);
      handle.written.length = 0;
      const before = structuredClone(databaseService.getPanel(panel.id)?.state);
      await expect(manager.stageInitialCommand(panel.id, command)).rejects.toThrow(/unsupported.*wrapper/i);
      expect(handle.written).toEqual([]);
      expect(panel.state.customState?.agentSessionId).toBeUndefined();
      expect(databaseService.getPanel(panel.id)?.state).toEqual(before);
    },
  );

  it.each(['bash -lc "opencode --auto"', 'env -- opencode --auto'])(
    'keeps an explicitly wrapped OpenCode command opaque: %s', async (command) => {
      const panel = makeOpenCodePanel('opaque-opencode-wrapper', { initialCommand: command, launchMode: 'wrapped' });
      const { manager, handle } = await startTerminal(panel);
      handle.emit('$ ');
      await new Promise(resolve => setTimeout(resolve, 350));
      handle.written.length = 0;
      await manager.stageInitialCommand(panel.id, command);
      expect(handle.written).toEqual([command]);
      expect(panel.state.customState?.agentSessionId).toBeUndefined();
    },
  );

  it('does not spawn a PTY when hard OpenCode persistence fails', async () => {
    const panel = makeOpenCodePanel('opencode-persist-failure');
    panelManagerMock.updatePanel.mockRejectedValueOnce(new Error('database unavailable'));
    const manager = new TerminalPanelManager(inProcessEmulatorHost);
    managers.push(manager);
    panelManagerMock.getPanel.mockReturnValue(panel);

    await expect(manager.initializeTerminal(panel, tempDir)).rejects.toThrow('database unavailable');

    expect(ptyHost.spawnOptions).toHaveLength(0);
    expect(ptyHost.handles.size).toBe(0);
  });

  it('does not spawn when the database refuses the OpenCode identity write', async () => {
    const panel = makeOpenCodePanel('opencode-refused-persistence', {
      agentSessionId: 'ses_AlreadyDurable123',
    });
    createPanelFixture(panel);
    panel.state.customState = {
      ...panel.state.customState,
      initialInput: 'x'.repeat(PANEL_STATE_CEILING_BYTES),
    };
    const manager = new TerminalPanelManager(inProcessEmulatorHost);
    managers.push(manager);
    panelManagerMock.getPanel.mockReturnValue(panel);

    await expect(manager.initializeTerminal(panel, tempDir)).rejects.toThrow(
      'OpenCode session persistence was not acknowledged',
    );

    expect(databaseService.getPanel(panel.id)?.state.customState?.agentSessionId).toBe('ses_AlreadyDurable123');
    expect(ptyHost.spawnOptions).toHaveLength(0);
  });

  it('does not write a staged OpenCode launch when its state write is refused', async () => {
    const panel = makePanel('opencode-stage-refused');
    createPanelFixture(panel);
    const { manager, handle } = await startTerminal(panel);
    handle.written.length = 0;
    panelManagerMock.getPanel.mockReturnValue(panel);
    const refuse = vi.spyOn(databaseService, 'updatePanel').mockReturnValue(false);

    try {
      await expect(manager.stageInitialCommand(panel.id, 'opencode --auto')).rejects.toThrow(
        'OpenCode session persistence was not acknowledged',
      );
      expect(handle.written).toEqual([]);
    } finally {
      refuse.mockRestore();
    }
  });

  it('reuses and writes a successfully acknowledged staged OpenCode launch', async () => {
    const panel = makePanel('opencode-stage-success');
    panel.state.customState = { agentType: 'opencode', agentSessionId: 'ses_Stage123' };
    createPanelFixture(panel);
    const { manager, handle } = await startTerminal(panel);
    handle.emit('$ ');
    await new Promise(resolve => setTimeout(resolve, 350));
    handle.written.length = 0;

    await manager.stageInitialCommand(panel.id, 'opencode --auto');

    expect(handle.written).toEqual(['opencode --auto --session "ses_Stage123"']);
    expect(panel.state.customState?.agentSessionId).toBe('ses_Stage123');
  });

  it('deduplicates overlapping initialization and resolves the authoritative panel once', async () => {
    const canonical = makeOpenCodePanel('opencode-overlap', { agentSessionId: 'ses_Overlap123' });
    createPanelFixture(canonical);
    const firstSnapshot = structuredClone(canonical);
    const secondSnapshot = structuredClone(canonical);
    panelManagerMock.getPanel.mockReturnValue(canonical);
    let releaseWrite!: () => void;
    let observeWrite!: () => void;
    const writeGate = new Promise<void>(resolve => { releaseWrite = resolve; });
    const writeObserved = new Promise<void>(resolve => { observeWrite = resolve; });
    let writes = 0;
    panelManagerMock.updatePanel.mockImplementation(async (panelId: string, updates: Partial<ToolPanel>) => {
      if (!updates.state) return;
      writes += 1;
      if (writes === 1) {
        observeWrite();
        await writeGate;
      }
      lastPersisted = updates.state;
      databaseService.updatePanel(panelId, { state: updates.state });
    });
    const manager = new TerminalPanelManager(inProcessEmulatorHost);
    managers.push(manager);

    const first = manager.initializeTerminal(firstSnapshot, tempDir);
    await writeObserved;
    const second = manager.initializeTerminal(secondSnapshot, tempDir);
    releaseWrite();
    await Promise.all([first, second]);

    expect(databaseService.getPanel(canonical.id)?.state.customState?.agentSessionId).toBe('ses_Overlap123');
    expect(canonical.state.customState?.agentSessionId).toBe('ses_Overlap123');
    expect(ptyHost.spawnOptions).toHaveLength(1);
    expect(manager.getActiveTerminals()).toEqual([canonical.id]);
  });

  it('rejects a malformed selector before spawn and recovers the spawn slot', async () => {
    const malformed = makeOpenCodePanel('opencode-malformed', {
      initialCommand: 'opencode --auto --session',
    });
    const valid = makeOpenCodePanel('opencode-after-malformed', {
      agentSessionId: 'ses_AfterMalformed123',
    });
    createPanelFixture(malformed);
    createPanelFixture(valid);
    const panels = new Map([[malformed.id, malformed], [valid.id, valid]]);
    panelManagerMock.getPanel.mockImplementation(panelId => panels.get(panelId));
    const manager = new TerminalPanelManager(inProcessEmulatorHost);
    managers.push(manager);

    await expect(manager.initializeTerminal(malformed, tempDir)).rejects.toThrow(
      'OpenCode --session selector is missing its operand',
    );
    expect(ptyHost.spawnOptions).toHaveLength(0);

    await manager.initializeTerminal(valid, tempDir);
    expect(ptyHost.spawnOptions).toHaveLength(1);
  });

  it('persists a saved OpenCode id before legacy PTY spawn', async () => {
    const panel = makeOpenCodePanel('opencode-before-legacy-spawn', { agentSessionId: 'ses_BeforeLegacy123' });
    createPanelFixture(panel);
    panelManagerMock.getPanel.mockReturnValue(panel);
    vi.spyOn(configManager, 'getUsePtyHost').mockReturnValue(false);
    const legacyPty = new FakeLegacyPty();
    let stateAtSpawn: ToolPanel['state'] | null = null;
    const spawn = vi.spyOn(pty, 'spawn').mockImplementation(() => {
      stateAtSpawn = databaseService.getPanel(panel.id)?.state ?? null;
      // SAFETY: FakeLegacyPty implements the IPty methods exercised by this test.
      return legacyPty as pty.IPty;
    });
    const manager = new TerminalPanelManager(inProcessEmulatorHost);
    managers.push(manager);

    try {
      await manager.initializeTerminal(panel, tempDir);
    } finally {
      spawn.mockRestore();
    }

    expect(stateAtSpawn?.customState?.agentSessionId).toBe('ses_BeforeLegacy123');
  });

  it('keeps the persisted OpenCode id when spawn fails and reuses it on retry', async () => {
    vi.useFakeTimers();
    try {
      const panel = makeOpenCodePanel('opencode-spawn-failure', { agentSessionId: 'ses_SpawnFailure123' });
      createPanelFixture(panel);
      const manager = new TerminalPanelManager(inProcessEmulatorHost);
      managers.push(manager);
      panelManagerMock.getPanel.mockReturnValue(panel);
      ptyHost.spawnError = new Error('host spawn failed');

      await expect(manager.initializeTerminal(panel, tempDir)).rejects.toThrow('host spawn failed');
      const allocatedId = panel.state.customState?.agentSessionId;
      expect(allocatedId).toBe('ses_SpawnFailure123');
      expect(lastPersisted?.customState?.agentSessionId).toBe(allocatedId);

      ptyHost.spawnError = undefined;
      await manager.initializeTerminal(panel, tempDir);
      const handle = ptyHost.latest();
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);

      expect(panel.state.customState?.agentSessionId).toBe(allocatedId);
      expect(handle.written.join('')).toContain(`--session "${allocatedId}"`);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('reuses the database-persisted OpenCode id when reconstructing a missing PTY', async () => {
    vi.useFakeTimers();
    const dbPath = path.join(tempDir, 'reopen.db');
    const firstDb = new DatabaseService(dbPath);
    firstDb.initialize();
    firstDb.createSession({
      id: 'session', name: 'session', initial_prompt: '', worktree_name: 'session',
      worktree_path: tempDir, project_id: null, tool_type: 'none',
    });
    const panel = makeOpenCodePanel('opencode-reopen', { agentSessionId: 'ses_Reopen123' });
    firstDb.createPanel({ id: panel.id, sessionId: panel.sessionId, type: 'terminal', title: panel.title, state: panel.state });
    let activeDb = firstDb;
    const getPersistedPanel = vi.spyOn(databaseService, 'getPanel').mockImplementation(panelId => activeDb.getPanel(panelId));
    const updatePersistedPanel = vi.spyOn(databaseService, 'updatePanel').mockImplementation((panelId, updates) => activeDb.updatePanel(panelId, updates));
    panelManagerMock.updatePanel.mockImplementation(async (panelId: string, updates: Partial<ToolPanel>) => {
      if (updates.state) {
        lastPersisted = updates.state;
        activeDb.updatePanel(panelId, { state: updates.state });
      }
    });

    let reopenedDb: DatabaseService | undefined;
    try {
      const first = new TerminalPanelManager(inProcessEmulatorHost);
      managers.push(first);
      panelManagerMock.getPanel.mockReturnValue(panel);
      await first.initializeTerminal(panel, tempDir);
      const allocatedId = 'ses_Reopen123';
      const firstHandle = ptyHost.latest();
      firstHandle.emit('$ ');
      await vi.advanceTimersByTimeAsync(1000);
      expect(firstHandle.written.join('')).toContain(`--session "${allocatedId}"`);
      await first.destroyTerminal(panel.id);
      firstDb.close();

      reopenedDb = new DatabaseService(dbPath);
      reopenedDb.initialize();
      activeDb = reopenedDb;
      const reloaded = reopenedDb.getPanel(panel.id);
      if (!reloaded) throw new Error('panel did not survive database reopen');
      expect(reloaded.state.customState?.wasInterrupted).toBeUndefined();
      panelManagerMock.getPanel.mockReturnValue(reloaded);
      const second = new TerminalPanelManager(inProcessEmulatorHost);
      managers.push(second);
      await second.initializeTerminal(reloaded, tempDir);
      const secondHandle = ptyHost.latest();
      secondHandle.emit('$ ');
      await vi.advanceTimersByTimeAsync(1000);

      expect(reloaded.state.customState?.agentSessionId).toBe(allocatedId);
      expect(secondHandle.written.join('')).toContain(`--session "${allocatedId}"`);
    } finally {
      reopenedDb?.close();
      getPersistedPanel.mockRestore();
      updatePersistedPanel.mockRestore();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('starts a new OpenCode conversation bare and saves only the id OpenCode prints when it exits', async () => {
    vi.useFakeTimers();
    try {
      const panel = makeOpenCodePanel('opencode-capture');
      const { handle } = await startTerminal(panel);
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(1000);
      expect(handle.written.join('')).toContain('opencode --auto');
      expect(handle.written.join('')).not.toContain('--session');

      // Inside the TUI, another tab's exit line (read with `runpane panels read`) is only text.
      handle.emit('\x1b[?1049h\x1b[2J  the other tab printed:\r\n  Continue  opencode -s ses_OtherTab123\r\n');
      await vi.advanceTimersByTimeAsync(100);
      expect(lastPersisted?.customState?.agentSessionId).toBeUndefined();

      // OpenCode 1.18.14 leaving its TUI and printing its exit lines, copied from its output.
      handle.emit('\x1b[?1049l\r\n\r\n  \x1b[90mSession   \x1b[0m\x1b[1mNew session - 2026-11-04T21:10:08.645Z\x1b[0m\r\n  \x1b[90mContinue  \x1b[0m\x1b[1mopencode -s ses_e579a29faffeH5iFWLRgE503S4\x1b[0m\r\n\r\n$ ');
      await vi.advanceTimersByTimeAsync(100);

      expect(lastPersisted?.customState?.agentSessionId).toBe('ses_e579a29faffeH5iFWLRgE503S4');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it.each([false, true])('delivers OpenCode input once without replay (transparent=%s)', async (transparent) => {
    vi.useFakeTimers();
    try {
      const panel = makeOpenCodePanel(`opencode-prompt-once-${transparent}`, {
        agentSessionId: 'ses_Prompt123',
        initialInput: 'Do not replay me',
      });
      const { manager: first, handle: firstHandle } = await startTerminal(panel);
      firstHandle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      emitOpenCodeIdleFrame(firstHandle, transparent);
      await vi.advanceTimersByTimeAsync(1000);
      expect(firstHandle.written.filter(write => write === 'Do not replay me')).toHaveLength(1);
      firstHandle.emit('Do not replay me');
      await vi.advanceTimersByTimeAsync(500);
      expect(firstHandle.written).toContain('\r');
      const reloaded = databaseService.getPanel(panel.id);
      expect(reloaded?.state.customState?.initialInputSentAt).toEqual(expect.any(String));
      await first.destroyTerminal(panel.id);

      const second = new TerminalPanelManager(inProcessEmulatorHost);
      managers.push(second);
      if (!reloaded) throw new Error('OpenCode panel was not persisted');
      panelManagerMock.getPanel.mockReturnValue(reloaded);
      await second.initializeTerminal(reloaded, tempDir);
      const secondHandle = ptyHost.latest();
      secondHandle.emit('$ ');
      await vi.advanceTimersByTimeAsync(4000);
      emitOpenCodeIdleFrame(secondHandle, transparent);
      await vi.advanceTimersByTimeAsync(500);

      expect(secondHandle.written.join('')).not.toContain('Do not replay me');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it.each(['typed', 'argument'] as const)('records a deferred %s-delivery activation failure without submitting the prompt', async (mode) => {
    vi.useFakeTimers();
    const journal = new WorkspaceJournal();
    let tracker: ExpectedReportTracker | undefined;
    try {
      const panel = mode === 'typed'
        ? makeOpenCodePanel('typed-activation-failure', { agentSessionId: 'ses_ActivationFailure', initialInput: 'Task' })
        : makePanel('argument-activation-failure');
      if (mode === 'argument') panel.state.customState = {
        agentType: 'codex', initialCommand: 'codex --yolo', initialInputMode: 'argument', initialInput: 'Task',
      };
      const { manager, handle } = await startTerminal(panel);
      const filePath = path.join(tempDir, 'expected.json');
      tracker = new ExpectedReportTracker({ journal, filePath,
        lastReportAt: () => undefined, lastOutput: async () => undefined,
        subscribeDelivery: listener => {
          manager.on('initial-input-delivery', listener);
          return () => { manager.off('initial-input-delivery', listener); };
        },
      });
      tracker.arm(panel.id, new Date().toISOString(), true);
      // Reservation succeeds; activation cannot replace the expectation file.
      fs.unlinkSync(filePath);
      fs.mkdirSync(filePath);
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      if (mode === 'typed') emitOpenCodeIdleFrame(handle);
      await vi.advanceTimersByTimeAsync(5_000);

      if (mode === 'typed') expect(handle.written).toContain('Task');
      else expect(handle.written).toEqual([]);
      expect(handle.written).not.toContain('\r');
      expect(databaseService.getPanel(panel.id)?.state.customState?.initialInputError).toMatch(/Next:.*Check permissions/);
      expect(tracker.expectation(panel.id)).toBeUndefined();
    } finally {
      tracker?.dispose();
      journal.dispose();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('keeps OpenCode initial input pending when the readiness timeout has no output', async () => {
    vi.useFakeTimers();
    try {
      const panel = makeOpenCodePanel('opencode-prompt-timeout', {
        agentSessionId: 'ses_PromptTimeout123',
        initialInput: 'Wait for actual readiness',
      });
      const { manager, handle } = await startTerminal(panel);
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      await vi.advanceTimersByTimeAsync(10_000);

      expect(handle.written).not.toContain('Wait for actual readiness');
      expect(databaseService.getPanel(panel.id)?.state.customState?.initialInputSentAt).toBeUndefined();

      emitOpenCodeIdleFrame(handle);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(handle.written.filter(write => write === 'Wait for actual readiness')).toHaveLength(1);
      expect(databaseService.getPanel(panel.id)?.state.customState?.initialInputSentAt).toEqual(expect.any(String));
      await manager.destroyTerminal(panel.id);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it.each([
    ['an Agent Farm wrapper', { initialCommand: 'agent-farm run greenfield/implementer:opus', launchMode: 'wrapped' as const, agentType: 'claude' as const }],
    ['Claude', { initialCommand: 'claude', agentType: 'claude' as const }],
  ])('marks %s ready again after it is relaunched in the same shell', async (_name, customState) => {
    vi.useFakeTimers();
    try {
      const panel = { ...makePanel(`relaunch-ready-${customState.initialCommand.length}`), state: { isActive: false, hasBeenViewed: true, customState: { ...customState, isCliPanel: true } } };
      const { manager, handle } = await startTerminal(panel);
      const cliReadyEvents = () => events.filter(event => event.channel === 'terminal:cliReady').length;
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      handle.emit('Agent starting...\r\n');
      await vi.advanceTimersByTimeAsync(400);
      expect(cliReadyEvents()).toBe(1);

      // The agent exited back to the shell; resume runs its command there again.
      handle.emit('$ ');
      await manager.relaunchInShell(panel.id);
      expect(manager.getTerminalSnapshot(panel.id)?.isCliReady).toBe(false);
      handle.emit('Agent starting again...\r\n');
      await vi.advanceTimersByTimeAsync(400);

      expect(cliReadyEvents()).toBe(2);
      expect(manager.getTerminalSnapshot(panel.id)?.isCliReady).toBe(true);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('waits for the fixture-backed idle composer after shell and startup output', async () => {
    vi.useFakeTimers();
    try {
      const panel = makeOpenCodePanel('opencode-readiness-fixture', {
        agentSessionId: 'ses_ReadinessFixture123',
        initialInput: 'Deliver only after idle',
      });
      const { handle } = await startTerminal(panel);
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);

      handle.emit('opencode --auto --session "ses_ReadinessFixture123"\r\n');
      handle.emit('\x1b[?1049h\x1b[2JOpenCode starting...');
      await vi.advanceTimersByTimeAsync(10_500);

      expect(events.filter(event => event.channel === 'terminal:cliReady')).toHaveLength(0);
      expect(handle.written).not.toContain('Deliver only after idle');
      expect(databaseService.getPanel(panel.id)?.state.customState?.isCliReady).toBe(false);
      expect(databaseService.getPanel(panel.id)?.state.customState?.initialInputSentAt).toBeUndefined();

      emitOpenCodeIdleFrame(handle);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(events.filter(event => event.channel === 'terminal:cliReady')).toHaveLength(1);
      expect(handle.written.filter(write => write === 'Deliver only after idle')).toHaveLength(1);
      expect(databaseService.getPanel(panel.id)?.state.customState?.isCliReady).toBe(true);
      expect(databaseService.getPanel(panel.id)?.state.customState?.initialInputSentAt).toEqual(expect.any(String));
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('never derives an OpenCode identity from terminal buffers', async () => {
    const panel = makeOpenCodePanel('opencode-buffer-identity', {
      agentSessionId: 'ses_PersistedBuffer123',
      scrollbackBuffer: 'opencode --session ses_FromScrollback999',
      alternateScreenBuffer: 'ses_FromAlternate999',
      serializedBuffer: 'ses_FromSerialized999',
    });

    await startTerminal(panel);

    expect(panel.state.customState?.agentSessionId).toBe('ses_PersistedBuffer123');
  });

  /** What destroy's capture reports as the terminal's processes. */
  function trackProcesses(pids: number[]): void {
    vi.spyOn(ArchiveProcessTracker.prototype, 'processes', 'get').mockReturnValue(pids.map(pid => ({ pid, parent: 0, started: 'Thu Jan  1 00:00:00 2015' })));
  }

  it('refuses to restart a destroyed panel until its old shell and agent have exited', async () => {
    const panel = makePanel('resume-during-teardown');
    trackProcesses([4242, 4243]);
    // The reap is still in its grace period.
    vi.spyOn(processTree, 'waitForProcessesToExit').mockReturnValue(new Promise(() => undefined));
    const alive = new Set([4242, 4243]);
    vi.mocked(processTree.isProcessAlive).mockImplementation(pid => alive.has(pid));
    const { manager } = await startTerminal(panel);
    await manager.destroyTerminal(panel.id);
    expect(manager.isTerminalInitialized(panel.id)).toBe(false);

    await expect(manager.initializeTerminal(panel, tempDir)).rejects.toThrow('still stopping');
    expect(ptyHost.handles.size).toBe(1);
    alive.delete(4242);
    await expect(manager.initializeTerminal(panel, tempDir)).rejects.toThrow('still stopping');
    expect(ptyHost.handles.size).toBe(1);

    alive.clear();
    await manager.initializeTerminal(panel, tempDir);
    expect(ptyHost.handles.size).toBe(2);
  });

  it('keeps the old terminal registered until its process snapshot completes', async () => {
    const panel = makePanel('resume-during-snapshot');
    let finishSnapshot!: () => void;
    vi.mocked(ArchiveProcessTracker.prototype.capture).mockReturnValue(new Promise(resolve => { finishSnapshot = resolve; }));
    const { manager, handle } = await startTerminal(panel);
    const kill = vi.spyOn(handle, 'kill');
    const destroying = manager.destroyTerminal(panel.id, { saveState: false });
    await manager.initializeTerminal(panel, tempDir);
    expect(ptyHost.handles.size).toBe(1);
    expect(kill).not.toHaveBeenCalled();
    finishSnapshot();
    await destroying;
    expect(kill).toHaveBeenCalledOnce();
    expect(manager.isTerminalInitialized(panel.id)).toBe(false);
  });

  it('blocks resume while session teardown kills a surviving agent, and after it gives up', async () => {
    const panel = makePanel('resume-after-teardown-budget');
    trackProcesses([4243]);
    vi.mocked(processTree.isProcessAlive).mockImplementation(pid => pid === 4243);
    vi.spyOn(processTree, 'waitForProcessesToExit').mockResolvedValue([4243]);
    let finishKill!: () => void;
    const kill = vi.spyOn(ArchiveProcessTracker.prototype, 'terminateSurvivors').mockReturnValue(new Promise(resolve => { finishKill = resolve; }));
    vi.spyOn(ArchiveProcessTracker.prototype, 'verifyExited').mockRejectedValue(new Error('PIDs 4243 still running'));
    const { manager } = await startTerminal(panel);
    const termination = manager.terminateSessionTerminals(panel.sessionId);
    expect(manager.terminateSessionTerminals(panel.sessionId)).toBe(termination);
    await vi.waitFor(() => expect(kill).toHaveBeenCalledOnce());
    await expect(manager.initializeTerminal(panel, tempDir)).rejects.toThrow('still stopping');
    expect(ptyHost.handles.size).toBe(1);
    finishKill();
    await termination;
    expect(manager.isTerminalInitialized(panel.id)).toBe(false);
    await expect(manager.initializeTerminal(panel, tempDir)).rejects.toThrow('still stopping');
    expect(ptyHost.handles.size).toBe(1);
  });

  it('streams an unviewed terminal without pausing, then applies backpressure while viewed', async () => {
    vi.useFakeTimers();
    try {
      const pause = vi.spyOn(ptyHost, 'pause');
      const resume = vi.spyOn(ptyHost, 'resume');
      const panel = makePanel('unviewed-flow-control');
      const { manager, handle } = await startTerminal(panel, false);
      for (let i = 0; i < 12; i++) {
        handle.emit('x'.repeat(10_000));
        await vi.advanceTimersByTimeAsync(300);
      }
      expect(pause).not.toHaveBeenCalled();

      manager.setVisibility(panel.id, true, 'remote:active');
      manager.setVisibility(panel.id, true, 'remote:silent');
      handle.emit('x'.repeat(100_000));
      await vi.advanceTimersByTimeAsync(32);
      expect(pause).toHaveBeenCalledTimes(1);
      manager.acknowledgeBytes(panel.id, 100_000);
      expect(resume).toHaveBeenCalledTimes(1);

      handle.emit('x'.repeat(100_000));
      await vi.advanceTimersByTimeAsync(32);
      expect(pause).toHaveBeenCalledTimes(2);
      manager.clearVisibilityViewersByPrefix('remote');
      expect(resume).toHaveBeenCalledTimes(2);
      handle.emit('x'.repeat(100_000));
      await vi.advanceTimersByTimeAsync(300);
      expect(pause).toHaveBeenCalledTimes(2);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it.each(['failed spawn', 'missing panel'])('releases keep-awake when PTY recovery leaves no terminal (%s)', async (failure) => {
    vi.useFakeTimers();
    const panel = makePanel(`keep-awake-recovery-${failure}`);
    const { manager, handle } = await startTerminal(panel);
    const sessions = Object.assign(new EventEmitter(), { getPowerSaveSnapshotSessions: () => [] });
    const blocker = { start: vi.fn(() => 42), stop: vi.fn() };
    const power = new PowerSaveManager(configManager, sessions, manager, { blocker, helper: null });
    try {
      handle.emit('Agent working...\r\n');
      await vi.advanceTimersByTimeAsync(500);
      expect(manager.getAgentStatus(panel.id)).toBe('working');
      expect(blocker.start).toHaveBeenCalledWith('prevent-app-suspension');
      expect(blocker.stop).not.toHaveBeenCalled();

      if (failure === 'failed spawn') ptyHost.spawnError = new Error('PTY host spawn failed');
      else panelManagerMock.getPanel.mockReturnValue(undefined);
      panelManagerMock.emitPanelEvent.mockClear();

      await manager.respawnAll();

      expect(manager.getActiveTerminals()).toEqual([]);
      expect(blocker.stop).toHaveBeenCalledTimes(1);
      expect(blocker.stop).toHaveBeenCalledWith(42);
      expect(panelManagerMock.emitPanelEvent).not.toHaveBeenCalledWith(panel.id, 'terminal:exit', expect.anything());
      expect(events.some(event => event.channel === 'terminal:exited')).toBe(false);
    } finally {
      power.dispose();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('keeps a registered viewer across a PTY host respawn', async () => {
    const panel = makePanel('viewed-respawn-flow-control');
    const { manager } = await startTerminal(panel);
    await manager.respawnAll();
    ptyHost.latest().emit('viewer still receives output');
    await vi.waitFor(() => {
      expect(events).toContainEqual({
        channel: 'terminal:output',
        args: [{ sessionId: panel.sessionId, panelId: panel.id, output: 'viewer still receives output' }],
      });
    });
  });

  it.each([false, true])('reconciles visibility during respawn (previously visible: %s)', async (wasVisible) => {
    const panel = makePanel(`visibility-during-respawn-${wasVisible}`);
    const { manager } = await startTerminal(panel, wasVisible);
    const spawn = ptyHost.spawn.bind(ptyHost);
    let releaseSpawn!: () => void;
    const gate = new Promise<void>(resolve => { releaseSpawn = resolve; });
    vi.spyOn(ptyHost, 'spawn').mockImplementationOnce(async opts => {
      await gate;
      return spawn(opts);
    });
    const restart = manager.respawnAll();
    manager.setVisibility(panel.id, !wasVisible);
    releaseSpawn();
    await restart;

    // Large enough to flush immediately at either cadence.
    const output = 'x'.repeat(150_000);
    ptyHost.latest().emit(output);
    expect(events.filter(event => event.channel === 'terminal:output')).toHaveLength(wasVisible ? 0 : 1);
    manager.acknowledgeBytes(panel.id, output.length);
  });

  it('gives each terminal its own OSC 7577 token, never one Pane inherited', async () => {
    const spawn = vi.spyOn(ptyHost, 'spawn');
    vi.stubEnv('OSC7577_TOKEN', 'the-token-of-the-terminal-pane-runs-in');
    await startTerminal(makePanel('token-panel-a'));
    await startTerminal(makePanel('token-panel-b'));
    const tokens = spawn.mock.calls.map(call => call[0].env.OSC7577_TOKEN);
    expect(tokens).toHaveLength(2);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
    expect(new Set([...tokens, 'the-token-of-the-terminal-pane-runs-in']).size).toBe(3);
  });

  it('after a restart, types the helper line for a saved resume record at the first prompt, and only for an agent it knows', async () => {
    const user = os.userInfo().username;
    const agent = makePanel('resume-agent-panel');
    agent.state.customState = { programResume: { argv: ['claude', '--resume', 'it\'s; $(id)'], pid: 7, time: 1, user } };
    const { handle } = await startTerminal(agent);
    handle.emit('$ ');
    await vi.waitFor(() => expect(handle.written.join('')).toContain('pane-resume'), { timeout: 5_000 });
    const typed = handle.written.join('');
    expect(typed).toMatch(/(?:sh|pane-node) .*pane-resume\.(?:sh|cjs).*resume-agent-panel\.args.*resume-agent-panel\.note.*\r$/s);
    // Not one word of the command is typed: the helper reads it from the file.
    expect(typed).not.toContain('claude');
    expect(typed).not.toContain('$(id)');
    const resumeFile = (name: string) => fs.readFileSync(path.join(getAppDirectory(), 'shell', 'resume', name), 'utf8');
    expect(resumeFile('resume-agent-panel.args')).toBe('\nclaude\n--resume\nit\'s; $(id)\n');
    expect(resumeFile('resume-agent-panel.note')).toContain('Resuming what this tab ran before Pane restarted: claude --resume "it\'s; $(id)"');
    // SAFETY: makePanel builds a terminal panel, whose custom state is TerminalPanelState.
    expect((agent.state.customState as TerminalPanelState).programResume).toBeUndefined();

    // Any other program: the typed line only prints what it asked for and how to run it.
    const other = makePanel('resume-other-panel');
    other.state.customState = { programResume: { argv: ['nvim', '-S', 'session.vim'], pid: 7, time: 1, user } };
    const started = await startTerminal(other);
    started.handle.emit('$ ');
    await vi.waitFor(() => expect(started.handle.written.join('')).toContain('pane-resume'), { timeout: 5_000 });
    expect(started.handle.written.join('')).toMatch(/(?:sh|pane-node) \S+ - \S*resume-other-panel\.note\S*\r$/);
    expect(resumeFile('resume-other-panel.note')).toContain('nvim -S session.vim');
    expect(resumeFile('resume-other-panel.args')).toBe('\nnvim\n-S\nsession.vim\n');
    // SAFETY: makePanel builds a terminal panel, whose custom state is TerminalPanelState.
    expect((other.state.customState as TerminalPanelState).programResume).toBeUndefined();
  }, 15_000);

  it('restarts an agent tab with Pane\'s own command, not a resume record its program left', async () => {
    const panel = makePanel('resume-cli-panel');
    panel.state.customState = { initialCommand: 'codex', agentType: 'codex', programResume: { argv: ['codex', 'resume', 'abc'], pid: 7, time: 1, user: os.userInfo().username } };
    const { handle } = await startTerminal(panel);
    handle.emit('$ ');
    await vi.waitFor(() => expect(handle.written.join('')).toContain('codex'), { timeout: 5_000 });
    expect(handle.written.join('')).not.toContain('pane-resume');
    // SAFETY: makePanel builds a terminal panel, whose custom state is TerminalPanelState.
    expect((panel.state.customState as TerminalPanelState).programResume).toBeUndefined();
  });

  it('exports a worker\'s Session folder as PANE_SESSION_DIR without giving it the orchestrator role', async () => {
    const spawn = vi.spyOn(ptyHost, 'spawn');
    const panel = makePanel('session-worker-panel');
    panel.state.customState = { sessionFolder: '/home/me/.pane/sessions/orch-1' };
    const previous = process.env.PANE_SESSION_DIR;
    process.env.PANE_SESSION_DIR = '/home/me/.pane/sessions/parent';
    try {
      await startTerminal(panel);
      const env = spawn.mock.calls[0][0].env;
      expect(env.PANE_SESSION_DIR).toBe('/home/me/.pane/sessions/orch-1');
      expect(env.PANE_ORCHESTRATION_SESSION_ID).toBeUndefined();

      const plain = makePanel('plain-panel');
      await startTerminal(plain);
      // A Pane launched from a Session terminal does not inherit its folder.
      expect(spawn.mock.calls[1][0].env.PANE_SESSION_DIR).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.PANE_SESSION_DIR;
      else process.env.PANE_SESSION_DIR = previous;
    }
  });

  it('exports PANE_NOTES_FILE only while experimental Notes is on', async () => {
    const spawn = vi.spyOn(ptyHost, 'spawn');
    await startTerminal(makePanel('notes-off-panel'));
    expect(spawn.mock.calls[0][0].env.PANE_NOTES_FILE).toBe('');

    Object.assign(configManager.getConfig(), { notesEnabled: true });
    await startTerminal(makePanel('notes-on-panel'));
    expect(spawn.mock.calls[1][0].env.PANE_NOTES_FILE).toMatch(/[\\/]notes[\\/]contexts[\\/]session\.md$/);
  });

  it('exports PANE_PANEL_KIND so shell startup can tell the dock shell from agent and shell tabs', async () => {
    const spawn = vi.spyOn(ptyHost, 'spawn');
    const agent = makePanel('kind-agent');
    agent.state.customState = { initialCommand: 'claude' };
    const dock = makePanel('kind-dock');
    const shell = makePanel('kind-shell');
    panelManagerMock.getPanelsForSession.mockReturnValue([agent, dock, shell]);
    try {
      await startTerminal(agent);
      await startTerminal(dock);
      await startTerminal(shell);
      expect(spawn.mock.calls.map(([opts]) => opts.env.PANE_PANEL_KIND)).toEqual(['agent', 'dock', 'shell']);
    } finally {
      panelManagerMock.getPanelsForSession.mockReturnValue([]);
    }
  });

  function saveWslSession(panel: ToolPanel, agent: 'codex' | 'claude') {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    vi.spyOn(wslUtils, 'listWSLDistributions').mockResolvedValue(['Ubuntu']);
    const store = new OrchestrationSessionStore(path.join(getAppDirectory(), 'orchestration-sessions.json'));
    store.write({ version: 1, sessions: [{
      id: agent === 'claude' ? reportedClaude.orchestrationSessionId : 'wsl-session', name: 'WSL Session', runtime: 'wsl', wslDistribution: 'Ubuntu', agent,
      internalSessionId: panel.sessionId, panelIds: { codex: 'codex', claude: 'claude', cursor: 'cursor', opencode: 'opencode', [agent]: panel.id },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: [], activity: [], revision: 1, createdAt: '2026-10-01', updatedAt: '2026-10-01',
    }] });
    return store;
  }

  const reportedClaude = {
    orchestrationSessionId: '__orchestration_session_745030ac-4d77-41b4-b454-cdc2a9bf9597__', agentType: 'claude',
    customResume: { mode: 'reported', initialTemplate: '{command}', resumeTemplate: '{command} --resume {sessionId}' },
  } as const;

  it.each([
    { initialCommand: 'claude', transcript: 'found' },
    { initialCommand: 'claude --permission-mode auto', transcript: 'unknown' },
    { initialCommand: 'claude', transcript: 'missing' },
  ])('restarts a WSL Session on its saved ID with transcript $transcript', async ({ initialCommand, transcript }) => {
    vi.useFakeTimers();
    const panel = makePanel('wsl-session-claude');
    panel.state.customState = { ...reportedClaude, initialCommand };
    const store = saveWslSession(panel, 'claude');
    const lookup = vi.spyOn(commandExecutor, 'execFileAsync').mockRejectedValue(new Error('WSL unavailable'));
    try {
      const { manager, handle } = await startTerminal(panel);
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      const saved = databaseService.getPanel(panel.id)!;
      const id = saved.state.customState?.agentSessionId;
      expect(id).toBe('745030ac-4d77-41b4-b454-cdc2a9bf9597');
      expect(handle.written.join('')).toContain(`${initialCommand} --session-id ${id} --settings `);
      expect(handle.written.join('')).toContain('panels conversation --hook');
      expect(lookup).not.toHaveBeenCalled();
      await manager.destroyTerminal(panel.id);
      if (transcript !== 'unknown') {
        const rows = transcript === 'found' ? `2.0 ${id}.jsonl\0` : '';
        lookup.mockResolvedValue({ stdout: `Welcome\n\0pane\0${rows}`, stderr: '', exitCode: 0 });
      }
      const restarted = await startTerminal(saved);
      restarted.handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      const selector = transcript === 'missing' ? `--session-id ${id}` : `--resume "${id}"`;
      expect(restarted.handle.written.join('')).toContain(`${initialCommand} ${selector} --settings `);
    } finally {
      store.write({ version: 1, sessions: [] });
    }
  });

  it('recovers the newest available conversation for an older WSL Session and explains how to change it', async () => {
    vi.useFakeTimers();
    const panel = makePanel('legacy-wsl-claude');
    panel.state.customState = { ...reportedClaude, initialCommand: 'claude', customResumeStarted: true };
    const store = saveWslSession(panel, 'claude');
    const busy = '11111111-1111-4111-8111-111111111111';
    const free = '22222222-2222-4222-8222-222222222222';
    databaseService.createPanel({
      id: 'other-claude', sessionId: panel.sessionId, type: 'terminal', title: 'Claude',
      state: { isActive: false, customState: { agentType: 'claude', agentSessionId: busy } },
    });
    const lookup = vi.spyOn(commandExecutor, 'execFileAsync').mockResolvedValue({
      stdout: ['Welcome\n', 'pane', '4.0 invalid.jsonl', `3.0 ${busy}.jsonl`, `2.0 ${free}.jsonl`, '1.0 33333333-3333-4333-8333-333333333333.jsonl'].join('\0'),
      stderr: '', exitCode: 0,
    });
    try {
      const { manager, handle } = await startTerminal(panel);
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      expect(handle.written.join('')).toContain(`claude --resume "${free}" --settings `);
      expect(databaseService.getPanel(panel.id)?.state.customState?.agentSessionId).toBe(free);
      expect(events).toContainEqual(expect.objectContaining({
        channel: 'terminal:output', args: [expect.objectContaining({ output: expect.stringContaining('Opened the most recent conversation here · Pick another with /resume') })],
      }));
      const picked = '33333333-3333-4333-8333-333333333333';
      await manager.recordConversationReport(panel.id, picked, 'resume');
      await manager.destroyTerminal(panel.id);
      lookup.mockResolvedValue({ stdout: ['', 'pane', `1.0 ${picked}.jsonl`].join('\0'), stderr: '', exitCode: 0 });
      const restarted = await startTerminal(databaseService.getPanel(panel.id)!);
      restarted.handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      expect(restarted.handle.written.join('')).toContain(`claude --resume "${picked}"`);
    } finally {
      store.write({ version: 1, sessions: [] });
    }
  });

  it('launches and respawns a saved WSL Session inside its distro with Linux cwd and role environment', async () => {
    const spawn = vi.spyOn(ptyHost, 'spawn');
    const panel = makePanel('wsl-session-panel');
    panel.state.customState = { orchestrationSessionId: 'wsl-session' };
    const store = saveWslSession(panel, 'codex');
    try {
      const { manager } = await startTerminal(panel);
      const first = spawn.mock.calls[0][0];
      expect(first.shell).toMatch(/^[a-z]:\\.*\\System32\\wsl\.exe$/i);
      expect(first.args.slice(0, 3)).toEqual(['-d', 'Ubuntu', '--exec']);
      expect(first.args.at(-1)).toContain(wslUtils.windowsPathToWSLMount(sessionWorkspacePath('wsl-session')));
      expect(first.env.PANE_ORCHESTRATION_SESSION_ID).toBe('wsl-session');
      expect(first.env.WSLENV).toContain('GIT_CEILING_DIRECTORIES');
      expect(first.env.GIT_CEILING_DIRECTORIES).not.toMatch(/^[A-Z]:/i);
      await manager.respawnAll();
      expect(spawn).toHaveBeenCalledTimes(2);
      expect(spawn.mock.calls[1][0].args).toEqual(first.args);
    } finally {
      store.write({ version: 1, sessions: [] });
    }
  });

  it('chooses "Yes, I trust this folder" in Claude\'s menu only when it names exactly the Session folder', async () => {
    vi.useFakeTimers();
    // Claude wraps the path inside a one-column margin: 38 characters a row at 40 columns.
    const pathRows = (folder: string) => folder.match(/.{1,38}/g)?.map(row => ` ${row}`) ?? [];
    const trustMenu = (rows: string[], selected: 'No' | 'Yes') => [
      `\x1b[2J\x1b[H${'─'.repeat(38)}`, ' Accessing workspace:', '', ...rows, '',
      " Claude Code'll be able to read, edit, and execute files here.", '',
      ` ${selected === 'No' ? '❯' : ' '} No, exit`, ` ${selected === 'Yes' ? '❯' : ' '} Yes, I trust this folder`, '',
      ' Enter to confirm · Esc to cancel',
    ].join('\r\n');
    const menuKeys = (handle: FakePtyHandle) => handle.written.filter(data => data === '\x1b[B' || data === '\r');
    const startClaude = async (id: string, sessionId: string, initialCommand = 'claude') => {
      const panel = makePanel(id);
      panel.state.customState = { agentType: 'claude', orchestrationSessionId: sessionId, initialCommand };
      const started = await startTerminal(panel);
      started.handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(1_000);
      await started.manager.resizeTerminal(panel.id, 40, 30);
      return started.handle;
    };
    try {
      const own = sessionWorkspacePath('claude-session');
      expect(own.length).toBeGreaterThan(38);
      const handle = await startClaude('claude-session-panel', 'claude-session');
      handle.emit(trustMenu(pathRows(own), 'No'));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(menuKeys(handle)).toEqual(['\x1b[B']);
      handle.emit(trustMenu(pathRows(own), 'Yes'));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(menuKeys(handle)).toEqual(['\x1b[B', '\r']);
      // Once Claude has been ready, a later trust prompt is the person's.
      handle.emit(`\x1b[2J\x1b[H${'─'.repeat(38)}\r\n❯ \r\n${'─'.repeat(38)}`);
      await vi.advanceTimersByTimeAsync(15_000);
      handle.emit(trustMenu(pathRows(own), 'Yes'));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(menuKeys(handle)).toEqual(['\x1b[B', '\r']);

      // Folders that resemble the Session folder, as a custom launcher could start Claude in.
      const folder = sessionWorkspacePath('other-session');
      const lookalikes = [
        { command: 'claude', rows: pathRows(path.join(folder, 'project')) },
        { command: 'claude', rows: pathRows(path.join('/tmp/project/sessions', path.basename(folder))) },
        { command: 'claude', rows: pathRows(`${folder}-project`) },
        // A trailing space never reaches the screen, so the menu looks like the Session's own.
        { command: `cd '${folder} ' && claude`, rows: pathRows(folder) },
        // A space that ends a wrapped row is dropped from the screen the same way.
        { command: 'claude', rows: [` ${folder.slice(0, 37)} `, ` ${folder.slice(37)}`] },
      ];
      for (const [index, { command, rows }] of lookalikes.entries()) {
        const other = await startClaude(`claude-session-lookalike-${index}`, 'other-session', command);
        other.emit(trustMenu(rows, 'Yes'));
        await vi.advanceTimersByTimeAsync(1_000);
        expect(menuKeys(other)).toEqual([]);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { input: `${PANE_CHAT_MIGRATE_OFFER_OPENING} Ask whether to bring existing sessions in.`, delivered: true },
    { input: 'Read the guide and initialize Pane Chat.', delivered: false },
  ])('launches the built-in Pane Chat with its one-time migrate offer, and no other saved Session input (delivered: $delivered)', async ({ input, delivered }) => {
    vi.useFakeTimers();
    try {
      const panel = makePanel(`pane-chat-offer-${String(delivered)}`);
      panel.state.customState = {
        agentType: 'codex', initialCommand: 'codex --yolo', orchestrationSessionId: 'legacy-pane-chat',
        initialInputMode: 'argument', initialInput: input,
      };
      const { handle } = await startTerminal(panel);
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      // The built-in Pane Chat is a Session, so its Codex reads the whole AGENTS.md.
      const command = 'codex -c project_doc_max_bytes=2147483647 --yolo';
      const launch = handle.written.find(line => line.startsWith(command));
      expect(launch).toBeDefined();
      if (delivered) expect(launch).toContain(PANE_CHAT_MIGRATE_OFFER_OPENING);
      else expect(launch).toBe([command, ''].join(String.fromCharCode(13)));
    } finally {
      vi.useRealTimers();
    }
  });

  it('warns on the first launch of a Session tab whose custom Codex wrapper will cut the instructions', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), 'x'.repeat(40_000));
      const panel = makePanel('session-codex-wrapper');
      panel.state.customState = { agentType: 'codex', initialCommand: './my-codex-wrapper' };
      databaseService.createPanel({ id: panel.id, sessionId: panel.sessionId, type: 'terminal', title: panel.title, state: panel.state });
      panel.sessionId = '__orchestration_session_1___terminal__';
      const { handle } = await startTerminal(panel);
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/AGENTS\.md is 40000 bytes.*only the first 32768/));
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each([
    { agentType: 'claude', initialCommand: 'claude --dangerously-skip-permissions', agentSessionId: '22222222-2222-4222-8222-222222222222', expected: 'claude --dangerously-skip-permissions --resume "22222222-2222-4222-8222-222222222222"' },
    { agentType: 'codex', initialCommand: 'codex --yolo', agentSessionId: 'thread-1', expected: 'codex --yolo resume "thread-1"' },
    { agentType: 'cursor', initialCommand: 'cursor-agent --force --trust', agentSessionId: 'chat-1', expected: 'cursor-agent --force --trust --resume "chat-1"' },
  ] as const)('launches and stages an adopted $agentType conversation through the same resolver', async ({ expected, ...identity }) => {
    vi.useFakeTimers();
    try {
      const panel = makePanel(`adopt-${identity.agentType}`);
      panel.state.customState = { ...identity, hasClaudeSessionId: identity.agentType === 'claude' };
      const { manager, handle } = await startTerminal(panel);
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      expect(handle.written).toContain(`${expected}\r`);
      handle.written.length = 0;
      await manager.stageInitialCommand(panel.id, identity.initialCommand);
      expect(handle.written).toEqual([expected]);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('Resume after a restart reopens a Claude tab on its own conversation', async () => {
    vi.useFakeTimers();
    databaseService.createSession({ id: 'interrupted', name: 'interrupted', initial_prompt: '', worktree_name: 'interrupted', worktree_path: tempDir, project_id: null, tool_type: 'none' });
    databaseService.updateSession('interrupted', { status: 'interrupted' });
    databaseService.createPanel({
      id: 'interrupted-claude', sessionId: 'interrupted', type: 'terminal', title: 'Claude',
      state: { isActive: false, customState: { agentType: 'claude', initialCommand: 'claude', agentSessionId: '22222222-2222-4222-8222-222222222222', hasClaudeSessionId: true, wasInterrupted: true } },
    });
    panelManagerMock.getPanel.mockImplementation((panelId: string) => databaseService.getPanel(panelId));
    const manager = new TerminalPanelManager(inProcessEmulatorHost);
    managers.push(manager);
    vi.spyOn(terminalPanelManager, 'initializeTerminal').mockImplementation((panel, cwd) => manager.initializeTerminal(panel, cwd));

    expect(await new SessionManager(databaseService).resumeInterruptedSessions(['interrupted'])).toEqual({ failedSessionIds: [] });
    const shell = ptyHost.latest();
    shell.emit('$ ');
    await vi.advanceTimersByTimeAsync(500);
    expect(shell.written).toContain('claude --resume "22222222-2222-4222-8222-222222222222"\r');
  });

  describe('a panel held by an update', () => {
    function writeUpdateJournal(id: string, phase: 'restore' | 'needs-attention', helperPid?: number): string {
      const file = path.join(getAppDirectory(), 'updates', id, 'status.json');
      writeUpdateJson(file, {
        id, host: 'host', scope: 'both', version: '2.4.212', phase, completed: ['stage', 'checkpoint', 'stop'], helperPid,
        updatedAt: '2026-10-31T07:02:43.500Z', appUpdated: true, cliUpdated: true, hostReachable: true, restored: [],
      });
      return file;
    }

    function heldPanel(id: string, updateId: string): ToolPanel {
      const panel = makePanel(id);
      panel.state.customState = { agentType: 'claude', agentSessionId: 'conversation-1', hasClaudeSessionId: true, initialCommand: 'claude', updateResumeHold: updateId };
      return panel;
    }

    it.each([
      { why: 'its helper died mid-restore', phase: 'restore' as const, helperAlive: false, writtenBeforeBoot: false },
      { why: 'it finished, though its helper PID is still alive', phase: 'needs-attention' as const, helperAlive: true, writtenBeforeBoot: false },
      { why: 'its journal predates this boot, though its helper PID is now reused', phase: 'restore' as const, helperAlive: true, writtenBeforeBoot: true },
    ])('starts and releases the hold when the update is over: $why', async ({ phase, helperAlive, writtenBeforeBoot }) => {
      const file = writeUpdateJournal('ended-update', phase, 4242);
      if (writtenBeforeBoot) {
        const beforeBoot = (Date.now() - os.uptime() * 1000 - 60_000) / 1000;
        fs.utimesSync(file, beforeBoot, beforeBoot);
      }
      vi.mocked(processTree.isProcessAlive).mockReturnValue(helperAlive);
      const panel = heldPanel('held-after-ended-update', 'ended-update');

      await startTerminal(panel);

      expect(ptyHost.spawnOptions).toHaveLength(1);
      expect(databaseService.getPanel(panel.id)?.state.customState?.updateResumeHold).toBeUndefined();
    });

    it('stays stopped while the update can still restore it', async () => {
      writeUpdateJournal('running-update', 'restore', process.pid);
      vi.mocked(processTree.isProcessAlive).mockReturnValue(true);
      const panel = heldPanel('held-during-restore', 'running-update');
      const manager = new TerminalPanelManager(inProcessEmulatorHost);
      managers.push(manager);
      panelManagerMock.getPanel.mockReturnValue(panel);

      await expect(manager.initializeTerminal(panel, tempDir)).rejects.toThrow(/waiting for update running-update/);
      expect(ptyHost.spawnOptions).toHaveLength(0);
    });
  });

  describe('pause', () => {
    beforeEach(() => {
      panelManagerMock.commitPaused.mockImplementation(async (panelId: string, mark: TerminalPausedMark | undefined) => {
        const panel = panelManagerMock.getPanel(panelId);
        panel.state.customState = { ...panel.state.customState, paused: mark };
        databaseService.updatePanel(panelId, { state: panel.state });
      });
    });
    afterEach(() => panelManagerMock.commitPaused.mockReset());

    const mark = { at: '2026-11-04T12:00:00.000Z', by: 'manual' as const };

    /** Pause awaits emulator replies (real macrotasks) before it arms its timers, so keep advancing until it settles. */
    async function settleWithFakeTimers<T>(promise: Promise<T>): Promise<T> {
      let settled = false;
      void promise.then(() => { settled = true; }, () => { settled = true; });
      while (!settled) await vi.advanceTimersByTimeAsync(100);
      return promise;
    }

    function pausedPanel(id: string): ToolPanel {
      const panel = makePanel(id);
      panel.state.customState = { agentType: 'claude', agentSessionId: 'conversation-1', hasClaudeSessionId: true, initialCommand: 'claude', paused: mark };
      return panel;
    }

    it('refuses to start a paused tab, on every start path', async () => {
      const panel = pausedPanel('paused-tab');
      const manager = new TerminalPanelManager(inProcessEmulatorHost);
      managers.push(manager);
      panelManagerMock.getPanel.mockReturnValue(panel);

      // A mount or retry, and the update restorer (which names its update operation).
      await expect(manager.initializeTerminal(panel, tempDir)).rejects.toMatchObject({ code: 'ERR_PANEL_PAUSED' });
      await expect(manager.initializeTerminal(panel, tempDir, undefined, 1, undefined, 'update-1')).rejects.toMatchObject({ code: 'ERR_PANEL_PAUSED' });
      expect(ptyHost.spawnOptions).toHaveLength(0);
    });

    it('stops the tabs it could mark, reports the one it could not, and stops a marked tab left running', async () => {
      vi.useFakeTimers();
      try {
        const first = makePanel('first-tab');
        const second = makePanel('second-tab');
        const manager = new TerminalPanelManager(inProcessEmulatorHost);
        managers.push(manager);
        const panels = new Map([[first.id, first], [second.id, second]]);
        panelManagerMock.getPanel.mockImplementation((panelId: string) => panels.get(panelId));
        for (const panel of panels.values()) {
          databaseService.createPanel({ id: panel.id, sessionId: panel.sessionId, type: 'terminal', title: panel.title, state: panel.state });
          await manager.initializeTerminal(panel, tempDir);
        }
        const markPanel = panelManagerMock.commitPaused.getMockImplementation();
        panelManagerMock.commitPaused.mockImplementation(async (panelId: string, value: TerminalPausedMark | undefined) => {
          if (panelId === second.id) throw new Error('state write refused');
          await markPanel?.(panelId, value);
        });
        const changes: unknown[] = [];
        manager.on('pause-changed', change => changes.push(change));

        expect(await settleWithFakeTimers(manager.pausePanels([first.id, second.id], mark))).toEqual({ paused: [first.id], failed: [{ panelId: second.id, error: 'state write refused' }] });
        expect(manager.isTerminalInitialized(first.id)).toBe(false);
        expect(manager.isTerminalInitialized(second.id)).toBe(true);
        expect(changes).toHaveLength(1);

        // The second tab now carries a mark but still runs: the next pause stops it.
        second.state.customState = { ...second.state.customState, paused: mark };
        expect(await settleWithFakeTimers(manager.pausePanels([second.id], mark))).toEqual({ paused: [second.id], failed: [] });
        expect(manager.isTerminalInitialized(second.id)).toBe(false);
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    });

    it('stops a start that was already under way when the pause landed', async () => {
      const panel = makePanel('starting-tab');
      panel.state.customState = { agentType: 'claude', agentSessionId: 'conversation-1', hasClaudeSessionId: true, initialCommand: 'claude' };
      const manager = new TerminalPanelManager(inProcessEmulatorHost);
      managers.push(manager);
      panelManagerMock.getPanel.mockReturnValue(panel);
      databaseService.createPanel({ id: panel.id, sessionId: panel.sessionId, type: 'terminal', title: panel.title, state: panel.state });

      // Pause lands while the PTY spawns, after this start already passed the gate.
      let pausing: ReturnType<TerminalPanelManager['pausePanels']> | undefined;
      ptyHost.onSpawn = () => { pausing = manager.pausePanels([panel.id], mark); };
      await manager.initializeTerminal(panel, tempDir);
      expect((await pausing)?.paused).toEqual([panel.id]);

      expect(ptyHost.spawnOptions).toHaveLength(1);
      expect(manager.isTerminalInitialized(panel.id)).toBe(false);
    }, 15_000);

    it('stops a running tab with Ctrl+C, keeps its conversation, and starts it again only after resume', async () => {
      vi.useFakeTimers();
      try {
        const panel = makePanel('running-tab');
        panel.state.customState = { agentType: 'claude', agentSessionId: 'conversation-1', hasClaudeSessionId: true, initialCommand: 'claude' };
        const { manager, handle } = await startTerminal(panel);

        handle.emit('Claude: the plan is ready\r\n');
        await vi.advanceTimersByTimeAsync(500);
        // Ctrl+C ends the agent, and its shell prints over the screen before the terminal stops.
        const write = handle.write.bind(handle);
        handle.write = async (data: string) => { await write(data); if (data === '\x03') handle.emit('\x1b[2J\x1b[Hshell after exit $ '); };
        expect((await settleWithFakeTimers(manager.pausePanels([panel.id], mark))).paused).toEqual([panel.id]);
        expect(databaseService.getPanel(panel.id)?.state.customState?.screenText).toContain('the plan is ready');
        expect(databaseService.getPanel(panel.id)?.state.customState?.screenText).not.toContain('shell after exit');

        expect(handle.written.filter(data => data === '\x03')).toHaveLength(2);
        expect(manager.isTerminalInitialized(panel.id)).toBe(false);
        expect(databaseService.getPanel(panel.id)?.state.customState).toMatchObject({ paused: mark, agentSessionId: 'conversation-1' });
        await expect(manager.initializeTerminal(panel, tempDir)).rejects.toMatchObject({ code: 'ERR_PANEL_PAUSED' });
        expect(ptyHost.spawnOptions).toHaveLength(1);

        expect((await manager.pausePanels([panel.id], mark)).paused).toEqual([]);
        expect(await manager.clearPaused([panel.id])).toEqual([panel.id]);
        await manager.initializeTerminal(panel, tempDir);
        expect(ptyHost.spawnOptions).toHaveLength(2);
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    });
  });

  it('passes an explicit Claude id literally instead of selecting a different conversation', async () => {
    vi.useFakeTimers();
    try {
      const panel = makePanel('explicit-adopt-claude');
      panel.state.customState = {
        agentType: 'claude', agentSessionId: 'session$1', hasClaudeSessionId: true,
        initialCommand: 'claude --dangerously-skip-permissions',
      };
      const { handle } = await startTerminal(panel);
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      expect(handle.written).toContain('claude --dangerously-skip-permissions --resume "session\\$1"\r');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('does not append a second resume argument to an existing adopted Cursor command', async () => {
    vi.useFakeTimers();
    try {
      const panel = makePanel('legacy-adopt-cursor');
      panel.state.customState = {
        agentType: 'cursor', agentSessionId: 'chat-1', wasInterrupted: true,
        initialCommand: 'cursor-agent --force --trust --resume "chat-1"',
      };
      const { handle } = await startTerminal(panel);
      handle.emit('$ ');
      await vi.advanceTimersByTimeAsync(500);
      expect(handle.written).toContain('cursor-agent --force --trust --resume "chat-1"\r');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('streams 50 MB of newline-free alternate-screen frames without growing the persisted state', async () => {
    const panel = makePanel('panel-frames');
    const { manager, handle } = await startTerminal(panel);
    manager.setVisibility(panel.id, false);

    handle.emit('\x1b[?1049h');
    const frame = `\x1b[1;1H\x1b[2K${'⠋ '.repeat(40)}\x1b[2;1H\x1b[38;5;208m${'x'.repeat(200)}\x1b[0m`.padEnd(4096, ' ');
    expect(frame).not.toMatch(/[\r\n]/);
    const target = 50 * 1024 * 1024;
    let sent = 0;
    for (let index = 0; sent < target; index += 1) {
      handle.emit(frame);
      sent += frame.length;
      // A real PTY delivers between event-loop turns; let the emulator drain
      // so xterm's write buffer never trips its discard watermark.
      if (index % 256 === 0) await manager.waitForTerminalState(panel.id);
    }

    await manager.saveTerminalState(panel.id);
    expect(lastPersisted).not.toBeNull();
    const persisted = lastPersisted ?? { isActive: false };
    expect(persisted.customState).not.toHaveProperty('lastActiveCommand');
    expect(persisted.customState).not.toHaveProperty('commandHistory');
    expect(JSON.stringify(splitPanelBufferState(persisted).state).length).toBeLessThan(PANEL_STATE_CEILING_BYTES);

    expect(databaseService.updatePanel(panel.id, { state: persisted })).toBe(true);
    const storedBytes = decodeBoundary(
      databaseService.getDb().prepare('SELECT LENGTH(CAST(state AS BLOB)) AS bytes FROM tool_panels WHERE id = ?').get(panel.id),
      boundary.object({ bytes: boundary.number }),
    ).bytes;
    expect(storedBytes).toBeLessThan(PANEL_STATE_CEILING_BYTES);
    expect(databaseService.getPanelBuffers(panel.id)?.alternate?.length ?? 0).toBeGreaterThan(0);
  }, 120_000);

  it.each(['normal', 'alternate'] as const)('replays the same bytes after a manager restart (%s screen)', async (mode) => {
    const panel = makePanel(`panel-restore-${mode}`);
    const { manager: first, handle } = await startTerminal(panel);
    handle.emit('$ echo hello\r\nhello\r\n$ ');
    if (mode === 'alternate') handle.emit('\x1b[?1049h\x1b[1;1H\x1b[2Kfull screen app frame');

    await first.saveTerminalState(panel.id);
    const saved = decodeBoundary(lastPersisted, persistedStateSchema).customState;
    const oldScrollback = Array.isArray(saved.scrollbackBuffer) ? saved.scrollbackBuffer.join('\n') : saved.scrollbackBuffer ?? '';
    expect(oldScrollback.length).toBeGreaterThan(0);
    expect(saved.isAlternateScreen).toBe(mode === 'alternate');
    if (mode === 'alternate') expect(saved.alternateScreenBuffer).toContain('full screen app frame');

    // The old path persisted the buffers inside the state JSON; the new path
    // routes the same write into panel_buffers.
    expect(lastPersisted).not.toBeNull();
    expect(databaseService.updatePanel(panel.id, { state: lastPersisted ?? { isActive: false } })).toBe(true);
    await first.destroyTerminal(panel.id);

    const second = new TerminalPanelManager(inProcessEmulatorHost);
    managers.push(second);
    const reloaded = databaseService.getPanel(panel.id);
    expect(reloaded?.state.customState).not.toHaveProperty('scrollbackBuffer');
    expect(reloaded?.state.customState).not.toHaveProperty('serializedBuffer');
    expect(reloaded?.state.customState).not.toHaveProperty('alternateScreenBuffer');
    const restoreState = decodeBoundary(reloaded?.state.customState, restoreCustomStateSchema);

    events.length = 0;
    await second.restoreTerminalState(makePanel(panel.id), restoreState);

    const replay = events.find((event) => event.channel === 'terminal:output');
    const output = decodeBoundary(replay?.args[0], outputEventSchema);
    const restorationMsg = `\r\n[Session Restored from ${saved.lastActivityTime}]\r\n`;
    expect(output.output).toBe(trimAnsiSafe(oldScrollback, MAX_RESTORE_PAYLOAD_SIZE) + restorationMsg);
    expect(ptyHost.latest().written).toContain(restorationMsg);

    const snapshot = second.getTerminalSnapshot(panel.id);
    expect(snapshot?.scrollbackBuffer).toBe(oldScrollback);
    expect(snapshot?.alternateScreenBuffer).toBe(saved.alternateScreenBuffer ?? '');
  });
});
