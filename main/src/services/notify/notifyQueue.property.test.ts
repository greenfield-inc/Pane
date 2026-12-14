import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { PaneError } from '../../../../shared/paneError';
import { assertSame, forAll, PROPERTY_TEST_TIMEOUT_MS, shorterLists, type Rng } from '../../../../shared/testing/propertyTest';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyAnswer, type NotifyQuestion, type NotifyResult } from '../../../../shared/types/notify';
import { NotifyQueue } from './notifyQueue';

// A card's life: it waits, is answered and held 3 seconds for Undo, then reaches its asker once.
// Its asker can post a new version, and the person can dismiss, close and reopen it. These run
// random orders of those steps against a plain model of that life and compare the two after each.

type Step =
  | { kind: 'ask'; approve: boolean }
  | { kind: 'update'; card: number }
  /** `seen`: the version the answering screen shows, as its distance behind the current one; undefined: a screen that sends none. */
  | { kind: 'answer'; card: number; yes: boolean; seen?: number }
  | { kind: 'undo' | 'close' | 'reopen' | 'dismiss'; card: number }
  | { kind: 'wait'; ms: number };

function step(rng: Rng): Step {
  const card = rng.int(0, 5);
  const kind = rng.pick(['ask', 'ask', 'update', 'update', 'answer', 'answer', 'answer', 'answer', 'undo', 'undo', 'close', 'reopen', 'dismiss', 'wait', 'wait', 'wait'] as const);
  if (kind === 'ask') return { kind, approve: rng.bool() };
  if (kind === 'answer') return { kind, card, yes: rng.bool(), seen: rng.pick([undefined, 0, 0, 1, 1, 2]) };
  // Either side of the 3 second hold, and of the confirmations a strip shows.
  if (kind === 'wait') return { kind, ms: rng.pick([1, 500, 2_999, 3_000, 3_001, 7_000]) };
  return { kind, card };
}

const OPTIONS = ['Postgres table', 'Keep Redis'];
const UNDO_MS = 3_000;

/** What a card is, by the rules above. `call`: the asker's call waiting on it, as an index into the calls made. */
interface Card {
  id: string;
  approve: boolean;
  state: 'waiting' | 'sent' | 'answered' | 'closed';
  version: number;
  dismissed: boolean;
  call: number | undefined;
  sent?: { at: number; result: NotifyResult };
}

const errorCode = (run: () => void | Promise<void>): string | undefined => {
  try {
    run();
    return undefined;
  } catch (error) {
    if (error instanceof PaneError) return error.code;
    throw error;
  }
};

