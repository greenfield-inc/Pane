import { describe, expect, it } from 'vitest';

import type { NotifyItem, NotifySharedState } from '@shared/types/notify';

import { chatApprovals, sessionApprovalRows } from './sessionApprovalRows';
import { sessionApprovalToOpen, sessionWaitingApprovals } from './sessionApprovals';

const now = new Date(2026, 11, 12, 15).getTime();
const item = (id: string, createdAt: number, extra: Partial<NotifyItem> = {}): NotifyItem => ({
  id, ui: 'approve', title: id, state: 'waiting', createdAt,
  source: { name: 'worker', agent: 'Claude', panelId: 'tab', session: { id: 's1', name: 'Launch', paneId: 'ws' } }, ...extra,
});
// SAFETY: only `items` is read.
const state = (...items: NotifyItem[]) => ({ items }) as unknown as NotifySharedState;

describe('a Session’s Approvals tab', () => {
  it('lists what waits, what an agent reads and what was answered today', () => {
    const rows = sessionApprovalRows(state(
      item('old', now - 5),
      item('new', now - 1),
      item('held', now - 3, { state: 'sent' }),
      item('read', now - 4, { reply: { id: 'r', text: 'Why?', at: 1, state: 'reading' } }),
      item('done', now - 9, { state: 'answered', resolvedAt: now - 2 }),
      item('yesterday', now - 9, { state: 'answered', resolvedAt: now - 24 * 60 * 60_000 }),
      item('elsewhere', now, { source: { name: 'x', agent: 'Claude' } }),
    ), 's1', now);
    expect(rows.map(row => (row.kind === 'label' ? `${row.title} ${row.count}` : `${row.kind}:${row.key}`))).toEqual([
      'Waiting on you 2', 'card:new', 'card:old',
      'With the agent 1', 'card:read',
      'Answered today 2', 'card:held', 'done:done',
    ]);
  });

  it('is empty with nothing to show', () => {
    expect(sessionApprovalRows(undefined, 's1', now)).toEqual([]);
  });
});

it('puts a Session’s approvals in its chat, without those the chat asks itself', () => {
  const prompt = { yes: 'Yes', no: 'No' } as NotifyItem['agentPrompt'];
  expect(chatApprovals(state(
    item('b', 2, { state: 'answered' }),
    item('a', 1),
    item('closed', 3, { state: 'expired' }),
    item('news', 4, { state: 'info', ui: 'info' }),
    item('own-prompt', 5, { agentPrompt: prompt, source: { ...item('x', 0).source, panelId: 'chat' } }),
    item('worker-prompt', 6, { agentPrompt: prompt }),
  ), 's1', 'chat').map(approval => approval.id)).toEqual(['a', 'b', 'worker-prompt']);
});

it('leaves a commented approval in the chat, out of the Session’s count, until its agent stops', () => {
  const commented = item('commented', 2, { talk: [{ id: 't1', text: 'Why?', at: Date.now(), state: 'delivered' }], talkStatus: { kind: 'working' } });
  const count = (...items: NotifyItem[]) => sessionWaitingApprovals(state(...items), 's1').map(({ id }) => id);
  expect(chatApprovals(state(commented), 's1', 'chat')).toHaveLength(1);
  expect(count(commented, item('a', 1))).toEqual(['a']);
  expect(sessionApprovalToOpen(state(commented), 's1')).toBeNull();
  expect(count({ ...commented, talkStatus: { kind: 'stopped' } }, item('a', 1))).toEqual(['commented', 'a']);
});
