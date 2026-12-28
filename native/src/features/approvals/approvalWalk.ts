import { waitingSince } from '@shared/approvalStatus';

import type { AllMachinesList, WaitingRow } from '@/features/allMachines/allMachinesList';

import { groupApprovals, type ApprovalList, type ApprovalSort } from './approvals';

/**
 * Stepping through approvals one at a time: the order Previous and Next follow, across every
 * machine the Approvals list shows, and what comes after one that was just dealt with.
 */

/** One approval the screen can step to, on the machine (saved profile id) that holds it. */
export interface ApprovalStop {
  id: string;
  machineKey: string;
}

const sameStop = (a: ApprovalStop, b: ApprovalStop) => a.id === b.id && a.machineKey === b.machineKey;

const heldSince = (row: WaitingRow) => (row.type === 'question' ? waitingSince(row.item) : row.at);

/** The three parts of the Approvals list, With agents by when the person wrote, the latest first. An answer still held for Undo is already with Done today; one in `held` keeps its place in Waiting too. */
export function approvalTabs(board: Pick<AllMachinesList, 'waiting' | 'answered'>): { waiting: WaitingRow[]; agents: WaitingRow[]; done: WaitingRow[] } {
  return {
    waiting: board.waiting.filter(row => row.waiting),
    agents: board.waiting.filter(row => row.withAgent).sort((a, b) => heldSince(b) - heldSince(a)),
    done: [...board.waiting.filter(row => row.type === 'question' && row.item.state === 'sent'), ...board.answered].sort((a, b) => b.at - a.at),
  };
}

/** The approvals of one of the lists, in the order it draws them. Permission requests open their own sheet, so they are no stop. */
export function approvalStops(board: Pick<AllMachinesList, 'waiting' | 'answered' | 'staleQuestions'>, list: ApprovalList, sort: ApprovalSort): ApprovalStop[] {
  const tabs = approvalTabs(board);
  const rows: readonly WaitingRow[] = list === 'stale' ? board.staleQuestions
    : list === 'answered' ? tabs.done
      : list === 'agent' ? tabs.agents
        : groupApprovals(tabs.waiting, sort).flatMap(group => group.entries);
  return rows.flatMap(row => (row.type === 'question' ? [{ id: row.item.id, machineKey: row.machineKey }] : []));
}

/** One stop's key, the same on every machine. */
export const stopKey = (stop: ApprovalStop) => `${stop.machineKey}/${stop.id}`;
/** A list of stops as one key, to tell when its order changed. */
export const orderKey = (stops: readonly ApprovalStop[]) => stops.map(stopKey).join('\n');

export interface ApprovalWalk {
  /** "1 of 5"; null for an approval that has left the list. */
  position: string | null;
  previous: ApprovalStop | null;
  next: ApprovalStop | null;
  /** Where Next approval goes from one that is dealt with, and how many are left. Null when none is. */
  onward: { stop: ApprovalStop; left: number } | null;
}

/**
 * Where `current` stands in `stops`. `before` is the order this screen last showed it in, so one
 * that was answered or withdrawn is followed by the approval that came after it.
 */
export function walkApprovals(stops: readonly ApprovalStop[], current: ApprovalStop, before: readonly ApprovalStop[]): ApprovalWalk {
  const at = stops.findIndex(stop => sameStop(stop, current));
  const open = stops.filter(stop => !sameStop(stop, current));
  const then = before.findIndex(stop => sameStop(stop, current));
  const after = then < 0 ? undefined : before.slice(then + 1).find(stop => open.some(candidate => sameStop(candidate, stop)));
  const stop = after ?? open[0];
  return {
    position: at >= 0 ? `${at + 1} of ${stops.length}` : null,
    previous: at >= 0 ? stops[at - 1] ?? null : null,
    next: at >= 0 ? stops[at + 1] ?? null : null,
    onward: stop ? { stop, left: open.length } : null,
  };
}

/**
 * The order the approval screen's deck walks: `stops`, with each of `kept` that has left the list
 * back where it was in `before` (ahead of the next one still listed), so the approval on screen
 * keeps its neighbours after it is answered. One with nothing listed after it, or never shown in
 * `before` (answered elsewhere before it opened), goes first: its next is the first still listed.
 */
export function keptInPlace(stops: readonly ApprovalStop[], kept: readonly ApprovalStop[], before: readonly ApprovalStop[]): ApprovalStop[] {
  let order = [...stops];
  for (const stop of kept) {
    if (order.some(candidate => sameStop(candidate, stop))) continue;
    const then = before.findIndex(candidate => sameStop(candidate, stop));
    const after = then < 0 ? undefined : before.slice(then + 1).find(candidate => order.some(listed => sameStop(listed, candidate)));
    const at = after ? order.findIndex(candidate => sameStop(candidate, after)) : -1;
    order = at < 0 ? [stop, ...order] : [...order.slice(0, at), stop, ...order.slice(at)];
  }
  return order;
}

/** What Back says, from the screen under this one. */
export function backLabel(under: string | undefined): string {
  if (under === 'approvals') return 'Approvals';
  if (under === 'session/[sessionId]') return 'Session';
  if (under === undefined || under === 'index') return 'Sessions';
  return 'Back';
}

/**
 * Where Next approval goes from `current` in the deck's `order`: the next approval in it that is
 * still listed, the same one a swipe left and the down arrow reach, else the first still listed.
 * `left` counts the listed ones other than `current`. Null when none is left.
 */
export function onwardFrom(order: readonly ApprovalStop[], stops: readonly ApprovalStop[], current: ApprovalStop): ApprovalWalk['onward'] {
  const listed = (stop: ApprovalStop) => !sameStop(stop, current) && stops.some(candidate => sameStop(candidate, stop));
  const at = order.findIndex(stop => sameStop(stop, current));
  const stop = order.slice(at + 1).find(listed) ?? order.find(listed);
  return stop ? { stop, left: stops.filter(listed).length } : null;
}
