import { describe, expect, it } from 'vitest';

import type { NotifyItem, NotifySharedState } from '@shared/types/notify';
import type { TodoListRow, TodoRecord, TodosSnapshot } from '@shared/types/todos';

import { approvalPager } from './approvals';
import { qnSegments, sessionApprovalOrder, sessionApprovalToOpen, sessionApprovalsLabel, sessionOpenApprovals, sessionPillShowsLabel, sessionQnTargets, sessionTodoScope, sessionWaitingApprovals } from './sessionApprovals';

const japlan = { id: 'sess-japlan', name: 'Japlan', paneId: 'ws-japlan' };
const fixes = { id: 'sess-fixes', name: 'Pane Fixes', paneId: 'ws-fixes' };

const item = (id: string, createdAt: number, title: string, extra: Partial<NotifyItem> = {}): NotifyItem => ({
  id, ui: 'options', title, state: 'waiting', createdAt, source: { name: 'Japlan', agent: 'Claude', paneId: 'ws-japlan', session: { ...japlan, orchestrator: true } }, ...extra,
});

const at = (...items: NotifyItem[]): NotifySharedState => ({ machine: 'macbook', epoch: 'e1', revision: 1, enabled: true, queue: [], hidden: [], items });

// The person's screenshot: Japlan's orchestrator waits on Q-2, Q-3 and Q-4, beside another Session's own Q-2.
const q2 = item('kyoto', 2_000, 'Q-2: Which Kyoto hotel replaces Hotel Omiya?');
const q3 = item('ryokan', 3_000, 'Q-3: Keep Ohanami or switch to Kissho Yamanaka?');
const q4 = item('merge', 4_000, 'Q-4: Merge the travel-deals plugin, PR #1?', { ui: 'approve' });
const otherQ2 = item('fixes-q2', 5_000, 'Q-2: Ship the fix?', { source: { name: 'Pane Fixes', agent: 'Claude', paneId: 'ws-fixes', session: { ...fixes, orchestrator: true } } });
const loose = item('loose', 6_000, 'Q-9: Asked outside any Session', { source: { name: 'repo', agent: 'Claude' } });
const answered = item('q1', 1_000, 'Q-1: Which flight?', { state: 'answered', resolvedAt: 1_500 });
const state = at(q2, q3, q4, otherQ2, loose, answered);
// SAFETY: only the reply's state decides who holds the approval; the rest of a reply is left out.
const reading = item('reading', 9_500, 'Q-7: Being read', { reply: { state: 'reading' } } as unknown as Partial<NotifyItem>);

describe('sessionApprovalOrder', () => {
  it('lists only the Session\'s own waiting approvals, newest first, as Home lists them', () => {
    expect(sessionApprovalOrder(state, japlan.id)).toEqual(['merge', 'ryokan', 'kyoto']);
    expect(sessionApprovalOrder(state, fixes.id)).toEqual(['fixes-q2']);
  });

  it('includes a worker\'s question asked in the Session, and one connected to it', () => {
    const worker = item('worker', 7_000, 'Which seats?', { source: { name: 'flights', agent: 'Codex', paneId: 'pane-flights', session: japlan } });
    const connected = item('todo', 8_000, 'Review the plan', { source: { name: 'Pane', agent: 'Pane' }, connected: { kind: 'session', id: japlan.id, name: 'Japlan', paneId: japlan.paneId } });
    expect(sessionApprovalOrder(at(q2, worker, connected), japlan.id)).toEqual(['todo', 'worker', 'kyoto']);
  });

  it('keeps an answer held for Undo in the pager, and leaves out stale ones, ones with the agent and another machine\'s', () => {
    const held = item('held', 9_000, 'Q-5: Held', { state: 'sent', answerSummary: 'Yes' });
    const stale = item('stale', 100, 'Q-6: Old', { staleSince: 200 });
    const elsewhere = item('macbook:q8', 9_700, 'Q-8: On the MacBook', { machineId: 'macbook', machine: 'tylers-macbook-pro' });
    expect(sessionApprovalOrder(at(q2, held, stale, elsewhere, reading), japlan.id)).toEqual(['held', 'kyoto']);
  });

  it('a mention of an approval the agent holds opens it on With the agent', () => {
    expect(sessionQnTargets(at(q2, reading), japlan.id).get('Q-7')).toEqual({ id: 'reading', list: 'agent' });
  });

  it('is empty before the first snapshot and for a Session with nothing waiting', () => {
    expect(sessionApprovalOrder(undefined, japlan.id)).toEqual([]);
    expect(sessionApprovalOrder(state, 'sess-none')).toEqual([]);
  });
});

