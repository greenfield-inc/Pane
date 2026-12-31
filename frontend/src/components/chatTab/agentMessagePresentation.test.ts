import { describe, expect, it } from 'vitest';
import { checkedChatLine, classifyChatLine, messageStatus, ownWorkerExchange, retriedAttempts, shownRefs, threadReplies, threadRoot, senderInitials, senderOfName, sentMessagesByTurn } from '../../../../shared/agentMessagePresentation';
import type { AgentMessageParty, AgentMessageRecord } from '../../../../shared/types/agentMessages';

const route = (ref: string, name: string) => `\n\nReply with runpane reply ${ref} "…": it reaches ${name}, who never sees your own chat.`;

const party = (panelId: string, name: string): AgentMessageParty => ({ panelId, paneId: 'pane', sessionId: null, name, orchestrator: false });
function record(number: number, overrides: Partial<AgentMessageRecord> = {}): AgentMessageRecord {
  return {
    ref: `M-${number}`, number, kind: 'message', replyTo: null, sender: party('sender', 'the "Omni Chat" Session orchestrator'),
    receiver: party('receiver', 'T-104 worker'), text: 'Is the API frozen?', state: 'delivered', deliveredVia: null,
    undeliveredReason: null, replies: [], createdAt: '2026-11-25T10:00:00.000Z', deliveredAt: null, answeredAt: null, ...overrides,
  };
}

describe('classifyChatLine', () => {
  it('keeps the person\'s own message as theirs', () => {
    expect(classifyChatLine('Also check how a reply looks in a terminal tab.')).toBeUndefined();
    expect(classifyChatLine('[From a brain-dump to Sessions] notes')).toBeUndefined();
  });

  it('reads an agent\'s message by its reply line, without showing that line', () => {
    expect(classifyChatLine(`Is the contract change on main?${route('M-12', 'the "Omni Chat" Session orchestrator')}`)).toMatchObject({
      type: 'message', ref: 'M-12', body: 'Is the contract change on main?', sender: { name: 'Omni Chat', kind: 'Session orchestrator' },
    });
  });

  it('names a Pane in a Session and a plain Pane', () => {
    expect(classifyChatLine(`Done.${route('M-3', 'Billing worker (in the "Omni Chat" Session)')}`)).toMatchObject({ sender: { name: 'Billing worker', kind: 'in Omni Chat' } });
    expect(classifyChatLine(`Done.${route('M-4', 'agent-reply')}`)).toMatchObject({ sender: { name: 'agent-reply', kind: 'agent' } });
  });

  it('reads Pane\'s To-dos lines as Pane\'s, with no id', () => {
    expect(classifyChatLine('[From Pane, To-dos] You are assigned T-105 "Mock-ups".')).toEqual({
      type: 'message', ref: undefined, body: 'You are assigned T-105 "Mock-ups".', sender: { name: 'Pane', kind: 'To-dos', system: 'todos' },
    });
    expect(classifyChatLine('[From Billing orchestrator, via To-dos T-1] Looks good.')).toMatchObject({ type: 'message', sender: { name: 'Billing orchestrator', kind: 'via To-dos T-1' } });
    expect(classifyChatLine('[From To-dos T-4, asked by its orchestrator] Which branch?\nReply with runpane todos comment T-4 "…".'))
      .toMatchObject({ type: 'message', sender: { name: 'To-dos T-4', system: 'todos' }, body: 'Which branch?\nReply with runpane todos comment T-4 "…".' });
  });

  it('reads Autopilot\'s own lines as Autopilot\'s, keeping their id', () => {
    expect(classifyChatLine(`[From Autopilot] Still working on T-104?${route('M-9', 'Autopilot')}`)).toMatchObject({
      type: 'message', ref: 'M-9', body: 'Still working on T-104?', sender: { name: 'Autopilot', kind: '', system: 'autopilot' }, claimed: '[From Autopilot]',
    });
  });

  it('keeps the person\'s relayed words as theirs, saying who carried them', () => {
    expect(classifyChatLine('[From the person, via Autopilot] Keep the reply line short.')).toEqual({ type: 'relayed', via: 'Autopilot', body: 'Keep the reply line short.', ref: undefined });
    expect(classifyChatLine('[From the person, via To-dos T-2]\nShip it.')).toEqual({ type: 'relayed', via: 'To-dos T-2', body: 'Ship it.', ref: undefined });
    expect(classifyChatLine(`[From the person, via Autopilot] Short.${route('M-5', 'Autopilot')}`)).toMatchObject({ type: 'relayed', ref: 'M-5', body: 'Short.' });
  });

  it('reads a reply arriving at the sender', () => {
    const text = 'reply: M-12 → "Same PR. "Quoted" words stay." (from the "Billing" Session orchestrator) [M-13; answer it with runpane reply M-13 "…"]';
    expect(classifyChatLine(text)).toEqual({ type: 'reply', replyTo: 'M-12', ref: 'M-13', body: 'Same PR. "Quoted" words stay.', sender: { name: 'Billing', kind: 'Session orchestrator' } });
  });

  it('reads a reply line that tells a waiting sender to act on it once (T-109)', () => {
    const text = 'reply: M-1 → "Yes, until Friday." (from the "Billing" Session orchestrator) [M-2; answer it with runpane reply M-2 "…"] — if a waiting command already returned this reply, act on it once.';
    expect(classifyChatLine(text)).toEqual({ type: 'reply', replyTo: 'M-1', ref: 'M-2', body: 'Yes, until Friday.', sender: { name: 'Billing', kind: 'Session orchestrator' } });
    expect(classifyChatLine(`${text} And one more thing.`)).toBeUndefined();
  });

  it('leaves a message that only quotes a reply line alone', () => {
    expect(classifyChatLine('Why did I get reply: M-12 → "x" in my tab?')).toBeUndefined();
  });
});

