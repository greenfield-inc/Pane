import { describe, expect, it } from 'vitest';
import type { AgentChatMessage } from '../../../../shared/types/agentChat';
import { chatTurns, currentActivity, messageTime, planEntryKeys, steeredMessageId, stoppedText, turnDisplay, workerNotes, type ChatTurn, type ChatWorkerLine } from '../../../../shared/chatTabPresentation';

const user = (id: string, text: string): AgentChatMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] });
const say = (id: string, text: string): AgentChatMessage => ({ id, role: 'assistant', parts: [{ type: 'text', text }] });
const tool = (id: string, kind: string, extra: Partial<Extract<AgentChatMessage['parts'][number], { type: 'tool' }>> = {}): AgentChatMessage => ({ id: `tool:${id}`, role: 'assistant', parts: [{ type: 'tool', id, title: `${kind} ${id}`, status: 'completed', kind, ...extra }] });
/** The words on a turn's fold row, the line that folds its activity. */
const foldLabel = (turn: ChatTurn) => turnDisplay(turn).fold?.label;
const end = (id: string, seconds: number, stopReason = 'end_turn'): AgentChatMessage => ({ id, role: 'assistant', parts: [{ type: 'content', content: { type: 'pane_turn', stopReason, startedAt: '2026-11-03T10:00:00.000Z', endedAt: new Date(Date.parse('2026-11-03T10:00:00.000Z') + seconds * 1000).toISOString() } }] });

describe('chat turns', () => {
  it('draws a profile divider as a turn of its own between turns (T-63)', () => {
    const divider: AgentChatMessage = { id: 'divider:1', role: 'assistant', parts: [{ type: 'content', content: { type: 'pane_divider', text: 'Switched to Lab · conversation kept', at: '2026-11-25T10:00:00.000Z' } }] };
    const turns = chatTurns([user('u1', 'Hi'), say('a1', 'Hello.'), end('t1', 2), divider, say('a2', 'Back.')], { running: true });
    expect(turns.map(turn => turn.divider?.text ?? turn.items.map(item => item.type === 'text' ? item.text : item.type).join(','))).toEqual(['Hello.', 'Switched to Lab · conversation kept', 'Back.']);
    expect(turns[1].running).toBe(false);
    expect(turns[2].running).toBe(true);
  });

  it('starts a turn at each user message and groups consecutive steps between replies', () => {
    const turns = chatTurns([
      user('u1', 'Fix it'),
      say('a1', 'Looking.'),
      tool('r1', 'read', { locations: [{ path: '/repo/a.ts' }] }),
      tool('r2', 'read', { locations: [{ path: '/repo/b.ts' }] }),
      tool('s1', 'search'),
      tool('e1', 'edit', { content: [{ type: 'diff', path: '/repo/a.ts', oldText: 'one\ntwo\n', newText: 'one\n2\nthree\n' }] }),
      say('a2', 'Done.'),
      end('t1', 160),
      user('u2', 'Thanks'),
    ], { running: false });
    expect(turns).toHaveLength(2);
    const [first] = turns;
    expect(first.user?.id).toBe('u1');
    expect(first.items.map(item => item.type)).toEqual(['text', 'steps', 'text']);
    const steps = first.items[1];
    expect(steps.type === 'steps' && steps.groups.map(group => ({ kind: group.kind, label: group.label }))).toEqual([
      { kind: 'explore', label: '2 files, 1 search' },
      { kind: 'edit', label: 'a.ts' },
    ]);
    expect(steps.type === 'steps' && steps.groups[1].steps[0]).toMatchObject({ path: '/repo/a.ts', added: 2, removed: 1 });
    expect(foldLabel(first)).toBe('Worked for 2m 40s');
    expect(first.running).toBe(false);
    expect(turns[1].running).toBe(false);
  });

  it('lists commands in one group and counts them, and marks the last turn running', () => {
    const turns = chatTurns([
      user('u1', 'Test'),
      tool('x1', 'execute', { input: { command: 'pnpm test' }, output: { stdout: 'ok' } }),
      tool('x2', 'execute', { input: { command: 'git fetch' } }),
      tool('x3', 'execute', { input: { command: 'pnpm test' }, status: 'in_progress' }),
    ], { running: true });
    const [turn] = turns;
    expect(turn.running).toBe(true);
    const steps = turn.items[0];
    expect(steps.type === 'steps' && steps.groups[0]).toMatchObject({ kind: 'run', label: '3 commands', detail: 'pnpm test ×2, git fetch' });
    expect(turn.current?.command).toBe('pnpm test');
    expect(foldLabel(turn)).toBe('Running pnpm test');
  });

  it('keeps a message sent now inside the running turn, which stays one running turn', () => {
    const messages = [
      user('user:op-1', 'Start two subagents'),
      tool('task1', 'think', { status: 'in_progress' }),
      user(steeredMessageId('op-2'), 'Reply PINEAPPLE'),
      say('a1', 'PINEAPPLE'),
    ];
    const running = chatTurns(messages, { running: true });
    expect(running).toHaveLength(1);
    expect(running[0].running).toBe(true);
    expect(running[0].items.map(item => item.type)).toEqual(['steps', 'user', 'text']);
    expect(turnDisplay(running[0]).before.map(item => item.id)).toEqual(['steer:op-2', 'a1:0']);
    const ended = chatTurns([...messages, say('a2', 'all done'), end('t1', 90)], { running: false });
    expect(ended).toHaveLength(1);
    expect(foldLabel(ended[0])).toBe('Worked for 1m 30s');
    // After the turn ended, the same kind of message starts a turn of its own.
    expect(chatTurns([...messages, end('t1', 90), user(steeredMessageId('op-3'), 'late')], { running: false })).toHaveLength(2);
  });

  it('says how a turn stopped when it did not end normally', () => {
    const [turn] = chatTurns([user('u1', 'go'), tool('r', 'read'), say('a', 'partial'), end('t', 5, 'cancelled')], { running: false });
    expect(turn.stopReason).toBe('cancelled');
    // How it stopped is said once, in the line under the turn.
    expect(foldLabel(turn)).toBe('Worked for 5s');
    expect(stoppedText(turn)).toBe('Stopped.');
  });

  it('keeps a todo list and unknown content as their own items', () => {
    const [turn] = chatTurns([
      user('u1', 'plan'),
      { id: 'plan:1', role: 'assistant', parts: [{ type: 'content', content: { type: 'plan', entries: [{ content: 'Read', status: 'completed', priority: 'high' }] } }] },
      { id: 'x', role: 'assistant', parts: [{ type: 'content', content: { sessionUpdate: 'future' } }] },
    ], { running: false });
    expect(turn.items.map(item => item.type)).toEqual(['plan', 'content']);
    expect(turn.items[0].type === 'plan' && turn.items[0].entries).toEqual([{ content: 'Read', status: 'completed', priority: 'high' }]);
  });
});

