import { create as createStore } from 'zustand';
import { API } from '../utils/api';
import { useNavigationStore } from '../stores/navigationStore';
import { useSessionStore } from '../stores/sessionStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { useLoopsStore } from '../stores/loopsStore';
import { setPaused } from '../utils/pause';
import type { Loop } from '../../../shared/types/loop';
import type {
  OrchestrationSessionArchivedPanes,
  OrchestrationSessionArchivePane,
  OrchestrationSessionUpdateInput,
} from '../../../shared/types/orchestrationSession';

type ArchivedSessionToast = ({
  kind: 'archived';
  /** What the host did with each Pane; Undo restores `archivedPaneIds`. */
  panes: OrchestrationSessionArchivedPanes;
  /** The loops archiving paused because they send to this Session; Undo resumes them. */
  pausedLoops: Array<{ id: string; name: string }>;
} | {
  /** The person kept the Session's loops running, so its own Pane was paused instead; Undo resumes that Pane. */
  kind: 'paused';
  paneId: string;
}) & {
  sessionId: string;
  sessionName: string;
  wasOpen: boolean;
  /** The host that archived the Session; Undo is offered only while that host is current. */
  hostRevision: number;
};

/**
 * What to archive. `session` archives the Session alone, and every Pane stays open under its project;
 * `keep` also archives its Panes without work in progress, keeping any that have some; `archive`
 * takes those Panes too.
 */
type ArchiveChoice = 'session' | 'keep' | 'archive';

/** For a Session that hosts loops: `keep-running` pauses it instead of archiving, `archive` archives it and pauses the loops. */
type LoopsChoice = 'keep-running' | 'archive';

/** Archiving a Session waits on the person's choice here: first what happens to its loops, if it hosts any, then its Panes. */
export type SessionArchiveConfirm = {
  kind: 'loops';
  sessionName: string;
  /** "standup runs here daily at 7:30 AM", for each loop that sends here. */
  loops: string[];
  /** The Session has Panes, which keep running when its loops do. */
  hasPanes: boolean;
  choose: (choice: LoopsChoice | null) => void;
} | {
  kind: 'panes';
  sessionName: string;
  /** Every Pane the archive can take along; `blocked` marks the ones with work in progress. */
  panes: OrchestrationSessionArchivePane[];
  choose: (choice: ArchiveChoice | null) => void;
};

export const useSessionArchiveConfirmStore = createStore<{ confirm: SessionArchiveConfirm | null }>(() => ({ confirm: null }));

// A dialog opened for one host must never act on another: a host change cancels it.
useOrchestrationSessionStore.subscribe((state, previous) => {
  if (state.hostRevision !== previous.hostRevision) useSessionArchiveConfirmStore.getState().confirm?.choose(null);
});

/** Shows one step of the archive dialog and resolves with the choice; a second archive replaces a dialog still open, which then counts as cancelled. */
function ask<Choice>(step: (choose: (choice: Choice | null) => void) => SessionArchiveConfirm): Promise<Choice | null> {
  useSessionArchiveConfirmStore.getState().confirm?.choose(null);
  return new Promise(resolve => {
    const confirm = step(choice => {
      useSessionArchiveConfirmStore.setState(state => state.confirm === confirm ? { confirm: null } : state);
      resolve(choice);
    });
    useSessionArchiveConfirmStore.setState({ confirm });
  });
}

/** The pending archive Undo, shared so the toast survives a switch between the rail and the tree. */
export const useArchivedSessionToastStore = createStore<{ toast: ArchivedSessionToast | null }>(() => ({ toast: null }));
export const setArchivedToast = (toast: ArchivedSessionToast | null) => useArchivedSessionToastStore.setState({ toast });
export const clearArchivedToast = () => setArchivedToast(null);

/** "standup runs here daily at 7:30 AM", for each loop that sends to the Session. */
function loopRuns(loops: readonly Loop[]): string[] {
  return loops.map(loop => `${loop.name} runs here ${loop.scheduleText.charAt(0).toLowerCase()}${loop.scheduleText.slice(1)}`);
}

/**
 * Archives a Session and offers Undo. A Session that hosts enabled loops first asks whether to keep
 * them running: then only the Session's own Pane is paused instead (its agent stops, it stays off the
 * list, each run starts it again; its other Panes keep running), and Undo resumes that Pane. Otherwise the person confirms: the Session only, or its Panes too.
 * When a Pane has work in progress (an agent mid-turn or waiting, unsent input, unsaved work), they
 * can also keep just those open. The host archives only the Panes the person approved, and keeps one
 * that was safe in the preview but no longer is. Archiving the open Session lands on Home first,
 * never on a Session the server or the auto-selection picks, so a person who opens something else
 * while the request is in flight keeps what they opened. Throws when the host refuses.
 */
