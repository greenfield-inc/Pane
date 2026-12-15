import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentChatMessage } from '../../../../shared/types/agentChat';
import type { ChatTabClient, ChatTabEvent, ChatTabView } from '../../../../shared/types/chatTab';
import { ChatTabViewer, ChatTabViewerRegistry, DELIVERY_GRACE_MS } from '../../../../shared/chatTabViewer';
import { STREAM_FRAME_MS } from '../../../../shared/constants/streamCadence';

const message = (index: number): AgentChatMessage => ({ id: `m${index}`, role: index % 2 ? 'assistant' : 'user', parts: [{ type: 'text', text: `message ${index}` }] });

interface HostState {
  generation: number;
  revision: number;
  status: ChatTabView['status'];
  promptSuggestion?: string;
  messages: AgentChatMessage[];
}

/** A host conversation with the real chat-tab:get / chat-tab:history semantics. */
function host(count: number) {
  const state: HostState = {
    generation: 1, revision: 0, status: 'idle', messages: Array.from({ length: count }, (_, index) => message(index)),
  };
  const events = new Set<(event: ChatTabEvent) => void>();
  const states = new Set<(view: ChatTabView) => void>();
  const view = (limit = 200): ChatTabView => {
    const shown = Math.min(limit, state.messages.length);
    const snapshot: ChatTabView = {
      panelId: 'p', agent: 'claude', generation: state.generation, status: state.status, canAttachImages: false, controls: [], commands: [], permissions: [], questions: [], queue: [], messageCount: state.messages.length,
      transcript: { panelId: 'p', generation: state.generation, revision: state.revision, start: state.messages.length - shown, messages: structuredClone(state.messages.slice(state.messages.length - shown)) },
    };
    if (state.promptSuggestion !== undefined) snapshot.promptSuggestion = state.promptSuggestion;
    return snapshot;
  };
  const gets: Array<(limit?: number) => Promise<ChatTabView>> = [];
  const get = vi.fn(async (_panelId: string, limit?: number) => { const next = gets.shift(); return next ? next(limit) : view(limit); });
  const unused = async (): Promise<never> => { throw new Error('Not used by the viewer'); };
  const client: ChatTabClient = {
    get,
    history: async (_panelId, before, limit) => {
      const end = Math.max(0, Math.min(before, state.messages.length));
      // The host returns at most 500 messages from one read.
      return structuredClone(state.messages.slice(Math.max(0, end - Math.min(500, limit)), end));
    },
    onEvent: callback => { events.add(callback); return () => events.delete(callback); },
    onState: callback => { states.add(callback); return () => states.delete(callback); },
    send: unused, receipt: unused, unqueue: unused, sendNow: unused, editQueued: unused, clear: unused, stopTask: unused, configure: unused, cancel: unused, permission: unused, answer: unused, restart: unused, signIn: unused,
    conversations: unused, resume: unused, dismissBanner: unused, agents: unused, files: unused,
  };
  /** Emits the host's live view (without transcript, as chat-tab:view does). */
  const emitState = () => {
    const live: ChatTabView = { ...view(0), transcript: undefined };
    states.forEach(callback => callback(live));
    return live;
  };
  /** Appends a message on the host; `deliver: false` loses the event on the way. */
  const append = (deliver = true) => {
    const index = state.messages.length;
    state.messages.push(message(index));
    state.revision++;
    const event: ChatTabEvent = { panelId: 'p', generation: state.generation, revision: state.revision, index, change: { type: 'replace', message: message(index) } };
    if (deliver) events.forEach(callback => callback(event));
    return event;
  };
  const deferGet = () => {
    let release!: () => void;
    // The host takes the snapshot when asked; the reply arrives when released.
    gets.push(limit => { const taken = view(limit); return new Promise(resolve => { release = () => resolve(taken); }); });
    return () => release();
  };
  return { state, client, get, append, deferGet, view, emitState };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const ids = (viewer: ChatTabViewer) => viewer.snapshot().transcript?.messages.map(entry => entry.id) ?? [];

describe('chat tab viewer catch-up (F-4)', () => {
  it('refetches after a gap found while applying events that arrived during the snapshot load', async () => {
    const fake = host(3);
    const release = fake.deferGet();
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    // The snapshot is taken at revision 0; revision 1 is lost and revision 2 arrives while it loads.
    fake.append(false);
    fake.append(true);
    release();
    await settle(); await settle();
    expect(fake.get).toHaveBeenCalledTimes(2);
    expect(viewer.snapshot().transcript?.revision).toBe(2);
    expect(ids(viewer).slice(-2)).toEqual(['m3', 'm4']);
  });
});

describe('chat tab viewer window (F-8)', () => {
  it('keeps a bounded window while paging back through a long chat, and pages forward to follow live again', async () => {
    const fake = host(6000);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    while ((viewer.snapshot().transcript?.start ?? 0) > 0) {
      await viewer.loadEarlier();
      expect(viewer.snapshot().transcript!.messages.length).toBeLessThanOrEqual(700);
    }
    expect(viewer.snapshot().transcript?.start).toBe(0);
    expect(viewer.snapshot().hasNewer).toBe(true);

    // Live messages while scrolled back do not grow the window.
    const before = viewer.snapshot().transcript!.messages.length;
    for (let index = 0; index < 50; index++) fake.append();
    expect(viewer.snapshot().transcript!.messages.length).toBe(before);
    expect(viewer.snapshot().transcript!.revision).toBe(50);

    // Paging forward stays bounded and reaches the newest message, then follows live events again.
    let pages = 0;
    while (viewer.snapshot().hasNewer) {
      await viewer.loadNewer();
      expect(viewer.snapshot().transcript!.messages.length).toBeLessThanOrEqual(700);
      expect(++pages).toBeLessThan(100);
    }
    const transcript = viewer.snapshot().transcript!;
    expect(transcript.start + transcript.messages.length).toBe(6050);
    expect(transcript.messages.map(entry => entry.id)).toEqual(Array.from({ length: transcript.messages.length }, (_, offset) => `m${transcript.start + offset}`));
    fake.append();
    expect(ids(viewer).at(-1)).toBe('m6050');
  });

  it('returns to the newest window on jump to latest', async () => {
    const fake = host(2000);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    for (let page = 0; page < 8; page++) await viewer.loadEarlier();
    expect(viewer.snapshot().hasNewer).toBe(true);
    fake.append();
    await viewer.jumpToLatest();
    expect(viewer.snapshot().hasNewer).toBe(false);
    expect(ids(viewer).at(-1)).toBe('m2000');
  });
});

describe('chat tab viewer delivery', () => {
  afterEach(() => { vi.useRealTimers(); });
  const request = { operationId: 'op', text: 'hello' };
  /** A send whose answer the test decides. */
  const attempt = () => {
    let answer!: (sent: boolean) => void;
    let fail!: (error: Error) => void;
    const promise = new Promise<boolean>((resolve, reject) => { answer = resolve; fail = reject; });
    return { run: () => promise, answer, fail };
  };
  /** What the composer shows: the warning needs a pending send that nothing is confirming. */
  const unconfirmed = (viewer: ChatTabViewer) => !!viewer.snapshot().pendingDelivery && !viewer.snapshot().confirmingDelivery;

  it('does not call a send unconfirmed while its answer is on the way', async () => {
    const viewer = new ChatTabViewer(host(1).client, 'p');
    const seen: boolean[] = [];
    viewer.subscribe(() => { seen.push(unconfirmed(viewer)); });
    const send = attempt();
    const sent = viewer.confirmDelivery(request, async () => {
      const ok = await send.run();
      viewer.setPendingDelivery(undefined);
      return ok;
    });
    expect(viewer.snapshot().pendingDelivery).toEqual(request);
    expect(unconfirmed(viewer)).toBe(false);
    send.answer(true);
    await expect(sent).resolves.toBe(true);
    expect(viewer.snapshot().pendingDelivery).toBeUndefined();
    expect(seen).not.toContain(true);
  });

  it('calls a send unconfirmed once it fails without a receipt', async () => {
    const viewer = new ChatTabViewer(host(1).client, 'p');
    const send = attempt();
    const sent = viewer.confirmDelivery(request, send.run);
    send.fail(new Error('The connection dropped.'));
    await expect(sent).rejects.toThrow('The connection dropped.');
    expect(viewer.snapshot().pendingDelivery).toEqual(request);
    expect(unconfirmed(viewer)).toBe(true);
  });

  it('calls a send unconfirmed when no answer comes within the grace period', async () => {
    vi.useFakeTimers();
    const viewer = new ChatTabViewer(host(1).client, 'p');
    const send = attempt();
    const sent = viewer.confirmDelivery(request, send.run);
    vi.advanceTimersByTime(DELIVERY_GRACE_MS - 1);
    expect(unconfirmed(viewer)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(unconfirmed(viewer)).toBe(true);
    send.answer(false);
    await sent;
  });

  it('keeps the warning up while an unconfirmed send is checked or retried', async () => {
    const viewer = new ChatTabViewer(host(1).client, 'p');
    viewer.setPendingDelivery(request);
    const seen: boolean[] = [];
    viewer.subscribe(() => { seen.push(unconfirmed(viewer)); });
    const check = attempt();
    const checked = viewer.confirmDelivery(request, check.run);
    expect(unconfirmed(viewer)).toBe(true);
    check.answer(false);
    await checked;
    expect(unconfirmed(viewer)).toBe(true);
    expect(seen).not.toContain(false);
  });

  it('lets an older attempt that ends late leave a newer send alone', async () => {
    vi.useFakeTimers();
    const viewer = new ChatTabViewer(host(1).client, 'p');
    const first = attempt();
    const firstSent = viewer.confirmDelivery(request, first.run);
    vi.advanceTimersByTime(DELIVERY_GRACE_MS);
    viewer.setPendingDelivery(undefined);
    const second = attempt();
    const next = { operationId: 'op-2', text: 'again' };
    const secondSent = viewer.confirmDelivery(next, second.run);
    first.answer(false);
    await firstSent;
    expect(viewer.snapshot().pendingDelivery).toEqual(next);
    expect(unconfirmed(viewer)).toBe(false);
    second.answer(true);
    await secondSent;
  });
});

describe('chat tab viewer registry (F-2)', () => {
  it('keeps the draft and the unconfirmed send per saved host and panel across replaced clients, and refreshes against the new one', async () => {
    const registry = new ChatTabViewerRegistry();
    const first = host(3);
    const viewer = registry.forPanel('host-A', 'p', first.client);
    const detach = viewer.subscribe(() => undefined);
    await settle();
    viewer.setDraft('half typed');
    const pending = { operationId: 'op', text: 'sent, response lost' };
    viewer.setPendingDelivery(pending);
    detach();
    const other = registry.forPanel('host-B', 'p', host(1).client);
    expect(other).not.toBe(viewer);
    expect(other.snapshot().draft).toBe('');

    const second = host(5);
    const returned = registry.forPanel('host-A', 'p', second.client);
    expect(returned).toBe(viewer);
    expect(returned.snapshot().draft).toBe('half typed');
    expect(returned.snapshot().pendingDelivery).toEqual(pending);
    returned.subscribe(() => undefined);
    await settle();
    expect(second.get).toHaveBeenCalled();
    expect(ids(returned).at(-1)).toBe('m4');

    // Credential replacement while subscribed: the stream moves to the new client.
    const third = host(7);
    expect(registry.forPanel('host-A', 'p', third.client)).toBe(viewer);
    await settle();
    expect(third.get).toHaveBeenCalled();
    expect(ids(viewer).at(-1)).toBe('m6');
    second.append();
    expect(ids(viewer).at(-1)).toBe('m6');
    third.append();
    expect(ids(viewer).at(-1)).toBe('m7');
    expect(viewer.snapshot().pendingDelivery).toEqual(pending);
  });

  it('ignores a snapshot from the replaced client that lands after rebinding', async () => {
    const registry = new ChatTabViewerRegistry();
    const first = host(3);
    const release = first.deferGet();
    const viewer = registry.forPanel('host-A', 'p', first.client);
    viewer.subscribe(() => undefined);
    const second = host(9);
    registry.forPanel('host-A', 'p', second.client);
    await settle();
    release();
    await settle();
    expect(ids(viewer).at(-1)).toBe('m8');
  });
});

describe('chat tab viewer streaming', () => {
  it('redraws a burst of live events once per stream frame, showing the first at once and losing none', async () => {
    vi.useFakeTimers();
    try {
      const fake = host(1);
      const viewer = new ChatTabViewer(fake.client, 'p');
      let redraws = 0;
      viewer.subscribe(() => { redraws++; });
      await vi.advanceTimersByTimeAsync(1000);
      const before = redraws;
      for (let index = 0; index < 5; index++) fake.append();
      expect(redraws).toBe(before + 1);
      expect(ids(viewer)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5']);
      await vi.advanceTimersByTimeAsync(STREAM_FRAME_MS);
      expect(redraws).toBe(before + 2);
      await vi.advanceTimersByTimeAsync(1000);
      expect(redraws).toBe(before + 2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('chat tab viewer whole conversation', () => {
  it('returns every message of a long chat, from the newest window or while scrolled back, without moving the window', async () => {
    const fake = host(1234);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    const everyId = Array.from({ length: 1234 }, (_, index) => `m${index}`);
    const shown = ids(viewer);
    expect((await viewer.allMessages()).map(entry => entry.id)).toEqual(everyId);
    expect(ids(viewer)).toEqual(shown);

    for (let page = 0; page < 8; page++) await viewer.loadEarlier();
    expect(viewer.snapshot().hasNewer).toBe(true);
    fake.append();
    expect((await viewer.allMessages()).map(entry => entry.id)).toEqual([...everyId, 'm1234']);
  });

  it('rejects instead of returning part of the chat when a page fails', async () => {
    const fake = host(1234);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    fake.client.history = async () => { throw new Error('host went away'); };
    await expect(viewer.allMessages()).rejects.toThrow('host went away');
  });
});

describe('chat tab viewer reopen', () => {
  it('paints a reopened chat’s last messages at once, then refreshes them from the host', async () => {
    const fake = host(3);
    const viewer = new ChatTabViewer(fake.client, 'p');
    const close = viewer.subscribe(() => undefined);
    await settle();
    close();
    fake.append();
    const release = fake.deferGet();
    viewer.subscribe(() => undefined);
    expect(ids(viewer)).toEqual(['m0', 'm1', 'm2']);
    release();
    await settle();
    expect(ids(viewer)).toEqual(['m0', 'm1', 'm2', 'm3']);
  });

  it('keeps the messages of the five chats closed most recently', async () => {
    const fake = host(3);
    const viewers = ['a', 'b', 'c', 'd', 'e', 'f'].map(panel => new ChatTabViewer(fake.client, panel));
    const closers = viewers.map(viewer => viewer.subscribe(() => undefined));
    await settle();
    closers.forEach(close => close());
    expect(viewers.map(viewer => ids(viewer).length)).toEqual([0, 3, 3, 3, 3, 3]);
  });

  it('a closed chat shown again keeps its messages when the chat it replaces closes in the same switch (T-116 PR 6)', async () => {
    const fake = host(3);
    const [shownAgain, ...rest] = ['a', 'b', 'c', 'd', 'e'].map(panel => new ChatTabViewer(fake.client, panel));
    const closers = [shownAgain, ...rest].map(viewer => viewer.subscribe(() => undefined));
    const leaving = new ChatTabViewer(fake.client, 'f');
    const closeLeaving = leaving.subscribe(() => undefined);
    await settle();
    closers.forEach(close => close());
    expect(ids(shownAgain), 'held while closed').toHaveLength(3);

    // The next chat renders (and is primed) before the one it replaces unmounts, then subscribes.
    shownAgain.prime({ ...fake.view(), panelId: 'a' }, performance.now());
    closeLeaving();
    shownAgain.subscribe(() => undefined);

    expect(ids(shownAgain)).toHaveLength(3);
    expect(rest.map(viewer => ids(viewer).length)).toEqual([3, 3, 3, 3]);
  });

  it('chats primed by renders that were thrown away keep their messages for only the newest few (review SF-4)', async () => {
    const fake = host(3);
    const kept = ['k1', 'k2', 'k3', 'k4', 'k5'].map(panel => new ChatTabViewer(fake.client, panel));
    kept.map(viewer => viewer.subscribe(() => undefined)).forEach(close => close());
    await settle();
    const primed = Array.from({ length: 10 }, (_, index) => new ChatTabViewer(fake.client, `x${index}`));
    for (const viewer of primed) viewer.prime({ ...fake.view(), panelId: viewer.panelId }, performance.now());

    expect(primed.map(viewer => ids(viewer).length)).toEqual([0, 0, 0, 0, 0, 0, 0, 3, 3, 3]);
    // The five closed chats are not pushed out by them.
    expect(kept.map(viewer => ids(viewer).length)).toEqual([3, 3, 3, 3, 3]);
  });

  it('a chat that is not kept on close holds nothing once closed, and pushes none of the five out (review suggestion)', async () => {
    const fake = host(3);
    const kept = ['k1', 'k2', 'k3', 'k4', 'k5'].map(panel => new ChatTabViewer(fake.client, panel));
    kept.map(viewer => viewer.subscribe(() => undefined)).forEach(close => close());
    const passing = new ChatTabViewer(fake.client, 'remote');
    passing.setKeepOnClose(false);
    passing.subscribe(() => undefined)();
    await settle();

    expect(ids(passing)).toEqual([]);
    expect(kept.map(viewer => ids(viewer).length)).toEqual([3, 3, 3, 3, 3]);
  });

  it('a read answering an older copy of the same conversation never replaces the newer window shown (review follow-up SF)', async () => {
    const fake = host(3);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    fake.append();
    await settle();
    expect(ids(viewer)).toEqual(['m0', 'm1', 'm2', 'm3']);

    // A held client answers a copy from before the last event.
    const older = fake.view();
    older.transcript = { ...older.transcript!, revision: older.transcript!.revision - 1, messages: older.transcript!.messages.slice(0, 3) };
    fake.get.mockResolvedValueOnce(older);
    await viewer.refresh();
    expect(ids(viewer)).toEqual(['m0', 'm1', 'm2', 'm3']);
  });

  it('a read answering an older copy while events arrive keeps the newer window and reads no more (CI smoke loop)', async () => {
    const fake = host(3);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    fake.append();
    await settle();
    // Every read from now on answers the copy from before the last event (a held copy, or a host that lags).
    const older = fake.view();
    older.transcript = { ...older.transcript!, revision: older.transcript!.revision - 1, messages: older.transcript!.messages.slice(0, 3) };
    fake.get.mockClear();
    fake.get.mockResolvedValue(older);
    const reading = viewer.refresh();
    fake.append();
    await reading;
    await settle();
    await settle();

    expect(ids(viewer)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
    expect(fake.get.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('jump to latest from a scrolled-back window shows the newest window even when the read answers an older copy (review quick check suggestion)', async () => {
    // A 900-message chat whose reads answer a held copy at revision 1000.
    const view = (): ChatTabView => ({
      panelId: 'p', agent: 'claude', generation: 1, status: 'idle', canAttachImages: false, controls: [], commands: [], permissions: [], questions: [], queue: [], messageCount: 900,
      transcript: { panelId: 'p', generation: 1, revision: 1000, start: 700, messages: Array.from({ length: 200 }, (_, index) => message(700 + index)) },
    });
    let onEvent: ((event: ChatTabEvent) => void) | undefined;
    const unused = async (): Promise<never> => { throw new Error('Not used by the viewer'); };
    const client: ChatTabClient = {
      get: async () => view(),
      history: async (_panelId, before, limit) => Array.from({ length: Math.min(limit, before) }, (_, index) => message(before - Math.min(limit, before) + index)),
      onEvent: callback => { onEvent = callback; return () => undefined; },
      onState: () => () => undefined,
      send: unused, receipt: unused, unqueue: unused, sendNow: unused, editQueued: unused, clear: unused, stopTask: unused, configure: unused, cancel: unused, permission: unused, answer: unused, restart: unused, signIn: unused,
      conversations: unused, resume: unused, dismissBanner: unused, agents: unused, files: unused,
    };
    const viewer = new ChatTabViewer(client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    for (let page = 0; page < 6; page++) await viewer.loadEarlier();
    expect(viewer.snapshot().hasNewer).toBe(true);
    // A live event past the scrolled-back window's end moves its revision to 1001.
    onEvent?.({ panelId: 'p', generation: 1, revision: 1001, index: 900, change: { type: 'append', id: 'm900', role: 'assistant', part: { type: 'text', text: 'x' } } });

    await viewer.jumpToLatest();
    const shown = viewer.snapshot().transcript!;
    expect(shown.start + shown.messages.length).toBe(900);
    expect(viewer.snapshot().hasNewer).toBe(false);
  });

  it('counts a chat closed before its first read lands toward the five', async () => {
    const fake = host(3);
    const viewers = ['a', 'b', 'c', 'd', 'e', 'f'].map(panel => new ChatTabViewer(fake.client, panel));
    viewers.map(viewer => viewer.subscribe(() => undefined)).forEach(close => close());
    await settle();
    expect(viewers.map(viewer => ids(viewer).length)).toEqual([0, 3, 3, 3, 3, 3]);
  });

  it('keeps the newest 200 messages of a long chat, and nothing of a chat closed while scrolled back', async () => {
    const fake = host(1000);
    const following = new ChatTabViewer(fake.client, 'p');
    const close = following.subscribe(() => undefined);
    await settle();
    close();
    expect(ids(following)).toHaveLength(200);
    expect(ids(following).at(-1)).toBe('m999');

    const scrolled = new ChatTabViewer(fake.client, 'p');
    const closeScrolled = scrolled.subscribe(() => undefined);
    await settle();
    for (let page = 0; page < 6; page++) await scrolled.loadEarlier();
    expect(scrolled.snapshot().hasNewer).toBe(true);
    closeScrolled();
    expect(ids(scrolled)).toEqual([]);
  });
});

describe('a Session shown by the sidebar cursor (T-87)', () => {
  it('reads without starting the agent while the cursor only shows it', async () => {
    const fake = host(3);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.setStartOnRead(false);
    const off = viewer.subscribe(() => undefined);
    await settle();
    expect(fake.get).toHaveBeenLastCalledWith('p', 200, { start: false });
    off();
  });

  it('paints a window read just now, reads it again only after the paint, and reads an older one at once', async () => {
    const fake = host(3);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.prime(fake.view(), performance.now());
    expect(ids(viewer)).toEqual(['m0', 'm1', 'm2']);
    // A message the agent finished between that read and this subscription: no event will say so.
    fake.append(false);
    const off = viewer.subscribe(() => undefined);
    await settle();
    expect(fake.get).not.toHaveBeenCalled();
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(fake.get).toHaveBeenCalledTimes(1);
    expect(ids(viewer)).toEqual(['m0', 'm1', 'm2', 'm3']);
    off();
    fake.get.mockClear();

    const stale = new ChatTabViewer(fake.client, 'p');
    stale.prime(fake.view(), performance.now() - 60_000);
    const offStale = stale.subscribe(() => undefined);
    await settle();
    expect(fake.get).toHaveBeenCalledTimes(1);
    offStale();
  });
});

it('reads again when the tab finishes starting while a read is on its way', async () => {
  const fake = host(3);
  let say: (view: ChatTabView) => void = () => undefined;
  fake.client.onState = callback => { say = callback; return () => undefined; };
  // The host took this answer while the tab was starting, and the phone or desktop gets it last.
  const { transcript: _, ...starting } = { ...fake.view(), status: 'starting' as const };
  let release!: () => void;
  fake.get.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(starting); }));
  const viewer = new ChatTabViewer(fake.client, 'p');
  viewer.subscribe(() => undefined);
  say(fake.view());
  release();
  await settle();
  await settle();
  expect(viewer.snapshot().view?.status).toBe('idle');
  expect(ids(viewer)).toEqual(['m0', 'm1', 'm2']);
});

describe('a state heard while a read is on its way', () => {
  const permission: ChatTabView['permissions'][number] = { id: 'ask', generation: 1, title: 'Run the migration?', toolCall: { toolCallId: 't', title: 'Run the migration?' }, options: [] };
  function open(count = 3) {
    const fake = host(count);
    let say: (view: ChatTabView) => void = () => undefined;
    let reconnect: () => void = () => undefined;
    fake.client.onState = callback => { say = callback; return () => undefined; };
    fake.client.onReconnect = callback => { reconnect = callback; return () => undefined; };
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    return { fake, viewer, say: (patch: Partial<ChatTabView>) => say({ ...fake.view(), transcript: undefined, ...patch }), reconnect: () => reconnect() };
  }

  it.each<[string, Partial<ChatTabView>]>([
    ['a permission the agent asks for', { status: 'blocked', permissions: [permission] }],
    ['the agent stopping', { status: 'stopped', problem: { code: 'exited', message: 'It stopped.', next: 'Restart it.', action: 'restart' } }],
  ])('keeps %s when the older answer lands last, and its messages still show', async (_, patch) => {
    const { fake, viewer, say, reconnect } = open();
    await settle();
    fake.append();
    const release = fake.deferGet();
    reconnect();
    say(patch);
    release();
    await settle();
    expect(viewer.snapshot().view).toMatchObject(patch);
    expect(ids(viewer)).toEqual(['m0', 'm1', 'm2', 'm3']);
    // The next read counts again.
    await viewer.refresh();
    expect(viewer.snapshot().view).toMatchObject({ status: 'idle', permissions: [] });
  });

  it.each(['answers', 'fails', 'never answers'])('reads afresh when the connection dropped and came back during a read that then %s', async outcome => {
    const { fake, viewer, say, reconnect } = open();
    await settle();
    let finish!: () => void;
    const before = fake.view();
    fake.get.mockImplementationOnce(() => new Promise((resolve, reject) => { finish = () => (outcome === 'fails' ? reject(new Error('dropped')) : resolve(before)); }));
    const running = viewer.refresh();
    say({ status: 'blocked', permissions: [permission] });
    // Said while the connection was down: the phone or desktop hears neither the message nor the new state.
    fake.append(false);
    reconnect();
    await settle();
    const fresh = () => {
      expect(viewer.snapshot()).toMatchObject({ view: { status: 'idle', permissions: [] }, error: undefined });
      expect(ids(viewer)).toEqual(['m0', 'm1', 'm2', 'm3']);
    };
    // At once, without waiting for the old read; what that one says later changes nothing.
    fresh();
    if (outcome === 'never answers') return;
    finish();
    await running;
    fresh();
  });

  it('shows a permission asked for while the chat was closed, when it is reopened during an older read', async () => {
    const fake = host(3);
    const viewer = new ChatTabViewer(fake.client, 'p');
    const release = fake.deferGet();
    const close = viewer.subscribe(() => undefined);
    close();
    // Asked while nobody listens; only a read made after it knows.
    fake.get.mockImplementation(async () => ({ ...fake.view(), status: 'blocked', permissions: [permission] }));
    const deferred = fake.get.mock.results[0];
    viewer.subscribe(() => undefined);
    release();
    await deferred.value;
    await settle();
    await settle();
    expect(viewer.snapshot().view).toMatchObject({ status: 'blocked', permissions: [permission] });
    expect(fake.get).toHaveBeenCalledTimes(2);
  });

  it('opens on what was said while closed, when the connection dropped meanwhile and the older read never answers', async () => {
    const fake = host(3);
    let reconnected: (() => void) | undefined;
    const client = { ...fake.client, onReconnect: (listener: () => void) => { reconnected = listener; return () => { reconnected = undefined; }; } };
    const viewer = new ChatTabViewer(client, 'p');
    const close = viewer.subscribe(() => undefined);
    await settle();
    fake.deferGet();
    void viewer.refresh();
    close();
    // Dropped and back while closed: nobody listens for it.
    expect(reconnected).toBeUndefined();
    fake.append(false);
    fake.get.mockImplementation(async () => ({ ...fake.view(), status: 'blocked', permissions: [permission] }));
    viewer.subscribe(() => undefined);
    await settle();
    expect(viewer.snapshot().view).toMatchObject({ status: 'blocked', permissions: [permission] });
    expect(ids(viewer)).toEqual(['m0', 'm1', 'm2', 'm3']);
  });

  it('keeps the earlier messages the person loaded when the connection returns', async () => {
    const { fake, viewer, reconnect } = open(1000);
    await settle();
    await viewer.loadEarlier();
    expect(viewer.snapshot().transcript).toMatchObject({ start: 700 });
    fake.append(false);
    reconnect();
    await settle();
    expect(viewer.snapshot().transcript).toMatchObject({ start: 700 });
    expect(ids(viewer)).toEqual(Array.from({ length: 301 }, (_, index) => `m${700 + index}`));
  });

  it('shows the newest window when more arrived during the drop than it holds', async () => {
    const { fake, viewer, reconnect } = open(1000);
    await settle();
    await viewer.loadEarlier();
    for (let count = 0; count < 250; count++) fake.append(false);
    reconnect();
    await settle();
    expect(viewer.snapshot().transcript).toMatchObject({ start: 1050 });
    expect(ids(viewer)).toHaveLength(200);
  });
});

describe('chat tab viewer prompt suggestions', () => {
  it('preserves a live opt-out received while a deferred get() with a suggestion is in flight (F-1)', async () => {
    const fake = host(2);
    fake.state.promptSuggestion = 'Run the tests.';
    const release = fake.deferGet();
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    // Opt-out clears the live suggestion on the same generation and messageCount before get() answers.
    fake.state.promptSuggestion = undefined;
    fake.emitState();
    expect(viewer.snapshot().view?.promptSuggestion).toBeUndefined();
    release();
    await settle();
    expect(viewer.snapshot().view?.promptSuggestion).toBeUndefined();
    expect(ids(viewer)).toEqual(['m0', 'm1']);
  });

  it('preserves a live prediction received while a deferred get() without a suggestion is in flight (F-1)', async () => {
    const fake = host(2);
    const release = fake.deferGet();
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    fake.state.promptSuggestion = 'Check the build.';
    fake.emitState();
    expect(viewer.snapshot().view?.promptSuggestion).toBe('Check the build.');
    release();
    await settle();
    expect(viewer.snapshot().view?.promptSuggestion).toBe('Check the build.');
    expect(ids(viewer)).toEqual(['m0', 'm1']);
  });

  it('withholds cached suggestions across detach and closed reads until a fresh host view arrives (F-5)', async () => {
    const fake = host(2);
    fake.state.promptSuggestion = 'Run the tests.';
    const viewer = new ChatTabViewer(fake.client, 'p');
    const detach = viewer.subscribe(() => undefined);
    await settle();
    expect(viewer.snapshot().view?.promptSuggestion).toBe('Run the tests.');
    viewer.setDraft('unsent');
    viewer.dismissPromptSuggestion();

    // Detaching clears the live prediction while preserving draft, transcript, and dismissal state.
    detach();
    expect(viewer.snapshot().view?.promptSuggestion).toBeUndefined();
    expect(viewer.snapshot().draft).toBe('unsent');
    expect(ids(viewer)).toEqual(['m0', 'm1']);
    expect(viewer.snapshot().suggestionDismissed).toBe(true);

    // Host advances while detached; remounting with a delayed get() keeps the suggestion withheld.
    fake.state.status = 'working';
    fake.state.promptSuggestion = undefined;
    const release = fake.deferGet();
    const detachAgain = viewer.subscribe(() => undefined);
    expect(viewer.snapshot().view?.promptSuggestion).toBeUndefined();
    release();
    await settle();
    expect(viewer.snapshot().view?.status).toBe('working');
    expect(viewer.snapshot().view?.promptSuggestion).toBeUndefined();
    detachAgain();

    // A read that completes after the last unsubscribe must not repopulate a cached suggestion.
    fake.state.status = 'idle';
    fake.state.promptSuggestion = 'Stale from closed read';
    const releaseClosed = fake.deferGet();
    const closeImmediately = viewer.subscribe(() => undefined);
    closeImmediately();
    releaseClosed();
    await settle();
    expect(viewer.snapshot().view?.promptSuggestion).toBeUndefined();
  });

  it('keeps Escape dismissal sticky for the rest of the idle turn and resets on a new turn or generation (F-6)', async () => {
    const fake = host(2);
    fake.state.promptSuggestion = 'Run the tests.';
    const viewer = new ChatTabViewer(fake.client, 'p');
    const detach = viewer.subscribe(() => undefined);
    await settle();
    viewer.dismissPromptSuggestion();
    expect(viewer.snapshot().suggestionDismissed).toBe(true);

    // Revising wording on the same idle turn keeps dismissal.
    fake.state.promptSuggestion = 'Run the linter.';
    fake.emitState();
    expect(viewer.snapshot().suggestionDismissed).toBe(true);

    // Temporarily withdrawing (e.g. toggling setting off and back on) keeps dismissal.
    fake.state.promptSuggestion = undefined;
    fake.emitState();
    expect(viewer.snapshot().suggestionDismissed).toBe(true);
    fake.state.promptSuggestion = 'Run the tests.';
    fake.emitState();
    expect(viewer.snapshot().suggestionDismissed).toBe(true);

    // Detach and reopen on the same idle turn keeps dismissal.
    detach();
    const detach2 = viewer.subscribe(() => undefined);
    await settle();
    expect(viewer.snapshot().suggestionDismissed).toBe(true);

    // A subsequent working -> idle turn predicting identical text clears dismissal.
    fake.state.status = 'working';
    fake.state.promptSuggestion = undefined;
    fake.emitState();
    expect(viewer.snapshot().suggestionDismissed).toBe(false);
    fake.state.status = 'idle';
    fake.state.promptSuggestion = 'Run the tests.';
    fake.emitState();
    expect(viewer.snapshot().suggestionDismissed).toBe(false);

    // A new generation also clears dismissal.
    viewer.dismissPromptSuggestion();
    expect(viewer.snapshot().suggestionDismissed).toBe(true);
    fake.state.generation = 2;
    fake.emitState();
    expect(viewer.snapshot().suggestionDismissed).toBe(false);
    detach2();
  });
});

describe('a chat whose run number goes back after Pane restarts', () => {
  /** Run 5, seen live, on a connection that can drop and return. Counts the reads after that, and never answers a runaway. */
  async function atRun5() {
    const fake = host(3);
    fake.state.generation = 5;
    let reconnect: () => void = () => undefined;
    fake.client.onReconnect = callback => { reconnect = callback; return () => undefined; };
    const viewer = new ChatTabViewer(fake.client, 'p');
    const shown: number[] = [];
    viewer.subscribe(() => { const run = viewer.snapshot().view?.generation; if (run !== undefined) shown.push(run); });
    await settle();
    fake.emitState();
    let reads = 0;
    const { get } = fake.client;
    fake.client.get = (...args) => ++reads > 20 ? new Promise(() => undefined) : get(...args);
    return { fake, viewer, shown, reads: () => reads, reconnect: () => reconnect() };
  }

  it.each<[string, ChatTabView['status']]>([
    ['a stopped chat', 'stopped'],
    // Its reads never start the agent, so the chat stays as the host saved it.
    ['any chat on a read-only device', 'idle'],
  ])('reads %s once, and shows what the host says', async (_case, status) => {
    const { fake, viewer, reads, reconnect } = await atRun5();
    Object.assign(fake.state, { generation: 0, revision: 0, status });
    reconnect();
    await settle(); await settle();
    expect(reads()).toBe(1);
    expect(viewer.snapshot().view).toMatchObject({ generation: 0, status });
    expect(viewer.snapshot().transcript?.generation).toBe(0);
    expect(ids(viewer)).toEqual(['m0', 'm1', 'm2']);
  });

  it('never shows the older run when a newer one starts during the read', async () => {
    const { fake, viewer, shown, reads, reconnect } = await atRun5();
    const release = fake.deferGet();
    reconnect();
    fake.state.generation = 6;
    fake.emitState();
    shown.length = 0;
    release();
    await settle(); await settle();
    expect(reads()).toBe(2);
    expect(viewer.snapshot().view?.generation).toBe(6);
    expect(viewer.snapshot().transcript?.generation).toBe(6);
    expect(shown).not.toContain(5);
  });
});

describe('chat tab viewer after its host restarts or clears', () => {
  /** Answers at most `most` reads and leaves later ones unanswered, so a viewer that reads without end fails instead of hanging. */
  const capReads = (fake: ReturnType<typeof host>, most = 10) => {
    const answer = fake.get.getMockImplementation()!;
    fake.get.mockClear();
    fake.get.mockImplementation((panelId, limit) => fake.get.mock.calls.length > most ? new Promise<ChatTabView>(() => undefined) : answer(panelId, limit));
  };
  /** A chat that showed live generation 5, whose host then restarted without starting its agent. */
  const restarted = async () => {
    const fake = host(2);
    const viewer = new ChatTabViewer(fake.client, 'p');
    const close = viewer.subscribe(() => undefined);
    await settle();
    fake.state.generation = 5;
    fake.emitState();
    await settle();
    expect(viewer.snapshot().view?.generation).toBe(5);
    Object.assign(fake.state, { generation: 0, status: 'stopped' });
    capReads(fake);
    return { fake, viewer, close };
  };

  it('shows what a restarted host answers at generation 0 and stops reading', async () => {
    const { fake, viewer } = await restarted();
    await viewer.refresh();
    await settle();
    expect(viewer.snapshot().view).toMatchObject({ generation: 0, status: 'stopped' });
    expect(viewer.snapshot().transcript?.generation).toBe(0);
    expect(fake.get).toHaveBeenCalledTimes(1);
  });

  it('does the same when a read-only device opens the chat again', async () => {
    const { fake, viewer, close } = await restarted();
    close();
    viewer.setStartOnRead(false);
    viewer.subscribe(() => undefined);
    await settle();
    expect(viewer.snapshot().view).toMatchObject({ generation: 0, status: 'stopped' });
    expect(fake.get).toHaveBeenCalledTimes(1);
  });

  it('follows a chat that starts again at a generation lower than the old one', async () => {
    const { fake, viewer } = await restarted();
    await viewer.refresh();
    await settle();
    fake.get.mockClear();
    Object.assign(fake.state, { generation: 3, status: 'idle' });
    fake.emitState();
    await settle();
    fake.append();
    expect(viewer.snapshot().view).toMatchObject({ generation: 3, status: 'idle' });
    expect(ids(viewer)).toEqual(['m0', 'm1', 'm2']);
    expect(fake.get).toHaveBeenCalledTimes(1);
  });

  it('never replaces a newer live conversation with a read from before a restart or clear', async () => {
    const fake = host(3);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    capReads(fake);
    const release = fake.deferGet();
    const reading = viewer.refresh();
    Object.assign(fake.state, { generation: 2, revision: 0, messages: [] });
    fake.emitState();
    const shown: Array<number | undefined> = [];
    viewer.subscribe(() => { shown.push(viewer.snapshot().view?.generation); });
    release();
    await reading;
    await settle();
    expect(shown).not.toContain(1);
    expect(viewer.snapshot().view?.generation).toBe(2);
    expect(ids(viewer)).toEqual([]);
    expect(fake.get).toHaveBeenCalledTimes(2);
  });
});
