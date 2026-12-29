import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';

/** What a Pane's tabs come to in its sidebar row. */
export interface PaneRowState {
  /** `question`: an agent has stopped until the person answers it. */
  activity: 'question' | 'working' | 'idle';
  /** Why a tab couldn't start. There is nothing to answer, so it is a mark and never a question. */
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
