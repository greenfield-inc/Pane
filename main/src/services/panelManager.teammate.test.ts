import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { AppServices } from '../ipc/types';
import type { TerminalPanelState, ToolPanel } from '../../../shared/types/panels';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { registerPanelHandlers } from '../ipc/panels';
import { setPaneRuntime, type PaneRuntime } from '../core/runtime';
import { databaseService } from './database';
import { panelManager } from './panelManager';

function partial<Contract>(value: Partial<Contract>): Contract {
  // SAFETY: Each fixture supplies every member read by the tested code.
  return value as Contract;
}

// A panel keeps who created it, so its processes start the same way after a
// respawn or restart, whoever's request is running then.
describe('the teammate who created a panel', () => {
  let registry: PaneCommandRegistry;
  let sessionId: string;

  beforeEach(() => {
    setPaneRuntime(partial<PaneRuntime>({ eventSink: { send: vi.fn() } }));
    registry = new PaneCommandRegistry();
    registerPanelHandlers(partial<IpcMain>({ handle: vi.fn() }), partial<AppServices>({}), registry);
    sessionId = `pane-${Math.random().toString(36).slice(2)}`;
    databaseService.createSession({
      id: sessionId, name: sessionId, initial_prompt: '', worktree_name: sessionId,
      worktree_path: '/tmp/pane-teammate', project_id: null, tool_type: 'none',
    });
  });

  async function create(teammate: string | null, metadata?: Partial<ToolPanel['metadata']>): Promise<ToolPanel> {
    const request = { sessionId, type: 'terminal' as const, title: 'Terminal', activate: false, metadata };
    const result = teammate
      ? await registry.invokeRemote('panels:create', [request], { teammate })
      : await registry.invoke('panels:create', [request]);
    // SAFETY: panels:create answers { success, data: ToolPanel }.
    return (result as { data: ToolPanel }).data;
  }

  it('is recorded on the panel and survives a later update and a reload', async () => {
    const panel = await create('bob@example.com', { teammate: undefined });
    await registry.invokeRemote('panels:update', [panel.id, { metadata: { ...panel.metadata, teammate: undefined } }], { teammate: 'bob@example.com' });

    expect(panelManager.getPanel(panel.id)?.metadata.teammate).toBe('bob@example.com');
    expect(databaseService.getPanel(panel.id)?.metadata?.teammate).toBe('bob@example.com');
  });

  // The OSC 7577 record has one writer: a state snapshot taken before a program
  // cleared its record, or before Pane used it, must not bring the command back.
  it('keeps the resume record of a terminal through other state saves, and removes it only when told', async () => {
    const panel = await create(null);
    // SAFETY: create() makes a terminal panel, whose custom state is TerminalPanelState.
    const saved = () => (databaseService.getPanel(panel.id)?.state.customState as TerminalPanelState | undefined)?.programResume;
    const record = { argv: ['pi', '--session', 'a.jsonl'], pid: 7, time: 1, user: 'me' };

    await panelManager.commitProgramResume(panel.id, record);
    await panelManager.updatePanel(panel.id, { state: { ...panel.state, customState: { cwd: '/elsewhere' } } });
    expect(saved()).toEqual(record);

    const stale = panelManager.getPanel(panel.id)?.state;
    await panelManager.commitProgramResume(panel.id, undefined);
    await panelManager.updatePanel(panel.id, { state: stale });
    expect(saved()).toBeUndefined();
    // SAFETY: create() makes a terminal panel, whose custom state is TerminalPanelState.
    expect((panelManager.getPanel(panel.id)?.state.customState as TerminalPanelState | undefined)?.programResume).toBeUndefined();
  });

});
