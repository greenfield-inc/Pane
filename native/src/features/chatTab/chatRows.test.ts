import { describe, expect, it } from 'vitest';

import { chatTurns, waitingToolIds } from '@shared/chatTabPresentation';
import { answerLine } from '@shared/notifyTabLines';
import type { AgentChatMessage } from '@shared/types/agentChat';
import type { NotifyItem } from '@shared/types/notify';
import type { SessionFile } from '@shared/types/sessionFiles';

import { paneApprovalLine } from './approvalLines';
import { chatRows, splitFencedBlocks, whileLive } from './chatRows';

const messages: AgentChatMessage[] = [
  { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Rebase them' }] },
  { id: 'tool:r', role: 'assistant', parts: [{ type: 'tool', id: 'r', title: 'Read', status: 'completed', kind: 'read', locations: [{ path: '/a.ts' }] }] },
  { id: 'tool:x', role: 'assistant', parts: [{ type: 'tool', id: 'x', title: 'Run', status: 'completed', kind: 'execute', input: { command: 'git fetch' } }] },
  { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Three rebased cleanly.' }] },
  { id: 't1', role: 'assistant', parts: [{ type: 'content', content: { type: 'pane_turn', stopReason: 'end_turn', startedAt: '2026-11-03T10:00:00.000Z', endedAt: '2026-11-03T10:02:40.000Z' } }] },
];

describe('phone chat rows', () => {
  it('folds a finished turn to one row and opens it on request (D-192)', () => {
    const turns = chatTurns(messages, { running: false });
    const folded = chatRows(turns, { open: new Set(), now: new Date(2026, 10, 5), locale: 'en-US' });
    expect(folded.map(row => row.kind)).toEqual(['user', 'fold', 'text']);
    // D-202: the latest turn says when it finished.
    const folded1 = folded[1];
    expect(folded1.kind === 'fold' && folded1.summary.replace(/\s/g, ' ')).toMatch(/^Worked for 2m 40s · Nov 3, \d{1,2}:\d{2} [AP]M$/);
    expect(folded1).toMatchObject({ open: false, running: false });
    const opened = chatRows(turns, { open: new Set([turns[0].id]) });
    expect(opened.map(row => row.kind)).toEqual(['user', 'fold', 'steps', 'steps', 'text']);
    // A step opens on its own, by its row.
    const step = opened[3].key;
    expect(chatRows(turns, { open: new Set([turns[0].id, step]) }).filter(row => row.kind === 'steps' && row.open).map(row => row.key)).toEqual([step]);
    // D-182: a finished response copies as the agent's text only, not its activity lines.
    const copy = opened.at(-1);
    expect(copy?.kind === 'text' && copy.copy).toBe('Three rebased cleanly.');
  });

  it('says what a running turn is doing in one row', () => {
    const running = chatTurns([...messages.slice(0, 2), { id: 'tool:x', role: 'assistant', parts: [{ type: 'tool', id: 'x', title: 'Run', status: 'in_progress', kind: 'execute', input: { command: 'git fetch' } }] }], { running: true });
    const rows = chatRows(running, { open: new Set() });
    expect(rows.map(row => row.kind)).toEqual(['user', 'fold']);
    expect(rows[1]).toMatchObject({ summary: 'Running git fetch', running: true, expandable: true });
  });

  it('says a running turn waits for the person while its step has an approval pending', () => {
    const running = chatTurns([...messages.slice(0, 2), { id: 'tool:x', role: 'assistant', parts: [{ type: 'tool', id: 'x', title: 'Run', status: 'pending', kind: 'execute', input: { command: 'echo hi' } }] }], { running: true });
    const rows = chatRows(running, { open: new Set(), waiting: new Set(['x']) });
    expect(rows[1]).toMatchObject({ kind: 'fold', summary: 'Waiting for you · Running echo hi', waiting: true });
  });

  it('says a running turn waits for the person while the agent asks a question', () => {
    const running = chatTurns([...messages.slice(0, 2), { id: 'tool:q', role: 'assistant', parts: [{ type: 'tool', id: 'q', title: 'AskUserQuestion', status: 'pending', kind: 'other' }] }], { running: true });
    const waiting = waitingToolIds([], [{ id: 'question-1', generation: 1, message: 'Which colour?', schema: {}, toolCallId: 'q' }]);
    const rows = chatRows(running, { open: new Set(), waiting });
    expect(rows[1]).toMatchObject({ kind: 'fold', waiting: true });
    expect(rows[1].kind === 'fold' && rows[1].summary).toMatch(/^Waiting for you · /);
  });

  it('mentions only a worker that finished in the latest turn, never one asking (D-223)', () => {
    const turns = chatTurns(messages, { running: false });
    const workers = [
      { paneId: 'p', name: 'csv-export', state: 'running' as const, label: 'Running' },
      { paneId: 'q', name: 'switch-to-chat', state: 'waiting' as const, label: 'Waiting' },
      { paneId: 'a', name: 'approvals-global', state: 'done' as const, label: 'Done', reportedAt: '2026-11-03T10:01:00.000Z' },
      { paneId: 'b', name: 'old', state: 'done' as const, label: 'Done', reportedAt: '2026-11-03T09:00:00.000Z' },
    ];
    const rows = chatRows(turns, { open: new Set(), workers });
    expect(rows.flatMap(row => row.kind === 'worker' ? [row.note.text] : [])).toEqual(['approvals-global finished']);
    expect(rows.some(row => row.kind === 'fold' && row.summary.includes('worker'))).toBe(false);
  });

  it('draws registered fenced blocks itself and shows control lines as notices', () => {
    const autopilot: AgentChatMessage[] = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: '[Pane · Start] Read every Session.' }] },
      { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Pane Fixes: 4 things for you.\n\n```autopilot-items\nq14\n```\n\nTap an option to answer.' }] },
    ];
    const rows = chatRows(chatTurns(autopilot, { running: false }), {
      open: new Set(), blocks: new Set(['autopilot-items']),
      notice: text => (text.startsWith('[Pane · Start]') ? 'You pressed Start' : undefined),
    });
    // A finished response ends with its copy row (D-140).
    expect(rows.map(row => row.kind)).toEqual(['notice', 'text', 'block', 'text']);
    expect(rows[0]).toMatchObject({ text: 'You pressed Start' });
    expect(rows[2]).toMatchObject({ language: 'autopilot-items', content: 'q14\n' });
    expect(new Set(rows.map(row => row.key)).size).toBe(rows.length);
  });
});

