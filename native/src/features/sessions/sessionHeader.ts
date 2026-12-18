import type { AgentDisplayStatus } from '@shared/types/agentStatus';
import type { OrchestrationPaneOverview, SessionActivity } from '@shared/types/orchestrationSession';
import type { ToolPanel } from '@shared/types/panels';

import { tabView } from '../terminal/panels';

/** The parts of a Session the phone's control shows. Another tab, opened from the ••• menu, is none of them. */
export type SessionSegment = 'chat' | 'files' | 'approvals';

/** What the Session does now, in the word under its name. */
export type SessionHeaderState = 'offline' | 'paused' | 'working' | 'idle';

/**
 * A Session's agent and Panes as the host reports them (`activity`); an older host sends only its
 * chat's status. What a computer that can't be reached is doing now isn't known.
 */
export function sessionHeaderState({ live, paused, activity, chatStatus, sessionId }: {
  live: boolean;
  paused: boolean;
  activity: readonly SessionActivity[] | undefined;
  chatStatus: AgentDisplayStatus | undefined;
  sessionId: string;
}): SessionHeaderState {
  if (!live) return 'offline';
  if (paused) return 'paused';
  const working = activity ? activity.some(entry => entry.sessionId === sessionId && entry.state === 'working') : chatStatus === 'working';
  return working ? 'working' : 'idle';
}

/** One row of the ••• menu. */
export type SessionMenuRow =
  | { key: string; kind: 'label'; title: string }
  | { key: string; kind: 'tab'; panel: ToolPanel }
  | { key: string; kind: 'pane'; paneId: string; name: string }
  | { key: string; kind: 'new-tab' | 'new-pane' | 'pause' | 'resume' | 'copy-reply' | 'clear' | 'settings' };

/**
 * Everything a Session holds past its chat, files and approvals: its Overview and what can be done to it,
 * then its other tabs, then its Panes, which open on their own screen. `tabs` is every tab but those.
 */
export function sessionMenuRows({ tabs, panes, canAdd, paused, canCopyReply = false, canClear }: {
  tabs: readonly ToolPanel[];
  panes: readonly OrchestrationPaneOverview[] | undefined;
  canAdd: boolean;
  /** Absent where the phone can't pause it. */
  paused?: boolean;
  /** The chat is what shows. */
  canCopyReply?: boolean;
  canClear: boolean;
}): SessionMenuRow[] {
  const tabRow = (panel: ToolPanel): SessionMenuRow => ({ key: panel.id, kind: 'tab', panel });
  const overview = tabs.filter(panel => tabView(panel) === 'overview');
  const others = tabs.filter(panel => tabView(panel) !== 'overview');
  // A Pane on another machine opens there, from the Overview.
  const here = (panes ?? []).filter(pane => !pane.machine && !pane.archived && !pane.missing);
  const action = (kind: 'new-tab' | 'new-pane' | 'pause' | 'resume' | 'copy-reply' | 'clear' | 'settings', shown: boolean): SessionMenuRow[] => (shown ? [{ key: kind, kind }] : []);
  return [
    ...overview.map(tabRow),
    ...action('new-tab', canAdd),
    ...action('new-pane', canAdd),
    ...action(paused ? 'resume' : 'pause', paused !== undefined),
    ...action('copy-reply', canCopyReply),
    ...action('clear', canClear),
    ...(others.length > 0 ? [{ key: 'label:tabs', kind: 'label', title: 'Other tabs' } as const, ...others.map(tabRow)] : []),
    ...(here.length > 0 ? [{ key: 'label:panes', kind: 'label', title: 'Panes' } as const, ...here.map((pane): SessionMenuRow => ({ key: `pane:${pane.paneId}`, kind: 'pane', paneId: pane.paneId, name: pane.name }))] : []),
    ...action('settings', true),
  ];
}

/**
 * The tab switcher's list: the Session's chat, then its other terminals and chats. Pages, files and
 * the rest stay in the ••• menu. The switcher shows only when this has more than one.
 */
export function switcherTabs(chat: ToolPanel | undefined, tabs: readonly ToolPanel[]): ToolPanel[] {
  const talks = tabs.filter(panel => panel.id !== chat?.id && (tabView(panel) === 'terminal' || tabView(panel) === 'chat'));
  return chat ? [chat, ...talks] : talks;
}
