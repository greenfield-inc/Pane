import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotifyQueue } from './notifyQueue';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyQuestion, type NotifyResult } from '../../../../shared/types/notify';
import { FIXTURES, withAgentText } from '../../test/compactFixtures';

const agent = { paneId: 'pane-1', panelId: 'panel-1', name: 'desktop-launch', agent: 'Claude' };

function makeQueue() {
  return new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [] });
}

/** Q-13 as an options card, with or without the agent's small text. */
function q13(withText: boolean): NotifyQuestion {
  const card = withText ? withAgentText(FIXTURES['Q-13']) : FIXTURES['Q-13'].card;
  const question: NotifyQuestion = { ui: 'options', title: card.title, context: card.context, choices: card.choices };
  if (card.compact) question.compact = card.compact;
  return question;
}

describe('NotifyQueue: answers by button word (S-4, V-F8)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function answer(question: NotifyQuestion, text: string): Promise<{ result: NotifyResult; summary?: string }> {
    const queue = makeQueue();
    const call = queue.ask({ question, source: agent });
    const [id] = queue.snapshot().queue;
    queue.run({ type: 'answer', id, answer: { choice: text } });
    await vi.advanceTimersByTimeAsync(3_000);
    const result = await call;
    return { result, summary: queue.snapshot().items.find(item => item.id === id)?.answerSummary };
  }

  it("records a phone's \"Fix first\" as \"Fix focus, then merge\", and sends the agent the full label", async () => {
    const { result, summary } = await answer(q13(true), 'Fix first');
    expect(result).toEqual({ answer: 'Fix focus, then merge' });
    expect(summary).toBe('Fix focus, then merge');
  });

  it('still takes the full label', async () => {
    expect((await answer(q13(true), 'Fix focus, then merge')).result).toEqual({ answer: 'Fix focus, then merge' });
  });

  it("takes a cut-down word from a card without the agent's text", async () => {
    expect((await answer(q13(false), 'Merge as is')).result).toEqual({ answer: 'Merge #1848 as is' });
  });

  it('takes the word as a single pick from the app\'s reply box', async () => {
    const queue = makeQueue();
    const call = queue.ask({ question: q13(true), source: agent });
    const [id] = queue.snapshot().queue;
    queue.run({ type: 'answer', id, answer: { picks: ['Fix first'] } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await call).toEqual({ answer: 'Fix focus, then merge' });
  });

  it('refuses text that is neither a label nor a word, as before', async () => {
    const queue = makeQueue();
    void queue.ask({ question: q13(true), source: agent });
    const [id] = queue.snapshot().queue;
    expect(() => queue.run({ type: 'answer', id, answer: { choice: 'Ship' } })).toThrow();
  });
});

describe('NotifyQueue: small text kept with the approval (V-F7, V-F9)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps the headline through an update that changes only the subhead, and the words with the choices', async () => {
    const queue = makeQueue();
    void queue.ask({ question: q13(true), source: agent });
    const [id] = queue.snapshot().queue;
    void queue.update({ paneId: agent.paneId, panelId: agent.panelId }, id, { asked: '', whatChanged: 'Shorter subhead', compact: { subhead: 'Checks pass.' } });
    const item = queue.snapshot().items.find(candidate => candidate.id === id);
    expect(item?.compact).toEqual({ headline: 'Merge the desktop launch animation?', subhead: 'Checks pass.' });
    expect(item?.choices?.map(choice => choice.short)).toEqual(['Merge', 'Fix first', 'Hold']);
  });

  it('stores a card without the fields exactly as before', () => {
    const queue = makeQueue();
    void queue.ask({ question: q13(false), source: agent });
    const item = queue.snapshot().items[0];
    expect(item).not.toHaveProperty('compact');
    expect(item.choices).toEqual(FIXTURES['Q-13'].card.choices);
  });
});
