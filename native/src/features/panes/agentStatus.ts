import type { AgentDisplayStatus, AgentState, PanelAgentStatusEvent } from '@shared/types/agentStatus';
import type { RunpaneWorkspaceStateResult } from '@shared/types/runpaneOrchestration';
import { rollupSessionAgentState, toAgentDisplayStatus } from '@shared/utils/agentStatus';

/**
 * Live agent status for every pane on a host: a snapshot from
 * `runpane:workspace:state`, kept current by `panel:agentStatus` events.
 */
export interface AgentStatusSnapshot {
  /** panelId → raw state. */
  agentStatus: Record<string, AgentState>;
  /** panelId → pane (session) ID. */
  agentStatusSession: Record<string, string>;
  /** Pane ID → agent that runs in it (claude, codex, cursor). */
  agentType: Record<string, string>;
  /** Pane IDs whose agent finished while nobody looked at the pane here. */
  unseen: Record<string, true>;
  /** panelId → pane ID of an agent that finished while another tab kept its pane busy: the pane turns Ready once it settles. */
  finishedWhileBusy?: Record<string, string>;
  /** Painted from the phone's saved file: the machine hasn't said yet in this run who is working. */
  saved?: true;
}

export const emptyAgentStatus: AgentStatusSnapshot = { agentStatus: {}, agentStatusSession: {}, agentType: {}, unseen: {} };

export function agentStatusFromWorkspace(workspace: RunpaneWorkspaceStateResult, previous = emptyAgentStatus): AgentStatusSnapshot {
  const next: AgentStatusSnapshot = { agentStatus: {}, agentStatusSession: {}, agentType: {}, unseen: {} };
  const track = (paneId: string, panelId: string, state: AgentState, agentType: string) => {
    next.agentStatus[panelId] = state;
    next.agentStatusSession[panelId] = paneId;
    next.agentType[paneId] ??= agentType;
  };
  for (const entry of workspace.entries) {
    // Agent entries also cover agents started by hand in a plain terminal.
    if (entry.source === 'agent' && entry.panelId && entry.to && entry.agentType) {
      track(entry.paneId, entry.panelId, entry.to, entry.agentType);
    }
    for (const panel of entry.panels ?? []) {
      // Plain shells have no agentType; the desktop leaves them without a badge too.
      if (panel.agentType && panel.agentState && !(panel.panelId in next.agentStatus)) {
        track(entry.paneId, panel.panelId, panel.agentState, panel.agentType);
      }
    }
  }
  const finished = Object.entries(previous.finishedWhileBusy ?? {}).filter(([panelId]) => next.agentStatus[panelId] === 'idle');
  for (const paneId of new Set(Object.values(next.agentStatusSession))) {
    if (rawState(next, paneId) !== 'idle') continue;
    // Still unseen, or finished while the phone was away (the stream doesn't replay).
    if (previous.unseen[paneId] || rawState(previous, paneId) === 'working' || finished.some(([, finishedIn]) => finishedIn === paneId)) next.unseen[paneId] = true;
  }
  next.finishedWhileBusy = Object.fromEntries(finished.filter(([, paneId]) => !next.unseen[paneId]));
  return next;
}

export function applyAgentStatusEvent(snapshot: AgentStatusSnapshot, event: PanelAgentStatusEvent): AgentStatusSnapshot {
  const before = rawState(snapshot, event.sessionId);
  const next: AgentStatusSnapshot = {
    ...snapshot,
    agentStatus: { ...snapshot.agentStatus, [event.panelId]: event.state },
    agentStatusSession: { ...snapshot.agentStatusSession, [event.panelId]: event.sessionId },
    unseen: { ...snapshot.unseen },
  };
  const finished = { ...snapshot.finishedWhileBusy };
  if (event.state === 'working') delete finished[event.panelId];
  // Output alone reads as working too (a new terminal, a plain command): only an agent seen at work finishes (#1028).
  else if (event.state === 'idle' && event.workedVisibly && (before === 'working' || snapshot.agentStatus[event.panelId] === 'working')) finished[event.panelId] = event.sessionId;
  const after = rawState(next, event.sessionId);
  if (after !== 'idle') delete next.unseen[event.sessionId];
  else if (Object.values(finished).includes(event.sessionId)) next.unseen[event.sessionId] = true;
  next.finishedWhileBusy = after === 'idle' ? withoutPane(finished, event.sessionId) : finished;
  return next;
}

/** An agent finished in this pane and nobody looked at it here, whether or not another tab still keeps the pane busy. */
export function hasUnseenFinish(snapshot: AgentStatusSnapshot, paneId: string): boolean {
  return Boolean(snapshot.unseen[paneId]) || Object.values(snapshot.finishedWhileBusy ?? {}).includes(paneId);
}

function withoutPane(finished: Record<string, string>, paneId: string): Record<string, string> {
  return Object.fromEntries(Object.entries(finished).filter(([, finishedIn]) => finishedIn !== paneId));
}

export function markSeen(snapshot: AgentStatusSnapshot, paneId: string): AgentStatusSnapshot {
  if (!hasUnseenFinish(snapshot, paneId)) return snapshot;
  const unseen = { ...snapshot.unseen };
  delete unseen[paneId];
  return { ...snapshot, unseen, finishedWhileBusy: withoutPane(snapshot.finishedWhileBusy ?? {}, paneId) };
}

/** `done` is the desktop's name for an unseen finish; the app labels it Ready. */
export function paneDisplayStatus(snapshot: AgentStatusSnapshot, paneId: string): AgentDisplayStatus {
  return toAgentDisplayStatus(rawState(snapshot, paneId), Boolean(snapshot.unseen[paneId]));
}

/** A Pane's tabs whose agent waits for the person: at a prompt in its terminal, or for a permission. */
export function waitingTabs(snapshot: AgentStatusSnapshot, paneId: string): string[] {
  return Object.keys(snapshot.agentStatus).filter(id => snapshot.agentStatus[id] === 'blocked' && snapshot.agentStatusSession[id] === paneId);
}

export function paneAgent(snapshot: AgentStatusSnapshot, paneId: string): string | undefined {
  return snapshot.agentType[paneId];
}

function rawState(snapshot: AgentStatusSnapshot, paneId: string): AgentState {
  return rollupSessionAgentState(snapshot.agentStatus, snapshot.agentStatusSession, paneId);
}
