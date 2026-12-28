import { describe, expect, it } from 'vitest';
import type { NotifyItem } from '../../../../shared/types/notify';
import type { OrchestrationActivity, OrchestrationPaneOverview, OrchestrationSessionOverview, SessionStatusFile } from '../../../../shared/types/orchestrationSession';
import { boardDuration, boardProgress, boardRowNote, sessionBoard, type SessionBoard } from '../../../../shared/sessionBoard';

const at = (time: string) => `2026-03-02T${time}:00.000Z`;
const ms = (time: string) => Date.parse(at(time));

type PanelState = OrchestrationPaneOverview['panels'][number]['state'];
const pane = (paneId: string, name: string, state: PanelState, more: Partial<OrchestrationPaneOverview> = {}): OrchestrationPaneOverview => ({
  paneId, name, archived: false, missing: false,
  panels: [{ panelId: `${paneId}-agent`, title: 'Claude', type: 'terminal', state, initialized: true }],
  ...more,
});
const pr = (number: number, more: Partial<NonNullable<OrchestrationPaneOverview['pr']>> = {}): Pick<OrchestrationPaneOverview, 'pr'> =>
  ({ pr: { number, url: `https://github.com/acme/shop/pull/${number}`, state: 'open', ...more } });
const entry = (paneId: string, kind: OrchestrationActivity['kind'], time: string, message = ''): OrchestrationActivity =>
  ({ id: `${paneId}-${kind}-${time}`, kind, message, at: at(time), source: 'agent', paneId, panelId: `${paneId}-agent` });
const report = (paneId: string, state: 'ready' | 'blocked' | 'failed' | 'done', time: string, more: Partial<NonNullable<OrchestrationPaneOverview['report']>> = {}) =>
  ({ report: { state, reportedAt: at(time), panelId: `${paneId}-agent`, ...more } });
const approval = (id: string, title: string, time: string, source: Partial<NotifyItem['source']>): NotifyItem =>
  ({ id, ui: 'options', title, state: 'waiting', createdAt: ms(time), source: { name: 'worker', agent: 'Claude', ...source } });
const status = (more: Partial<SessionStatusFile>): SessionStatusFile => ({ items: [], done: [], decisions: [], pages: [], ...more });

function board(facts: Partial<OrchestrationSessionOverview>, approvals: NotifyItem[] = []): SessionBoard {
  return sessionBoard({
    // SAFETY: The board reads nothing from the Session's record.
    session: {} as OrchestrationSessionOverview['session'],
    status: 'working', panes: [], activity: [], refreshedAt: at('12:00'), ...facts,
  }, approvals);
}

