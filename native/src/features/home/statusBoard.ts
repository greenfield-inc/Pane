import type { AllMachinesList, RecentRow } from '@/features/allMachines/allMachinesList';
import { sessionKey, waitingCounts } from '@/features/approvals/approvals';

/**
 * The four counts the collapsed rail and the widgets show (and the onboarding draws). Ready is not one
 * (D-17): a Pane that finished unseen is still listed under All panes, and widgets on builds from
 * before still link to `tile=ready`, which opens All panes.
 */
export type BoardTile = 'all' | 'needs' | 'working' | 'pinned';

export type PaneRecentRow = Extract<RecentRow, { type: 'pane' }>;

/**
 * What each counts. Needs you counts what waits on you: approvals (not answers held for Undo,
 * replies the agent is reading, stale items or machines that are offline) and Panes blocked at a
 * terminal prompt (D-81). Working counts Panes whose agent works, leaving paused ones out. Pinned
 * counts the pinned Panes on machines the phone can reach. All panes counts every open Pane.
 */
export function boardCounts(list: Pick<AllMachinesList, 'waiting' | 'recent'>, held: AllMachinesList['waiting'] = []): Record<BoardTile, number> {
  const panes = paneRows(list.recent);
  return {
    all: panes.length,
    needs: waitingCounts(list.waiting).total + terminalWaiting(list, held).length,
    working: tilePanes(panes, 'working').length,
    pinned: pinnedPanes(panes).length,
  };
}

/**
 * The Panes a Working list holds (or Ready, which only the widgets still draw), newest activity
 * first (the order `recent` comes in).
 */
export function tilePanes(recent: readonly RecentRow[], tile: 'working' | 'ready'): PaneRecentRow[] {
  const status = tile === 'working' ? 'working' : 'done';
  return paneRows(recent).filter(row => row.pane.status === status && !row.pane.paused);
}

/**
 * The Panes a Pinned list holds: pinned, on a machine the phone can reach, newest activity
 * first. Paused ones stay: a pin is the person's own mark, whatever the agent is doing.
 */
export function pinnedPanes(recent: readonly RecentRow[]): PaneRecentRow[] {
  return paneRows(recent).filter(row => row.pane.pinned && !row.stale);
}

/**
 * Panes whose agent waits at a prompt in its terminal with no approval behind it (Codex asking
 * "Allow this command?", for one): Needs you lists them after the approvals. A Pane with an
 * approval counts through that approval, also one `held` for Undo after an archive; paused Panes
 * and machines that went offline stay out.
 */
export function terminalWaiting(list: Pick<AllMachinesList, 'waiting' | 'recent'>, held: AllMachinesList['waiting'] = []): PaneRecentRow[] {
  const asked = new Set([...list.waiting, ...held].flatMap(row => {
    const paneId = row.type === 'question' ? row.item.source.paneId : row.request.sessionId;
    return paneId ? [`${row.machineKey}:${paneId}`] : [];
  }));
  return paneRows(list.recent).filter(row => row.pane.status === 'blocked' && !row.pane.paused && !row.stale && !asked.has(`${row.machineKey}:${row.pane.id}`));
}

/**
 * A Session row's amber count, by `sessionKey`: the approvals from it (D-38), the ones its Panes
 * asked outside any Session, and its Panes waiting in their terminal, so a collapsed Session still
 * says something in it needs you.
 */
export function sessionWaiting(list: Pick<AllMachinesList, 'waiting' | 'recent'>, held: AllMachinesList['waiting'] = []): ReadonlyMap<string, number> {
  const counts = new Map(waitingCounts(list.waiting).bySession);
  const sessionOf = new Map(paneRows(list.recent).map(({ machineKey, pane }) => [`${machineKey}:${pane.id}`, pane.session?.id]));
  const add = (machineKey: string, paneId: string | undefined) => {
    const sessionId = sessionOf.get(`${machineKey}:${paneId}`);
    if (!sessionId) return;
    const key = sessionKey(machineKey, sessionId);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  for (const row of list.waiting) if (row.waiting && !row.session && row.type === 'question') add(row.machineKey, row.item.source.paneId);
  for (const row of terminalWaiting(list, held)) add(row.machineKey, row.pane.id);
  return counts;
}

function paneRows(recent: readonly RecentRow[]): PaneRecentRow[] {
  return recent.filter((row): row is PaneRecentRow => row.type === 'pane');
}

export interface TimeBucket<T> {
  label: string;
  rows: T[];
}

const HOUR = 60 * 60_000;

/**
 * History's Done today, newest first, under "Last hour", then "This evening", "This afternoon"
 * and "This morning" by the phone's clock. Rows keep their order; empty buckets are left out.
 */
export function todayBuckets<T>(rows: readonly T[], at: (row: T) => number, now: number): TimeBucket<T>[] {
  const buckets: TimeBucket<T>[] = [];
  for (const row of rows) {
    const label = bucketLabel(at(row), now);
    const last = buckets[buckets.length - 1];
    if (last?.label === label) last.rows.push(row);
    else buckets.push({ label, rows: [row] });
  }
  return buckets;
}

function bucketLabel(at: number, now: number): string {
  if (now - at < HOUR) return 'Last hour';
  const hour = new Date(at).getHours();
  if (hour >= 17) return 'This evening';
  if (hour >= 12) return 'This afternoon';
  return 'This morning';
}

/** How many Pinned rows the All panes tile shows before "Show N more". */
export const PINNED_PREVIEW = 4;
