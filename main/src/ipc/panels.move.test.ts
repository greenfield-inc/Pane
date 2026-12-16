import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { AppServices } from './types';
import type { SessionPanelLayout, ToolPanel } from '../../../shared/types/panels';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { panelManager } from '../services/panelManager';
import { databaseService } from '../services/database';
import { resetPaneRuntimeForTests, setPaneRuntime, type PaneRuntime } from '../core/runtime';
import { registerPanelHandlers } from './panels';

const events = { send: vi.fn() };

function partial<Contract>(value: Partial<Contract>): Contract {
  // SAFETY: Each fixture supplies every member read by the tested handlers.
  return value as Contract;
}

/** A Pane's tabs in the order given, and its stored layout; returns the registry and what was written. */
function paneWith(tabs: Record<string, string[]>, layout: SessionPanelLayout | null = null) {
  const panels: ToolPanel[] = Object.entries(tabs).flatMap(([sessionId, ids]) => ids.map((id, position): ToolPanel => ({
    id, sessionId, type: 'terminal', title: id, state: { isActive: false },
    metadata: { createdAt: '', lastActiveAt: '', position, openedBy: { source: 'user' } },
  })));
  vi.spyOn(panelManager, 'getPanel').mockImplementation(id => panels.find(panel => panel.id === id));
  vi.spyOn(panelManager, 'getPanelsForSession').mockImplementation(sessionId => panels.filter(panel => panel.sessionId === sessionId));
  const updatePanel = vi.spyOn(panelManager, 'updatePanel').mockResolvedValue(undefined);
  let stored = layout ? JSON.stringify(layout) : null;
  vi.spyOn(databaseService, 'getSessionPanelLayout').mockImplementation(() => stored);
  vi.spyOn(databaseService, 'getPanelsForSession').mockImplementation(sessionId => panels.filter(panel => panel.sessionId === sessionId));
  vi.spyOn(databaseService, 'setSessionPanelLayout').mockImplementation((_sessionId, json) => { stored = json; });
  setPaneRuntime(partial<PaneRuntime>({ eventSink: events }));
  const registry = new PaneCommandRegistry();
  registerPanelHandlers(partial<IpcMain>({ handle: vi.fn() }), partial<AppServices>({}), registry);
  return { registry, updatePanel, layout: (): SessionPanelLayout | null => (stored ? JSON.parse(stored) : null) };
}

afterEach(() => {
  vi.restoreAllMocks();
  events.send.mockReset();
  resetPaneRuntimeForTests();
});

describe('panels:move', () => {
  it('gives the moved tabs their new positions, keeps the rest of each tab, and tells every screen', async () => {
    const { registry, updatePanel } = paneWith({ pane: ['a', 'b', 'c'] });
    await expect(registry.invoke('panels:move', [{ panelId: 'c', anchorId: 'b', side: 'before' }])).resolves.toEqual({ success: true });
    expect(updatePanel.mock.calls).toEqual([
      ['b', { metadata: { createdAt: '', lastActiveAt: '', position: 2, openedBy: { source: 'user' } } }],
      ['c', { metadata: { createdAt: '', lastActiveAt: '', position: 1, openedBy: { source: 'user' } } }],
    ]);
    expect(events.send).toHaveBeenCalledWith('panel:moved', { sessionId: 'pane', panelId: 'c', anchorId: 'b', side: 'before' });
  });

  it('moves the tab in the stored layout too, so a desktop that opens the Pane later shows the same order', async () => {
    const stored: SessionPanelLayout = { version: 1, root: { type: 'group', id: 'g', panelIds: ['a', 'b', 'c'], activePanelId: 'a' }, focusedGroupId: 'g' };
    const { registry, layout } = paneWith({ pane: ['a', 'b', 'c'] }, stored);
    await registry.invoke('panels:move', [{ panelId: 'a', anchorId: 'b', side: 'after' }]);
    expect(layout()).toEqual({ ...stored, root: { ...stored.root, panelIds: ['b', 'a', 'c'] } });
    expect(events.send).toHaveBeenCalledWith('panel:layoutChanged', { sessionId: 'pane' });
  });

  it('refuses a tab beside one from another Pane, and changes nothing', async () => {
    const { registry, updatePanel } = paneWith({ pane: ['a', 'b'], other: ['x'] });
    const answer = await registry.invoke('panels:move', [{ panelId: 'a', anchorId: 'x', side: 'after' }]);
    expect(answer).toMatchObject({ success: false, error: expect.stringContaining('The tab was not moved') });
    expect(updatePanel).not.toHaveBeenCalled();
    expect(events.send).not.toHaveBeenCalled();
  });

  it('refuses a tab that is closed, and a request that is not a move', async () => {
    const { registry, updatePanel } = paneWith({ pane: ['a', 'b'] });
    expect(await registry.invoke('panels:move', [{ panelId: 'gone', anchorId: 'a', side: 'after' }])).toMatchObject({ success: false, error: expect.stringContaining('The tab was not moved') });
    expect(await registry.invoke('panels:move', [{ panelId: 'a', anchorId: 'b', side: 'sideways' }])).toMatchObject({ success: false });
    expect(updatePanel).not.toHaveBeenCalled();
  });
});
