import Database from 'better-sqlite3-multiple-ciphers';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPaneRuntime, type PaneRuntime } from '../core/runtime';
import type { ToolPanel } from '../../../shared/types/panels';
import { databaseService } from './database';
import { panelManager } from './panelManager';

function partial<Contract>(value: Partial<Contract>): Contract {
  // SAFETY: Each fixture supplies every member read by the tested code.
  return value as Contract;
}

describe('a Pane\'s tab list kept in memory', () => {
  let paneId: string;
  let created = 0;

  const pane = () => {
    const id = `lists-${created += 1}-${Math.random().toString(36).slice(2)}`;
    databaseService.createSession({ id, name: id, initial_prompt: '', worktree_name: id, worktree_path: '/tmp/lists', project_id: null, tool_type: 'none' });
    return id;
  };
  const terminal = (title: string, activate = false) => panelManager.createPanel({ sessionId: paneId, type: 'terminal', title, activate });
  /** Lists twice, so what a change must not leave behind is in memory. */
  const keep = (id = paneId) => { panelManager.getPanelsForSession(id); return panelManager.getPanelsForSession(id); };
  const saved = (panels: ToolPanel[]) => panels.map(({ progress: _live, ...panel }) => panel);
  /** The list matches the rows, whatever was in memory. */
  const expectCurrent = (id = paneId) => expect(saved(panelManager.getPanelsForSession(id))).toEqual(databaseService.getPanelsForSession(id));

  beforeEach(() => {
    setPaneRuntime(partial<PaneRuntime>({ eventSink: { send: vi.fn() }, getWebviewContextMap: () => new Map() }));
    paneId = pane();
  });
  afterEach(() => vi.restoreAllMocks());

  it('reads the tabs once, then answers from memory in a new array each time', async () => {
    const first = await terminal('One');
    const second = await terminal('Two');
    panelManager.getPanelsForSession(paneId);
    const reads = vi.spyOn(databaseService, 'getPanelsForSession');
    const listed = panelManager.getPanelsForSession(paneId);
    expect(listed.map(panel => panel.id)).toEqual([first.id, second.id]);
    listed.pop();
    expect(panelManager.getPanelsForSession(paneId).map(panel => panel.id)).toEqual([first.id, second.id]);
    expect(reads).not.toHaveBeenCalled();
  });

  it('is current after every kind of change', async () => {
    const mark = { at: '2026-12-01T00:00:00.000Z', by: 'manual' as const };
    const one = await terminal('One');
    keep();
    const two = await terminal('Two', true);
    expect(panelManager.getPanelsForSession(paneId).map(panel => [panel.title, panel.state.isActive])).toEqual([['One', false], ['Two', true]]);

    await panelManager.updatePanel(one.id, { title: 'Renamed', state: { ...one.state, customState: { cwd: '/tmp/new' } } });
    expect(panelManager.getPanelsForSession(paneId)[0]).toMatchObject({ title: 'Renamed', state: { customState: { cwd: '/tmp/new' } } });
    expectCurrent();

    keep();
    await panelManager.rememberActivePanel(paneId, one.id);
    expect(panelManager.getPanelsForSession(paneId).map(panel => panel.state.isActive)).toEqual([true, false]);
    expectCurrent();

    keep();
    await panelManager.commitPaused(one.id, mark);
    expect(panelManager.getPanelsForSession(paneId)[0].state.customState).toMatchObject({ paused: mark });
    expectCurrent();
    await panelManager.commitPaused(one.id, undefined);
    expect(panelManager.getPanelsForSession(paneId)[0].state.customState).not.toHaveProperty('paused');
    expectCurrent();

    keep();
    await panelManager.deletePanel(two.id);
    expect(panelManager.getPanelsForSession(paneId).map(panel => panel.id)).toEqual([one.id]);
    await panelManager.deletePanel(one.id);
    expect(panelManager.getPanelsForSession(paneId)).toEqual([]);
  });

  it('is current for a chat tab after its state is saved', async () => {
    const chat = { agent: 'claude' as const, launch: { kind: 'agent' as const }, cwd: '/tmp', status: 'idle' as const };
    const panel = await panelManager.createPanel({ sessionId: paneId, type: 'chat', title: 'Chat', initialState: { customState: chat } });
    keep();
    panelManager.commitChatTab(panel.id, { ...chat, status: 'stopped' });
    expect(panelManager.getPanelsForSession(paneId)[0].state.customState).toMatchObject({ status: 'stopped' });
    expectCurrent();
  });

  it('is current in both Panes after a tab moves', async () => {
    const moved = await terminal('Moved');
    await terminal('Stays');
    const target = pane();
    await panelManager.createPanel({ sessionId: target, type: 'logs', title: 'There' });
    keep();
    keep(target);
    await panelManager.movePanel(moved.id, paneId, target);
    expect(panelManager.getPanelsForSession(paneId).map(panel => panel.title)).toEqual(['Stays']);
    expect(panelManager.getPanelsForSession(target).map(panel => panel.title).sort()).toEqual(['Moved', 'There']);
    expectCurrent();
    expectCurrent(target);
  });

  it('shows the last saved state after a write is refused', async () => {
    const panel = await terminal('Kept');
    keep();
    vi.spyOn(databaseService, 'updatePanel').mockReturnValueOnce(false);
    await panelManager.updatePanel(panel.id, { title: 'Refused' });
    expect(panelManager.getPanelsForSession(paneId)[0].title).toBe('Kept');
    expectCurrent();
  });

  it('keeps a running tab\'s progress through reads from memory and from the database', async () => {
    const panel = await terminal('Working');
    panelManager.setProgress(panel.id, 'Building');
    panelManager.forgetPanelList(paneId);
    expect(keep()[0].progress).toBe('Building');
    panelManager.setProgress(panel.id, 'Testing');
    expect(panelManager.getPanelsForSession(paneId)[0].progress).toBe('Testing');
  });

  it('sees what another Pane process on this data directory wrote', async () => {
    const panel = await terminal('Before');
    keep();
    const other = new Database(path.join(process.env.PANE_DIR ?? '', 'sessions.db'));
    try {
      other.prepare('UPDATE tool_panels SET title = ? WHERE id = ?').run('After', panel.id);
    } finally {
      other.close();
    }
    expect(panelManager.getPanelsForSession(paneId).map(tab => tab.title)).toEqual(['After']);
  });

  it('never keeps an archived Pane\'s tabs, whoever reads them', async () => {
    const id = pane();
    databaseService.createPanel({ id: `${id}-tab`, sessionId: id, type: 'terminal', title: 'Shelved' });
    databaseService.archiveSession(id);
    const single = vi.spyOn(databaseService, 'getPanel');
    const lists = vi.spyOn(databaseService, 'getPanelsForSession');

    expect(keep(id).map(panel => panel.title)).toEqual(['Shelved']);
    expect(lists).toHaveBeenCalledTimes(2);
    expect(panelManager.getPanels([`${id}-tab`], true).get(`${id}-tab`)?.title).toBe('Shelved');
    expect(panelManager.getPanel(`${id}-tab`)?.title).toBe('Shelved');
    expect(panelManager.getPanel(`${id}-tab`)?.title).toBe('Shelved');
    // Each lookup had to read the row: nothing above left the tab in memory.
    expect(single).toHaveBeenCalledTimes(2);
  });

  it('lists an open Pane\'s tabs from the database again once it is archived or deleted', async () => {
    await terminal('Open');
    keep();
    await panelManager.cleanupSessionPanelsInMemory(paneId);
    const lists = vi.spyOn(databaseService, 'getPanelsForSession');
    expect(keep().map(panel => panel.title)).toEqual(['Open']);
    expect(lists).toHaveBeenCalledTimes(2);

    const deleted = pane();
    await panelManager.createPanel({ sessionId: deleted, type: 'logs', title: 'Logs' });
    keep(deleted);
    await panelManager.cleanupSessionPanels(deleted);
    expect(panelManager.getPanelsForSession(deleted)).toEqual([]);
  });

  it('reads many tabs at once, leaves out missing ones, and keeps them only when asked', async () => {
    const kept = await terminal('In memory');
    databaseService.createPanel({ id: `${paneId}-cold`, sessionId: paneId, type: 'terminal', title: 'Cold' });
    const single = vi.spyOn(databaseService, 'getPanel');
    const ids = [kept.id, `${paneId}-cold`, 'no-such-tab'];
    expect([...panelManager.getPanels(ids)].map(([, panel]) => panel.title)).toEqual(['In memory', 'Cold']);
    panelManager.getPanel(`${paneId}-cold`);
    expect(single).toHaveBeenCalledTimes(1);

    databaseService.createPanel({ id: `${paneId}-warm`, sessionId: paneId, type: 'terminal', title: 'Warm' });
    panelManager.getPanels([`${paneId}-warm`], true);
    expect(panelManager.getPanel(`${paneId}-warm`)?.title).toBe('Warm');
    expect(single).toHaveBeenCalledTimes(1);
    expect(panelManager.getPanels([])).toEqual(new Map());
  });
});
