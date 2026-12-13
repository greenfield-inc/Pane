import { expect, it } from 'vitest';

import type { WaitingRow } from '@/features/allMachines/allMachinesList';
import type { NotifyItem } from '@shared/types/notify';

import { approvalTabs } from './approvalWalk';
import { approvalMark, holdPhases, isWithin, placeInList } from './heldRows';

const item = (id: string, state: NotifyItem['state'] = 'waiting'): NotifyItem => ({ id, ui: 'approve', title: id, state, createdAt: 1, source: { name: 'lead', agent: 'Claude' } });
const row = (id: string, state: NotifyItem['state'] = 'waiting'): WaitingRow => ({ key: id, machineKey: 'mac', stale: false, type: 'question', item: item(id, state), at: 1, waiting: state === 'waiting' });
const heldIn = (phases: ReadonlyMap<string, string>) => new Set([...phases].flatMap(([key, phase]) => (phase === 'held' ? [key] : [])));
const waiting = (rows: WaitingRow[], phases: ReadonlyMap<string, string>) => approvalTabs({ waiting: rows, answered: [] }, heldIn(phases)).waiting.map(each => each.key);

it('keeps an answered row in its place, so the next one’s Approve doesn’t come under the finger', () => {
  const before = holdPhases(new Map(), [row('a'), row('b')]);
  const rows = [row('a', 'sent'), row('b')];
  const held = holdPhases(before, rows);
  expect(waiting(rows, held)).toEqual(['a', 'b']);
  // Its time is up: it leaves, and stays away while the computer still says "sent".
  const over = holdPhases(new Map(held).set('a', 'over'), rows);
  expect(waiting(rows, over)).toEqual(['b']);
});

it('waits again after an Undo, and can be held again', () => {
  const held = holdPhases(holdPhases(new Map(), [row('a')]), [row('a', 'sent')]);
  const back = holdPhases(held, [row('a')]);
  expect(back.get('a')).toBe('waiting');
  expect(holdPhases(back, [row('a', 'sent')]).get('a')).toBe('held');
});

it('never lists one that was answered before this list opened', () => {
  const rows = [row('a', 'sent')];
  expect(waiting(rows, holdPhases(new Map(), rows))).toEqual([]);
});

it('gives the same phases back when nothing changed, so drawing settles', () => {
  const phases = holdPhases(new Map(), [row('a')]);
  expect(holdPhases(phases, [row('a')])).toBe(phases);
});

it('counts a row’s Undo as in sight only when all of it is between the list’s edges', () => {
  const list = { top: 200, bottom: 800 };
  expect(isWithin({ top: 766, bottom: 800 }, list)).toBe(true);
  expect(isWithin({ top: 180, bottom: 214 }, list)).toBe(false);
  expect(isWithin({ top: 780, bottom: 814 }, list)).toBe(false);
  // Gone, or not laid out yet.
  expect(isWithin(undefined, list)).toBe(false);
  expect(isWithin({ top: 0, bottom: 0 }, { top: 0, bottom: 600 })).toBe(false);
});

it('places a row by what is above it, whatever happens to the rows around it', () => {
  const place = (...rows: WaitingRow[]) => placeInList([{ key: 'recent', entries: rows }], 'b');
  const before = place(row('a'), row('b', 'sent'), row('c'));
  expect(place(row('a', 'sent'), row('b', 'sent'), row('c', 'sent'))).toBe(before);
  expect(place(row('a'), row('b', 'sent'))).toBe(before);
  expect(place(row('new'), row('a'), row('b', 'sent'), row('c'))).not.toBe(before);
  expect(place(row('b', 'sent'), row('c'))).not.toBe(before);
});

it('marks any reworded title, reason, command or option, also without a new version', () => {
  const asked: NotifyItem = { ...item('a'), ui: 'options', context: 'Why', choices: [{ label: 'Yes', detail: 'Keeps the table' }, { label: 'No' }] };
  const marks = [
    asked,
    { ...asked, title: 'Drop the table?' },
    { ...asked, context: 'Another reason' },
    { ...asked, detail: 'psql -c drop' },
    { ...asked, choices: [{ label: 'Yes, all', detail: 'Keeps the table' }, { label: 'No' }] },
    { ...asked, choices: [{ label: 'Yes', detail: 'Drops the table' }, { label: 'No' }] },
  ].map(approvalMark);
  expect(new Set(marks).size).toBe(marks.length);
  expect(approvalMark({ ...asked })).toBe(marks[0]);
});

it('marks a new version and a new state as something else to answer', () => {
  const marks = [item('a'), { ...item('a'), version: 2 }, item('a', 'sent'), item('b')].map(approvalMark);
  expect(new Set(marks).size).toBe(4);
});
