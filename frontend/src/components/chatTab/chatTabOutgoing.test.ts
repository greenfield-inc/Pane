import { describe, expect, it } from 'vitest';
import type { AgentChatMessage } from '../../../../shared/types/agentChat';
import type { ChatTabClient, ChatTabEvent, ChatTabQueuedPrompt, ChatTabTranscript, ChatTabView } from '../../../../shared/types/chatTab';
import { ChatTabViewer } from '../../../../shared/chatTabViewer';
import { outgoing, outgoingWorks, queueWithOutgoing, reconcileOutgoing, withOutgoing } from '../../../../shared/chatTabOutgoing';
import { steeredMessageId } from '../../../../shared/chatTabPresentation';

const text = (id: string, role: 'user' | 'assistant', body: string): AgentChatMessage => ({ id, role, parts: [{ type: 'text', text: body }] });
const transcript = (messages: AgentChatMessage[], revision = 1): ChatTabTranscript => ({ panelId: 'p', generation: 1, revision, start: 0, messages });
const view = (patch: Partial<ChatTabView> = {}): ChatTabView => ({
  panelId: 'p', agent: 'claude', generation: 1, status: 'idle', canAttachImages: true, controls: [], commands: [], permissions: [], questions: [], queue: [], messageCount: 1, ...patch,
});
const row = (operationId: string): ChatTabQueuedPrompt => ({ operationId, text: 'queued', queuedAt: '2026-12-10T00:00:00.000Z' });
const earlier = [text('user:a', 'user', 'first'), text('m1', 'assistant', 'reply')];

describe('outgoing message (T-209)', () => {
  it('is shaped as the host will copy it: same ID, its text, then its images', () => {
    const sent = outgoing({ operationId: 'op', text: 'hi', images: [{ mimeType: 'image/png', data: 'AAAA' }] }, { queued: false, typed: 'hi' });
    expect(sent.message).toEqual({ id: 'user:op', role: 'user', parts: [{ type: 'text', text: 'hi' }, { type: 'content', content: { type: 'image', mimeType: 'image/png', data: 'AAAA' } }] });
    expect(sent.imageCount).toBe(1);
  });

  it('draws the bubble at the end of the live window only, until the host copy is in', () => {
    const sent = outgoing({ operationId: 'op', text: 'hi' }, { queued: false, typed: 'hi' });
    expect(withOutgoing(earlier, sent, false).map(message => message.id)).toEqual(['user:a', 'm1', 'user:op']);
    expect(withOutgoing(earlier, sent, true)).toBe(earlier);
    expect(withOutgoing(earlier, { ...sent, copied: true }, false)).toBe(earlier);
    expect(withOutgoing(earlier, { ...sent, queued: true }, false)).toBe(earlier);
  });

  it('lets the host copy replace the bubble, and keeps the chat working until the host says so', () => {
    const sent = outgoing({ operationId: 'op', text: 'hi' }, { queued: false, typed: 'hi' });
    const withCopy = transcript([...earlier, text('user:op', 'user', 'hi')]);
    expect(reconcileOutgoing(sent, transcript(earlier), view())).toBe(sent);
    // The copy is in but the host's view still reads idle: the bubble goes, the working state stays.
    const copied = reconcileOutgoing(sent, withCopy, view());
    expect(copied?.copied).toBe(true);
    expect(outgoingWorks(copied, true)).toBe(true);
    expect(reconcileOutgoing(sent, withCopy, view({ status: 'working' }))).toBeUndefined();
    // A view after the receipt takes over too, even one that reads idle (a turn already over).
    expect(reconcileOutgoing({ ...sent, accepted: true, viewSinceAccepted: true }, withCopy, view())).toBeUndefined();
    // A message Send now delivered into the running turn has the steered ID.
    expect(reconcileOutgoing(sent, transcript([...earlier, text(steeredMessageId('op'), 'user', 'hi')]), view({ status: 'working' }))).toBeUndefined();
  });

  it('never shows the host queue row of a message it draws as a bubble, until the host has really queued it', () => {
    const sent = outgoing({ operationId: 'op', text: 'hi' }, { queued: false, typed: 'hi' });
    // The host lists a message it delivers at once for a moment before it delivers it.
    expect(queueWithOutgoing([row('op')], sent)).toEqual([]);
    expect(reconcileOutgoing(sent, transcript(earlier), view({ queue: [row('op')] }))).toBe(sent);
    // Its answer can overtake the host's next views: taken, and still listed by an idle view, it stays a bubble.
    expect(reconcileOutgoing({ ...sent, accepted: true }, transcript(earlier), view({ queue: [row('op')] }))).toEqual({ ...sent, accepted: true });
    expect(queueWithOutgoing([row('op')], { ...sent, accepted: true })).toEqual([]);
    // Copied, while an idle view still lists it: still no row.
    expect(queueWithOutgoing([row('op'), row('other')], { ...sent, accepted: true, copied: true })).toEqual([row('other')]);
    // Listed by a busy host (the agent got busy first): it is really queued, and the queue's own row shows it.
    expect(reconcileOutgoing(sent, transcript(earlier), view({ status: 'working', queue: [row('op')] }))).toBeUndefined();
  });

  it('shows a message sent while the agent works as a queued row until the host lists it', () => {
    const sent = outgoing({ operationId: 'op', text: 'later' }, { queued: true, typed: 'later' });
    expect(queueWithOutgoing([row('other')], sent).map(item => item.operationId)).toEqual(['other', 'op']);
    expect(queueWithOutgoing([row('other')], outgoing({ operationId: 'op', text: 'now', now: true }, { queued: true, typed: 'now' })).map(item => item.operationId)).toEqual(['op', 'other']);
    expect(outgoingWorks(sent, true)).toBe(false);
    expect(reconcileOutgoing(sent, transcript(earlier), view({ status: 'working', queue: [row('op')] }))).toBeUndefined();
  });
});

