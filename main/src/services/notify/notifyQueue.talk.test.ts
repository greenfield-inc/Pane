import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvalHolder, noAnswerYet } from '../../../../shared/approvalStatus';
import { submitCommand, talkLine } from '../../../../shared/approvalTalk';
import { splitAttached } from '../../../../shared/attachedFiles';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyItem, type NotifyQuestion, type NotifySource } from '../../../../shared/types/notify';
import { ApprovalStore } from '../approvals/approvalStore';
import { ASKING_TAB_CLOSED, NotifyQueue, type NotifyQueueEnvironment } from './notifyQueue';

const session = { id: 's1', name: 'Garden', paneId: 'sp', orchestrator: true };
const orchestrator: NotifySource = { name: 'Session: Garden', agent: 'Claude', paneId: 'sp', panelId: 'orch', session };
const worker: NotifySource = { name: 'gift-cards', agent: 'Claude', paneId: 'wp', panelId: 'w1', session: { id: 's1', name: 'Garden', paneId: 'sp' } };
const outside: NotifySource = { name: 'shopfront', agent: 'Codex' };
const layout: NotifyQuestion = { ui: 'options', title: 'Q-20: Which layout?', context: 'For the gift card page.', choices: [{ label: 'Grid', recommended: true }, { label: 'List' }] };
const merge: NotifyQuestion = { ui: 'options', title: 'Q-31: Merge the one-page checkout?', context: 'Every check passed.', choices: [{ label: 'Merge it', recommended: true }, { label: 'Not yet' }] };
const MINUTE = 60_000;

