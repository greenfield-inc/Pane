import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { AppServices } from '../ipc/types';
import type { ToolPanel } from '../../../shared/types/panels';
import { commandOf, pausedMarkOf } from '../../../shared/types/panels';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { readableResult } from '../daemon/accessLevel';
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
    // Waits for the commands to be gone: Windows can't remove a folder a live process works in.
    await terminalPanelManager.terminateSessionTerminals(sessionId);
    resetPaneRuntimeForTests();
    for (const method of [terminalsPanelManager.getPanel, terminalsPanelManager.updatePanel, terminalsPanelManager.commitPaused, terminalsPanelManager.updateCommand]) method.mockReset();
    fs.rmSync(folder, { recursive: true, force: true });
  }, 30_000);

  async function run(line: string): Promise<ToolPanel> {
    const panel = await panelManager.createPanel({ sessionId, type: 'terminal', title: line, activate: false, initialState: { command: { line } } });
    await terminalPanelManager.startCommand(panel.id, undefined, folder);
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

  it('runs again once for each time the person asks, however often the request arrives', async () => {
    const panel = await run('echo ran>> runs.txt');
    const first = await finished(panel);
    const runAgain = () => registry.invoke('runpane:panels:run-again', [{ panelId: panel.id, startedAt: first?.startedAt ?? null }]);

    await runAgain();
    await vi.waitFor(() => expect(saved(panel)).toMatchObject({ finishedAt: expect.any(String), startedAt: expect.not.stringMatching(first!.startedAt!) }), { timeout: 60_000 });
    // The same request a second time, as a client resends one whose answer it lost.
    await expect(runAgain()).rejects.toMatchObject({ code: 'ERR_COMMAND_RUN_AGAIN' });
    expect(runs()).toEqual(['ran', 'ran']);
  }, 90_000);

  it('keeps each run\'s result and output apart', async () => {
    const panel = await run('echo ran>> runs.txt; echo run-$(wc -l < runs.txt | tr -d " ")');
    const first = await finished(panel);
    await registry.invoke('runpane:panels:run-again', [{ panelId: panel.id, startedAt: first?.startedAt ?? null }]);
    const wait = (startedAt?: string) => registry.invoke('runpane:panels:wait', [{ panelId: panel.id, condition: 'exit', timeoutMs: 60_000, outputLimit: 200, startedAt }]);

    expect(await wait()).toMatchObject({ command: { state: 'exited', exitCode: 0 }, output: { text: expect.stringMatching(/^run-2\s*$/), hasMore: false } });
    // Whoever waited for the first run is told its result is gone, never given the second run's.
    const late = await wait(first?.startedAt);
    expect(late).toMatchObject({ command: { state: 'unknown', startedAt: first?.startedAt } });
    expect(late).not.toHaveProperty('output.text');
  }, 90_000);

  it('refuses a teammate who asks to run the owner\'s command again', async () => {
    const panel = await run('echo ran>> runs.txt');
    const first = await finished(panel);
    const asTeammate = registry.invokeRemote('runpane:panels:run-again', [{ panelId: panel.id, startedAt: first?.startedAt ?? null }], { teammate: 'teammate@example.com' });
    await expect(asTeammate).rejects.toMatchObject({ code: 'SECRET_OWNER_REQUIRED' });
    expect(runs()).toEqual(['ran']);
  }, 90_000);

  it('shows a read-only viewer how the command stands, never its line', async () => {
    const started = await registry.invoke('runpane:panels:run', [{ paneId: sessionId, command: 'TOKEN=a/hunter2 true' }]);
    const { panelId } = decodeBoundary(started, boundary.object({ panelId: boundary.string }));
    const wait = { panelId, condition: 'exit', timeoutMs: 60_000 };
    await registry.invoke('runpane:panels:wait', [wait]);
    const seen = await Promise.all([
      ['runpane:panels:wait', wait], ['runpane:panels:list', { paneId: sessionId }], ['runpane:panels:screen', { panelId }], ['panels:list', sessionId],
    ].map(async ([channel, arg]) => readableResult(String(channel), decodeBoundary(JSON.parse(JSON.stringify(await registry.invoke(String(channel), [arg]))), boundary.json))));
    expect(JSON.stringify(seen)).not.toContain('hunter2');
    expect(seen[1]).toMatchObject({ panels: [{ title: 'Command', command: { state: 'exited', exitCode: 0 } }] });
  }, 90_000);

  it('keeps what the command printed while Pane was too busy to read', async () => {
    const panel = await run('echo early; sleep 1; echo late; exit 7');
    // Pane's process stands still until after the command has ended.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3_000);
    const result = await registry.invoke('runpane:panels:wait', [{ panelId: panel.id, condition: 'exit', timeoutMs: 60_000, outputLimit: 200 }]);
    expect(result).toMatchObject({ command: { state: 'exited', exitCode: 7 }, output: { text: expect.stringMatching(/early\s+late/) } });
  }, 90_000);

  it('says when the command printed more than Pane keeps', async () => {
    const panel = await run('seq 1 3000');
    await finished(panel);
    const result = await registry.invoke('runpane:panels:wait', [{ panelId: panel.id, condition: 'exit', timeoutMs: 60_000, outputLimit: 5000 }]);
    const { output } = decodeBoundary(result, boundary.object({ output: boundary.object({ text: boundary.string, hasMore: boundary.boolean }) }));
    expect(output.text.trimEnd().split('\n').at(-1)).toBe('3000');
    expect(output.text).not.toMatch(/^1$/m);
    expect(output.hasMore).toBe(true);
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
    expect(started).toMatchObject({ ok: true, paneId: sessionId, title: 'echo', command: { startedAt: expect.any(String) } });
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

  it('counts as running until it ends, even when the shell starts no program of its own', async () => {
    const panel = await run('sleep 3');
    expect(await terminalPanelManager.countRunning()).toEqual({ agents: 0, programs: 1 });
    await finished(panel);
    await vi.waitFor(async () => expect(await terminalPanelManager.countRunning()).toEqual({ agents: 0, programs: 0 }));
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

  // Git Bash has no Unix signals to trap; Windows is checked by hand.
  it.skipIf(process.platform === 'win32')('keeps what the command prints while it stops, also when the Pane\'s tabs are listed meanwhile', async () => {
    const panel = await run(`trap 'echo cleaned up; exit 0' INT; echo ready; while :; do sleep 0.1; done`);
    await vi.waitFor(async () => expect(await terminalPanelManager.getCleanTerminalScrollback(panel.id, 10)).toContain('ready'), { timeout: 60_000 });
    const listing = setInterval(() => panelManager.getPanelsForSession(sessionId), 1);
    try {
      await terminalPanelManager.pausePanels([panel.id], { at: '2026-12-10T10:00:00.000Z', by: 'manual' });
    } finally {
      clearInterval(listing);
    }
    expect(await terminalPanelManager.getCleanTerminalScrollback(panel.id, 10)).toMatch(/ready[^]*cleaned up/);
  }, 120_000);

  it.skipIf(process.platform === 'win32')('ends the programs the command left in the background when its tab is stopped', async () => {
    fs.writeFileSync(path.join(folder, 'worker.js'), "process.on('SIGHUP', () => {}); process.on('SIGINT', () => {}); require('fs').writeFileSync('worker.pid', String(process.pid)); setInterval(() => {}, 1000);");
    const panel = await run(`'${process.execPath}' worker.js & sleep 600`);
    const pid = await vi.waitFor(() => Number(fs.readFileSync(path.join(folder, 'worker.pid'), 'utf8') || Number.NaN) || Promise.reject(new Error('not started')), { timeout: 60_000 });
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    expect(alive()).toBe(true);

    await terminalPanelManager.pausePanels([panel.id], { at: '2026-12-10T10:00:00.000Z', by: 'manual' });

    expect(saved(panel)).toMatchObject({ outcome: 'stopped', stoppedBy: 'pause' });
    expect(alive()).toBe(false);
  }, 120_000);

  it.skipIf(process.platform === 'win32')('counts as running until the command ends, also while its own shell is in front', async () => {
    const panel = await run('while :; do :; done');
    await vi.waitFor(() => expect(terminalPanelManager.getForegroundProcess(panel.id)).toBeDefined(), { timeout: 60_000 });
    expect(terminalPanelManager.getForegroundProcess(panel.id)).toMatchObject({ isShell: false });
  }, 90_000);
});
