import { create as createStore } from 'zustand';
import { API } from '../utils/api';
import { showActionError } from '../stores/errorStore';
import { useNavigationStore } from '../stores/navigationStore';
import { useSessionStore } from '../stores/sessionStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { scheduledTriggers, setTriggerOn } from './triggers/triggerView';
import type { SessionTrigger } from '../../../shared/types/sessionTrigger';
import type {
  OrchestrationSessionArchivedPanes,
  OrchestrationSessionArchivePane,
  OrchestrationSessionUpdateInput,
} from '../../../shared/types/orchestrationSession';

interface ArchivedSessionToast {
  /** What the host did with each Pane; Undo restores `archivedPaneIds`. */
  panes: OrchestrationSessionArchivedPanes;
  sessionId: string;
  sessionName: string;
  wasOpen: boolean;
  /** The triggers the archive paused; Undo resumes them. */
  pausedTriggerIds: string[];
  /** The host that archived the Session; Undo is offered only while that host is current. */
  hostRevision: number;
}

/**
 * What to archive. `session` archives the Session alone, and every Pane stays open under its project;
 * `keep` also archives its Panes without work in progress, keeping any that have some; `archive`
 * takes those Panes too.
 */
type ArchiveChoice = 'session' | 'keep' | 'archive';

/** Archiving a Session waits on the person's choice here: what happens to its Panes. */
export type SessionArchiveConfirm = {
  kind: 'panes';
  sessionName: string;
  /** Every Pane the archive can take along; `blocked` marks the ones with work in progress. */
  panes: OrchestrationSessionArchivePane[];
  /** The triggers archiving pauses. */
  triggers: SessionTrigger[];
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

/**
 * Archives a Session and offers Undo. The person confirms: the Session only, or its Panes too.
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
  const triggersNow = () => scheduledTriggers(useOrchestrationSessionStore.getState().sessions.find(session => session.id === sessionId));
  const choice = await ask<ArchiveChoice>(choose => ({ kind: 'panes', sessionName, panes, triggers: triggersNow(), choose }));
  if (!choice || hostChanged()) return;
  const wasOpen = leaveIfOpen(sessionId);
  const pausedTriggerIds = triggersNow().map(trigger => trigger.id);
  const response = await API.orchestrationSessions.archive({ sessionId }, {
    archivePaneIds: choice === 'session' ? [] : panes.filter(pane => !pane.blocked).map(pane => pane.paneId),
    forcePaneIds: choice === 'archive' ? panes.filter(pane => pane.blocked).map(pane => pane.paneId) : [],
  });
  if (!response.success || !response.data) throw new Error(response.error ?? 'Failed to archive Session');
  // A host switch during the request leaves nothing on the new host to undo.
  if (hostChanged()) return;
  const { archivedPaneIds, keptPanes, failedPanes } = response.data;
  setArchivedToast({ sessionId, sessionName, wasOpen, pausedTriggerIds, hostRevision: before.hostRevision, panes: { archivedPaneIds, keptPanes, failedPanes } });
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
  const notes: string[] = [];
  for (const paneId of paneIds) {
    const response = await API.sessions.restore(paneId);
    if (!response.success) failures.push(response.error ?? paneId);
    else if (response.data?.note) notes.push(response.data.note);
  }
  if (notes.length > 0) showActionError('The Panes are back, but check their branches', notes.join(' '));
  if (failures.length > 0) {
    throw new Error(`The Session is back, but ${failures.length === 1 ? 'a Pane' : `${failures.length} Panes`} could not be restored: ${failures.join('; ')}. Restore them from the repository's Archived list.`);
  }
}

/** Resumes the triggers a Session archive paused. Throws naming the ones still paused. */
export async function resumeArchivedTriggers(sessionId: string, triggers: readonly SessionTrigger[]): Promise<void> {
  const failures: string[] = [];
  // One at a time: each save rewrites the same Session.
  for (const trigger of triggers) {
    const failure = await setTriggerOn({ sessionId }, trigger, true);
    if (failure) failures.push(`${trigger.name} (${failure})`);
  }
  if (failures.length > 0) throw new Error(`The Session is back, but Pane could not resume ${failures.join(', ')}. Resume ${failures.length === 1 ? 'it' : 'them'} from the bolt on the Session's row.`);
}

/** Pins or unpins a Session. Throws when the host refuses. */
export async function setOrchestrationSessionPinned(sessionId: string, isPinned: boolean): Promise<void> {
  const store = useOrchestrationSessionStore.getState();
  await store.update({ sessionId }, { isPinned } satisfies OrchestrationSessionUpdateInput);
  await store.refresh();
}
