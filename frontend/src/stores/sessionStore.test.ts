import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, SessionOutput } from '../types/session';
import type { GitStatus } from '../../../shared/types/session';
import { useSessionStore } from './sessionStore';
import { groupSessionsByProject } from '../utils/sessionOrdering';
import { opensWhenCreated } from '../utils/ownPaneCreations';

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 'session-new',
    name: 'New pane',
    worktreePath: '/repo/worktrees/new-pane',
    prompt: '',
    status: 'stopped',
    createdAt: '2026-01-01T00:00:00.000Z',
    output: [],
    jsonMessages: [],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('session selection ordering', () => {
  const invoke = vi.fn();
  const getSession = vi.fn();
  const markViewed = vi.fn();

  beforeEach(() => {
    invoke.mockReset().mockResolvedValue({ success: true });
    getSession.mockReset();
    markViewed.mockReset().mockResolvedValue({ success: true });
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn(),
      electronAPI: { invoke, sessions: { get: getSession, markViewed } },
    });
    useSessionStore.setState({
      sessions: [session({ id: 'a' }), session({ id: 'b' })],
      activeSessionId: null,
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('keeps main-repository updates when switching away and back', async () => {
    const main = session({ id: 'main', isMainRepo: true, name: 'Old name' });
    useSessionStore.setState({ sessions: [main, session({ id: 'other' })], activeSessionId: 'main' });
    useSessionStore.getState().updateSession({ ...main, name: 'Updated name' });
    await useSessionStore.getState().setActiveSession('other');
    await useSessionStore.getState().setActiveSession('main');
    expect(useSessionStore.getState().getActiveSession()?.name).toBe('Updated name');
  });

  it('keeps the last selection when IPC replies arrive in reverse order', async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    invoke.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const selectA = useSessionStore.getState().setActiveSession('a');
    const selectB = useSessionStore.getState().setActiveSession('b');

    second.resolve({ success: true });
    await selectB;
    expect(useSessionStore.getState().getActiveSession()?.id).toBe('b');
    first.resolve({ success: true });
    await selectA;
    expect(useSessionStore.getState().getActiveSession()?.id).toBe('b');
  });

  it('selects immediately and preserves a clear while a notification is pending', async () => {
    const reply = deferred<unknown>();
    invoke.mockReturnValueOnce(reply.promise);
    const selecting = useSessionStore.getState().setActiveSession('a');
    expect(useSessionStore.getState().getActiveSession()?.id).toBe('a');
    await useSessionStore.getState().setActiveSession(null);
    reply.resolve({ success: true });
    await selecting;
    expect(useSessionStore.getState().activeSessionId).toBeNull();
  });

  it.each(['b', null])('ignores an uncached main-repo fetch after selecting %s', async (next) => {
    const reply = deferred<{ success: boolean; data: Session }>();
    getSession.mockReturnValueOnce(reply.promise);
    const selecting = useSessionStore.getState().setActiveSession('missing');
    await useSessionStore.getState().setActiveSession(next);
    reply.resolve({ success: true, data: session({ id: 'missing', isMainRepo: true }) });
    await selecting;
    expect(useSessionStore.getState().activeSessionId).toBe(next);
    expect(useSessionStore.getState().sessions.map(item => item.id)).toEqual(['a', 'b']);
    expect(markViewed).not.toHaveBeenCalledWith('missing');
  });

  it('does not restore a selection after its fetch fails', async () => {
    const reply = deferred<Session>();
    getSession.mockImplementationOnce(async () => {
      await reply.promise;
      throw new Error('Disconnected');
    });
    const selecting = useSessionStore.getState().setActiveSession('missing');
    await useSessionStore.getState().setActiveSession('b');
    reply.resolve(session());
    await selecting;
    expect(useSessionStore.getState().getActiveSession()?.id).toBe('b');
  });

  it('marks a fetched main-repo session viewed once, with initialized output', async () => {
    getSession.mockResolvedValueOnce({ success: true, data: session({ id: 'main', isMainRepo: true }) });
    await useSessionStore.getState().setActiveSession('main');
    expect(useSessionStore.getState().getActiveSession()).toMatchObject({ id: 'main', output: [], jsonMessages: [] });
    await useSessionStore.getState().setActiveSession('main');
    expect(markViewed).toHaveBeenCalledExactlyOnceWith('main');
  });

  it('marks an uncached session viewed when reselected before its data arrives', async () => {
    const first = deferred<{ success: boolean; data: Session }>();
    getSession.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ success: false });
    const selecting = useSessionStore.getState().setActiveSession('missing');
    const reselecting = useSessionStore.getState().setActiveSession('missing');
    first.resolve({ success: true, data: session({ id: 'missing', name: 'Current data' }) });
    await Promise.all([selecting, reselecting]);
    expect(useSessionStore.getState().getActiveSession()?.name).toBe('Current data');
    expect(getSession).toHaveBeenCalledExactlyOnceWith('missing');
    expect(markViewed).toHaveBeenCalledExactlyOnceWith('missing');
  });

  it('starts a fresh fetch when returning to an uncached session after navigating away', async () => {
    const first = deferred<{ success: boolean; data: Session }>();
    const second = deferred<{ success: boolean; data: Session }>();
    getSession.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const selecting = useSessionStore.getState().setActiveSession('missing');
    await useSessionStore.getState().setActiveSession(null);
    const returning = useSessionStore.getState().setActiveSession('missing');
    first.resolve({ success: true, data: session({ id: 'missing', name: 'Old host' }) });
    await selecting;
    expect(useSessionStore.getState().getActiveSession()).toBeUndefined();
    second.resolve({ success: true, data: session({ id: 'missing', name: 'Current host' }) });
    await returning;
    expect(useSessionStore.getState().getActiveSession()?.name).toBe('Current host');
    expect(markViewed).toHaveBeenCalledExactlyOnceWith('missing');
  });

  it('leaves the open Pane as it is when it is selected again', async () => {
    await useSessionStore.getState().setActiveSession('a');
    const revision = useSessionStore.getState().selectionRevision;
    invoke.mockClear();
    await useSessionStore.getState().setActiveSession('a');
    // A new revision would reload the Pane's panels and remount its chat (#1384).
    expect(useSessionStore.getState().selectionRevision).toBe(revision);
    expect(invoke).not.toHaveBeenCalled();
    expect(getSession).not.toHaveBeenCalled();
  });

  it('leaves an open main-repo Pane as it is when it is selected again', async () => {
    const main = session({ id: 'main', isMainRepo: true });
    useSessionStore.setState({ sessions: [main], activeSessionId: null });
    await useSessionStore.getState().setActiveSession('main');
    const { selectionRevision } = useSessionStore.getState();
    const opened = useSessionStore.getState().getActiveSession();
    await useSessionStore.getState().setActiveSession('main');
    expect(useSessionStore.getState().selectionRevision).toBe(selectionRevision);
    expect(useSessionStore.getState().getActiveSession()).toBe(opened);
  });

  it('retries the open Pane when it is selected again after its fetch failed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      getSession.mockResolvedValueOnce({ success: false })
        .mockResolvedValueOnce({ success: true, data: session({ id: 'missing', name: 'Back' }) });
      await useSessionStore.getState().setActiveSession('missing');
      const revision = useSessionStore.getState().selectionRevision;
      await useSessionStore.getState().setActiveSession('missing');
      expect(useSessionStore.getState().selectionRevision).toBeGreaterThan(revision);
      expect(useSessionStore.getState().selectionError).toBeNull();
      expect(useSessionStore.getState().getActiveSession()?.name).toBe('Back');
    } finally {
      error.mockRestore();
    }
  });

  it.each(['not-found', 'disconnected'])('keeps an uncached selection and error when its current fetch fails: %s', async (failure) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      if (failure === 'disconnected') getSession.mockRejectedValueOnce(new Error('Disconnected'));
      else getSession.mockResolvedValueOnce({ success: false });
      await useSessionStore.getState().setActiveSession('missing');
      expect(useSessionStore.getState().activeSessionId).toBe('missing');
      expect(useSessionStore.getState().selectionError).toBeTruthy();
      expect(useSessionStore.getState().getActiveSession()).toBeUndefined();
      expect(markViewed).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});

