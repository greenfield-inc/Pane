import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrchestrationSessionRecord, OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}
// SAFETY: Selection tests need only record id and name; no record content is rendered.
const sessions = ['a', 'b'].map(id => ({ id, name: id.toUpperCase() } as OrchestrationSessionRecord));
const reply = (id: string) => ({ success: true, data: { sessions, selectedSessionId: id } });
const select = vi.fn();
const list = vi.fn();
async function setup() {
  vi.resetModules();
  vi.stubGlobal('window', { electronAPI: { orchestrationSessions: { select, list } } });
  const { useOrchestrationSessionStore: store } = await import('./orchestrationSessionStore');
  store.setState({ sessions, selectedSessionId: 'a', availability: 'ready' });
  return store;
}
beforeEach(() => { vi.clearAllMocks(); });

describe('required restoration while newer refreshes keep starting', () => {
  it('finishes on its own answer when a newer refresh is still pending, which then replaces it', async () => {
    const first = deferred<ReturnType<typeof reply>>();
    const newer = deferred<ReturnType<typeof reply>>();
    list.mockReturnValueOnce(first.promise).mockReturnValueOnce(newer.promise);
    const store = await setup();
    const required = store.getState().refresh({ throwOnError: true });
    const background = store.getState().refresh();
    first.resolve({ success: true, data: { sessions: [sessions[0]], selectedSessionId: 'a' } });
    await required;
    expect(store.getState().sessions).toHaveLength(1);
    newer.resolve(reply('a'));
    await background;
    expect(store.getState().sessions).toHaveLength(2);
  });

  it('keeps a newer list that answered first, and still selects the host\'s Session', async () => {
    const first = deferred<ReturnType<typeof reply>>();
    list.mockReturnValueOnce(first.promise).mockResolvedValueOnce(reply('b'));
    const store = await setup();
    store.getState().invalidateHost();
    const required = store.getState().refresh({ adoptServerSelection: true, throwOnError: true });
    await store.getState().refresh();
    first.resolve({ success: true, data: { sessions: [sessions[1]], selectedSessionId: 'b' } });
    await required;
    expect(store.getState().sessions).toHaveLength(2);
    expect(store.getState().selectedSessionId).toBe('b');
  });

  it('still fails when the host cannot be read', async () => {
    list.mockResolvedValue({ success: false, error: 'Remote connection interrupted' });
    const store = await setup();
    const required = store.getState().refresh({ throwOnError: true });
    const background = store.getState().refresh();
    await expect(required).rejects.toThrow('Remote connection interrupted');
    await background;
  });
});

describe('Session intent ownership', () => {
  it('selects B immediately and ignores late A replies', async () => {
    const a = deferred<ReturnType<typeof reply>>();
    const b = deferred<ReturnType<typeof reply>>();
    select.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const store = await setup();
    const first = store.getState().select({ sessionId: 'a' });
    const last = store.getState().select({ sessionId: 'b' });
    expect(store.getState().selectedSessionId).toBe('b');
    b.resolve(reply('b')); await last;
    a.resolve(reply('a')); await first;
    expect(store.getState().selectedSessionId).toBe('b');
  });
});

it.each([true, false])('stale selected-event refresh cannot replace B (ack first: %s)', async ackFirst => {
  const selection = deferred<ReturnType<typeof reply>>();
  const snapshot = deferred<ReturnType<typeof reply>>();
  select.mockReturnValue(selection.promise);
  list.mockReturnValue(snapshot.promise);
  const store = await setup();
  const selecting = store.getState().select({ sessionId: 'b' });
  const refreshing = store.getState().refresh({ adoptServerSelection: true });
  if (ackFirst) { selection.resolve(reply('b')); await selecting; }
  snapshot.resolve(reply('a')); await refreshing;
  expect(store.getState().selectedSessionId).toBe('b');
  if (!ackFirst) { selection.resolve(reply('b')); await selecting; }
  // Another client selecting A later does not move this desktop either.
  list.mockResolvedValue(reply('a'));
  await store.getState().refresh({ adoptServerSelection: true });
  expect(store.getState().selectedSessionId).toBe('b');
});

it('invalidates outgoing-host requests even when Session ids collide', async () => {
  const old = deferred<ReturnType<typeof reply>>();
  select.mockReturnValue(old.promise);
  const store = await setup();
  const selecting = store.getState().select({ sessionId: 'a' });
  // The public runtime boundary resets store requests before the new host loads.
  store.getState().invalidateHost();
  // SAFETY: This host invalidation test observes only the incoming record name.
  store.setState({ sessions: [{ id: 'a', name: 'Incoming A' } as OrchestrationSessionRecord], selectedSessionId: 'a', availability: 'ready' });
  old.resolve(reply('a')); await selecting;
  expect(store.getState().sessions[0].name).toBe('Incoming A');
});