describe('the step a piece of work is on', () => {
  it('shows a new progress line when a worker takes up work after its last result', () => {
    const worker = pane('a', 'Checkout', 'idle', report('a', 'done', '10:00'));
    worker.panels[0].progress = 'Testing 9 of 21';
    const result = board({ panes: [worker] });
    expect(result.work[0].waitsOn).toBe('agent');
    expect(boardRowNote(result.work[0])).toBe('Testing 9 of 21 · No PR yet');
  });

  it('keeps a failure visible when a different tab has progress', () => {
    const worker = pane('a', 'Checkout', 'idle', report('a', 'failed', '10:00'));
    worker.panels.push({ panelId: 'other', title: 'Tests', state: 'idle', initialized: true, progress: 'Testing' });
    expect(board({ panes: [worker] }).stuck).toMatchObject([{ name: 'Checkout' }]);
  });

  it('follows its pull request: none is Build, unpassed checks Test, passed checks Review, merged Done', () => {
    const result = board({ panes: [
      pane('a', 'Gift cards', 'working'),
      pane('b', 'Tax fix', 'idle', pr(818, { checks: 'pending' })),
      pane('c', 'Receipts', 'idle', pr(815, { checks: 'failed' })),
      pane('d', 'Reorder button', 'working', pr(812, { checks: 'passed' })),
      pane('e', 'Store hours', 'idle', pr(801, { state: 'merged', endedAt: at('09:40') })),
    ] });
    expect(result.work.map(row => [row.name, row.step])).toEqual([
      ['Gift cards', 'build'], ['Tax fix', 'test'], ['Receipts', 'test'], ['Reorder button', 'review'],
    ]);
    expect(result.done).toMatchObject([{ label: 'Store hours #801', outcome: 'merged', at: ms('09:40') }]);
    expect(boardProgress(result)).toBe('Live, 1 of 5 done');
  });

  it("takes the agent's own step when it is further along, or when there is no pull request", () => {
    const result = board({
      panes: [pane('a', 'a', 'working'), pane('b', 'b', 'idle', pr(1, { checks: 'passed' })), pane('c', 'c', 'working', pr(2, { checks: 'passed' }))],
      statusFile: status({ items: [
        { name: 'Address book', paneId: 'a', step: 'plan' },
        { name: 'Order search', paneId: 'b', step: 'merge' },
        { name: 'Wish list', paneId: 'c', step: 'plan' },
      ] }),
    });
    expect(result.work.map(row => [row.name, row.step])).toEqual([['Address book', 'plan'], ['Order search', 'merge'], ['Wish list', 'review']]);
  });

  it('reads an older Pane, which sends no pull request watch or status file', () => {
    const result = board({ panes: [pane('a', 'Order search', 'idle', { git: { state: 'clean', prNumber: 809, prState: 'OPEN' } }), pane('b', 'Old fix', 'idle', { git: { state: 'clean', prNumber: 7, prState: 'MERGED' } })] });
    expect(result.work).toMatchObject([{ name: 'Order search', step: 'test', waitsOn: 'idle', pr: { number: 809 } }]);
    expect(result.done).toMatchObject([{ label: 'Old fix #7', outcome: 'merged' }]);
    expect(result.since).toBeUndefined();
  });
});

