import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { AppServices } from './types';
import type { Session } from '../types/session';
import type { ToolPanel } from '../../../shared/types/panels';
import { PANE_CHAT_SESSION_ID } from '../../../shared/types/paneChat';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { panelManager } from '../services/panelManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import * as foreground from '../utils/foregroundProcess';
import * as processes from '../utils/processTree';
import { registerPanelHandlers } from './panels';

function partial<Contract>(value: Partial<Contract>): Contract {
  // SAFETY: Each fixture supplies every member read by the tested handlers.
  return value as Contract;
}
const panel = (id: string, sessionId: string): ToolPanel => ({
  id, sessionId, type: 'terminal', title: id, state: { isActive: false },
  metadata: { createdAt: '', lastActiveAt: '', position: 0 },
});

afterEach(() => vi.restoreAllMocks());

describe('panel status snapshot IPC', () => {
  it('includes background shells, stopped terminals, and hidden Pane Chat with current monitor states', async () => {
    vi.spyOn(panelManager, 'getPanelsForSession').mockImplementation(sessionId => sessionId === PANE_CHAT_SESSION_ID
      ? [panel('chat', sessionId)]
      : [panel('agent', sessionId), panel('shell', sessionId), panel('stopped', sessionId)]);
    vi.spyOn(terminalPanelManager, 'getAgentStatus').mockImplementation(panelId => {
      if (panelId === 'agent') return 'working';
      if (panelId === 'chat') return 'blocked';
      return undefined;
    });
    vi.spyOn(terminalPanelManager, 'isTerminalInitialized').mockImplementation(panelId => panelId !== 'stopped');
    const services = partial<AppServices>({
      sessionManager: partial<AppServices['sessionManager']>({
        getAllSessions: () => [partial<Session>({ id: 'background', archived: false })],
      }),
      databaseService: partial<AppServices['databaseService']>({ getVisibleMainSessionIds: () => new Map() }),
    });
    const registry = new PaneCommandRegistry();
    const handle = vi.fn();
    registerPanelHandlers(partial<IpcMain>({ handle }), services, registry);
    expect(handle).toHaveBeenCalledWith('panels:agent-statuses', expect.any(Function));
    await expect(registry.invoke('panels:agent-statuses')).resolves.toEqual({ success: true, data: [
      { panelId: 'agent', sessionId: 'background', state: 'working', reason: null },
      { panelId: 'shell', sessionId: 'background', state: 'unknown', reason: null },
      { panelId: 'stopped', sessionId: 'background', state: 'unknown', reason: null },
      { panelId: 'chat', sessionId: PANE_CHAT_SESSION_ID, state: 'blocked', reason: null },
    ] });
  });

  it('includes agents on main and in named Sessions before their next status change', async () => {
    vi.spyOn(panelManager, 'getPanelsForSession').mockImplementation(sessionId => sessionId === 'release-owner'
      ? [panel('release-agent', sessionId)]
      : sessionId === 'main' ? [panel('main-agent', sessionId)] : []);
    vi.spyOn(terminalPanelManager, 'getAgentStatus').mockReturnValue('blocked');
    const services = partial<AppServices>({
      sessionManager: partial<AppServices['sessionManager']>({ getAllSessions: () => [] }),
      databaseService: partial<AppServices['databaseService']>({ getVisibleMainSessionIds: () => new Map([[7, 'main']]) }),
      orchestrationSessionManager: partial<NonNullable<AppServices['orchestrationSessionManager']>>({ ownerPaneIds: () => ['release-owner'] }),
    });
    const registry = new PaneCommandRegistry();
    registerPanelHandlers(partial<IpcMain>({ handle: vi.fn() }), services, registry);
    await expect(registry.invoke('panels:agent-statuses')).resolves.toEqual({ success: true, data: [
      { panelId: 'main-agent', sessionId: 'main', state: 'blocked', reason: null },
      { panelId: 'release-agent', sessionId: 'release-owner', state: 'blocked', reason: null },
    ] });
  });
});

