import { describe, expect, it } from 'vitest';

import { ChatTabViewer } from '@shared/chatTabViewer';
import type { ChatTabClient, ChatTabStatus, ChatTabView } from '@shared/types/chatTab';

import { chatBody } from './chatBody';

const view = (status: ChatTabStatus, more: Partial<ChatTabView> = {}): ChatTabView => ({
  panelId: 'p', agent: 'claude', generation: 1, status, canAttachImages: false, controls: [], commands: [], permissions: [], questions: [], queue: [], messageCount: 0, ...more,
});
const transcript = (count: number, start = 0) => ({ panelId: 'p', generation: 1, revision: 0, start, messages: Array.from({ length: count }, (_, at) => ({ id: `m${at}`, role: 'user' as const, parts: [{ type: 'text' as const, text: 'hi' }] })) });
const problem: ChatTabView['problem'] = { code: 'exited', message: 'It stopped.', next: 'Restart it.', action: 'restart' };

describe('what a chat shows', () => {
  it.each([
    ['a conversation', { view: view('idle'), transcript: transcript(3) }, 3, 'messages'],
    ['a conversation kept from last time, while its agent starts', { view: view('starting'), transcript: transcript(3) }, 3, 'messages'],
    ['a conversation whose next read failed', { view: view('idle'), transcript: transcript(3), error: 'offline' }, 3, 'messages'],
    ['only hidden lines, with more to load above', { view: view('idle'), transcript: transcript(2, 40) }, 0, 'messages'],
    ['a chat whose agent has no saved turns', { view: view('idle'), transcript: transcript(0) }, 0, 'empty'],
    ['an empty chat after a failed read', { view: view('idle'), transcript: transcript(0), error: 'offline' }, 0, 'empty'],
    ['approvals and no messages', { view: view('idle'), transcript: transcript(0) }, 1, 'messages'],
    ['nothing read yet', {}, 0, 'loading'],
    ['approvals known before the messages are', {}, 2, 'loading'],
    ['an agent starting', { view: view('starting') }, 0, 'loading'],
    ['an agent starting with an empty kept window', { view: view('starting'), transcript: transcript(0) }, 0, 'loading'],
    ['an agent about to start', { view: view('idle') }, 0, 'loading'],
    ['a first read that failed', { error: 'It did not answer within 30 s.' }, 0, 'failed'],
    ['a read that failed while the agent was starting', { view: view('starting'), error: 'offline' }, 0, 'failed'],
    ['the same with an empty kept window', { view: view('starting'), transcript: transcript(0), error: 'offline' }, 0, 'failed'],
    ['an agent that could not start', { view: view('stopped', { problem }) }, 0, 'problem'],
    ['an agent that failed in an empty chat', { view: view('stopped', { problem }), transcript: transcript(0) }, 0, 'problem'],
    ['a stopped chat that kept nothing', { view: view('stopped') }, 0, 'stopped'],
  ] as const)('%s', (_, state, rows, body) => expect(chatBody(state, rows, false)).toBe(body));

  it('says a chat nobody opened is not running, on a phone that only watches', () => {
    for (const status of ['idle', 'stopped'] as const) expect(chatBody({ view: view(status) }, 0, true)).toBe('not-running');
    expect(chatBody({ view: view('idle'), transcript: transcript(1) }, 1, true)).toBe('messages');
    expect(chatBody({ error: 'offline' }, 0, true)).toBe('failed');
  });
});

/** A host whose answers come when the test lets them, and a screen open on its chat. */
function open(...kept: ChatTabViewer[]) {
  const asked: { answer: (view: ChatTabView) => void; fail: (why: string) => void }[] = [];
  let state: (view: ChatTabView) => void = () => undefined;
  let reconnect: () => void = () => undefined;
  // SAFETY: the viewer reads a chat through these four; the rest are for sending.
  const client = {
    get: () => new Promise<ChatTabView>((resolve, reject) => asked.push({ answer: resolve, fail: why => reject(new Error(why)) })),
    onEvent: () => () => undefined,
    onState: (callback: typeof state) => { state = callback; return () => undefined; },
    onReconnect: (callback: () => void) => { reconnect = callback; return () => undefined; },
  } as unknown as ChatTabClient;
  const viewer = kept[0] ?? new ChatTabViewer(client, 'p');
  if (kept[0]) viewer.rebind(client);
  const close = viewer.subscribe(() => undefined);
  return { viewer, close, asked, say: (next: ChatTabView) => state(next), reconnect: () => reconnect(), get body() { const now = viewer.snapshot(); return chatBody(now, now.transcript?.messages.length ?? 0, false); } };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const full = (count = 3) => view('idle', { transcript: transcript(count) });

describe('opening a chat', () => {
  it('tries again after a first read that failed', async () => {
    const chat = open();
    expect(chat.body).toBe('loading');
    chat.asked[0].fail('It did not answer.');
    await settle();
    expect(chat.body).toBe('failed');
    chat.viewer.setError(undefined);
    void chat.viewer.refresh();
    expect(chat.body).toBe('loading');
    chat.asked[1].answer(full());
    await settle();
    expect(chat.body).toBe('messages');
  });

  it('reads again when the connection comes back, after a read that failed', async () => {
    const chat = open();
    chat.asked[0].fail('The connection dropped.');
    await settle();
    chat.reconnect();
    chat.asked[1].answer(full());
    await settle();
    expect(chat.body).toBe('messages');
  });

  it('shows the messages when the agent finishes starting while the first read is on its way', async () => {
    const chat = open();
    // The read took the tab as it was, still starting; the news that it has started overtakes it.
    chat.say(view('idle'));
    chat.asked[0].answer(view('starting'));
    await settle();
    expect(chat.asked).toHaveLength(2);
    chat.asked[1].answer(full());
    await settle();
    expect(chat.body).toBe('messages');
  });

  it('shows the messages on a new connection to the same computer, whatever the old one answers late', async () => {
    const first = open();
    first.close();
    const again = open(first.viewer);
    again.asked[0].answer(full());
    await settle();
    first.asked[0].answer(full(0));
    await settle();
    expect(again.body).toBe('messages');
  });

  it('shows the kept messages at once when it is closed and opened again', async () => {
    const chat = open();
    chat.asked[0].answer(full());
    await settle();
    chat.close();
    expect(open(chat.viewer).body).toBe('messages');
  });
});