describe('sessionOpenApprovals', () => {
  it('keeps the one an agent is reading a reply to, so the board does not call its work stuck', () => {
    expect(sessionOpenApprovals(at(q2, reading, answered, otherQ2), japlan.id).map(open => open.id)).toEqual(['reading', 'kyoto']);
  });
});

describe('sessionWaitingApprovals', () => {
  it('counts what waits on the person, not an answer held for Undo', () => {
    const held = item('held', 9_000, 'Q-5: Held', { state: 'sent', answerSummary: 'Yes' });
    expect(sessionWaitingApprovals(at(q2, q3, q4, held, otherQ2), japlan.id).map(waiting => waiting.id)).toEqual(['merge', 'ryokan', 'kyoto']);
  });
});

describe('approvals of the to-dos a Session requested', () => {
  // Japlan's orchestrator requested T-10 (with a sub-to-do, T-11) and T-12, which is done. Each
  // top-level to-do works in a hidden Session of its own, so its cards name that Session, not Japlan.
  const todoRow = (number: number, opts: { own?: string; requestedBy?: string; parent?: number; state?: TodoRecord['state'] } = {}): TodoListRow => ({
    todo: {
      number, ref: `T-${number}`, sessionId: opts.own ?? null, parentNumber: opts.parent ?? null, title: `To-do ${number}`, summary: '', doneWhen: [],
      state: opts.state ?? 'in_progress', requester: opts.requestedBy ? { kind: 'orchestrator', name: 'Japlan', sessionId: opts.requestedBy, panelId: 'p' } : { kind: 'person', name: 'you' },
      projectId: null, agent: null, assignee: null, createdBy: 'you', createdAt: 0, startedAt: null, updatedAt: number, acceptedAt: null, closedAt: null, lastProgressAt: null, stuckSince: null,
      episodeReminders: 0, episodeRestarts: 0, stallsToday: 0, stallsDay: null, attachRemindedAt: null, workMs: 0, loadHold: null, loadHoldSince: null, loadOverride: null, stuckCardId: null,
    },
    status: { status: 'working', reason: '' },
    machine: 'This Mac',
  });
  const todos = (...rows: TodoListRow[]): TodosSnapshot => ({ rows, gate: {} as TodosSnapshot['gate'], machine: 'This Mac', ownSessionIds: [] });
  const snapshot = todos(
    todoRow(10, { own: 'hidden-10', requestedBy: japlan.id }),
    todoRow(11, { parent: 10, requestedBy: japlan.id }),
    todoRow(12, { own: 'hidden-12', requestedBy: japlan.id, state: 'done' }),
    todoRow(13, { own: 'hidden-13', requestedBy: fixes.id }),
  );
  const hidden = (id: string) => ({ name: 'T', agent: 'Claude', session: { id, name: 'T', paneId: 'h' } });
  const permission = item('perm', 6_000, 'Allow the build?', { source: hidden('hidden-10') });
  const linked = item('review', 7_000, 'Review T-10', { source: { name: 'Pane', agent: 'Pane' }, todo: { number: 10, title: 'To-do 10' } });
  const sub = item('sub', 8_000, 'Review T-11', { source: { name: 'Pane', agent: 'Pane' }, todo: { number: 11, title: 'To-do 11' } });
  const closed = item('closed', 9_000, 'From a finished to-do', { source: hidden('hidden-12') });
  const theirs = item('theirs', 9_100, 'Another Session\'s to-do', { source: hidden('hidden-13') });
  const all = at(q2, permission, linked, sub, closed, theirs);

  it('are in the Session\'s count and pager with its own, as on the desktop', () => {
    const scope = sessionTodoScope(snapshot, japlan.id);
    expect(sessionWaitingApprovals(all, japlan.id, scope).map(waiting => waiting.id)).toEqual(['sub', 'review', 'perm', 'kyoto']);
    expect(sessionApprovalOrder(all, japlan.id, scope)).toEqual(['sub', 'review', 'perm', 'kyoto']);
    expect(sessionApprovalToOpen(all, japlan.id, scope)).toBe('sub');
    expect(sessionApprovalOrder(all, fixes.id, sessionTodoScope(snapshot, fixes.id))).toEqual(['theirs']);
  });

  it('are left out until the computer\'s to-dos are read, and on a computer with To-dos off', () => {
    expect(sessionApprovalOrder(all, japlan.id)).toEqual(['kyoto']);
    expect(sessionApprovalOrder(all, japlan.id, sessionTodoScope(undefined, japlan.id))).toEqual(['kyoto']);
  });

  it('never take a card from another saved computer, whose T-10 is a different to-do', () => {
    const elsewhere = item('macbook:review', 9_500, 'Review T-10', { machineId: 'macbook', machine: 'tylers-macbook-pro', source: { name: 'Pane', agent: 'Pane' }, todo: { number: 10, title: 'Other' } });
    expect(sessionApprovalOrder(at(q2, elsewhere), japlan.id, sessionTodoScope(snapshot, japlan.id))).toEqual(['kyoto']);
  });

  it('do not make a Q-n in the chat open a to-do\'s card: each Session numbers its own', () => {
    const numbered = item('todo-q2', 9_900, 'Q-2: From the to-do', { source: hidden('hidden-10') });
    expect(sessionQnTargets(at(q2, numbered), japlan.id).get('Q-2')).toEqual({ id: 'kyoto', list: 'waiting' });
  });
});