describe('interactive terminal close check', () => {
  const platform = process.platform;
  afterEach(() => { Object.defineProperty(process, 'platform', { value: platform }); });

  function terminal(os: NodeJS.Platform) {
    Object.defineProperty(process, 'platform', { value: os });
    vi.spyOn(panelManager, 'getPanel').mockReturnValue(panel('p', 's'));
    vi.spyOn(terminalPanelManager, 'isCommandLive').mockReturnValue(true);
    vi.spyOn(terminalPanelManager, 'getPanelPids').mockReturnValue([{ pid: 42, sessionId: 's', panelId: 'p' }]);
    const registry = new PaneCommandRegistry();
    registerPanelHandlers(partial<IpcMain>({ handle: vi.fn() }), partial<AppServices>({}), registry);
    return () => registry.invoke('terminal:close-check', 'p');
  }

  it('protects an agent still in the foreground while waiting for input', async () => {
    const check = terminal('linux');
    vi.spyOn(terminalPanelManager, 'getAgentStatus').mockReturnValue('idle');
    vi.spyOn(terminalPanelManager, 'getForegroundProcess').mockReturnValue({ name: 'codex', isShell: false });
    await expect(check()).resolves.toEqual({ state: 'running', names: ['codex'] });
  });

  it('ignores detached prompt helpers but finds background jobs when the login shell owns the foreground', async () => {
    const check = terminal('darwin');
    vi.spyOn(terminalPanelManager, 'getForegroundProcess').mockReturnValue({ name: '-zsh', isShell: true });
    const idle = `42 1 42 42 ttys002 /bin/zsh
      43 1 43 42 ttys002 gitstatusd
      47 1 46 42 ttys002 /bin/zsh
      44 42 44 44 ttys003 zsh`;
    const read = vi.spyOn(foreground, 'readTerminalProcesses').mockResolvedValue(foreground.terminalProcesses(idle, 42));
    await expect(check()).resolves.toEqual({ state: 'idle' });
    read.mockResolvedValue(foreground.terminalProcesses(`${idle}
      45 42 45 42 ttys002 /opt/dev tools/node
      48 1 49 42 ttys002 sleep
      50 42 50 -1 ?? ssh`, 42));
    await expect(check()).resolves.toEqual({ state: 'running', names: ['node', 'sleep', 'ssh'] });
  });

  it('recognizes a shell wrapper with its own foreground group and handles incomplete snapshots', async () => {
    const check = terminal('linux');
    const read = vi.spyOn(foreground, 'readTerminalProcesses')
      .mockResolvedValue(foreground.terminalProcesses('42 1 42 45 pts/1 bash\n45 42 45 45 pts/1 bash', 42));
    await expect(check()).resolves.toEqual({ state: 'running', names: ['bash'] });
    read.mockResolvedValue(foreground.terminalProcesses('42 1 42 -1 ? bash', 42));
    await expect(check()).resolves.toEqual({ state: 'unknown' });
    read.mockRejectedValue(new Error('ps timed out'));
    await expect(check()).resolves.toEqual({ state: 'unknown' });
    vi.mocked(terminalPanelManager.isCommandLive).mockReturnValue(false);
    await expect(check()).resolves.toEqual({ state: 'idle' });
  });

  it('asks if a command could have started after the snapshot', async () => {
    const check = terminal('linux');
    vi.spyOn(foreground, 'readTerminalProcesses').mockResolvedValue({ shell: 'bash', foreground: 42, jobs: [] });
    vi.spyOn(terminalPanelManager, 'getLastActivity').mockReturnValueOnce(new Date(100)).mockReturnValue(new Date(200));
    await expect(check()).resolves.toEqual({ state: 'unknown' });
  });

  it('distinguishes console hosts and Git Bash startup from Windows jobs, including nested shells', async () => {
    const check = terminal('win32');
    const shell = { pid: 42, parentPid: 1, uid: null, executable: 'pwsh.exe' };
    const child = { pid: 43, parentPid: 42, uid: null, executable: 'conhost.exe' };
    const read = vi.spyOn(processes, 'readProcessTable').mockResolvedValue([shell, child]);
    await expect(check()).resolves.toEqual({ state: 'idle' });
    read.mockResolvedValue([shell, { ...child, executable: 'pwsh.exe' }]);
    await expect(check()).resolves.toEqual({ state: 'running', names: ['pwsh.exe'] });
    const bash = [{ ...shell, executable: 'bash.exe' }, { ...child, executable: 'bash.exe' }];
    read.mockResolvedValue(bash);
    const snapshot = vi.spyOn(terminalPanelManager, 'getTerminalSnapshot')
      .mockReturnValue(partial({ isAlternateScreen: false, screenText: 'user@pc MINGW64 ~/work\n$ ' }));
    const line = vi.spyOn(terminalPanelManager, 'getCleanTerminalScrollback').mockResolvedValue(null);
    await expect(check()).resolves.toEqual({ state: 'unknown' });
    line.mockResolvedValue('  gpt-5.1-codex · ~/src/C#');
    await expect(check()).resolves.toEqual({ state: 'unknown' });
    line.mockResolvedValue('$ ');
    await expect(check()).resolves.toEqual({ state: 'idle' });
    line.mockResolvedValue('#');
    vi.spyOn(terminalPanelManager, 'waitForTerminalState').mockImplementationOnce(async () => {
      snapshot.mockReturnValue(partial({ isAlternateScreen: true, screenText: '  gpt-5.1-codex · ~/src/C\n#' }));
    });
    await expect(check()).resolves.toEqual({ state: 'unknown' });
    line.mockResolvedValue('$ ');
    snapshot.mockReturnValue(partial({ isAlternateScreen: true, screenText: 'Waiting for input\n$ ' }));
    await expect(check()).resolves.toEqual({ state: 'unknown' });
    read.mockResolvedValue([...bash, { pid: 44, parentPid: 43, uid: null, executable: 'C:\\Windows\\ssh.exe' }]);
    await expect(check()).resolves.toEqual({ state: 'running', names: ['ssh.exe'] });
    read.mockResolvedValue([{ ...shell, executable: 'wsl.exe' }]);
    await expect(check()).resolves.toEqual({ state: 'unknown' });
    read.mockResolvedValue([]);
    await expect(check()).resolves.toEqual({ state: 'unknown' });
  });
});

