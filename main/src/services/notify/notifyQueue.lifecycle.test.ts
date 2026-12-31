import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyAnswer, type NotifyCardsOnStatus, type NotifyItem, type NotifyQuestion, type NotifyResult, type NotifySource } from '../../../../shared/types/notify';
import { receiptLine } from '../../../../shared/approvalReceipts';
import { ApprovalStore } from '../approvals/approvalStore';
import { cardsOnStatus, NotifyQueue, type NotifyQueueEnvironment } from './notifyQueue';
import type { MachineState } from '../../../../shared/types/machineConnections';

const DAY = 24 * 60 * 60_000;
const session = { id: 's1', name: 'Sales', paneId: 'sp', orchestrator: true };
const orchestrator: NotifySource = { name: 'Session: Sales', agent: 'Claude', paneId: 'sp', panelId: 'orch', session };
const worker: NotifySource = { name: 'workos-sso', agent: 'Claude', paneId: 'wp', panelId: 'w1', session: { id: 's1', name: 'Sales', paneId: 'sp' } };
/** Asked from outside Pane: nothing could take a late answer. */
const outside: NotifySource = { name: 'scripts', agent: 'Claude' };
const ask = (title: string): NotifyQuestion => ({ ui: 'ask', title });

describe('NotifyQueue with its store', () => {
  let db: Database.Database;
  let store: ApprovalStore;
  let typed: Array<[string, string]>;
  let gone: Map<string, string>;
  let tabState: 'delivered' | 'busy' | 'gone' | 'unsupported' | 'outdated';
  let using: boolean;

  const queueWith = (extra: Partial<NotifyQueueEnvironment> = {}) => new NotifyQueue({
    // The floating strip is off by default; these tests are about it.
    settings: () => ({ ...DEFAULT_NOTIFY_SETTINGS }),
    showOutsideSupported: true,
    shortcutRegistered: () => true,
    instructionFiles: () => [],
    machine: 'mini',
    store,
    askerGone: (item: NotifyItem) => gone.get(item.source.panelId ?? ''),
    inUse: () => using,
    typeIntoTab: async (panelId, text) => {
      if (tabState === 'delivered') typed.push([panelId, text]);
      return tabState;
    },
    ...extra,
  });
  const item = (queue: NotifyQueue, id: string) => queue.snapshot().items.find(candidate => candidate.id === id);

  beforeEach(() => {
    vi.useFakeTimers();
    db = new Database(':memory:');
    store = new ApprovalStore(db, 'mini');
    typed = [];
    gone = new Map();
    tabState = 'delivered';
    using = true;
  });
  afterEach(() => {
    db.close();
    vi.useRealTimers();
  });

  it('a correction and a close still owed to a busy tab are typed after a restart, once, a correction after its answer', async () => {
    const before = queueWith();
    void before.ask({ question: ask('Q-5: which region?'), source: orchestrator, id: 'q5' });
    void before.ask({ question: ask('Q-6: which size?'), source: worker, id: 'q6' });
    before.dispose();
    // Their calls ended with that Pane, so every line below goes to a tab.
    const queue = queueWith();
    tabState = 'busy';
    queue.run({ type: 'answer', id: 'q5', answer: { text: 'us-east' } });
    await vi.advanceTimersByTimeAsync(3_000);
    queue.run({ type: 'override', id: 'q5', answer: { text: 'eu-west' } });
    queue.run({ type: 'close', id: 'q6' });
    await vi.advanceTimersByTimeAsync(3_000);
    queue.dispose();
    expect(typed).toEqual([]);

    tabState = 'delivered';
    const restarted = queueWith();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed.filter(([panelId]) => panelId === 'orch').map(([, text]) => text)).toEqual(['answer: Q-5 → us-east (by you)', 'correction: Q-5 → eu-west (by you)']);
    expect(typed.filter(([panelId]) => panelId === 'w1').map(([, text]) => text)).toEqual(['closed: Q-6 (by you)']);
    restarted.dispose();

    typed = [];
    queueWith().sweep();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([]);
  });

  describe('lines saved for a busy tab', () => {
    const LINES = 'owed-tab-lines';
    // SAFETY: the queue saves its lines as an array of records that each hold the line's text.
    const savedLines = () => JSON.parse(store.meta(LINES) ?? '[]') as Array<{ text: string }>;
    /** Two cards of one tab, whose calls ended with an earlier Pane, so what happens to them is typed. */
    const twoCards = () => {
      const before = queueWith();
      void before.ask({ question: ask('Q-5: which region?'), source: orchestrator, id: 'q5' });
      void before.ask({ question: ask('Q-6: which size?'), source: orchestrator, id: 'q6' });
      before.dispose();
      tabState = 'busy';
      return queueWith();
    };
    const restart = async (queue: NotifyQueue) => {
      queue.dispose();
      tabState = 'delivered';
      const next = queueWith();
      await vi.advanceTimersByTimeAsync(3_000);
      return next;
    };

    it('go out after a restart in the order they were said, a close before a later answer', async () => {
      const queue = twoCards();
      queue.run({ type: 'close', id: 'q5' });
      await vi.advanceTimersByTimeAsync(1_000);
      queue.run({ type: 'answer', id: 'q6', answer: { text: 'large' } });
      await vi.advanceTimersByTimeAsync(3_000);
      await restart(queue);
      expect(typed.map(([, text]) => text)).toEqual(['closed: Q-5 (by you)', 'answer: Q-6 → large (by you)']);
    });

    it('go out after the answer when both were said in the same millisecond', async () => {
      const queue = twoCards();
      queue.run({ type: 'answer', id: 'q6', answer: { text: 'large' } });
      await vi.advanceTimersByTimeAsync(3_000);
      queue.run({ type: 'override', id: 'q6', answer: { text: 'small' } });
      expect(savedLines()).toMatchObject([{ at: item(queue, 'q6')?.resolvedAt }]);
      await restart(queue);
      expect(typed.map(([, text]) => text)).toEqual(['answer: Q-6 → large (by you)', 'correction: Q-6 → small (by you)']);
    });

    it('are saved, and let go of, by the next sweep when a write failed', async () => {
      const queue = twoCards();
      const failing = vi.spyOn(store, 'setMeta').mockImplementation(() => { throw new Error('database is locked'); });
      queue.run({ type: 'close', id: 'q5' });
      expect(savedLines()).toEqual([]);
      failing.mockRestore();
      queue.sweep();
      expect(savedLines()).toMatchObject([{ text: 'closed: Q-5 (by you)' }]);

      await vi.advanceTimersByTimeAsync(1);
      const failingAgain = vi.spyOn(store, 'setMeta').mockImplementation(() => { throw new Error('database is locked'); });
      tabState = 'delivered';
      queue.flushTabMessages();
      await vi.advanceTimersByTimeAsync(1);
      expect(typed).toEqual([['orch', 'closed: Q-5 (by you)']]);
      expect(savedLines()).toHaveLength(1);
      failingAgain.mockRestore();
      queue.sweep();
      expect(savedLines()).toEqual([]);
      await restart(queue);
      expect(typed).toHaveLength(1);
    });

    it('are never replaced by a write that could not read them', async () => {
      const queue = twoCards();
      queue.run({ type: 'close', id: 'q5' });
      await vi.advanceTimersByTimeAsync(1);
      const unreadable = vi.spyOn(store, 'meta').mockImplementation(() => { throw new Error('disk I/O error'); });
      queue.run({ type: 'close', id: 'q6' });
      unreadable.mockRestore();
      expect(savedLines()).toMatchObject([{ text: 'closed: Q-5 (by you)' }]);
      queue.sweep();
      expect(savedLines()).toHaveLength(2);
    });

    it('are typed without a damaged one among them', async () => {
      const queue = twoCards();
      queue.run({ type: 'close', id: 'q5' });
      store.setMeta(LINES, JSON.stringify([{ savedId: 'x', text: 7 }, ...savedLines()]));
      await restart(queue);
      expect(typed).toEqual([['orch', 'closed: Q-5 (by you)']]);
      expect(savedLines()).toEqual([]);
    });

    it('do not stop Pane when all of them are damaged, and new ones are saved again', async () => {
      const queue = twoCards();
      store.setMeta(LINES, '[{"savedId":');
      queue.run({ type: 'close', id: 'q5' });
      expect(savedLines()).toHaveLength(1);
      await restart(queue);
      expect(typed).toEqual([['orch', 'closed: Q-5 (by you)']]);
    });

    it('are kept apart for two Pane processes on one table', async () => {
      const first = twoCards();
      const second = queueWith();
      first.run({ type: 'close', id: 'q5' });
      second.run({ type: 'close', id: 'q6' });
      expect(savedLines().map(line => line.text)).toEqual(['closed: Q-5 (by you)', 'closed: Q-6 (by you)']);
      await vi.advanceTimersByTimeAsync(1);
      tabState = 'delivered';
      first.sweep();
      await vi.advanceTimersByTimeAsync(1);
      expect(typed).toEqual([['orch', 'closed: Q-5 (by you)']]);
      expect(savedLines().map(line => line.text)).toEqual(['closed: Q-6 (by you)']);
    });

    it('are dropped once their tab is gone, or after 7 days of waiting for it', async () => {
      const queue = twoCards();
      queue.run({ type: 'close', id: 'q5' });
      await vi.advanceTimersByTimeAsync(1);
      tabState = 'gone';
      queue.sweep();
      await vi.advanceTimersByTimeAsync(1);
      expect(savedLines()).toEqual([]);

      tabState = 'busy';
      queue.run({ type: 'close', id: 'q6' });
      await vi.advanceTimersByTimeAsync(1);
      vi.setSystemTime(Date.now() + 6 * DAY);
      queue.sweep();
      expect(savedLines()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      vi.setSystemTime(Date.now() + DAY + 1_000);
      queue.sweep();
      expect(savedLines()).toEqual([]);
      await restart(queue);
      expect(typed).toEqual([]);
    });

    it('do not say a card closed once the person reopened it', async () => {
      const queue = twoCards();
      queue.run({ type: 'close', id: 'q5' });
      queue.run({ type: 'close', id: 'q6' });
      await vi.advanceTimersByTimeAsync(1);
      queue.run({ type: 'reopen', id: 'q5' });
      expect(savedLines().map(line => line.text)).toEqual(['closed: Q-6 (by you)']);
      await restart(queue);
      expect(typed).toEqual([['orch', 'closed: Q-6 (by you)']]);
    });

    it('do not say a card closed when the person reopened it during a try that did not get in', async () => {
      twoCards().dispose();
      const tried: string[] = [];
      let endTry = () => {};
      const queue = queueWith({ typeIntoTab: (_panelId, text) => new Promise((resolve) => { tried.push(text); endTry = () => resolve('busy'); }) });
      queue.run({ type: 'close', id: 'q5' });
      queue.run({ type: 'reopen', id: 'q5' });
      endTry();
      await vi.advanceTimersByTimeAsync(1);
      queue.flushTabMessages();
      expect(tried).toEqual(['closed: Q-5 (by you)']);
      expect(savedLines()).toEqual([]);
      await restart(queue);
      expect(typed).toEqual([]);
    });
  });

  it.each([
    ['is typed once its Undo time is over', false],
    ['closes the card when the person takes it back', true],
  ])('a pick made just before the worker reports again %s', async (_what, undone) => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: which region?', source: worker, at: Date.now() });
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'us-east' } });
    queue.endWorkerQuestion('in-1', 'the worker moved on');
    expect(item(queue, 'in-1')?.state).toBe('sent');
    if (undone) queue.run({ type: 'undo', id: 'in-1' });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual(undone ? [] : [['w1', 'answer: earlier question "Q-1: which region?" → us-east (by you)']]);
    expect(item(queue, 'in-1')).toMatchObject(undone ? { state: 'expired', closed: { by: 'pane', reason: 'the worker moved on' } } : { state: 'answered' });
  });

  it.each(['busy', 'unsupported', 'gone'] as const)('a reply whose tab turns out %s as the worker reports again becomes the answer, and the card ends', async (outcome) => {
    let land = (_outcome: typeof outcome): void => undefined;
    const queue = queueWith({ typeIntoTab: (panelId, text) => { typed.push([panelId, text]); return new Promise(resolve => { land = resolve; }); } });
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: which region?', source: worker, at: Date.now() });
    queue.run({ type: 'answer', id: 'in-1', answer: { picks: [], text: 'us-east' } });
    queue.endWorkerQuestion('in-1', 'the worker moved on');
    expect(item(queue, 'in-1')?.state).toBe('waiting');
    land(outcome);
    await vi.advanceTimersByTimeAsync(1);
    expect(item(queue, 'in-1')).toMatchObject({ state: 'answered', answerSummary: 'us-east' });
    queue.sweep();
    queue.flushTabMessages();
    await vi.advanceTimersByTimeAsync(1);
    expect(typed.at(-1)).toEqual(['w1', 'answer: earlier question "Q-1: which region?" → us-east (by you)']);
  });

  it('an unread reply that becomes the answer as the orchestrator acknowledges the question still needs its own D-n', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: which region?', source: worker, at: Date.now() });
    tabState = 'busy';
    queue.run({ type: 'answer', id: 'in-1', answer: { picks: [], text: 'us-east' } });
    await vi.advanceTimersByTimeAsync(1);
    // The orchestrator decided by itself, before it saw the reply.
    queue.recordDecision('in-1', 'D-12');
    queue.endWorkerQuestion('in-1', 'its orchestrator dealt with it', true);
    expect(item(queue, 'in-1')).toMatchObject({ state: 'answered', answerSummary: 'us-east' });
    expect(item(queue, 'in-1')?.decision).toBeUndefined();
    expect(store.unrecordedAnswers('s1').map(({ id }) => id)).toEqual(['in-1']);
  });

  it('a typed reply the busy worker has not read yet is its answer when the worker reports again', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: which region?', source: worker, at: Date.now() });
    tabState = 'busy';
    queue.run({ type: 'answer', id: 'in-1', answer: { picks: [], text: 'us-east, and keep a copy in eu-west' } });
    await vi.advanceTimersByTimeAsync(3_000);
    queue.endWorkerQuestion('in-1', 'the worker moved on');
    expect(receiptLine(item(queue, 'in-1')!)).toBe('Answered by you · not delivered to workos-sso yet');

    tabState = 'delivered';
    queue.flushTabMessages();
    await vi.advanceTimersByTimeAsync(3_000);
    queue.sweep();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([['w1', 'answer: earlier question "Q-1: which region?" → us-east, and keep a copy in eu-west (by you)']]);
    expect(receiptLine(item(queue, 'in-1')!)).toBe('Answered by you');
  });

  it('an answer still in its Undo time when the worker reports again is typed, in place of an unread reply', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: which region?', source: worker, at: Date.now() });
    tabState = 'busy';
    queue.run({ type: 'answer', id: 'in-1', answer: { picks: [], text: 'which is cheaper?' } });
    await vi.advanceTimersByTimeAsync(1_000);
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'us-east' } });
    queue.endWorkerQuestion('in-1', 'the worker moved on');
    await vi.advanceTimersByTimeAsync(3_000);
    tabState = 'delivered';
    queue.sweep();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([['w1', 'answer: earlier question "Q-1: which region?" → us-east (by you)']]);
  });

  it('a reply being typed as the worker reports again is heard once and becomes the answer', async () => {
    let land = (_outcome: 'delivered'): void => undefined;
    const queue = queueWith({ typeIntoTab: (panelId, text) => { typed.push([panelId, text]); return new Promise(resolve => { land = resolve; }); } });
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: which region?', source: worker, at: Date.now() });
    queue.run({ type: 'answer', id: 'in-1', answer: { picks: [], text: 'us-east' } });
    queue.endWorkerQuestion('in-1', 'the worker moved on');
    land('delivered');
    await vi.advanceTimersByTimeAsync(3_000);
    queue.sweep();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([['w1', 'reply: Q-1 → "us-east" (by you)']]);
    expect(item(queue, 'in-1')).toMatchObject({ state: 'answered', answerSummary: 'us-east' });
  });

  describe('an answer that goes out after its worker asked something else under the same number', () => {
    const asks = (queue: NotifyQueue, id: string, question: string) => queue.addWorkerQuestion({ id, question, source: worker, at: Date.now() });
    const named = 'answer: earlier question "Q-7: keep the old logo?" → Yes (by you)';

    it.each<[string, typeof tabState, NotifyAnswer, number]>([
      ['a pick in its Undo time', 'delivered', { text: 'Yes' }, 0],
      ['a typed reply the busy tab has not taken', 'busy', { picks: [], text: 'Yes' }, 1],
      ['a pick already waiting for the busy tab', 'busy', { text: 'Yes' }, 3_000],
    ])('names the question it belongs to: %s', async (_what, tab, answer, wait) => {
      const queue = queueWith();
      asks(queue, 'in-1', 'Q-7: keep the old logo?');
      tabState = tab;
      queue.run({ type: 'answer', id: 'in-1', answer });
      await vi.advanceTimersByTimeAsync(wait);
      queue.endWorkerQuestion('in-1', 'the worker moved on');
      asks(queue, 'in-2', 'Q-7: keep the old name?');
      await vi.advanceTimersByTimeAsync(3_000);
      tabState = 'delivered';
      queue.flushTabMessages();
      await vi.advanceTimersByTimeAsync(1);
      expect(typed).toEqual([['w1', named]]);
      expect(item(queue, 'in-2')?.state).toBe('waiting');

      queue.run({ type: 'answer', id: 'in-2', answer: { text: 'No' } });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(typed.at(-1)).toEqual(['w1', 'answer: Q-7 → No (by you)']);
    });

    it.each([['in its Undo time', 0], ['waiting for the busy tab', 3_000]])('names it after a restart too: %s', async (_what, wait) => {
      const before = queueWith();
      asks(before, 'in-1', 'Q-7: keep the old logo?');
      tabState = 'busy';
      before.run({ type: 'answer', id: 'in-1', answer: { text: 'Yes' } });
      await vi.advanceTimersByTimeAsync(wait);
      before.endWorkerQuestion('in-1', 'the worker moved on');
      before.dispose();
      tabState = 'delivered';
      queueWith();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(typed).toEqual([['w1', named]]);
    });

    it('leaves a card whose answer already arrived, or that has none, as it is', async () => {
      const queue = queueWith();
      asks(queue, 'in-1', 'Q-7: keep the old logo?');
      asks(queue, 'in-2', 'Q-8: keep the old name?');
      queue.run({ type: 'answer', id: 'in-1', answer: { text: 'Yes' } });
      await vi.advanceTimersByTimeAsync(3_000);
      queue.run({ type: 'close', id: 'in-2' });
      await vi.advanceTimersByTimeAsync(1);
      for (const id of ['in-1', 'in-2']) queue.endWorkerQuestion(id, 'the worker moved on');
      expect(typed).toEqual([['w1', 'answer: Q-7 → Yes (by you)'], ['w1', 'closed: Q-8 (by you)']]);
      expect(queue.snapshot().items.map(({ askedEarlier }) => askedEarlier)).toEqual([undefined, undefined]);
    });
  });

  it('a card Pane withdraws stops waiting, says why, and stays closed after a restart', async () => {
    const queue = queueWith();
    const result = queue.ask({ question: { ui: 'options', title: 'Disk almost full', choices: [{ label: 'Not now' }] }, source: { name: 'Pane', agent: 'Pane' }, id: 'disk-1' });
    queue.withdraw('disk-1', 'free disk is back above the warning line');
    await expect(result).resolves.toMatchObject({ unavailable: 'free disk is back above the warning line' });
    const closed = { state: 'expired', closed: { by: 'pane', reason: 'free disk is back above the warning line' } };
    expect(item(queue, 'disk-1')).toMatchObject(closed);
    expect(queue.snapshot().queue).toEqual([]);
    queue.dispose();
    expect(item(queueWith(), 'disk-1')).toMatchObject(closed);
  });

  it('a card whose asker has no tab, such as a removed profile run, ends at the next start instead of waiting', () => {
    const before = queueWith();
    void before.ask({ question: { ui: 'options', title: 'Ship it?', choices: [{ label: 'Yes' }, { label: 'No' }], optionsOnly: true }, source: { name: 'greenfield run', agent: 'Pane profile', paneId: 'p1' }, id: 'run-card' });
    expect(item(before, 'run-card')).toMatchObject({ state: 'waiting' });

    const after = queueWith();
    expect(item(after, 'run-card')).toMatchObject({ state: 'expired', closed: { by: 'pane', reason: 'the asker stopped waiting' } });
    expect(after.snapshot().queue).toEqual([]);
    expect(store.readItem('run-card')?.state).toBe('expired');
  });

  it('with To-dos removed, keeps the cards To-dos raised as they were saved, through restarts and clean-ups, and shows none of them', () => {
    const before = queueWith();
    const todo = { number: 1, title: 'Invoice PDFs', kind: 'review' as const };
    // To-dos raised this one itself, so no tab is behind it; the other's tab is gone.
    void before.ask({ question: { ...ask('Review it'), todo }, source: { name: 'T-1', agent: 'Pane' }, id: 'review' });
    void before.ask({ question: { ...ask('Which region?'), todo: { ...todo, kind: 'question' } }, source: worker, id: 'question' });
    gone.set('w1', 'its tab closed');
    const saved = [store.readItem('review'), store.readItem('question')];
    expect(saved).toMatchObject([{ state: 'waiting' }, { state: 'waiting' }]);

    for (let start = 0; start < 2; start += 1) {
      const after = queueWith({ todosOff: () => true });
      after.upgradeCleanup();
      vi.advanceTimersByTime(8 * DAY);
      after.sweep();
      expect(after.snapshot()).toMatchObject({ queue: [], items: [] });
      after.dispose();
    }
    expect([store.readItem('review'), store.readItem('question')]).toEqual(saved);
  });

  it('J6: an item outlives a restart, and its answer goes to the tab once', async () => {
    const before = queueWith();
    void before.ask({ question: ask('Q-5: ship?'), source: orchestrator });
    const [{ id }] = before.snapshot().items;
    before.dispose();

    const after = queueWith();
    expect(item(after, id)).toMatchObject({ state: 'waiting', originKind: 'orchestrator', connected: { kind: 'session', id: 's1' } });
    expect(after.snapshot().queue).toEqual([id]);
    after.run({ type: 'answer', id, answer: { text: 'Yes' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([['orch', 'answer: Q-5 → Yes (by you)']]);
    expect(item(after, id)).toMatchObject({ state: 'answered', delivered: { via: 'tab' }, answeredBy: { by: 'you' } });
    after.sweep();
    await vi.advanceTimersByTimeAsync(1);
    expect(typed).toHaveLength(1);
  });

  it('hands a busy worker answer to the relay on ack and leaves it out of the queue after restart', async () => {
    const queue = queueWith();
    tabState = 'busy';
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: which region?', source: worker, at: Date.now() });
    const relay = queue.ask({ relays: 'in-1', source: orchestrator, question: ask('Q-1: which region?') });
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'us-east' } });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(relay).resolves.toMatchObject({ answer: 'us-east' });
    queue.recordDecision('in-1', 'D-1');
    queue.endWorkerQuestion('in-1', 'its orchestrator dealt with it', true);
    expect(store.readItem('in-1')).toMatchObject({ decision: 'D-1', undelivered: { reason: 'the worker tab did not become ready' } });
    tabState = 'delivered';
    queue.sweep();
    queue.dispose();
    queueWith();
    await vi.advanceTimersByTimeAsync(1);
    expect(typed).toEqual([]);
  });

  it('keeps trying a busy worker when its orchestrator gets events, since that one never reads the inbox', async () => {
    const queue = queueWith({ takesEvents: panelId => panelId === 'orch' });
    tabState = 'busy';
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: which region?', source: worker, at: Date.now() });
    const relay = queue.ask({ relays: 'in-1', source: orchestrator, question: ask('Q-1: which region?') });
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'us-east' } });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(relay).resolves.toMatchObject({ answer: 'us-east' });
    await vi.advanceTimersByTimeAsync(60_000);
    queue.sweep();
    await vi.advanceTimersByTimeAsync(1);
    expect(store.readItem('in-1')?.undelivered).toBeUndefined();
    tabState = 'delivered';
    queue.sweep();
    queue.sweep();
    await vi.advanceTimersByTimeAsync(1);
    expect(typed).toEqual([['w1', 'answer: Q-1 → us-east (by you)']]);
  });

  it.each([false, true])('reports an answer behind a busy close for a relay without a tab (restart %s)', async restart => {
    let queue = queueWith();
    tabState = 'busy';
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: ship?', source: worker, at: Date.now() });
    queue.run({ type: 'close', id: 'in-1' });
    queue.addWorkerQuestion({ id: 'in-2', question: 'Q-2: region?', source: worker, at: Date.now() });
    const relay = queue.ask({ relays: 'in-2', source: outside, question: ask('Q-2: region?') });
    queue.run({ type: 'answer', id: 'in-2', answer: { text: 'us-east' } });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(relay).resolves.toMatchObject({ answer: 'us-east' });
    if (restart) {
      queue.dispose();
      queue = queueWith();
    }
    await vi.advanceTimersByTimeAsync(30_000);
    queue.sweep();
    await vi.advanceTimersByTimeAsync(1);
    expect(store.readItem('in-2')?.undelivered?.reason).toBe('the worker tab did not become ready');
    tabState = 'delivered';
    queue.sweep();
    await vi.advanceTimersByTimeAsync(1);
    expect(typed).toEqual([['w1', 'closed: Q-1 (by you)']]);
  });

  it('keeps watching the staged answer through ack and records the late take once', async () => {
    const writes: string[] = [];
    const queue = queueWith({ typeIntoTab: async (_panel, text, _pane, staged) => {
      if (staged) return 'delivered';
      writes.push(text);
      return 'staged';
    } });
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: which region?', source: worker, at: Date.now() });
    void queue.ask({ relays: 'in-1', source: orchestrator, question: ask('Q-1: which region?') });
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'us-east' } });
    await vi.advanceTimersByTimeAsync(3_000);
    queue.endWorkerQuestion('in-1', 'its orchestrator dealt with it', true);
    queue.sweep();
    await vi.advanceTimersByTimeAsync(1);
    expect(store.readItem('in-1')?.delivered?.via).toBe('tab');
    expect(writes).toEqual(['answer: Q-1 → us-east (by you)']);
  });

  it('holds an answer for a busy tab, then types it when the tab is at its prompt', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run the script?', source: worker, at: Date.now() });
    tabState = 'busy';
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'Go' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([]);
    expect(item(queue, 'in-1')?.delivered).toBeUndefined();
    tabState = 'delivered';
    queue.flushTabMessages();
    await vi.advanceTimersByTimeAsync(1);
    expect(typed).toEqual([['w1', 'answer: Q-39 → Go (by you)']]);
    expect(item(queue, 'in-1')?.delivered?.via).toBe('tab');
  });

  it('ends an answer that can never be typed, says why, and does not try again after a restart', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-7: which region?', source: worker, at: Date.now() });
    tabState = 'gone';
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'eu-west' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(item(queue, 'in-1')?.delivered).toBeUndefined();
    expect(item(queue, 'in-1')?.undelivered?.reason).toBe('its tab closed');
    queue.dispose();

    let tries = 0;
    const after = queueWith({ typeIntoTab: async () => { tries += 1; return 'delivered'; } });
    after.sweep();
    await vi.advanceTimersByTimeAsync(10);
    expect(tries).toBe(0);
    after.dispose();
  });

  it("says when Pane can't see what runs in the asking tab", async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-8: retry?', source: worker, at: Date.now() });
    tabState = 'unsupported';
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'Yes' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([]);
    expect(item(queue, 'in-1')?.undelivered?.reason).toBe("Pane can't see what runs in its tab");
    queue.dispose();
  });

  it("says to update Pane on the asking tab's machine when that Pane is too old to type into it", async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-8: retry?', source: worker, at: Date.now() });
    tabState = 'outdated';
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'Yes' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([]);
    expect(item(queue, 'in-1')?.undelivered?.reason).toBe('the Pane on its machine is too old to type into its tab; update Pane there');
    queue.dispose();
  });

  it('does not spin on a tab that stays busy: two messages owed wait for its next idle', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: a?', source: worker, at: Date.now() });
    queue.addWorkerQuestion({ id: 'in-2', question: 'Q-2: b?', source: worker, at: Date.now() });
    let tries = 0;
    const busy = queueWith({ typeIntoTab: async () => { tries += 1; return 'busy'; } });
    busy.run({ type: 'answer', id: 'in-1', answer: { text: 'x' } });
    busy.run({ type: 'answer', id: 'in-2', answer: { text: 'y' } });
    await vi.advanceTimersByTimeAsync(3_010);
    expect(tries).toBeLessThanOrEqual(2);
    queue.dispose();
    busy.dispose();
  });

  it('delivers everything owed to one tab in order once it takes them', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: a?', source: worker, at: Date.now() });
    queue.addWorkerQuestion({ id: 'in-2', question: 'Q-2: b?', source: worker, at: Date.now() });
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'x' } });
    await vi.advanceTimersByTimeAsync(3_010);
    queue.run({ type: 'close', id: 'in-2', reason: 'done' });
    await vi.advanceTimersByTimeAsync(10);
    expect(typed.map(([, text]) => text)).toEqual(['answer: Q-1 → x (by you)', 'closed: Q-2 (by you): done']);
  });

  it('J6: Pane stopping its server does not close what is waiting', async () => {
    const before = queueWith();
    const controller = new AbortController();
    void before.ask({ question: ask('Q-5: ship?'), source: orchestrator }, controller.signal);
    const [{ id }] = before.snapshot().items;
    before.prepareForQuit();
    controller.abort();
    before.dispose();
    expect(store.readItem(id)?.state).toBe('waiting');
    expect(queueWith().snapshot().queue).toEqual([id]);
  });

  it('clears the inbox item of a worker question closed because its asker is gone', () => {
    const gonePanels: string[] = [];
    const queue = queueWith({ workerQuestionGone: id => gonePanels.push(id) });
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: a?', source: worker, at: Date.now() });
    gone.set('w1', 'the asking tab was closed');
    queue.sweep();
    expect(gonePanels).toEqual(['in-1']);
  });

  it('types an answer as one line, whatever it holds', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-1: a?', source: worker, at: Date.now() });
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'yes\nrm -rf\u0003x' } });
    await vi.advanceTimersByTimeAsync(3_001);
    expect(typed[0][1]).toBe('answer: Q-1 → yes rm -rf x (by you)');
  });

  it('J7: a worker question is answerable at once, and rings after the grace, not before', async () => {
    const queue = queueWith();
    const chimes = vi.fn();
    queue.on('chime', chimes);
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    const first = queue.snapshot();
    // Quiet until it rings: answerable in Approvals, not in the round (F-6).
    expect(first.queue).toEqual([]);
    expect(first.hidden).toEqual(['in-1']);
    expect(first.strip).toBeNull();
    expect(item(queue, 'in-1')).toMatchObject({ ui: 'ask', originKind: 'worker', quiet: true });
    expect(chimes).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(chimes).toHaveBeenCalledTimes(1);
    expect(queue.snapshot().strip).toEqual({ kind: 'question', itemId: 'in-1' });
  });

  it('J8: a relay improves the same card and its call waits; the answer reaches the worker and the orchestrator', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    const relayed = queue.ask({ relays: 'in-1', question: { ui: 'options', title: 'Q-39: run the script?', choices: [{ label: 'Run', recommended: true }, { label: 'Stop' }] }, source: orchestrator });
    expect(queue.snapshot().items).toHaveLength(1);
    expect(item(queue, 'in-1')).toMatchObject({ ui: 'options', quiet: undefined, source: { name: 'workos-sso' } });
    queue.run({ type: 'answer', id: 'in-1', answer: { choice: 'Run' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await relayed).toEqual({ answer: 'Run' });
    expect(typed).toEqual([['w1', 'answer: Q-39 → Run (by you)']]);
    expect(queue.recordDecision('in-1', 'D-147')).toBe(true);
    expect(item(queue, 'in-1')?.decision).toBe('D-147');
  });

  it('a card posted without waiting returns its id at once, and its answer and a relayed one reach an orchestrator that gets events', async () => {
    const collected: string[] = [];
    const queue = queueWith({ takesEvents: panelId => panelId === 'orch', answerCollected: id => collected.push(id) });
    const posted = await queue.ask({ question: ask('Q-40: ship?'), source: orchestrator, returnAfterMs: 0 });
    expect(posted).toMatchObject({ waiting: true });
    const id = 'id' in posted ? posted.id : '';
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    expect(await queue.ask({ relays: 'in-1', question: ask('Q-39: run the script?'), source: orchestrator, returnAfterMs: 0 })).toMatchObject({ waiting: true, id: 'in-1' });
    queue.run({ type: 'answer', id, answer: { text: 'yes' } });
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'run' } });
    await vi.advanceTimersByTimeAsync(3_010);
    expect(typed.sort()).toEqual([['orch', 'answer: Q-39 → run (by you)'], ['orch', 'answer: Q-40 → yes (by you)'], ['w1', 'answer: Q-39 → run (by you)']]);
    await queue.ask({ resume: id, source: orchestrator });
    expect(collected).toEqual([`${id}:1:`]);
  });

  it('names the version and the reply with each line, so the same words on a new version are not a repeat', async () => {
    const lines: Array<[string | undefined, string]> = [];
    const collected: string[] = [];
    const queue = queueWith({ takesEvents: () => true, answerCollected: key => collected.push(key), typeIntoTab: async (_panelId, text, _paneId, _staged, key) => { lines.push([key, text]); return 'delivered'; } });
    const posted = await queue.ask({ question: ask('Q-41: merge?'), source: orchestrator, returnAfterMs: 0 });
    const id = 'id' in posted ? posted.id : '';
    const say = async (version: number) => {
      queue.run({ type: 'answer', id, version, answer: { picks: [''], text: 'go ahead' } });
      await vi.advanceTimersByTimeAsync(3_010);
    };
    await say(1);
    void queue.update({ panelId: 'orch' }, id, { asked: 'go ahead', whatChanged: 'A check failed since.' }, 0);
    await say(2);
    expect(lines.map(([, text]) => text)).toEqual(['reply: Q-41 → "go ahead" (by you)', 'reply: Q-41 → "go ahead" (by you)']);
    expect(lines[0][0]).toMatch(new RegExp(`^${id}:1:.+`, 'u'));
    expect(lines[1][0]).toMatch(new RegExp(`^${id}:2:.+`, 'u'));
    await queue.ask({ resume: id, source: orchestrator });
    expect(collected).toEqual([`${id}:2:`]);
  });

  it("a relay call that ends lets go of the worker's card, which keeps waiting and still answers the worker", async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    const controller = new AbortController();
    void queue.ask({ relays: 'in-1', question: { ui: 'options', title: 'Q-39: run the script?', choices: [{ label: 'Run', recommended: true }, { label: 'Stop' }] }, source: orchestrator }, controller.signal);
    controller.abort();
    expect(item(queue, 'in-1')).toMatchObject({ state: 'waiting', title: 'Q-39: run the script?' });
    queue.run({ type: 'answer', id: 'in-1', answer: { choice: 'Run' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([['w1', 'answer: Q-39 → Run (by you)']]);
  });

  it('a relay of a worker question asked over 15 minutes ago still waits its full round before returning', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() - 20 * 60_000 });
    let result: unknown;
    void queue.ask({ relays: 'in-1', returnAfterMs: 50_000, question: { ui: 'options', title: 'Q-39: run the script?', choices: [{ label: 'Run', recommended: true }, { label: 'Stop' }] }, source: orchestrator }).then((value) => { result = value; });
    await vi.advanceTimersByTimeAsync(49_000);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(result).toMatchObject({ waiting: true, id: 'in-1' });
    expect(item(queue, 'in-1')).toMatchObject({ state: 'waiting' });
  });

  it('a relay of an item already ended returns unavailable and posts nothing', async () => {
    const queue = queueWith();
    const result = await queue.ask({ relays: 'nope', question: ask('Q-1: x?'), source: orchestrator });
    expect(result).toMatchObject({ unavailable: expect.stringContaining('no waiting worker question') });
    expect(queue.snapshot().items).toEqual([]);
  });

  it('J18: a call from outside Pane that ends closes its item with the reason', async () => {
    const queue = queueWith();
    const controller = new AbortController();
    void queue.ask({ question: ask('Q-2: x?'), source: outside }, controller.signal);
    const [{ id }] = queue.snapshot().items;
    controller.abort();
    expect(item(queue, id)).toMatchObject({ state: 'expired', closed: { by: 'pane', reason: 'the asker stopped waiting' } });
    expect(store.readItem(id)?.closed?.reason).toBe('the asker stopped waiting');
  });

  it("a tab's card outlives its killed call, and the answer is typed into the asking tab", async () => {
    const queue = queueWith();
    const controller = new AbortController();
    void queue.ask({ question: ask('Q-2: ship?'), source: orchestrator }, controller.signal);
    const [{ id }] = queue.snapshot().items;
    controller.abort();
    await vi.advanceTimersByTimeAsync(60_000);
    queue.sweep();
    expect(item(queue, id)).toMatchObject({ state: 'waiting' });
    expect(item(queue, id)?.closed).toBeUndefined();
    expect(queue.snapshot().queue).toEqual([id]);

    queue.run({ type: 'answer', id, answer: { text: 'Yes' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([['orch', 'answer: Q-2 → Yes (by you)']]);
    expect(item(queue, id)).toMatchObject({ state: 'answered', delivered: { via: 'tab' } });
    // A later --resume still gets the answer.
    expect(await queue.ask({ resume: id, source: orchestrator })).toEqual({ answer: 'Yes' });
  });

  it("a tab's card whose call was killed closes once its tab is gone, not before", async () => {
    const queue = queueWith();
    const controller = new AbortController();
    void queue.ask({ question: ask('Q-2: ship?'), source: orchestrator }, controller.signal);
    const [{ id }] = queue.snapshot().items;
    controller.abort();
    queue.sweep();
    expect(item(queue, id)?.state).toBe('waiting');
    gone.set('orch', 'the asking tab was closed');
    queue.sweep();
    expect(item(queue, id)).toMatchObject({ state: 'expired', closed: { by: 'pane', reason: 'the asking tab was closed' } });
    expect(typed).toEqual([]);
  });

  it('an answer given between resume rounds is typed into the tab at once, and a later resume still gets it', async () => {
    const queue = queueWith();
    const first = queue.ask({ question: ask('Q-2: ship?'), source: orchestrator, returnAfterMs: 50_000 });
    await vi.advanceTimersByTimeAsync(50_000);
    const waiting = await first;
    const id = 'id' in waiting ? waiting.id : '';
    queue.run({ type: 'answer', id, answer: { text: 'Yes' } });
    // No call waits, and the asker may never resume: the tab gets it once the Undo hold ends.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([['orch', 'answer: Q-2 → Yes (by you)']]);
    expect(item(queue, id)).toMatchObject({ state: 'answered', delivered: { via: 'tab' } });
    await vi.advanceTimersByTimeAsync(30_000);
    queue.sweep();
    await vi.advanceTimersByTimeAsync(1);
    expect(typed).toHaveLength(1);
    expect(await queue.ask({ resume: id, source: orchestrator })).toMatchObject({ answer: 'Yes' });
  });

  it('a resume that takes the answer first drops its line still waiting for a busy tab, and records delivery by call', async () => {
    const queue = queueWith();
    const first = queue.ask({ question: ask('Q-2: ship?'), source: orchestrator, returnAfterMs: 50_000 });
    await vi.advanceTimersByTimeAsync(50_000);
    const waiting = await first;
    const id = 'id' in waiting ? waiting.id : '';
    tabState = 'busy';
    queue.run({ type: 'answer', id, answer: { text: 'Yes' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(item(queue, id)?.delivered).toBeUndefined();
    expect(await queue.ask({ resume: id, source: orchestrator })).toMatchObject({ answer: 'Yes' });
    expect(item(queue, id)).toMatchObject({ state: 'answered', delivered: { via: 'call' } });
    tabState = 'delivered';
    queue.sweep();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(typed).toEqual([]);
  });

  it("review F-2: an orchestrator's resumed relay takes the answer, and the worker's busy tab still gets its line", async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    const relay = queue.ask({ relays: 'in-1', returnAfterMs: 50_000, question: { ui: 'options', title: 'Q-39: run the script?', choices: [{ label: 'Run', recommended: true }, { label: 'Stop' }] }, source: orchestrator });
    await vi.advanceTimersByTimeAsync(50_000);
    expect(await relay).toMatchObject({ waiting: true, id: 'in-1' });
    tabState = 'busy';
    queue.run({ type: 'answer', id: 'in-1', answer: { choice: 'Run' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await queue.ask({ resume: 'in-1', source: orchestrator })).toEqual({ answer: 'Run' });
    expect(item(queue, 'in-1')?.delivered).toBeUndefined();
    tabState = 'delivered';
    queue.flushTabMessages();
    await vi.advanceTimersByTimeAsync(1);
    expect(typed).toEqual([['w1', 'answer: Q-39 → Run (by you)']]);
    expect(item(queue, 'in-1')?.delivered?.via).toBe('tab');
  });

  it('--close: the asking tab withdraws its own card, its open call hears it, and nothing is typed', async () => {
    const queue = queueWith();
    let result: unknown;
    void queue.ask({ question: ask('Q-2: ship?'), source: orchestrator }).then((value) => { result = value; });
    const [{ id }] = queue.snapshot().items;
    expect(queue.withdrawByAsker({ paneId: 'sp', panelId: 'orch' }, 'Q-2')).toEqual({ closed: true, id });
    await vi.advanceTimersByTimeAsync(1);
    expect(item(queue, id)).toMatchObject({ state: 'expired', closed: { by: 'pane', reason: 'its asker withdrew it' } });
    expect(store.readItem(id)?.closed?.reason).toBe('its asker withdrew it');
    expect(result).toMatchObject({ unavailable: 'You withdrew this question.' });
    expect(queue.snapshot().queue).toEqual([]);
    expect(typed).toEqual([]);
  });

  it('--close is refused for another tab, a relayed worker card, and a card already answered', async () => {
    const queue = queueWith();
    void queue.ask({ question: ask('Q-2: ship?'), source: orchestrator });
    expect(() => queue.withdrawByAsker({ paneId: 'wp', panelId: 'w1' }, 'Q-2')).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_NOT_READER' }));
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    expect(() => queue.withdrawByAsker({ paneId: 'sp', panelId: 'orch' }, 'Q-39')).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_NOT_READER' }));
    const [{ id }] = queue.snapshot().items.filter(candidate => candidate.title === 'Q-2: ship?');
    queue.run({ type: 'answer', id, answer: { text: 'Yes' } });
    expect(() => queue.withdrawByAsker({ paneId: 'sp', panelId: 'orch' }, 'Q-2')).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_ANSWERED' }));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(() => queue.withdrawByAsker({ paneId: 'sp', panelId: 'orch' }, 'Q-2')).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_GONE' }));
    expect(item(queue, 'in-1')?.state).toBe('waiting');
  });

  it('a close between resume rounds reaches the tab too', async () => {
    const queue = queueWith();
    const first = queue.ask({ question: ask('Q-2: ship?'), source: orchestrator, returnAfterMs: 50_000 });
    await vi.advanceTimersByTimeAsync(50_000);
    const waiting = await first;
    const id = 'id' in waiting ? waiting.id : '';
    queue.run({ type: 'close', id });
    await vi.advanceTimersByTimeAsync(1);
    expect(typed).toEqual([['orch', 'closed: Q-2 (by you)']]);
  });

  it('J17: the sweep closes what its asker left, without telling the asker', async () => {
    const queue = queueWith();
    void queue.ask({ question: ask('Q-2: x?'), source: orchestrator });
    const [{ id }] = queue.snapshot().items;
    gone.set('orch', 'Session archived');
    queue.sweep();
    await vi.advanceTimersByTimeAsync(1);
    expect(item(queue, id)).toMatchObject({ state: 'expired', closed: { by: 'pane', reason: 'Session archived' } });
    expect(queue.snapshot().queue).toEqual([]);
    expect(typed).toEqual([]);
  });

  it('leaves a saved item alone when its tab sits idle: only an open call can be abandoned', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    queue.panelStatus('w1', true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(item(queue, 'in-1')?.state).toBe('waiting');
  });

  it('does not bring back a worker question already answered and off the list', async () => {
    const before = queueWith();
    before.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    before.run({ type: 'answer', id: 'in-1', answer: { text: 'Go' } });
    await vi.advanceTimersByTimeAsync(3_001);
    before.dispose();
    await vi.advanceTimersByTimeAsync(2 * DAY);
    const after = queueWith();
    after.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() - 2 * DAY });
    expect(after.snapshot().queue).toEqual([]);
    expect(store.readItem('in-1')?.state).toBe('answered');
  });

  it('J18: a worker that moved on closes its card', () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    queue.endWorkerQuestion('in-1', 'the worker moved on');
    expect(item(queue, 'in-1')?.closed?.reason).toBe('the worker moved on');
  });

  it('J19: the same tab asking the same Q-n after a restart joins the card', async () => {
    const before = queueWith();
    void before.ask({ question: ask('Q-5: ship?'), source: orchestrator });
    const [{ id }] = before.snapshot().items;
    before.dispose();
    const after = queueWith();
    const again = after.ask({ question: ask('Q-5: ship it?'), source: orchestrator });
    expect(after.snapshot().items.map(candidate => candidate.id)).toEqual([id]);
    after.run({ type: 'answer', id, answer: { text: 'Yes' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await again).toEqual({ answer: 'Yes' });
    expect(typed).toEqual([]);
    expect(item(after, id)?.delivered?.via).toBe('call');
  });

  it('J23: three days unanswered goes stale: hidden, never rings, still answerable', async () => {
    const queue = queueWith();
    void queue.ask({ question: ask('Q-2: old?'), source: orchestrator });
    const [{ id }] = queue.snapshot().items;
    await vi.advanceTimersByTimeAsync(3 * DAY);
    queue.sweep();
    expect(item(queue, id)?.staleSince).toBeDefined();
    expect(queue.snapshot().hidden).toEqual([id]);
    expect(queue.snapshot().strip).toBeNull();
    // The Answer-all round and its shortcut skip it, as the counts do.
    expect(queue.snapshot().queue).toEqual([]);
    expect(queue.hasWaiting()).toBe(false);
    queue.run({ type: 'answer', id, answer: { text: 'x' } });
    expect(item(queue, id)?.state).toBe('sent');
  });

  it('keeps an updated stale approval in Waiting for three full days', async () => {
    const queue = queueWith();
    void queue.ask({ question: ask('Q-2: ship?'), source: orchestrator });
    const [{ id }] = queue.snapshot().items;
    await vi.advanceTimersByTimeAsync(4 * DAY);
    queue.sweep();
    expect(item(queue, id)?.staleSince).toBeDefined();

    void queue.update({ panelId: 'orch' }, id, { asked: '', whatChanged: 'Checks passed' });
    await vi.advanceTimersByTimeAsync(60_000);
    queue.sweep();
    expect(queue.snapshot().queue).toEqual([id]);
    await vi.advanceTimersByTimeAsync(3 * DAY - 60_001);
    queue.sweep();
    expect(queue.snapshot().queue).toEqual([id]);
    await vi.advanceTimersByTimeAsync(1);
    queue.sweep();
    expect(item(queue, id)?.staleSince).toBeDefined();
    expect(queue.snapshot().hidden).toEqual([id]);
  });

  it('J24: closing tells an open call, or a tab with no call', async () => {
    const queue = queueWith();
    const call = queue.ask({ question: ask('Q-2: x?'), source: orchestrator });
    const [{ id }] = queue.snapshot().items;
    queue.run({ type: 'close', id });
    expect(await call).toMatchObject({ unavailable: 'The person closed this question.' });
    expect(item(queue, id)?.closed).toMatchObject({ by: 'you' });
    expect(typed).toEqual([]);

    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    queue.run({ type: 'close', id: 'in-1' });
    await vi.advanceTimersByTimeAsync(1);
    expect(typed).toEqual([['w1', 'closed: Q-39 (by you)']]);
  });

  it('closes waiting for the same tab reach it as one line, still one line when the reason has a newline', async () => {
    const queue = queueWith();
    tabState = 'busy';
    for (const n of [39, 40, 41]) {
      queue.addWorkerQuestion({ id: `in-${n}`, question: `Q-${n}: run?`, source: worker, at: Date.now() });
      queue.run({ type: 'close', id: `in-${n}`, reason: 'loop run\nreviewed' });
    }
    await vi.advanceTimersByTimeAsync(1);
    tabState = 'delivered';
    queue.flushTabMessages();
    await vi.advanceTimersByTimeAsync(1);
    expect(typed).toEqual([['w1', 'closed: Q-39, Q-40, Q-41 (by you): loop run reviewed']]);
  });

  it('J27: Answered holds 24 hours, while the store keeps the record', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    queue.run({ type: 'answer', id: 'in-1', answer: { text: 'Go' } });
    await vi.advanceTimersByTimeAsync(DAY + 3_001);
    expect(item(queue, 'in-1')).toBeUndefined();
    expect(store.answeredRecord('s1').map(saved => saved.id)).toEqual(['in-1']);
  });

  it('a stale item the person reopens waits in the open, and counts its three days from the Reopen', async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-40: still needed?', source: worker, at: Date.now() });
    await vi.advanceTimersByTimeAsync(4 * DAY);
    queue.sweep();
    queue.run({ type: 'close', id: 'in-1', reason: 'stale' });
    queue.run({ type: 'reopen', id: 'in-1' });
    queue.sweep();
    expect(item(queue, 'in-1')?.staleSince).toBeUndefined();
    expect(queue.snapshot().hidden).toEqual([]);
    await vi.advanceTimersByTimeAsync(3 * DAY);
    queue.sweep();
    expect(item(queue, 'in-1')?.staleSince).toBeDefined();
  });

  it('refuses to reopen an item asked from outside Pane: its call ended, so no one would get the answer', () => {
    const queue = queueWith();
    const controller = new AbortController();
    void queue.ask({ question: ask('Q-41: outside?'), source: { name: 'scripts', agent: 'Claude' } }, controller.signal);
    const [{ id }] = queue.snapshot().items;
    queue.run({ type: 'close', id });
    expect(() => queue.run({ type: 'reopen', id })).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_ASKER_GONE' }));
    expect(item(queue, id)?.state).toBe('expired');
  });

  it('a reopened item says who reopened it and what it reversed, and a device names where', () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    queue.run({ type: 'close', id: 'in-1', reason: 'stale' });
    queue.runRemote({ type: 'reopen', id: 'in-1' }, 'iPhone', null);
    expect(item(queue, 'in-1')?.reopened).toMatchObject({ by: 'you', device: 'iPhone', closedBy: 'you', closedReason: 'stale' });
    expect(new ApprovalStore(db, 'mini').readItem('in-1')?.reopened?.closedBy).toBe('you');
  });

  it('J30: a row another writer already claimed beats this one, and memory takes its version, even one Autopilot answered before it was removed', () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    const row = store.readItem('in-1');
    if (!row) throw new Error('The worker question was not saved.');
    store.claim({ ...row, state: 'answered', resolvedAt: Date.now(), answeredBy: { by: 'autopilot', because: 'first' }, answeredOn: 'studio' });
    expect(() => queue.run({ type: 'answer', id: 'in-1', answer: { text: 'late' } })).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_ANSWERED', message: 'Already answered by Autopilot on studio. Nothing was sent.' }));
    expect(store.readItem('in-1')?.answeredBy?.because).toBe('first');
  });

  it('J25: the upgrade closes what its asker left and offers the rest on one card', async () => {
    const queue = queueWith();
    void queue.ask({ question: ask('dead'), source: { ...worker, panelId: 'dead' } });
    void queue.ask({ question: ask('alive'), source: worker });
    const [dead, alive] = queue.snapshot().items;
    gone.set('dead', 'the asking tab was closed');
    queue.upgradeCleanup();
    expect(item(queue, dead.id)?.closed?.reason).toBe('closed on upgrade: the asking tab was closed');
    const summary = queue.snapshot().items.find(candidate => candidate.summaryOf);
    if (!summary) throw new Error('No summary card.');
    expect(summary).toMatchObject({ title: '1 older approval is still waiting', summaryOf: [alive.id] });
    queue.run({ type: 'answer', id: summary.id, answer: { choice: 'Close all' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(item(queue, alive.id)?.closed?.by).toBe('you');
  });

  it('J4: an idle computer shows no strip and plays no chime, for its own or another machine\'s item', () => {
    using = false;
    const queue = queueWith();
    const chimes = vi.fn();
    queue.on('chime', chimes);
    queue.setPaneFocused(true);
    void queue.ask({ question: ask('Q-2: x?'), source: orchestrator });
    queue.setRemote('b', { machine: 'book', online: true, state: { machine: 'book', epoch: 'e', revision: 1, enabled: true, items: [], queue: [], hidden: [] } });
    const waiting: NotifyItem = { id: 'r1', ui: 'ask', title: 'remote', state: 'waiting', createdAt: Date.now(), source: { name: 'x', agent: 'Claude' } };
    queue.setRemote('b', { machine: 'book', online: true, state: { machine: 'book', epoch: 'e', revision: 2, enabled: true, items: [waiting], queue: ['r1'], hidden: [] } });
    expect(chimes).not.toHaveBeenCalled();
    expect(queue.snapshot().stripSurface).toBeNull();
    using = true;
    queue.pollInUse();
    expect(queue.snapshot().stripSurface).toBe('pane');
    const another = { ...waiting, id: 'r2' };
    queue.setRemote('b', { machine: 'book', online: true, state: { machine: 'book', epoch: 'e', revision: 3, enabled: true, items: [waiting, another], queue: ['r1', 'r2'], hidden: [] } });
    expect(chimes).toHaveBeenCalledTimes(1);
  });

  it('Show cards on another machine that reads this one: no strip and no chime here, the list keeps every item, and an in-use computer alerts again once it stops reading', () => {
    let cardsOn: NotifyCardsOnStatus = { kind: 'elsewhere', name: 'book' };
    const queue = queueWith({ cardsOn: () => cardsOn });
    const chimes = vi.fn();
    queue.on('chime', chimes);
    queue.setPaneFocused(true);
    void queue.ask({ question: ask('Q-2: x?'), source: orchestrator });
    const waiting: NotifyItem = { id: 'r1', ui: 'ask', title: 'remote', state: 'waiting', createdAt: Date.now(), source: { name: 'x', agent: 'Claude' } };
    const remote = (items: NotifyItem[], revision: number) => queue.setRemote('b', { machine: 'book', online: true, state: { machine: 'book', epoch: 'e', revision, enabled: true, items, queue: items.map(entry => entry.id), hidden: [] } });
    remote([], 1);
    remote([waiting], 2);

    expect(chimes).not.toHaveBeenCalled();
    expect(queue.snapshot().stripSurface).toBeNull();
    expect(queue.snapshot().queue).toHaveLength(2);
    expect(queue.snapshot().cardsOn).toEqual({ kind: 'elsewhere', name: 'book' });

    cardsOn = { kind: 'not-connected', name: 'book' };
    queue.pollInUse();
    expect(queue.snapshot().stripSurface).toBe('pane');
    void queue.ask({ question: ask('Q-3: y?'), source: orchestrator });
    expect(chimes).toHaveBeenCalledTimes(1);
  });

  describe('system notifications while Pane is in the background', () => {
    const background = () => queueWith({ settings: () => DEFAULT_NOTIFY_SETTINGS });
    const titles = (queue: NotifyQueue) => queue.takeUnannounced().map(entry => entry.title);
    const waiting: NotifyItem = { id: 'r1', ui: 'ask', title: 'remote', state: 'waiting', createdAt: 0, source: { name: 'x', agent: 'Claude' } };
    const share = (queue: NotifyQueue, revision: number, ...items: NotifyItem[]) => queue.setRemote('b', { machine: 'book', online: true, state: { machine: 'book', epoch: 'e', revision, enabled: true, items, queue: items.map(entry => entry.id), hidden: [] } });

    it('holds a question for a person who is away until they are back, and only once', () => {
      using = false;
      const queue = background();
      void queue.ask({ question: ask('Q-2: x?'), source: orchestrator });
      expect(titles(queue)).toEqual([]);
      using = true;
      expect(titles(queue)).toEqual(['Q-2: x?']);
      expect(titles(queue)).toEqual([]);
    });

    it('announces a Claude prompt once when it arrives and once when its snooze ends', () => {
      const queue = background();
      void queue.ask({ id: 'p1', question: { ui: 'options', title: 'Run npm test?', choices: [{ label: 'Yes' }, { label: 'No' }], agentPrompt: { yes: 'Yes', no: 'No' } }, source: worker });
      expect(titles(queue)).toEqual(['Run npm test?']);
      queue.run({ type: 'remind', id: 'p1', after: '10m' });
      expect(titles(queue)).toEqual([]);
      vi.advanceTimersByTime(10 * 60_000);
      expect(titles(queue)).toEqual(['Run npm test?']);
    });

    it('announces another machine\'s snooze end, new version and nearly full disk, and nothing about its memory', () => {
      const queue = background();
      const chimes = vi.fn();
      queue.on('chime', chimes);
      share(queue, 1, { ...waiting, snoozedUntil: 1 });
      share(queue, 2, waiting);
      expect(titles(queue)).toEqual(['remote']);
      share(queue, 3, { ...waiting, readyAgain: 5 });
      share(queue, 4, { ...waiting, readyAgain: 5 });
      expect(titles(queue)).toEqual(['remote']);
      expect(chimes).not.toHaveBeenCalled();

      const health = (id: string, kind: 'disk' | 'memory', level: 'warning' | 'critical'): NotifyItem => ({ ...waiting, id, title: `${kind} ${level}`, machineHealth: { kind, level, hostname: 'book', rows: [], agentPrompt: '' } });
      share(queue, 5, health('d1', 'disk', 'warning'), health('d2', 'disk', 'critical'), health('m1', 'memory', 'critical'));
      expect(titles(queue)).toEqual(['disk critical']);
      expect(queue.snapshot().items.map(entry => entry.title)).toEqual(['disk warning', 'disk critical']);
      expect(queue.snapshot().queue).toEqual(['b:d1', 'b:d2']);
      // This computer's own nearly full disk has its own alert, even with a machine linked.
      void queue.ask({ question: { ui: 'options', title: 'Disk is almost full', choices: [{ label: 'Not now' }], machineHealth: { kind: 'disk', level: 'critical', hostname: 'mini', rows: [], agentPrompt: '' } }, source: { name: 'Pane', agent: 'Pane' } });
      expect(titles(queue)).toEqual([]);
    });
  });

  it('Show cards on this machine still waits for it to be in use (D-6)', () => {
    using = false;
    const queue = queueWith({ cardsOn: () => ({ kind: 'here' }) });
    const chimes = vi.fn();
    queue.on('chime', chimes);
    queue.setPaneFocused(true);
    void queue.ask({ question: ask('Q-2: x?'), source: orchestrator });
    expect(chimes).not.toHaveBeenCalled();
    expect(queue.snapshot().stripSurface).toBeNull();
    using = true;
    queue.pollInUse();
    expect(queue.snapshot().stripSurface).toBe('pane');
  });

  describe('cardsOnStatus', () => {
    const MINI = 'a1b2-mini';
    const BOOK = { id: 'c3d4-book', name: 'qa-macbook' };
    const config = (cardsOn: typeof BOOK | null) => ({ machineId: MINI, notify: { cardsOn } });
    const NOW = Date.parse('2026-11-12T20:00:00.000Z');
    const saved = (status: MachineState['status'], onlineSince = '2026-11-12T19:50:00.000Z'): MachineState[] => [
      { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null, installId: MINI },
      { id: 'profile-7', label: 'MacBook', kind: 'remote', status, offlineSince: null, installId: BOOK.id, onlineSince },
    ];
    const reading = (machineId: string) => machineId === BOOK.id;
    const nobody = () => false;

    it.each([
      ['nothing picked', config(null), reading, saved('online'), { kind: 'any' }],
      ['this machine picked', { ...config(null), notify: { cardsOn: { id: MINI, name: 'mini' } } }, nobody, saved('online'), { kind: 'here' }],
      ['the picked machine reads this one', config(BOOK), reading, saved('online'), { kind: 'elsewhere', name: 'MacBook' }],
      ['the picked machine answers but hasn\'t saved this one', config(BOOK), nobody, saved('online'), { kind: 'not-added', name: 'MacBook' }],
      ['the picked machine is offline', config(BOOK), nobody, saved('offline'), { kind: 'not-connected', name: 'MacBook' }],
      ['the picked machine dropped off but its stream here is still half-open', config(BOOK), reading, saved('offline'), { kind: 'not-connected', name: 'MacBook' }],
      ['the picked machine came online seconds ago and may still be reconnecting to this one', config(BOOK), nobody, saved('online', '2026-11-12T19:59:40.000Z'), { kind: 'not-connected', name: 'MacBook' }],
      ['the picked machine isn\'t saved here', config(BOOK), nobody, [], { kind: 'not-connected', name: 'qa-macbook' }],
    ])('%s', (_case, appConfig, readsHere, machines, expected) => {
      expect(cardsOnStatus(appConfig, readsHere, machines, NOW)).toEqual(expected);
    });
  });

  it('J26: a receipt names a machine as this screen\'s picker does', () => {
    const queue = queueWith();
    const state = (answeredOn: string): NotifyItem => ({ id: 'r1', ui: 'ask', title: 'x', state: 'answered', answeredOn, createdAt: Date.now(), source: { name: 'x', agent: 'Claude' } });
    const show = (answeredOn: string, revision: number) => queue.setRemote('b', { machine: 'MacBook', online: true, state: { machine: 'qa-macbook', epoch: 'e', revision, enabled: true, items: [state(answeredOn)], queue: [], hidden: [] } });
    show('qa-macbook', 1);
    expect(item(queue, 'b:r1')?.answeredOn).toBe('MacBook');
    show('mini', 2);
    expect(item(queue, 'b:r1')?.answeredOn).toBeUndefined();
    show("Parsa's iPhone", 3);
    expect(item(queue, 'b:r1')?.answeredOn).toBe("Parsa's iPhone");
  });

  it('J1: turning Approvals off ends open calls, and hides saved items until it comes back', async () => {
    let enabled = true;
    const settings = () => ({ ...DEFAULT_NOTIFY_SETTINGS, enabled });
    const queue = queueWith({ settings });
    const call: Promise<NotifyResult> = queue.ask({ question: ask('Q-2: x?'), source: orchestrator });
    queue.addWorkerQuestion({ id: 'in-1', question: 'Q-39: run?', source: worker, at: Date.now() });
    enabled = false;
    queue.turnOff();
    expect(await call).toMatchObject({ unavailable: 'Approvals were turned off in Pane.' });
    expect(queue.snapshot().queue).toEqual([]);
    expect(item(queue, 'in-1')).toBeUndefined();
    enabled = true;
    expect(item(queue, 'in-1')?.state).toBe('waiting');
  });

  it('touches the store the same few times per sweep with 500 or 5,000 waiting items', () => {
    const sweepStatements = (waiting: number) => {
      const statements: string[] = [];
      const counted = new Database(':memory:', { verbose: sql => statements.push(String(sql)) });
      store = new ApprovalStore(counted, 'mini');
      counted.transaction(() => {
        for (let index = 0; index < waiting; index += 1) {
          store.saveItem({ id: `row-${index}`, ui: 'ask', title: `t${index}`, state: 'waiting', createdAt: Date.now(), source: worker });
        }
      })();
      const queue = queueWith();
      expect(queue.snapshot().queue).toHaveLength(waiting);
      statements.length = 0;
      queue.sweep();
      const swept = [...statements];
      queue.dispose();
      counted.close();
      return swept;
    };
    // Items that need no change cost the sweep no reads or writes: its one statement is the retention prune.
    const few = sweepStatements(500);
    expect(few).toEqual([expect.stringMatching(/^DELETE FROM approvals WHERE ended_at/u)]);
    expect(sweepStatements(5_000)).toEqual(few);
  });
});