async function play(steps: Step[]): Promise<void> {
  const queue = new NotifyQueue({ settings: () => ({ ...DEFAULT_NOTIFY_SETTINGS, showOutsidePane: true }), showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [] });
  /** What each call returned, in the order the calls were made; a call still waiting has none. */
  const returned: NotifyResult[][] = [];
  const expected: NotifyResult[][] = [];
  const cards: Card[] = [];
  let now = 0;
  const open = (call: Promise<NotifyResult>): number => {
    const results: NotifyResult[] = [];
    returned.push(results);
    expected.push([]);
    void call.then(result => results.push(result));
    return returned.length - 1;
  };
  const end = (card: Card, result: NotifyResult) => {
    if (card.call !== undefined) expected[card.call].push(result);
    card.call = undefined;
  };
  const view = () => JSON.stringify(queue.snapshot());

  try {
    for (const [index, action] of steps.entries()) {
      const card = 'card' in action ? cards[action.card] : undefined;
      const label = `step ${index + 1} (${JSON.stringify(action)})`;
      const before = view();
      let unchanged = false;

      if (action.kind === 'ask') {
        const panelId = `panel-${cards.length}`;
        const question: NotifyQuestion = action.approve
          ? { ui: 'approve', title: `Apply migration ${cards.length} to staging?` }
          : { ui: 'options', title: `Which store should refactor ${cards.length} use?`, choices: OPTIONS.map(label => ({ label })) };
        const call = open(queue.ask({ question, source: { paneId: `pane-${cards.length}`, panelId, name: `tab ${cards.length}`, agent: 'Claude' } }));
        const id = queue.snapshot().items.find(item => item.source.panelId === panelId)?.id;
        if (!id) throw new Error(`${label}: the card is not listed`);
        cards.push({ id, approve: action.approve, state: 'waiting', version: 1, dismissed: false, call });
      } else if (action.kind === 'wait') {
        await vi.advanceTimersByTimeAsync(action.ms);
        now += action.ms;
        for (const held of cards) {
          if (held.state !== 'sent' || !held.sent || held.sent.at + UNDO_MS > now) continue;
          held.state = 'answered';
          end(held, held.sent.result);
        }
      } else if (!card) {
        continue;
      } else if (action.kind === 'update') {
        let call: Promise<NotifyResult> | undefined;
        let refused: string | undefined;
        try {
          call = queue.update({ panelId: `panel-${action.card}` }, card.id, { asked: '', whatChanged: 'Reworded the question', title: `Version ${card.version + 1} of question ${action.card}?` });
        } catch (error) {
          if (!(error instanceof PaneError)) throw error;
          refused = error.code;
        }
        if (card.state === 'waiting') {
          if (!call) throw new Error(`${label}: a waiting card refused a new version with ${refused}`);
          end(card, { unavailable: 'Another notify call is now waiting on this question.', next: 'x' });
          card.call = open(call);
          card.version += 1;
          card.dismissed = false;
        } else {
          assertSame(refused, 'ERR_NOTIFY_GONE', `${label}: a card that is not waiting takes no new version`);
          unchanged = true;
        }
      } else if (action.kind === 'answer') {
        const answer: NotifyAnswer = card.approve ? { approved: action.yes } : { choice: OPTIONS[action.yes ? 0 : 1] };
        const seen = action.seen === undefined ? undefined : card.version - action.seen;
        const refused = errorCode(() => queue.run({ type: 'answer', id: card.id, answer, version: seen }));
        if (card.state !== 'waiting') {
          assertSame(refused, undefined, `${label}: a second answer is dropped quietly`);
          unchanged = true;
        } else if (seen !== undefined && seen !== card.version) {
          assertSame(refused, 'ERR_NOTIFY_CHANGED', `${label}: an answer to version ${seen} of a card now on version ${card.version}`);
          unchanged = true;
        } else {
          assertSame(refused, undefined, `${label}: an answer to the version shown`);
          card.state = 'sent';
          card.dismissed = false;
          card.sent = { at: now, result: card.approve ? { approved: action.yes } : { answer: OPTIONS[action.yes ? 0 : 1] } };
        }
      } else if (action.kind === 'undo') {
        queue.run({ type: 'undo', id: card.id });
        if (card.state === 'sent') card.state = 'waiting';
        else unchanged = true;
      } else if (action.kind === 'close') {
        const refused = errorCode(() => queue.run({ type: 'close', id: card.id }));
        if (card.state === 'waiting' || card.state === 'sent') {
          assertSame(refused, undefined, `${label}: an open card closes`);
          card.state = 'closed';
          card.dismissed = false;
          end(card, { unavailable: 'The person closed this question.', next: 'x' });
        } else {
          assertSame(refused, card.state === 'closed' ? 'ERR_NOTIFY_EXPIRED' : 'ERR_NOTIFY_ANSWERED', `${label}: a card that ended is not closed again`);
          unchanged = true;
        }
      } else if (action.kind === 'reopen') {
        queue.run({ type: 'reopen', id: card.id });
        if (card.state === 'closed') card.state = 'waiting';
        else unchanged = true;
      } else {
        queue.run({ type: 'dismiss', id: card.id });
        if (card.state === 'waiting') card.dismissed = true;
      }

      await vi.advanceTimersByTimeAsync(0);
      const shown = queue.snapshot();
      if (unchanged) assertSame(view(), before, `${label}: nothing changed`);
      const waiting = cards.filter(each => each.state === 'waiting');
      assertSame(
        cards.map(each => { const item = shown.items.find(other => other.id === each.id); return [item?.state, item?.version ?? 1, item?.closed !== undefined]; }),
        cards.map(each => [each.state === 'closed' ? 'expired' : each.state, each.version, each.state === 'closed']),
        `${label}: each card's state, version and whether it is closed`,
      );
      assertSame([...shown.queue].sort(), waiting.map(each => each.id).sort(), `${label}: the cards in line are the waiting ones, each once`);
      assertSame([...shown.hidden].sort(), waiting.filter(each => each.dismissed).map(each => each.id).sort(), `${label}: the dismissed cards`);
      // Every call heard what the model says it heard, once: its answer when the hold ran out, and nothing while Undo can still take it back.
      assertSame(returned.map(results => results.map(result => ('next' in result ? { ...result, next: 'x' } : result))), expected, `${label}: what each call returned`);
      const strip = shown.strip;
      if (strip?.kind === 'question') assertSame(strip.itemId, shown.queue.find(id => !shown.hidden.includes(id)), `${label}: the question on the strip is the first in line that is not dismissed`);
      if (strip?.kind === 'sent') assertSame(cards.find(each => each.id === strip.itemId)?.state, 'sent', `${label}: the strip offers Undo only for an answer still held`);
      // Past every confirmation's few seconds, the strip is on the next question in line, or empty.
      if (action.kind === 'wait' && action.ms >= 7_000) {
        const next = shown.queue.find(id => !shown.hidden.includes(id));
        assertSame(strip, next ? { kind: 'question', itemId: next } : null, `${label}: the strip once confirmations have passed`);
      }
    }
  } finally {
    queue.dispose();
  }
}

describe('NotifyQueue, through any order of asking, updating, answering, undoing, closing, reopening, dismissing and waiting', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 26, 9, 41));
  });
  afterEach(() => vi.useRealTimers());

  it('keeps every card in one state, refuses an answer to an earlier version, and gives each call its answer once, after the Undo hold', async () => {
    await forAll({
      runs: 200,
      seed: 0x9eee,
      generate: (rng) => {
        const first: Step = { kind: 'ask', approve: rng.bool() };
        return [first, ...rng.list(5, 40, () => step(rng))];
      },
      shrink: shorterLists,
    }, play);
  }, PROPERTY_TEST_TIMEOUT_MS);
});