describe('Session selection per desktop', () => {
  async function freshStore() {
    vi.resetModules();
    vi.stubGlobal('window', { electronAPI: { orchestrationSessions: { select, list } } });
    const { useOrchestrationSessionStore: store } = await import('./orchestrationSessionStore');
    return store;
  }

  it('opens on the Session this desktop remembered, not the one another client picked last', async () => {
    list.mockResolvedValue(reply('a'));
    const store = await freshStore();
    store.getState().preferSelection('b');
    await store.getState().load();
    expect(store.getState().selectedSessionId).toBe('b');
  });

  it('starts from the host’s last-used Session when it remembers none', async () => {
    list.mockResolvedValue(reply('a'));
    const store = await freshStore();
    await store.getState().load();
    expect(store.getState().selectedSessionId).toBe('a');
  });

  it('switches to the remembered Session when the memory arrives after the list', async () => {
    list.mockResolvedValue(reply('a'));
    const store = await freshStore();
    await store.getState().load();
    store.getState().preferSelection('b');
    expect(store.getState().selectedSessionId).toBe('b');
    expect(store.getState().selectionRevision).toBe(1);
  });

  // The Session workspace lets its stored layout's focus win only while the
  // revision is zero, so the remembered Session must count (D-241).
  it('counts landing on the remembered Session after a host switch as this desktop’s selection', async () => {
    const store = await setup();
    store.getState().invalidateHost();
    store.getState().preferSelection('b');
    expect(store.getState().selectionRevision).toBe(0);
    list.mockResolvedValue(reply('a'));
    await store.getState().refresh({ adoptServerSelection: true });
    expect(store.getState()).toMatchObject({ selectedSessionId: 'b', selectionRevision: 1 });
  });

  it('does not count the host’s last-used Session as this desktop’s selection', async () => {
    const store = await setup();
    store.getState().invalidateHost();
    list.mockResolvedValue(reply('a'));
    await store.getState().refresh({ adoptServerSelection: true });
    expect(store.getState()).toMatchObject({ selectedSessionId: 'a', selectionRevision: 0 });
    await store.getState().refresh({ adoptServerSelection: true });
    expect(store.getState().selectionRevision).toBe(0);
  });

  it('counts the remembered Session on first load, but only once', async () => {
    list.mockResolvedValue(reply('a'));
    const store = await freshStore();
    store.getState().preferSelection('b');
    await store.getState().load();
    expect(store.getState()).toMatchObject({ selectedSessionId: 'b', selectionRevision: 1 });
    await store.getState().refresh({ adoptServerSelection: true });
    expect(store.getState().selectionRevision).toBe(1);
  });
});