describe('sessionApprovalToOpen', () => {
  it('opens the newest waiting approval', () => {
    expect(sessionApprovalToOpen(state, japlan.id)).toBe('merge');
  });

  it('opens the newest ready-again approval first, as the desktop\'s count does', () => {
    const ready = { ...q2, readyAgain: 9_000 };
    const readyEarlier = { ...q3, readyAgain: 8_000 };
    expect(sessionApprovalToOpen(at(ready, readyEarlier, q4), japlan.id)).toBe('kyoto');
  });

  it('is null when nothing waits in the Session', () => {
    expect(sessionApprovalToOpen(at(otherQ2), japlan.id)).toBeNull();
    expect(sessionApprovalToOpen(undefined, japlan.id)).toBeNull();
  });
});

describe('sessionQnTargets', () => {
  it('maps each Q-n to this Session\'s open approval, never another Session\'s with the same Q-n', () => {
    const targets = sessionQnTargets(state, japlan.id);
    expect([...targets.keys()].sort()).toEqual(['Q-2', 'Q-3', 'Q-4']);
    expect(targets.get('Q-2')).toEqual({ id: 'kyoto', list: 'waiting' });
    expect(sessionQnTargets(state, fixes.id).get('Q-2')).toEqual({ id: 'fixes-q2', list: 'waiting' });
  });

  it('leaves out an approval that is answered, closed or held for Undo: it is no longer open', () => {
    const held = { ...q3, state: 'sent' as const, answerSummary: 'Keep Ohanami' };
    const closed = { ...q4, state: 'expired' as const, resolvedAt: 5_000 };
    const targets = sessionQnTargets(at(q2, held, closed, answered), japlan.id);
    expect([...targets.keys()]).toEqual(['Q-2']);
  });

  it('names the list a stale approval is on, so the pager steps through that list', () => {
    const stale = { ...q2, staleSince: 2_500 };
    expect(sessionQnTargets(at(stale), japlan.id).get('Q-2')).toEqual({ id: 'kyoto', list: 'stale' });
  });

  it('takes the newest when a Q-n was asked twice, and every Q-n a title starts with', () => {
    const again = item('kyoto-again', 9_000, 'Q-2: Which Kyoto hotel, now with Granvia?');
    expect(sessionQnTargets(at(q2, again), japlan.id).get('Q-2')?.id).toBe('kyoto-again');
    const both = item('both', 9_000, 'Q-7, Q-8: Two picks');
    expect([...sessionQnTargets(at(both), japlan.id).keys()].sort()).toEqual(['Q-7', 'Q-8']);
  });

  it('reads a title with no separator after its Q-n, and ignores a Q-n further in', () => {
    const bare = item('bare', 1_000, 'Q-14 Approve the dark-mode plan (r3)?');
    const inside = item('inside', 2_000, 'Follow up on Q-2?');
    expect([...sessionQnTargets(at(bare, inside), japlan.id).keys()]).toEqual(['Q-14']);
  });
});

