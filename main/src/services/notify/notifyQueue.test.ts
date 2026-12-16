import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotifyQueue } from './notifyQueue';
import { newestFirst } from '../../../../shared/approvalOrder';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyQuestion, type NotifyResult, type NotifySettings } from '../../../../shared/types/notify';

const claude = { paneId: 'pane-1', panelId: 'panel-1', name: 'auth-refactor', agent: 'Claude' };
const codex = { paneId: 'pane-2', panelId: 'panel-2', name: 'billing-migration', agent: 'Codex' };
/** Asked from outside Pane: no tab can take a late answer, so its card ends with its call. */
const outside = { name: 'scripts', agent: 'Claude' };
const outsideCodex = { name: 'billing', agent: 'Codex' };
const sessionStore: NotifyQuestion = {
  ui: 'options',
  title: 'Which session store should the refactor use?',
  choices: [{ label: 'Postgres table', recommended: true }, { label: 'Keep Redis' }, { label: 'Stateless JWT' }],
};
const migration: NotifyQuestion = { ui: 'approve', title: 'Apply migration 0042 to staging?', detail: 'ALTER TABLE …' };

function makeQueue(overrides: Partial<NotifySettings> = {}, machine?: string) {
  // The floating strip is off by default; these tests are about it.
  let settings: NotifySettings = { ...DEFAULT_NOTIFY_SETTINGS, showOutsidePane: true, ...overrides };
  const queue = new NotifyQueue({ settings: () => settings, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [], machine });
  return {
    queue,
    setSettings: (next: Partial<NotifySettings>) => { settings = { ...settings, ...next }; },
  };
}

/** Starts a call and records its result when it settles. */
function ask(queue: NotifyQueue, question: NotifyQuestion, source = claude, extra: { returnAfterMs?: number; signal?: AbortSignal } = {}) {
  const results: NotifyResult[] = [];
  void queue.ask({ question, source, returnAfterMs: extra.returnAfterMs }, extra.signal).then((result) => results.push(result));
  return { get result() { return results[0]; } };
}

function onlyId(queue: NotifyQueue): string {
  const [id] = queue.snapshot().queue;
  return id;
}