describe('sessionStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useSessionStore.setState({
      sessions: [],
      activeSessionId: null,
      isLoaded: false,
      terminalOutput: {},
      deletingSessionIds: new Set(),
      gitStatusLoading: new Set(),
      activeSpotlights: new Map(),
    });
  });

  afterEach(() => {
    useSessionStore.getState().invalidateHost();
    vi.useRealTimers();
  });

  it('keeps the current pane when another client or an agent creates one', () => {
    useSessionStore.setState({ activeSessionId: 'session-existing' });

    useSessionStore.getState().addSession(session({ id: 'session-elsewhere', activateOnCreate: true }), opensWhenCreated(undefined));
    useSessionStore.getState().addSession(session({ id: 'session-foreign', activateOnCreate: true, clientRequestId: 'another-client' }), opensWhenCreated('another-client'));

    const state = useSessionStore.getState();
    expect(state.sessions.map(created => created.id)).toEqual(['session-foreign', 'session-elsewhere']);
    expect(state.activeSessionId).toBe('session-existing');
  });

  it('switches to a pane this desktop created', async () => {
    const create = vi.fn().mockResolvedValue({ success: true, data: { jobId: 1 } });
    vi.stubGlobal('window', { electronAPI: { sessions: { create } } });
    vi.stubGlobal('crypto', { randomUUID: () => 'request-1' });
    try {
      useSessionStore.setState({ activeSessionId: 'session-existing' });
      await useSessionStore.getState().createSession({ prompt: '', worktreeTemplate: 'mine', count: 1 });

      // The host echoes the request id on session:created.
      useSessionStore.getState().addSession(session({ id: 'session-mine', clientRequestId: 'request-1' }), opensWhenCreated('request-1'));

      expect(create).toHaveBeenCalledWith(expect.objectContaining({ clientRequestId: 'request-1' }));
      expect(useSessionStore.getState().activeSessionId).toBe('session-mine');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opens its own new pane cleanly over one that failed to open, and only lists one told not to open', async () => {
    const get = vi.fn().mockResolvedValue({ success: false, error: 'This Pane is gone' });
    vi.stubGlobal('window', { dispatchEvent: vi.fn(), electronAPI: { invoke: vi.fn().mockResolvedValue({ success: true }), sessions: { get } } });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await useSessionStore.getState().setActiveSession('gone');
      const failed = useSessionStore.getState();
      expect(failed.selectionError).toBe('This Pane is gone');

      failed.addSession(session({ id: 'left-alone' }), false);
      expect(useSessionStore.getState()).toMatchObject({ activeSessionId: 'gone', selectionError: 'This Pane is gone', selectionRevision: failed.selectionRevision });

      failed.addSession(session({ id: 'mine' }), true);
      expect(useSessionStore.getState()).toMatchObject({ activeSessionId: 'mine', selectionError: null });
      expect(useSessionStore.getState().selectionRevision).toBeGreaterThan(failed.selectionRevision);

      // A Pane that failed to open takes its error with it when it is deleted.
      await failed.setActiveSession('gone');
      failed.deleteSession({ id: 'gone' });
      expect(useSessionStore.getState()).toMatchObject({ activeSessionId: null, selectionError: null });
    } finally {
      quiet.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('retains the latest output and JSON messages independently in chronological order', () => {
    const target = session();
    const other = session({ id: 'other' });
    useSessionStore.setState({ sessions: [target, other] });
    const outputs: SessionOutput[] = [];
    for (let i = 0; i < 1000; i++) {
      outputs.push({ sessionId: target.id, type: i % 2 ? 'stderr' : 'stdout', data: `line-${i}`, timestamp: '' });
      outputs.push({ sessionId: target.id, type: 'json', data: { type: 'assistant', text: `message-${i}`, timestamp: '' }, timestamp: '2026-09-06T00:00:00.000Z' });
    }
    const original = outputs.slice();

    useSessionStore.getState().setSessionOutputs(target.id, outputs);

    const state = useSessionStore.getState();
    const updated = state.sessions[0];
    expect(updated.output).toEqual(Array.from({ length: 300 }, (_, i) => `line-${i + 700}`));
    expect(updated.jsonMessages.map(message => message.text)).toEqual(Array.from({ length: 100 }, (_, i) => `message-${i + 900}`));
    expect(updated.jsonMessages[99].timestamp).toBe('2026-09-06T00:00:00.000Z');
    expect(state.sessions[1]).toBe(other);
    expect(target.output).toEqual([]);
    expect(outputs).toEqual(original);
  });

  it('keeps sparse message categories even when the other category fills first', () => {
    useSessionStore.setState({ sessions: [session()] });
    const outputs: SessionOutput[] = [{
      sessionId: 'session-new', type: 'json', data: { type: 'user', text: 'initial prompt', timestamp: '' }, timestamp: '',
    }];
    for (let i = 0; i < 1000; i++) {
      outputs.push({ sessionId: 'session-new', type: 'stdout', data: `line-${i}`, timestamp: '' });
    }

    useSessionStore.getState().setSessionOutputs('session-new', outputs);

    const updated = useSessionStore.getState().sessions[0];
    expect(updated?.output).toEqual(Array.from({ length: 300 }, (_, i) => `line-${i + 700}`));
    expect(updated?.jsonMessages.map(message => message.text)).toEqual(['initial prompt']);
    useSessionStore.getState().setSessionOutputs('session-new', []);
    expect(useSessionStore.getState().sessions[0].output).toEqual([]);
    expect(useSessionStore.getState().sessions[0].jsonMessages).toEqual([]);
  });

  it('ignores history that arrives after its session has been deleted', () => {
    const before = useSessionStore.getState();
    const listener = vi.fn();
    const unsubscribe = useSessionStore.subscribe(listener);
    try {
      before.setSessionOutputs('deleted-session', [{ sessionId: 'deleted-session', type: 'stdout', data: 'late output', timestamp: '' }]);
      expect(useSessionStore.getState()).toBe(before);
      expect(listener).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  describe('git status batches', () => {
    const changes = vi.fn();
    let unsubscribe: () => void;
    const shown = () => useSessionStore.getState().sessions.map(item => [item.id, item.gitStatus?.state]);

    beforeEach(() => {
      useSessionStore.setState({ sessions: [session({ id: 'a' }), session({ id: 'b' })] });
      changes.mockReset();
      unsubscribe = useSessionStore.subscribe(changes);
    });
    afterEach(() => unsubscribe());

    it('tells subscribers once about statuses and loading marks that arrive together', () => {
      const store = useSessionStore.getState();
      store.setGitStatusLoading('a', true);
      store.setGitStatusLoading('b', true);
      store.updateSessionGitStatus('a', { state: 'clean' });
      store.updateSessionGitStatus('a', { state: 'modified' });
      vi.advanceTimersByTime(49);
      expect(changes).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(changes).toHaveBeenCalledOnce();
      expect(shown()).toEqual([['a', 'modified'], ['b', undefined]]);
      // A status ends its own Pane's loading.
      expect([...useSessionStore.getState().gitStatusLoading]).toEqual(['b']);
    });

    it('waits 50 ms from the latest status', () => {
      const store = useSessionStore.getState();
      store.updateSessionGitStatus('a', { state: 'clean' });
      vi.advanceTimersByTime(40);
      store.updateSessionGitStatus('b', { state: 'clean' });
      vi.advanceTimersByTime(40);
      expect(changes).not.toHaveBeenCalled();
      vi.advanceTimersByTime(10);
      expect(shown()).toEqual([['a', 'clean'], ['b', 'clean']]);
    });

    it('drops what the last host sent when the host changes, and works for the next one', () => {
      const store = useSessionStore.getState();
      store.updateSessionGitStatus('a', { state: 'conflict' });
      store.setGitStatusLoading('b', true);
      store.invalidateHost();
      useSessionStore.setState({ sessions: [session({ id: 'a' }), session({ id: 'b' })] });
      store.updateSessionGitStatus('b', { state: 'clean' });
      vi.advanceTimersByTime(1000);
      expect(shown()).toEqual([['a', undefined], ['b', 'clean']]);
      expect(useSessionStore.getState().gitStatusLoading.size).toBe(0);
    });

    it('applies a batch from the host at once, over an older status still waiting', () => {
      const store = useSessionStore.getState();
      store.updateSessionGitStatus('a', { state: 'modified' });
      store.setGitStatusLoadingBatch([{ sessionId: 'a', loading: true }, { sessionId: 'b', loading: true }]);
      store.updateSessionGitStatusBatch([{ sessionId: 'a', status: { state: 'clean' } }]);
      expect(shown()).toEqual([['a', 'clean'], ['b', undefined]]);
      vi.advanceTimersByTime(1000);
      expect(shown()).toEqual([['a', 'clean'], ['b', undefined]]);
      expect([...useSessionStore.getState().gitStatusLoading]).toEqual(['b']);
    });

    it('tells nobody when a batch changes nothing', () => {
      const store = useSessionStore.getState();
      store.updateSessionGitStatusBatch([{ sessionId: 'a', status: { state: 'clean', lastChecked: '1' } }]);
      changes.mockReset();
      store.updateSessionGitStatusBatch([{ sessionId: 'a', status: { state: 'clean', lastChecked: '2' } }]);
      store.setGitStatusLoadingBatch([]);
      expect(changes).not.toHaveBeenCalled();
    });
  });
});

describe('the open repository Pane across a new Pane list', () => {
  // The host's list (sessions:get-all, sessions-loaded) leaves out repository Panes.
  const main = session({ id: 'main', isMainRepo: true, name: 'Repository', output: ['kept line'] });
  const listed = [session({ id: 'a' }), session({ id: 'b' })];

  beforeEach(() => {
    vi.useFakeTimers();
    useSessionStore.setState({ sessions: [main, session({ id: 'a' })], activeSessionId: 'main', gitStatusLoading: new Set() });
  });

  afterEach(() => vi.useRealTimers());

  it.each(['loadSessions', 'setSessions'] as const)('keeps showing live status, git status and output after %s', (replaceList) => {
    useSessionStore.getState()[replaceList](listed);
    expect(useSessionStore.getState().sessions.map(pane => pane.id)).toEqual(['a', 'b', 'main']);

    const gitStatus: GitStatus = { state: 'modified', filesChanged: 3 };
    useSessionStore.getState().updateSession({ ...main, status: 'running', name: 'Renamed', output: [] });
    useSessionStore.getState().updateSessionGitStatus('main', gitStatus);
    vi.advanceTimersByTime(50);
    useSessionStore.getState().addSessionOutput({ sessionId: 'main', type: 'stdout', data: 'new line', timestamp: '2026-01-01T00:00:00.000Z' });

    expect(useSessionStore.getState().getActiveSession()).toMatchObject({
      id: 'main', status: 'running', name: 'Renamed', gitStatus, output: ['kept line', 'new line'],
    });
  });

  it.each(['loadSessions', 'setSessions'] as const)('takes the host\'s copy when %s lists the Pane', (replaceList) => {
    useSessionStore.getState()[replaceList]([...listed, { ...main, name: 'From the host' }]);
    expect(useSessionStore.getState().sessions.map(pane => pane.id)).toEqual(['a', 'b', 'main']);
    expect(useSessionStore.getState().getActiveSession()?.name).toBe('From the host');
  });

  it('drops a repository Pane that is not open, and one deleted or archived while open', () => {
    useSessionStore.setState({ activeSessionId: 'a' });
    useSessionStore.getState().loadSessions(listed);
    expect(useSessionStore.getState().sessions.map(pane => pane.id)).toEqual(['a', 'b']);

    useSessionStore.setState({ sessions: [main, ...listed], activeSessionId: 'main' });
    // An archive reaches the renderer as session:deleted.
    useSessionStore.getState().deleteSession({ id: 'main' });
    useSessionStore.getState().loadSessions(listed);
    expect(useSessionStore.getState().activeSessionId).toBeNull();
    expect(useSessionStore.getState().getActiveSession()).toBeUndefined();
    expect(useSessionStore.getState().sessions.map(pane => pane.id)).toEqual(['a', 'b']);
  });
});

describe('a kept repository Pane the host no longer has', () => {
  const getSession = vi.fn();

  beforeEach(() => {
    getSession.mockReset();
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn(),
      electronAPI: { invoke: vi.fn().mockResolvedValue({ success: true }), sessions: { get: getSession, markViewed: vi.fn().mockResolvedValue({ success: true }) } },
    });
    useSessionStore.setState({
      sessions: [session({ id: 'main', isMainRepo: true, projectId: 1 }), session({ id: 'a', projectId: 1 })],
      activeSessionId: 'main', selectionError: null,
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('leaves the list when the resync removes it, and selecting it again asks the host', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      // A resync: the new list keeps the open repository Pane, then the host says it is gone.
      useSessionStore.getState().loadSessions([session({ id: 'a', projectId: 1 })]);
      expect(useSessionStore.getState().sessions.map(pane => pane.id)).toContain('main');
      useSessionStore.getState().deleteSession({ id: 'main' });

      expect(useSessionStore.getState().activeSessionId).toBeNull();
      expect(useSessionStore.getState().sessions.map(pane => pane.id)).toEqual(['a']);

      getSession.mockResolvedValueOnce({ success: false, error: 'Session not found' });
      await useSessionStore.getState().setActiveSession('main');
      expect(getSession).toHaveBeenCalledExactlyOnceWith('main');
      expect(useSessionStore.getState().selectionError).toBe('Session not found');
      expect(useSessionStore.getState().getActiveSession()).toBeUndefined();
    } finally {
      error.mockRestore();
    }
  });
});

describe('moving a Pane within its project', () => {
  const reorderInProject = vi.fn();
  const ids = () => groupSessionsByProject(useSessionStore.getState().sessions).get(1)?.map(item => item.id);

  beforeEach(() => {
    reorderInProject.mockReset();
    vi.stubGlobal('window', { dispatchEvent: vi.fn(), electronAPI: { sessions: { reorderInProject } } });
    useSessionStore.setState({
      sessions: [
        session({ id: 'c', projectId: 1, displayOrder: 2 }),
        session({ id: 'b', projectId: 1, displayOrder: 1 }),
        session({ id: 'a', projectId: 1, displayOrder: 0 }),
        session({ id: 'other', projectId: 2, displayOrder: 0 }),
      ],
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows the new order at once and sends it to the host', async () => {
    let answer: (value: { success: boolean }) => void = () => undefined;
    reorderInProject.mockReturnValue(new Promise(resolve => { answer = resolve; }));

    const saving = useSessionStore.getState().reorderPanes(1, ['b', 'c', 'a']);
    expect(ids()).toEqual(['b', 'c', 'a']);
    answer({ success: true });
    await saving;

    expect(reorderInProject).toHaveBeenCalledWith(1, ['b', 'c', 'a']);
    expect(ids()).toEqual(['b', 'c', 'a']);
  });

  it('keeps a newer saved move when an older move fails afterwards', async () => {
    const replies: Array<(value: { success: boolean; error?: string }) => void> = [];
    reorderInProject.mockImplementation(() => new Promise(resolve => { replies.push(resolve); }));

    const first = useSessionStore.getState().reorderPanes(1, ['b', 'c', 'a']);
    const second = useSessionStore.getState().reorderPanes(1, ['a', 'b', 'c']);
    replies[1]({ success: true });
    await second;
    replies[0]({ success: false, error: 'The connection dropped.' });

    await expect(first).rejects.toThrow(/connection dropped/);
    expect(ids()).toEqual(['a', 'b', 'c']);
  });

  it('puts the list back to the last saved order when the newest move fails', async () => {
    const replies: Array<(value: { success: boolean; error?: string }) => void> = [];
    reorderInProject.mockImplementation(() => new Promise(resolve => { replies.push(resolve); }));

    const first = useSessionStore.getState().reorderPanes(1, ['b', 'c', 'a']);
    const second = useSessionStore.getState().reorderPanes(1, ['a', 'b', 'c']);
    replies[0]({ success: true });
    await first;
    replies[1]({ success: false, error: 'The connection dropped.' });

    await expect(second).rejects.toThrow(/connection dropped/);
    expect(ids()).toEqual(['b', 'c', 'a']);
  });

  it('puts the list back and says why when the host does not save it', async () => {
    reorderInProject.mockResolvedValue({ success: false, error: 'build-box runs an older Pane that does not have this command (sessions:reorder-in-project). Nothing was changed. Next: Update Pane on build-box' });

    await expect(useSessionStore.getState().reorderPanes(1, ['a', 'b', 'c'])).rejects.toThrow(/older Pane/);
    expect(ids()).toEqual(['c', 'b', 'a']);
  });
});