describe('streaming', () => {
  it('keeps a finished turn\'s row objects while the latest turn streams, and rebuilds them when it opens', () => {
    const next: AgentChatMessage[] = [...messages, { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Push them' }] }];
    const open = new Set<string>();
    const before = chatRows(chatTurns([...next, { id: 'a2', role: 'assistant', parts: [{ type: 'text', text: 'Push' }] }], { running: true }), { open });
    const turns = chatTurns([...next, { id: 'a2', role: 'assistant', parts: [{ type: 'text', text: 'Pushing.' }] }], { running: true });
    const after = chatRows(turns, { open });
    // The finished turn's rows: its message, fold and reply.
    expect(after.slice(0, 3).map(row => row.kind)).toEqual(['user', 'fold', 'text']);
    after.slice(0, 3).forEach((row, index) => expect(row).toBe(before[index]));
    expect(after.find(row => row.key === 'a2:0')).toMatchObject({ kind: 'text', text: 'Pushing.' });
    const opened = chatRows(turns, { open: new Set([turns[0].id]) });
    expect(opened[1]).toMatchObject({ kind: 'fold', open: true });
  });
});

describe('hidden lines', () => {
  it('drops a person\'s line whose notice is empty (Pane\'s own wake-ups)', () => {
    const messages: AgentChatMessage[] = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: '[Pane · Sentinel check]' }] },
      { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Checked in: nothing new.' }] },
    ];
    const rows = chatRows(chatTurns(messages, { running: false }), { open: new Set(), notice: text => (text.startsWith('[Pane · Sentinel check]') ? '' : undefined) });
    expect(rows.map(row => row.kind)).toEqual(['text']);
  });
});