describe('qnSegments', () => {
  const known = new Set(['Q-2', 'Q-3', 'Q-4']);

  it('splits a message around each mention of an open Q-n', () => {
    expect(qnSegments('Next: your picks on Q-2, Q-3 and Q-4.', known)).toEqual([
      { text: 'Next: your picks on ' },
      { text: 'Q-2', qn: 'Q-2' },
      { text: ', ' },
      { text: 'Q-3', qn: 'Q-3' },
      { text: ' and ' },
      { text: 'Q-4', qn: 'Q-4' },
      { text: '.' },
    ]);
  });

  it('leaves a Q-n that is not open here as plain text', () => {
    expect(qnSegments('Q-1 is answered; Q-2 waits.', known)).toEqual([
      { text: 'Q-1 is answered; ' },
      { text: 'Q-2', qn: 'Q-2' },
      { text: ' waits.' },
    ]);
  });

  it('never links part of a longer number or word', () => {
    expect(qnSegments('Q-22 and FAQ-2 and Q-2x', known)).toEqual([{ text: 'Q-22 and FAQ-2 and Q-2x' }]);
  });

  it('returns the text whole when it names none, or nothing is open', () => {
    expect(qnSegments('Nothing here.', known)).toEqual([{ text: 'Nothing here.' }]);
    expect(qnSegments('Q-2 waits.', new Set())).toEqual([{ text: 'Q-2 waits.' }]);
    expect(qnSegments('', known)).toEqual([]);
  });
});

describe('the Session header pill', () => {
  it('says how many approvals it opens', () => {
    expect(sessionApprovalsLabel(1)).toBe('Open 1 approval');
    expect(sessionApprovalsLabel(3)).toBe('Open 3 approvals');
  });

  it('spells out Approvals where the bar has room, and shrinks to icon and count on a narrow phone', () => {
    expect(sessionPillShowsLabel({ barWidth: 393, textScale: 1 })).toBe(true);
    expect(sessionPillShowsLabel({ barWidth: 360, textScale: 1 })).toBe(false);
    // Larger text needs a wider bar for the word.
    expect(sessionPillShowsLabel({ barWidth: 393, textScale: 1.3 })).toBe(false);
    expect(sessionPillShowsLabel({ barWidth: 800, textScale: 1.3 })).toBe(true);
    // Before the bar is measured the pill stays compact, so the title is never pushed off for a frame.
    expect(sessionPillShowsLabel({ barWidth: null, textScale: 1 })).toBe(false);
  });
});

describe('approvalPager in a Session', () => {
  it('names the Session\'s list under the count', () => {
    expect(approvalPager(['merge', 'ryokan', 'kyoto'], 'ryokan', 'waiting', 'session')).toEqual({ count: '2 of 3', list: 'in this Session', spoken: 'Approvals, 2 of 3 in this Session. Back' });
    expect(approvalPager(['merge'], 'merge', 'waiting')).toEqual({ count: '1 of 1', list: 'waiting', spoken: 'Approvals, 1 of 1 waiting. Back' });
  });
});
