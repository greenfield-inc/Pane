import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import { usePanelStore } from '../stores/panelStore';
import { subscribePanelStatus } from './panelStatusSync';
import { useSessionStore } from '../stores/sessionStore';
import { useAttentionInboxStore } from '../stores/attentionInboxStore';
import type { JsonValue } from '../../../shared/validation/boundaryDecoder';

let status: (event: PanelAgentStatusEvent) => void;
let deleted: (event: { panelId: string; sessionId: string }) => void;
let activity: (event: { panelId: string; sessionId: string; status: 'idle'; lastActivityAt: string }) => void;
let archived: (session: { id: string }) => void;
let resync: () => void;
let replies: Array<(value: JsonValue) => void>;
let cleanup: () => void;

const snapshot = (state: string) => ({ success: true, data: [{ sessionId: 's', panelId: 'p', state }] });
const event = (state: PanelAgentStatusEvent['state']) => ({ panelId: 'p', sessionId: 's', state, reason: null });
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  useAttentionInboxStore.setState({ marks: {} });
  usePanelStore.setState({ panels: {}, activityStatus: {}, agentStatus: {}, agentStatusSession: {}, unviewedCompletedActivity: {}, finishedWhileBusy: {}, agentStatusSnapshotVersion: 0, lastFinish: null });
  useSessionStore.setState({ sessions: [], activeSessionId: 'foreground' });
  replies = [];
  vi.stubGlobal('window', { electronAPI: {
    invoke: vi.fn(() => new Promise(resolve => replies.push(resolve))),
    events: {
      onPanelActivityStatus: (callback: typeof activity) => { activity = callback; return vi.fn(); },
      onPanelAgentStatus: (callback: typeof status) => { status = callback; return vi.fn(); },
      onSessionDeleted: (callback: typeof archived) => { archived = callback; return vi.fn(); },
      onPanelDeleted: (callback: typeof deleted) => { deleted = callback; return vi.fn(); },
      onRemoteDaemonResyncRequested: (callback: typeof resync) => { resync = callback; return vi.fn(); },
    },
  } });
  cleanup = subscribePanelStatus();
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('panel status synchronization', () => {
  it('hydrates an already-running background panel and repairs a missed transition on reconnect', async () => {
    replies[0](snapshot('working'));
    await flush();
    expect(usePanelStore.getState().getSessionAgentState('s')).toBe('working');
    expect(usePanelStore.getState().getPanelActivityStatus('p')).toBe('active');
    resync();
    replies[1](snapshot('idle'));
    await flush();
    expect(usePanelStore.getState().getPanelAgentState('p')).toBe('idle');
    expect(usePanelStore.getState().getSessionAgentState('s')).toBe('idle');
    expect(usePanelStore.getState().getPanelActivityStatus('p')).toBe('idle');
    expect(usePanelStore.getState().hasUnviewedCompletedActivity('s')).toBe(false);
    expect(usePanelStore.getState().agentStatusSnapshotVersion).toBe(2);
  });

  it('keeps why a tab couldn\'t start only while that is what stops it', async () => {
    replies[0]({ success: true, data: [{ sessionId: 's', panelId: 'p', state: 'blocked', couldNotStart: 'Signed out.' }] });
    await flush();
    expect(usePanelStore.getState().couldNotStart).toEqual({ p: 'Signed out.' });
    status(event('blocked'));
    expect(usePanelStore.getState().couldNotStart).toEqual({});
    status({ ...event('blocked'), couldNotStart: 'Not installed.' });
    expect(usePanelStore.getState().couldNotStart).toEqual({ p: 'Not installed.' });
  });

  it('keeps newer events over an older snapshot, including repeated same-state events', async () => {
    status(event('working'));
    replies[0](snapshot('idle'));
    await flush();
    expect(usePanelStore.getState().getPanelAgentState('p')).toBe('working');
    resync();
    status(event('working'));
    replies[1](snapshot('blocked'));
    await flush();
    expect(usePanelStore.getState().getPanelAgentState('p')).toBe('working');
  });

  it('removes a background panel and ignores its late exit and pending snapshot', async () => {
    status(event('working'));
    deleted({ panelId: 'p', sessionId: 's' });
    status({ ...event('idle'), reason: 'exit' });
    replies[0](snapshot('working'));
    await flush();
    expect(usePanelStore.getState().getPanelAgentState('p')).toBeUndefined();
    expect(usePanelStore.getState().getSessionAgentState('s')).toBe('unknown');
    expect(usePanelStore.getState().hasUnviewedCompletedActivity('s')).toBe(false);
  });

  it('ignores terminal activity during teardown of an archived Pane', () => {
    archived({ id: 's' });
    activity({ sessionId: 's', panelId: 'p', status: 'idle', lastActivityAt: '2026-01-01T00:00:00Z' });
    expect(usePanelStore.getState().activityStatus.p).toBeUndefined();
    expect(usePanelStore.getState().lastActivityAt.p).toBeUndefined();
  });

  it('ignores events and pending baseline rows after archive until the Pane returns', async () => {
    status(event('working'));
    resync();
    archived({ id: 's' });
    replies[1](snapshot('blocked'));
    await flush();
    expect(usePanelStore.getState().getPanelAgentState('p')).toBeUndefined();
    status({ ...event('idle'), reason: 'exit' });
    status(event('blocked'));
    expect(usePanelStore.getState().getSessionAgentState('s')).toBe('unknown');
  });

  it('rejects a pre-archive baseline even when the Pane returns before the reply', async () => {
    archived({ id: 's' });
    useSessionStore.getState().setSessions([{
      id: 's', name: 'Restored', worktreePath: '/repo', prompt: '', status: 'stopped',
      createdAt: '2026-01-01T00:00:00Z', output: [], jsonMessages: [],
    }]);
    replies[0](snapshot('blocked'));
    await flush();
    expect(usePanelStore.getState().getSessionAgentState('s')).toBe('unknown');
    status(event('working'));
    expect(usePanelStore.getState().getSessionAgentState('s')).toBe('working');
  });

  it('prunes statuses missing from a successful snapshot', async () => {
    replies[0](snapshot('working'));
    await flush();
    resync();
    replies[1]({ success: true, data: [] });
    await flush();
    expect(usePanelStore.getState().getPanelAgentState('p')).toBeUndefined();
  });

  it('ignores obsolete requests and replies after unsubscription', async () => {
    resync();
    replies[1](snapshot('idle'));
    await flush();
    replies[0](snapshot('working'));
    await flush();
    expect(usePanelStore.getState().getPanelAgentState('p')).toBe('idle');
    resync();
    cleanup();
    replies[2](snapshot('working'));
    await flush();
    expect(usePanelStore.getState().getPanelAgentState('p')).toBe('idle');
  });

  it('allows a new snapshot to restore an ID recreated while disconnected', async () => {
    deleted({ panelId: 'p', sessionId: 's' });
    replies[0](snapshot('working'));
    await flush();
    resync();
    replies[1](snapshot('idle'));
    await flush();
    status(event('working'));
    expect(usePanelStore.getState().getPanelAgentState('p')).toBe('working');
  });

  it('keeps known status if snapshot validation fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    status(event('working'));
    replies[0]({ ok: false });
    await flush();
    expect(usePanelStore.getState().getPanelAgentState('p')).toBe('working');
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it.each(['exit', 'destroyed', 'pty_host_restart'])('silently clears working state on %s', async reason => {
    replies[0](snapshot('working'));
    await flush();
    const baseline = usePanelStore.getState().agentStatusSnapshotVersion;
    status({ ...event('idle'), reason, workedVisibly: true });
    expect(usePanelStore.getState().getPanelAgentState('p')).toBe('idle');
    expect(useAttentionInboxStore.getState().marks.s).toBeUndefined();
    expect(usePanelStore.getState().hasUnviewedCompletedActivity('s')).toBe(false);
    expect(usePanelStore.getState().agentStatusSnapshotVersion).toBe(baseline + 1);
    // The next lifetime can still produce a real completion.
    status(event('working'));
    status({ ...event('idle'), workedVisibly: true });
    expect(usePanelStore.getState().hasUnviewedCompletedActivity('s')).toBe(true);
    expect(useAttentionInboxStore.getState().marks.s).toBe('finished');
  });

  it('marks real live completion unseen after hydration', async () => {
    replies[0](snapshot('idle'));
    await flush();
    status(event('working'));
    status({ ...event('idle'), workedVisibly: true });
    expect(usePanelStore.getState().hasUnviewedCompletedActivity('s')).toBe(true);
    expect(usePanelStore.getState().lastFinish).toEqual({ panelId: 'p' });
  });

  it('says nothing finished when no agent was seen working: a new terminal, a plain command, a redraw (#1028)', async () => {
    replies[0](snapshot('idle'));
    await flush();
    for (const workedVisibly of [false, undefined]) {
      status(event('working'));
      status({ ...event('idle'), workedVisibly });
    }
    expect(usePanelStore.getState().getPanelAgentState('p')).toBe('idle');
    expect(usePanelStore.getState().hasUnviewedCompletedActivity('s')).toBe(false);
    expect(usePanelStore.getState().lastFinish).toBeNull();
  });

  describe('an agent that finishes while another tab keeps its Pane busy', () => {
    const shell = (state: PanelAgentStatusEvent['state'], reason: string | null = null) => status({ panelId: 'shell', sessionId: 's', state, reason, workedVisibly: state === 'idle' ? false : undefined });
    const done = () => usePanelStore.getState().hasUnviewedCompletedActivity('s');
    beforeEach(async () => {
      replies[0](snapshot('idle'));
      await flush();
      status(event('working'));
      shell('working');
      status({ ...event('idle'), workedVisibly: true });
      expect(done()).toBe(false);
    });

    it('marks the Pane done once that tab settles', () => {
      shell('idle');
      expect(done()).toBe(true);
    });

    it.each(['ends', 'is closed'])('marks the Pane done once that tab %s', how => {
      if (how === 'ends') shell('idle', 'exit');
      else deleted({ panelId: 'shell', sessionId: 's' });
      expect(done()).toBe(true);
    });

    it('marks the Pane done when that tab settled during a lost connection', async () => {
      resync();
      replies[1](snapshot('idle'));
      await flush();
      expect(done()).toBe(true);
    });

    it('marks nothing when the agent works again, and nothing for a Pane opened meanwhile', () => {
      status(event('working'));
      status({ ...event('idle'), workedVisibly: false });
      shell('idle');
      expect(done()).toBe(false);

      status(event('working'));
      shell('working');
      status({ ...event('idle'), workedVisibly: true });
      usePanelStore.getState().clearUnviewedCompletedActivity('s');
      shell('idle');
      expect(done()).toBe(false);
    });

    it('marks nothing for a finish the person watched', () => {
      shell('idle');
      usePanelStore.getState().clearUnviewedCompletedActivity('s');
      useSessionStore.setState({ activeSessionId: 's' });
      status(event('working'));
      shell('working');
      status({ ...event('idle'), workedVisibly: true });
      useSessionStore.setState({ activeSessionId: 'foreground' });
      shell('idle');
      expect(done()).toBe(false);
    });
  });

  it("marks a program's own done report unseen even when the tab already read idle", async () => {
    replies[0](snapshot('idle'));
    await flush();
    status(event('idle'));
    expect(usePanelStore.getState().hasUnviewedCompletedActivity('s')).toBe(false);
    status({ ...event('idle'), reason: 'program_status:done', workedVisibly: true });
    expect(usePanelStore.getState().hasUnviewedCompletedActivity('s')).toBe(true);
  });
});
