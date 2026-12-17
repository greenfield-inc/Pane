import { describe, expect, it } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { activityLines, askAnswer, canAsk, offlineWaiting, questionStep, rowAnswers, rowCommand, sentAnswers } from './approvalRules';

const item = (extra: Partial<NotifyItem> = {}): NotifyItem => ({
  id: 'q', ui: 'options', title: 'Ship it?', state: 'waiting', createdAt: 1_000, source: { name: 'worker', agent: 'Claude' }, choices: [{ label: 'Ship', recommended: true }, { label: 'Wait' }], ...extra,
});
const three = [
  { title: 'Colors', choices: [{ label: 'Blue' }, { label: 'Green' }] },
  { title: 'Previews', choices: [{ label: 'Two' }, { label: 'Three' }] },
  { title: 'Names', choices: [{ label: 'Keep' }, { label: 'Change' }] },
];

describe('questionStep', () => {
  const asked = (...answered: boolean[]) => answered.map((done, at) => ({ name: `Q${at + 1}`, answered: done }));

  it('skips an open question, and goes on from an answered one', () => {
    expect(questionStep(asked(false, false, false), 0)).toEqual({ kind: 'go', to: 1, title: 'Skip to Q2', ready: false });
    expect(questionStep(asked(true, false, false), 0)).toEqual({ kind: 'go', to: 1, title: 'Next: Q2', ready: true });
  });

  it('goes back from the last question to the first still open', () => {
    expect(questionStep(asked(true, false, true), 2)).toEqual({ kind: 'go', to: 1, title: '2 of 3 answered', ready: false });
  });

  it('sends only when every question has an answer, from any of them', () => {
    expect(questionStep(asked(true, true, true), 0)).toEqual({ kind: 'send' });
    expect(questionStep(asked(false), 0)).toEqual({ kind: 'send' });
  });
});

describe('sentAnswers', () => {
  it('puts each answer with its question', () => {
    expect(sentAnswers(item({ choices: undefined, questions: three, answerSummary: 'Blue · "four" · Keep' }))).toEqual([
      { question: 'Colors', answer: 'Blue' }, { question: 'Previews', answer: '"four"' }, { question: 'Names', answer: 'Keep' },
    ]);
  });

  it('keeps one line when the answer does not split into one part each', () => {
    expect(sentAnswers(item({ choices: undefined, questions: three, answerSummary: 'Blue · a · b · c' }))).toEqual([{ question: 'Ship it?', answer: 'Blue · a · b · c' }]);
    expect(sentAnswers(item({ answerSummary: 'Ship' }))).toEqual([{ question: 'Ship it?', answer: 'Ship' }]);
    expect(sentAnswers(item())).toEqual([]);
  });
});

describe('activityLines', () => {
  const said = (one: NotifyItem) => activityLines(one).map(line => (line.kind === 'you' ? `you: ${line.text}` : `${line.who} ${line.verb}: ${line.text}`));

  it('starts with what was asked', () => {
    expect(said(item({ context: 'The build is green.' }))).toEqual(['worker Asked: The build is green.']);
  });

  it('puts the person’s question before the update that answers it', () => {
    expect(said(item({
      version: 2,
      context: 'New context',
      versions: [{ version: 1, title: 'Ship it?', context: 'First context', at: 1_000 }],
      revision: { asked: 'Is staging up?', whatChanged: ['Staging is up', ''], by: 'worker', at: 5_000 },
    }))).toEqual(['worker Asked: First context', 'you: Is staging up?', 'worker Updated: Staging is up']);
  });

  it('shows a reply still being read, then who answered', () => {
    expect(said(item({ reply: { id: 'r', text: 'Which one?', at: 2_000, state: 'reading' } }))).toEqual(['worker Asked: Ship it?', 'you: Which one?']);
    expect(said(item({ state: 'answered', resolvedAt: 3_000, answerSummary: 'Ship' })).at(-1)).toBe('You Answered: Ship');
  });
});

