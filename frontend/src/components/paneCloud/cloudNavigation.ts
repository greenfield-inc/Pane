import { getActiveRemoteHostId } from '../../../../shared/types/remoteDaemon';
import { useConfigStore } from '../../stores/configStore';
import { useNavigationStore } from '../../stores/navigationStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { usePaneCloudStore } from '../../stores/paneCloudStore';
import { useSessionStore } from '../../stores/sessionStore';

/** An organization's page there and back, like Profiles: its row opens it, and the same row, or Esc, returns to the view, Pane and Session you left. */

let returnSessionId: string | undefined;

export function leaveCloud(): void {
  const navigation = useNavigationStore.getState();
  if (navigation.activeView !== 'cloud') return;
  const sessionId = returnSessionId;
  returnSessionId = undefined;
  const back = navigation.leaveCloud();
  const sessions = useSessionStore.getState();
  if (back.paneId !== sessions.activeSessionId) void sessions.setActiveSession(back.paneId);
  if (back.view === 'pane-chat' && sessionId && useOrchestrationSessionStore.getState().selectedSessionId !== sessionId) {
    void useOrchestrationSessionStore.getState().select({ sessionId }).catch(() => undefined);
  }
}

export function toggleCloud(organization: string): void {
  const navigation = useNavigationStore.getState();
  if (navigation.activeView === 'cloud' && navigation.cloudOrganization === organization) { leaveCloud(); return; }
  if (navigation.activeView !== 'cloud') returnSessionId = useOrchestrationSessionStore.getState().selectedSessionId;
  navigation.navigateToCloud(organization, { returnPaneId: useSessionStore.getState().activeSessionId });
}

/** Pane can save here, and this window shows this computer, whose sign-in the pages read with. */
export function useCloudHere(): boolean {
  const here = useConfigStore(state => !state.config || getActiveRemoteHostId(state.config.remoteDaemon) === null);
  return usePaneCloudStore(state => state.cloud?.available === true) && here;
}