describe('approval summaries', () => {
  const options = [{ optionId: 'a', name: 'Yes', kind: 'allow_once' }, { optionId: 'r', name: 'No', kind: 'reject_once' }];
  it('names a command, a file change and a plan', async () => {
    const { permissionSummary, rejectOption } = await import('../../../../shared/chatTabPermissions');
    expect(permissionSummary({ id: '1', generation: 1, title: 'Bash', toolCall: { kind: 'execute', rawInput: { command: 'pnpm test --filter payments' } }, options }, 'Claude'))
      .toEqual({ kind: 'command', heading: 'Claude wants to run a command', detail: 'pnpm test --filter payments' });
    expect(permissionSummary({ id: '2', generation: 1, title: 'Edit', toolCall: { kind: 'edit', rawInput: { file_path: '/repo/a.ts' } }, options }, 'Claude').detail).toBe('/repo/a.ts');
    expect(permissionSummary({ id: '3', generation: 1, title: 'Ready to code?', toolCall: { title: 'Ready to code?', rawInput: { plan: '1. Do it' } }, options }, 'Claude'))
      .toEqual({ kind: 'plan', heading: "Claude's plan is ready", plan: '1. Do it' });
    expect(rejectOption({ id: '1', generation: 1, title: '', toolCall: {}, options })).toBe('r');
  });
});