describe('splitFencedBlocks', () => {
  it('keeps other fences and plain text as they are', () => {
    const text = 'Run this:\n```sh\npnpm test\n```';
    expect(splitFencedBlocks(text, new Set(['autopilot-items']))).toEqual([{ kind: 'text', text }]);
    expect(splitFencedBlocks('no blocks', new Set())).toEqual([{ kind: 'text', text: 'no blocks' }]);
  });

  it('splits around each registered block, in order', () => {
    expect(splitFencedBlocks('```autopilot-items\na\n```\nthen\n```autopilot-items\nb\nc\n```', new Set(['autopilot-items']))).toEqual([
      { kind: 'block', language: 'autopilot-items', content: 'a\n' },
      { kind: 'text', text: 'then' },
      { kind: 'block', language: 'autopilot-items', content: 'b\nc\n' },
    ]);
  });
});


describe('approvals in a Session’s chat', () => {
  const started = Date.parse('2026-11-03T10:00:00.000Z');
  const asked = (id: string, createdAt: number): NotifyItem => ({ id, ui: 'approve', title: id, state: 'waiting', createdAt, source: { name: 'lead', agent: 'Claude' } });
  const turns = chatTurns(messages, { running: false });
  const keys = (approvals: NotifyItem[], options: { hasEarlier?: boolean } = {}) =>
    chatRows(turns, { open: new Set(), approvals, ...options }).map(row => (row.kind === 'approval' ? row.key : row.kind));

  it('keeps answered approvals above a reply too long for its start to be loaded, and waiting ones below it', () => {
    const reply = chatTurns([{ id: 'a9', role: 'assistant', parts: [{ type: 'text', text: 'Still going' }] }], { running: true });
    const rows = chatRows(reply, { open: new Set(), hasEarlier: true, approvals: [{ ...asked('done', started), state: 'answered' }, asked('open', started)] });
    const order = rows.map(row => row.key);
    expect(order[0]).toBe('approval:done');
    expect(order.at(-1)).toBe('approval:open');
    expect(order.length).toBeGreaterThan(2);
  });

  it('puts one after the turn it was asked in, and an older one first', () => {
    expect(keys([asked('old', started - 1), asked('new', started + 1)])).toEqual(['approval:old', 'user', 'fold', 'text', 'approval:new']);
  });

  it('leaves out one from before the loaded turns until they load', () => {
    expect(keys([asked('old', started - 1)], { hasEarlier: true })).toEqual(['user', 'fold', 'text']);
  });

  it('puts them last when no turn has a time, and alone in an empty chat', () => {
    const untimed = chatTurns(messages.slice(0, 4), { running: false });
    expect(chatRows(untimed, { open: new Set(), approvals: [asked('a', 1)], hasEarlier: true }).at(-1)?.kind).toBe('approval');
    expect(chatRows([], { open: new Set(), approvals: [asked('a', 1)] }).map(row => row.key)).toEqual(['approval:a']);
  });

  it('keeps an unchanged approval’s row object', () => {
    const item = asked('a', started + 1);
    const row = () => chatRows(turns, { open: new Set(), approvals: [item] }).at(-1);
    expect(row()).toBe(row());
  });
});

it('keeps an offline chat readable, without what needs the computer', () => {
  const actions = { onToggleTurn: () => undefined, onOpenFile: () => undefined };
  expect(whileLive(true, actions)).toBe(actions);
  expect(whileLive(false, actions)).toEqual({ onToggleTurn: actions.onToggleTurn, onOpenFile: undefined, offline: true });
});

