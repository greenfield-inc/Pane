import type { TabMove } from '@shared/panelOrder';
import type { AgentState } from '@shared/types/agentStatus';
import type { ToolPanel } from '@shared/types/panels';

import { STRIP_GROUP } from './panels';

/** What a long press on one of a Pane's tabs offers beside Close, by the computer's own rules. */
export interface TabActions {
  /** The computer renames every tab but Diff and a permanent tab. */
  rename: boolean;
  /** Move left and Move right, as the request that makes each (`panels:move`); null where the tab can't go. */
  move: { left: TabMove | null; right: TabMove | null };
  /** The tab could move, but the computer's Pane is older than `panels:move`. */
  movesNeedUpdate: boolean;
  /** The Pane's other tabs that Close other tabs closes. */
  others: ToolPanel[];
}

/**
 * `strip` is the Pane's tabs as the phone draws them, which sorts by kind before the Pane's tab
 * order: a tab moves only past a neighbour of its own group. `chatId` is a Session's agent chat,
 * which stays first and open. `moves` is whether the computer has `panels:move`.
 */
export function tabActions(strip: readonly ToolPanel[], tab: ToolPanel, host: { moves: boolean; chatId?: string }): TabActions {
  const fixed = (candidate: ToolPanel) => candidate.id === host.chatId;
  const at = strip.findIndex(candidate => candidate.id === tab.id);
  const beside = (neighbour: ToolPanel | undefined, side: TabMove['side']): TabMove | null =>
    (at >= 0 && neighbour && !fixed(tab) && !fixed(neighbour) && STRIP_GROUP[neighbour.type] === STRIP_GROUP[tab.type]
      ? { panelId: tab.id, anchorId: neighbour.id, side }
      : null);
  const left = beside(strip[at - 1], 'before');
  const right = beside(strip[at + 1], 'after');
  return {
    rename: tab.type !== 'diff' && tab.metadata.permanent !== true && !fixed(tab),
    move: host.moves ? { left, right } : { left: null, right: null },
    movesNeedUpdate: !host.moves && (left !== null || right !== null),
    others: strip.filter(candidate => candidate.id !== tab.id && candidate.metadata.permanent !== true && !fixed(candidate)),
  };
}

/** Closing tabs can't be undone, so Close other tabs asks first, naming each tab whose agent is at work. */
export function closeOthersPrompt(kept: string, others: readonly ToolPanel[], agentStatus: Readonly<Record<string, AgentState | undefined>>): { title: string; message: string; confirm: string } {
  const tabs = (count: number) => `${count} ${count === 1 ? 'tab' : 'tabs'}`;
  const busy = others.filter(tab => agentStatus[tab.id] === 'working' || agentStatus[tab.id] === 'blocked').map(tab => `“${tab.title}”`);
  const named = busy.length > 3 ? [...busy.slice(0, 3), `${busy.length - 3} more`] : busy;
  const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0];
  const message = busy.length === 0
    ? `Every tab but “${kept}” closes.`
    : busy.length === 1
      ? `The agent in ${list} is still working. Closing its tab stops it.`
      : `The agents in ${list} are still working. Closing their tabs stops them.`;
  return { title: `Close ${others.length} other ${others.length === 1 ? 'tab' : 'tabs'}?`, message, confirm: `Close ${tabs(others.length)}` };
}

/** Why a new tab name can't be saved, or null. The computer trims it too. */
export function tabTitleError(title: string): string | null {
  return title.trim() ? null : 'Give the tab a name.';
}