describe('Session order', () => {
  // SAFETY: Order tests read only record ids.
  const four = ['a', 'b', 'c', 'd'].map(id => ({ id, name: id.toUpperCase() } as OrchestrationSessionRecord));
  const ids = (records: ReadonlyArray<{ id: string }>) => records.map(record => record.id);
  const reorder = vi.fn();
  async function orderStore() {
    vi.resetModules();
    vi.stubGlobal('window', { electronAPI: { orchestrationSessions: { select, list, reorder } } });
    const { useOrchestrationSessionStore: store } = await import('./orchestrationSessionStore');
    store.setState({ sessions: four, selectedSessionId: 'a', availability: 'ready' });
    return store;
  }

  it('shows the new order before the host answers, moving only the listed Sessions', async () => {
    const answer = deferred<{ success: boolean; data: { sessions: OrchestrationSessionRecord[] } }>();
    reorder.mockReturnValue(answer.promise);
    const store = await orderStore();

    const saving = store.getState().reorder(['d', 'b']);

    expect(ids(store.getState().sessions)).toEqual(['a', 'd', 'c', 'b']);
    expect(reorder).toHaveBeenCalledWith(['d', 'b']);
    answer.resolve({ success: true, data: { sessions: [four[0], four[3], four[2], four[1]] } });
    await saving;
    expect(ids(store.getState().sessions)).toEqual(['a', 'd', 'c', 'b']);
  });

  it('keeps the last move when an earlier click and a failed move return late', async () => {
    const store = await orderStore();
    const clicking = deferred<ReturnType<typeof reply>>();
    const first = deferred<{ success: false; error: string }>();
    select.mockReturnValueOnce(clicking.promise);
    reorder.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ success: true, data: { sessions: [four[3], four[1], four[2], four[0]] } });
    const click = store.getState().select({ sessionId: 'b' });
    const saving = store.getState().reorder(['b', 'a', 'd']);
    await store.getState().reorder(['d', 'b', 'a']);
    first.resolve({ success: false, error: 'disk full' });
    await expect(saving).rejects.toThrow('disk full');
    expect(ids(store.getState().sessions)).toEqual(['d', 'b', 'c', 'a']);
    clicking.resolve({ success: true, data: { sessions: four, selectedSessionId: 'b' } });
    await click;
    expect(ids(store.getState().sessions)).toEqual(['d', 'b', 'c', 'a']);
    expect(store.getState().selectedSessionId).toBe('b');
  });

  it('opens a linked Session missing from the rows being reordered', async () => {
    const store = await orderStore();
    const linked = { ...four[0], id: 'e', name: 'Linked' };
    const earlier = { success: true, data: { sessions: [...four, linked], selectedSessionId: 'e' } };
    const moved = { success: true, data: { sessions: [four[0], four[3], four[2], four[1], linked], selectedSessionId: 'a' } };
    const opening = deferred<typeof earlier>();
    const saving = deferred<typeof moved>();
    select.mockReturnValueOnce(opening.promise);
    reorder.mockReturnValueOnce(saving.promise);
    list.mockResolvedValueOnce(moved);
    const click = store.getState().select({ name: 'Linked' });
    const move = store.getState().reorder(['d', 'b']);
    opening.resolve(earlier);
    await click;
    saving.resolve(moved);
    await move;
    expect(ids(store.getState().sessions)).toEqual(['a', 'd', 'c', 'b', 'e']);
    expect(store.getState().selectedSessionId).toBe('e');
  });

  it('puts the order back and reports the failure when the host does not save it', async () => {
    reorder.mockResolvedValue({ success: false, error: 'disk full' });
    list.mockResolvedValue({ success: true, data: { sessions: four, selectedSessionId: 'a' } });
    const store = await orderStore();

    await expect(store.getState().reorder(['d', 'a'])).rejects.toThrow('disk full');

    expect(ids(store.getState().sessions)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('the sidebar cursor (T-87)', () => {
  async function setupWithOpen(open: ReturnType<typeof vi.fn>) {
    vi.resetModules();
    const getPaneLayout = vi.fn().mockResolvedValue({ success: true, data: null });
    vi.stubGlobal('window', { electronAPI: { orchestrationSessions: { select, list, open }, uiState: { getPaneLayout } } });
    const { useOrchestrationSessionStore: store } = await import('./orchestrationSessionStore');
    // SAFETY: settle reads only the id, name and internal Session id of a record.
    const records = ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), internalSessionId: `internal-${id}` } as OrchestrationSessionRecord));
    store.setState({ sessions: records, selectedSessionId: 'a', availability: 'ready' });
    return store;
  }

  it('shows a Session at the cursor without selecting it, and the selected one clears the cursor', async () => {
    const store = await setupWithOpen(vi.fn());
    store.getState().showAtCursor('b');
    expect(store.getState()).toMatchObject({ cursorSessionId: 'b', selectedSessionId: 'a' });
    store.getState().showAtCursor('a');
    expect(store.getState().cursorSessionId).toBeUndefined();
    expect(select).not.toHaveBeenCalled();
  });

  it('settles with one selecting open call and selects at once', async () => {
    const reply = deferred<{ success: true; data: { view: null; panels: never[]; layout: null; list: { sessions: OrchestrationSessionSummary[]; selectedSessionId: string } } }>();
    const open = vi.fn().mockReturnValue(reply.promise);
    const store = await setupWithOpen(open);
    store.getState().showAtCursor('b');
    const settling = store.getState().settle('b', null);
    expect(store.getState()).toMatchObject({ cursorSessionId: undefined, selectedSessionId: 'b' });
    expect(open).toHaveBeenCalledWith({ sessionId: 'b' }, { select: true, resume: true });
    reply.resolve({ success: true, data: { view: null, panels: [], layout: null, list: { sessions: store.getState().sessions, selectedSessionId: 'b' } } });
    await settling;
    expect(store.getState().selectedSessionId).toBe('b');
    expect(select).not.toHaveBeenCalled();
    // Settling never counts as a visit: the tile paints from the cache instead of reloading.
    expect(store.getState().selectionVisits.b).toBeUndefined();
  });

  it('a newer settle wins over a slower one', async () => {
    const first = deferred<{ success: true; data: { view: null; panels: never[]; layout: null; list: { sessions: OrchestrationSessionSummary[]; selectedSessionId: string } } }>();
    const open = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce({ success: true, data: { view: null, panels: [], layout: null } });
    const store = await setupWithOpen(open);
    const slow = store.getState().settle('b', null);
    await store.getState().settle('a', null);
    first.resolve({ success: true, data: { view: null, panels: [], layout: null, list: { sessions: store.getState().sessions, selectedSessionId: 'b' } } });
    await slow;
    expect(store.getState().selectedSessionId).toBe('a');
  });

  it('a settle by itself keeps a paused chat paused until Enter or a click', async () => {
    const open = vi.fn().mockResolvedValue({ success: true, data: { view: null, panels: [], layout: null } });
    const store = await setupWithOpen(open);
    await store.getState().settle('b', null, { resume: false });
    expect(open).toHaveBeenCalledWith({ sessionId: 'b' }, { select: true, resume: false });
    expect(store.getState().quietSessionId).toBe('b');
    await store.getState().settle('b', null);
    expect(store.getState().quietSessionId).toBeUndefined();
  });

  it('a settle by itself stays quiet unless main says it started the chat, even when a paused chat reads as idle (#1777 review F-2, F-5)', async () => {
    const opened = (chatStarted: boolean) => ({ success: true, data: { view: null, panels: [], layout: null, chat: { status: 'idle' }, chatStarted } });
    const open = vi.fn().mockResolvedValueOnce(opened(true)).mockResolvedValueOnce(opened(false));
    const store = await setupWithOpen(open);
    await store.getState().settle('b', null, { resume: false });
    expect(store.getState().quietSessionId).toBeUndefined();
    // Auto-paused while idle: main kept it paused and its view still says idle. Enter or a click must still resume it.
    await store.getState().settle('a', null, { resume: false });
    expect(store.getState().quietSessionId).toBe('a');
  });

  it('an older settle that main started does not clear a newer settle\'s quiet (A, B, A overlapping, #1777 review F-5)', async () => {
    const firstA = deferred<{ success: true; data: { view: null; panels: never[]; layout: null; chat: { status: string }; chatStarted: boolean } }>();
    const lastA = deferred<{ success: true; data: { view: null; panels: never[]; layout: null; chat: { status: string }; chatStarted: boolean } }>();
    const open = vi.fn()
      .mockReturnValueOnce(firstA.promise)
      .mockResolvedValueOnce({ success: true, data: { view: null, panels: [], layout: null } })
      .mockReturnValueOnce(lastA.promise);
    const store = await setupWithOpen(open);
    const first = store.getState().settle('a', null, { resume: false });
    await store.getState().settle('b', null);
    const last = store.getState().settle('a', null, { resume: false });
    firstA.resolve({ success: true, data: { view: null, panels: [], layout: null, chat: { status: 'idle' }, chatStarted: true } });
    await first;
    expect(store.getState().quietSessionId).toBe('a');
    lastA.resolve({ success: true, data: { view: null, panels: [], layout: null, chat: { status: 'idle' }, chatStarted: false } });
    await last;
    expect(store.getState().quietSessionId).toBe('a');
  });

  it('settles a Session the list has not loaded with the record the cursor peeked, never through select (T-116)', async () => {
    const open = vi.fn().mockResolvedValue({ success: true, data: { view: null, panels: [], layout: null } });
    const store = await setupWithOpen(open);
    store.setState({ sessions: [] });
    // SAFETY: settle reads only the id, name, internal Session id and paused mark of a record.
    const record = { id: 'b', name: 'B', internalSessionId: 'internal-b', paused: { at: '2026-11-25T00:00:00.000Z', by: 'manual' } } as OrchestrationSessionRecord;
    await store.getState().settle('b', null, { resume: false, record });
    expect(open).toHaveBeenCalledWith({ sessionId: 'b' }, { select: true, resume: false });
    expect(select).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({ selectedSessionId: 'b', quietSessionId: 'b' });
  });

  it('keeps a list that landed while the settle read, instead of the settle\'s own', async () => {
    const reply = deferred<{ success: true; data: { view: null; panels: never[]; layout: null; list: { sessions: OrchestrationSessionSummary[]; selectedSessionId: string } } }>();
    const open = vi.fn().mockReturnValue(reply.promise);
    const store = await setupWithOpen(open);
    const settling = store.getState().settle('b', null);
    // A rename lands first.
    const renamed = store.getState().sessions.map(session => (session.id === 'b' ? { ...session, name: 'B renamed' } : session));
    list.mockResolvedValueOnce({ success: true, data: { sessions: renamed, selectedSessionId: 'b' } });
    await store.getState().refresh();
    reply.resolve({ success: true, data: { view: null, panels: [], layout: null, list: { sessions: store.getState().sessions.map(session => ({ ...session, name: session.id.toUpperCase() })), selectedSessionId: 'b' } } });
    await settling;
    expect(store.getState().sessions.find(session => session.id === 'b')?.name).toBe('B renamed');
    expect(store.getState().selectedSessionId).toBe('b');
  });
});

