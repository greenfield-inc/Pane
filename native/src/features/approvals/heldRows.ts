import { useState } from 'react';

import type { WaitingRow } from '@/features/allMachines/allMachinesList';
import { questionsOf } from '@shared/approvalReply';
import type { NotifyItem } from '@shared/types/notify';

/** A question on the Waiting list: `held` once its answer went, then `over` when its Undo is. */
type Phase = 'waiting' | 'held' | 'over';
type Phases = ReadonlyMap<string, Phase>;

/**
 * Which answered rows keep their place. One that was waiting here when its answer went, from this
 * phone or another, is held; one that came already answered never joins the list.
 */
export function holdPhases(before: Phases, rows: readonly WaitingRow[]): Phases {
  const after = new Map<string, Phase>();
  for (const row of rows) {
    if (row.type !== 'question') continue;
    const was = before.get(row.key);
    if (row.waiting) after.set(row.key, 'waiting');
    else if (row.item.state === 'sent') after.set(row.key, was === 'waiting' ? 'held' : was ?? 'over');
  }
  return after.size === before.size && [...after].every(([key, phase]) => before.get(key) === phase) ? before : after;
}

/**
 * The answered rows that stay where they were on Waiting, with Undo, so the row below doesn't move
 * up under the finger. `end` lets one go once its time is up.
 */
export function useHeldRows(rows: readonly WaitingRow[]): { held: ReadonlySet<string>; end: (key: string) => void } {
  const [kept, setKept] = useState<Phases>(new Map());
  const phases = holdPhases(kept, rows);
  if (phases !== kept) setKept(phases);
  return {
    held: new Set([...phases].flatMap(([key, phase]) => (phase === 'held' ? [key] : []))),
    end: key => setKept(now => (now.get(key) === 'held' ? new Map(now).set(key, 'over') : now)),
  };
}

/** Where a row stands: the groups and rows above it. A held row's Undo waits only when this changes, not when another row is answered. */
export function placeInList(groups: readonly { key: string; entries: readonly { key: string }[] }[], key: string): string {
  const order = groups.flatMap(group => [group.key, ...group.entries.map(row => row.key)]);
  return order.slice(0, order.indexOf(key)).join();
}

/** Whether a part of a row is wholly in sight between the top and bottom of the list. */
export function isWithin(part: { top: number; bottom: number } | undefined, list: { top: number; bottom: number } | undefined): boolean {
  return part !== undefined && list !== undefined && part.bottom > part.top && part.top >= list.top && part.bottom <= list.bottom;
}

/**
 * What a tap on an approval would answer. Its words are in it too: an orchestrator that relays a
 * worker's question rewords it without a new version.
 */
export function approvalMark(item: NotifyItem): string {
  return JSON.stringify([
    item.id, item.version ?? 1, item.state, item.reply?.state, item.readyAgain !== undefined, item.title, item.context, item.detail,
    questionsOf(item).map(({ title, why, choices }) => [title, why, choices.map(({ label, detail }) => [label, detail])]),
  ]);
}