describe('panel deletion IPC', () => {
  it('awaits terminal teardown without saving a snapshot before deleting the row', async () => {
    vi.spyOn(panelManager, 'getPanel').mockReturnValue(panel('p', 's'));
    let release: () => void = () => undefined;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const destroy = vi.spyOn(terminalPanelManager, 'destroyTerminal').mockReturnValue(pending);
    const inspect = vi.spyOn(terminalPanelManager, 'getForegroundProcess');
    const remove = vi.spyOn(panelManager, 'deletePanel').mockResolvedValue();
    const registry = new PaneCommandRegistry();
    registerPanelHandlers(partial<IpcMain>({ handle: vi.fn() }), partial<AppServices>({}), registry);
    const deleting = registry.invoke('panels:delete', 'p');
    expect(destroy).toHaveBeenCalledWith('p', { saveState: false });
    expect(inspect).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    release();
    await expect(deleting).resolves.toEqual({ success: true });
    expect(remove).toHaveBeenCalledWith('p');
  });

  it("tells listeners the Pane's pause state may have changed when a tab closes in a Pane with paused tabs", async () => {
    const paused = { ...panel('paused', 'pane-1'), state: { isActive: false, customState: { paused: { at: '2026-11-04T12:00:00.000Z', by: 'manual' } } } };
    vi.spyOn(panelManager, 'getPanel').mockReturnValue(panel('running', 'pane-1'));
    vi.spyOn(panelManager, 'getPanelsForSession').mockReturnValue([paused, panel('running', 'pane-1')]);
    vi.spyOn(terminalPanelManager, 'destroyTerminal').mockResolvedValue();
    vi.spyOn(panelManager, 'deletePanel').mockResolvedValue();
    const changes: Array<{ paneIds: string[] }> = [];
    const listener = (change: { paneIds: string[] }) => changes.push(change);
    terminalPanelManager.on('pause-changed', listener);
    try {
      const registry = new PaneCommandRegistry();
      registerPanelHandlers(partial<IpcMain>({ handle: vi.fn() }), partial<AppServices>({}), registry);
      await expect(registry.invoke('panels:delete', 'running')).resolves.toEqual({ success: true });
      expect(changes).toEqual([expect.objectContaining({ paneIds: ['pane-1'] })]);
    } finally {
      terminalPanelManager.off('pause-changed', listener);
    }
  });
});