describe("Pane's own lines about an approval", () => {
  // The line a one-question card without a Q-n is answered with, as the computer types it.
  // SAFETY: only the fields paneApprovalLine reads.
  const item = { id: 'a1', title: 'Refresh the help pages?', answerSummary: 'Yes', answeredBy: { by: 'person' }, state: 'answered', source: { panelId: 'p' } } as unknown as NotifyItem;
  const line = answerLine(item);
  const paneLine = (text: string) => paneApprovalLine(text, 'p', [item]);
  const say = (text: string) => chatRows(chatTurns([{ id: 'u1', role: 'user', parts: [{ type: 'text', text }] }], { running: false }), { open: new Set(), paneLine })[0];

  it('shows an answer as a quiet line, not as the person\'s message', () => {
    expect(line).toBe('answer: "Refresh the help pages?" → Yes [id a1] (by you)');
    expect(say(line)).toMatchObject({ kind: 'pane', text: line, said: { lead: 'You answered', title: item.title, words: 'Yes', itemId: 'a1' } });
  });

  it('keeps what the person typed, even shaped like one', () => {
    expect(say('Refresh the help pages')).toMatchObject({ kind: 'user' });
    expect(say(line.replace('Yes', 'No'))).toMatchObject({ kind: 'user' });
  });

  it('turns the line quiet once the approvals are read', () => {
    const turns = chatTurns([{ id: 'u1', role: 'user', parts: [{ type: 'text', text: line }] }], { running: false });
    expect(chatRows(turns, { open: new Set(), paneLine: () => undefined })[0].kind).toBe('user');
    expect(chatRows(turns, { open: new Set(), paneLine })[0].kind).toBe('pane');
  });
});

it('says in words that Pane told the agent there is news, and keeps the same words from the person', () => {
  const say = (id: string) => chatRows(chatTurns([{ id, role: 'user', parts: [{ type: 'text', text: '[From Pane] New events: run runpane next' }] }], { running: false }), { open: new Set(), agent: 'Claude' })[0];
  expect(say('user:pane:1')).toMatchObject({ kind: 'news', text: 'told Claude there\'s news' });
  expect(say('user:2:7')).toMatchObject({ kind: 'news' });
  expect(say('user:5a1e')).toMatchObject({ kind: 'user' });
});

describe('files in the chat', () => {
  const turns = chatTurns(messages, { running: false });
  const start = Date.parse('2026-11-03T10:00:00.000Z');
  const added = (name: string, addedAt?: number): SessionFile => ({ label: name, kind: 'page', path: `/${name}.html`, machine: 'studio', ...(addedAt === undefined ? {} : { addedAt }) });
  const rowsOf = (files: SessionFile[], from = turns) => chatRows(from, { open: new Set(), files }).filter(row => row.kind === 'files');

  it('follow the turn they were added in: the newest two, oldest first, and how many more', () => {
    const files = [3, 2, 1].map(minute => added(`f${minute}`, start + minute * 60_000));
    expect(chatRows(turns, { open: new Set(), files }).map(row => row.kind)).toEqual(['user', 'fold', 'text', 'files']);
    expect(rowsOf(files)[0]).toMatchObject({ files: [files[1], files[0]], more: 1 });
  });

  it('leave out one with no time, or from before this conversation', () => {
    expect(rowsOf([added('never'), added('before', start - 1)])).toEqual([]);
  });

  it('keep their row while nothing changed, so their cards are not drawn again', () => {
    const files = [added('a', start + 1)];
    expect(rowsOf(files)[0]).toBe(rowsOf(files)[0]);
    expect(rowsOf([added('b', start + 2), ...files])[0]).not.toBe(rowsOf(files)[0]);
  });

  it('show none in a chat that says no times', () => {
    expect(rowsOf([added('a', start + 1)], chatTurns(messages.slice(0, 4), { running: false }))).toEqual([]);
  });
});
