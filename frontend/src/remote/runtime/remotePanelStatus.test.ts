import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteDaemonEventEnvelope } from '../../../../shared/types/remoteDaemon';
import type { JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { usePanelStore } from '../../stores/panelStore';
import { useRemoteSessionStore } from '../stores/remoteSessionStore';
import type { RemoteBrowserConnectionState } from './remoteDaemonBrowserClient';
import { subscribeRemotePanelStatus } from './remotePanelStatus';
import { useSessionActivityStore } from '../../services/sessionActivitySync';

type Reply = (value: JsonValue) => void;

let emit: (event: RemoteDaemonEventEnvelope) => void;
let setConnection: (status: RemoteBrowserConnectionState['status']) => void;
let replies: Reply[];
let activityReplies: JsonValue[] = [];
let cleanup: () => void;

const statusEvent = (panelId: string, sessionId: string, state: string, workedVisibly = state === 'idle'): RemoteDaemonEventEnvelope => ({
  channel: 'panel:agentStatus',
  args: [{ panelId, sessionId, state, reason: null, workedVisibly }],
  timestamp: '2026-10-08T00:00:00.000Z',
});
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const paneStatus = (sessionId: string) => usePanelStore.getState().getSessionAgentState(sessionId);
const isDone = (sessionId: string) => usePanelStore.getState().hasUnviewedCompletedActivity(sessionId);

// Like the real client, the adapter reports its current connection on subscribe.
function subscribe(initial: RemoteBrowserConnectionState['status']) {
  replies = [];
  const listeners: Array<typeof emit> = [];
  emit = event => listeners.forEach(listener => listener(event));
  const statusListeners: Array<(state: RemoteBrowserConnectionState) => void> = [];
  let current = initial;
  setConnection = status => { current = status; statusListeners.forEach(listener => listener({ status, lastError: null, lastSeenAt: null })); };
  const adapter = {
    onEvent: (listener: typeof emit) => { listeners.push(listener); return vi.fn(); },
    onStatus: (listener: (state: RemoteBrowserConnectionState) => void) => {
      statusListeners.push(listener);
      listener({ status: current, lastError: null, lastSeenAt: null });
      return vi.fn();
    },
    // The adapter unwraps the host's { success, data } envelope.
    invoke: vi.fn((channel: string): Promise<JsonValue> => channel === 'panels:agent-statuses'
      ? new Promise(resolve => replies.push(resolve))
      : Promise.resolve(activityReplies.shift() ?? [])),
  };
  cleanup = subscribeRemotePanelStatus(adapter);
}

beforeEach(() => {
  usePanelStore.setState({ agentStatus: {}, agentStatusSession: {}, activityStatus: {}, unviewedCompletedActivity: {} });
  useRemoteSessionStore.getState().reset();
  useRemoteSessionStore.getState().selectSession('P');
  subscribe('connected');
});

afterEach(() => cleanup());

describe('remote panel status', () => {
  it('reads each Session\'s activity from the host, and clears it for the next host', async () => {
    cleanup();
    activityReplies = [[{ sessionId: 's1', state: 'working', workingPanes: 1 }]];
    subscribe('connected');
    await flush();
    expect(useSessionActivityStore.getState().activity.s1?.state).toBe('working');
    emit({ channel: 'orchestration-sessions:activity', args: [{ sessionId: 's1', state: 'idle', workingPanes: 0 }], timestamp: '2026-10-08T00:00:00.000Z' });
    expect(useSessionActivityStore.getState().activity.s1?.state).toBe('idle');
    cleanup();
    expect(useSessionActivityStore.getState().activity).toEqual({});
    subscribe('connected');
  });

  it('shows each Session idle while the connection is down, then the host\'s answer again', async () => {
    cleanup();
    activityReplies = [[{ sessionId: 's1', state: 'working', workingPanes: 1 }], [{ sessionId: 's1', state: 'working', workingPanes: 1 }]];
    subscribe('connected');
    await flush();
    expect(useSessionActivityStore.getState().activity.s1?.state).toBe('working');
    setConnection('reconnecting');
    expect(useSessionActivityStore.getState().activity).toEqual({});
    setConnection('connected');
    await flush();
    expect(useSessionActivityStore.getState().activity.s1?.state).toBe('working');
  });

  it('shows a Pane that was already blocked before any status event arrives', async () => {
    replies[0]([{ sessionId: 'P', panelId: 'p1', state: 'blocked' }]);
    await flush();
    expect(paneStatus('P')).toBe('blocked');
  });

  it('keeps a live event that arrives while the baseline is being read', async () => {
    emit(statusEvent('p1', 'P', 'working'));
    replies[0]([{ sessionId: 'P', panelId: 'p1', state: 'blocked' }]);
    await flush();
    expect(paneStatus('P')).toBe('working');
  });

  it('rereads the baseline after the stream drops, so a missed change shows without a reload', async () => {
    setConnection('connected');
    replies[0]([{ sessionId: 'P', panelId: 'p1', state: 'blocked' }]);
    await flush();
    setConnection('reconnecting');
    setConnection('connected');
    replies[1]([{ sessionId: 'P', panelId: 'p1', state: 'idle' }]);
    await flush();
    expect(paneStatus('P')).toBe('idle');
  });

  it('rereads the baseline once the first stream opens, so a change before it opened shows', async () => {
    cleanup();
    subscribe('connecting');
    replies[0]([{ sessionId: 'P', panelId: 'p1', state: 'working' }]);
    await flush();
    setConnection('connected');
    replies[1]([{ sessionId: 'P', panelId: 'p1', state: 'blocked' }]);
    await flush();
    expect(paneStatus('P')).toBe('blocked');
  });

  it('marks a Pane done only on a client that was elsewhere, until that client opens it', async () => {
    replies[0]([]);
    await flush();
    emit(statusEvent('q1', 'Q', 'working'));
    emit(statusEvent('p1', 'P', 'working'));
    emit(statusEvent('q1', 'Q', 'idle'));
    emit(statusEvent('p1', 'P', 'idle'));
    expect(isDone('Q')).toBe(true);
    expect(isDone('P')).toBe(false);
    useRemoteSessionStore.getState().selectSession('Q');
    expect(isDone('Q')).toBe(false);
  });

  it('does not call a Pane done when no agent was seen working there (#1028)', async () => {
    replies[0]([]);
    await flush();
    emit(statusEvent('q1', 'Q', 'working'));
    emit(statusEvent('q1', 'Q', 'idle', false));
    expect(paneStatus('Q')).toBe('idle');
    expect(isDone('Q')).toBe(false);
  });

  it('forgets the previous host when the client disconnects', async () => {
    replies[0]([{ sessionId: 'P', panelId: 'p1', state: 'working' }]);
    await flush();
    cleanup();
    expect(paneStatus('P')).toBe('unknown');
  });

  it('keeps Ready through a reload, and marks a Pane that finished while the page was away', async () => {
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value), removeItem: (key: string) => void saved.delete(key) });
    const page = async (agents: JsonValue) => {
      cleanup();
      useRemoteSessionStore.getState().reset('ready-host');
      subscribe('connected');
      replies[0](agents);
      await flush();
    };
    const agents = (q: string, r: string, s: string) => [
      { sessionId: 'Q', panelId: 'q1', state: q }, { sessionId: 'R', panelId: 'r1', state: r }, { sessionId: 'S', panelId: 's1', state: s },
    ];
    await page(agents('working', 'working', 'idle'));
    emit(statusEvent('q1', 'Q', 'idle'));
    expect(isDone('Q')).toBe(true);

    await page(agents('idle', 'idle', 'idle'));
    expect([isDone('Q'), isDone('R'), isDone('S')]).toEqual([true, true, false]);

    // Opened, it is read here for good.
    useRemoteSessionStore.getState().selectSession('Q');
    await page(agents('idle', 'idle', 'idle'));
    expect([isDone('Q'), isDone('R')]).toEqual([false, true]);
    vi.unstubAllGlobals();
  });
});
