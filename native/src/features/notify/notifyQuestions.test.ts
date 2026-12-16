import { describe, expect, it } from 'vitest';

import type { NotifyItem, NotifySharedState } from '@shared/types/notify';

import { approvalStatus } from '@shared/approvalStatus';

import { inTerminalMessage, isReply, leaseLengthText, replyStateLine, replyStatus, revisionNote, waitingQuestions } from './notifyQuestions';

const question: NotifyItem = {
  id: 'q1', ui: 'approve', title: 'Run the migration?', source: { paneId: 's1', name: 'api-fix', agent: 'Claude' }, state: 'waiting', createdAt: 2_000,
};

describe('inTerminalMessage', () => {
  it("sends an agent's prompt to its terminal once the agent stopped waiting on Pane", () => {
    expect(inTerminalMessage(question)).toBe('Claude is asking in the terminal now. Open the Pane to answer.');
  });
});

describe('waitingQuestions', () => {
  it('lists only waiting questions, oldest first', () => {
    const newer: NotifyItem = { ...question, id: 'q2', createdAt: 3_000 };
    const older: NotifyItem = { ...question, id: 'q0', createdAt: 1_000, source: { name: 'docs', agent: 'Codex' } };
    const state: NotifySharedState = {
      machine: 'Work Mac', epoch: 'e1', revision: 1, enabled: true, queue: ['q0', 'q1', 'q2'], hidden: [],
      items: [newer, question, { ...question, id: 'q3', state: 'answered' }, { ...question, id: 'q4', ui: 'info', state: 'info' }, older],
    };
    expect(waitingQuestions(state).map(item => item.id)).toEqual(['q0', 'q1', 'q2']);
    expect(waitingQuestions(undefined)).toEqual([]);
  });
});

describe('the reply states (P7, J19)', () => {
  const options: NotifyItem = { ...question, id: 'q20', ui: 'options', title: 'Turn on trains?', choices: [{ label: 'Yes, turn it on' }, { label: 'No' }] };
  const reply = (extra: Partial<NonNullable<NotifyItem['reply']>>): NotifyItem['reply'] => ({ id: 'r1', text: 'Only if it can be undone', at: 5_000, state: 'reading', reader: { kind: 'asker', name: 'doozy-overhaul' }, ...extra });

  it('shows nothing for an approval with no reply and no new version', () => {
    expect(replyStatus(options)).toBeNull();
  });

  // The words are the shared ones every surface uses (shared/approvalStatus.ts); the phone adds the quote and the fix.
  it('names the reader for every kind while it reads the reply, and quotes what was sent', () => {
    expect(replyStatus({ ...options, reply: reply({ picks: ['Yes, turn it on'], reader: { kind: 'asker', name: 'Okta' } }) })).toEqual({ text: 'Okta is reading your reply', tone: 'muted', detail: 'You wrote: “Only if it can be undone” (picked: Yes, turn it on)' });
    expect(replyStatus({ ...options, reply: reply({ picks: [''], reader: { kind: 'autopilot', name: 'Autopilot' } }) })?.text).toBe('Autopilot is reading your reply');
    expect(replyStatus({ ...options, reply: reply({ reader: { kind: 'orchestrator', name: 'The Doozy orchestrator' } }) })?.text).toBe('The Doozy orchestrator is reading your reply');
    // No reader named: the asking Pane.
    expect(replyStateLine({ ...options, source: { ...options.source, name: 'Api-fix' }, reply: reply({ reader: undefined }) })?.text).toBe('Api-fix is reading your reply');
  });

  it('says how a reply was taken, with the one-tap fix until the person makes one', () => {
    const okta = { kind: 'asker' as const, name: 'Okta' };
    expect(replyStatus({ ...options, state: 'answered', answerSummary: 'Yes, turn it on', reply: reply({ state: 'answer', reader: okta }) })).toMatchObject({ text: 'Taken as your answer: “Only if it can be undone”', tone: 'success', fix: { as: 'question', label: 'It was a question' } });
    expect(replyStatus({ ...options, reply: reply({ state: 'question', reader: okta }) })).toEqual({ text: 'Okta is getting more context', tone: 'warning', detail: 'You wrote: “Only if it can be undone”', fix: { as: 'answer', label: 'It was my answer' } });
    expect(replyStatus({ ...options, reply: reply({ state: 'question', status: 'Getting more context…', reader: okta }) })?.text).toBe('Okta is getting more context');
    expect(replyStatus({ ...options, reply: reply({ state: 'question', status: 'Checking the rollback path', fixed: 'question', reader: okta }) })).toEqual({ text: 'Okta is getting more context: Checking the rollback path', tone: 'warning', detail: 'You wrote: “Only if it can be undone”' });
  });

  it('says where a built-in question went, and when no agent can read replies', () => {
    expect(replyStatus({ ...options, state: 'answered', reply: reply({ state: 'sent', reader: { kind: 'asker', name: 'Claude' } }) })?.text).toBe('Sent to Claude');
    expect(replyStatus({ ...options, reply: reply({ state: 'unread', reader: undefined }) })?.text).toBe('No agent can read your reply right now. You can still pick an option.');
  });

  it('reads "Updated · ready again" in blue once the approval came back updated', () => {
    const updated: NotifyItem = { ...options, version: 2, readyAgain: 9_000 };
    expect(replyStatus(updated)).toEqual({ text: 'Updated · ready again', tone: 'accent' });
    expect(replyStatus({ ...updated, state: 'answered', readyAgain: undefined })).toBeNull();
  });

  it('uses the same words as every other surface', () => {
    const items: NotifyItem[] = [
      { ...options, reply: reply({}) },
      { ...options, reply: reply({ state: 'question', status: 'Reading the logs' }) },
      { ...options, readyAgain: 9_000 },
      { ...options, state: 'answered', reply: reply({ state: 'answer', picks: ['Yes, turn it on'] }) },
    ];
    for (const item of items) expect(replyStateLine(item)?.text).toBe(approvalStatus(item)?.text);
  });

  it('gives the detail screen What changed: the question asked and the asker’s lines', () => {
    expect(revisionNote(options)).toBeNull();
    const revised: NotifyItem = { ...options, version: 2, revision: { asked: 'Can it be undone?', whatChanged: ['Added an undo step', ''], by: 'doozy-overhaul', at: 9_000 } };
    expect(revisionNote(revised)).toEqual({ version: 2, asked: 'Can it be undone?', by: 'doozy-overhaul', whatChanged: ['Added an undo step'] });
  });
});

describe('isReply', () => {
  it('is typed words, with or without a pick, and never a pick alone', () => {
    expect(isReply({ picks: [''], text: 'Can it be undone?' })).toBe(true);
    expect(isReply({ picks: ['Yes', 'One train'] })).toBe(false);
    expect(isReply({ choice: 'Yes' })).toBe(false);
  });
});

describe('leaseLengthText', () => {
  it('reads a lease length in the largest whole unit, with a day as 24 hours', () => {
    expect(leaseLengthText(30 * 60_000)).toBe('30 minutes');
    expect(leaseLengthText(60 * 60_000)).toBe('1 hour');
    expect(leaseLengthText(86_400_000)).toBe('24 hours');
    expect(leaseLengthText(7 * 86_400_000)).toBe('7 days');
  });
});