describe('who a piece of work waits on', () => {
  it('waits on you while its Pane has an open approval, from when it was asked', () => {
    const result = board({ panes: [pane('a', 'gift-cards', 'blocked')], statusFile: status({ items: [{ name: 'Gift cards', paneId: 'a' }] }) },
      [approval('n1', 'Can one gift card pay for two orders?', '11:18', { paneId: 'a' })]);
    expect(result.work).toMatchObject([{ waitsOn: 'you', since: ms('11:18') }]);
    expect(result.waiting).toEqual([{ approvalId: 'n1', name: 'Gift cards', question: 'Can one gift card pay for two orders?', since: ms('11:18') }]);
    expect(result.stuck).toEqual([]);
  });

  it('waits on the agent once you replied, while it reads the reply', () => {
    const replied = { ...approval('n1', 'Merge it?', '11:18', { paneId: 'a' }), reply: { id: 'r1', text: 'Make it green', at: ms('11:30'), state: 'reading' as const } };
    const result = board({ panes: [pane('a', 'Gift cards', 'idle', report('a', 'blocked', '11:18', { question: 'Merge it?' }))] }, [replied]);
    expect(result.waiting).toEqual([]);
    expect(result.work).toMatchObject([{ waitsOn: 'agent', since: ms('11:30') }]);
  });

  it('waits on the agent while an answer can still be undone, not stuck on the question it answers', () => {
    const held = { ...approval('n1', 'Merge it?', '11:18', { paneId: 'a' }), state: 'sent' as const };
    const result = board({ panes: [pane('a', 'Gift cards', 'idle', report('a', 'blocked', '11:18', { question: 'Merge it?' }))] }, [held]);
    expect(result).toMatchObject({ waiting: [], stuck: [], work: [{ waitsOn: 'agent' }] });
  });

  it("gives the orchestrator's own question to the piece whose pull request it names", () => {
    const result = board({ panes: [pane('a', 'Order search', 'idle', pr(809, { checks: 'passed' })), pane('b', 'Other', 'working', pr(80))] },
      [approval('n1', 'Merge #809?', '09:50', { paneId: 'lead', session: { id: 's', name: 'Shop', paneId: 'lead', orchestrator: true } })]);
    expect(result.work.map(row => [row.name, row.waitsOn])).toEqual([['Order search', 'you'], ['Other', 'agent']]);
    expect(result.waiting[0].name).toBe('Orchestrator');
  });

  it('is stuck on a failure report, with its reason, until the agent takes up work again', () => {
    const failed = pane('a', 'Receipt emails', 'idle', report('a', 'failed', '11:22', { summary: 'Its email test failed three times.\nLog below.' }));
    const activity = [entry('a', 'working', '11:00'), entry('a', 'report', '11:22'), entry('a', 'working', '11:22'), entry('a', 'idle', '11:23')];
    expect(board({ panes: [failed], activity }).stuck).toMatchObject([
      { name: 'Receipt emails', since: ms('11:22'), reason: 'Its email test failed three times.', opens: { paneId: 'a', panelId: 'a-agent' } },
    ]);
    const resumed = { ...failed, panels: [{ ...failed.panels[0], state: 'working' as const }] };
    const again = board({ panes: [resumed], activity: [...activity, entry('a', 'working', '11:40')] });
    expect(again.stuck).toEqual([]);
    expect(again.work).toMatchObject([{ waitsOn: 'agent', since: ms('11:40') }]);
  });

  it('stays stuck through a restart of Pane, when the tab reads as working for a moment', () => {
    const failed = pane('a', 'Receipt emails', 'idle', report('a', 'failed', '11:22'));
    const restarted = { ...entry('a', 'idle', '12:00'), at: new Date(ms('12:00') + 4_000).toISOString() };
    const activity = [entry('a', 'report', '11:22'), entry('a', 'idle', '11:23'), entry('a', 'working', '12:00')];
    expect(board({ panes: [failed], activity: [...activity, restarted] }).stuck).toHaveLength(1);
    expect(board({ panes: [{ ...failed, panels: [{ ...failed.panels[0], state: 'unknown' }] }], activity }).stuck).toHaveLength(1);
  });

  it('never shows a status file sent as the summary as the reason', () => {
    const withSummary = (summary: string) => board({ panes: [pane('a', 'a', 'idle', report('a', 'failed', '11:22', { summary }))] }).stuck[0].reason;
    expect(withSummary('{"state":"failed","failure":"The build never finished."}')).toBe('The build never finished.');
    expect(withSummary('{"state":"failed"}')).toBe('The agent reported that it failed.');
  });

  it('is stuck when an agent is blocked with no question open for you', () => {
    const activity = [entry('a', 'working', '10:00'), entry('a', 'blocked', '10:30')];
    expect(board({ panes: [pane('a', 'a', 'blocked')], activity }).stuck).toMatchObject([{ since: ms('10:30'), opens: { panelId: 'a-agent' } }]);
  });

  it('waits on GitHub once the agent stops and checks still run', () => {
    const activity = [entry('a', 'working', '11:00'), entry('a', 'idle', '11:51')];
    const checking = pr(818, { checks: 'pending', openedAt: at('11:49') });
    expect(board({ panes: [pane('a', 'a', 'idle', checking)], activity }).work).toMatchObject([{ waitsOn: 'github', since: ms('11:51') }]);
    expect(board({ panes: [pane('a', 'a', 'working', checking)], activity: activity.slice(0, 1) }).work).toMatchObject([{ waitsOn: 'agent' }]);
  });

  it('keeps the first moment of a state through a report, and leaves the time out when it is off the record', () => {
    const activity = [entry('a', 'idle', '09:00'), entry('a', 'working', '10:00'), entry('a', 'report', '10:20'), entry('a', 'working', '10:21')];
    expect(board({ panes: [pane('a', 'a', 'working')], activity }).work[0].since).toBe(ms('10:00'));
    expect(board({ panes: [pane('a', 'a', 'working')] }).work[0].since).toBeUndefined();
  });
});