/** A host whose views and events the test sends by hand. */
function host(messages: AgentChatMessage[]) {
  const events = new Set<(event: ChatTabEvent) => void>();
  const states = new Set<(view: ChatTabView) => void>();
  let current = view({ transcript: transcript(messages) });
  const unused = async (): Promise<never> => { throw new Error('Not used by the viewer'); };
  const client: ChatTabClient = {
    get: async () => structuredClone(current),
    history: async () => [],
    onEvent: callback => { events.add(callback); return () => events.delete(callback); },
    onState: callback => { states.add(callback); return () => states.delete(callback); },
    send: unused, receipt: unused, unqueue: unused, sendNow: unused, editQueued: unused, clear: unused, stopTask: unused, configure: unused, cancel: unused, permission: unused, answer: unused, restart: unused, signIn: unused,
    conversations: unused, resume: unused, dismissBanner: unused, agents: unused, files: unused,
  };
  return {
    client,
    /** The host's copy of a sent message, as its event. */
    copy: (operationId: string, heard = true) => {
      const index = (current.transcript?.messages.length ?? 0);
      const message = text(`user:${operationId}`, 'user', 'hi');
      const revision = (current.transcript?.revision ?? 0) + 1;
      current = { ...current, transcript: { ...current.transcript!, revision, messages: [...current.transcript!.messages, message] } };
      const event: ChatTabEvent = { panelId: 'p', generation: 1, revision, index, change: { type: 'append', id: message.id, role: 'user', part: message.parts[0] } };
      // Not heard: missed in a disconnect or while the tab was away; only a read finds it.
      if (heard) events.forEach(callback => callback(event));
    },
    state: (patch: Partial<ChatTabView>) => { current = { ...current, ...patch }; states.forEach(callback => callback({ ...current, transcript: undefined })); },
    set: (patch: Partial<ChatTabView>) => { current = { ...current, ...patch }; },
  };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('chat tab viewer outgoing send (T-209)', () => {
  it('draws a send at once, then hands it to the host copy without a second bubble', async () => {
    const fake = host(earlier);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    viewer.setOutgoing(outgoing({ operationId: 'op', text: 'hi' }, { queued: false, typed: 'hi' }));
    const shown = () => withOutgoing(viewer.snapshot().transcript?.messages ?? [], viewer.snapshot().outgoing, viewer.snapshot().hasNewer).map(message => message.id);
    expect(shown()).toEqual(['user:a', 'm1', 'user:op']);
    fake.copy('op');
    expect(shown()).toEqual(['user:a', 'm1', 'user:op']);
    // Still working until the host's view says so.
    expect(outgoingWorks(viewer.snapshot().outgoing, true)).toBe(true);
    fake.state({ status: 'working' });
    expect(viewer.snapshot().outgoing).toBeUndefined();
  });

  it('hands over when the receipt comes before the copy (another machine: the answer can beat the event)', async () => {
    const fake = host(earlier);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    viewer.setOutgoing(outgoing({ operationId: 'op', text: 'hi' }, { queued: false, typed: 'hi' }));
    viewer.acceptOutgoing('op');
    expect(viewer.snapshot().outgoing?.accepted).toBe(true);
    fake.copy('op');
    fake.state({ status: 'working' });
    expect(viewer.snapshot().outgoing).toBeUndefined();
    expect(viewer.snapshot().transcript?.messages.filter(message => message.id === 'user:op')).toHaveLength(1);
  });

  it('lets go once a view comes after the receipt, even an idle one (a turn over at once)', async () => {
    const fake = host(earlier);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    viewer.setOutgoing(outgoing({ operationId: 'op', text: 'hi' }, { queued: false, typed: 'hi' }));
    fake.copy('op');
    viewer.acceptOutgoing('op');
    fake.state({ status: 'idle' });
    expect(viewer.snapshot().outgoing).toBeUndefined();
  });

  it('keeps the bubble, and shows no queue row, while idle views still list the message it took (the host between taking and delivering)', async () => {
    const fake = host(earlier);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    viewer.setOutgoing(outgoing({ operationId: 'op', text: 'hi' }, { queued: false, typed: 'hi' }));
    const queueShown = () => queueWithOutgoing(viewer.snapshot().view?.queue ?? [], viewer.snapshot().outgoing);
    fake.state({ status: 'idle', queue: [row('op')] });
    fake.copy('op');
    viewer.acceptOutgoing('op');
    fake.state({ status: 'idle', queue: [row('op')] });
    expect(viewer.snapshot().outgoing?.copied).toBe(true);
    expect(queueShown()).toEqual([]);
    expect(outgoingWorks(viewer.snapshot().outgoing, false)).toBe(true);
    fake.state({ status: 'working', queue: [] });
    expect(viewer.snapshot().outgoing).toBeUndefined();
    expect(queueShown()).toEqual([]);
  });

  it('stops reading as working when a read after a missed turn finds the copy and an idle host (before the receipt)', async () => {
    const fake = host(earlier);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    viewer.setOutgoing(outgoing({ operationId: 'op', text: 'hi' }, { queued: false, typed: 'hi' }));
    // The copy and the whole turn happen while this screen hears nothing.
    fake.copy('op', false);
    fake.set({ status: 'idle', queue: [] });
    await viewer.refresh();
    expect(viewer.snapshot().outgoing).toBeUndefined();
    expect(viewer.snapshot().transcript?.messages.filter(message => message.id === 'user:op')).toHaveLength(1);
  });

  it('stops reading as working when a read after a missed turn finds the copy and an idle host (after the receipt)', async () => {
    const fake = host(earlier);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    viewer.setOutgoing(outgoing({ operationId: 'op', text: 'hi' }, { queued: false, typed: 'hi' }));
    viewer.acceptOutgoing('op');
    fake.copy('op', false);
    fake.set({ status: 'idle', queue: [] });
    await viewer.refresh();
    expect(viewer.snapshot().outgoing).toBeUndefined();
  });

  it('stops reading as working on an idle view after the copy, when the receipt is late', async () => {
    const fake = host(earlier);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    viewer.setOutgoing(outgoing({ operationId: 'op', text: 'hi' }, { queued: false, typed: 'hi' }));
    fake.copy('op');
    // The working views were missed; the turn's end arrives before the receipt.
    fake.state({ status: 'idle', queue: [] });
    expect(viewer.snapshot().outgoing).toBeUndefined();
    viewer.acceptOutgoing('op');
    expect(viewer.snapshot().outgoing).toBeUndefined();
  });

  it('keeps reading as working on a read whose idle view still lists the message, or that has no copy yet', async () => {
    const fake = host(earlier);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    viewer.setOutgoing(outgoing({ operationId: 'op', text: 'hi' }, { queued: false, typed: 'hi' }));
    fake.set({ status: 'idle', queue: [row('op')] });
    await viewer.refresh();
    expect(viewer.snapshot().outgoing).toBeDefined();
    fake.copy('op', false);
    await viewer.refresh();
    expect(viewer.snapshot().outgoing?.copied).toBe(true);
    viewer.acceptOutgoing('op');
    expect(outgoingWorks(viewer.snapshot().outgoing, false)).toBe(true);
  });

  it('lets a taken send go when a later read of the host has no copy of it (removed, or cleared)', async () => {
    const fake = host(earlier);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    viewer.setOutgoing(outgoing({ operationId: 'op', text: 'hi' }, { queued: true, typed: 'hi' }));
    // A read that began before the receipt says nothing about the send.
    const before = viewer.refresh();
    viewer.acceptOutgoing('op');
    await before;
    expect(viewer.snapshot().outgoing).toBeDefined();
    await viewer.refresh();
    expect(viewer.snapshot().outgoing).toBeUndefined();
  });

  it('stops drawing a send the host refused', async () => {
    const fake = host(earlier);
    const viewer = new ChatTabViewer(fake.client, 'p');
    viewer.subscribe(() => undefined);
    await settle();
    viewer.setOutgoing(outgoing({ operationId: 'op', text: 'hi' }, { queued: false, typed: 'hi' }));
    viewer.setOutgoing(undefined);
    expect(viewer.snapshot().outgoing).toBeUndefined();
  });
});