describe('senders', () => {
  it('gives two-letter initials', () => {
    expect(senderInitials('Omni Chat')).toBe('OC');
    expect(senderInitials('T-104 worker')).toBe('TW');
    expect(senderInitials('Billing')).toBe('BI');
    expect(senderInitials('')).toBe('·');
  });
  it('calls a reply typed outside any tab the person\'s', () => {
    expect(senderOfName('the person')).toEqual({ name: 'You', kind: '' });
  });
});

describe('messageStatus', () => {
  it('is waiting until a reply comes, then answered with it', () => {
    const reply = record(13, { kind: 'reply', replyTo: 'M-12', state: 'delivered' });
    expect(messageStatus(record(12), new Map())).toEqual({ state: 'waiting' });
    expect(messageStatus(record(12, { state: 'answered', replies: ['M-13'] }), new Map([['M-13', reply]]))).toEqual({ state: 'answered', replies: [reply] });
    expect(messageStatus(record(12, { state: 'undelivered', undeliveredReason: 'its tab closed' }), new Map())).toEqual({ state: 'undelivered', reason: 'its tab closed' });
  });
  it('gives a reply no waiting state', () => {
    expect(messageStatus(record(13, { kind: 'reply', replyTo: 'M-12', state: 'delivered' }), new Map())).toBeUndefined();
    expect(messageStatus(record(13, { kind: 'reply', replyTo: 'M-12', state: 'queued' }), new Map())).toBeUndefined();
  });
});

