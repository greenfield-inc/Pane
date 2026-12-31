import { panelApi } from '../../services/panelApi';
import { useNavigationStore } from '../../stores/navigationStore';
import { useApprovalColumnStore } from '../../stores/approvalColumnStore';
import { isArchivedOrchestrationSession, useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { usePanelStore } from '../../stores/panelStore';
import { useSessionStore } from '../../stores/sessionStore';
import { openHere } from '../../utils/machineRowActions';

import { isPaneStartLink, parsePaneLink } from './paneLink';

export async function openPaneLink(uri: string): Promise<void> {
  // Main validates it and asks the person before anything starts, as for a link from the OS.
  if (isPaneStartLink(uri)) return window.electronAPI.window.openPaneLink(uri);
  const target = parsePaneLink(uri);
  if (target) await openPaneTarget(target);
}

/**
 * Opens the Session whose own tabs `paneId` holds, on one of them. A Session keeps its tabs in a hidden
 * Pane that is in no Pane list, so it opens as the Session. False when the id is no open Session's.
 */
export async function openSessionTab({ paneId, panelId }: { paneId: string; panelId?: string }): Promise<boolean> {
  const find = () => useOrchestrationSessionStore.getState().sessions.find(candidate => candidate.internalSessionId === paneId);
  let session = find();
  if (!session && !useSessionStore.getState().sessions.some(pane => pane.id === paneId)) {
    await useOrchestrationSessionStore.getState().refresh();
    session = find();
  }
  if (!session || isArchivedOrchestrationSession(session)) return false;
  // An approval open in the Session can cover the tab.
  useApprovalColumnStore.getState().close(`session:${session.id}`);
  if (panelId) usePanelStore.getState().requestActivation({ sessionId: paneId, panelId });
  openHere({ kind: 'session', id: session.id, name: session.name });
  return true;
}

/** Opens a Pane, or the Session a hidden Pane belongs to, and optionally one of its panels, when the active host has it. */
export async function openPaneTarget(target: { paneId: string; panelId?: string }): Promise<void> {
  if (await openSessionTab(target)) return;
  const pane = useSessionStore.getState().sessions.find(session => session.id === target.paneId);
  if (!pane || pane.archived) return;

  if (target.panelId) {
    const panels = await panelApi.loadPanelsForSession(target.paneId);
    if (!panels.some(panel => panel.id === target.panelId)) return;
    await panelApi.setActivePanel(target.paneId, target.panelId);
    usePanelStore.getState().setActivePanel(target.paneId, target.panelId);
    // The Pane view applies the tab once this visit's layout has loaded, so it wins over
    // the remembered layout, and expands the terminal dock for the dock terminal.
    usePanelStore.getState().requestActivation({ sessionId: target.paneId, panelId: target.panelId });
  }

  await useSessionStore.getState().setActiveSession(target.paneId);
  useNavigationStore.getState().navigateToSessions();
}