describe('landing on the Session pressed on another machine (T-128)', () => {
  // The rig in #1767 found Enter on another machine's Session showing the host's own last-used one.
  it('lands on the pressed Session even when a select from the restored layout is still in flight', async () => {
    const layoutSelect = deferred<ReturnType<typeof reply>>();
    select.mockReturnValueOnce(layoutSelect.promise);
    list.mockResolvedValue(reply('a'));
    const store = await setup();

    store.getState().landOn('b');
    store.getState().invalidateHost();
    store.setState({ sessions });
    const layout = store.getState().select({ sessionId: 'a' }, 'restore');
    await store.getState().refresh({ adoptServerSelection: true });
    store.getState().preferSelection('b');
    layoutSelect.resolve(reply('a'));
    await layout;
    await store.getState().refresh({ adoptServerSelection: true });

    expect(store.getState().selectedSessionId).toBe('b');
  });

  it('keeps the pressed Session through the switch, which clears the outgoing host\'s Sessions', async () => {
    list.mockResolvedValue(reply('a'));
    const store = await setup();

    store.getState().landOn('b');
    store.getState().invalidateHost();
    await store.getState().load();

    expect(store.getState().selectedSessionId).toBe('b');
    expect(store.getState().selectionRevision).toBeGreaterThan(0);
  });

  it('a click on the new host wins when the pressed Session first appears in the click reply', async () => {
    const store = await setup();
    list.mockResolvedValueOnce({ success: true, data: { sessions: [sessions[0]] } });
    select.mockResolvedValueOnce(reply('a'));
    store.getState().landOn('b');
    store.getState().invalidateHost();
    await store.getState().load();
    store.getState().settleLanding();
    await store.getState().select({ sessionId: 'a' });
    expect(store.getState().selectedSessionId).toBe('a');
  });

  it('lands only once, so a later click on the new host is not undone', async () => {
    list.mockResolvedValue(reply('a'));
    select.mockResolvedValue(reply('a'));
    const store = await setup();

    store.getState().landOn('b');
    store.getState().invalidateHost();
    await store.getState().load();
    await store.getState().select({ sessionId: 'a' });
    await store.getState().refresh({ adoptServerSelection: true });

    expect(store.getState().selectedSessionId).toBe('a');
  });

  // #1767 review F-12: the first open to a machine landed on its Onboarding Session, later ones on the host's own selection.
  it('first open: an automatic select of the host\'s Onboarding Session after the landing leaves the pressed Session shown', async () => {
    list.mockResolvedValue(reply('a'));
    const store = await setup();

    store.getState().landOn('b');
    store.getState().invalidateHost();
    await store.getState().load();
    // The restored layout or first-run state picks the host's Onboarding Session after the list landed.
    await store.getState().select({ sessionId: 'a' }, 'restore');

    expect(store.getState().selectedSessionId).toBe('b');
    expect(select).not.toHaveBeenCalled();
  });

  it('later opens: the host\'s own selection, in every list and automatic select through the restore, never replaces the pressed Session', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    list.mockResolvedValue(reply('a'));
    select.mockResolvedValue(reply('a'));
    const store = await setup();

    store.getState().landOn('b');
    store.getState().invalidateHost();
    await store.getState().refresh({ adoptServerSelection: true });
    await store.getState().refresh();
    await store.getState().select({ sessionId: 'a' }, 'restore');
    store.getState().settleLanding();
    now.mockReturnValue(1_900);
    await store.getState().select({ sessionId: 'a' }, 'restore');
    await store.getState().refresh({ adoptServerSelection: true });
    expect(store.getState().selectedSessionId).toBe('b');
    expect(select).not.toHaveBeenCalled();

    // A second after the restore ends, the layout may pick again.
    now.mockReturnValue(2_100);
    await store.getState().select({ sessionId: 'a' }, 'restore');
    expect(store.getState().selectedSessionId).toBe('a');
    now.mockRestore();
  });

  it('a landing taken after the restore ended is held for a second only (review F-3)', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(5_000);
    // The restore's list doesn't have the pressed Session yet.
    list.mockResolvedValueOnce({ success: true, data: { sessions: [sessions[0]], selectedSessionId: 'a' } });
    list.mockResolvedValue(reply('a'));
    select.mockResolvedValue(reply('a'));
    const store = await setup();

    store.getState().landOn('b');
    store.getState().invalidateHost();
    await store.getState().refresh({ adoptServerSelection: true });
    store.getState().settleLanding();
    // A later change notice lists it: the landing is taken now, after the restore.
    await store.getState().refresh();
    expect(store.getState().selectedSessionId).toBe('b');
    await store.getState().select({ sessionId: 'a' }, 'restore');
    expect(store.getState().selectedSessionId).toBe('b');

    now.mockReturnValue(6_100);
    await store.getState().select({ sessionId: 'a' }, 'restore');
    expect(store.getState().selectedSessionId).toBe('a');
    now.mockRestore();
  });

  it('a quiet landing (a 1 s rest engaged it, T-132) keeps a paused chat paused there; a plain one resumes it', async () => {
    list.mockResolvedValue(reply('a'));
    const store = await setup();

    store.getState().landOn('b', { quiet: true });
    store.getState().invalidateHost();
    await store.getState().load();
    expect(store.getState()).toMatchObject({ selectedSessionId: 'b', quietSessionId: 'b' });

    store.getState().landOn('b');
    store.getState().invalidateHost();
    await store.getState().load();
    expect(store.getState()).toMatchObject({ selectedSessionId: 'b', quietSessionId: undefined });
  });

  it('says a landing waits on this host\'s list once its switch armed it, until a list takes it (T-132)', async () => {
    list.mockResolvedValue(reply('a'));
    const store = await setup();
    store.getState().landOn('b');
    expect(store.getState().landingArmed()).toBe(false);
    store.getState().invalidateHost();
    expect(store.getState().landingArmed()).toBe(true);
    await store.getState().refresh();
    expect(store.getState().landingArmed()).toBe(false);
    expect(store.getState().selectedSessionId).toBe('b');
  });

  it('drops a landing that a newer press or a cancelled switch replaced', async () => {
    list.mockResolvedValue(reply('a'));
    const store = await setup();

    store.getState().landOn('b');
    store.getState().landOn(undefined);
    store.getState().invalidateHost();
    await store.getState().load();

    expect(store.getState().selectedSessionId).toBe('a');
  });
});

