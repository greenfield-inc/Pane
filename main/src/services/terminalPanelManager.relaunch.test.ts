import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TerminalPanelManager } from './terminalPanelManager';
import { inProcessEmulatorHost } from '../test/inProcessEmulatorHost';
import { createFlowControlRecord, disposeFlowControlRecord } from '../ptyHost/flowControl';
import { panelManager } from '../test/setup';
import type { TerminalPanelState, TerminalRelaunch, TerminalRelaunchFailure, ToolPanel } from '../../../shared/types/panels';

// T-171 PR B: a Session's terminal lead restarts on a new profile at the end of its turn, resumes its
// conversation with Agent Farm's --switch-profile or --reload once, and goes back when that fails.

const OLD = 'agent-farm run greenfield/orchestrator';
const NEW = 'agent-farm run tyler/sales --snapshot /sessions/s/.agent-farm/snapshots/d2';

function relaunch(overrides: Partial<TerminalRelaunch> = {}): TerminalRelaunch {
  return {
    initialCommand: NEW, resumeFlag: 'switch-profile', agentFarmSnapshot: '/sessions/s/.agent-farm/snapshots/d2', divider: 'Switched to Tyler sales · conversation kept',
    previous: { initialCommand: OLD, agentFarmSnapshot: '/sessions/s/.agent-farm/snapshots/d1' },
    rollback: { launchCommand: OLD, failed: 'Switch to Tyler sales', backOn: 'Greenfield orchestrator' },
    requestedAt: '2026-12-03T10:00:00.000Z',
    ...overrides,
  };
}

/** One terminal tab in panelManager's mock, whose state updates land where getPanel reads them. */
function leadPanel(customState: TerminalPanelState): ToolPanel {
  const panel: ToolPanel = {
    id: 'lead', sessionId: 's', type: 'terminal', title: 'Lead',
    state: { isActive: true, customState },
    metadata: { createdAt: '', lastActiveAt: '', position: 0 },
  };
  panelManager.getPanel.mockImplementation((id: string) => (id === panel.id ? panel : undefined));
  panelManager.updatePanel.mockImplementation(async (_id: string, update: Partial<ToolPanel>) => {
    if (update.state) panel.state = update.state;
    return panel;
  });
  return panel;
}

function stateOf(panel: ToolPanel): TerminalPanelState {
  // SAFETY: leadPanel made a terminal whose custom state is TerminalPanelState.
  return panel.state.customState as TerminalPanelState;
}

function createTerminal() {
  let onData: (data: string) => void = () => undefined;
  const terminal = {
    panelId: 'lead', sessionId: 's', agentType: 'claude' as const, launchCwd: '/sessions/s', accounts: { ids: {}, env: {} },
    pty: {
      onData: (listener: typeof onData) => { onData = listener; },
      onExit: () => undefined,
      write: vi.fn(), kill: vi.fn(), cols: 80, rows: 24, pid: process.pid,
      // SAFETY: node-pty's foreground-process name; the fixture starts without one.
      process: undefined as string | undefined,
    },
    screenEmulator: inProcessEmulatorHost().createEmulator(80, 24),
    scrollbackBuffer: '', alternateScreenBuffer: '', commandHistory: [],
    currentCommand: '', lastActivity: new Date(), outputGeneration: 0,
    flowControl: createFlowControlRecord(), outputBuffer: '',
    // SAFETY: PTY output handlers assign timeout handles; the fixture starts without one.
    outputFlushTimer: null as ReturnType<typeof setTimeout> | null,
    isVisible: true, isAlternateScreen: false, inSyncBlock: false,
    filterInAltScreen: false, agentSessionScrapeBuffer: '',
    // SAFETY: set when a test writes the launch command.
    launchCommandWrittenAt: undefined as number | undefined,
    isPtyHost: false,
    shellProcessName: 'zsh',
    // SAFETY: bound by bindRelaunch when a test writes a relaunch's command.
    relaunchApplying: undefined as TerminalRelaunch | undefined,
    // SAFETY: set when the resolved command ran the old one instead.
    relaunchRefused: undefined as string | undefined,
    // SAFETY: set by bindRelaunch where the foreground process can't be seen.
    relaunchExitNonce: undefined as string | undefined,
  };
  return { terminal, data: (data: string) => onData(data) };
}