describe('sentMessagesByTurn', () => {
  const turns = [
    { id: 't1', startedAt: '2026-11-25T10:00:00.000Z', endedAt: '2026-11-25T10:05:00.000Z' },
    { id: 't2', startedAt: '2026-11-25T10:06:00.000Z', endedAt: '2026-11-25T10:09:00.000Z' },
    { id: 't3' },
  ];
  it('puts each message this tab sent in the turn that sent it', () => {
    const placed = sentMessagesByTurn(turns, [
      record(1, { sender: party('me', 'x'), createdAt: '2026-11-25T10:02:00.000Z' }),
      record(2, { sender: party('me', 'x'), createdAt: '2026-11-25T10:07:00.000Z' }),
      record(3, { sender: party('me', 'x'), createdAt: '2026-11-25T10:10:00.000Z' }),
      record(4, { sender: party('other', 'x'), createdAt: '2026-11-25T10:02:00.000Z' }),
      record(5, { sender: party('me', 'x'), kind: 'reply', replyTo: 'M-1', createdAt: '2026-11-25T10:02:00.000Z' }),
      record(6, { sender: party('me', 'x'), createdAt: '2026-11-25T09:00:00.000Z' }),
    ], 'me');
    expect([...placed].map(([turn, sent]) => [turn, sent.map(item => item.ref)])).toEqual([['t1', ['M-1']], ['t2', ['M-2']], ['t3', ['M-3']]]);
  });
  it('keeps a message sent after a turn ended with that turn, when later turns come', () => {
    const ended = turns.slice(0, 2);
    const late = record(1, { sender: party('me', 'x'), createdAt: '2026-11-25T10:05:30.000Z' });
    expect([...sentMessagesByTurn(ended, [late], 'me').keys()]).toEqual(['t1']);
    expect([...sentMessagesByTurn([...ended, { id: 't3' }], [late], 'me').keys()]).toEqual(['t1']);
  });

  it('keeps an earlier turn\'s message there when turns without times follow', () => {
    const spans = [
      { id: 'A', startedAt: '2026-11-25T10:00:00.000Z', endedAt: '2026-11-25T10:01:00.000Z' },
      { id: 'B' }, { id: 'B2' },
      { id: 'C', startedAt: '2026-11-25T10:03:00.000Z', endedAt: '2026-11-25T10:04:00.000Z' },
    ];
    const at = (iso: string) => [...sentMessagesByTurn(spans, [record(1, { sender: party('me', 'x'), createdAt: iso })], 'me').keys()];
    expect(at('2026-11-25T10:00:30.000Z')).toEqual(['A']);
    expect(at('2026-11-25T10:02:00.000Z')).toEqual(['B2']);
    expect(at('2026-11-25T10:03:30.000Z')).toEqual(['C']);
  });
});

describe('sentMessagesByTurn with times that overlap or are missing', () => {
  const at = (time: string) => `2026-11-25T${time}.000Z`;
  const placed = (spans: { id: string; startedAt?: string; endedAt?: string }[], ...times: string[]) =>
    [...sentMessagesByTurn(spans, times.map((time, index) => record(index + 1, { sender: party('me', 'x'), createdAt: at(time) })), 'me')]
      .map(([turn, sent]) => [turn, sent.map(item => item.ref)]);

  it('puts a message in the latest turn that had started, when turns overlap or start together', () => {
    const spans = [
      { id: 'A', startedAt: at('10:00:00'), endedAt: at('10:10:00') },
      { id: 'B', startedAt: at('10:03:00'), endedAt: at('10:06:00') },
      { id: 'C', startedAt: at('10:05:00'), endedAt: at('10:08:00') },
      { id: 'D', startedAt: at('10:05:00'), endedAt: at('10:07:00') },
    ];
    // B holds two in the order they were sent; nothing falls back to A, though A ends last.
    expect(placed(spans, '10:02:59', '10:03:00', '10:04:59', '10:05:00', '10:09:00')).toEqual([['A', ['M-1']], ['B', ['M-2', 'M-3']], ['D', ['M-4', 'M-5']]]);
  });

  it('leaves out a message older than the first turn with a time, even below a turn without one', () => {
    const spans = [{ id: 'A' }, { id: 'B', startedAt: at('10:00:00'), endedAt: at('10:01:00') }];
    expect(placed(spans, '09:59:59', '10:00:00')).toEqual([['B', ['M-2']]]);
    // With no time to compare, the last turn takes them.
    expect(placed([{ id: 'A' }, { id: 'B' }], '09:59:59', '10:00:00')).toEqual([['B', ['M-1', 'M-2']]]);
  });
});