describe('worker lines in the Session chat', () => {
  it('reads state, PR and one line of detail from Pane\'s own Session state', async () => {
    const { workerLines } = await import('../../../../shared/chatTabPresentation');
    const lines = workerLines([
      { paneId: 'a', name: 'cmd-f-find', missing: false, archived: false, panels: [{ state: 'idle' }], report: { state: 'done', pr: 1230, summary: 'PR #1230 ready\nmore' } },
      { paneId: 'b', name: 'csv-export', missing: false, archived: false, panels: [{ state: 'working' }] },
      { paneId: 'c', name: 'notify-sound', missing: false, archived: false, panels: [{ state: 'blocked' }], report: { state: 'blocked', question: 'Which sound?' } },
      { paneId: 'd', name: 'old', missing: false, archived: true, panels: [] },
    ], new Map([['b', '2026-11-03T11:42:00.000Z']]));
    expect(lines).toEqual([
      { paneId: 'a', name: 'cmd-f-find', state: 'done', label: 'Done', detail: 'PR #1230 ready', pr: 1230 },
      { paneId: 'b', name: 'csv-export', state: 'running', label: 'Running', attachedAt: '2026-11-03T11:42:00.000Z', working: [{ title: '' }] },
      { paneId: 'c', name: 'notify-sound', state: 'waiting', label: 'Waiting', detail: 'Which sound?' },
    ]);
  });

  it('counts only the agents actively working, each with the tab that is working (D-276)', async () => {
    const { workerLines, workingAgents } = await import('../../../../shared/chatTabPresentation');
    const lines = workerLines([
      { paneId: 'a', name: 'csv-export', missing: false, archived: false, panels: [{ state: 'idle', panelId: 'a1', title: 'Codex' }, { state: 'working', panelId: 'a2', title: 'Claude Code' }] },
      { paneId: 'b', name: 'asks', missing: false, archived: false, panels: [{ state: 'blocked', panelId: 'b1', title: 'Claude Code' }] },
      { paneId: 'd', name: 'idle', missing: false, archived: false, panels: [{ state: 'idle', panelId: 'd1', title: 'Claude Code' }] },
      { paneId: 'e', name: 'gone', missing: true, archived: false, panels: [{ state: 'working', panelId: 'e1', title: 'Claude Code' }] },
    ]);
    expect(workingAgents(lines)).toEqual([{ paneId: 'a', name: 'csv-export', panelId: 'a2', title: 'Claude Code' }]);
    expect(lines.find(line => line.name === 'asks')?.working).toBeUndefined();
    expect(workingAgents(undefined)).toEqual([]);
  });

  it('counts every working tab of a Pane, beside a blocked sibling or after its report (review F-1 on #1281)', async () => {
    const { workerLines, workingAgents } = await import('../../../../shared/chatTabPresentation');
    const lines = workerLines([
      { paneId: 'a', name: 'pair', missing: false, archived: false, panels: [{ state: 'working', panelId: 'a1', title: 'Implement' }, { state: 'working', panelId: 'a2', title: 'Review' }] },
      { paneId: 'b', name: 'split', missing: false, archived: false, panels: [{ state: 'blocked', panelId: 'b1', title: 'Asks' }, { state: 'working', panelId: 'b2', title: 'Builds' }] },
      { paneId: 'c', name: 'reported', missing: false, archived: false, panels: [{ state: 'working', panelId: 'c1', title: 'Review' }], report: { state: 'done' } },
    ]);
    expect(workingAgents(lines).map(agent => `${agent.name} › ${agent.title}`)).toEqual(['pair › Implement', 'pair › Review', 'split › Builds', 'reported › Review']);
    // The Pane's own line keeps its summary: the split Pane still reads as waiting on the person.
    expect(lines.find(line => line.name === 'split')?.state).toBe('waiting');
  });

  it('mentions a worker only when it finished or failed during the latest finished turn, never one asking (D-223)', () => {
    const turns: ChatTurn[] = [
      { id: 't1', items: [], running: false, startedAt: '2026-11-03T11:40:00.000Z', endedAt: '2026-11-03T11:41:00.000Z' },
      { id: 't2', items: [], running: false, startedAt: '2026-11-03T11:50:00.000Z', endedAt: '2026-11-03T11:51:00.000Z' },
    ];
    const worker = (paneId: string, state: ChatWorkerLine['state'], reportedAt?: string): ChatWorkerLine => ({ paneId, name: paneId, state, label: state, reportedAt });
    const notes = workerNotes(turns, [
      worker('running', 'running'), worker('switch-to-chat', 'waiting', '2026-11-03T11:50:10.000Z'), worker('approvals-global', 'done', '2026-11-03T11:50:30.000Z'),
      worker('broke', 'failed', '2026-11-03T11:50:40.000Z'), worker('said', 'idle', '2026-11-03T11:50:50.000Z'),
      worker('old-done', 'done', '2026-11-03T11:00:00.000Z'), worker('after', 'done', '2026-11-03T11:52:00.000Z'), worker('idle', 'idle'),
    ]);
    expect(notes.map(note => note.text)).toEqual(['approvals-global finished', 'broke failed']);
    // While a turn runs nothing floats above the composer: the turn has not reported anything yet.
    const running = workerNotes([turns[0], { id: 't2', items: [], running: true }], [worker('since', 'done', '2026-11-03T11:45:00.000Z')]);
    expect(running).toEqual([]);
  });
});

