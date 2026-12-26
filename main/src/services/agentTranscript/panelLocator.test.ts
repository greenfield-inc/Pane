import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatPanelState } from '../../../../shared/types/chatTab';
import type { ToolPanel } from '../../../../shared/types/panels';
import { databaseService } from '../database';
import { panelManager } from '../panelManager';
import { panelTranscriptLocator } from './panelLocator';

const at = (time: string) => `2026-09-27T${time}:00.000Z`;

function codexTab(id: string, paneId: string, openedAt: string, agentSessionId?: string): ToolPanel {
  return {
    id, sessionId: paneId, type: 'terminal', title: 'Codex',
    state: { isActive: false, customState: { agentType: 'codex', agentSessionId } },
    metadata: { createdAt: at(openedAt), lastActiveAt: at(openedAt), position: 0 },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('panelTranscriptLocator for Codex', () => {
  it('names the folder\'s other Codex tabs open since the tab opened, also those of a Pane archived since', () => {
    const mine = codexTab('mine', 'pane', '18:00');
    const panels = new Map<string, ToolPanel[]>([
      ['pane', [mine, codexTab('beside', 'pane', '18:30'), { ...codexTab('claude', 'pane', '18:31'), state: { isActive: false, customState: { agentType: 'claude' } } }]],
      ['archived-since', [codexTab('archived', 'archived-since', '17:50')]],
      ['archived-before', [codexTab('long gone', 'archived-before', '16:00')]],
    ]);
    vi.spyOn(databaseService, 'getPanesInWorktree').mockReturnValue([
      { id: 'pane', closedMs: null },
      { id: 'archived-since', closedMs: Date.parse(at('19:00')) },
      { id: 'archived-before', closedMs: Date.parse(at('17:00')) },
    ]);
    vi.spyOn(databaseService, 'getPanelsForSession').mockImplementation(id => panels.get(id) ?? []);
    vi.spyOn(panelManager, 'getPanel').mockReturnValue(mine);

    expect(panelTranscriptLocator(mine, '/repo', 'codex')).toEqual({
      agent: 'codex', cwd: '/repo', sessionId: undefined, notBeforeMs: Date.parse(at('18:00')),
      otherTabs: [
        { threadId: undefined, createdMs: Date.parse(at('18:30')), closedMs: undefined },
        { threadId: undefined, createdMs: Date.parse(at('17:50')), closedMs: Date.parse(at('19:00')) },
      ],
    });
  });

  it('leaves out tabs Agent Farm started, whose chats are in a folder of their own', () => {
    const mine = codexTab('mine', 'pane', '18:00');
    const withState = (id: string, type: 'terminal' | 'chat', customState: ToolPanel['state']['customState']): ToolPanel => ({ ...codexTab(id, 'pane', '18:30'), type, state: { isActive: false, customState } });
    const chat = (launch: ChatPanelState['launch']): ChatPanelState => ({ agent: 'codex', cwd: '/repo', launch, status: 'idle' });
    const panels = [
      mine,
      withState('farm', 'terminal', { agentType: 'codex', agentSessionId: 'launch-1', initialCommand: 'agent-farm run reviewer' }),
      withState('farm chat', 'chat', chat({ kind: 'profile', profile: 'reviewer' })),
      withState('own chat', 'chat', { ...chat({ kind: 'agent' }), acpSessionId: 'thread-2' }),
    ];
    vi.spyOn(databaseService, 'getPanesInWorktree').mockReturnValue([{ id: 'pane', closedMs: null }]);
    vi.spyOn(databaseService, 'getPanelsForSession').mockReturnValue(panels);
    vi.spyOn(panelManager, 'getPanel').mockReturnValue(mine);

    expect(panelTranscriptLocator(mine, '/repo', 'codex')?.otherTabs?.map(tab => tab.threadId)).toEqual(['thread-2']);
  });

  it('asks for no other tabs once Pane knows the chat\'s id', () => {
    const known = codexTab('mine', 'pane', '18:00', 'thread-1');
    const panes = vi.spyOn(databaseService, 'getPanesInWorktree').mockReturnValue([]);
    vi.spyOn(panelManager, 'getPanel').mockReturnValue(known);

    expect(panelTranscriptLocator(known, '/repo', 'codex')).toMatchObject({ sessionId: 'thread-1' });
    expect(panes).not.toHaveBeenCalled();
  });
});