export async function archiveOrchestrationSession(sessionId: string, sessionName: string): Promise<void> {
  const before = useOrchestrationSessionStore.getState();
  const hostChanged = () => useOrchestrationSessionStore.getState().hostRevision !== before.hostRevision;
  const preview = await API.orchestrationSessions.archivePreview({ sessionId });
  if (!preview.success || !preview.data) throw new Error(preview.error ?? 'Could not check the Session\'s Panes');
  if (hostChanged()) return;
  const { panes } = preview.data;
  const loops = useLoopsStore.getState().loops.filter(loop => loop.enabled && loop.orchestrationSessionId === sessionId);
  if (loops.length > 0) {
    const loopsChoice = await ask<LoopsChoice>(choose => ({ kind: 'loops', sessionName, loops: loopRuns(loops), hasPanes: panes.length > 0, choose }));
    if (!loopsChoice || hostChanged()) return;
    if (loopsChoice === 'keep-running') {
      const paneId = before.sessions.find(session => session.id === sessionId)?.internalSessionId;
      if (!paneId) throw new Error(`Could not find the Session ${sessionName}. Reopen Pane and try again.`);
      const wasOpen = leaveIfOpen(sessionId);
      await setPaused({ kind: 'pane', id: paneId }, true);
      if (hostChanged()) return;
      setArchivedToast({ kind: 'paused', paneId, sessionId, sessionName, wasOpen, hostRevision: before.hostRevision });
      await useOrchestrationSessionStore.getState().refresh();
      return;
    }
  }
  // The loops step already said the loops pause; a Session with no Panes has nothing more to ask.
  const choice = loops.length > 0 && panes.length === 0
    ? 'session'
    : await ask<ArchiveChoice>(choose => ({ kind: 'panes', sessionName, panes, choose }));
  if (!choice || hostChanged()) return;
  const wasOpen = leaveIfOpen(sessionId);
  const response = await API.orchestrationSessions.archive({ sessionId }, {
    archivePaneIds: choice === 'session' ? [] : panes.filter(pane => !pane.blocked).map(pane => pane.paneId),
    forcePaneIds: choice === 'archive' ? panes.filter(pane => pane.blocked).map(pane => pane.paneId) : [],
  });
  if (!response.success || !response.data) throw new Error(response.error ?? 'Failed to archive Session');
  // A host switch during the request leaves nothing on the new host to undo.
  if (hostChanged()) return;
  const { archivedPaneIds, keptPanes, failedPanes } = response.data;
  // The host paused these loops as it archived the Session; read their new state.
  if (loops.length > 0) await useLoopsStore.getState().refresh();
  const pausedLoops = loops.map(loop => ({ id: loop.id, name: loop.name }));
  setArchivedToast({ kind: 'archived', sessionId, sessionName, wasOpen, hostRevision: before.hostRevision, panes: { archivedPaneIds, keptPanes, failedPanes }, pausedLoops });
  await useOrchestrationSessionStore.getState().refresh();
}

/** Lands on Home when the Session is the one open, so nothing the server picks opens in its place. True when it was open. */
function leaveIfOpen(sessionId: string): boolean {
  const wasOpen = useNavigationStore.getState().activeView === 'pane-chat' && useOrchestrationSessionStore.getState().selectedSessionId === sessionId;
  if (wasOpen) {
    void useSessionStore.getState().setActiveSession(null);
    useNavigationStore.getState().navigateToSessions();
  }
  return wasOpen;
}

/** Restores the Panes a Session archive took along. Throws naming the ones that could not be restored. */
export async function restoreArchivedPanes(paneIds: string[]): Promise<void> {
  const failures: string[] = [];
  for (const paneId of paneIds) {
    const response = await API.sessions.restore(paneId);
    if (!response.success) failures.push(response.error ?? paneId);
  }
  if (failures.length > 0) {
    throw new Error(`The Session is back, but ${failures.length === 1 ? 'a Pane' : `${failures.length} Panes`} could not be restored: ${failures.join('; ')}. Restore them from the repository's Archived list.`);
  }
}

/** Pins or unpins a Session. Throws when the host refuses. */
export async function setOrchestrationSessionPinned(sessionId: string, isPinned: boolean): Promise<void> {
  const store = useOrchestrationSessionStore.getState();
  await store.update({ sessionId }, { isPinned } satisfies OrchestrationSessionUpdateInput);
  await store.refresh();
}
