import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';

/** What a Pane's tabs come to in its sidebar row. */
export interface PaneRowState {
  /** `question`: an agent has stopped until the person answers it. */
  activity: 'question' | 'working' | 'idle';
  /** Why a tab's agent isn't running: it couldn't start, quit or was signed out. There is nothing to answer, so it is a mark and never a question. */
  couldNotStart?: string;
}

/** Rolls a Pane's tabs up into its row: a question first, then work. */
export function paneRowState(tabs: Iterable<Pick<PanelAgentStatusEvent, 'state' | 'couldNotStart'>>): PaneRowState {
  let activity: PaneRowState['activity'] = 'idle';
  let couldNotStart: string | undefined;
  for (const tab of tabs) {
    if (tab.state === 'blocked' && tab.couldNotStart !== undefined) couldNotStart ??= tab.couldNotStart;
    else if (tab.state === 'blocked') activity = 'question';
    else if (tab.state === 'working' && activity === 'idle') activity = 'working';
  }
  return couldNotStart === undefined ? { activity } : { activity, couldNotStart };
}

/** Rolls several Panes' states into one. */
export function panesRowState(panes: readonly PaneRowState[]): PaneRowState {
  const activity = (['question', 'working'] as const).find(state => panes.some(pane => pane.activity === state)) ?? 'idle';
  const couldNotStart = panes.find(pane => pane.couldNotStart !== undefined)?.couldNotStart;
  return couldNotStart === undefined ? { activity } : { activity, couldNotStart };
}
