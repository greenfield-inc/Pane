import { describe, expect, it } from 'vitest';
import { approvalHolder, heldWords, noAnswerYet, troubleLine, waitingLine } from '../../../../shared/approvalStatus';
import { agentTrouble, submitCommand, talkLine } from '../../../../shared/approvalTalk';
import { countsAsWaiting, type NotifyItem, type NotifyTalkEntry } from '../../../../shared/types/notify';

const MINUTE = 60_000;
const NOW = 100 * MINUTE;
const said = (more: Partial<NotifyTalkEntry> = {}): NotifyTalkEntry => ({ id: 'w1', text: 'Does it fit a small phone?', at: NOW, state: 'delivered', ...more });
const card = (more: Partial<NotifyItem> = {}): NotifyItem => ({
  id: 'q20', ui: 'options', title: 'Q-20: Which page?', choices: [{ label: 'Grid' }, { label: 'List' }], source: { name: 'Session: Garden', agent: 'Greenfield' },
  state: 'waiting', createdAt: 0, takesComments: true, ...more,
});
const commented = (more: Partial<NotifyItem> = {}, words: Partial<NotifyTalkEntry> = {}) => card({ talk: [said(words)], talkStatus: { kind: 'working', panelId: 'p' }, ...more });

describe('who holds an approval', () => {
  it.each<[string, NotifyItem, 'you' | 'agent' | 'done']>([
    ['nobody has spoken', card(), 'you'],
    ['a comment on its way', commented({ talkStatus: undefined }, { state: 'sending' }), 'agent'],
    ['a comment the agent works on', commented(), 'agent'],
    ['a comment for an agent busy with other work', commented({ talkStatus: { kind: 'busy' } }), 'agent'],
    ['a submission with words', commented({ reply: { id: 'w1', text: 'x', at: NOW, state: 'question' } }, { submitted: true }), 'agent'],
    ['the agent replied', commented({ readyAgain: NOW }, { ended: 'answered' }), 'you'],
    ['the agent read it and said nothing', commented({ talkStatus: undefined }, { ended: 'silent' }), 'you'],
    ['a second comment after that', card({ talk: [said({ ended: 'silent' }), said({ id: 'w2' })], talkStatus: { kind: 'working' } }), 'agent'],
    ['the agent stopped', commented({ talkStatus: { kind: 'stopped' } }), 'you'],
    ['the agent stopped before it read a submission', commented({ talkStatus: { kind: 'stopped' }, reply: { id: 'w1', text: 'x', at: NOW, state: 'question' } }, { submitted: true, state: 'sending' }), 'you'],
    ['the agent is at its limit', commented({ talkStatus: { kind: 'limit' } }), 'you'],
    ['its turn ended at its limit', commented({ talkStatus: undefined }, { ended: 'limit' }), 'you'],
    ['the agent asks in its own tab', commented({ talkStatus: { kind: 'prompt' } }), 'you'],
    ['no agent can read it', commented({ talkStatus: undefined }, { state: 'unread' }), 'you'],
    ['its computer is offline', commented({ unreachable: true }), 'you'],
    ['an older Pane reads a reply', card({ reply: { id: 'r', text: 'x', at: NOW, state: 'reading' } }), 'agent'],
    ['answered', commented({ state: 'answered' }), 'done'],
  ])('%s', (_, item, holder) => {
    expect(approvalHolder(item, NOW)).toBe(holder);
  });

  it('says "No answer yet" after 15 minutes, and still keeps it with the agent', () => {
    const item = commented();
    expect(noAnswerYet(item, NOW + 14 * MINUTE)).toBe(false);
    expect(heldWords(item, NOW + 14 * MINUTE)).toBe('Greenfield is working on it');
    expect(noAnswerYet(item, NOW + 15 * MINUTE)).toBe(true);
    expect(heldWords(item, NOW + 15 * MINUTE)).toBe('No answer yet from Greenfield');
    expect(approvalHolder(item, NOW + 60 * MINUTE)).toBe('agent');
  });

  it('gives back a card nothing is known about after 15 minutes, and says so', () => {
    const item = commented({ talkStatus: undefined }, { state: 'sending' });
    expect(approvalHolder(item, NOW + 14 * MINUTE)).toBe('agent');
    expect(approvalHolder(item, NOW + 15 * MINUTE)).toBe('you');
    expect(countsAsWaiting(item)).toBe(true);
    expect(talkLine(item, NOW + 15 * MINUTE)).toMatchObject({ tone: 'warning', text: "Pane can't see Greenfield, so it may not have read this." });
  });

  it('a comment read without a reply is no trouble, and reads quietly', () => {
    const item = commented({ talkStatus: undefined }, { ended: 'silent' });
    expect(agentTrouble(item)).toBeUndefined();
    expect(talkLine(item, NOW)).toEqual({ text: 'Greenfield read this. No reply.', moving: false, tone: 'muted' });
  });

  it('a pick alone answers a card whose agent stopped, unless it is hard to undo', () => {
    const stopped = { talkStatus: { kind: 'stopped' as const } };
    expect(submitCommand(commented(), ['Grid'])).toMatchObject({ type: 'comment', submit: true });
    expect(submitCommand(commented(stopped), ['Grid'])).toMatchObject({ type: 'answer' });
    expect(submitCommand(commented({ ...stopped, title: 'Q-20: Merge it?' }), ['Grid'])).toMatchObject({ type: 'comment', submit: true });
  });
});

describe('the line for approvals an agent has', () => {
  const at = (id: string, minutes: number, more: Partial<NotifyItem> = {}) => commented({ id, title: `Q-${id}: x`, ...more }, { at: NOW - minutes * MINUTE });

  it('folds several into one, the longest wait first, and leaves out what waits on the person', () => {
    expect(waitingLine([card()], NOW)).toBeNull();
    expect(waitingLine([at('20', 4), at('19', 9), card()], NOW)).toMatchObject({ id: '19', text: 'Waiting on Greenfield · Q-19, Q-20', since: NOW - 9 * MINUTE, more: 0, tone: 'muted' });
    expect(waitingLine([1, 2, 3, 4].map((n) => at(String(n), n)), NOW)?.text).toBe('Waiting on Greenfield · 4 approvals');
    expect(waitingLine([at('20', 4), at('19', 9, { source: { name: 'x', agent: 'Codex' } })], NOW)?.text).toBe('Waiting on agents · Q-19, Q-20');
  });

  it('names those with no answer yet, and counts the rest', () => {
    expect(waitingLine([at('20', 26), at('19', 9)], NOW)).toMatchObject({ id: '20', text: 'No answer yet · Q-20', more: 1, tone: 'warning' });
  });

  it('says which its agent cannot answer', () => {
    const stopped = { talkStatus: { kind: 'stopped' as const } };
    expect(troubleLine([at('20', 4), card()])).toBeNull();
    expect(troubleLine([at('19', 4, stopped), at('20', 9, stopped), at('21', 1, { talkStatus: { kind: 'limit' } })])).toMatchObject({ id: '19', text: 'Greenfield stopped · Q-19, Q-20', more: 1 });
  });
});