describe('what a turn shows by default (D-192)', () => {
  const thought = (id: string, text: string): AgentChatMessage => ({ id, role: 'assistant', parts: [{ type: 'thought', text }] });

  it('shows only text and folds steps, thinking, notices and to-do lists at the first of them', () => {
    const [turn] = chatTurns([
      user('u', 'go'), say('a1', 'Looking.'), thought('th', 'Hmm'), tool('r', 'read'),
      { id: 'plan:1', role: 'assistant', parts: [{ type: 'content', content: { type: 'plan', entries: [{ content: 'x', status: 'pending' }] } }] },
      { id: 'n', role: 'assistant', parts: [{ type: 'content', content: { sessionUpdate: 'notice', text: 'A background command finished' } }] },
      say('a2', 'Done.'), end('t', 27),
    ], { running: false });
    const display = turnDisplay(turn);
    expect(display.before.map(item => item.type === 'text' && item.text)).toEqual(['Looking.']);
    expect(display.after.map(item => item.type === 'text' && item.text)).toEqual(['Done.']);
    expect(display.activity.map(item => item.type)).toEqual(['thought', 'steps', 'plan', 'content']);
    expect(display.fold?.label).toBe('Worked for 27s');
  });

  it('puts the live row under the text so far and says what is happening', () => {
    const working = (...rest: AgentChatMessage[]) => chatTurns([user('u', 'go'), ...rest], { running: true })[0];
    expect(currentActivity(working(say('a', 'Hi')))).toBe('Working');
    expect(currentActivity(working(thought('t', 'Hmm')))).toBe('Thinking');
    expect(currentActivity(working(tool('r', 'read', { status: 'in_progress', locations: [{ path: '/repo/a.ts' }] })))).toBe('Reading a.ts');
    expect(currentActivity(working(tool('s', 'search', { status: 'in_progress', title: 'grep foo' })))).toBe('grep foo');
    expect(currentActivity(working(tool('e', 'edit', { status: 'in_progress', locations: [{ path: '/repo/a.ts' }] })), new Set(['e']))).toBe('Waiting for you · Editing a.ts');
    expect(currentActivity(working(tool('x', 'execute', { status: 'in_progress', input: { command: 'pnpm test\n--all' } })))).toBe('Running pnpm test');
    const turn = working(tool('r', 'read'), say('a', 'Hi'));
    expect(turnDisplay(turn).before.map(item => item.type === 'text' && item.text)).toEqual(['Hi']);
  });
});

describe('when a message was written (D-202)', () => {
  const now = new Date(2026, 10, 5, 15, 0);
  const at = (day: number, hour: number, minute: number) => new Date(2026, 10, day, hour, minute).toISOString();
  const clean = (text?: string) => text?.replace(/\s/g, ' ');

  it('says the time today, Yesterday before that, then the date', () => {
    expect(clean(messageTime(at(5, 14, 4), now, 'en-US')?.short)).toBe('2:04 PM');
    expect(clean(messageTime(at(4, 16, 12), now, 'en-US')?.short)).toBe('Yesterday 4:12 PM');
    expect(clean(messageTime(at(3, 16, 12), now, 'en-US')?.short)).toBe('Nov 3, 4:12 PM');
    expect(clean(messageTime(new Date(2025, 10, 3, 16, 12).toISOString(), now, 'en-US')?.short)).toBe('Nov 3, 2025, 4:12 PM');
    expect(clean(messageTime(at(5, 14, 4), now, 'en-US')?.full)).toMatch(/^Thursday, November 5, 2026 at 2:04:00 PM$/);
    expect(messageTime(undefined, now)).toBeUndefined();
  });

  it('puts the time after Worked for, alone without activity, and nothing while running', () => {
    const steps = chatTurns([user('u', 'go'), tool('r', 'read')], { running: false })[0].items;
    const turn = (extra: Partial<ChatTurn>): ChatTurn => ({ id: 't', items: steps, running: false, startedAt: at(5, 14, 3), endedAt: at(5, 14, 4), ...extra });
    const latest = (shown: ChatTurn) => turnDisplay(shown, { latest: true, now, locale: 'en-US' });
    expect(clean(latest(turn({})).fold?.label)).toBe('Worked for 1m 0s · 2:04 PM');
    expect(latest(turn({ items: [] })).fold).toBeUndefined();
    expect(clean(latest(turn({ items: [] })).ended?.short)).toBe('2:04 PM');
    expect(latest(turn({ running: true, items: [], endedAt: undefined })).fold?.label).toBe('Working');
    // A reopened turn has no time.
    expect(latest(turn({ startedAt: undefined, endedAt: undefined })).fold?.label).toBe('Worked · 1 step');
    expect(latest(turn({ items: [], startedAt: undefined, endedAt: undefined })).ended).toBeUndefined();
  });
});