describe('rowAnswers and canAsk', () => {
  it('answers one question from the row, and opens anything longer', () => {
    expect(rowAnswers(item())).toEqual({ kind: 'answers', answers: [{ label: 'Ship', recommended: true, opens: false }, { label: 'Wait', recommended: false, opens: false }] });
    expect(rowAnswers(item({ ui: 'approve', choices: undefined }))).toMatchObject({ kind: 'answers', answers: [{ label: 'Approve' }, { label: 'Deny' }] });
    expect(rowAnswers(item({ choices: undefined, questions: three }))).toEqual({ kind: 'open', title: '3 questions' });
    expect(rowAnswers(item({ ui: 'ask', choices: undefined }))).toEqual({ kind: 'open', title: 'Answer' });
  });

  it('approves in one tap only a command the row shows whole, with or without a reason', () => {
    const opens = (detail: string, extra: Partial<NotifyItem> = {}) => {
      const offered = rowAnswers(item({ ui: 'approve', choices: undefined, detail, ...extra }));
      return offered.kind === 'answers' && offered.answers.map(answer => answer.opens);
    };
    expect(rowCommand(item({ ui: 'approve', context: 'Frees the disk.', detail: ' rm -rf dist\n' }))).toEqual({ text: 'rm -rf dist', whole: true });
    expect(opens('rm -rf dist', { context: 'Frees the disk.' })).toEqual([false, false]);
    expect(opens('x'.repeat(161))).toEqual([true, true]);
    expect(opens('a\nb\nc\nd\ne')).toEqual([true, true]);
    expect(rowCommand(item({ detail: 'not a command' }))).toBeNull();
  });

  it('holds an agent’s permission prompt to the same rule, where the command is in its context', () => {
    const prompt = (context?: string) => item({ title: 'Run pnpm build?', context, choices: [{ label: 'Yes' }, { label: 'No' }], agentPrompt: { yes: 'Yes', no: 'No' } });
    expect(rowAnswers(prompt())).toMatchObject({ answers: [{ opens: false }, { opens: false }] });
    expect(rowCommand(prompt('rm -rf dist'))).toEqual({ text: 'rm -rf dist', whole: true });
    expect(rowAnswers(prompt('x'.repeat(161)))).toMatchObject({ answers: [{ opens: true }, { opens: true }] });
  });

  it('answers in one tap an option an older agent marked needsText (D-653)', () => {
    expect(rowAnswers(item({ choices: [{ label: 'Ship' }, { label: 'Change it', needsText: true }] }))).toMatchObject({ answers: [{ opens: false }, { opens: false }] });
  });

  it('offers no asking where words have nowhere to go', () => {
    expect(canAsk(item())).toBe(true);
    expect(canAsk(item({ optionsOnly: true }))).toBe(false);
    expect(canAsk(item({ ui: 'secret' }))).toBe(false);
    expect(canAsk(item({ state: 'answered' }))).toBe(false);
  });
});

it('says how many wait on a machine that is offline, and when they come back', () => {
  expect(offlineWaiting({ name: 'Mac mini', waiting: 1 })).toEqual({ title: 'Mac mini is offline.', text: '1 waiting. It comes back when it’s online.' });
  expect(offlineWaiting({ name: 'Mac mini', waiting: 2 }).text).toBe('2 waiting. They come back when it’s online.');
});

describe('askAnswer', () => {
  const several = item({ questions: [{ title: 'One?', choices: [{ label: 'A' }] }, { title: 'Two?', choices: [{ label: 'B' }] }] });

  it('sends the words as a reply that picks nothing', () => {
    expect(askAnswer(several, ' Why now? ')).toEqual({ picks: ['', ''], text: 'Why now?' });
  });

  it('has nothing to send without words or on a card that takes no reply, and sends while the last reply is read (D-653)', () => {
    expect(askAnswer(several, '  ')).toBeNull();
    expect(askAnswer({ ...several, reply: { text: 'Why?', at: 1, state: 'reading', deliveredAt: 2 } } as NotifyItem, 'And?')).toEqual({ picks: ['', ''], text: 'And?' });
    expect(askAnswer({ ...several, optionsOnly: true }, 'Why?')).toBeNull();
  });
});

it('opens a 1Password lease rather than answering it from the list, and takes no question about it', () => {
  const lease = item({ ui: 'approve', lease: { project: 'acme-web', names: ['MADE_UP_KEY'], durationMs: 60_000 } as unknown as NotifyItem['lease'] });
  expect(rowAnswers(lease).kind).toBe('open');
  expect(canAsk(lease)).toBe(false);
});