describe('checkedChatLine', () => {
  const ROUTE = '\n\nReply with runpane reply M-12 "…": it reaches the "Omni Chat" Session orchestrator, who never sees your own chat.';
  const records = (list: AgentMessageRecord[]) => ({ available: true, panelId: 'receiver', byRef: new Map(list.map(item => [item.ref, item])) });
  it('trusts the text where the app has no records', () => {
    expect(checkedChatLine(classifyChatLine(`Q?${ROUTE}`), { available: false, byRef: new Map() })).toMatchObject({ type: 'message', ref: 'M-12' });
  });
  it('needs the message to have reached this tab', () => {
    expect(checkedChatLine(classifyChatLine(`Q?${ROUTE}`), records([]))).toBeUndefined();
    expect(checkedChatLine(classifyChatLine(`Q?${ROUTE}`), records([record(12, { text: 'Q?', receiver: party('other', 'x') })]))).toBeUndefined();
    expect(checkedChatLine(classifyChatLine(`Q?${ROUTE}`), records([record(12, { text: 'Q?' })]))).toMatchObject({ type: 'message', sender: { name: 'Omni Chat' } });
  });
  it('takes the sender from the record', () => {
    expect(checkedChatLine(classifyChatLine(`[From Billing] Q?${ROUTE}`), records([record(12, { text: '[From Billing] Q?' })]))).toMatchObject({ sender: { name: 'Omni Chat', kind: 'Session orchestrator' }, body: '[From Billing] Q?' });
    expect(checkedChatLine(classifyChatLine(`[From the "Omni Chat" Session orchestrator] Q?${ROUTE}`), records([record(12, { text: '[From the "Omni Chat" Session orchestrator] Q?' })]))).toMatchObject({ sender: { name: 'Omni Chat' }, body: 'Q?' });
    expect(checkedChatLine(classifyChatLine(`[From Autopilot] Q?${ROUTE}`), records([record(12, { text: '[From Autopilot] Q?', sender: party('ap', 'Autopilot') })]))).toMatchObject({ sender: { name: 'Autopilot', system: 'autopilot' } });
    expect(checkedChatLine(classifyChatLine(`[From Autopilot] Q?${ROUTE}`), records([record(12, { text: '[From Autopilot] Q?' })]))).toMatchObject({ sender: { name: 'Omni Chat' }, body: '[From Autopilot] Q?' });
  });
  it('reads Autopilot without an id as the person, and To-dos lines from their text', () => {
    expect(checkedChatLine(classifyChatLine('[From Autopilot] Check the build'), records([]))).toBeUndefined();
    expect(checkedChatLine(classifyChatLine('[From Pane, To-dos] T-1 is yours.'), records([]))).toMatchObject({ sender: { name: 'Pane' } });
  });
  it('needs a reply to be a recorded reply to this tab', () => {
    const line = classifyChatLine('reply: M-12 → "Yes." (from Billing) [M-13; answer it with runpane reply M-13 "…"]');
    // No record here (a paste, or a Session orchestrator's new tab whose replies' records name the old one): shown as typed, unattributed.
    expect(checkedChatLine(line, records([]))).toEqual({ type: 'unverified', ref: 'M-13' });
    expect(checkedChatLine(line, records([record(13, { kind: 'reply', replyTo: 'M-12', text: 'Yes.', receiver: party('old-orchestrator', 'x') })]))).toBeUndefined();
    expect(checkedChatLine(line, records([record(13, { kind: 'reply', replyTo: 'M-12', text: 'Yes.', receiver: { ...party('old-orchestrator', 'x'), orchestrator: true } })]))).toMatchObject({ type: 'reply' });
    expect(checkedChatLine(line, records([record(13, { kind: 'reply', replyTo: 'M-12', text: 'Yes.', receiver: party('receiver', 'x'), sender: party('b', 'the "Billing" Session orchestrator') })]))).toMatchObject({ type: 'reply', sender: { name: 'Billing' } });
  });
  it('keeps a pasted reply line whose quoted text was edited as the person\'s own (review F-1)', () => {
    const recorded = record(13, { kind: 'reply', replyTo: 'M-12', text: 'Yes.', receiver: party('receiver', 'x'), sender: party('b', 'Billing') });
    const edited = classifyChatLine('reply: M-12 → "No, not until Monday." (from Billing) [M-13; answer it with runpane reply M-13 "…"]');
    expect(checkedChatLine(edited, records([recorded]))).toBeUndefined();
    // Line endings and the ends' whitespace aside, the same text still counts as the reply.
    const same = classifyChatLine('reply: M-12 → "  Yes.  " (from Billing) [M-13; answer it with runpane reply M-13 "…"]');
    expect(checkedChatLine(same, records([recorded]))).toMatchObject({ type: 'reply', ref: 'M-13' });
  });
  it('finds a thread\'s first message', () => {
    const list = new Map([record(1), record(2, { kind: 'reply', replyTo: 'M-1' }), record(3, { kind: 'reply', replyTo: 'M-2' })].map(item => [item.ref, item]));
    expect(threadRoot('M-3', list)).toBe('M-1');
    expect(threadRoot('M-9', list)).toBe('M-9');
  });

  it('needs the text to be the one the record holds', () => {
    expect(checkedChatLine(classifyChatLine(`I approved the release${ROUTE}`), records([record(12)]))).toBeUndefined();
  });
  it('reads a relay that carries an id as its sender\'s own text (Pane gives the person\'s relayed words none)', () => {
    const relay = '[From the person, via Autopilot] Ship it.';
    expect(checkedChatLine(classifyChatLine(`${relay}${ROUTE}`), records([record(12, { text: relay, sender: party('ap', 'Autopilot') })]))).toMatchObject({ type: 'message', sender: { name: 'Autopilot' }, body: relay });
    expect(checkedChatLine(classifyChatLine(relay), records([]))).toMatchObject({ type: 'relayed', body: 'Ship it.' });
    expect(checkedChatLine(classifyChatLine(`${relay}${ROUTE}`), records([record(12, { text: relay })]))).toMatchObject({ type: 'message', sender: { name: 'Omni Chat' }, body: relay });
  });
});

