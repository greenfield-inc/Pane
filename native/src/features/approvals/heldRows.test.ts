import { expect, it } from 'vitest';

import type { WaitingRow } from '@/features/allMachines/allMachinesList';
import type { NotifyItem } from '@shared/types/notify';

import { approvalTabs } from './approvalWalk';
import { approvalMark } from './heldRows';

const item = (id: string, state: NotifyItem['state'] = 'waiting'): NotifyItem => ({ id, ui: 'approve', title: id, state, createdAt: 1, source: { name: 'lead', agent: 'Claude' } });
const row = (id: string, state: NotifyItem['state'] = 'waiting'): WaitingRow => ({ key: id, machineKey: 'mac', stale: false, type: 'question', item: item(id, state), at: 1, waiting: state === 'waiting' });

it('takes an answered row off Waiting at once, and lists it under Done (D-653)', () => {
  const tabs = approvalTabs({ waiting: [row('a', 'sent'), row('b')], answered: [] });
  expect(tabs.waiting.map(each => each.key)).toEqual(['b']);
  expect(tabs.done.map(each => each.key)).toEqual(['a']);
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