describe('streaming', () => {
  it('hands back the same turn object for every turn the new event left alone', () => {
    const earlier = [user('u1', 'one'), say('a1', 'First.'), end('t1', 5), user('u2', 'two')];
    const before = chatTurns([...earlier, say('a2', 'Sec')], { running: true });
    const second = say('a2', 'Second.');
    const after = chatTurns([...earlier, second], { running: true });
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[1].items).toEqual([{ type: 'text', id: 'a2:0', text: 'Second.' }]);
    // A turn that stops running is a new object over the same messages, so its row redraws.
    const stopped = chatTurns([...earlier, second], { running: false });
    expect(stopped[1]).not.toBe(after[1]);
    expect(stopped[1].running).toBe(false);
  });
});

describe('a turn built before, read again', () => {
  const summary = (turns: ChatTurn[]) => turns.map(turn => [turn.id, turn.running, turn.endedAt !== undefined, ...turn.items.map(item => item.type === 'text' ? item.text : item.type)]);
  const marker = end('x', 5).parts[0];
  const divider = { type: 'content' as const, content: { type: 'pane_divider', text: 'Switched', at: '2026-11-25T10:00:00.000Z' } };

  it('keeps every turn of a message that ends one turn and starts others', () => {
    const split: AgentChatMessage = { id: 'm', role: 'assistant', parts: [{ type: 'text', text: 'One.' }, marker, { type: 'text', text: 'Own.' }, divider, { type: 'text', text: 'After.' }] };
    const messages = [user('u1', 'one'), split, user('u2', 'two')];
    const expected = [
      ['turn:u1', false, true, 'One.'], ['turn:start:m', false, false, 'Own.'], ['divider:m:3', false, true],
      ['turn:start:m', false, false, 'After.'], ['turn:u2', false, false],
    ];
    expect(summary(chatTurns(messages, { running: false }))).toEqual(expected);
    expect(summary(chatTurns(messages, { running: false }))).toEqual(expected);
  });

  it('goes on with an open turn when a reply or a steered message arrives, and closes it at the next prompt', () => {
    const open = [user('u1', 'one'), say('a1', 'First.')];
    expect(summary(chatTurns(open, { running: false }))).toEqual([['turn:u1', false, false, 'First.']]);
    const more = [...open, user(steeredMessageId('s'), 'also'), say('a2', 'Second.')];
    expect(summary(chatTurns(more, { running: true }))).toEqual([['turn:u1', true, false, 'First.', 'user', 'Second.']]);
    // The same messages, no longer the last turn: it is not running any more.
    expect(summary(chatTurns([...more, user('u2', 'two')], { running: true }))).toEqual([['turn:u1', false, false, 'First.', 'user', 'Second.'], ['turn:u2', true, false]]);
  });

  it('drops the turn a stray end marker made once the turn it belongs to is loaded above it', () => {
    const stray = end('t2', 9);
    expect(summary(chatTurns([stray, user('u2', 'two')], { running: false }))).toEqual([['turn:start:t2', false, true], ['turn:u2', false, false]]);
    expect(summary(chatTurns([user('u1', 'one'), end('t1', 5), stray, user('u2', 'two')], { running: false }))).toEqual([['turn:u1', false, true], ['turn:u2', false, false]]);
  });

  it('shows a changed message in the middle of a finished turn', () => {
    const [first, last] = [user('u1', 'one'), end('t1', 5)];
    chatTurns([first, say('a1', 'Old.'), last, user('u2', 'two')], { running: false });
    expect(summary(chatTurns([first, say('a1', 'New.'), last, user('u2', 'two')], { running: false }))[0]).toEqual(['turn:u1', false, true, 'New.']);
  });
});