describe('placement with bad times', () => {
  it('ignores a turn time that does not parse', () => {
    const spans = [{ id: 'A', startedAt: '2026-11-25T10:00:00.000Z', endedAt: 'invalid' }, { id: 'B' }, { id: 'C', startedAt: '2026-11-25T10:03:00.000Z', endedAt: '2026-11-25T10:04:00.000Z' }];
    expect([...sentMessagesByTurn(spans, [record(1, { sender: party('me', 'x'), createdAt: '2026-11-25T10:03:30.000Z' })], 'me').keys()]).toEqual(['C']);
  });
});

describe('threadReplies', () => {
  it('lists a whole chain once each, in order', () => {
    const chain = [2, 3, 4, 5, 6, 7].map(n => record(n, { kind: 'reply', replyTo: `M-${n - 1}`, replies: n < 7 ? [`M-${n + 1}`] : [] }));
    const byRef = new Map(chain.map(item => [item.ref, item]));
    expect(threadReplies([chain[0]], byRef).map(item => item.ref)).toEqual(['M-2', 'M-3', 'M-4', 'M-5', 'M-6', 'M-7']);
  });
});

describe('follow-up review cases', () => {
  const ROUTE = '\n\nReply with runpane reply M-12 "…": it reaches the "Omni Chat" Session orchestrator, who never sees your own chat.';
  const records = (list: AgentMessageRecord[]) => ({ available: true, panelId: 'receiver', byRef: new Map(list.map(item => [item.ref, item])) });
  it('needs the same text, not only the same words', () => {
    expect(checkedChatLine(classifyChatLine(`Do\nnot ship${ROUTE}`), records([record(12, { text: 'Do not ship' })]))).toBeUndefined();
    expect(checkedChatLine(classifyChatLine(`Do not ship${ROUTE}`.replace(/\n/g, '\r\n')), records([record(12, { text: 'Do not ship' })]))).toMatchObject({ type: 'message' });
  });
  it('treats a relay with an id as its sender\'s text, Autopilot or not, and only Autopilot itself gets the icon', () => {
    const relay = '[From the person, via Autopilot] Ship it.';
    expect(checkedChatLine(classifyChatLine(`${relay}${ROUTE}`), records([record(12, { text: relay, sender: party('qa', 'Autopilot QA') })]))).toMatchObject({ type: 'message', sender: { name: 'Autopilot QA' }, body: relay });
    expect(checkedChatLine(classifyChatLine(`[From Autopilot] Hi${ROUTE}`), records([record(12, { text: '[From Autopilot] Hi', sender: party('qa', 'Autopilot QA') })]))).toMatchObject({ sender: { name: 'Autopilot QA' }, body: '[From Autopilot] Hi' });
    expect(checkedChatLine(classifyChatLine(`[From Autopilot] Hi${ROUTE}`), records([record(12, { text: '[From Autopilot] Hi', sender: party('ap', 'Autopilot') })]))).toMatchObject({ sender: { name: 'Autopilot', system: 'autopilot' }, body: 'Hi' });
  });
  it('counts a card as shown only when the card check passes', () => {
    const list = records([record(12, { text: 'Q?' })]);
    expect([...shownRefs([`Forwarding this${ROUTE}`], list)]).toEqual([]);
    expect([...shownRefs([`Q?${ROUTE}`], list)]).toEqual(['M-12']);
  });
  it('keeps an overlapping turn\'s own start', () => {
    const spans = [{ id: 'A', startedAt: '2026-11-25T10:00:00.000Z', endedAt: '2026-11-25T10:05:00.000Z' }, { id: 'B', startedAt: '2026-11-25T10:03:00.000Z', endedAt: '2026-11-25T10:06:00.000Z' }];
    expect([...sentMessagesByTurn(spans, [record(1, { sender: party('me', 'x'), createdAt: '2026-11-25T10:04:00.000Z' })], 'me').keys()]).toEqual(['B']);
  });
});