describe('NotifyQueue: comment, or submit and move on', () => {
  let db: Database.Database;
  let store: ApprovalStore;
  let typed: Array<[string, string]>;
  let tabs: Map<string, 'delivered' | 'busy' | 'gone' | 'offline' | 'unconfirmed'>;
  const queueWith = (extra: Partial<NotifyQueueEnvironment> = {}) => new NotifyQueue({
    settings: () => ({ ...DEFAULT_NOTIFY_SETTINGS }), showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [], machine: 'mini', store,
    typeIntoTab: async (panelId, text) => {
      const outcome = tabs.get(panelId) ?? 'delivered';
      if (outcome === 'delivered') typed.push([panelId, text]);
      return outcome;
    },
    ...extra,
  });
  const card = (queue: NotifyQueue, id = 'c1'): NotifyItem => {
    const found = queue.snapshot().items.find(candidate => candidate.id === id);
    if (!found) throw new Error(`No card ${id}`);
    return found;
  };
  /** A card whose call has ended, so its words are typed into its tab. */
  const posted = (question: NotifyQuestion = layout, source = orchestrator, extra: Partial<NotifyQueueEnvironment> = {}) => {
    const first = queueWith();
    void first.ask({ question, source, id: 'c1' });
    first.dispose();
    return queueWith(extra);
  };
  const comment = (queue: NotifyQueue, text: string) => queue.run({ type: 'comment', id: 'c1', text, version: card(queue).version ?? 1 });
  const submit = (queue: NotifyQueue, text: string, picks: string[] = ['']) => queue.run({ type: 'comment', id: 'c1', text, picks, submit: true, version: card(queue).version ?? 1 });
  const pickAlone = (queue: NotifyQueue, picks: string[]) => queue.run({ type: 'answer', id: 'c1', answer: { picks }, version: card(queue).version ?? 1 });
  const settle = () => vi.advanceTimersByTimeAsync(3_000);
  const reply = (queue: NotifyQueue, whatChanged: string, more = {}) => queue.update({ panelId: 'orch' }, 'Q-20', { asked: '', whatChanged, ...more });
  /** The agent's turn ends: at rest now, and still at rest 20 seconds on. */
  const turnEnds = async (queue: NotifyQueue, state: 'idle' | 'stopped' | 'limit' = 'idle') => {
    queue.noteAgent('c1', state);
    await vi.advanceTimersByTimeAsync(21_000);
    queue.noteAgent('c1', state);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    db = new Database(':memory:');
    store = new ApprovalStore(db, 'mini');
    typed = [];
    tabs = new Map();
  });
  afterEach(() => {
    db.close();
    vi.useRealTimers();
  });

  describe('a comment', () => {
    it('is typed once, as not an answer, and leaves the card with its agent', async () => {
      const queue = posted();
      comment(queue, 'Why not the list?');
      expect(card(queue).talk).toMatchObject([{ text: 'Why not the list?', state: 'sending' }]);
      await settle();
      expect(typed).toEqual([['orch', 'comment: Q-20 → "Why not the list?" [not an answer; reply: runpane notify --update Q-20 --what-changed "…" (keep it short; Markdown bold and bullets work)] (by you)']]);
      expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ state: 'delivered' }] });
      expect(card(queue).reply).toBeUndefined();
      expect(approvalHolder(card(queue))).toBe('agent');
      await reply(queue, 'Names wrap on small phones.');
      expect(approvalHolder(card(queue))).toBe('you');
    });

    it('can be answered while its agent has it, and the pick is the answer', async () => {
      const queue = posted();
      comment(queue, 'Why not the list?');
      await settle();
      pickAlone(queue, ['Grid']);
      await settle();
      expect(card(queue).state).toBe('answered');
    });

    it('leaves the strip and the round until it is back', async () => {
      const queue = posted();
      queue.setPaneFocused(true);
      expect(queue.snapshot().hidden).toEqual([]);
      comment(queue, 'Why not the list?');
      await settle();
      expect(queue.snapshot()).toMatchObject({ hidden: ['c1'], strip: null });
      await reply(queue, 'Names wrap on small phones.');
      expect(queue.snapshot().hidden).toEqual([]);
    });

    it('brings a stale or dismissed card back into play', async () => {
      const queue = posted();
      await vi.advanceTimersByTimeAsync(4 * 24 * 60 * MINUTE);
      queue.run({ type: 'dismiss', id: 'c1' });
      queue.sweep();
      comment(queue, 'Why not the list?');
      queue.sweep();
      expect(card(queue).staleSince).toBeUndefined();
      expect(card(queue).dismissedAt).toBeUndefined();
    });

    it('stays with its agent across a restart, until the agent is read again', async () => {
      const queue = posted();
      comment(queue, 'Why not the list?');
      await settle();
      await vi.advanceTimersByTimeAsync(20 * MINUTE);
      queue.noteAgent('c1', 'working');
      queue.dispose();
      const restarted = queueWith();
      expect(approvalHolder(card(restarted))).toBe('agent');
      expect(noAnswerYet(card(restarted))).toBe(true);
      restarted.noteAgent('c1', 'stopped');
      expect(approvalHolder(card(restarted))).toBe('you');
    });

    it('whose agent Pane can no longer see is counted again after 15 minutes', async () => {
      const queue = posted();
      comment(queue, 'Why not the list?');
      await settle();
      queue.noteAgent('c1', undefined);
      expect(approvalHolder(card(queue))).toBe('agent');
      await vi.advanceTimersByTimeAsync(16 * MINUTE);
      queue.noteAgent('c1', undefined);
      expect(approvalHolder(card(queue))).toBe('you');
    });

    it('reaches an open call as a comment, and the same call pattern answers it', async () => {
      const queue = queueWith();
      const call = queue.ask({ question: layout, source: orchestrator, id: 'c1' });
      comment(queue, 'Why not the list?');
      const result = await call;
      expect(result).toMatchObject({ reply: 'Why not the list?', comment: true, id: 'c1' });
      if (!('replyId' in result)) throw new Error('no replyId');
      expect(result.next).toContain(`--update ${result.replyId}`);
      const waiting = queue.update({}, result.replyId, { asked: '', whatChanged: 'Names wrap on small phones.' });
      expect(card(queue).talk?.at(-1)).toMatchObject({ by: 'the Garden orchestrator', text: 'Names wrap on small phones.' });
      queue.run({ type: 'answer', id: 'c1', answer: { choice: 'Grid' } });
      await settle();
      await expect(waiting).resolves.toEqual({ answer: 'Grid' });
      expect(typed).toEqual([]);
    });

    it('answered in words keeps the version; answered with options makes a new one', async () => {
      const queue = posted();
      comment(queue, 'Why not the list?');
      await settle();
      await expect(reply(queue, 'Names wrap on small phones.')).resolves.toMatchObject({ waiting: true });
      expect(card(queue).version ?? 1).toBe(1);
      expect(card(queue).readyAgain).toBeDefined();
      comment(queue, 'And two across?');
      await settle();
      await reply(queue, 'Two across fits.', { choices: [{ label: 'Grid, two across', was: 'Grid', recommended: true }, { label: 'List' }] });
      expect(card(queue)).toMatchObject({ state: 'waiting', version: 2, revision: { replied: 'And two across?' } });
      expect(typed).toHaveLength(2);
    });

    it('answered in words on a stale card gives the person three more days', async () => {
      const queue = posted();
      const days = 24 * 60 * 60_000;
      await vi.advanceTimersByTimeAsync(4 * days);
      queue.sweep();
      expect(card(queue).staleSince).toBeDefined();
      comment(queue, 'Why not the list?');
      await settle();
      await reply(queue, 'Names wrap on small phones.');
      await vi.advanceTimersByTimeAsync(60_000);
      queue.sweep();
      expect(card(queue).staleSince).toBeUndefined();
      await vi.advanceTimersByTimeAsync(3 * days);
      queue.sweep();
      expect(card(queue).staleSince).toBeDefined();
    });

    it('two before one reply are both answered by it', async () => {
      const queue = posted();
      comment(queue, 'Why not the list?');
      comment(queue, 'Is it fast?');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(typed.map(([, text]) => text.slice(0, 36))).toEqual(['comment: Q-20 → "Why not the list?" ', 'comment: Q-20 → "Is it fast?" [not a']);
      await reply(queue, 'Names wrap, and yes.');
      expect(card(queue).talk?.map(said => said.ended)).toEqual(['answered', 'answered', undefined]);
    });

    it('still leaves a plain pick a plain answer once it is answered', async () => {
      const queue = posted();
      comment(queue, 'Why not the list?');
      await settle();
      await reply(queue, 'Names wrap.');
      pickAlone(queue, ['Grid']);
      await settle();
      expect(typed.at(-1)).toEqual(['orch', 'answer: Q-20 → Grid (by you)']);
      expect(card(queue).state).toBe('answered');
    });

    it('nobody can read is kept, and says so', async () => {
      const queue = posted();
      tabs.set('orch', 'gone');
      comment(queue, 'Why not the list?');
      await settle();
      expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ text: 'Why not the list?', state: 'unread' }] });
    });
  });

  describe('Submit', () => {
    it('with picks alone is the answer, exactly as today', async () => {
      const queue = posted();
      pickAlone(queue, ['List']);
      await settle();
      expect(typed).toEqual([['orch', 'answer: Q-20 → List (by you)']]);
      expect(card(queue).talk).toBeUndefined();
    });

    it('with words waits on the agent, and --took finishes it once', async () => {
      const queue = posted();
      submit(queue, 'Only for new accounts', ['Grid']);
      await settle();
      expect(typed).toEqual([['orch', 'reply: Q-20 → "Only for new accounts" (picked: Grid) [when done: runpane notify --took Q-20 answer; to reply: runpane notify --update Q-20 --what-changed "…" (keep it short; Markdown bold and bullets work)] (by you)']]);
      expect(approvalHolder(card(queue))).toBe('agent');
      await turnEnds(queue);
      expect(card(queue)).toMatchObject({ state: 'answered', unconfirmed: true });
      expect(queue.took({ panelId: 'orch' }, 'Q-20', 'answer')).toMatchObject({ took: 'answer' });
      expect(card(queue).unconfirmed).toBeUndefined();
      queue.took({ panelId: 'orch' }, 'Q-20', 'answer');
      expect(card(queue)).toMatchObject({ state: 'answered', reply: { text: 'Only for new accounts', picks: ['Grid'] } });
      expect(typed).toHaveLength(1);
    });

    it('acted on before the turn ends goes to Done, confirmed', async () => {
      const queue = posted();
      submit(queue, 'Only for new accounts', ['Grid']);
      await settle();
      queue.took({ panelId: 'orch' }, 'Q-20', 'answer');
      expect(card(queue)).toMatchObject({ state: 'answered' });
      expect(card(queue).unconfirmed).toBeUndefined();
    });

    it('of words alone comes back when the agent replies', async () => {
      const queue = posted();
      submit(queue, 'Could it be both?');
      await settle();
      await reply(queue, 'Yes, with a switch.');
      expect(approvalHolder(card(queue))).toBe('you');
      expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ submitted: true, ended: 'answered' }, { text: 'Yes, with a switch.' }] });
    });

    it('before a comment is answered goes with the agent, not to Done', async () => {
      const queue = posted();
      comment(queue, 'Why not the list?');
      await settle();
      submit(queue, '', ['Grid']);
      await settle();
      expect(card(queue).state).toBe('waiting');
      expect(approvalHolder(card(queue))).toBe('agent');
      expect(typed.at(-1)?.[1]).toContain('(picked: Grid)');
    });
  });

  describe('a card that is hard to undo', () => {
    it('refuses --took until the words are answered, then takes a fresh pick', async () => {
      const queue = posted(merge);
      submit(queue, 'Did the tests pass?', ['Merge it']);
      await settle();
      expect(typed[0][1]).toContain("[don't act on the pick; reply first: runpane notify --update Q-31");
      expect(() => queue.took({ panelId: 'orch' }, 'Q-31', 'answer')).toThrow(/hard to undo/);
      expect(card(queue).state).toBe('waiting');
      await queue.update({ panelId: 'orch' }, 'Q-31', { asked: '', whatChanged: 'Yes, all of them.' });
      expect(approvalHolder(card(queue))).toBe('you');
      pickAlone(queue, ['Merge it']);
      await settle();
      expect(typed.at(-1)).toEqual(['orch', 'answer: Q-31 → Merge it (by you)']);
    });

    it('refuses a submission whose comment was answered while it was on its way', async () => {
      const queue = posted(merge);
      comment(queue, 'Did the tests pass?');
      await settle();
      await queue.update({ panelId: 'orch' }, 'Q-31', { asked: '', whatChanged: 'No. Do not merge.' });
      const before = typed.length;
      expect(() => submit(queue, '', ['Merge it'])).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_CHANGED' }));
      await settle();
      expect(card(queue).state).toBe('waiting');
      expect(typed).toHaveLength(before);
    });

    it('comes back when the turn ends without an answer, with the words kept', async () => {
      const queue = posted(merge);
      submit(queue, 'Did the tests pass?', ['Merge it']);
      await settle();
      await turnEnds(queue);
      expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ text: 'Did the tests pass?', ended: 'silent' }] });
      expect(approvalHolder(card(queue))).toBe('you');
    });

    it('is one the asker marks, whatever its words', async () => {
      const queue = posted({ ...layout, hardToUndo: true });
      submit(queue, 'Sure?', ['Grid']);
      await settle();
      expect(typed[0][1]).toContain("don't act on the pick");
    });
  });

  describe('an agent whose turn ends with neither', () => {
    it.each([['idle', 'silent'], ['limit', 'limit']] as const)('%s: a comment stops waiting', async (state, ended) => {
      const queue = posted();
      comment(queue, 'Why not the list?');
      await settle();
      await turnEnds(queue, state);
      expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ ended }] });
      expect(card(queue).talkStatus).toBeUndefined();
    });

    it('sends a comment again once the tab of an agent that stopped is back', async () => {
      const queue = posted();
      comment(queue, 'Why not the list?');
      await settle();
      const [first] = card(queue).talk ?? [];
      tabs.set('orch', 'busy');
      queue.noteAgent('c1', 'stopped');
      await settle();
      queue.noteAgent('c1', 'stopped');
      expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ text: 'Why not the list?', state: 'sending' }], talkStatus: { kind: 'stopped' } });
      expect(card(queue).talk?.[0]).not.toHaveProperty('ended');
      expect(approvalHolder(card(queue))).toBe('you');
      // An orchestrator's comment is an event, and one with the same id is dropped.
      expect(card(queue).talk?.[0].id).not.toBe(first.id);
      tabs.delete('orch');
      queue.flushTabMessages();
      await settle();
      expect(typed).toHaveLength(2);
      expect(typed[1]).toEqual(typed[0]);
      expect(card(queue).talk).toMatchObject([{ state: 'delivered' }]);
      reply(queue, 'The grid fits more cards.');
      expect(card(queue).talk?.[0].ended).toBe('answered');
    });

    it('at its usage limit gives even a safe pick back', async () => {
      const queue = posted();
      submit(queue, 'Only for new accounts', ['Grid']);
      await settle();
      await turnEnds(queue, 'limit');
      expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ ended: 'limit' }] });
    });

    it('still working is not over', async () => {
      const queue = posted();
      submit(queue, 'Only for new accounts', ['Grid']);
      await settle();
      queue.noteAgent('c1', 'idle');
      await vi.advanceTimersByTimeAsync(15_000);
      queue.noteAgent('c1', 'working');
      expect(card(queue).talkStatus?.kind).toBe('working');
      await vi.advanceTimersByTimeAsync(10_000);
      queue.noteAgent('c1', 'idle');
      expect(card(queue).state).toBe('waiting');
    });

    it('that Pane cannot see gets 15 minutes', async () => {
      const queue = posted();
      submit(queue, 'Only for new accounts', ['Grid']);
      await settle();
      await vi.advanceTimersByTimeAsync(14 * MINUTE);
      queue.noteAgent('c1', undefined);
      expect(card(queue).state).toBe('waiting');
      await vi.advanceTimersByTimeAsync(MINUTE);
      queue.noteAgent('c1', undefined);
      expect(card(queue)).toMatchObject({ state: 'answered', unconfirmed: true });
    });

    it('can still update late: the card reopens once, answered', async () => {
      const queue = posted();
      submit(queue, 'Only for new accounts', ['Grid']);
      await settle();
      await turnEnds(queue);
      await reply(queue, 'Both kinds share one table.');
      await reply(queue, 'Both kinds share one table.');
      expect(card(queue)).toMatchObject({ state: 'waiting' });
      expect(card(queue).unconfirmed).toBeUndefined();
      expect(card(queue).talk?.filter(said => said.by)).toHaveLength(1);
    });
  });

  describe('more said after a submission', () => {
    /** Grid is submitted and read; then the agent is busy while the person says more. */
    const workingOnGrid = async (more: (queue: NotifyQueue) => void) => {
      const queue = posted();
      submit(queue, 'Only for new accounts', ['Grid']);
      await settle();
      tabs.set('orch', 'busy');
      more(queue);
      await settle();
      return queue;
    };

    it('a comment keeps the card open past --took, and still reaches the agent', async () => {
      const queue = await workingOnGrid(open => comment(open, 'Wait. Is it safe?'));
      expect(queue.took({ panelId: 'orch' }, 'Q-20', 'answer').next).toContain('stays open');
      expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ ended: 'answered' }, { text: 'Wait. Is it safe?', state: 'sending' }] });
      expect(card(queue).reply).toBeUndefined();
      tabs.clear();
      queue.flushTabMessages();
      await settle();
      expect(typed.at(-1)?.[1]).toContain('comment: Q-20 → "Wait. Is it safe?"');
      await reply(queue, 'Yes, it can be undone.');
      expect(card(queue)).toMatchObject({ state: 'waiting', readyAgain: expect.any(Number) });
    });

    it.each(['Changed my mind', ''])('a different pick replaces the first (note: "%s")', async (note) => {
      const queue = await workingOnGrid(open => submit(open, note, ['List']));
      queue.took({ panelId: 'orch' }, 'Q-20', 'answer');
      expect(card(queue)).toMatchObject({ state: 'waiting', reply: { picks: ['List'] } });
      tabs.clear();
      queue.flushTabMessages();
      await settle();
      expect(typed.at(-1)?.[1]).toContain('(picked: List)');
      queue.took({ panelId: 'orch' }, 'Q-20', 'answer');
      expect(card(queue)).toMatchObject({ state: 'answered', reply: { state: 'answer', picks: ['List'], text: note || 'Only for new accounts' } });
    });

    it('read with it, and left with neither command, gives the card back', async () => {
      const queue = posted();
      submit(queue, 'Only for new accounts', ['Grid']);
      await settle();
      comment(queue, 'Wait. Is it safe?');
      await settle();
      await turnEnds(queue);
      expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ ended: 'silent' }, { ended: 'silent' }] });
      expect(card(queue).reply).toBeUndefined();
      expect(card(queue).unconfirmed).toBeUndefined();
    });
  });

  it.each(['Send the $4,000 payment to the printer?', 'Start deploying the shop?', 'Run the migration?', 'Refund the order?', 'Ready for merging?'])('holds a pick sent with words on "%s"', async (title) => {
    const queue = posted({ ...layout, title: `Q-20: ${title}` });
    submit(queue, 'Did you check?', ['Grid']);
    await settle();
    expect(typed[0][1]).toContain("don't act on the pick");
  });

  it.each(['How big is the payload?', 'Which emerging layout?'])('does not hold "%s"', async (title) => {
    const queue = posted({ ...layout, title: `Q-20: ${title}` });
    submit(queue, 'Only for new accounts', ['Grid']);
    await settle();
    expect(typed[0][1]).toContain('when done');
  });

  it.each([['a submission', true], ['a comment', false]])('%s nobody has read is kept when its tab closes', async (_what, submitted) => {
    tabs.set('orch', 'busy');
    let gone: string | undefined;
    const queue = posted(layout, orchestrator, { askerGone: () => gone });
    if (submitted) submit(queue, 'Only for new accounts', ['Grid']);
    else comment(queue, 'Only for new accounts');
    await settle();
    gone = 'Session archived';
    queue.sweep();
    expect(card(queue)).toMatchObject({ state: 'answered', undelivered: { reason: 'Session archived' }, reply: { text: 'Only for new accounts', ...(submitted && { picks: ['Grid'] }) } });
    tabs.clear();
    queue.flushTabMessages();
    await settle();
    expect(typed).toEqual([]);
  });

  describe("a relayed worker's card that loses its worker before anyone read the words", () => {
    /** The worker is busy, so nothing is read; then its Pane is archived. */
    const abandoned = async (say: (queue: NotifyQueue) => void, openCall: boolean) => {
      let gone: string | undefined;
      const cleared: string[] = [];
      tabs.set('w1', 'busy');
      const queue = queueWith({ askerGone: () => gone, takesEvents: () => true, workerQuestionGone: id => cleared.push(id) });
      queue.addWorkerQuestion({ id: 'c1', question: merge.title, source: worker, at: Date.now() });
      const call = queue.ask({ question: merge, source: orchestrator, relays: 'c1', returnAfterMs: openCall ? undefined : 1_000 });
      if (!openCall) await settle();
      say(queue);
      await settle();
      gone = 'Pane archived';
      queue.sweep();
      await settle();
      return { queue, call, cleared };
    };

    it.each([['a merge pick with a question', ['Merge it']], ['a comment', undefined]])('%s is kept, and the orchestrator gets no answer', async (_what, picks) => {
      const { queue, call, cleared } = await abandoned(open => (picks ? submit(open, 'Did the tests pass?', picks) : comment(open, 'Did the tests pass?')), false);
      await expect(call).resolves.toMatchObject({ waiting: true });
      expect(typed).toEqual([]);
      expect(cleared).toEqual(['c1']);
      expect(card(queue)).toMatchObject({ undelivered: { at: expect.any(Number) }, reply: { text: 'Did the tests pass?' } });
      expect(JSON.stringify(await queue.ask({ resume: 'c1', source: orchestrator }))).not.toMatch(/Merge it|Did the tests/u);
      queue.dispose();
      const restarted = queueWith({ askerGone: () => 'Pane archived', takesEvents: () => true });
      await settle();
      restarted.sweep();
      await settle();
      expect(typed).toEqual([]);
    });

    it('an open relay call hears it closed, not the pick', async () => {
      const { call } = await abandoned(open => submit(open, 'Did the tests pass?', ['Merge it']), true);
      const result = await call;
      expect(JSON.stringify(result)).toContain('Closed');
      expect(JSON.stringify(result)).not.toMatch(/Merge it|Did the tests/u);
    });
  });

  it("the asker's own call hears a card closed with unread words, not the pick", async () => {
    let gone: string | undefined;
    const queue = queueWith({ askerGone: () => gone, eventUnread: () => true });
    const first = queue.ask({ question: merge, source: orchestrator, id: 'c1' });
    submit(queue, 'Did the tests pass?', ['Merge it']);
    await first;
    gone = 'Session archived';
    queue.sweep();
    await settle();
    expect(typed).toEqual([]);
    expect(card(queue)).toMatchObject({ undelivered: { reason: 'Session archived' }, reply: { picks: ['Merge it'] } });
    expect(JSON.stringify(await queue.ask({ resume: 'c1', source: orchestrator }))).not.toMatch(/Merge it|Did the tests/u);
  });

  it('closed and reopened, a submission starts clean', async () => {
    const queue = posted();
    submit(queue, 'Only for new accounts', ['Grid']);
    await settle();
    queue.run({ type: 'close', id: 'c1' });
    expect(card(queue)).toMatchObject({ state: 'expired', closed: { by: 'you' } });
    queue.run({ type: 'reopen', id: 'c1' });
    await turnEnds(queue);
    expect(card(queue).state).toBe('waiting');
    expect(card(queue).reply).toBeUndefined();
  });

  it('asked from outside Pane, a pick its agent never confirms is done, not expired', async () => {
    const queue = queueWith();
    const call = queue.ask({ question: layout, source: outside, id: 'c1' });
    submit(queue, 'Only for new accounts', ['Grid']);
    await call;
    await vi.advanceTimersByTimeAsync(15 * MINUTE + 2_000);
    queue.noteAgent('c1', undefined);
    expect(card(queue)).toMatchObject({ state: 'answered', unconfirmed: true, reply: { picks: ['Grid'] } });
  });

  it('the new setup: an event its orchestrator has not printed is not read', async () => {
    let unread = true;
    const queue = posted(layout, orchestrator, { eventUnread: () => unread });
    comment(queue, 'Why not the list?');
    await settle();
    await turnEnds(queue);
    expect(card(queue)).toMatchObject({ talk: [{ state: 'delivered' }], talkStatus: { kind: 'sending' } });
    expect(card(queue).talk?.[0].ended).toBeUndefined();
    unread = false;
    await turnEnds(queue);
    expect(card(queue).talk?.[0].ended).toBe('silent');
  });

  it('words nobody has read go out once after a restart, and read ones never again', async () => {
    tabs.set('orch', 'busy');
    const first = posted();
    comment(first, 'Why not the list?');
    await settle();
    expect(typed).toEqual([]);
    first.dispose();
    tabs.clear();
    const second = queueWith();
    await settle();
    expect(typed).toHaveLength(1);
    second.dispose();
    const third = queueWith();
    await settle();
    expect(typed).toHaveLength(1);
    await reply(third, 'Names wrap.');
    expect(card(third).talk?.at(-1)?.text).toBe('Names wrap.');
  });

  it("a relayed worker's comment goes to its tab, and the relay keeps waiting for the answer", async () => {
    const queue = queueWith();
    queue.addWorkerQuestion({ id: 'c1', question: layout.title, source: worker, at: Date.now() });
    const relay = queue.ask({ question: layout, source: orchestrator, relays: 'c1' });
    let settled = false;
    void Promise.resolve(relay).then(() => { settled = true; });
    comment(queue, 'Why not the list?');
    await settle();
    expect(typed.map(([tab]) => tab)).toEqual(['w1']);
    expect(settled).toBe(false);
    await queue.update({ panelId: 'w1' }, 'Q-20', { asked: '', whatChanged: 'Names wrap.' });
    queue.run({ type: 'answer', id: 'c1', answer: { choice: 'Grid' } });
    await settle();
    await expect(relay).resolves.toMatchObject({ answer: 'Grid' });
    expect(typed.map(([tab, text]) => [tab, text.slice(0, 7)])).toEqual([['w1', 'comment'], ['w1', 'answer:']]);
  });

  describe('one reader, once', () => {
    const words = 'Only for new accounts';
    const says: Array<[string, (queue: NotifyQueue) => void, RegExp]> = [
      ['an answer', queue => pickAlone(queue, ['Grid']), /^answer: Q-20 → Grid/u],
      ['a comment', queue => comment(queue, words), /^comment: Q-20 → "Only for new accounts"/u],
      ['a submission', queue => submit(queue, words, ['Grid']), /^reply: Q-20 → "Only for new accounts" \(picked: Grid\) \[when done/u],
      ["an older screen's reply", queue => queue.run({ type: 'answer', id: 'c1', answer: { picks: ['Grid'], text: words } }), /^reply: Q-20 → "Only for new accounts" \(picked: Grid\) \(by you\)/u],
    ];
    /** Every later chance to deliver it again: a sweep, an idle tab and a restart. */
    const again = async (queue: NotifyQueue) => {
      queue.sweep();
      queue.flushTabMessages();
      await settle();
      queue.dispose();
      queueWith().dispose();
      await settle();
    };

    describe.each(says)('%s', (what, say, line) => {
      it('goes to the waiting call, and never to the tab', async () => {
        const queue = queueWith();
        const call = queue.ask({ question: layout, source: orchestrator, id: 'c1' });
        say(queue);
        await settle();
        await expect(call).resolves.toMatchObject(what === 'an answer' ? { answer: 'Grid' } : { reply: words });
        await again(queue);
        expect(typed).toEqual([]);
      });

      it('goes to the tab at its prompt', async () => {
        const queue = posted();
        say(queue);
        await settle();
        await again(queue);
        expect(typed).toEqual([['orch', expect.stringMatching(line)]]);
      });

      it.each(['busy', 'stopped'] as const)('waits for a tab whose agent is %s', async (state) => {
        tabs.set('orch', 'busy');
        const queue = posted();
        say(queue);
        await settle();
        if (state === 'stopped') queue.noteAgent('c1', 'stopped');
        expect(typed).toEqual([]);
        tabs.clear();
        await again(queue);
        expect(typed).toEqual([['orch', expect.stringMatching(line)]]);
      });

      it('goes to a call that starts to wait while the tab is busy, and not to the tab as well', async () => {
        tabs.set('orch', 'busy');
        const queue = posted();
        say(queue);
        await settle();
        await expect(queue.ask({ resume: 'c1', source: orchestrator })).resolves.toMatchObject(what === 'an answer' ? { answer: 'Grid' } : { reply: words });
        tabs.clear();
        await again(queue);
        expect(typed).toEqual([]);
      });

      it('says so when the tab is closed', async () => {
        tabs.set('orch', 'gone');
        const queue = posted();
        say(queue);
        await settle();
        if (what === 'an answer') expect(card(queue)).toMatchObject({ state: 'answered', undelivered: { reason: 'its tab closed' } });
        else expect(card(queue)).toMatchObject({ state: 'waiting', ...(what === "an older screen's reply" ? { reply: { state: 'unread' } } : { talk: [{ state: 'unread' }] }) });
        expect(typed).toEqual([]);
      });

      it('waits for a computer that is offline, then goes once', async () => {
        tabs.set('orch', 'offline');
        const queue = posted();
        say(queue);
        await settle();
        expect(typed).toEqual([]);
        tabs.clear();
        await again(queue);
        expect(typed).toEqual([['orch', expect.stringMatching(line)]]);
      });

      it('is not sent twice when the other computer never confirmed it', async () => {
        tabs.set('orch', 'unconfirmed');
        const queue = posted();
        say(queue);
        await settle();
        if (what === 'a comment' || what === 'a submission') {
          expect(card(queue).state).toBe('waiting');
          expect(approvalHolder(card(queue))).toBe('you');
          expect(talkLine(card(queue))?.text).toBe("Pane lost the connection while sending this. Check Claude's tab before you send it again.");
        } else {
          expect(card(queue)).toMatchObject({ state: 'answered', undelivered: { reason: expect.stringContaining('lost confirmation') } });
        }
        tabs.clear();
        await again(queue);
        expect(typed).toEqual([]);
      });
    });

    it('an agent that did get unconfirmed words can still answer them', async () => {
      tabs.set('orch', 'unconfirmed');
      const queue = posted();
      submit(queue, words, ['Grid']);
      await settle();
      queue.took({ panelId: 'orch' }, 'Q-20', 'answer');
      expect(card(queue)).toMatchObject({ state: 'answered', reply: { picks: ['Grid'] } });
    });

    describe.each([['a comment', undefined], ['a submission', ['Grid']]])("%s for a relayed question's busy worker", (_what, picks) => {
      const relayed = (extra: Partial<NotifyQueueEnvironment> = {}) => {
        const queue = queueWith(extra);
        queue.addWorkerQuestion({ id: 'c1', question: layout.title, source: worker, at: Date.now() });
        const call = queue.ask({ question: layout, source: orchestrator, relays: 'c1' });
        if (picks) submit(queue, words, picks);
        else comment(queue, words);
        return { queue, call };
      };
      const later = async (queue: NotifyQueue) => {
        await vi.advanceTimersByTimeAsync(31_000);
        queue.sweep();
        await vi.advanceTimersByTimeAsync(1);
      };

      it('goes to the open relay call after 30 seconds, and not to the worker as well', async () => {
        tabs.set('w1', 'busy');
        const { queue, call } = relayed();
        await later(queue);
        await expect(call).resolves.toMatchObject({ reply: words, ...(!picks && { comment: true }) });
        expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ state: 'delivered', reader: { kind: 'orchestrator' } }] });
        tabs.clear();
        await later(queue);
        expect(typed).toEqual([]);
      });

      it('waits for the worker when its orchestrator gets events', async () => {
        tabs.set('w1', 'busy');
        const { queue } = relayed({ takesEvents: () => true });
        await later(queue);
        expect(card(queue).talk).toMatchObject([{ state: 'sending', reader: { kind: 'asker' } }]);
        tabs.clear();
        await later(queue);
        expect(typed).toEqual([['w1', expect.stringContaining(words)]]);
      });
    });

    it.each([['a comment', undefined], ['a submission', ['Grid']]])('%s left in the input box is typed once and counts as read when the agent takes it', async (_what, picks) => {
      const writes: string[] = [];
      let taken = false;
      const queue = posted(layout, orchestrator, { typeIntoTab: async (_panel, text, _pane, staged) => {
        if (staged) return taken ? 'delivered' : 'busy';
        writes.push(text);
        return 'staged';
      } });
      if (picks) submit(queue, words, picks);
      else comment(queue, words);
      await vi.advanceTimersByTimeAsync(40_000);
      queue.sweep();
      await vi.advanceTimersByTimeAsync(1);
      expect(card(queue).talk).toMatchObject([{ state: 'sending' }]);
      taken = true;
      queue.sweep();
      await vi.advanceTimersByTimeAsync(1);
      expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ state: 'delivered' }] });
      expect(writes).toHaveLength(1);
    });

    describe.each(['a comment', 'a submission', 'an answer'] as const)('%s stuck in the input box', (what) => {
      const stuck = async () => {
        const box = { taken: false, writes: 0 };
        const queue = posted(layout, orchestrator, { typeIntoTab: async (_panel, _text, _pane, staged) => {
          if (staged) return box.taken ? 'delivered' : 'busy';
          box.writes += 1;
          return 'staged';
        } });
        if (what === 'a comment') comment(queue, words);
        else if (what === 'a submission') submit(queue, words, ['Grid']);
        else pickAlone(queue, ['Grid']);
        await settle();
        return { queue, box };
      };
      const warns = (queue: NotifyQueue) => (what === 'an answer'
        ? card(queue).undelivered !== undefined
        : talkLine(card(queue))?.text === "Pane lost the connection while sending this. Check Claude's tab before you send it again.");

      it('asks the person to check the tab after 30 seconds, until the line goes out', async () => {
        const { queue, box } = await stuck();
        await vi.advanceTimersByTimeAsync(20_000);
        expect(warns(queue)).toBe(false);
        const changed = vi.fn();
        queue.on('change', changed);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(warns(queue)).toBe(true);
        expect(changed).toHaveBeenCalledTimes(1);
        expect(approvalHolder(card(queue))).toBe(what === 'an answer' ? 'done' : 'you');
        // Only screens hear it: the inbox would tell the orchestrator to send the answer a second time.
        expect(store.readItem('c1')?.undelivered).toBeUndefined();
        box.taken = true;
        queue.sweep();
        await vi.advanceTimersByTimeAsync(1);
        expect(warns(queue)).toBe(false);
        expect(card(queue)).toMatchObject(what === 'an answer' ? { delivered: { via: 'tab' } } : { talk: [{ state: 'delivered' }] });
        expect(box.writes).toBe(1);
      });

      it('never warns about a line that went out before then', async () => {
        const { queue, box } = await stuck();
        box.taken = true;
        await vi.advanceTimersByTimeAsync(31_000);
        expect(warns(queue)).toBe(false);
        expect(card(queue)).toMatchObject(what === 'an answer' ? { delivered: { via: 'tab' } } : { talk: [{ state: 'delivered' }] });
      });
    });

    it.each([['a comment', undefined], ['a submission', ['Grid']]])("%s its worker can't read goes to the relay's next call, or shows as unread", async (_what, picks) => {
      tabs.set('w1', 'gone');
      tabs.set('orch', 'gone');
      const queue = queueWith();
      queue.addWorkerQuestion({ id: 'c1', question: layout.title, source: worker, at: Date.now() });
      const round = queue.ask({ question: layout, source: orchestrator, relays: 'c1', returnAfterMs: 100 });
      await vi.advanceTimersByTimeAsync(100);
      await expect(round).resolves.toMatchObject({ waiting: true });
      if (picks) submit(queue, words, picks);
      else comment(queue, words);
      await vi.advanceTimersByTimeAsync(1);
      expect(card(queue).talk).toMatchObject([{ state: 'sending', reader: { kind: 'orchestrator' } }]);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(card(queue).talk).toMatchObject([{ state: 'unread' }]);
      await expect(queue.ask({ resume: 'c1', source: orchestrator })).resolves.toMatchObject({ reply: words });
      expect(typed).toEqual([]);
    });

    it('a submitted pick on its way keeps the card as the person saw it', async () => {
      tabs.set('w1', 'busy');
      const queue = queueWith();
      queue.addWorkerQuestion({ id: 'c1', question: layout.title, choices: layout.choices, source: worker, at: Date.now() });
      submit(queue, words, ['Grid']);
      await settle();
      expect(() => queue.update({ panelId: 'w1' }, 'Q-20', { asked: '', whatChanged: 'Renamed', choices: [{ label: 'Tiles' }] })).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_ANSWERED' }));
      void queue.ask({ question: { ...layout, choices: [{ label: 'Tiles' }] }, source: orchestrator, relays: 'c1' });
      expect(card(queue).choices).toMatchObject([{ label: 'Grid' }, { label: 'List' }]);
    });

    describe('a submitted pick no agent has read', () => {
      const choices = [{ label: 'Tiles' }, { label: 'List' }];
      const refused = expect.objectContaining({ code: 'ERR_NOTIFY_ANSWERED', next: expect.stringContaining('runpane notify --resume c1') });
      const updateIn = (queue: NotifyQueue, panelId: string, more = {}) => queue.update({ panelId }, 'Q-20', { asked: '', whatChanged: 'Renamed', ...more });

      it.each([['new choices', { choices }], ['words alone', {}]])('refuses %s, and the call it names reads the pick, so the update then goes through', async (_what, more) => {
        tabs.set('orch', 'gone');
        const queue = posted();
        submit(queue, words, ['Grid']);
        await settle();
        expect(card(queue).talk).toMatchObject([{ state: 'unread' }]);
        expect(() => updateIn(queue, 'orch', more)).toThrow(refused);
        expect(card(queue).version ?? 1).toBe(1);
        await expect(queue.ask({ resume: 'c1', source: orchestrator })).resolves.toMatchObject({ reply: words, picks: ['Grid'] });
        void updateIn(queue, 'orch', { choices });
        expect(card(queue)).toMatchObject({ state: 'waiting', version: 2, talk: [{ ended: 'answered' }] });
        expect(card(queue).reply).toBeUndefined();
      });

      it("is read by a worker's own call too", async () => {
        tabs.set('w1', 'gone');
        const queue = queueWith();
        queue.addWorkerQuestion({ id: 'c1', question: layout.title, choices: layout.choices, source: worker, at: Date.now() });
        submit(queue, words, ['Grid']);
        await settle();
        expect(() => updateIn(queue, 'w1', { choices })).toThrow(refused);
        await expect(queue.ask({ resume: 'c1', source: worker })).resolves.toMatchObject({ reply: words, picks: ['Grid'] });
      });

      it("on its way to a worker's own busy tab refuses words alone too, and says how that tab gets it", async () => {
        tabs.set('w1', 'busy');
        const queue = queueWith();
        queue.addWorkerQuestion({ id: 'c1', question: layout.title, choices: layout.choices, source: worker, at: Date.now() });
        submit(queue, words, ['Grid']);
        await settle();
        expect(() => updateIn(queue, 'w1')).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_ANSWERED', next: expect.stringContaining('end your turn') }));
        tabs.clear();
        queue.flushTabMessages();
        await settle();
        expect(typed).toHaveLength(1);
        await updateIn(queue, 'w1', { choices });
        expect(card(queue)).toMatchObject({ state: 'waiting', version: 2 });
      });

      it('still ends with its card when its asker goes', async () => {
        tabs.set('orch', 'gone');
        let gone: string | undefined;
        const queue = posted(layout, orchestrator, { askerGone: () => gone });
        submit(queue, words, ['Grid']);
        await settle();
        expect(() => updateIn(queue, 'orch', { choices })).toThrow(refused);
        gone = 'Session archived';
        queue.sweep();
        expect(card(queue)).toMatchObject({ state: 'answered', undelivered: { reason: 'Session archived' } });
      });

      it('that became the answer when its question ended can still be taken as a question', async () => {
        tabs.set('w1', 'gone');
        const queue = queueWith();
        queue.addWorkerQuestion({ id: 'c1', question: layout.title, choices: layout.choices, source: worker, at: Date.now() });
        submit(queue, words, ['Grid']);
        await settle();
        tabs.clear();
        queue.endWorkerQuestion('c1', 'the worker moved on');
        await settle();
        expect(card(queue).state).toBe('answered');
        void updateIn(queue, 'w1', { choices });
        expect(card(queue)).toMatchObject({ state: 'waiting', version: 2 });
      });
    });

    it('words typed without confirmation after their question ended are not typed again', async () => {
      let land: (outcome: 'unconfirmed') => void = () => undefined;
      const lines: string[] = [];
      const queue = queueWith({
        typeIntoTab: (_panelId, text) => {
          lines.push(text);
          return new Promise(resolve => { land = resolve; });
        },
      });
      queue.addWorkerQuestion({ id: 'c1', question: layout.title, choices: layout.choices, source: worker, at: Date.now() });
      submit(queue, words, ['Grid']);
      queue.endWorkerQuestion('c1', 'the worker moved on');
      land('unconfirmed');
      await settle();
      expect(card(queue)).toMatchObject({ state: 'answered', undelivered: { reason: expect.stringContaining('lost confirmation') } });
      void queue.update({ panelId: 'w1' }, 'Q-20', { asked: '', whatChanged: 'Names wrap.' });
      await settle();
      queue.sweep();
      await settle();
      expect(lines).toHaveLength(1);
      expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ ended: 'answered' }, { text: 'Names wrap.' }] });
    });

    it("a relay that stopped calling isn't a reader once the worker has updated its card", async () => {
      let gone: string | undefined;
      const queue = queueWith({ askerGone: () => gone, tabAlive: () => gone === undefined });
      queue.addWorkerQuestion({ id: 'c1', question: layout.title, source: worker, at: Date.now() });
      const round = queue.ask({ question: layout, source: orchestrator, relays: 'c1', returnAfterMs: 100 });
      await vi.advanceTimersByTimeAsync(100);
      await expect(round).resolves.toMatchObject({ waiting: true });
      comment(queue, words);
      await settle();
      await queue.update({ panelId: 'w1' }, 'Q-20', { asked: '', whatChanged: 'Names wrap.' });
      await vi.advanceTimersByTimeAsync(MINUTE);
      gone = ASKING_TAB_CLOSED;
      queue.sweep();
      expect(card(queue)).toMatchObject({ state: 'expired', closed: { reason: ASKING_TAB_CLOSED } });
    });

    it("a late failure of a comment's line leaves the relay to the pick that followed", async () => {
      tabs.set('w1', 'gone');
      const queue = queueWith();
      queue.addWorkerQuestion({ id: 'c1', question: layout.title, source: worker, at: Date.now() });
      const relay = queue.ask({ question: layout, source: orchestrator, relays: 'c1' });
      comment(queue, words);
      pickAlone(queue, ['Grid']);
      await settle();
      await expect(relay).resolves.toMatchObject({ answer: 'Grid' });
    });
  });

  describe('a pick alone, while no agent has read the comment', () => {
    const photo = '/home/mara/.pane/files/pane-1_1766850000000_ab12cd/small-phone.png';
    const answered = 'answer: Q-20 → Grid — "Why not the list?" (by you)';
    /** The agent was busy, so the comment waits; then it can't answer. */
    const unread = async (state: 'stopped' | 'limit' | 'prompt', ...texts: string[]) => {
      tabs.set('orch', 'busy');
      const queue = posted();
      for (const text of texts) comment(queue, text);
      await settle();
      queue.noteAgent('c1', state);
      return queue;
    };
    const tabBack = async (queue: NotifyQueue) => {
      tabs.clear();
      queue.sweep();
      await settle();
      queue.sweep();
      await settle();
    };

    it.each(['stopped', 'limit', 'prompt'] as const)('takes the words along to an agent that is %s, once', async (state) => {
      const queue = await unread(state, 'Why not the list?');
      expect(submitCommand(card(queue), ['Grid'])).toMatchObject({ type: 'answer' });
      pickAlone(queue, ['Grid']);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(card(queue)).toMatchObject({ state: 'answered', answerSummary: 'Grid — "Why not the list?"' });
      await tabBack(queue);
      expect(typed).toEqual([['orch', answered]]);
    });

    it('takes every comment, with its pictures', async () => {
      const queue = await unread('stopped', 'Why not the list?', `Like this.\n${photo}`);
      pickAlone(queue, ['Grid']);
      await vi.advanceTimersByTimeAsync(5_000);
      await tabBack(queue);
      expect(typed).toEqual([['orch', `answer: Q-20 → Grid — "Why not the list? Like this. ${photo}" (by you)`]]);
      expect(splitAttached(card(queue).answerSummary ?? '').files).toMatchObject([{ path: photo }]);
    });

    it('gives them to an open call as the note', async () => {
      tabs.set('w1', 'busy');
      const queue = queueWith();
      queue.addWorkerQuestion({ id: 'c1', question: layout.title, source: worker, at: Date.now() });
      const relay = queue.ask({ question: layout, source: orchestrator, relays: 'c1' });
      comment(queue, 'Why not the list?');
      await settle();
      queue.noteAgent('c1', 'prompt');
      pickAlone(queue, ['Grid']);
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(relay).resolves.toEqual({ answer: 'Grid', note: 'Why not the list?' });
    });

    it('says nothing twice after Undo: the comment goes as itself', async () => {
      const queue = await unread('stopped', 'Why not the list?');
      pickAlone(queue, ['Grid']);
      await vi.advanceTimersByTimeAsync(1_000);
      queue.sweep();
      queue.run({ type: 'undo', id: 'c1' });
      expect(card(queue)).toMatchObject({ state: 'waiting', talk: [{ text: 'Why not the list?' }] });
      await tabBack(queue);
      expect(typed).toEqual([['orch', expect.stringMatching(/^comment: Q-20 → "Why not the list\?"/u)]]);
      pickAlone(queue, ['Grid']);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(typed.slice(1)).toEqual([['orch', 'answer: Q-20 → Grid (by you)']]);
    });

    it.each([['during the Undo hold', 1_000], ['before the tab is back', 5_000]])('takes them along once over a restart %s', async (_when, after) => {
      const queue = await unread('stopped', 'Why not the list?');
      pickAlone(queue, ['Grid']);
      await vi.advanceTimersByTimeAsync(after);
      queue.dispose();
      const restarted = queueWith();
      await settle();
      await tabBack(restarted);
      expect(typed).toEqual([['orch', answered]]);
      restarted.dispose();
      await tabBack(queueWith());
      expect(typed).toHaveLength(1);
    });

    it.each([['kept', false], ['undone and made again', true]])('leaves a comment already in the input box to go by itself, before the answer (pick %s)', async (_what, undone) => {
      const got: string[] = [];
      const box = { taken: false };
      const queue = posted(layout, orchestrator, { typeIntoTab: async (_panel, text, _pane, staged) => {
        if (staged) { if (!box.taken) return 'busy'; got.push(text); return 'delivered'; }
        if (box.taken) { got.push(text); return 'delivered'; }
        return 'staged';
      } });
      comment(queue, 'Why not the list?');
      await settle();
      queue.noteAgent('c1', 'stopped');
      pickAlone(queue, ['Grid']);
      queue.sweep();
      if (undone) {
        await vi.advanceTimersByTimeAsync(1_000);
        queue.run({ type: 'undo', id: 'c1' });
        queue.sweep();
        pickAlone(queue, ['Grid']);
      }
      await vi.advanceTimersByTimeAsync(40_000);
      // The answer waits behind it, and the card says to check the tab.
      expect(card(queue)).toMatchObject({ state: 'answered', answerSummary: 'Grid', undelivered: { reason: expect.any(String) } });
      box.taken = true;
      await tabBack(queue);
      expect(got).toEqual([expect.stringMatching(/^comment: Q-20 → "Why not the list\?"/u), 'answer: Q-20 → Grid (by you)']);
      expect(card(queue).undelivered).toBeUndefined();
    });

    it('keeps a comment whose typing had begun but did not get in', async () => {
      let finish: ((outcome: 'busy') => void) | undefined;
      const got: string[] = [];
      const queue = posted(layout, orchestrator, { typeIntoTab: (_panel, text) => {
        if (!finish) return new Promise(resolve => { finish = resolve; });
        got.push(text);
        return Promise.resolve('delivered');
      } });
      comment(queue, 'Why not the list?');
      queue.noteAgent('c1', 'stopped');
      pickAlone(queue, ['Grid']);
      await vi.advanceTimersByTimeAsync(5_000);
      finish?.('busy');
      await tabBack(queue);
      expect(got.map(text => text.slice(0, text.indexOf(':')))).toEqual(['comment', 'answer']);
    });

    it('keeps an unread event with words a call that collects the pick did not have', async () => {
      const collected: Array<readonly string[]> = [];
      const queue = posted(layout, orchestrator, { eventUnread: () => true, answerCollected: (_key, keep) => { collected.push(keep); } });
      submit(queue, 'Why not the list?', ['Grid']);
      await settle();
      queue.noteAgent('c1', 'limit');
      pickAlone(queue, ['List']);
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(queue.ask({ resume: 'c1', source: orchestrator })).resolves.toEqual({ answer: 'List' });
      expect(collected).toEqual([[expect.stringContaining(card(queue).talk?.[0].id ?? 'none')]]);
    });

    it('a comment whose sending was never confirmed is on the answered card, and the answer still goes once', async () => {
      const got: string[] = [];
      const box = { lost: false };
      const queue = posted(layout, orchestrator, { typeIntoTab: async (_panel, text, _pane, staged) => {
        if (staged) return box.lost ? 'unconfirmed' : 'busy';
        if (box.lost) { got.push(text); return 'delivered'; }
        return 'staged';
      } });
      comment(queue, 'Why not the list?');
      await settle();
      queue.noteAgent('c1', 'stopped');
      pickAlone(queue, ['Grid']);
      await vi.advanceTimersByTimeAsync(5_000);
      box.lost = true;
      queue.sweep();
      await settle();
      expect(got).toEqual(['answer: Q-20 → Grid (by you)']);
      expect(card(queue)).toMatchObject({ delivered: { via: 'tab' }, undelivered: { reason: expect.any(String) } });
      // Only screens hear it: the inbox would tell the orchestrator to send the answer again.
      expect(store.readItem('c1')?.undelivered).toBeUndefined();
    });
  });

  describe("an older screen's pick on a card with an open comment", () => {
    // What a Pane that knows comments, but not that an agent in trouble doesn't hold up a pick, sends.
    const older = { type: 'comment' as const, id: 'c1', text: '', picks: ['Grid'], submit: true as const, version: 1 };

    it.each([['stopped', 'busy'], ['limit', 'busy'], ['prompt', 'busy'], [undefined, 'gone']] as const)('is the answer, with the words, when the agent is %s and its tab %s', async (state, tab) => {
      tabs.set('orch', tab);
      const queue = posted();
      comment(queue, 'Why not the list?');
      await settle();
      if (state) queue.noteAgent('c1', state);
      queue.run(older);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(card(queue)).toMatchObject({ state: 'answered', answerSummary: 'Grid — "Why not the list?"' });
    });

    it('waits on an agent that is working, and is refused once the comment is answered', async () => {
      const queue = posted();
      comment(queue, 'Why not the list?');
      await settle();
      queue.noteAgent('c1', 'working');
      queue.run(older);
      expect(card(queue)).toMatchObject({ state: 'waiting', reply: { picks: ['Grid'], state: 'question' } });
      await settle();
      await reply(queue, 'Names wrap on small phones.');
      expect(() => queue.run(older)).toThrow('your comment is no longer waiting for an answer');
    });
  });

  it('asked from outside Pane, a comment made between calls waits for the next one', async () => {
    const queue = queueWith();
    const call = queue.ask({ question: layout, source: outside, id: 'c1' });
    comment(queue, 'Why not the list?');
    const first = await call;
    if (!('replyId' in first)) throw new Error('no replyId');
    comment(queue, 'Is it fast?');
    const next = queue.update({}, first.replyId, { asked: '', whatChanged: 'Names wrap.' });
    await expect(next).resolves.toMatchObject({ reply: 'Is it fast?', comment: true });
  });

  it("an older screen's answer with words means what it does today", async () => {
    const queue = posted();
    queue.run({ type: 'answer', id: 'c1', answer: { picks: ['Grid'], text: 'Only for new accounts' } });
    await settle();
    expect(typed).toEqual([['orch', 'reply: Q-20 → "Only for new accounts" (picked: Grid) (by you)']]);
    expect(card(queue)).toMatchObject({ state: 'answered', reply: { state: 'answer' } });
    expect(card(queue).talk).toBeUndefined();
  });
});
