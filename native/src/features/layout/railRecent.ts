import type { AgentDisplayStatus } from '@shared/types/agentStatus';

import type { RecentRow } from '@/features/allMachines/allMachinesList';

/**
 * What the collapsed rail shows for a Pane or Session: the first letters of its first two words
 * ("fix-checkout-race" is "FC", "Spring sale launch" is "SS"), or its first two characters when it is one word.
 */
export function initials(name: string): string {
  const words = name.split(/[\s\-_/.]+/).filter(Boolean);
  const [first, second] = words;
  if (first === undefined) return '?';
  const letters = second === undefined ? Array.from(first).slice(0, 2).join('') : Array.from(first)[0] + Array.from(second)[0];
  return letters.toUpperCase();
}

/** How many recent Panes and Sessions the collapsed rail carries. */
export const RAIL_RECENT_LIMIT = 8;

/** One Pane or Session on the collapsed rail, before it learns how to open. */
export interface RailRecentItem {
  key: string;
  name: string;
  kind: 'pane' | 'session';
  status: AgentDisplayStatus;
  /** Waiting on you in it (a Session's approvals and blocked Panes). */
  waiting: number;
  /** Open beside the rail now. */
  open: boolean;
}

/**
 * The rail's recent work, from Home's recently opened rows (newest first): at most RAIL_RECENT_LIMIT.
 * A Pane shows its agent's status; a Session has none of its own, so it reads blocked while
 * something in it waits on you and idle otherwise.
 */
export function railRecents(
  rows: readonly RecentRow[],
  { waitingIn, isOpen }: { waitingIn(row: RecentRow & { type: 'session' }): number; isOpen(row: RecentRow): boolean },
): Array<RailRecentItem & { row: RecentRow }> {
  return rows.slice(0, RAIL_RECENT_LIMIT).map(row => {
    const waiting = row.type === 'session' ? waitingIn(row) : 0;
    return {
      key: row.key,
      name: row.type === 'pane' ? row.pane.name : row.session.name,
      kind: row.type,
      status: row.type === 'pane' ? row.pane.status : waiting > 0 ? 'blocked' : 'idle',
      waiting,
      open: isOpen(row),
      row,
    };
  });
}
