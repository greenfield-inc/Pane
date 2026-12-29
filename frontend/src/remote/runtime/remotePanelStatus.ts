import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { panelStatusesSchema, subscribePanelStatus } from '../../services/panelStatusSync';
import { sessionActivityListSchema, sessionActivitySchema, subscribeSessionActivity } from '../../services/sessionActivitySync';
import { usePanelStore } from '../../stores/panelStore';
import { rollupSessionAgentState } from '../../../../shared/utils/agentStatus';
import { keepReadyMarks, readyMarks } from '../utils/readyMarks';
import { useRemoteSessionStore } from '../stores/remoteSessionStore';
import type { RemoteRuntimeAdapter } from './remoteRuntimeAdapter';

const agentStatusSchema = boundary.object({
  panelId: boundary.string,
  sessionId: boundary.string,
  state: boundary.enumeration('blocked', 'working', 'idle', 'unknown'),
  reason: boundary.optional(boundary.nullable(boundary.string)),
  workedVisibly: boundary.optional(boundary.boolean),
  couldNotStart: boundary.optional(boundary.string),
});
const activityStatusSchema = boundary.object({
  panelId: boundary.string,
  status: boundary.enumeration('active', 'idle'),
  lastActivityAt: boundary.optional(boundary.string),
});
const panelRefSchema = boundary.object({ panelId: boundary.string, sessionId: boundary.string });
const createdPanelSchema = boundary.object({ id: boundary.string });

type StatusAdapter = Pick<RemoteRuntimeAdapter, 'onEvent' | 'onStatus'> & {
  invoke: (channel: 'panels:agent-statuses' | 'orchestration-sessions:activity-list') => Promise<JsonValue>;
};

/**
 * Keeps the shared panel store's agent status in step with a remote host, the
 * same way the desktop does: a baseline on subscribe and whenever a stream
 * opens, with live events winning over a read in flight. "Done" belongs to
 * this client: it clears when this client opens the Pane. It stays through a
 * reload, and a Pane last seen working that is idle when the page is back is
 * done too.
 */
export function subscribeRemotePanelStatus(adapter: StatusAdapter): () => void {
  const on = <Value>(channel: string, schema: BoundarySchema<Value>, callback: (value: Value) => void) =>
    adapter.onEvent(event => {
      if (event.channel !== channel) return;
      const value = decodeOptionalBoundary(event.args[0], schema);
      if (value) callback(value);
    });

  // The first report is the state at subscribe; a stream opening after it
  // may have missed events (the host replays none), so reread then.
  const onReconnect = (callback: () => void) => {
    let previous: string | null = null;
    return adapter.onStatus(state => {
      if (state.status === 'connected' && previous !== null && previous !== 'connected') callback();
      previous = state.status;
    });
  };

  const onDisconnect = (callback: () => void) => adapter.onStatus(state => {
    if (state.status !== 'connected') callback();
  });

  // Each Session's working/idle activity, decided by the host (a host without it reads idle).
  const unsubscribeActivity = subscribeSessionActivity({
    onActivity: callback => on('orchestration-sessions:activity', sessionActivitySchema, callback),
    onResync: onReconnect,
    onDisconnect,
    readActivity: async () => decodeBoundary(await adapter.invoke('orchestration-sessions:activity-list'), sessionActivityListSchema),
  });

  // First, so it sees what the first reading changes.
  const unsubscribeReady = followReadyMarks();

  const unsubscribeStatus = subscribePanelStatus({
    onAgentStatus: callback => on('panel:agentStatus', agentStatusSchema, event => callback({ ...event, reason: event.reason ?? null })),
    onActivityStatus: callback => on('panel:activityStatus', activityStatusSchema, callback),
    onPanelDeleted: callback => on('panel:deleted', panelRefSchema, callback),
    onPanelCreated: callback => on('panel:created', createdPanelSchema, callback),
    onResync: onReconnect,
    readStatuses: async () => decodeBoundary(await adapter.invoke('panels:agent-statuses'), panelStatusesSchema),
    viewedSessionId: () => useRemoteSessionStore.getState().selectedSessionId,
  });

  const clearViewed = (sessionId: string | null) => {
    if (sessionId) usePanelStore.getState().clearUnviewedCompletedActivity(sessionId);
  };
  clearViewed(useRemoteSessionStore.getState().selectedSessionId);
  const unsubscribeViewed = useRemoteSessionStore.subscribe((state, previous) => {
    if (state.selectedSessionId !== previous.selectedSessionId) clearViewed(state.selectedSessionId);
  });

  return () => {
    unsubscribeStatus();
    unsubscribeActivity();
    unsubscribeViewed();
    unsubscribeReady();
    // Statuses belong to this host; the next host starts from its own baseline.
    usePanelStore.setState({ agentStatus: {}, agentStatusSession: {}, couldNotStart: {}, activityStatus: {}, lastActivityAt: {}, unviewedCompletedActivity: {}, finishedWhileBusy: {} });
  };
}

/** An agent that ended has not finished its turn. */
const ENDED = new Set(['exit', 'destroyed', 'pty_host_restart']);

/**
 * Keeps this computer's Ready marks in the browser, and marks the Panes that finished while nobody was
 * listening: a reading of every agent has no reasons, so one that crashed meanwhile reads as done, as on the phone.
 */
function followReadyMarks(): () => void {
  const computer = useRemoteSessionStore.getState().hostId;
  if (computer === null) return () => undefined;
  const kept = readyMarks(computer);
  let working = new Set(kept.working);
  const { selectedSessionId } = useRemoteSessionStore.getState();
  usePanelStore.setState(state => ({
    unviewedCompletedActivity: { ...Object.fromEntries(kept.ready.filter(({ paneId }) => paneId !== selectedSessionId).map(({ paneId, at }) => [paneId, at])), ...state.unviewedCompletedActivity },
  }));
  const first = usePanelStore.getState().agentStatusSnapshotVersion;
  return usePanelStore.subscribe((state, previous) => {
    // Until the first reading nothing is known: what was kept stands.
    if (state.agentStatusSnapshotVersion === first) return;
    const stateOf = (paneId: string) => rollupSessionAgentState(state.agentStatus, state.agentStatusSession, paneId);
    if (state.agentStatusSnapshotVersion !== previous.agentStatusSnapshotVersion) {
      const ended = new Set(Object.entries(state.agentStatusSession).filter(([panelId]) => ENDED.has(state.agentStatusReason[panelId] ?? '')).map(([, paneId]) => paneId));
      const finished = [...working].filter(paneId => stateOf(paneId) === 'idle' && !ended.has(paneId) && paneId !== useRemoteSessionStore.getState().selectedSessionId);
      working = new Set();
      for (const paneId of finished) state.markUnviewedCompletedActivity(paneId);
      if (finished.length > 0) return;
    } else if (state.agentStatus === previous.agentStatus && state.unviewedCompletedActivity === previous.unviewedCompletedActivity) {
      return;
    }
    working = new Set(Object.values(state.agentStatusSession).filter(paneId => stateOf(paneId) === 'working'));
    keepReadyMarks(computer, { ready: Object.entries(state.unviewedCompletedActivity).map(([paneId, at]) => ({ paneId, at })), working: [...working] });
  });
}
