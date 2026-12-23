import type { AgentDisplayStatus } from '@shared/types/agentStatus';

import type { RecentRow } from '@/features/allMachines/allMachinesList';

/** Words between the ones that name something: "Spanner to Postgres" is "SP". */
const JOINING = new Set(['a', 'an', 'and', 'for', 'in', 'of', 'on', 'the', 'to']);

/**
 * What Home and the collapsed rail show for a Pane or Session: the first letters of its first two
 * words that aren't joining ones ("fix-checkout-race" is "FC", "Chief of Staff" is "CS"), or its
 * first two characters when it is one word.
 */
export function initials(name: string): string {
  const all = name.split(/[\s\-_/.·]+/).filter(Boolean);
  const naming = all.filter(word => !JOINING.has(word.toLowerCase()));
  const words = naming.length > 0 ? naming : all;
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
