import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { AppServices } from '../ipc/types';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { registerPanelHandlers } from '../ipc/panels';
import { setPaneRuntime, type PaneRuntime } from '../core/runtime';
import { databaseService } from './database';
import { panelManager } from './panelManager';

function partial<Contract>(value: Partial<Contract>): Contract {
  // SAFETY: Each fixture supplies every member read by the tested code.
  return value as Contract;
}

// Two clients on one Pane: a client's own tab choice is remembered by the host
// as last used and moves nobody; a host-initiated activation goes out as a
// request (panel:activeChanged) that clients on that Pane follow.
describe('panel activation', () => {
  const send = vi.fn();
  let registry: PaneCommandRegistry;
  let sessionId: string;

  const activationRequests = () => send.mock.calls
    .filter(([channel]) => channel === 'panel:activeChanged')
    .map(([, payload]) => payload);
  const lastUsed = async () => {
    const active = await registry.invoke('panels:getActive', [sessionId]);
    // SAFETY: panels:getActive returns the session's active ToolPanel row, or null.
    return (active as { id: string } | null)?.id ?? null;
  };
  const tab = async (title: string) => (await panelManager.createPanel({ sessionId, type: 'logs', title, activate: false })).id;

  beforeEach(() => {
    setPaneRuntime(partial<PaneRuntime>({ eventSink: { send } }));
    registry = new PaneCommandRegistry();
    registerPanelHandlers(partial<IpcMain>({ handle: vi.fn() }), partial<AppServices>({}), registry);
    sessionId = `pane-${Math.random().toString(36).slice(2)}`;
    databaseService.createSession({
      id: sessionId, name: sessionId, initial_prompt: '', worktree_name: sessionId,
      worktree_path: '/tmp/pane-activation', project_id: null, tool_type: 'none',
    });
  });

  afterEach(() => send.mockReset());

  it('records a client tab click as last used without asking any client to move', async () => {
    const u = await tab('U');
    const v = await tab('V');
    send.mockReset();

    await expect(registry.invoke('panels:set-active', [sessionId, u])).resolves.toEqual({ success: true });
    await expect(registry.invoke('panels:set-active', [sessionId, v])).resolves.toEqual({ success: true });

    expect(await lastUsed()).toBe(v);
    expect(activationRequests()).toEqual([]);
  });

  it('switches cached tabs without loading the whole session or rewriting tab state', async () => {
    const u = await tab('U');
    const v = await tab('V');
    await panelManager.rememberActivePanel(sessionId, u);
    const lists = vi.spyOn(databaseService, 'getPanelsForSession');
    const updates = vi.spyOn(databaseService, 'updatePanel');
    try {
      await panelManager.rememberActivePanel(sessionId, v);
      expect(panelManager.getPanel(u)?.state.isActive).toBe(false);
      expect(panelManager.getPanel(v)?.state.isActive).toBe(true);
      expect(databaseService.getPanel(v)?.state.isActive).toBe(true);
      expect(updates).not.toHaveBeenCalled();
      expect(lists).not.toHaveBeenCalled();
    } finally {
      lists.mockRestore();
      updates.mockRestore();
    }
  });

  it('keeps the active tab through a late state save, another switch and a restart', async () => {
    const a = await tab('A');
    const b = await tab('B');
    const c = await tab('C');
    await panelManager.rememberActivePanel(sessionId, a);
    const late = { ...panelManager.getPanel(a)!.state };
    await panelManager.rememberActivePanel(sessionId, b);
    await panelManager.updatePanel(a, { state: late });
    await panelManager.rememberActivePanel(sessionId, c);

    expect([a, b, c].filter(id => panelManager.getPanel(id)?.state.isActive)).toEqual([c]);
    const startup = databaseService.getPanelsForStartup().filter(p => p.sessionId === sessionId && p.state.isActive);
    expect(startup.map(p => p.id)).toEqual([c]);
  });

  it('moves an inactive tab into the active slot of the destination Pane', async () => {
    const moved = await tab('Moved');
    const target = sessionId + '-target';
    databaseService.createSession({
      id: target, name: target, initial_prompt: '', worktree_name: target,
      worktree_path: '/tmp/pane-target', project_id: null, tool_type: 'none',
    });
    const previous = await panelManager.createPanel({ sessionId: target, type: 'logs', title: 'Previous' });
    await panelManager.movePanel(moved, sessionId, target);

    expect(panelManager.getPanel(moved)).toMatchObject({ sessionId: target, state: { isActive: true } });
    expect(panelManager.getPanel(previous.id)?.state.isActive).toBe(false);
    expect(databaseService.getActivePanelId(target)).toBe(moved);
  });

  it('asks clients on the Pane to show a host-activated tab', async () => {
    const u = await tab('U');
    send.mockReset();

    await panelManager.setActivePanel(sessionId, u);

    expect(await lastUsed()).toBe(u);
    expect(activationRequests()).toEqual([{ sessionId, panelId: u }]);
  });

  it('carries placement when the host opens a new tab that comes forward', async () => {
    const page = await panelManager.createPanel({
      sessionId, type: 'logs', title: 'Page', metadata: { openPlacement: 'split' }, announceActivation: true,
    });

    expect(await lastUsed()).toBe(page.id);
    expect(activationRequests()).toEqual([{ sessionId, panelId: page.id, placement: 'split' }]);
    expect(page.metadata.shownAt).toBeTruthy();
  });

  it('records when a tab was asked for beside the chat, before the request, and forgets it for a plain tab', async () => {
    const u = await tab('U');
    send.mockReset();

    await panelManager.setActivePanel(sessionId, u, 'split');
    expect(send.mock.calls.map(([channel]) => channel)).toEqual(['panel:updated', 'panel:activeChanged']);
    expect(databaseService.getPanel(u)?.metadata.shownAt).toBeTruthy();

    await panelManager.setActivePanel(sessionId, u, 'tab');
    expect(databaseService.getPanel(u)?.metadata.shownAt).toBeUndefined();
  });

  it('creates a client tab as last used without moving other clients', async () => {
    const created = await panelManager.createPanel({ sessionId, type: 'logs', title: 'Mine' });

    expect(await lastUsed()).toBe(created.id);
    expect(activationRequests()).toEqual([]);
  });

  it('moves the last-used tab off a closed tab without moving clients that show other tabs', async () => {
    const t = await tab('T');
    const u = await tab('U');
    await registry.invoke('panels:set-active', [sessionId, t]);
    send.mockReset();

    await panelManager.deletePanel(t);

    expect(await lastUsed()).toBe(u);
    expect(activationRequests()).toEqual([]);
  });

  it('makes a popup\'s tab an ordinary one when Pane starts again, however it ended', async () => {
    const popup = await panelManager.createPanel({ sessionId, type: 'browser', title: 'pay.example', initialState: { customState: { currentUrl: 'https://pay.example/', signInPopup: true } }, activate: false });
    vi.resetModules();
    const { panelManager: restarted } = await import('./panelManager');
    const { databaseService: saved } = await import('./database');
    expect(restarted.getPanel(popup.id)?.state.customState).toEqual({ currentUrl: 'https://pay.example/' });
    expect(saved.getPanel(popup.id)?.state.customState).toEqual({ currentUrl: 'https://pay.example/' });
  });

  it('forgets the page that opened a tab once the tab saves the page it loaded', async () => {
    const openedFrom = { url: 'https://example.com/account?id=7', policy: 'strict-origin-when-cross-origin', to: 'https://pay.example/' };
    const tab = await panelManager.createPanel({ sessionId, type: 'browser', title: 'pay.example', initialState: { customState: { currentUrl: 'https://pay.example/', openedFrom } }, activate: false });
    await registry.invoke('panels:update', [tab.id, { state: { customState: { currentUrl: 'https://pay.example/' } } }]);
    expect(databaseService.getPanel(tab.id)?.state.customState).toEqual({ currentUrl: 'https://pay.example/' });
  });
});
