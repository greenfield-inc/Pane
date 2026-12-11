import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { AppServices } from '../ipc/types';
import type { ToolPanel } from '../../../shared/types/panels';
import { commandOf, pausedMarkOf } from '../../../shared/types/panels';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { registerPanelHandlers } from '../ipc/panels';
import { registerRunpaneHandlers } from '../ipc/runpane';
import { resetPaneRuntimeForTests, setPaneRuntime, type PaneRuntime } from '../core/runtime';
import { panelManager as terminalsPanelManager } from '../test/setup';
import { inProcessEmulatorHost } from '../test/inProcessEmulatorHost';
import { ConfigManager } from './configManager';
import { databaseService } from './database';
import { panelManager } from './panelManager';
import { terminalPanelManager } from './terminalPanelManager';

function partial<Contract>(value: Partial<Contract>): Contract {
  // SAFETY: Each fixture supplies every member read by the tested code.
  return value as Contract;
}

// `runpane run` (package 1): the command is the tab's own process, and a finished one never runs
// again by itself. These run real shells, so a second run would show as a second line in the file.
describe('a tab that runs one command', () => {
  let registry: PaneCommandRegistry;
  let sessionId: string;
  let folder: string;

  beforeEach(() => {
    // A real Worker cannot load TypeScript sources, so the emulator runs in-process.
    const emulatorHost = inProcessEmulatorHost();
    Object.assign(terminalPanelManager, { emulatorHost: () => emulatorHost });
    // The terminal manager gets a stand-in here (vitest.config.ts); this file needs the real record.
    terminalsPanelManager.getPanel.mockImplementation(id => panelManager.getPanel(id));
    terminalsPanelManager.updatePanel.mockImplementation((id, updates) => panelManager.updatePanel(id, updates));
    terminalsPanelManager.commitPaused.mockImplementation((id, mark) => panelManager.commitPaused(id, mark));
    terminalsPanelManager.updateCommand.mockImplementation((id, change) => panelManager.updateCommand(id, change));
    const configManager = new ConfigManager();
    vi.spyOn(configManager, 'getUsePtyHost').mockReturnValue(false);
    setPaneRuntime(partial<PaneRuntime>({
      eventSink: { send: vi.fn() },
      getConfigManager: () => configManager,
      getPtyHostRuntime: () => null,
    }));
    registry = new PaneCommandRegistry();
    const ipcMain = partial<IpcMain>({ handle: vi.fn() });
    const services = partial<AppServices>({
      configManager,
      databaseService,
      sessionManager: partial<AppServices['sessionManager']>({
        getProjectContext: () => null,
        getAllSessions: () => [],
        getSession: id => id === sessionId ? partial({ id, name: 'Pane', worktreePath: folder }) : undefined,
      }),
    });
    registerPanelHandlers(ipcMain, services, registry);
    registerRunpaneHandlers(ipcMain, services, registry);
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-command-tab-'));
    sessionId = `pane-${Math.random().toString(36).slice(2)}`;
    databaseService.createSession({
      id: sessionId, name: sessionId, initial_prompt: '', worktree_name: sessionId,
      worktree_path: folder, project_id: null, tool_type: 'none',
    });
  });

  afterEach(async () => {
    for (const panelId of terminalPanelManager.getActiveTerminals()) await terminalPanelManager.destroyTerminal(panelId);
    resetPaneRuntimeForTests();
    for (const method of [terminalsPanelManager.getPanel, terminalsPanelManager.updatePanel, terminalsPanelManager.commitPaused, terminalsPanelManager.updateCommand]) method.mockReset();
    // Windows holds a stopped command's working folder until its last process is gone.
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function run(line: string): Promise<ToolPanel> {
    const panel = await panelManager.createPanel({ sessionId, type: 'terminal', title: line, activate: false, initialState: { command: { line } } });
    await terminalPanelManager.startCommand(panel.id, folder);
    return panel;
  }

  const saved = (panel: ToolPanel) => {
    const row = databaseService.getPanel(panel.id);
    return row ? commandOf(row) : undefined;
  };
  const finished = (panel: ToolPanel) => vi.waitFor(() => {
    expect(saved(panel)?.finishedAt).toBeDefined();
    return saved(panel);
  }, { timeout: 60_000, interval: 50 });
  const runs = () => fs.readFileSync(path.join(folder, 'runs.txt'), 'utf8').trim().split(/\s+/);

  it('records the command\'s own exit status and keeps its output', async () => {
    const panel = await run('echo hi; exit 3');
    expect(await finished(panel)).toMatchObject({ line: 'echo hi; exit 3', outcome: 'exited', exitCode: 3 });
    const output = await registry.invoke('terminal:getScrollbackClean', [panel.id, 200]);
    expect(output).toMatchObject({ success: true, data: { content: expect.stringMatching(/^hi\s*$/) } });
  }, 90_000);

  it('keeps columns and long lines in the output of a finished command', async () => {
    const long = 'x'.repeat(200);
    const panel = await run(`printf 'name\\tsize\\n'; echo ${long}; printf 'one'; printf '\\rtwo\\n'`);
    await finished(panel);
    const { data } = decodeBoundary(await registry.invoke('terminal:getScrollbackClean', [panel.id, 200]), boundary.object({ data: boundary.object({ content: boundary.string }) }));
    expect(data.content.trimEnd().split('\n')).toEqual(['name    size', long, 'two']);
  }, 90_000);

  it('never runs again when a client opens, shows or restores the tab', async () => {
    const panel = await run('echo ran>> runs.txt');
    await finished(panel);
    // What a desktop, web client or phone does each time it shows a terminal tab.
    expect(await registry.invoke('panels:checkInitialized', [panel.id])).toBe(true);
    await registry.invoke('panels:initialize', [panel.id, { sessionId, cols: 90, rows: 30 }]);
    // What a restored Pane, an update and a recovered terminal host do.
    const reloaded = panelManager.getPanel(panel.id)!;
    await terminalPanelManager.initializeTerminal(reloaded, folder);
    await terminalPanelManager.respawnAll();
    // A client saving a copy of the tab from before the command ran.
    await registry.invoke('panels:update', [panel.id, { state: { isActive: true, customState: { command: { line: 'echo ran>> runs.txt' } } } }]);
    await terminalPanelManager.initializeTerminal(panelManager.getPanel(panel.id)!, folder);

    expect(terminalPanelManager.isTerminalInitialized(panel.id)).toBe(false);
    expect(runs()).toEqual(['ran']);
    expect(saved(panel)).toMatchObject({ outcome: 'exited', exitCode: 0 });
  }, 90_000);

  it('runs again only when told to', async () => {
    const panel = await run('echo ran>> runs.txt');
    await finished(panel);
    await terminalPanelManager.startCommand(panel.id, folder);
    await finished(panel);
    expect(runs()).toEqual(['ran', 'ran']);
  }, 90_000);

  it('reports a command that was still running when Pane went away as unknown, and does not start it', async () => {
    const line = 'echo ran>> runs.txt';
    const panel = await panelManager.createPanel({ sessionId, type: 'terminal', title: line, activate: false, initialState: { command: { line } } });
    await panelManager.updateCommand(panel.id, () => ({ line, startedAt: '2026-12-10T10:00:00.000Z' }));

    await registry.invoke('panels:initialize', [panel.id, { sessionId }]);

    expect(saved(panel)).toMatchObject({ outcome: 'unknown', startedAt: '2026-12-10T10:00:00.000Z' });
    expect(fs.existsSync(path.join(folder, 'runs.txt'))).toBe(false);
  }, 90_000);

  it('answers runpane with the result, and refuses to resume a finished command', async () => {
    const started = await registry.invoke('runpane:panels:run', [{ paneId: sessionId, command: 'echo hi; exit 3', source: 'agent' }]);
    expect(started).toMatchObject({ ok: true, paneId: sessionId, title: 'echo hi; exit 3', command: { line: 'echo hi; exit 3' } });
    const { panelId } = decodeBoundary(started, boundary.object({ panelId: boundary.string }));
    const exited = { state: 'exited', exitCode: 3 };
    expect(await registry.invoke('runpane:panels:wait', [{ panelId, condition: 'exit', timeoutMs: 60_000 }]))
      .toMatchObject({ ok: true, matched: true, command: exited, screen: { text: expect.stringMatching(/^hi\s*$/) } });
    expect(await registry.invoke('runpane:panels:output', [{ panelId, limit: 200 }]))
      .toMatchObject({ outputs: [{ data: expect.stringMatching(/^hi\s*$/) }], hasMore: false });
    expect(await registry.invoke('runpane:panels:list', [{ paneId: sessionId }])).toMatchObject({ panels: [{ panelId, running: false, command: exited }] });
    // A finished command is not resumed, so nothing that restarts stopped tabs can repeat it.
    await expect(registry.invoke('runpane:panels:resume', [{ panelId }])).rejects.toMatchObject({ code: 'ERR_RUNPANE_COMMAND_NOT_RESUMABLE' });
  }, 90_000);

  it('answers a wait that runs out while the command keeps running', async () => {
    const started = await registry.invoke('runpane:panels:run', [{ paneId: sessionId, command: 'sleep 600' }]);
    const { panelId } = decodeBoundary(started, boundary.object({ panelId: boundary.string }));
    expect(await registry.invoke('runpane:panels:wait', [{ panelId, condition: 'exit', timeoutMs: 100 }]))
      .toMatchObject({ ok: false, matched: false, timedOut: true, command: { state: 'running' } });
    expect(terminalPanelManager.isCommandLive(panelId)).toBe(true);
  }, 90_000);

  it('says the command was stopped when its tab is paused, and leaves nothing to resume', async () => {
    const panel = await run('echo ran>> runs.txt; sleep 600');
    await vi.waitFor(() => expect(runs()).toEqual(['ran']), { timeout: 60_000 });

    await terminalPanelManager.pausePanels([panel.id], { at: '2026-12-10T10:00:00.000Z', by: 'manual' });
    expect(saved(panel)).toMatchObject({ outcome: 'stopped', stoppedBy: 'pause' });
    expect(pausedMarkOf(databaseService.getPanel(panel.id)!)).toBeUndefined();

    await terminalPanelManager.initializeTerminal(panelManager.getPanel(panel.id)!, folder);
    expect(runs()).toEqual(['ran']);
  }, 120_000);
});