type Fixture = ReturnType<typeof createTerminal>;
interface RelaunchAccess {
  terminals: Map<string, Fixture['terminal'] | { panelId: string; destroying?: Promise<void> }>;
  setupTerminalHandlers(terminal: Fixture['terminal']): void;
  resolveCliLaunchCommand(panelId: string, initialCommand: string, customState: TerminalPanelState): { commandToRun: string; relaunchRefused?: string };
  relaunchLaunching: Map<string, unknown>;
  bindRelaunch(terminal: Fixture['terminal'], resolution: { commandToRun: string; isCliCommand: boolean; customState: TerminalPanelState; relaunch?: TerminalRelaunch }, command: string): string;
  watchRelaunch(terminal: Fixture['terminal']): void;
  restartForRelaunch(panelId: string): Promise<void>;
}

function testAccess<Access>(target: TerminalPanelManager): Access {
  // SAFETY: RelaunchAccess mirrors the exact private members these tests drive, as terminalPanelManager.test.ts does.
  return target as Access;
}

let manager: TerminalPanelManager;
let access: RelaunchAccess;
const fixtures: Fixture[] = [];

beforeEach(() => {
  manager = new TerminalPanelManager();
  access = testAccess<RelaunchAccess>(manager);
});

afterEach(() => {
  for (const { terminal } of fixtures.splice(0)) {
    if (terminal.outputFlushTimer) clearTimeout(terminal.outputFlushTimer);
    terminal.screenEmulator.dispose();
    disposeFlowControlRecord(terminal.flowControl);
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  panelManager.getPanel.mockReset();
  panelManager.updatePanel.mockReset();
});

describe('a terminal lead\'s relaunch (T-171 PR B)', () => {
  it('adds --switch-profile or --reload to the first resume after a switch or Reload, and only then', () => {
    const resumed: TerminalPanelState = { agentSessionId: 'launch-1', customResumeStarted: true };
    expect(access.resolveCliLaunchCommand('lead', NEW, { ...resumed, pendingRelaunch: relaunch() }).commandToRun).toBe(`${NEW} --resume "launch-1" --switch-profile`);
    expect(access.resolveCliLaunchCommand('lead', OLD, { ...resumed, pendingRelaunch: relaunch({ initialCommand: OLD, resumeFlag: 'reload' }) }).commandToRun).toBe(`${OLD} --resume "launch-1" --reload`);
    // Once Agent Farm printed the new launch ID, that ID resumes without the flag.
    expect(access.resolveCliLaunchCommand('lead', NEW, { agentSessionId: 'launch-2', customResumeStarted: true }).commandToRun).toBe(`${NEW} --resume "launch-2"`);
  });

  // Review #1886: with no launch to resume, the new profile would start a new conversation and call it kept.
  it('runs the old command, and says why, when there is no launch to resume', () => {
    const resolved = access.resolveCliLaunchCommand('lead', NEW, { pendingRelaunch: relaunch() });
    expect(resolved.commandToRun).toBe(OLD);
    expect(resolved.relaunchRefused).toMatch(/no saved Agent Farm launch to resume/);
  });

  it('refuses a switch or Reload for a tab with no launch to resume, changing nothing', async () => {
    const panel = leadPanel({ initialCommand: OLD });
    const { previous: _previous, requestedAt: _requestedAt, ...request } = relaunch();
    await expect(manager.relaunch('lead', request)).rejects.toMatchObject({ code: 'ERR_TERMINAL_RELAUNCH_NO_CONVERSATION' });
    expect(stateOf(panel)).toEqual({ initialCommand: OLD });
  });

  // Review #1886: a change while a restart is launching would fold into a launch already under way.
  it('refuses a new change while the last one is launching, and takes it once that settled', async () => {
    const panel = leadPanel({ initialCommand: NEW, agentSessionId: 'launch-1', customResumeStarted: true, pendingRelaunch: relaunch() });
    access.resolveCliLaunchCommand('lead', NEW, stateOf(panel));
    const { previous: _previous, requestedAt: _requestedAt, ...request } = relaunch({ initialCommand: OLD, resumeFlag: 'reload' });
    await expect(manager.relaunch('lead', request)).rejects.toMatchObject({ code: 'ERR_TERMINAL_RELAUNCH_BUSY' });
    expect(stateOf(panel).pendingRelaunch?.initialCommand).toBe(NEW);
    access.relaunchLaunching.delete('lead');
    await manager.relaunch('lead', request);
    expect(stateOf(panel).pendingRelaunch?.initialCommand).toBe(OLD);
  });

  it('saves the relaunch on the tab, so a lead that isn\'t running takes it at its next start', async () => {
    const panel = leadPanel({ initialCommand: OLD, agentFarmSnapshot: '/sessions/s/.agent-farm/snapshots/d1', agentSessionId: 'launch-1', customResumeStarted: true });
    const restart = vi.spyOn(access, 'restartForRelaunch');
    const { previous: _previous, requestedAt: _requestedAt, ...request } = relaunch();
    await manager.relaunch('lead', request);
    expect(stateOf(panel)).toMatchObject({
      initialCommand: NEW, agentFarmSnapshot: '/sessions/s/.agent-farm/snapshots/d2', agentSessionId: 'launch-1',
      pendingRelaunch: { resumeFlag: 'switch-profile', previous: { initialCommand: OLD, agentFarmSnapshot: '/sessions/s/.agent-farm/snapshots/d1' } },
    });
    expect(restart).not.toHaveBeenCalled();
    // After a quit, the start resolves through what was saved.
    expect(access.resolveCliLaunchCommand('lead', NEW, stateOf(panel)).commandToRun).toBe(`${NEW} --resume "launch-1" --switch-profile`);
    // (That start never wrote its command here.)
    access.relaunchLaunching.delete('lead');
    // A Reload before the switch applied stays a switch, and still goes back to what ran before both.
    await manager.relaunch('lead', { ...request, initialCommand: 'agent-farm run tyler/sales --snapshot /d3', resumeFlag: 'reload', rollback: { ...request.rollback!, failed: 'Reload of Tyler sales' } });
    expect(stateOf(panel).pendingRelaunch).toMatchObject({ resumeFlag: 'switch-profile', previous: { initialCommand: OLD }, rollback: { launchCommand: OLD, failed: 'Reload of Tyler sales' } });
  });

  it('waits for the end of the lead\'s turn before it restarts it (D3-A)', async () => {
    vi.useFakeTimers();
    leadPanel({ initialCommand: OLD, agentSessionId: 'launch-1', customResumeStarted: true });
    access.terminals.set('lead', { panelId: 'lead' });
    let working = true;
    vi.spyOn(manager, 'getAgentStatus').mockImplementation(() => (working ? 'working' : 'idle'));
    vi.spyOn(manager, 'isMidTurn').mockReturnValue(false);
    const restart = vi.spyOn(access, 'restartForRelaunch').mockResolvedValue();
    const { previous: _previous, requestedAt: _requestedAt, ...request } = relaunch();
    await manager.relaunch('lead', request);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(restart).not.toHaveBeenCalled();
    working = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(restart).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(restart).toHaveBeenCalledWith('lead');
  });

  describe('once restarted', () => {
    const attach = (state: TerminalPanelState) => {
      const panel = leadPanel(state);
      const fixture = createTerminal();
      fixtures.push(fixture);
      access.terminals.set('lead', fixture.terminal);
      access.setupTerminalHandlers(fixture.terminal);
      fixture.terminal.launchCommandWrittenAt = Date.now();
      // The command written applies the relaunch it was resolved with.
      fixture.terminal.relaunchApplying = state.pendingRelaunch;
      return { panel, fixture };
    };
    const failures = () => {
      const seen: TerminalRelaunchFailure[] = [];
      manager.on('relaunch-failed', (event: TerminalRelaunchFailure) => seen.push(event));
      return seen;
    };

    it('is done once Agent Farm prints the new launch ID, which the tab resumes from then on', async () => {
      const { panel, fixture } = attach({ initialCommand: NEW, agentSessionId: 'launch-1', customResumeStarted: true, pendingRelaunch: relaunch() });
      const seen = failures();
      vi.spyOn(manager, 'hasLaunchCommandExited').mockResolvedValue(false);
      access.watchRelaunch(fixture.terminal);
      fixture.data('AGENT_FARM_SESSION_ID=launch-2\r\n');
      await vi.waitFor(() => expect(stateOf(panel).pendingRelaunch).toBeUndefined());
      expect(stateOf(panel)).toMatchObject({ initialCommand: NEW, agentSessionId: 'launch-2' });
      expect(seen).toEqual([]);
    });

    // Review #1886: a quit right after the ID was saved must not replay --switch-profile on the new launch.
    it('saves the new launch ID and settles the switch in one write', async () => {
      const { panel, fixture } = attach({ initialCommand: NEW, agentSessionId: 'launch-1', customResumeStarted: true, pendingRelaunch: relaunch() });
      fixture.data('AGENT_FARM_SESSION_ID=launch-2\r\n');
      await vi.waitFor(() => expect(stateOf(panel).agentSessionId).toBe('launch-2'));
      // SAFETY: the mocked updatePanel receives the panel update the manager writes, whose state is a terminal's.
      const writes = panelManager.updatePanel.mock.calls.map(([, update]) => (update as Partial<ToolPanel>).state?.customState as TerminalPanelState | undefined);
      const saved = writes.find(state => state?.agentSessionId === 'launch-2');
      expect(saved?.pendingRelaunch).toBeUndefined();
      // Reopened from that write alone: the new launch resumes without the flag.
      expect(access.resolveCliLaunchCommand('lead', NEW, stateOf(panel)).commandToRun).toBe(`${NEW} --resume "launch-2"`);
    });

    it('settles a Reload, which resumes the same launch ID, in the write that sees it', async () => {
      const { panel, fixture } = attach({ initialCommand: OLD, agentSessionId: 'launch-1', customResumeStarted: true, pendingRelaunch: relaunch({ initialCommand: OLD, resumeFlag: 'reload' }) });
      fixture.data('AGENT_FARM_SESSION_ID=launch-1\r\n');
      await vi.waitFor(() => expect(stateOf(panel).pendingRelaunch).toBeUndefined());
      expect(stateOf(panel).agentSessionId).toBe('launch-1');
    });

    it('goes back without running the old command twice when there was nothing to resume', async () => {
      const { panel, fixture } = attach({ initialCommand: NEW, pendingRelaunch: relaunch() });
      const seen = failures();
      const rerun = vi.spyOn(manager, 'relaunchInShell').mockResolvedValue();
      fixture.terminal.relaunchRefused = 'there was no saved Agent Farm launch to resume';
      access.watchRelaunch(fixture.terminal);
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(stateOf(panel)).toMatchObject({ initialCommand: OLD });
      expect(stateOf(panel).pendingRelaunch).toBeUndefined();
      await new Promise(resolve => setTimeout(resolve, 1_700));
      expect(rerun).not.toHaveBeenCalled();
    });

    // Review #1886: Windows, WSL and ptyHost can't see the foreground process, so the command says when it exited.
    it('goes back when a restart exits early where Pane can\'t see the foreground process', async () => {
      const { panel, fixture } = attach({ initialCommand: NEW, agentSessionId: 'launch-1', customResumeStarted: true, pendingRelaunch: relaunch() });
      const seen = failures();
      vi.spyOn(manager, 'relaunchInShell').mockResolvedValue();
      vi.spyOn(manager, 'hasLaunchCommandExited').mockResolvedValue(false);
      fixture.terminal.isPtyHost = true;
      const pending = relaunch();
      const written = access.bindRelaunch(fixture.terminal, { commandToRun: NEW, isCliCommand: true, customState: { shellType: 'zsh' }, relaunch: pending }, NEW);
      const nonce = fixture.terminal.relaunchExitNonce;
      expect(written).toBe(`${NEW}; echo PANE_RELAUNCH_EXIT=${nonce}:$?`);
      access.watchRelaunch(fixture.terminal);
      // The shell echoes the typed command, which carries `$?`, not a code.
      fixture.data(`% ${written}\r\nzsh: command not found: agent-farm\r\n`);
      await new Promise(resolve => setTimeout(resolve, 600));
      expect(seen).toEqual([]);
      fixture.data(`PANE_RELAUNCH_EXIT=${nonce}:127\r\n% `);
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(seen[0]?.reason).toBe('zsh: command not found: agent-farm');
      expect(stateOf(panel).initialCommand).toBe(OLD);
    });

    it('writes the exit line in each shell\'s own syntax, only where it is needed', () => {
      const { fixture } = attach({ initialCommand: NEW, agentSessionId: 'launch-1', customResumeStarted: true, pendingRelaunch: relaunch() });
      const resolution = (shellType: string) => ({ commandToRun: NEW, isCliCommand: true, customState: { shellType }, relaunch: relaunch() });
      // A local PTY shows its foreground process, except on Windows, which always needs the line.
      const local = access.bindRelaunch(fixture.terminal, resolution('zsh'), NEW);
      if (process.platform === 'win32') expect(local).toBe(`${NEW}; echo PANE_RELAUNCH_EXIT=${fixture.terminal.relaunchExitNonce}:$?`);
      else expect(local).toBe(NEW);
      fixture.terminal.isPtyHost = true;
      expect(access.bindRelaunch(fixture.terminal, resolution('cmd.exe'), NEW)).toBe(`${NEW} & echo PANE_RELAUNCH_EXIT=${fixture.terminal.relaunchExitNonce}:%ERRORLEVEL%`);
      expect(access.bindRelaunch(fixture.terminal, resolution('powershell.exe'), NEW)).toBe(`${NEW}; echo "PANE_RELAUNCH_EXIT=${fixture.terminal.relaunchExitNonce}:$LASTEXITCODE"`);
      expect(access.bindRelaunch(fixture.terminal, { ...resolution('zsh'), relaunch: undefined }, NEW)).toBe(NEW);
    });

    it('keeps resuming the new launch when Claude then reports the conversation it continues', async () => {
      const { panel, fixture } = attach({ initialCommand: NEW, agentSessionId: 'launch-1', customResumeStarted: true, pendingRelaunch: relaunch() });
      vi.spyOn(manager, 'hasLaunchCommandExited').mockResolvedValue(false);
      access.watchRelaunch(fixture.terminal);
      fixture.data('AGENT_FARM_SESSION_ID=launch-2\r\n');
      await vi.waitFor(() => expect(stateOf(panel).pendingRelaunch).toBeUndefined());
      // --switch-profile writes a new launch over the same Claude conversation, which the first launch also named.
      expect(await manager.recordConversationReport('lead', 'launch-1', 'resume')).toBe(true);
      expect(stateOf(panel)).toMatchObject({ agentSessionId: 'launch-2', conversationReport: { id: 'launch-1', source: 'resume' } });
      expect(manager.getLaunchSessionId('lead')).toBe('launch-2');
    });

    it('goes back to the old command and conversation when Agent Farm refuses the switch (D4-A)', async () => {
      const { panel, fixture } = attach({ initialCommand: NEW, agentFarmSnapshot: '/sessions/s/.agent-farm/snapshots/d2', agentSessionId: 'launch-1', customResumeStarted: true, pendingRelaunch: relaunch() });
      const seen = failures();
      vi.spyOn(manager, 'hasLaunchCommandExited').mockResolvedValue(false);
      const rerun = vi.spyOn(manager, 'relaunchInShell').mockResolvedValue();
      access.watchRelaunch(fixture.terminal);
      fixture.data(`${NEW} --resume "launch-1" --switch-profile\r\nerror: --switch-profile found no saved conversation for launch-1, so there is nothing to continue as tyler/sales. Start a new session instead: agent-farm run tyler/sales\r\n% `);
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(seen[0]).toMatchObject({ panelId: 'lead', relaunch: { initialCommand: NEW, rollback: { failed: 'Switch to Tyler sales' } }, reason: expect.stringMatching(/^--switch-profile found no saved conversation for launch-1/) });
      expect(stateOf(panel)).toMatchObject({ initialCommand: OLD, agentFarmSnapshot: '/sessions/s/.agent-farm/snapshots/d1', agentSessionId: 'launch-1' });
      expect(stateOf(panel).pendingRelaunch).toBeUndefined();
      await vi.waitFor(() => expect(rerun).toHaveBeenCalledWith('lead'), { timeout: 4_000 });
    });

    it('goes back when the restarted lead exits early without the ID line, saying what it printed last', async () => {
      const { panel, fixture } = attach({ initialCommand: NEW, agentSessionId: 'launch-1', customResumeStarted: true, pendingRelaunch: relaunch() });
      const seen = failures();
      vi.spyOn(manager, 'relaunchInShell').mockResolvedValue();
      const exited = vi.spyOn(manager, 'hasLaunchCommandExited').mockResolvedValue(false);
      access.watchRelaunch(fixture.terminal);
      fixture.data('Killed: 9\r\n');
      exited.mockResolvedValue(true);
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(seen[0]?.reason).toBe('Killed: 9');
      expect(stateOf(panel).initialCommand).toBe(OLD);
    });
  });
});
