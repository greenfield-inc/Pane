import { useNavigationStore } from '../stores/navigationStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { useSessionStore } from '../stores/sessionStore';
import { setMoveWatcher } from './ownPaneCreations';

/** Pages opened over the main area (New, a Session Group) and links from outside the window. */
let pagesOpened = 0;

export function notePageOpened(): void {
  pagesOpened += 1;
}

/** These choices survive a machine switch. Restoring the host's own view changes neither count. */
export function explicitDestination(): string {
  return [pagesOpened, useOrchestrationSessionStore.getState().personSelections].join('|');
}

/**
 * Where the person is, by their own moves. It changes when they open a view, a Pane, a Session, a
 * page over the main area or another computer, and stays the same when the app moves the selection
 * by itself: a Session list landing, a Pane or Session archived elsewhere, the Session selected in
 * its place, or a repository's own Pane loading into its view.
 */
export function personPlace(): string {
  const { activeView, activeProjectId } = useNavigationStore.getState();
  const { hostRevision } = useOrchestrationSessionStore.getState();
  const pane = activeView === 'project' ? 'repository' : useSessionStore.getState().selectionRevision;
  return [explicitDestination(), hostRevision, activeView, activeProjectId, pane].join('|');
}

setMoveWatcher(() => {
  const from = personPlace();
  return () => personPlace() !== from;
});
