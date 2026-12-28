import { describe, expect, it } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { activityLines, doneDetail, nothingWaitingWords, offlineWaiting, questionStep, rowAnswers, rowCommand, sentAnswers, submittedAsItStands } from './approvalRules';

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
    expect(questionStep(asked(false, false, false), 0)).toEqual({ kind: 'go', to: 1, title: 'Next', ready: false });
    expect(questionStep(asked(true, false, false), 0)).toEqual({ kind: 'go', to: 1, title: 'Next', ready: true });
  });

  it('goes back from the last question to the first still open while none is answered', () => {
    expect(questionStep(asked(false, false, false), 2)).toEqual({ kind: 'go', to: 0, title: '0 of 3 answered', ready: false });
  });

  it('sends from the last question once any is answered, the rest not answered', () => {
    expect(questionStep(asked(true, false, false), 2)).toEqual({ kind: 'send' });
    expect(questionStep(asked(true, false, true), 1)).toEqual({ kind: 'go', to: 2, title: 'Next', ready: false });
  });

  it('sends from any question once every one has an answer', () => {
    expect(questionStep(asked(true, true, true), 0)).toEqual({ kind: 'send' });
    expect(questionStep(asked(false), 0)).toEqual({ kind: 'send' });
  });
});

it('leaves a submission with its agent until there is something new to submit or the agent can’t answer', () => {
  const at = Date.now();
  const words = { id: 't1', text: 'Is CI green?', at, submitted: true as const, picks: ['Merge'], state: 'delivered' as const };
  const submitted = item({ takesComments: true, talk: [words], reply: { id: 't1', text: words.text, at, state: 'question', picks: ['Merge'] } });
  expect(submittedAsItStands(submitted, ['Merge'], '')).toBe(true);
  expect(submittedAsItStands(submitted, ['Wait'], '')).toBe(false);
  expect(submittedAsItStands(submitted, ['Merge'], 'Also')).toBe(false);
  expect(submittedAsItStands({ ...submitted, talk: [{ ...words, state: 'unread' }] }, ['Merge'], '')).toBe(false);
  expect(submittedAsItStands({ ...submitted, readyAgain: 2 }, ['Merge'], '')).toBe(false);
});

describe('sentAnswers', () => {
  it('shows a question sent without its answer as not answered', () => {
    expect(sentAnswers(item({ choices: undefined, questions: three, answerSummary: 'Blue · Not answered · Not answered' }))).toEqual([
      { question: 'Colors', answer: 'Blue' }, { question: 'Previews', answer: 'Not answered' }, { question: 'Names', answer: 'Not answered' },
    ]);
  });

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
      revision: { asked: 'Is staging up?', replied: 'staging up?', whatChanged: ['Staging is up', ''], by: 'worker', at: 5_000 },
    }))).toEqual(['worker Asked: First context', 'you: staging up?', 'worker Updated: Staging is up']);
    // Pane has no words of the person's: the asker's wording isn't theirs.
    expect(said(item({ version: 2, revision: { asked: 'Is staging up?', whatChanged: ['Staging is up'], by: 'worker', at: 5_000 } }))).toEqual(['worker Updated: On your question, as the agent put it: Is staging up?\nStaging is up']);
  });

  it('drops the marks from an agent’s answer and none from the person’s words', () => {
    const talk = [{ id: 'a', text: '**Why?**', at: 2_000 }, { id: 'b', text: '**Because** of `a_b`', by: 'worker', at: 3_000 }];
    expect(said(item({ talk })).slice(1)).toEqual(['you: **Why?**', 'Claude Replied: Because of a_b']);
  });

  it('shows a reply still being read, then who answered', () => {
    expect(said(item({ reply: { id: 'r', text: 'Which one?', at: 2_000, state: 'reading' } }))).toEqual(['worker Asked: Ship it?', 'you: Which one?']);
    expect(said(item({ state: 'answered', resolvedAt: 3_000, answerSummary: 'Ship' })).at(-1)).toBe('You Answered: Ship');
    const photo = '/home/mara/.pane/files/pane-1_1766850000000_ab12cd/photo.png';
    const withFile = item({ state: 'answered', resolvedAt: 3_000, answerSummary: `Ship — "Like this\n${photo}"` });
    expect(activityLines(withFile).at(-1)).toMatchObject({ text: 'Ship — "Like this"', files: [{ path: photo, name: 'photo.png' }] });
    expect(doneDetail(withFile)).toBe('Ship — "Like this"');
  });
});

describe('rowAnswers', () => {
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
});

it('says how many wait on a machine that is offline, and when they come back', () => {
  expect(offlineWaiting({ name: 'Mac mini', waiting: 1 })).toEqual({ title: 'Mac mini is offline.', text: '1 waiting. It comes back when it’s online.' });
  expect(offlineWaiting({ name: 'Mac mini', waiting: 2 }).text).toBe('2 waiting. They come back when it’s online.');
});

it('says all caught up only when that is so for every computer', () => {
  expect(offlineWaiting({ name: 'devbox', waiting: 0 })).toEqual({ title: 'devbox is offline.', text: 'If something is waiting there, it shows when it’s back online.' });
  const title = (state: Parameters<typeof nothingWaitingWords>[0]) => nothingWaitingWords(state).title;
  expect(title({ machines: 2, silent: 0 })).toBe('All caught up');
  // One that can't be reached, or whose approvals could not be read.
  expect(title({ machines: 2, silent: 1 })).toBe('Nothing on your other computers');
  expect(nothingWaitingWords({ machines: 1, silent: 1 })).toEqual({ title: 'Can’t check right now', message: 'What’s waiting on you shows here once your computer answers.' });
  // Still asking one of them: the lists on the phone are from before.
  expect(title({ machines: 2, silent: 0, checking: true })).toBe('Checking…');
  expect(nothingWaitingWords({ machines: 1, silent: 0, checking: true, only: 'devbox' }).message).toBe('Asking devbox what’s waiting on you.');
  // Its questions never reach a phone that only watches it.
  expect(title({ machines: 1, silent: 0, watched: ['devbox'] })).toBe('Nothing to show');
  expect(title({ machines: 2, silent: 0, watched: ['devbox'] })).toBe('Nothing to answer here');
  expect(nothingWaitingWords({ machines: 2, silent: 1, watched: ['devbox'] })).toEqual({ title: 'Nothing to show', message: 'This phone only watches devbox, so its questions and permission requests stay there. Agents waiting in their terminal show here.' });
  expect(title({ machines: 3, silent: 1, watched: ['devbox'] })).toBe('Nothing to answer here');
  // The other computers are not listed.
  expect(title({ machines: 1, silent: 0, only: 'devbox' })).toBe('Nothing waiting on devbox');
  expect(nothingWaitingWords({ machines: 1, silent: 1, only: 'devbox' }).message).toBe('What’s waiting on you shows here once devbox answers.');
});

it('opens a 1Password lease rather than answering it from the list', () => {
  const lease = item({ ui: 'approve', lease: { project: 'acme-web', names: ['MADE_UP_KEY'], durationMs: 60_000 } as unknown as NotifyItem['lease'] });
  expect(rowAnswers(lease).kind).toBe('open');
});