describe('a machine the window comes back to (D-658)', () => {
  it('draws the Sessions it showed there at once, on the pressed one, until the host\'s list replaces them', async () => {
    const store = await setup();
    const { useConfigStore } = await import('./configStore');
    const { clearSessionViewCache } = await import('./sessionViewCache');
    const { createDefaultRemoteDaemonConfig } = await import('../../../shared/types/remoteDaemon');
    // The window on this computer, or on a saved computer "build", as Settings saves it.
    const on = (host: string | null) => {
      const remoteDaemon = createDefaultRemoteDaemonConfig();
      if (host) remoteDaemon.client = { ...remoteDaemon.client, mode: 'remote', activeProfileId: host, computers: [{ id: host, label: 'Build box', routes: [{ id: 'public:http://127.0.0.1:1', kind: 'public', source: 'link', baseUrl: 'http://127.0.0.1:1', token: 'test-token' }] }] };
      // SAFETY: the stores read only the window's machine from the config.
      useConfigStore.setState({ config: { remoteDaemon } as never });
    };
    // A switch as the app makes it: the press clears the views, the switch's config names the
    // next machine before the restore resets the window, and the restore reads the config again.
    const switchTo = (host: string | null) => {
      clearSessionViewCache();
      on(host);
      store.getState().invalidateHost();
      on(host);
      return store.getState().showKeptList();
    };
    on(null);
    store.setState({ sessions: [...sessions], selectedSessionId: 'a', availability: 'ready' });

    // To "build", never shown: nothing to draw, and never this computer's Sessions.
    expect(switchTo('build')).toBe(false);
    expect(store.getState().sessions).toEqual([]);
    // SAFETY: only the id is read.
    store.setState({ sessions: [{ id: 'x', name: 'X' } as OrchestrationSessionRecord], selectedSessionId: 'x', availability: 'ready' });

    // Back, pressing B: this computer's Sessions are drawn as last shown, on B.
    store.getState().landOn('b');
    expect(switchTo(null)).toBe(true);
    expect(store.getState().sessions.map(session => session.id)).toEqual(['a', 'b']);
    expect(store.getState().selectedSessionId).toBe('b');

    // The host's own list replaces them; the landing holds.
    // SAFETY: only ids and names are read.
    const fresh = [...sessions, { id: 'c', name: 'C' } as OrchestrationSessionRecord];
    list.mockResolvedValue({ success: true, data: { sessions: fresh, selectedSessionId: 'a' } });
    await store.getState().refresh({ adoptServerSelection: true });
    expect(store.getState().sessions.map(session => session.id)).toEqual(['a', 'b', 'c']);
    expect(store.getState().selectedSessionId).toBe('b');
    // Drawn once per return.
    expect(store.getState().showKeptList()).toBe(false);

    // And "build" again: its own list, never this computer's.
    store.getState().landOn('x');
    expect(switchTo('build')).toBe(true);
    expect(store.getState().sessions.map(session => session.id)).toEqual(['x']);
    expect(store.getState().selectedSessionId).toBe('x');
  });

  it('keeps the list the window drew at start, before its config named this computer', async () => {
    const store = await setup();
    const { useConfigStore } = await import('./configStore');
    const { clearSessionViewCache } = await import('./sessionViewCache');
    const { createDefaultRemoteDaemonConfig } = await import('../../../shared/types/remoteDaemon');
    const on = (host: string | null) => {
      const remoteDaemon = createDefaultRemoteDaemonConfig();
      if (host) remoteDaemon.client = { ...remoteDaemon.client, mode: 'remote', activeProfileId: host, computers: [{ id: host, label: 'Build box', routes: [{ id: 'public:http://127.0.0.1:1', kind: 'public', source: 'link', baseUrl: 'http://127.0.0.1:1', token: 'test-token' }] }] };
      // SAFETY: the stores read only the window's machine from the config.
      useConfigStore.setState({ config: { remoteDaemon } as never });
    };
    const switchTo = (host: string | null) => {
      clearSessionViewCache();
      on(host);
      store.getState().invalidateHost();
      on(host);
      return store.getState().showKeptList();
    };
    // The list landed first (setup), then the config.
    store.setState({ sessions: [...sessions] });
    on(null);

    switchTo('build');
    expect(switchTo(null)).toBe(true);
    expect(store.getState().sessions.map(session => session.id)).toEqual(['a', 'b']);
  });

  it('a press on a Session made while away opens it, never the kept selection first', async () => {
    const store = await setup();
    const { useConfigStore } = await import('./configStore');
    const { clearSessionViewCache } = await import('./sessionViewCache');
    const { createDefaultRemoteDaemonConfig } = await import('../../../shared/types/remoteDaemon');
    const on = (host: string | null) => {
      const remoteDaemon = createDefaultRemoteDaemonConfig();
      if (host) remoteDaemon.client = { ...remoteDaemon.client, mode: 'remote', activeProfileId: host, computers: [{ id: host, label: 'Build box', routes: [{ id: 'public:http://127.0.0.1:1', kind: 'public', source: 'link', baseUrl: 'http://127.0.0.1:1', token: 'test-token' }] }] };
      // SAFETY: the stores read only the window's machine from the config.
      useConfigStore.setState({ config: { remoteDaemon } as never });
    };
    const switchTo = (host: string | null) => {
      clearSessionViewCache();
      on(host);
      store.getState().invalidateHost();
      on(host);
      return store.getState().showKeptList();
    };
    on(null);
    store.setState({ sessions: [...sessions], selectedSessionId: 'a', availability: 'ready' });
    switchTo('build');

    // Back, pressing C, made on this computer while the window was away: A is never selected (or opened) first.
    store.getState().landOn('c');
    expect(switchTo(null)).toBe(false);
    expect(store.getState().selectedSessionId).toBeUndefined();
    // SAFETY: only ids and names are read.
    list.mockResolvedValue({ success: true, data: { sessions: [...sessions, { id: 'c', name: 'C' } as OrchestrationSessionRecord], selectedSessionId: 'a' } });
    await store.getState().refresh({ adoptServerSelection: true });
    expect(store.getState().selectedSessionId).toBe('c');
  });
});

