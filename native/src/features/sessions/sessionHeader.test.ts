import { describe, expect, it } from 'vitest';

import type { OrchestrationPaneOverview } from '@shared/types/orchestrationSession';
import type { ToolPanel } from '@shared/types/panels';

import { sessionMenuRows, switcherTabs } from './sessionHeader';

describe('the ••• menu', () => {
  const panel = (id: string, type: ToolPanel['type']): ToolPanel => ({ id, sessionId: 'ws', type, title: id, state: { isActive: false }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } });
  const pane = (paneId: string, extra: Partial<OrchestrationPaneOverview> = {}): OrchestrationPaneOverview => ({ paneId, name: paneId, archived: false, missing: false, panels: [], ...extra });

  it('holds every other tab, the Panes and the actions', () => {
    const rows = sessionMenuRows({
      tabs: [panel('session-overview:s1', 'dashboard'), panel('shell', 'terminal'), panel('page', 'browser')],
      panes: [pane('fix'), pane('gone', { archived: true }), pane('there', { machine: { state: 'online' } as OrchestrationPaneOverview['machine'] })],
      canAdd: true, paused: false, canClear: true,
    });
    expect(rows.map(row => row.key)).toEqual(['session-overview:s1', 'new-tab', 'new-pane', 'pause', 'clear', 'label:tabs', 'shell', 'page', 'label:panes', 'pane:fix', 'settings']);
  });

  it('offers a watching phone nothing that changes the Session', () => {
    expect(sessionMenuRows({ tabs: [panel('session-overview:s1', 'dashboard')], panes: undefined, canAdd: false, canClear: false }).map(row => row.key)).toEqual(['session-overview:s1', 'settings']);
  });

  it('offers Copy last reply over the chat, for a keyboard', () => {
    expect(sessionMenuRows({ tabs: [], panes: [], canAdd: false, canCopyReply: true, canClear: false }).map(row => row.key)).toEqual(['copy-reply', 'settings']);
  });

  it('offers Resume for a paused Session', () => {
    expect(sessionMenuRows({ tabs: [], panes: [], canAdd: false, paused: true, canClear: false })[0].kind).toBe('resume');
  });
});

describe('the tab switcher', () => {
  const panel = (id: string, type: ToolPanel['type']): ToolPanel => ({ id, sessionId: 'ws', type, title: id, state: { isActive: false }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } });
  const chat = panel('orchestrator', 'terminal');

  it('lists the chat, then the other terminals and chats, and nothing else', () => {
    const tabs = [panel('session-overview:s1', 'dashboard'), panel('session-files:s1', 'dashboard'), panel('shell', 'terminal'), panel('page', 'browser'), panel('codex', 'chat'), panel('notes', 'editor')];
    expect(switcherTabs(chat, tabs).map(tab => tab.id)).toEqual(['orchestrator', 'shell', 'codex']);
  });

  it('has one entry when the chat is the only terminal or chat, so it stays hidden', () => {
    expect(switcherTabs(chat, [panel('page', 'browser'), panel('session-overview:s1', 'dashboard')])).toHaveLength(1);
  });
});