describe('NotifyQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 26, 9, 41));
  });
  afterEach(() => vi.useRealTimers());

  it('while To-dos is off, hides To-dos\' own cards and refuses them, and drops a worker card\'s to-do link; on, both are back (T-39)', async () => {
    let off = false;
    const queue = new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [], todosOff: () => off });
    const review = ask(queue, { ui: 'options', title: 'T-1 is ready for review', choices: [{ label: 'Accept', recommended: true }, { label: 'Ask for changes' }], todo: { number: 1, title: 'Invoice PDFs', kind: 'review' } }, { name: 'T-1', agent: 'Pane' });
    ask(queue, { ...sessionStore, todo: { number: 1, title: 'Invoice PDFs' } });
    await vi.advanceTimersByTimeAsync(0);
    const reviewId = queue.snapshot().items.find(item => item.todo?.kind === 'review')!.id;
    off = true;

    const shown = queue.snapshot().items;
    expect(shown.map(item => item.title)).toEqual([sessionStore.title]);
    expect(shown[0].todo).toBeUndefined();
    expect(() => queue.run({ type: 'answer', id: reviewId, answer: { choice: 'Accept' } })).toThrow(expect.objectContaining({ code: 'TODOS_DISABLED' }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(review.result).toBeUndefined();

    off = false;
    const back = queue.snapshot().items;
    expect(back.map(item => item.title).sort()).toEqual([sessionStore.title, 'T-1 is ready for review'].sort());
    expect(back.find(item => item.title === sessionStore.title)?.todo).toEqual({ number: 1, title: 'Invoice PDFs' });
  });

  it('still shows a card To-dos raised on a linked computer with an older Pane, which still runs To-dos, and sends the answer there', async () => {
    const env = { settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [] };
    const older = new NotifyQueue(env);
    const here = new NotifyQueue({ ...env, todosOff: () => true });
    void ask(older, { ui: 'options', title: 'Review it', choices: [{ label: 'Accept' }, { label: 'Ask for changes' }], todo: { number: 1, title: 'Invoice PDFs', kind: 'review' } }, { name: 'T-1', agent: 'Pane' });
    here.setRemote('studio', { machine: 'mac-studio', online: true, state: older.sharedState() });
    const [card] = here.snapshot().items;
    expect(card).toMatchObject({ title: 'Review it', state: 'waiting', machineId: 'studio' });
    expect(here.snapshot().queue).toEqual([card.id]);
    expect(here.remoteTarget(card.id)).toMatchObject({ machineId: 'studio', online: true });
  });

  it('withdraws the cards of paused tabs, leaving nothing in Notify and telling their agents', async () => {
    const { queue } = makeQueue();
    const paused = ask(queue, sessionStore, claude);
    ask(queue, migration, codex);
    expect(queue.hasOpenFor(['panel-1'])).toBe(true);

    queue.withdrawForPanels(['panel-1']);
    await vi.advanceTimersByTimeAsync(0);

    expect(paused.result).toMatchObject({ unavailable: 'Its tab was paused in Pane.' });
    expect(queue.hasOpenFor(['panel-1'])).toBe(false);
    expect(queue.snapshot().items.map(item => item.source.panelId)).toEqual(['panel-2']);
  });

  it("lets go of a put-away loop tab's call and keeps its card waiting for the answer", async () => {
    const { queue } = makeQueue();
    const call = ask(queue, sessionStore, claude);
    const id = onlyId(queue);

    queue.letGoForPanels(['panel-1']);
    await vi.advanceTimersByTimeAsync(0);
    expect(call.result).toMatchObject({ waiting: true, id });
    expect(queue.snapshot().queue).toEqual([id]);

    queue.run({ type: 'answer', id, answer: { choice: 'Keep Redis' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(queue.snapshot().items.find(item => item.id === id)).toMatchObject({ state: 'answered', answerSummary: 'Keep Redis' });
  });

  it('a dismissed card passes the move check, then ends like any other when the move pauses its tab', async () => {
    const { queue } = makeQueue();
    const dismissed = ask(queue, sessionStore, claude);
    const id = onlyId(queue);
    queue.run({ type: 'dismiss', id });
    // Still waiting, so the tab still has a card; the move check (isOpenForSession) leaves it out.
    expect(queue.hasOpenFor(['panel-1'])).toBe(true);

    // The move stops the source tab: the asker hears its question went unanswered, and the card leaves Notify.
    queue.withdrawForPanels(['panel-1']);
    await vi.advanceTimersByTimeAsync(0);
    expect(dismissed.result).toMatchObject({ unavailable: 'Its tab was paused in Pane.' });
    expect(queue.snapshot().items).toEqual([]);
    expect(queue.snapshot().queue).toEqual([]);
    expect(queue.snapshot().hidden).toEqual([]);
  });

  it('shows one question at a time, newest first, and the next one after an answer (T-88)', async () => {
    const { queue } = makeQueue();
    ask(queue, sessionStore, claude);
    vi.advanceTimersByTime(1_000);
    const second = ask(queue, migration, codex);
    const [newestId, olderId] = queue.snapshot().queue;
    expect(queue.snapshot().items.find(item => item.id === newestId)?.title).toBe(migration.title);
    expect(queue.snapshot().strip).toEqual({ kind: 'question', itemId: newestId });

    queue.run({ type: 'answer', id: newestId, answer: { approved: true } });
    expect(queue.snapshot().strip).toEqual({ kind: 'sent', itemId: newestId });
    expect(queue.snapshot().queue).toEqual([olderId]);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(second.result).toEqual({ approved: true });
    expect(queue.snapshot().strip).toEqual({ kind: 'question', itemId: olderId });
  });

  it('puts a question asked while another shows on top, like a stack (T-88)', () => {
    const { queue } = makeQueue();
    ask(queue, sessionStore, claude);
    const firstId = onlyId(queue);
    vi.advanceTimersByTime(1_000);
    ask(queue, migration, codex);
    const newestId = queue.snapshot().queue.find(id => id !== firstId);
    expect(queue.snapshot().queue).toEqual([newestId, firstId]);
    expect(queue.snapshot().strip).toEqual({ kind: 'question', itemId: newestId });
  });

  it('holds an answer 3 seconds, and Undo brings the question back with nothing sent', async () => {
    const { queue } = makeQueue();
    const call = ask(queue, migration);
    const id = onlyId(queue);

    queue.run({ type: 'answer', id, answer: { approved: false, note: 'Not on a Friday' } });
    await vi.advanceTimersByTimeAsync(2_900);
    expect(call.result).toBeUndefined();
    queue.run({ type: 'undo', id });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(call.result).toBeUndefined();
    expect(queue.snapshot().strip).toEqual({ kind: 'question', itemId: id });

    queue.run({ type: 'answer', id, answer: { approved: true } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(call.result).toEqual({ approved: true });
    expect(queue.snapshot().items.find(item => item.id === id)).toMatchObject({ state: 'answered', answerSummary: 'Approved' });
  });

  it('records a Dismiss on the item, which keeps waiting, and Undo of a later answer clears it', async () => {
    const { queue } = makeQueue();
    const call = ask(queue, migration);
    const id = onlyId(queue);

    queue.run({ type: 'dismiss', id });
    const dismissed = queue.snapshot().items.find(item => item.id === id);
    expect(dismissed).toMatchObject({ state: 'waiting', dismissedAt: expect.any(Number) });
    expect(queue.snapshot().queue).toEqual([id]);
    expect(queue.snapshot().hidden).toEqual([id]);

    queue.run({ type: 'answer', id, answer: { approved: true } });
    queue.run({ type: 'undo', id });
    expect(queue.snapshot().items.find(item => item.id === id)?.dismissedAt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(call.result).toBeUndefined();
  });

  it('expires a question asked from outside Pane when the caller disconnects and says so on the strip for 3 seconds', async () => {
    const { queue } = makeQueue();
    const controller = new AbortController();
    const call = ask(queue, sessionStore, outside, { signal: controller.signal });
    const id = onlyId(queue);

    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(call.result).toMatchObject({ unavailable: expect.any(String) });
    expect(queue.snapshot().strip).toEqual({ kind: 'expired', itemId: id });
    expect(queue.snapshot().queue).toEqual([]);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(queue.snapshot().strip).toBeNull();
    expect(queue.snapshot().items.find(item => item.id === id)?.state).toBe('expired');
  });

  it('skips a question to the back of the queue and brings a reminded one back later', async () => {
    const { queue } = makeQueue();
    ask(queue, sessionStore, claude);
    ask(queue, migration, codex);
    const [first, second] = queue.snapshot().queue;

    queue.run({ type: 'skip', id: first });
    expect(queue.snapshot().queue).toEqual([second, first]);

    queue.run({ type: 'remind', id: second, after: '10m' });
    expect(queue.snapshot().strip).toEqual({ kind: 'question', itemId: first });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(queue.snapshot().strip).toEqual({ kind: 'question', itemId: second });
  });

  it('snoozes a question for 3 minutes, then brings it back ahead of newer ones while its agent keeps waiting', async () => {
    const { queue } = makeQueue();
    const first = ask(queue, sessionStore, claude);
    ask(queue, migration, codex);
    const [firstId, secondId] = queue.snapshot().queue;

    queue.run({ type: 'remind', id: firstId, after: '3m' });
    expect(queue.snapshot().strip).toEqual({ kind: 'question', itemId: secondId });
    expect(queue.snapshot().items.find(item => item.id === firstId)?.snoozedUntil).toBe(new Date(2026, 9, 26, 9, 44).getTime());

    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(queue.snapshot().strip).toEqual({ kind: 'question', itemId: firstId });
    expect(queue.snapshot().items.find(item => item.id === firstId)).toMatchObject({ state: 'waiting', snoozedUntil: undefined });
    expect(first.result).toBeUndefined();
  });

  it('brings a "when I switch to Pane" reminder back when Pane comes to the front, inside Pane', () => {
    const { queue } = makeQueue();
    ask(queue, sessionStore);
    const id = onlyId(queue);

    queue.run({ type: 'remind', id, after: 'pane' });
    expect(queue.snapshot().strip).toBeNull();
    queue.setPaneFocused(true);
    expect(queue.snapshot()).toMatchObject({ strip: { kind: 'question', itemId: id }, stripSurface: 'pane' });
  });

  it('returns unavailable at once while Notify is off, and to every waiting agent when it is turned off', async () => {
    const { queue, setSettings } = makeQueue({ enabled: false });
    expect(await queue.ask({ question: sessionStore, source: claude })).toEqual({ unavailable: 'Approvals are off in Pane.', next: 'Ask in the terminal instead.' });

    setSettings({ enabled: true });
    const first = ask(queue, sessionStore, claude);
    const second = ask(queue, migration, codex);
    setSettings({ enabled: false });
    queue.turnOff();
    await vi.advanceTimersByTimeAsync(0);

    expect(first.result).toEqual({ unavailable: 'Approvals were turned off in Pane.', next: 'Ask in the terminal instead.' });
    expect(second.result).toEqual({ unavailable: 'Approvals were turned off in Pane.', next: 'Ask in the terminal instead.' });
    expect(queue.snapshot()).toMatchObject({ queue: [], strip: null });
  });

  it('shows an update on screen when nothing else is up, and sends it to the inbox while a question shows', async () => {
    const { queue } = makeQueue({ updatesHideAfterSeconds: 6 });
    const checks: NotifyQuestion = { ui: 'info', title: 'PR #812 checks passed' };

    expect(await queue.ask({ question: checks, source: claude })).toEqual({ delivered: 'screen' });
    expect(queue.snapshot().strip).toMatchObject({ kind: 'info' });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(queue.snapshot().strip).toBeNull();

    ask(queue, sessionStore);
    expect(await queue.ask({ question: checks, source: claude })).toEqual({ delivered: 'inbox' });
    expect(queue.snapshot().strip).toMatchObject({ kind: 'question' });
  });

  it('pauses the countdown of an update while it is hovered', async () => {
    const { queue } = makeQueue({ updatesHideAfterSeconds: 6 });
    await queue.ask({ question: { ui: 'info', title: 'Deploy finished' }, source: claude });
    const id = queue.snapshot().items[0].id;

    queue.run({ type: 'hover-info', id, hovering: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(queue.snapshot().strip).toMatchObject({ kind: 'info', itemId: id, hideAt: null });
    queue.run({ type: 'hover-info', id, hovering: false });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(queue.snapshot().strip).toBeNull();
  });

  it('keeps a short-limit client outside Pane waiting through resume calls, then gives up after 15 minutes', async () => {
    const { queue } = makeQueue();
    let result = await (async () => {
      const call = queue.ask({ question: sessionStore, source: outside, returnAfterMs: 50_000 });
      await vi.advanceTimersByTimeAsync(50_000);
      return call;
    })();
    expect(result).toMatchObject({ waiting: true });
    const id = 'id' in result ? result.id : '';

    for (let elapsed = 50_000; elapsed < 15 * 60_000;) {
      const call = queue.ask({ resume: id, source: outside, returnAfterMs: 50_000 });
      await vi.advanceTimersByTimeAsync(50_000);
      elapsed += 50_000;
      result = await call;
      if (!('waiting' in result)) break;
      expect(queue.snapshot().strip).toEqual({ kind: 'question', itemId: id });
    }
    expect(result).toEqual({ unavailable: 'Nobody answered within 15 minutes.', next: 'Ask in the terminal instead.' });
    expect(queue.snapshot().items.find(item => item.id === id)?.state).toBe('expired');
  });

  it('delivers an answer sent just before the 15-minute cap instead of expiring it', async () => {
    const { queue } = makeQueue();
    let call = queue.ask({ question: sessionStore, source: outside, returnAfterMs: 50_000 });
    const id = onlyId(queue);
    // 17 resume rounds of 50 s reach 14:10; the last call then runs into the cap at 15:00.
    for (let round = 0; round < 17; round += 1) {
      await vi.advanceTimersByTimeAsync(50_000);
      expect(await call).toMatchObject({ waiting: true });
      call = queue.ask({ resume: id, source: outside, returnAfterMs: 50_000 });
    }
    await vi.advanceTimersByTimeAsync(49_000);

    // Answered at 14:59: the 3 s Undo hold ends after the cap.
    queue.run({ type: 'answer', id, answer: { choice: 'Keep Redis' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await call).toEqual({ answer: 'Keep Redis' });
    expect(queue.snapshot().items.find(item => item.id === id)?.state).toBe('answered');
  });

  it('ends a call past its 15 minutes when the answer held at the cap is undone', async () => {
    const { queue } = makeQueue();
    let call = queue.ask({ question: sessionStore, source: outside, returnAfterMs: 50_000 });
    const id = onlyId(queue);
    for (let round = 0; round < 17; round += 1) {
      await vi.advanceTimersByTimeAsync(50_000);
      expect(await call).toMatchObject({ waiting: true });
      call = queue.ask({ resume: id, source: outside, returnAfterMs: 50_000 });
    }
    await vi.advanceTimersByTimeAsync(49_000);

    // Answered at 14:59 and undone at 15:01, after the cap passed during the hold.
    queue.run({ type: 'answer', id, answer: { choice: 'Keep Redis' } });
    await vi.advanceTimersByTimeAsync(2_000);
    queue.run({ type: 'undo', id });
    expect(await call).toEqual({ unavailable: 'Nobody answered within 15 minutes.', next: 'Ask in the terminal instead.' });
    expect(queue.snapshot().items.find(item => item.id === id)?.state).toBe('expired');
  });

  it('keeps an answer given late in the resume grace, though no resume arrives before its Undo hold ends', async () => {
    const { queue } = makeQueue();
    const first = queue.ask({ question: sessionStore, source: outside, returnAfterMs: 50_000 });
    await vi.advanceTimersByTimeAsync(50_000);
    const waiting = await first;
    const id = 'id' in waiting ? waiting.id : '';

    // 28 s into the 30 s grace: the Undo hold ends after it.
    await vi.advanceTimersByTimeAsync(28_000);
    queue.run({ type: 'answer', id, answer: { choice: 'Keep Redis' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(queue.snapshot().items.find(item => item.id === id)?.state).toBe('answered');
    expect(await queue.ask({ resume: id, source: outside })).toEqual({ answer: 'Keep Redis' });
  });

  it('gives a client between resume calls a new grace when an answer is undone, then expires it', async () => {
    const { queue } = makeQueue();
    const first = queue.ask({ question: sessionStore, source: outside, returnAfterMs: 50_000 });
    await vi.advanceTimersByTimeAsync(50_000);
    const waiting = await first;
    const id = 'id' in waiting ? waiting.id : '';
    const state = () => queue.snapshot().items.find(item => item.id === id)?.state;

    await vi.advanceTimersByTimeAsync(28_000);
    queue.run({ type: 'answer', id, answer: { choice: 'Keep Redis' } });
    await vi.advanceTimersByTimeAsync(1_000);
    queue.run({ type: 'undo', id });
    await vi.advanceTimersByTimeAsync(29_000);
    expect(state()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state()).toBe('expired');
  });

  it('keeps a question open when an option that needs words is answered without them, and takes the typed reply', async () => {
    const { queue } = makeQueue();
    const answer = queue.ask({ question: { ui: 'options', title: 'Email the print shop?', choices: [{ label: 'Send it' }, { label: 'Change something', needsText: true }] }, source: claude });
    const id = onlyId(queue);
    const needsWords = expect.objectContaining({ code: 'ERR_NOTIFY_NEEDS_WORDS' });
    // A released phone's button, its Watch, and a typed reply that only names the option.
    expect(() => queue.run({ type: 'answer', id, answer: { choice: 'Change something' } })).toThrow(needsWords);
    expect(() => queue.run({ type: 'answer', id, answer: { picks: ['Change something'] } })).toThrow(needsWords);
    expect(() => queue.run({ type: 'answer', id, answer: { text: 'Change something.' } })).toThrow(needsWords);
    expect(queue.snapshot().items.find(item => item.id === id)?.state).toBe('waiting');
    // The released phone's own note beside the pick.
    queue.run({ type: 'answer', id, answer: { choice: 'Change something', note: 'Say by Friday' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await answer).toEqual({ answer: 'Change something', note: 'Say by Friday' });
  });

  it('delivers an answer given between two resume calls to the next one', async () => {
    const { queue } = makeQueue();
    const first = queue.ask({ question: sessionStore, source: claude, returnAfterMs: 50_000 });
    await vi.advanceTimersByTimeAsync(50_000);
    const waiting = await first;
    const id = 'id' in waiting ? waiting.id : '';

    queue.run({ type: 'answer', id, answer: { choice: 'Keep Redis', note: 'ops is busy' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await queue.ask({ resume: id, source: claude, returnAfterMs: 50_000 })).toEqual({ answer: 'Keep Redis', note: 'ops is busy' });
  });

  it('expires a question asked from outside Pane when no resume arrives', async () => {
    const { queue } = makeQueue();
    const first = queue.ask({ question: sessionStore, source: outside, returnAfterMs: 50_000 });
    await vi.advanceTimersByTimeAsync(50_000);
    const waiting = await first;
    const id = 'id' in waiting ? waiting.id : '';

    await vi.advanceTimersByTimeAsync(60_000);
    expect(queue.snapshot().items.find(item => item.id === id)?.state).toBe('expired');
    expect(await queue.ask({ resume: id, source: outside })).toMatchObject({ unavailable: expect.any(String) });
  });

  it("keeps a tab's question waiting with no 15-minute cap and no resume, and says the answer comes to the tab", async () => {
    const { queue } = makeQueue();
    const first = queue.ask({ question: sessionStore, source: claude, returnAfterMs: 50_000 });
    await vi.advanceTimersByTimeAsync(50_000);
    const waiting = await first;
    expect(waiting).toMatchObject({ waiting: true, next: expect.stringContaining('typed into this tab') });
    const id = 'id' in waiting ? waiting.id : '';

    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(queue.snapshot().items.find(item => item.id === id)?.state).toBe('waiting');
    expect(queue.snapshot().queue).toEqual([id]);
    // --resume still works, and a call past 15 minutes waits a full round instead of giving up.
    const resumed = queue.ask({ resume: id, source: claude, returnAfterMs: 50_000 });
    await vi.advanceTimersByTimeAsync(40_000);
    queue.run({ type: 'answer', id, answer: { choice: 'Keep Redis' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await resumed).toEqual({ answer: 'Keep Redis' });
  });

  it("lets go of a tab's call when its agent sits idle at its prompt for 10 seconds, and the card waits on", async () => {
    const { queue } = makeQueue();
    const call = ask(queue, sessionStore, codex);
    const id = onlyId(queue);

    queue.panelStatus('panel-2', true);
    await vi.advanceTimersByTimeAsync(5_000);
    queue.panelStatus('panel-2', false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(call.result).toBeUndefined();

    queue.panelStatus('panel-2', true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(call.result).toMatchObject({ waiting: true, id });
    expect(queue.snapshot().items.find(item => item.id === id)?.state).toBe('waiting');
  });

  it('clears Earlier today at local midnight', async () => {
    const { queue } = makeQueue();
    ask(queue, sessionStore);
    const id = onlyId(queue);
    queue.run({ type: 'answer', id, answer: { choice: 'Stateless JWT' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(queue.snapshot().items.map(item => item.answerSummary)).toEqual(['Stateless JWT']);

    vi.advanceTimersByTime(24 * 60 * 60_000 - 1_000);
    expect(queue.snapshot().items).toHaveLength(1);
    vi.advanceTimersByTime(2_000);
    expect(queue.snapshot().items).toEqual([]);
  });

  it('chooses where the strip shows from focus, Show outside Pane, Pause and the round', () => {
    const { queue, setSettings } = makeQueue();
    ask(queue, sessionStore);
    expect(queue.snapshot().stripSurface).toBe('window');

    queue.setPaneFocused(true);
    expect(queue.snapshot().stripSurface).toBe('pane');
    queue.setPaneFocused(false);
    setSettings({ showOutsidePane: false });
    expect(queue.snapshot().stripSurface).toBeNull();

    setSettings({ showOutsidePane: true });
    queue.run({ type: 'pause', minutes: 60 });
    expect(queue.snapshot()).toMatchObject({ stripSurface: null, pausedUntil: expect.any(Number) });
    vi.advanceTimersByTime(60 * 60_000);
    expect(queue.snapshot().stripSurface).toBe('window');

    queue.setRoundOpen(true);
    expect(queue.snapshot().stripSurface).toBeNull();
  });

  it('off by default, hands each question over once for a system notification while Pane is in the background', () => {
    const { queue } = makeQueue({ showOutsidePane: DEFAULT_NOTIFY_SETTINGS.showOutsidePane });
    const titles = () => queue.takeUnannounced().map(item => item.title);
    ask(queue, sessionStore);
    expect(queue.snapshot().stripSurface).toBeNull();
    expect(titles()).toEqual(['Which session store should the refactor use?']);
    expect(titles()).toEqual([]);

    // Seen in Pane: no notification, then or after leaving it.
    queue.setPaneFocused(true);
    ask(queue, migration);
    expect(titles()).toEqual([]);
    queue.setPaneFocused(false);
    expect(titles()).toEqual([]);

    // Paused: it waits for the pause to end.
    queue.run({ type: 'pause', minutes: 60 });
    ask(queue, { ui: 'ask', title: 'Which region?' });
    expect(titles()).toEqual([]);
    vi.advanceTimersByTime(60 * 60_000);
    expect(titles()).toEqual(['Which region?']);

    // A snooze that ends announces the question again.
    const firstAsked = queue.snapshot().items.find(item => item.title === sessionStore.title)?.id ?? '';
    queue.run({ type: 'remind', id: firstAsked, after: '10m' });
    vi.advanceTimersByTime(10 * 60_000);
    expect(titles()).toEqual(['Which session store should the refactor use?']);
  });

  it('hands over no notification for a floating card, or a health card', () => {
    const { queue, setSettings } = makeQueue();
    ask(queue, sessionStore);
    expect(queue.takeUnannounced()).toEqual([]);
    setSettings({ showOutsidePane: false });
    ask(queue, { ...migration, machineHealth: { kind: 'disk', level: 'critical', hostname: 'mac', rows: [], agentPrompt: '' } });
    expect(queue.takeUnannounced()).toEqual([]);
  });

  it('hands each question over for a system notification while a screen reader runs, though the shelf shows it', () => {
    let screenReader = true;
    const settings = { ...DEFAULT_NOTIFY_SETTINGS, showOutsidePane: true };
    const queue = new NotifyQueue({ settings: () => settings, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [], screenReader: () => screenReader });
    ask(queue, sessionStore);
    expect(queue.snapshot().stripSurface).toBe('window');
    expect(queue.takeUnannounced().map(item => item.title)).toEqual(['Which session store should the refactor use?']);

    screenReader = false;
    ask(queue, migration);
    expect(queue.takeUnannounced()).toEqual([]);
  });

  it('returns an overlapping resume call instead of leaving it waiting forever', async () => {
    const { queue } = makeQueue();
    const first = queue.ask({ question: sessionStore, source: claude, returnAfterMs: 50_000 });
    await vi.advanceTimersByTimeAsync(50_000);
    const waiting = await first;
    const id = 'id' in waiting ? waiting.id : '';

    const older = queue.ask({ resume: id, source: claude, returnAfterMs: 50_000 });
    const newer = queue.ask({ resume: id, source: claude, returnAfterMs: 50_000 });
    expect(await older).toEqual({ unavailable: 'Another notify call is now waiting on this question.', next: 'Ask in the terminal instead.' });

    queue.run({ type: 'answer', id, answer: { choice: 'Keep Redis' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await newer).toEqual({ answer: 'Keep Redis' });
  });

  it('shows a new question at once even while an update is on screen and hovered', async () => {
    const { queue } = makeQueue();
    await queue.ask({ question: { ui: 'info', title: 'Deploy finished' }, source: claude });
    const updateId = queue.snapshot().items[0].id;
    queue.run({ type: 'hover-info', id: updateId, hovering: true });

    ask(queue, sessionStore);
    expect(queue.snapshot().strip).toEqual({ kind: 'question', itemId: onlyId(queue) });
    expect(queue.snapshot().items.find(item => item.id === updateId)?.state).toBe('info');
  });

  it('rejects an answer that is not one of the choices', () => {
    const { queue } = makeQueue();
    ask(queue, sessionStore);
    expect(() => queue.run({ type: 'answer', id: onlyId(queue), answer: { choice: 'MongoDB' } })).toThrow(/doesn't fit/);
  });
});

/** A host and the screens that saved it as the machine `studio`, wired the way its event stream wires them. */
function connect(host: NotifyQueue, ...screens: NotifyQueue[]) {
  const push = () => { for (const screen of screens) screen.setRemote('studio', { machine: 'mac-studio', online: true, state: host.sharedState() }); };
  host.on('change', push);
  push();
}

/** The key a screen gives the studio machine's question: its machine id, then its id there. */
const onStudio = (id: string) => `studio:${id}`;

describe('NotifyQueue across machines', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 26, 9, 41));
  });
  afterEach(() => vi.useRealTimers());

  it('merges two machines\' questions of the same millisecond in the order the Approvals list shows them (T-88)', () => {
    const { queue: host } = makeQueue({}, 'mac-studio');
    const { queue: laptop } = makeQueue({}, 'parsa-devbox');
    connect(host, laptop);
    ask(host, sessionStore, claude);
    ask(laptop, migration, codex);
    ask(host, { ui: 'ask', title: 'Which region?' }, claude);
    const { items, queue } = laptop.snapshot();
    const listed = [...items].filter(item => item.state === 'waiting').sort(newestFirst).map(item => item.id);
    expect(queue).toEqual(listed);
  });

  it('keeps Skip: a skipped question stays behind a newer one of the same millisecond (T-88)', () => {
    const { queue } = makeQueue();
    ask(queue, sessionStore, claude);
    ask(queue, migration, codex);
    const [first, second] = queue.snapshot().queue;
    queue.run({ type: 'skip', id: first });
    expect(queue.snapshot().queue).toEqual([second, first]);
    ask(queue, { ui: 'ask', title: 'Which region?' }, claude);
    expect(queue.snapshot().queue.slice(-1)).toEqual([first]);
  });

  it("shows the host's question beside the screen's own, each naming its machine, and each answer reaches only its agent", async () => {
    const { queue: host } = makeQueue({}, 'mac-studio');
    const { queue: laptop } = makeQueue({}, 'parsa-devbox');
    connect(host, laptop);
    const hostCall = ask(host, sessionStore, claude);
    vi.advanceTimersByTime(1_000);
    const laptopCall = ask(laptop, migration, codex);

    const hostId = onlyId(host);
    // The laptop's question is newer, so it leads (T-88).
    const [laptopId, hostKey] = laptop.snapshot().queue;
    expect(hostKey).toBe(onStudio(hostId));
    expect(laptop.snapshot().items.map(item => [item.title, item.machine])).toEqual([
      ['Apply migration 0042 to staging?', 'parsa-devbox'],
      ['Which session store should the refactor use?', 'mac-studio'],
    ]);
    expect(laptop.snapshot().strip).toEqual({ kind: 'question', itemId: laptopId });
    expect(laptop.remoteTarget(hostKey)).toEqual({ machineId: 'studio', machine: 'mac-studio', online: true, id: hostId, ui: 'options' });
    expect(laptop.remoteTarget(laptopId)).toBeNull();

    laptop.startSendingHere(hostKey);
    host.runRemote({ type: 'answer', id: hostId, answer: { choice: 'Keep Redis' } }, 'parsa-devbox', null);
    laptop.endSendingHere(hostKey, true);
    laptop.run({ type: 'answer', id: laptopId, answer: { approved: true } });
    await vi.advanceTimersByTimeAsync(3_000);

    expect(hostCall.result).toEqual({ answer: 'Keep Redis' });
    expect(laptopCall.result).toEqual({ approved: true });
  });

  describe('an answer names the version it was given to', () => {
    /** A plan approval its asker has updated once: it is at version 2. */
    const updatedOnce = () => {
      const { queue: host } = makeQueue({}, 'mac-studio');
      const call = ask(host, { ui: 'approve', title: 'Approve plan v1?' }, claude);
      const id = onlyId(host);
      void host.update({ panelId: claude.panelId }, id, { asked: '', whatChanged: 'Dropped the cache step', title: 'Approve plan v2?' });
      expect(host.snapshot().items[0]).toMatchObject({ title: 'Approve plan v2?', version: 2, state: 'waiting' });
      return { host, id, call };
    };

    it('refuses one given to an earlier version, from another screen or this one, and the question keeps waiting', () => {
      const { host, id, call } = updatedOnce();
      const stale = { type: 'answer' as const, id, answer: { approved: true }, version: 1 };
      expect(() => host.runRemote(stale, 'Apple Watch', null)).toThrow(expect.objectContaining({
        code: 'ERR_NOTIFY_CHANGED',
        message: 'This question changed: auth-refactor updated it after the version you answered (you saw version 1, it is now version 2). Nothing was sent.',
        next: 'Review the new version, then answer again.',
      }));
      expect(() => host.run(stale)).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_CHANGED' }));
      expect(host.snapshot().items[0]).toMatchObject({ state: 'waiting', version: 2 });
      expect(call.result).toBeUndefined();
    });

    it('takes one given to the current version', async () => {
      const { host, id } = updatedOnce();
      host.runRemote({ type: 'answer', id, answer: { approved: true }, version: 2 }, "Parsa's iPhone", null);
      expect(host.snapshot().items[0]).toMatchObject({ state: 'sent', answeredOn: "Parsa's iPhone" });
    });

    it('takes one that names no version, as a phone from before versions were sent gives it', () => {
      const { host, id } = updatedOnce();
      host.runRemote({ type: 'answer', id, answer: { approved: true } }, "Parsa's iPhone", null);
      expect(host.snapshot().items[0].state).toBe('sent');
    });

    it('counts an item never updated as version 1', () => {
      const { queue: host } = makeQueue({}, 'mac-studio');
      ask(host, migration, claude);
      const id = onlyId(host);
      expect(host.snapshot().items[0].version).toBeUndefined();
      expect(() => host.runRemote({ type: 'answer', id, answer: { approved: true }, version: 2 }, 'parsa-devbox', null)).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_CHANGED' }));
      host.run({ type: 'answer', id, answer: { approved: true }, version: 1 });
      expect(host.snapshot().items[0].state).toBe('sent');
    });

    it('says an answered question was answered, whichever version the late answer names', () => {
      const { host, id } = updatedOnce();
      host.runRemote({ type: 'answer', id, answer: { approved: true }, version: 2 }, "Parsa's iPhone", null);
      expect(() => host.runRemote({ type: 'answer', id, answer: { approved: false }, version: 1 }, 'Apple Watch', null)).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_ANSWERED' }));
    });
  });

  it('holds an answer from another device on every screen, and Undo from a third one brings it back everywhere', async () => {
    const { queue: host } = makeQueue({}, 'mac-studio');
    const { queue: answering } = makeQueue({}, 'parsa-devbox');
    const { queue: watching } = makeQueue({}, 'parsa-air');
    connect(host, answering, watching);
    const call = ask(host, migration, claude);
    const id = onlyId(host);

    answering.startSendingHere(onStudio(id));
    host.runRemote({ type: 'answer', id, answer: { approved: true } }, 'parsa-devbox', null);
    answering.endSendingHere(onStudio(id), true);
    expect(host.snapshot().strip).toEqual({ kind: 'sent', itemId: id });
    for (const screen of [answering, watching]) expect(screen.snapshot().strip).toEqual({ kind: 'sent', itemId: onStudio(id) });
    expect(host.snapshot().items[0].answeredOn).toBe('parsa-devbox');
    expect(answering.snapshot().items[0].answeredOn).toBeUndefined();
    expect(watching.snapshot().items[0].answeredOn).toBe('parsa-devbox');

    host.runRemote({ type: 'undo', id }, "Parsa's iPhone", null);
    expect(host.snapshot().strip).toEqual({ kind: 'question', itemId: id });
    for (const screen of [answering, watching]) expect(screen.snapshot().strip).toEqual({ kind: 'question', itemId: onStudio(id) });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(call.result).toBeUndefined();

    host.run({ type: 'answer', id, answer: { approved: false } });
    expect(watching.snapshot().items[0].answeredOn).toBe('mac-studio');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(call.result).toEqual({ approved: false });
  });

  it('takes a spoken reply to an options question: a named choice becomes that choice, anything else reaches the agent as said', async () => {
    const { queue: host } = makeQueue({}, 'mac-studio');
    const named = ask(host, sessionStore, claude);
    host.runRemote({ type: 'answer', id: onlyId(host), answer: { text: ' keep redis. ' } }, 'Even G2', null);
    const ownWords = ask(host, sessionStore, codex);
    host.runRemote({ type: 'answer', id: onlyId(host), answer: { text: 'Use SQLite for now' } }, 'Even G2', null);
    await vi.advanceTimersByTimeAsync(3_000);

    expect(named.result).toEqual({ answer: 'Keep Redis' });
    expect(ownWords.result).toEqual({ answer: 'Use SQLite for now' });
  });

  it('refuses a command for a question that is no longer waiting, and the agent gets one answer', async () => {
    const { queue: host } = makeQueue({}, 'mac-studio');
    const call = ask(host, sessionStore, claude);
    const id = onlyId(host);

    host.runRemote({ type: 'answer', id, answer: { choice: 'Postgres table' } }, "Parsa's iPhone");
    expect(() => host.runRemote({ type: 'answer', id, answer: { choice: 'Keep Redis' } }, 'parsa-devbox'))
      .toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_ANSWERED', message: "Already answered by you on Parsa's iPhone. Nothing was sent." }));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(call.result).toEqual({ answer: 'Postgres table' });

    const controller = new AbortController();
    ask(host, migration, outsideCodex, { signal: controller.signal });
    const expired = onlyId(host);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(() => host.runRemote({ type: 'answer', id: expired, answer: { approved: true } }, 'parsa-devbox', null))
      .toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_EXPIRED', message: 'Codex stopped waiting on this question. Nothing was sent.' }));
    expect(() => host.runRemote({ type: 'answer', id: 'gone', answer: { approved: true } }, 'parsa-devbox', null))
      .toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_GONE' }));
  });

  it("shares hide, remind and skip from another screen, and keeps a 'when I switch to Pane' reminder on that screen", async () => {
    const { queue: host } = makeQueue({}, 'mac-studio');
    const { queue: laptop } = makeQueue({}, 'parsa-devbox');
    connect(host, laptop);
    ask(host, sessionStore, claude);
    ask(host, migration, codex);
    const [first, second] = host.snapshot().queue;

    host.runRemote({ type: 'skip', id: first }, 'parsa-devbox', null);
    expect(laptop.snapshot().queue).toEqual([onStudio(second), onStudio(first)]);
    host.runRemote({ type: 'dismiss', id: second }, 'parsa-devbox', null);
    expect(host.snapshot().strip).toEqual({ kind: 'question', itemId: first });
    expect(laptop.snapshot().strip).toEqual({ kind: 'question', itemId: onStudio(first) });
    host.runRemote({ type: 'remind', id: first, after: '10m' }, 'parsa-devbox', null);
    expect(laptop.snapshot().strip).toBeNull();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(laptop.snapshot().strip).toEqual({ kind: 'question', itemId: onStudio(first) });

    laptop.remindHere(onStudio(first));
    expect(laptop.snapshot().strip).toBeNull();
    expect(host.snapshot().strip).toEqual({ kind: 'question', itemId: first });
    laptop.setPaneFocused(true);
    expect(laptop.snapshot()).toMatchObject({ strip: { kind: 'question', itemId: onStudio(first) }, stripSurface: 'pane' });
  });

  it("keeps a machine's questions while it is offline, and drops them once it is no longer saved", () => {
    const { queue: host } = makeQueue({}, 'mac-studio');
    const { queue: laptop } = makeQueue({}, 'parsa-devbox');
    connect(host, laptop);
    ask(host, sessionStore, claude);
    const id = onlyId(host);

    laptop.setRemote('studio', { machine: 'mac-studio', online: false });
    expect(laptop.snapshot()).toMatchObject({ strip: { kind: 'question', itemId: onStudio(id) }, queue: [onStudio(id)] });
    expect(laptop.snapshot().items[0]).toMatchObject({ machine: 'mac-studio', unreachable: true });
    laptop.setRemote('studio', null);
    expect(laptop.snapshot()).toMatchObject({ items: [], strip: null, queue: [] });
  });

  it("chimes on a screen when the host's question arrives, and says on the strip when its agent stops waiting", async () => {
    const { queue: host } = makeQueue({}, 'mac-studio');
    const { queue: laptop } = makeQueue({}, 'parsa-devbox');
    connect(host, laptop);
    const chimes = vi.fn();
    laptop.on('chime', chimes);
    const controller = new AbortController();
    ask(host, sessionStore, outside, { signal: controller.signal });
    const id = onlyId(host);
    expect(chimes).toHaveBeenCalledTimes(1);

    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(laptop.snapshot().strip).toEqual({ kind: 'expired', itemId: onStudio(id) });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(laptop.snapshot().strip).toBeNull();
  });

  it("ends Undo on every screen when the host delivers, and keeps the host's 'when I switch to Pane' to the host", async () => {
    const { queue: host } = makeQueue({}, 'mac-studio');
    const { queue: laptop } = makeQueue({}, 'parsa-devbox');
    connect(host, laptop);
    ask(host, migration, codex);
    vi.advanceTimersByTime(1_000);
    ask(host, sessionStore, claude);
    // Newest first (T-88): the session-store question, asked last, leads.
    const [first, second] = host.snapshot().queue;

    host.run({ type: 'remind', id: second, after: 'pane' });
    expect(laptop.snapshot().hidden).not.toContain(onStudio(second));

    host.run({ type: 'answer', id: first, answer: { choice: 'Keep Redis' } });
    expect(laptop.snapshot().strip).toEqual({ kind: 'sent', itemId: onStudio(first) });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(laptop.snapshot().strip).toEqual({ kind: 'question', itemId: onStudio(second) });
  });

  it("doesn't chime for the host's questions while this screen's Notify is off", () => {
    const { queue: host } = makeQueue({}, 'mac-studio');
    const { queue: laptop } = makeQueue({ enabled: false }, 'parsa-devbox');
    connect(host, laptop);
    const chimes = vi.fn();
    laptop.on('chime', chimes);
    ask(host, sessionStore, claude);
    expect(chimes).not.toHaveBeenCalled();
  });

  it("clears the host's questions quietly on every screen when the host turns Notify off", async () => {
    const { queue: host, setSettings } = makeQueue({}, 'mac-studio');
    const { queue: laptop } = makeQueue({}, 'parsa-devbox');
    connect(host, laptop);
    const call = ask(host, sessionStore, claude);

    setSettings({ enabled: false });
    host.turnOff();
    await vi.advanceTimersByTimeAsync(0);
    expect(call.result).toEqual({ unavailable: 'Approvals were turned off in Pane.', next: 'Ask in the terminal instead.' });
    expect(laptop.snapshot()).toMatchObject({ queue: [], strip: null });
  });

  it("ignores a host snapshot older than the state it already shows, and takes a restarted host's", () => {
    const { queue: host } = makeQueue({}, 'mac-studio');
    const { queue: laptop } = makeQueue({}, 'parsa-devbox');
    const emptyRead = host.sharedState();
    connect(host, laptop);
    ask(host, sessionStore, claude);
    const id = onlyId(host);

    // The reconnect read was taken before the question; it lands after the question's event.
    laptop.setRemote('studio', { machine: 'mac-studio', online: true, state: emptyRead });
    expect(laptop.snapshot().queue).toEqual([onStudio(id)]);

    // And a read taken while it waited can't bring it back once it is answered.
    const waitingRead = host.sharedState();
    host.run({ type: 'answer', id, answer: { choice: 'Keep Redis' } });
    laptop.setRemote('studio', { machine: 'mac-studio', online: true, state: waitingRead });
    expect(laptop.snapshot().items.find(item => item.id === onStudio(id))?.state).toBe('sent');

    const { queue: restarted } = makeQueue({}, 'mac-studio');
    laptop.setRemote('studio', { machine: 'mac-studio', online: true, state: restarted.sharedState() });
    expect(laptop.snapshot().items).toEqual([]);
  });
});