describe('turns kept across updates', () => {
  const content = (id: string, ...values: Extract<AgentChatMessage['parts'][number], { type: 'content' }>['content'][]): AgentChatMessage => ({ id, role: 'assistant', parts: values.map(value => ({ type: 'content', content: value })) });
  /** Builds the turns, and checks them against a build of copied messages, which has no earlier turn to reuse. */
  const build = (messages: AgentChatMessage[], running = false) => {
    const turns = chatTurns(messages, { running });
    expect(turns).toEqual(chatTurns(structuredClone(messages), { running }));
    return turns;
  };

  it.each([
    ['a row Pane drew names both profiles', 'divider:m', { profile: 'lab/two', previous: 'lab/one' }, 'lab/three'],
    ['an agent\'s own message names none', 'm', {}, undefined],
  ])('splits a message at a divider in its middle: %s', (_who, id, profiles, changed) => {
    const at = '2026-11-25T10:00:00.000Z';
    const split = (previous: string): AgentChatMessage => ({ id, role: 'assistant', parts: [
      { type: 'text', text: 'Before.' }, { type: 'content', content: { type: 'pane_divider', text: 'Switched', at, profile: 'lab/two', previous } }, { type: 'text', text: 'After.' },
    ] });
    const ask = user('u1', 'one');
    const first = split('lab/one');
    for (const messages of [[ask, first], [ask, first], [ask, first, user('u2', 'two')]]) {
      const turns = build(messages);
      expect(turns.slice(0, 3).map(turn => turn.id)).toEqual(['turn:u1', `divider:${id}:1`, `turn:start:${id}`]);
      expect(turns[1].divider).toEqual({ text: 'Switched', at, ...profiles });
      expect(turns[2].items).toEqual([{ type: 'text', id: `${id}:2`, text: 'After.' }]);
    }
    expect(build([ask, split('lab/three')])[1].divider?.previous).toBe(changed);
  });

  it('keeps a steered message in the turn it reached, and gives one sent after the end its own turn', () => {
    const steer = (id: string) => user(steeredMessageId(id), 'also');
    const inside = steer('in');
    const late = steer('late');
    const messages = [user('u1', 'one'), say('a1', 'First.'), inside, end('t1', 5), late, say('a2', 'Second.'), user('u2', 'two')];
    const turns = build(messages);
    expect(turns.map(turn => turn.id)).toEqual(['turn:u1', `turn:${late.id}`, 'turn:u2']);
    expect(turns[0].items.at(-1)).toEqual({ type: 'user', id: inside.id, message: inside });
    expect(turns[1].user).toBe(late);
    const again = build([...messages, say('a3', 'Third.')]);
    expect(again[0]).toBe(turns[0]);
    expect(again[1]).toBe(turns[1]);
  });

  it('shows the current step only while the turn runs, and never changes a turn it handed out', () => {
    const messages = [user('u1', 'one'), tool('s1', 'read'), tool('s2', 'execute')];
    const running = build(messages, true)[0];
    const kept = structuredClone(running);
    expect(running.current?.id).toBe('s2');
    const stopped = build(messages, false)[0];
    expect([stopped.running, stopped.current]).toEqual([false, undefined]);
    const resumed = build([...messages, tool('s3', 'edit')], true)[0];
    expect([resumed.running, resumed.current?.id]).toEqual([true, 's3']);
    // An end marker stops the turn, whatever the tab says.
    const ended = build([...messages, end('t1', 5)], true)[0];
    expect([ended.running, ended.current]).toEqual([false, undefined]);
    expect(running).toEqual(kept);
  });

  it.each([
    ['a turn end without times', { type: 'pane_turn', stopReason: 'end_turn' }],
    ['a divider without a time', { type: 'pane_divider', text: 'Switched' }],
    ['a to-do list without a list', { type: 'plan', entries: 3 }],
    ['a picture without data', { type: 'image', mimeType: 'image/png' }],
    ['a type that is not text', { type: 5 }],
    ['no type', { detail: 'x' }],
    ['null', null], ['a string', 'pane_turn'], ['a list', [{ type: 'pane_turn' }]],
  ])('shows malformed content as a plain item that neither ends nor splits the turn: %s', (_name, value) => {
    const [turn, ...others] = build([user('u1', 'one'), content('c', value), say('a1', 'Done.')], true);
    expect(others).toEqual([]);
    expect(turn.items).toEqual([{ type: 'content', id: 'c:0', content: value }, { type: 'text', id: 'a1:0', text: 'Done.' }]);
    expect([turn.running, turn.endedAt]).toEqual([true, undefined]);
  });

  it('hands back every turn an update did not touch, wherever the update lands', () => {
    const turn = (n: number) => [user(`u${n}`, 'Go'), tool(`s${n}`, 'read'), say(`a${n}`, `Reply ${n}.`), end(`t${n}`, n)];
    const [one, two, three] = [turn(1), turn(2), turn(3)];
    const open = [user('u4', 'Go'), say('a4', 'Rep')];
    const first = build([...one, ...two, ...three, ...open], true);
    /** Where each turn was in the build before; -1 for a new object. */
    const from = (before: ChatTurn[], after: ChatTurn[]) => after.map(item => before.indexOf(item));
    // The open turn streams.
    const streamed = [open[0], say('a4', 'Reply 4.')];
    const second = build([...one, ...two, ...three, ...streamed], true);
    expect(from(first, second)).toEqual([0, 1, 2, -1]);
    // A finished turn in the middle changes.
    const changed = [two[0], two[1], say('a2', 'Reply two.'), two[3]];
    const third = build([...one, ...changed, ...three, ...streamed], true);
    expect(from(second, third)).toEqual([0, -1, 2, 3]);
    // Older messages load above, and the oldest shown leave.
    const fourth = build([...turn(0), ...one, ...changed, ...three, ...streamed], true);
    expect(from(third, fourth)).toEqual([-1, 0, 1, 2, 3]);
    const fifth = build([...changed, ...three, ...streamed], true);
    expect(from(fourth, fifth)).toEqual([2, 3, 4]);
    // The open turn ends and the next one starts.
    const sixth = build([...changed, ...three, ...streamed, end('t4', 4), user('u5', 'Go')], true);
    expect(from(fifth, sixth)).toEqual([0, 1, -1, -1]);
    expect(sixth.map(item => item.running)).toEqual([false, false, false, true]);
  });
});