describe('one row per Pane', () => {
  it('names a Pane by the item that links it, keeps an unnamed one, and gives a second item no Pane', () => {
    const result = board({
      panes: [pane('a', 'shop-1', 'working', pr(812)), pane('b', 'shop-2', 'working')],
      statusFile: status({ items: [{ name: 'Reorder button', paneId: 'a' }, { name: 'Reorder copy', paneId: 'a', state: 'blocked', next: 'Needs the new copy.' }] }),
    });
    expect(result.work.map(row => [row.name, row.opens?.paneId, row.waitsOn])).toEqual([
      ['Reorder button', 'a', 'agent'], ['Reorder copy', undefined, 'stuck'], ['shop-2', 'b', 'agent'],
    ]);
    expect(result.stuck).toMatchObject([{ reason: 'Needs the new copy.' }]);
  });

  it('counts finished work once when the status file lists it too', () => {
    const result = board({
      panes: [pane('a', 'Store hours', 'idle', pr(801, { state: 'merged' }))],
      statusFile: status({ done: [{ label: '#801 Store hours on the footer', detail: 'merged 9:40' }, { label: 'Dropped the old banner' }] }),
    });
    expect(result.done.map(entry => entry.label)).toEqual(['#801 Store hours on the footer', 'Dropped the old banner']);
  });

  it('shows a Pane on another machine without a way to open it here', () => {
    const [row] = board({ panes: [pane('a', 'Windows build', 'working', { machine: { id: 'm', label: 'devbox', state: 'unreachable' } })] }).work;
    expect(row.opens).toBeUndefined();
    expect(boardRowNote(row)).toBe('No PR yet · on devbox, unreachable');
  });
});

describe('since the previous visit', () => {
  it('lists only what happened after it, newest first', () => {
    const result = board({
      previousOpenedAt: at('10:30'),
      panes: [
        pane('a', 'Tax fix', 'working', pr(818, { openedAt: at('11:51') })),
        pane('b', 'Receipt emails', 'idle', { ...pr(815, { openedAt: at('10:10') }), ...report('b', 'failed', '11:22') }),
        pane('c', 'Store hours', 'idle', pr(801, { state: 'merged', openedAt: at('08:00'), endedAt: at('09:40') })),
        pane('d', 'Gift cards', 'idle'),
      ],
      activity: [entry('b', 'working', '11:00'), entry('b', 'report', '11:22', 'Worker reported failed.'), entry('a', 'report', '10:20', 'Worker reported ready: PR #818 at abc1234.')],
    }, [approval('n1', 'One card for two orders?', '11:18', { paneId: 'd' })]);
    expect(result.since).toMatchObject({ at: ms('10:30'), news: [
      { at: ms('11:51'), text: 'Tax fix: pull request #818 opened' },
      { at: ms('11:22'), text: 'Receipt emails: the agent reported a failure' },
      { at: ms('11:18'), text: 'Gift cards: asked you a question' },
    ] });
    expect(result.since?.news).toHaveLength(3);
  });

  it('tells a question and the blocked report it came with once', () => {
    const result = board({ previousOpenedAt: at('10:00'), panes: [pane('d', 'Gift cards', 'idle')], activity: [entry('d', 'report', '11:18', 'Worker reported blocked. Question: One card?')] },
      [approval('n1', 'One card?', '11:18', { paneId: 'd' })]);
    expect(result.since?.news.map(news => news.text)).toEqual(['Gift cards: asked a question']);
  });
});

it('says how long in the two largest units', () => {
  const now = ms('12:00');
  const minutes = (count: number) => boardDuration(now - count * 60_000, now);
  expect([0, 42, 60, 130, 24 * 60, 76 * 60].map(minutes)).toEqual(['<1 min', '42 min', '1 h', '2 h 10 min', '1 d', '3 d 4 h']);
});