describe('creating a Session', () => {
  const create = vi.fn();
  // SAFETY: the store reads only the new record's id and name.
  const made = (id: string) => ({ success: true, data: { session: { id, name: id.toUpperCase() } as OrchestrationSessionRecord } });
  const listed = (...ids: string[]) => ({ success: true, data: { sessions: ids.map(id => ({ id, name: id.toUpperCase() })), selectedSessionId: ids[0] } });
  async function creating() {
    const store = await setup();
    vi.stubGlobal('window', { electronAPI: { orchestrationSessions: { select, list, create } } });
    list.mockResolvedValue(listed('new', 'a', 'b'));
    select.mockImplementation(({ sessionId }: { sessionId: string }) => Promise.resolve(listed(sessionId, 'a', 'b')));
    const reply = deferred<ReturnType<typeof made>>();
    create.mockReturnValueOnce(reply.promise);
    return { store, reply };
  }

  it('selects it as a click does: counted, and with nothing left of the last selection', async () => {
    const { store, reply } = await creating();
    store.setState({ selectionError: 'B could not be opened', cursorSessionId: 'b', quietSessionId: 'a' });
    const done = store.getState().create({ name: 'New' });
    reply.resolve(made('new'));
    expect(await done).toMatchObject({ kind: 'opened' });
    expect(select).toHaveBeenCalledWith({ sessionId: 'new' });
    expect(store.getState()).toMatchObject({
      selectedSessionId: 'new', selectionRevision: 1, selectionVisits: { new: 1 }, selectionError: null, cursorSessionId: undefined, quietSessionId: undefined,
    });
    // The page that asked for it reads this as its own doing, not as the person moving on.
    expect(store.getState().personSelections).toBe(0);
  });

  it('shows the other Sessions even when Send finishes before the first list and saving the selection fails', async () => {
    const { store, reply } = await creating();
    const initial = deferred<ReturnType<typeof listed>>();
    list.mockReturnValueOnce(initial.promise).mockResolvedValueOnce(listed('a', 'new', 'b'));
    select.mockRejectedValueOnce(new Error('disk full'));
    store.getState().invalidateHost();
    const loading = store.getState().load();
    const creatingSession = store.getState().create({ name: 'New' });
    reply.resolve(made('new'));
    expect(await creatingSession).toMatchObject({ kind: 'opened' });
    initial.resolve(listed('a', 'b'));
    await loading;
    await vi.waitFor(() => expect(store.getState().sessions.map(session => session.id)).toEqual(['a', 'new', 'b']));
    expect(store.getState().selectedSessionId).toBe('new');
  });

  it('keeps the new row when a click during Send returns an older list', async () => {
    const { store, reply } = await creating();
    const click = deferred<ReturnType<typeof listed>>();
    select.mockReturnValueOnce(click.promise);
    const sending = store.getState().create({ name: 'New' });
    const selecting = store.getState().select({ sessionId: 'b' });
    reply.resolve(made('new'));
    const result = await sending;
    click.resolve(listed('b', 'a'));
    await selecting;
    expect(store.getState().sessions.map(session => session.id)).toContain('new');
    expect(store.getState().selectedSessionId).toBe('b');
    expect(result.kind).toBe('listed');
    expect(select).toHaveBeenCalledExactlyOnceWith({ sessionId: 'b' });
  });

  it('opens Send when an earlier machine press finishes restoring under New', async () => {
    const { store, reply } = await creating();
    store.getState().landOn('b');
    store.getState().invalidateHost();
    list.mockResolvedValueOnce(listed('a', 'b'));
    const sending = store.getState().create({ name: 'New' });
    await store.getState().refresh({ adoptServerSelection: true });
    expect(store.getState().selectedSessionId).toBe('b');
    reply.resolve(made('new'));
    await sending;
    expect(store.getState().selectedSessionId).toBe('new');
    expect(select).toHaveBeenCalledExactlyOnceWith({ sessionId: 'new' });
  });

  it('keeps it through a list, a rename and an automatic select that were already on their way', async () => {
    const { store, reply } = await creating();
    const update = deferred<{ success: boolean; data: OrchestrationSessionRecord }>();
    const automatic = deferred<ReturnType<typeof listed>>();
    const old = deferred<ReturnType<typeof listed>>();
    vi.stubGlobal('window', { electronAPI: { orchestrationSessions: { select, list, create, update: () => update.promise } } });
    const done = store.getState().create({ name: 'New' });
    select.mockReturnValueOnce(automatic.promise);
    list.mockReturnValueOnce(old.promise);
    const others = [
      store.getState().update({ sessionId: 'b' }, { name: 'Renamed' }),
      store.getState().select({ sessionId: 'b' }, 'restore'),
      store.getState().refresh(),
    ];
    reply.resolve(made('new'));
    await done;
    expect(store.getState().selectedSessionId).toBe('new');
    update.resolve({ success: true, data: sessions[1] });
    automatic.resolve(listed('b', 'a'));
    old.resolve(listed('a', 'b'));
    await Promise.all(others);
    expect(store.getState().selectedSessionId).toBe('new');
    expect(store.getState().sessions.map(session => session.id)).toContain('new');
  });

  it.each([
    { moved: 'you went to another Session', go: async (store: Awaited<ReturnType<typeof setup>>) => { select.mockResolvedValue(listed('b', 'a')); await store.getState().select({ sessionId: 'b' }); }, on: 'b', opens: undefined },
    { moved: 'the page it came from was left', go: async () => {}, on: 'a', opens: () => false },
  ])('lists it without opening it once $moved', async ({ go, on, opens }) => {
    const { store, reply } = await creating();
    const done = store.getState().create({ name: 'New' }, { opens });
    await go(store);
    reply.resolve(made('new'));
    await done;
    expect(store.getState().selectedSessionId).toBe(on);
    expect(store.getState().sessions.map(session => session.id)).toContain('new');
  });

  it('opens the newest of two under way, whichever finishes last', async () => {
    const { store, reply: first } = await creating();
    const second = deferred<ReturnType<typeof made>>();
    create.mockReturnValueOnce(second.promise);
    const older = store.getState().create({ name: 'First' });
    const newer = store.getState().create({ name: 'Second' });
    list.mockResolvedValue(listed('second', 'first', 'a', 'b'));
    second.resolve(made('second'));
    await newer;
    first.resolve(made('first'));
    await older;
    expect(store.getState().selectedSessionId).toBe('second');
  });

  it('leaves another computer\'s Sessions alone after a switch', async () => {
    const { store, reply } = await creating();
    const done = store.getState().create({ name: 'New' });
    store.getState().invalidateHost();
    reply.resolve(made('new'));
    expect(await done).toMatchObject({ kind: 'host-changed' });
    expect(select).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({ sessions: [], selectedSessionId: undefined });
  });
});

