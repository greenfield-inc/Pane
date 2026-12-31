import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mirrorSession = vi.fn();
const machineRead = vi.fn();
const chatListeners: Array<(event: { machineId: string; channel: string; payload: unknown }) => void> = [];

const msg = (index: number) => ({ id: `m${index}`, role: 'user', parts: [{ type: 'text', text: `t${index}` }] });
const snap = (sessionId: string, panelId: string, revision: number, count: number) => ({
  sessionId, revision, session: { id: sessionId, name: sessionId }, tabs: [], layout: null,
  chat: { panelId, agent: 'claude', generation: 1, status: 'working', permissions: [], questions: [], queue: [], messageCount: count, controls: [], commands: [], canAttachImages: false,
    transcript: { panelId, generation: 1, revision, start: 0, messages: Array.from({ length: count }, (_, index) => msg(index)) } },
});
const listing = (sessions: Record<string, number>) => ({ build: { state: { machineId: 'build', sync: 'live' as const, lastSeenAt: null, sessionCount: Object.keys(sessions).length }, sessions } });
type HostChat = ReturnType<typeof snap>['chat'];
/** Chat `rp` in conversation run `generation`, as a host read answers it. */
const chatAt = (generation: number, count: number, revision = 5) => {
  const { chat } = snap('b', 'rp', revision, count);
  return { ...chat, generation, transcript: { ...chat.transcript, generation } };
};
const peekAnswer = (chat: HostChat) => ({ success: true, data: { view: null, panels: [], layout: null, chat } });
/** The host's live view of chat `rp`, which carries no messages. */
const hearView = (chat: HostChat) => chatListeners.forEach(listener => listener({ machineId: 'build', channel: 'chat-tab:view', payload: { ...chat, transcript: undefined } }));
/** The host's live event for message `index` of chat `rp`, at `revision`. */
const event = (index: number, revision: number) => ({ machineId: 'build', channel: 'chat-tab:event', payload: { panelId: 'rp', generation: 1, revision, index, change: { type: 'append', id: `m${index}`, role: 'assistant', part: { type: 'text', text: 'x' } } } });
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  chatListeners.length = 0;
  // The host answers each read, with nothing beyond the mirror's copy.
  machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: { success: true, data: { view: null, panels: [], layout: null } } }));
  vi.stubGlobal('window', { addEventListener: vi.fn(), electronAPI: {
    machineMirror: { list: vi.fn(async () => []), session: mirrorSession, onChanged: vi.fn(() => () => undefined), followChat: vi.fn(),
      onChatEvent: vi.fn((callback: (typeof chatListeners)[number]) => { chatListeners.push(callback); return () => { chatListeners.splice(chatListeners.indexOf(callback), 1); }; }) },
    machines: { read: machineRead },
  } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Machine `build` online and mirroring Session `b` (chat `rp`) at `revision` with `count` messages, shown, the cursor resting on it, and a viewer on its chat. */
async function shown(revision: number, count: number, settleMs = 2500) {
  const { useMachineMirrorStore } = await import('./machineMirrorStore');
  const { useAllMachinesStore } = await import('./allMachinesStore');
  const remote = await import('./remoteSessionView');
  const { ChatTabViewer } = await import('../../../shared/chatTabViewer');
  useAllMachinesStore.setState({ machines: [{ id: 'build', label: 'Build', kind: 'remote', status: 'online', offlineSince: null, mine: true }] });
  useMachineMirrorStore.setState({ listings: listing({ b: revision }) });
  mirrorSession.mockResolvedValue(snap('b', 'rp', revision, count));
  remote.showRemoteSession({ machineId: 'build', sessionId: 'b' });
  await tick();
  remote.showFullRemoteChat('build', 'rp', true);
  const viewer = new ChatTabViewer(remote.remoteChatClient('build', 'Build'), 'rp');
  viewer.subscribe(() => undefined);
  await tick();
  // The rest's own read (the 200-message fill) is not what these tests count.
  await tick(settleMs);
  machineRead.mockClear();
  const mirrorTo = async (next: number, nextCount: number) => {
    mirrorSession.mockResolvedValue(snap('b', 'rp', next, nextCount));
    useMachineMirrorStore.setState({ listings: listing({ b: next }) });
    await tick(20);
  };
  return { remote, viewer, mirrorTo, useMachineMirrorStore };
}

describe('a shown remote chat stays current (T-116 PR 6)', () => {
  it('after a gap the shown chat reads the host once, and takes the mirror\'s newer copy when it arrives (review SF-1)', async () => {
    const { remote, viewer, mirrorTo } = await shown(5, 3);
    expect(viewer.snapshot().transcript?.revision).toBe(5);

    // The host is ahead of the mirror: its next event is revision 7, a gap the held copy can't close.
    chatListeners.forEach(listener => listener(event(3, 7)));
    await tick();
    expect(machineRead).toHaveBeenCalledTimes(1);
    expect(machineRead).toHaveBeenCalledWith('build', 'orchestration-sessions:peek', [{ sessionId: 'b' }, { chatTabs: true, chatAgents: true, computerTabs: true }]);

    // The mirror catches up to revision 8 (4 messages); no further event comes (the turn ended).
    await mirrorTo(8, 4);
    expect(remote.cachedRemoteSession('build', 'b')?.snapshot?.revision).toBe(8);
    expect(viewer.snapshot().transcript?.revision).toBe(8);
    expect(viewer.snapshot().transcript?.messages).toHaveLength(4);
  });

  it("the host's first message after the cursor rests shows at once, even when it starts a new conversation run (QA F-1)", async () => {
    // The rest's own read landed 1.35 s ago; the chat's agent wasn't running on the host.
    const { viewer } = await shown(5, 3, 1350);
    const fresh = { panelId: 'rp', generation: 2, revision: 2, start: 0, messages: [msg(0), msg(1)] };
    machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: { success: true, data: { view: null, panels: [], layout: null, chat: { ...snap('b', 'rp', 2, 2).chat, generation: 2, transcript: fresh } } } }));

    // A message on the host starts its agent: a new generation, then its events.
    chatListeners.forEach(listener => listener({ machineId: 'build', channel: 'chat-tab:view', payload: { ...snap('b', 'rp', 2, 2).chat, generation: 2, transcript: undefined } }));
    chatListeners.forEach(listener => listener({ machineId: 'build', channel: 'chat-tab:event', payload: { panelId: 'rp', generation: 2, revision: 2, index: 1, change: { type: 'append', id: 'm1', role: 'assistant', part: { type: 'text', text: 'x' } } } }));
    await tick(50);

    expect(machineRead).toHaveBeenCalledTimes(1);
    expect(viewer.snapshot().transcript?.generation).toBe(2);
    expect(viewer.snapshot().transcript?.messages.map(message => message.id)).toEqual(['m0', 'm1']);
  });

  it('a host read begun before a clear never replaces the new conversation its live view showed', async () => {
    const chatAt = (generation: number, count: number) => {
      const { chat } = snap('b', 'rp', 5, count);
      return { ...chat, generation, transcript: { ...chat.transcript, generation } };
    };
    let hostChat = chatAt(1, 3);
    // The host answers with what it had when asked, 300 ms later.
    machineRead.mockImplementation((machineId: string) => {
      const chat = hostChat;
      return new Promise(resolve => setTimeout(() => resolve({ machineId, data: { success: true, data: { view: null, panels: [], layout: null, chat } } }), 300));
    });
    // The cursor has rested 200 ms, so the host's read is under way when the chat is cleared there.
    const { viewer } = await shown(5, 3, 200);
    hostChat = chatAt(2, 0);
    chatListeners.forEach(listener => listener({ machineId: 'build', channel: 'chat-tab:view', payload: { ...hostChat, transcript: undefined } }));
    await tick(2000);

    expect(viewer.snapshot().view?.generation).toBe(2);
    expect(viewer.snapshot().transcript).toMatchObject({ generation: 2, messages: [] });
    expect(machineRead).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['answers the old conversation', () => peekAnswer(chatAt(1, 3))],
    ['fails', () => ({ success: false, error: 'nope' })],
  ])('a clear during a read that a gap started never brings the old conversation back when that read %s', async (_case, first) => {
    const { viewer } = await shown(5, 3);
    const answers = [first(), peekAnswer(chatAt(2, 0, 0))];
    machineRead.mockImplementation((machineId: string) => {
      const data = answers.shift();
      return new Promise(resolve => setTimeout(() => resolve({ machineId, data }), 300));
    });
    chatListeners.forEach(listener => listener(event(5, 9)));
    await tick(100);
    const seen: Array<number | undefined> = [];
    hearView({ ...chatAt(2, 0), status: 'idle' });
    viewer.subscribe(() => { seen.push(viewer.snapshot().view?.generation); });
    await tick(5000);

    expect(seen).not.toContain(1);
    expect(viewer.snapshot().view?.generation).toBe(2);
    expect(viewer.snapshot().transcript).toMatchObject({ generation: 2, messages: [] });
    expect(machineRead).toHaveBeenCalledTimes(2);
  });

  it('a clear whose host read fails keeps the new conversation, and follows it from its first message', async () => {
    const { viewer, remote, useMachineMirrorStore } = await shown(5, 3);
    machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: { success: false, error: 'nope' } }));
    hearView({ ...chatAt(2, 0), status: 'idle' });
    await tick(2000);
    expect(viewer.snapshot().view).toMatchObject({ generation: 2, status: 'idle' });
    expect(viewer.snapshot().transcript).toMatchObject({ generation: 2, messages: [] });
    expect(machineRead).toHaveBeenCalledTimes(1);

    const first = event(0, 1);
    chatListeners.forEach(listener => listener({ ...first, payload: { ...first.payload, generation: 2 } }));
    await tick(50);
    expect(viewer.snapshot().transcript?.messages.map(message => message.id)).toEqual(['m0']);
    expect(machineRead).toHaveBeenCalledTimes(1);

    // The mirror's copy of the new conversation wins over an older host read, though its revisions start again.
    remote.useRemoteSessionView.setState(state => {
      const key = remote.remoteSessionKey('build', 'b');
      // SAFETY: the store reads only the chat of a held read; this fixture has it.
      return { entries: { ...state.entries, [key]: { ...state.entries[key], read: peekAnswer(chatAt(1, 3, 9)).data as never } } };
    });
    mirrorSession.mockResolvedValue({ ...snap('b', 'rp', 12, 1), chat: chatAt(2, 1, 1) });
    useMachineMirrorStore.setState({ listings: listing({ b: 12 }) });
    await tick(50);
    expect(remote.heldRemoteChat(remote.cachedRemoteSession('build', 'b'))?.generation).toBe(2);
  });

  it.each(['the cursor left the Session', 'its machine went offline'])('a read due after the one under way never starts once %s', async why => {
    machineRead.mockImplementation((machineId: string) => new Promise(resolve => setTimeout(() => resolve({ machineId, data: peekAnswer(chatAt(1, 3)) }), 300)));
    // The cursor has rested 200 ms, so the host's read is under way when the chat is cleared there.
    const { remote } = await shown(5, 3, 200);
    hearView({ ...chatAt(2, 0), status: 'idle' });
    if (why.startsWith('the cursor')) {
      remote.clearRemoteSession();
    } else {
      const { useAllMachinesStore } = await import('./allMachinesStore');
      useAllMachinesStore.setState(state => ({ machines: state.machines.map(machine => ({ ...machine, status: 'offline' as const })) }));
    }
    await tick(5000);
    expect(machineRead).not.toHaveBeenCalled();
  });

  // Runs and snapshot revisions are the host's clock, in ms, as a real host numbers them.
  const RUN = 1_700_000_000_000;

  /** Chat `rp` heard live and idle in run RUN; with `read`, a host read of it is held too. */
  async function runningThere(read: boolean) {
    const view = await shown(5, 3);
    if (read) machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: peekAnswer({ ...chatAt(RUN, 3, 9), status: 'idle' }) }));
    else machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: { success: false, error: 'nope' } }));
    hearView({ ...chatAt(RUN, 3), status: 'idle' });
    await tick(2000);
    expect(view.viewer.snapshot().view).toMatchObject({ generation: RUN, status: 'idle' });
    machineRead.mockClear();
    const mirrorSends = async (revision: number, chat: HostChat) => {
      mirrorSession.mockResolvedValue({ ...snap('b', 'rp', revision, 0), chat });
      view.useMachineMirrorStore.setState({ listings: listing({ b: revision }) });
      await tick(2000);
    };
    return { ...view, mirrorSends };
  }
  const stopped = (count: number) => ({ ...chatAt(0, count, 4), status: 'stopped', problem: { code: 'exited', message: 'The agent exited with code 3.', next: 'Press Restart.' } });

  it.each([['with', true], ['without', false]])('shows a chat that stopped when its host restarted, %s a host read held', async (_case, read) => {
    const { viewer, mirrorSends } = await runningThere(read);
    await mirrorSends(RUN + 60_000, stopped(3));
    expect(viewer.snapshot().view).toMatchObject({ generation: 0, status: 'stopped', problem: { code: 'exited' } });
    expect(viewer.snapshot().transcript).toMatchObject({ generation: 0 });
    expect(machineRead).not.toHaveBeenCalled();

    // Started again there: a higher run, followed as any new one.
    machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: peekAnswer({ ...chatAt(RUN + 90_000, 4), status: 'idle' }) }));
    hearView({ ...chatAt(RUN + 90_000, 4), status: 'idle' });
    await tick(2000);
    expect(viewer.snapshot().view).toMatchObject({ generation: RUN + 90_000, status: 'idle' });
    expect(viewer.snapshot().transcript?.messages).toHaveLength(4);
    expect(machineRead).toHaveBeenCalledTimes(1);
  });

  it("shows the stopped state when the restarted host can't read the chat's messages, keeping the ones held", async () => {
    const { viewer, mirrorSends } = await runningThere(true);
    // The mirror keeps the messages it had of the old run (`transcriptUnknown`).
    await mirrorSends(RUN + 60_000, { ...stopped(3), transcript: chatAt(RUN, 3, 9).transcript });
    expect(viewer.snapshot().view).toMatchObject({ generation: 0, status: 'stopped' });
    expect(viewer.snapshot().transcript?.messages).toHaveLength(3);
  });

  it.each([['with', true], ['without', false]])('a late copy from before the chat ran never replaces the run heard live, %s a host read held', async (_case, read) => {
    const { viewer, mirrorSends } = await runningThere(read);
    await mirrorSends(RUN - 1, stopped(2));
    expect(viewer.snapshot().view).toMatchObject({ generation: RUN, status: 'idle' });
    expect(viewer.snapshot().transcript?.messages).toHaveLength(3);
  });

  /** A live message of run `generation`: message `index`, at `revision`. */
  const hearMessage = (generation: number, index: number, revision = index + 1) => chatListeners.forEach(listener => {
    const sent = event(index, revision);
    listener({ ...sent, payload: { ...sent.payload, generation } });
  });
  const failAfter = (ms: number) => machineRead.mockImplementation((machineId: string) => new Promise(resolve => setTimeout(() => resolve({ machineId, data: { success: false, error: 'nope' } }), ms)));
  type Viewer = Awaited<ReturnType<typeof shown>>['viewer'];
  const held = (viewer: Viewer) => ({ run: viewer.snapshot().transcript?.generation, messages: viewer.snapshot().transcript?.messages.map(message => message.id) });

  it.each(['a missed event', 'a refresh'])('keeps the new conversation once it has messages, when %s finds only the old copy', async trigger => {
    const { viewer } = await shown(5, 3);
    failAfter(20);
    hearView({ ...chatAt(2, 0), status: 'idle' });
    await tick(500);
    hearMessage(2, 0);
    hearMessage(2, 1);
    await tick(50);
    expect(held(viewer)).toEqual({ run: 2, messages: ['m0', 'm1'] });
    if (trigger === 'a refresh') void viewer.refresh();
    else hearMessage(2, 3);
    await tick(500);
    expect(held(viewer)).toEqual({ run: 2, messages: ['m0', 'm1'] });
  });

  it('shows the new conversation when its first message comes while the first read is failing', async () => {
    const { viewer } = await shown(5, 3);
    failAfter(300);
    hearView({ ...chatAt(2, 0), status: 'idle' });
    await tick(100);
    hearMessage(2, 0);
    await tick(2000);
    expect(held(viewer)).toEqual({ run: 2, messages: ['m0'] });
    hearMessage(2, 1);
    await tick(2000);
    expect(held(viewer)).toEqual({ run: 2, messages: ['m0', 'm1'] });
    expect(machineRead).toHaveBeenCalledTimes(1);
  });

  it("never shows messages from before a clear in a run after the cleared one, or after a restart that can't read them", async () => {
    const { viewer, useMachineMirrorStore } = await shown(5, 3);
    failAfter(20);
    hearView({ ...chatAt(2, 0), status: 'idle' });
    await tick(500);
    hearMessage(2, 0);
    // The agent is started again there, in the same conversation.
    hearView({ ...chatAt(3, 1), status: 'idle' });
    await tick(500);
    expect(viewer.snapshot().view?.generation).toBe(3);
    expect(held(viewer)).toEqual({ run: 2, messages: ['m0'] });

    // The host restarts and can't read the chat: the mirror keeps the messages it had, from before the clear.
    mirrorSession.mockResolvedValue({ ...snap('b', 'rp', 12, 3), transcriptUnknown: true, chat: { ...chatAt(0, 3), status: 'stopped', transcript: chatAt(1, 3).transcript } });
    useMachineMirrorStore.setState({ listings: listing({ b: 12 }) });
    await tick(500);
    expect(viewer.snapshot().view).toMatchObject({ generation: 0, status: 'stopped' });
    expect(held(viewer)).toEqual({ run: 2, messages: ['m0'] });
  });

  /** The mirror's copy changes to `chat`, as of host revision `revision`. */
  const mirrorSends = async (store: Awaited<ReturnType<typeof shown>>['useMachineMirrorStore'], revision: number, chat: HostChat, transcriptUnknown?: true) => {
    mirrorSession.mockResolvedValue({ ...snap('b', 'rp', revision, 0), chat, transcriptUnknown });
    store.setState({ listings: listing({ b: revision }) });
    await tick(500);
  };
  /** A chat in run `generation` whose agent hasn't loaded it yet: it shows the window its host saved, which is numbered run 0. */
  const savedWindow = (generation: number, count: number, status: string) => ({ ...chatAt(generation, count), status, transcript: chatAt(0, count).transcript });

  it.each(['online', 'offline'])('a chat starting after a restart shows the new conversation its host saved, not an empty chat (%s)', async link => {
    const { remote, viewer, useMachineMirrorStore } = await shown(5, 3);
    failAfter(20);
    hearView({ ...chatAt(2, 0), status: 'idle' });
    await tick(500);
    await mirrorSends(useMachineMirrorStore, 12, savedWindow(10, 2, 'starting'));
    if (link === 'offline') {
      const { useAllMachinesStore } = await import('./allMachinesStore');
      useAllMachinesStore.setState(state => ({ machines: state.machines.map(machine => ({ ...machine, status: 'offline' as const })) }));
    }
    await viewer.refresh();
    expect(viewer.snapshot().view).toMatchObject({ generation: 10, status: 'starting' });
    expect(held(viewer)).toEqual({ run: 0, messages: ['m0', 'm1'] });
    // A view opened now paints the same.
    expect(remote.shownRemoteChat('build', remote.cachedRemoteSession('build', 'b'))?.transcript?.messages).toHaveLength(2);
  });

  it('keeps the saved messages of a chat that stopped at a restart when it is started again and its read fails', async () => {
    const { viewer, useMachineMirrorStore } = await shown(5, 3);
    failAfter(20);
    hearView({ ...chatAt(2, 0), status: 'idle' });
    await tick(500);
    await mirrorSends(useMachineMirrorStore, 12, savedWindow(0, 2, 'stopped'));
    expect(held(viewer).messages).toEqual(['m0', 'm1']);
    hearView({ ...chatAt(20, 2), status: 'starting' });
    hearView({ ...chatAt(20, 2), status: 'idle' });
    await tick(500);
    expect(viewer.snapshot().view).toMatchObject({ generation: 20, status: 'idle' });
    expect(held(viewer).messages).toEqual(['m0', 'm1']);
  });

  it.each([['the mirror', false], ['a host read', true]])('a saved window from before the clear, held from %s, is never shown after it', async (_case, fromRead) => {
    const { remote, viewer, useMachineMirrorStore } = await shown(5, 3);
    if (fromRead) {
      machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: peekAnswer(savedWindow(0, 2, 'idle')) }));
      remote.useRemoteSessionView.setState({ entries: {} });
      remote.clearRemoteSession();
      remote.showRemoteSession({ machineId: 'build', sessionId: 'b' });
      await tick(1000);
      expect(remote.heldRemoteChat(remote.cachedRemoteSession('build', 'b'))?.generation).toBe(0);
    } else {
      await mirrorSends(useMachineMirrorStore, 6, savedWindow(0, 2, 'idle'));
    }
    failAfter(20);
    hearView({ ...chatAt(10, 0), status: 'idle' });
    await tick(500);
    await viewer.refresh();
    expect(held(viewer)).toEqual({ run: 10, messages: [] });
  });

  it('the old window a host sends while the cleared run starts is never shown once that run is empty', async () => {
    const { remote, viewer, useMachineMirrorStore } = await shown(5, 3);
    failAfter(20);
    // Nobody opened the chat since its Pane restarted, so the start after the clear still carries the window saved before it.
    await mirrorSends(useMachineMirrorStore, 12, savedWindow(10, 2, 'starting'));
    hearView({ ...chatAt(10, 0), status: 'idle' });
    await tick(500);
    await viewer.refresh();
    expect(held(viewer)).toEqual({ run: 10, messages: [] });
    // Nor once the new conversation has a message.
    hearView({ ...chatAt(10, 1), status: 'idle' });
    await tick(500);
    await viewer.refresh();
    expect(held(viewer).messages).not.toContain('m1');
    expect(remote.shownRemoteChat('build', remote.cachedRemoteSession('build', 'b'))?.transcript?.messages).toEqual([]);
  });

  it('a host read begun after the clear shows a starting chat its saved messages, though its clock was set back', async () => {
    const { remote } = await shown(5, 3);
    failAfter(20);
    hearView({ ...chatAt(10, 0), status: 'idle' });
    await tick(500);
    machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: peekAnswer(savedWindow(8, 2, 'starting')) }));
    // Once the read before the clear is no longer fresh, coming back reads again.
    await tick(31_000);
    remote.clearRemoteSession();
    remote.showRemoteSession({ machineId: 'build', sessionId: 'b' });
    await tick(1000);
    expect(remote.shownRemoteChat('build', remote.cachedRemoteSession('build', 'b'))?.transcript?.messages).toHaveLength(2);
  });

  it("a restarted host calling run 0 empty doesn't bring back messages from before the clear", async () => {
    const { viewer, useMachineMirrorStore } = await shown(5, 3);
    failAfter(20);
    hearView({ ...chatAt(2, 0), status: 'idle' });
    await tick(500);
    hearView({ ...chatAt(0, 0), status: 'stopped' });
    await mirrorSends(useMachineMirrorStore, 12, { ...chatAt(0, 3), status: 'stopped', transcript: chatAt(1, 3).transcript }, true);
    expect(viewer.snapshot().view).toMatchObject({ generation: 0, status: 'stopped' });
    expect(held(viewer)).toEqual({ run: 2, messages: [] });
  });

  /** A 5 s reply of 50 events a second in run `generation`; how often the viewer changed meanwhile. */
  async function reply(viewer: Viewer, generation: number, from: number) {
    let changes = 0;
    const stop = viewer.subscribe(() => { changes += 1; });
    for (let sent = 0; sent < 250; sent++) { hearMessage(generation, from + sent); await tick(20); }
    const reads = machineRead.mock.calls.length;
    await tick(10_000);
    stop();
    // None once the events stop, beyond the one under way.
    expect(machineRead.mock.calls.length - reads).toBeLessThanOrEqual(1);
    return changes;
  }

  it.each([20, 300, 1000])('a long reply after a clear costs at most 2 host reads when each fails after %i ms', async ms => {
    const { viewer } = await shown(5, 3);
    failAfter(ms);
    hearView({ ...chatAt(2, 0), status: 'idle' });
    await reply(viewer, 2, 0);
    expect(machineRead.mock.calls.length).toBeLessThanOrEqual(2);
    expect(held(viewer).run).toBe(2);
    expect(viewer.snapshot().transcript?.messages.length).toBe(250);
  });

  it('a reply in a run the host never called empty keeps the viewer updating while each read fails', async () => {
    const { viewer } = await shown(5, 3);
    failAfter(300);
    hearView({ ...chatAt(2, 3), status: 'idle' });
    const changes = await reply(viewer, 2, 3);
    // As before this fix: one 300 ms read at a time. The viewer is told after each, not once at the end.
    expect(machineRead.mock.calls.length).toBeLessThanOrEqual(18);
    expect(changes).toBeGreaterThanOrEqual(10);
  });

  it('a reply in a run lower than the last one heard costs one read (the clock there was set back)', async () => {
    const { viewer } = await shown(5, 3);
    machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: peekAnswer(chatAt(9, 3)) }));
    hearView({ ...chatAt(9, 3), status: 'idle' });
    await tick(500);
    expect(held(viewer).run).toBe(9);
    machineRead.mockClear();
    let count = 4;
    machineRead.mockImplementation((machineId: string) => { const chat = chatAt(8, count, count); return new Promise(resolve => setTimeout(() => resolve({ machineId, data: peekAnswer(chat) }), 60)); });
    // The host answers in run 8 now; a refresh of what is held doesn't reach it, a gap in run 9 does.
    hearMessage(9, 9, 20);
    for (let sent = 0; sent < 250; sent++) { count += 1; hearMessage(8, count - 1, count); await tick(20); }
    await tick(1000);
    expect(machineRead).toHaveBeenCalledTimes(1);
    expect(held(viewer).run).toBe(8);
    expect(viewer.snapshot().transcript?.messages.length).toBe(count);
    // A refresh doesn't go back to the run heard before.
    void viewer.refresh();
    await tick(500);
    expect(viewer.snapshot().view?.generation).toBe(8);
  });

  it('reads once on return when the last read began before a newer run was heard', async () => {
    let hostChat = chatAt(1, 3);
    machineRead.mockImplementation((machineId: string) => { const chat = hostChat; return new Promise(resolve => setTimeout(() => resolve({ machineId, data: peekAnswer(chat) }), 300)); });
    // The cursor has rested 200 ms, so the host's read is under way when the chat is cleared there.
    const { remote, viewer } = await shown(5, 3, 200);
    hostChat = chatAt(2, 4, 4);
    hearView({ ...chatAt(2, 0), status: 'idle' });
    remote.clearRemoteSession();
    await tick(5000);
    expect(machineRead).not.toHaveBeenCalled();
    remote.showRemoteSession({ machineId: 'build', sessionId: 'b' });
    await tick(2000);
    expect(machineRead).toHaveBeenCalledTimes(1);
    expect(held(viewer)).toEqual({ run: 2, messages: ['m0', 'm1', 'm2', 'm3'] });
    // That read is fresh: leaving and coming back reads no more.
    remote.clearRemoteSession();
    remote.showRemoteSession({ machineId: 'build', sessionId: 'b' });
    await tick(2000);
    expect(machineRead).toHaveBeenCalledTimes(1);
  });

  it('what was heard from one computer says nothing of the same chat on another (a moved Session)', async () => {
    const { remote } = await shown(5, 3);
    hearView({ ...chatAt(9, 0), status: 'idle' });
    await tick(500);
    // The Session moved to a computer whose clock is behind: its stopped chat keeps its panel id.
    const there = { ...chatAt(0, 3), status: 'stopped' };
    remote.useRemoteSessionView.setState(state => ({ entries: { ...state.entries,
      // SAFETY: the store reads only the chat of a held snapshot; this fixture has it.
      [remote.remoteSessionKey('laptop', 'b')]: { readAt: 0, snapshot: { ...snap('b', 'rp', 6, 3), chat: there } as never } } }));
    const view = await remote.remoteChatClient('laptop', 'Laptop').get('rp', 200);
    expect(view).toMatchObject({ generation: 0, status: 'stopped' });
    expect(view.transcript?.messages).toHaveLength(3);
  });

  it('a chat whose host no longer answers shows what is held and reads no more (reread loop)', async () => {
    const { remote, viewer } = await shown(5, 3);
    machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: { success: false, error: 'nope' } }));
    const client = remote.remoteChatClient('build', 'Build');
    const answer = client.get;
    // Reads past the tenth stay unanswered, so a loop fails here instead of hanging.
    const get = vi.spyOn(client, 'get').mockImplementation((...args) => get.mock.calls.length > 10 ? new Promise(() => undefined) : answer(...args));
    // A newer run with messages is heard, but the host's read fails, so only the older held copy has any to show.
    hearView(chatAt(2, 3));
    await tick(2000);

    expect(get.mock.calls.length).toBeLessThanOrEqual(2);
    expect(machineRead).toHaveBeenCalledTimes(1);
    expect(viewer.snapshot().transcript?.messages).toHaveLength(3);
  });

  it.each([
    ['keeps answering with an older run', { success: true, data: { view: null, panels: [], layout: null, chat: snap('b', 'rp', 5, 3).chat } }],
    ['keeps failing', { success: false, error: 'nope' }],
  ])('a host that %s is read once more for a newer run heard during a read, then not again', async (_case, data) => {
    machineRead.mockImplementation((machineId: string) => new Promise(resolve => setTimeout(() => resolve({ machineId, data }), 300)));
    // The cursor has rested 200 ms, so the host's read is under way.
    await shown(5, 3, 200);
    const hear = (generation: number) => chatListeners.forEach(listener => listener({ machineId: 'build', channel: 'chat-tab:view', payload: { ...snap('b', 'rp', 0, 0).chat, generation, transcript: undefined } }));
    hear(2);
    await tick(10_000);
    expect(machineRead).toHaveBeenCalledTimes(1);

    // Two runs heard one after the other: one read for the first, one more for the second heard during it.
    machineRead.mockClear();
    hear(3);
    await tick(100);
    hear(4);
    await tick(10_000);
    expect(machineRead).toHaveBeenCalledTimes(2);

    // The same run heard again and again (20 views in 2 s): one 300 ms read at a time, and none once it goes quiet.
    machineRead.mockClear();
    for (let view = 0; view < 20; view++) { hear(5); await tick(100); }
    await tick(1000);
    const during = machineRead.mock.calls.length;
    expect(during).toBeLessThanOrEqual(8);
    await tick(10_000);
    expect(machineRead).toHaveBeenCalledTimes(during);
  });

  it('a mirror copy that lags the live events never replaces them (review follow-up SF)', async () => {
    const { viewer, mirrorTo } = await shown(5, 3);
    // Live events: messages 3..6 arrive in order (revisions 6..9), no gap.
    for (let index = 3; index <= 6; index++) chatListeners.forEach(listener => listener(event(index, index + 3)));
    await tick(50);
    expect(viewer.snapshot().transcript?.revision).toBe(9);
    expect(viewer.snapshot().transcript?.messages).toHaveLength(7);

    // The mirror's batch catches up only to revision 6 (4 messages): the chat stays where the events took it.
    await mirrorTo(6, 4);
    expect(viewer.snapshot().transcript?.revision).toBe(9);
    expect(viewer.snapshot().transcript?.messages).toHaveLength(7);
    // No gap, so no host read.
    expect(machineRead).not.toHaveBeenCalled();
  });

  it('reads the host only on a gap: a shown chat whose copies keep changing with no gap is never polled (review follow-up suggestion)', async () => {
    const { remote, viewer } = await shown(5, 3);
    for (let second = 0; second < 20; second++) {
      // Another Session on that machine changes in the cache, and so does this chat's own copy, in step with its events.
      // SAFETY: the store reads only the chat of a held snapshot; this fixture has it.
      remote.useRemoteSessionView.setState(state => ({ entries: { ...state.entries, [remote.remoteSessionKey('build', 'other')]: { readAt: 0, snapshot: snap('other', 'po', second + 1, 1) as never } } }));
      await tick(1000);
    }
    expect(viewer.snapshot().transcript?.revision).toBe(5);
    expect(machineRead).not.toHaveBeenCalled();
  });

  it('a chat entered mid-turn catches the live tail with one host read, and follows the stream with no more (review quick check SF)', async () => {
    const { viewer } = await shown(5, 3);
    // The host: message i lands at revision i + 3; a read takes 300 ms and answers what the host has when it arrives.
    let hostCount = 10;
    machineRead.mockImplementation((machineId: string) => {
      const count = hostCount;
      return new Promise(resolve => setTimeout(() => resolve({ machineId, data: { success: true, data: { view: null, panels: [], layout: null, chat: snap('b', 'rp', count + 2, count).chat } } }), 300));
    });
    const end = () => (viewer.snapshot().transcript?.start ?? 0) + (viewer.snapshot().transcript?.messages.length ?? 0);

    // One message every 100 ms for 5 s; the first is 7 messages past what is held.
    for (let step = 0; step < 50; step++) {
      const index = hostCount;
      hostCount += 1;
      chatListeners.forEach(listener => listener(event(index, index + 3)));
      await tick(100);
    }

    expect(machineRead).toHaveBeenCalledTimes(1);
    expect(end()).toBe(hostCount);
    expect(viewer.snapshot().transcript?.revision).toBe(hostCount + 2);
  });

  it('a host that fails every read is read once per gap the events open, and not at all once they stop', async () => {
    const { viewer } = await shown(5, 3);
    machineRead.mockImplementation((machineId: string) => new Promise(resolve => setTimeout(() => resolve({ machineId, data: { success: false, error: 'nope' } }), 50)));
    for (let step = 0; step < 20; step++) {
      chatListeners.forEach(listener => listener(event(10 + step, 13 + step)));
      await tick(100);
    }
    const during = machineRead.mock.calls.length;
    await tick(10_000);
    expect(during).toBeLessThanOrEqual(20);
    expect(machineRead.mock.calls.length).toBe(during);
    expect(viewer.snapshot().transcript?.revision).toBe(5);
  });

  it("'Earlier messages' reads the host's earlier messages, one read at a time, and nothing from an offline machine (D-19)", async () => {
    const { remote } = await shown(5, 3);
    const earlier = [msg(0), msg(1)].map(message => ({ ...message, role: 'user' as const }));
    let answer: (value: { machineId: string; data: typeof earlier }) => void = () => undefined;
    machineRead.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    const client = remote.remoteChatClient('build', 'Build');

    const first = client.history('rp', 2, 100);
    const second = client.history('rp', 2, 100);
    expect(machineRead).toHaveBeenCalledTimes(1);
    expect(machineRead).toHaveBeenCalledWith('build', 'chat-tab:history', ['rp', 2, 100, { withStatus: true }]);
    answer({ machineId: 'build', data: earlier });
    expect((await first).map(message => message.id)).toEqual(['m0', 'm1']);
    expect((await second).map(message => message.id)).toEqual(['m0', 'm1']);

    const { useAllMachinesStore } = await import('./allMachinesStore');
    useAllMachinesStore.setState({ machines: [{ id: 'build', label: 'Build', kind: 'remote', status: 'offline', offlineSince: '2026-11-27T00:00:00.000Z', mine: true }] });
    machineRead.mockClear();
    await expect(client.history('rp', 2, 100)).rejects.toThrow(/offline/);
    expect(machineRead).not.toHaveBeenCalled();
  });

  it("a host that can't read earlier messages until the chat runs is asked once per run, and the chat says so (QA F-2)", async () => {
    const { remote, useMachineMirrorStore } = await shown(5, 3);
    machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: { messages: [], unavailable: true } }));
    const client = remote.remoteChatClient('build', 'Build');

    expect(await client.history('rp', 2, 100)).toEqual([]);
    expect(remote.earlierUnavailable('build', 'rp', 1)).toBe(true);
    expect(await client.history('rp', 2, 100)).toEqual([]);
    expect(machineRead).toHaveBeenCalledTimes(1);

    // The chat runs on the host (a new generation): earlier messages are read again.
    const runCopy = snap('b', 'rp', 6, 2);
    runCopy.chat.generation = 2;
    runCopy.chat.transcript.generation = 2;
    mirrorSession.mockResolvedValue(runCopy);
    useMachineMirrorStore.setState({ listings: listing({ b: 6 }) });
    await tick(20);
    expect(remote.earlierUnavailable('build', 'rp', 2)).toBe(false);
    machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: { messages: [msg(0)] } }));
    expect((await client.history('rp', 2, 100)).map(message => message.id)).toEqual(['m0']);
    expect(machineRead).toHaveBeenCalledTimes(2);
  });

  it('an older host that answers a bare list still loads earlier messages', async () => {
    const { remote } = await shown(5, 3);
    machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: [msg(0), msg(1)] }));
    expect((await remote.remoteChatClient('build', 'Build').history('rp', 2, 100)).map(message => message.id)).toEqual(['m0', 'm1']);
  });

  it("doesn't keep an 'unavailable' answered while the chat is starting there: the next click asks again (review of da3ce7c)", async () => {
    const { remote } = await shown(5, 3);
    // The chat is starting on the host (as its live view says).
    chatListeners.forEach(listener => listener({ machineId: 'build', channel: 'chat-tab:view', payload: { ...snap('b', 'rp', 5, 3).chat, status: 'starting', transcript: undefined } }));
    const entry = remote.cachedRemoteSession('build', 'b');
    remote.useRemoteSessionView.setState(state => ({ entries: { ...state.entries, [remote.remoteSessionKey('build', 'b')]: { ...entry!, snapshot: { ...entry!.snapshot!, chat: { ...entry!.snapshot!.chat, status: 'starting' } } } } }));
    machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: { messages: [], unavailable: true } }));
    const client = remote.remoteChatClient('build', 'Build');

    expect(await client.history('rp', 2, 100)).toEqual([]);
    expect(remote.earlierUnavailable('build', 'rp', 1)).toBe(false);
    machineRead.mockImplementation(async (machineId: string) => ({ machineId, data: { messages: [msg(0), msg(1)] } }));
    expect((await client.history('rp', 2, 100)).map(message => message.id)).toEqual(['m0', 'm1']);
    expect(machineRead).toHaveBeenCalledTimes(2);
  });
});