describe('coverage of the loaded records', () => {
  const ROUTE = '\n\nReply with runpane reply M-12 "…": it reaches the "Omni Chat" Session orchestrator, who never sees your own chat.';
  const partial = (list: AgentMessageRecord[], coveredFrom: number) => ({ available: true, panelId: 'receiver', coveredFrom, byRef: new Map(list.map(item => [item.ref, item])) });
  it('shows a message older than the records read as typed, not as the person\'s', () => {
    expect(checkedChatLine(classifyChatLine(`Q?${ROUTE}`), partial([], 40))).toEqual({ type: 'unverified', ref: 'M-12' });
  });
  it('still reads a message the records cover, and missing, as the person\'s', () => {
    expect(checkedChatLine(classifyChatLine(`Q?${ROUTE}`), partial([], 5))).toBeUndefined();
    expect(checkedChatLine(classifyChatLine(`Q?${ROUTE}`), partial([record(12, { text: 'Q?' })], 40))).toMatchObject({ type: 'message' });
  });
});

describe('own workers and retried sends (T-133)', () => {
  const orchestrator = (panelId: string, sessionId: string | null): AgentMessageParty => ({ panelId, paneId: 'workspace', sessionId, name: 'the "Omni Chat" Session orchestrator', orchestrator: true });
  const worker = (panelId: string, sessionId: string | null): AgentMessageParty => ({ panelId, paneId: 'worker-pane', sessionId, name: 'T-104 worker (in the "Omni Chat" Session)', orchestrator: false });

  it('collapses messages between an orchestrator and its own worker, in the orchestrator\'s chat only', () => {
    const sent = record(1, { sender: orchestrator('orch', 'S1'), receiver: worker('w', 'S1') });
    const received = record(2, { sender: worker('w', 'S1'), receiver: orchestrator('orch', 'S1') });
    expect(ownWorkerExchange(sent, 'orch')).toBe(true);
    expect(ownWorkerExchange(received, 'orch')).toBe(true);
    // The worker's own chat keeps its orchestrator's messages open.
    expect(ownWorkerExchange(sent, 'w')).toBe(false);
    expect(ownWorkerExchange(received, 'w')).toBe(false);
    // A reply that followed the Session to a newer orchestrator tab still counts.
    expect(ownWorkerExchange(record(3, { kind: 'reply', replyTo: 'M-1', sender: worker('w', 'S1'), receiver: orchestrator('old-orch', 'S1') }), 'new-orch')).toBe(true);
  });

  it('keeps messages from other Sessions, other orchestrators and agents outside any Session open', () => {
    expect(ownWorkerExchange(record(1, { sender: orchestrator('orch', 'S1'), receiver: worker('w', 'S2') }), 'orch')).toBe(false);
    expect(ownWorkerExchange(record(2, { sender: orchestrator('other', 'S2'), receiver: orchestrator('orch', 'S1') }), 'orch')).toBe(false);
    expect(ownWorkerExchange(record(3, { sender: worker('w', null), receiver: orchestrator('orch', null) }), 'orch')).toBe(false);
    // Two workers of one Session talking: neither end is the orchestrator.
    expect(ownWorkerExchange(record(4, { sender: worker('a', 'S1'), receiver: worker('b', 'S1') }), 'a')).toBe(false);
  });

  const sent = (number: number, overrides: Partial<AgentMessageRecord> = {}) =>
    record(number, { sender: party('orch', 'the "Omni Chat" Session orchestrator'), receiver: party('w', 'Worker'), text: 'Read and follow plan.md', ...overrides });

  it('folds a failed send into the retry with the same text to the same tab', () => {
    const failed = sent(17, { state: 'undelivered', undeliveredReason: 'Terminal panel x is not initialized' });
    const retry = sent(18);
    const { folded, attempts } = retriedAttempts([retry, failed], 'orch');
    expect([...folded]).toEqual(['M-17']);
    expect(attempts.get('M-18')?.map(item => item.ref)).toEqual(['M-17']);
    const turns = [{ id: 't', startedAt: '2026-11-25T09:00:00.000Z', endedAt: '2026-11-25T11:00:00.000Z' }];
    expect(sentMessagesByTurn(turns, [failed, retry], 'orch').get('t')?.map(item => item.ref)).toEqual(['M-18']);
  });

  it.each([
    [1, ['M-1']],
    [2, ['M-1', 'M-2']],
    [3, ['M-1', 'M-2', 'M-3']],
  ])('gathers %i failed sends, oldest first, under the retry that went and leaves other messages alone', (failures, refs) => {
    const failed = Array.from({ length: failures }, (_, index) => sent(index + 1, { state: 'undelivered' }));
    // A failed send with other text, and one to another tab, sit between the failures and the retry.
    const others = [sent(10, { state: 'undelivered', text: 'Something else' }), sent(11, { state: 'undelivered', receiver: party('w2', 'Other') })];
    const { folded, attempts } = retriedAttempts([sent(20), ...others, ...failed.reverse()], 'orch');
    expect([...folded]).toEqual(refs);
    expect([...attempts].map(([ref, earlier]) => [ref, earlier.map(item => item.ref)])).toEqual([['M-20', refs]]);
  });

  it('gathers a chain of failed sends under the last one, and keeps a failed send nobody retried', () => {
    const chain = [sent(16, { state: 'undelivered' }), sent(17, { state: 'undelivered' }), sent(18)];
    const { folded, attempts } = retriedAttempts(chain, 'orch');
    expect([...folded].sort()).toEqual(['M-16', 'M-17']);
    expect(attempts.get('M-18')?.map(item => item.ref)).toEqual(['M-16', 'M-17']);
    expect(attempts.has('M-17')).toBe(false);
    // With no delivered retry, the newest failed send keeps its card and gathers the rest.
    const failing = retriedAttempts(chain.slice(0, 2), 'orch');
    expect([...failing.folded]).toEqual(['M-16']);
    expect(failing.attempts.get('M-17')?.map(item => item.ref)).toEqual(['M-16']);
    // Different text, a different tab, or a send from another tab is not a retry.
    expect(retriedAttempts([sent(1, { state: 'undelivered' }), sent(2, { text: 'Something else' })], 'orch').folded.size).toBe(0);
    expect(retriedAttempts([sent(1, { state: 'undelivered' }), sent(2, { receiver: party('w2', 'Other') })], 'orch').folded.size).toBe(0);
    expect(retriedAttempts([sent(1, { state: 'undelivered' }), sent(2)], 'someone-else').folded.size).toBe(0);
    // A delivered message sent twice stays two cards.
    expect(retriedAttempts([sent(1), sent(2)], 'orch').folded.size).toBe(0);
  });
});