describe('a list read that started before a change here', () => {
  // SAFETY: These tests read only record ids and names.
  const created = { id: 'c', name: 'C' } as OrchestrationSessionRecord;
  const older = () => ({ success: true, data: { sessions, selectedSessionId: 'a' } });

  it('does not take away the row of a Session created meanwhile', async () => {
    const store = await setup();
    const create = vi.fn().mockResolvedValue({ success: true, data: { session: created } });
    vi.stubGlobal('window', { electronAPI: { orchestrationSessions: { select, list, create } } });
    const reading = deferred<ReturnType<typeof older>>();
    list.mockReturnValueOnce(reading.promise);
    list.mockReturnValueOnce(new Promise(() => {}));
    const refreshing = store.getState().refresh();
    // The person went elsewhere meanwhile, so the new Session is only listed.
    await store.getState().create({ name: 'C' }, { opens: () => false });
    reading.resolve(older());
    await refreshing;
    expect(store.getState().sessions.map(session => session.id)).toEqual(['c', 'a', 'b']);
  });

  it('does not replace the list a selection answered with', async () => {
    const store = await setup();
    const reading = deferred<ReturnType<typeof older>>();
    list.mockReturnValueOnce(reading.promise);
    const answer = deferred<ReturnType<typeof reply>>();
    select.mockReturnValueOnce(answer.promise);
    const selecting = store.getState().select({ sessionId: 'b' });
    const refreshing = store.getState().refresh();
    answer.resolve({ success: true, data: { sessions: [...sessions, created], selectedSessionId: 'b' } });
    await selecting;
    reading.resolve(older());
    await refreshing;
    expect(store.getState().sessions.map(session => session.id)).toEqual(['a', 'b', 'c']);
  });
});
