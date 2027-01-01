import { afterEach, expect, it, vi } from 'vitest';

import { createFetchEventStreamTransport, RemoteDaemonClient, type RemoteDaemonConnectionState } from '@shared/remoteClient';
import type { RemoteFetch } from '@shared/remoteClient/remoteDaemonClient';
import type { ChatTabView } from '@shared/types/chatTab';

import { chatTabClient } from './chatTabClient';


const view: ChatTabView = {
  panelId: 'panel', agent: 'opencode', generation: 1, status: 'idle', canAttachImages: false, controls: [], commands: [], permissions: [], questions: [], queue: [], messageCount: 0,
  transcript: { panelId: 'panel', generation: 1, revision: 0, start: 0, messages: [] },
};

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it('applies chat views from both channels and drops one it cannot decode without breaking the stream', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  let emit: (event: unknown) => void = () => undefined;
  // SAFETY: chatTabClient's onState only calls onEvent; the other members are never read here.
  const client = { onEvent: (listener: (event: unknown) => void) => { emit = listener; return () => undefined; } } as unknown as RemoteDaemonClient;
  const received: ChatTabView[] = [];
  chatTabClient(client).onState(next => received.push(next));

  const event = (channel: string, payload: unknown) => ({ type: 'daemon-event', payload: { channel, args: [payload], timestamp: '2026-11-12T00:00:00.000Z' } });
  expect(() => emit(event('chat-tab:view', { panelId: 'panel', agent: 'opencode' }))).not.toThrow();
  emit(event('chat-tab:state', view));
  emit(event('chat-tab:view', view));

  // A host from before chat-tab:view sends only chat-tab:state; a newer one sends both for older agents.
  expect(received).toEqual([view, view]);
  expect(warn).toHaveBeenCalledTimes(1);
});

it('reads a chat again when the connection returns, not on every heartbeat', () => {
  const state = (status: RemoteDaemonConnectionState['status'], lastSeenAt: string | null = null) => ({ status, lastSeenAt });
  let current = state('connected');
  let report: (next: typeof current) => void = () => undefined;
  // SAFETY: chatTabClient's onReconnect only calls getState and onStatus, and reads only the status.
  const client = { getState: () => current, onStatus: (listener: typeof report) => { report = next => { current = next; listener(next); }; listener(current); return () => undefined; } } as unknown as RemoteDaemonClient;
  const reconnected = vi.fn();
  chatTabClient(client).onReconnect?.(reconnected);
  for (const at of ['00:05', '00:10', '00:15']) report(state('connected', at));
  expect(reconnected).not.toHaveBeenCalled();
  for (const status of ['reconnecting', 'restoring', 'connected', 'connected'] as const) report(state(status));
  expect(reconnected).toHaveBeenCalledTimes(1);
});

it('stops resending a message that is taken back, and sends its replacement once the computer answers', async () => {
  vi.useFakeTimers();
  let away = true;
  const arrived: string[] = [];
  let tries = 0;
  const answer: RemoteFetch = async (url, init) => {
    if (new URL(url).pathname === '/events') {
      return new Response(new ReadableStream<Uint8Array>({ start: stream => stream.enqueue(new TextEncoder().encode('event: ready\ndata: {"deduplicatesRequestIds":true}\n\n')) }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (new URL(url).pathname !== '/invoke') return Response.json({ ok: true });
    tries += 1;
    if (away) throw new TypeError('Network request failed');
    const { operationId } = JSON.parse(String(init?.body)).args[1];
    arrived.push(operationId);
    return Response.json({ ok: true, result: { operationId, generation: 1, fingerprint: 'f', state: 'accepted' } });
  };
  const client = new RemoteDaemonClient({ profile: { id: 'mac', label: 'Mac', baseUrl: 'https://mac.test', token: 't', transport: 'http+sse' }, transport: createFetchEventStreamTransport(answer), fetch: answer, runtimeId: () => 'phone', clientLabel: 'Phone' });
  void client.connect();
  await vi.advanceTimersByTimeAsync(100);
  const chat = chatTabClient(client);
  const original = expect(chat.send('chat', { operationId: 'first', text: 'delete it' })).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(1000);
  expect(tries).toBeGreaterThan(0);
  chat.withdraw!('first');
  await original;
  away = false;
  await chat.send('chat', { operationId: 'second', text: 'keep it' });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(arrived).toEqual(['second']);
  client.disconnect();
});