describe('time order (D-193)', () => {
  it('starts a turn of its own for what the agent does after a turn ended, before the next message', () => {
    const turns = chatTurns([
      user('u1', 'one'), tool('a', 'read'), end('t1', 5),
      tool('b', 'read'), say('own', 'A background command finished.'), end('t2', 2),
      user('u2', 'two'), tool('c', 'read'), end('t3', 1),
    ], { running: false });
    expect(turns.map(turn => turn.user?.id)).toEqual(['u1', undefined, 'u2']);
    expect(turns.map(turn => turn.items.flatMap(item => item.type === 'steps' ? item.groups.flatMap(group => group.steps.map(step => step.id)) : []))).toEqual([['a'], ['b'], ['c']]);
    expect(turns.map(foldLabel)).toEqual(['Worked for 5s', 'Worked for 2s', 'Worked for 1s']);
  });

  it('marks the agent\'s own turn as running while it works', () => {
    const turns = chatTurns([user('u1', 'one'), end('t1', 5), tool('b', 'read', { status: 'in_progress' })], { running: true });
    expect(turns.map(turn => turn.running)).toEqual([false, true]);
  });

  it('never rewrites a finished turn\'s time with a later marker', () => {
    const [turn] = chatTurns([user('u1', 'one'), tool('a', 'read'), end('t1', 5), end('t2', 50)], { running: false });
    expect(foldLabel(turn)).toBe('Worked for 5s');
  });
});

describe('planEntryKeys', () => {
  it('keys plan rows by their text and numbers repeats, so a row keeps its key as the list grows', () => {
    expect(planEntryKeys([{ content: 'Read the code', status: 'completed' }, { content: 'Run tests', status: 'pending' }, { content: 'Run tests', status: 'pending' }]))
      .toEqual(['Read the code', 'Run tests', 'Run tests#2']);
  });
});
