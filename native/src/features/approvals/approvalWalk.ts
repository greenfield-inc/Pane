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

/** The three parts of the Approvals list. An answer still held for Undo is already with Done today; one in `held` keeps its place in Waiting too. */
export function approvalTabs(board: Pick<AllMachinesList, 'waiting' | 'answered'>, held: ReadonlySet<string> = new Set()): { waiting: WaitingRow[]; agents: WaitingRow[]; done: WaitingRow[] } {
  return {
    waiting: board.waiting.filter(row => row.waiting || held.has(row.key)),
    agents: board.waiting.filter(row => row.withAgent).sort((a, b) => b.at - a.at),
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

/** What Back says, from the screen under this one. */
export function backLabel(under: string | undefined): string {
  if (under === 'approvals') return 'Approvals';
  if (under === 'session/[sessionId]') return 'Session';
  if (under === undefined || under === 'index') return 'Sessions';
  return 'Back';
}
