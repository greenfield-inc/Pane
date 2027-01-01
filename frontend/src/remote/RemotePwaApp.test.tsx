// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RemotePaneConnectionProfile } from '../../../shared/types/remoteDaemon';
import type { Session } from '../types/session';
import { ThemeProvider } from '../contexts/ThemeContext';
import { RemotePwaApp } from './RemotePwaApp';
import { saveRemoteProfiles } from './runtime/remoteProfileStorage';
import { useRemoteSessionStore } from './stores/remoteSessionStore';

const LIST = 'sessions:get-all-with-projects';
const PROFILE: RemotePaneConnectionProfile = { id: 'pc', label: 'Studio', baseUrl: 'https://pc.example', token: 'token', transport: 'http+sse' };
const pane = (id: string, more: Partial<Session> = {}): Session => ({
  id, name: id, worktreePath: `/w/${id}`, prompt: '', status: 'stopped', createdAt: '2026-01-01T00:00:00Z', output: [], jsonMessages: [], ...more,
});
type Answer = { success: true; data: object } | { success: false; error: string };
const projects = (...sessions: Session[]): Answer => ({ success: true, data: [{ id: 1, name: 'Shop', path: '/shop', sessions }] });

/** The computer as the page reaches it: `/invoke` answers a command, `/events` streams what it sends. */
let asked: string[];
let answer: (channel: string) => Answer | Promise<Answer>;
let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
const respond = async (url: string, init?: RequestInit): Promise<Response> => {
  const { pathname } = new URL(url);
  if (pathname === '/health') return Response.json({ ok: true });
  if (pathname === '/events') {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller;
        controller.enqueue(new TextEncoder().encode('event: ready\ndata: {}\n\n'));
        init?.signal?.addEventListener('abort', () => { if (stream === controller) stream = undefined; controller.error(new DOMException('Aborted', 'AbortError')); });
      },
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  }
  const { channel } = JSON.parse(String(init?.body));
  asked.push(channel);
  return Response.json({ ok: true, result: await answer(channel) });
};
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const push = async (event: string, data: { timestamp: string; channel?: string; args?: object[] }) => {
  stream?.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  await settle();
};
const NOW = '2026-01-01T00:00:00Z';
const send = (channel: string, ...args: object[]) => push('daemon-event', { channel, args, timestamp: NOW });
const reads = () => asked.filter(channel => channel === LIST).length;
const listed = () => useRemoteSessionStore.getState().projects.flatMap(project => project.sessions ?? []).map(session => session.name);

// The app's diagram renderer sets it on the window when it loads.
afterAll(() => { Reflect.deleteProperty(globalThis, 'fastdom'); });

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // The page reads its events with fetch where there is no EventSource.
  vi.stubGlobal('EventSource', undefined);
  vi.stubGlobal('fetch', respond);
  vi.stubGlobal('electronAPI', undefined);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  asked = [];
  answer = channel => {
    if (channel === LIST) return projects(pane('checkout'));
    if (channel === 'orchestration-sessions:list') return { success: true, data: { sessions: [], total: 0 } };
    return { success: false, error: `${channel} is not part of this test` };
  };
  await saveRemoteProfiles([PROFILE]);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(<ThemeProvider><RemotePwaApp /></ThemeProvider>));
  await settle();
  await settle();
  expect(listed()).toEqual(['checkout']);
  expect(container.textContent).toContain('Studio');
  asked = [];
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  useRemoteSessionStore.getState().reset(null);
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(['session:created', 'session:deleted', 'sessions:loaded', 'project:updated', 'project:list-changed'])('reads the list again on %s', async channel => {
  await send(channel, { id: 'new' });
  expect(reads()).toBe(1);
});

it.each(['session:output', 'session:output-available', 'session:files-changed', 'session-log', 'git-status-updated'])('does not read the list on %s', async channel => {
  await send(channel, { sessionId: 'checkout' });
  expect(reads()).toBe(0);
});

it('shows a change to a listed Pane without reading the list', async () => {
  await send('session:updated', pane('checkout', { name: 'renamed' }));
  expect(listed()).toEqual(['renamed']);
  expect(reads()).toBe(0);
});

it('reads the list for a Pane it does not have yet or one just archived, never for a hidden or repository one', async () => {
  await send('session:updated', pane('internal', { isHidden: true }));
  await send('session:updated', pane('repository', { isMainRepo: true }));
  expect(reads()).toBe(0);
  await send('session:updated', pane('elsewhere'));
  expect(reads()).toBe(1);
  await send('session:updated', pane('checkout', { archived: true }));
  expect(reads()).toBe(2);
});

it('reads once more after changes that arrive during a read, and shows that answer', async () => {
  const answers: Array<(value: Answer) => void> = [];
  const other = answer;
  answer = channel => channel === LIST ? new Promise(resolve => { answers.push(resolve); }) : other(channel);
  await send('session:created', { id: 'one' });
  for (let index = 0; index < 5; index++) await send('session:created', { id: `more-${index}` });
  expect(reads()).toBe(1);
  answers[0](projects(pane('checkout'), pane('one')));
  await settle();
  expect(reads()).toBe(2);
  answers[1](projects(pane('checkout'), pane('one'), pane('more')));
  await settle();
  expect(listed()).toEqual(['checkout', 'one', 'more']);
  expect(reads()).toBe(2);
});

it('draws only the last-seen text when the computer reports it is still there', async () => {
  // The app looks its open Session up in this list each time it draws.
  const find = vi.fn(() => undefined);
  act(() => useRemoteSessionStore.setState({ orchestrationSessions: Object.assign([], { find }) }));
  await push('heartbeat', { timestamp: '2026-01-01T00:59:00Z' });
  const seen = container.textContent;
  find.mockClear();
  for (let minute = 1; minute <= 5; minute++) await push('heartbeat', { timestamp: `2026-01-01T01:0${minute}:00Z` });
  expect(find).not.toHaveBeenCalled();
  expect(container.textContent).not.toBe(seen);

  // A lost connection does draw the app.
  stream?.close();
  await settle();
  expect(find).toHaveBeenCalled();
  expect(container.textContent).not.toContain('Connected');
});
