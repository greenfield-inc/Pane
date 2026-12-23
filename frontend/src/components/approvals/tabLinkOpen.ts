import type { NotifyItem, NotifyTabLink } from '../../../../shared/types/notify';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { viewLive } from '../../../../shared/utils/streamChoice';
import { usePanelStore } from '../../stores/panelStore';
import type { MachineSnapshot } from '../../utils/allMachinesTree';
import { openOnMachine, type MachineOpenOutcome, type MachineTarget } from '../../utils/machineRowActions';
import { openPaneTarget, openSessionTab } from '../terminal/openPaneLink';
import type { ApprovalPlace } from './approvalGroups';

/** Where a card's tab link opens: in the column, live, or on the machine that holds its Pane. */
export type TabLinkPlace = { kind: 'here' } | { kind: 'machine'; machineId: string };

type Snapshots = Record<string, Pick<MachineSnapshot, 'projects' | 'sessions'>>;

/** The Session whose own tabs the Pane holds, when it is a Session's hidden one. */
function sessionOf(paneId: string, snapshot: Snapshots[string] | undefined) {
  return snapshot?.sessions.find((session) => session.internalSessionId === paneId);
}

function holdsPane(paneId: string, snapshot: Snapshots[string] | undefined): boolean {
  return sessionOf(paneId, snapshot) !== undefined || snapshot?.projects.some((project) => project.sessions.some((pane) => pane.id === paneId)) === true;
}

/**
 * A tab is on the machine that asked, unless only another machine's lists have its Pane (a Session's
 * worker there): shown here when the app is on that machine, otherwise opened there.
 */
export function tabLinkPlace(item: Pick<NotifyItem, 'machineId'>, link: Pick<NotifyTabLink, 'pane'>, activeMachineId: string, snapshots: Snapshots): TabLinkPlace {
  const asked = item.machineId ?? LOCAL_MACHINE_ID;
  const machineId = holdsPane(link.pane, snapshots[asked]) ? asked : Object.keys(snapshots).find((id) => holdsPane(link.pane, snapshots[id])) ?? asked;
  return machineId === activeMachineId ? { kind: 'here' } : { kind: 'machine', machineId };
}

/** What to open on a machine for the link: its Pane, or for a Session's own tab, the Session. */
export function tabLinkTarget(item: Pick<NotifyItem, 'source'>, link: Pick<NotifyTabLink, 'pane'>, snapshot: Snapshots[string] | undefined): MachineTarget {
  const asking = item.source.session;
  const session = sessionOf(link.pane, snapshot) ?? (asking?.paneId === link.pane ? asking : undefined);
  return session ? { kind: 'session', id: session.id, name: session.name } : { kind: 'pane', id: link.pane, name: item.source.name };
}

/** The tab in its own Pane, on the machine the app is on. */
export function openTabInPane(link: NotifyTabLink, open: typeof openPaneTarget = openPaneTarget): Promise<void> {
  return open({ paneId: link.pane, panelId: link.panel });
}

/** How long a switch may take before the linked tab is no longer brought forward. */
const ACTIVATE_WITHIN_MS = 30_000;

/**
 * Brings the tab forward once its Pane's tabs are loaded. A machine switch clears every activation
 * request while it restores the new host, so the request is made only after that, when the tab is there.
 */
function activateWhenLoaded(link: Pick<NotifyTabLink, 'pane' | 'panel'>, within = ACTIVATE_WITHIN_MS): void {
  const loaded = () => usePanelStore.getState().panels[link.pane]?.some((panel) => panel.id === link.panel) === true;
  const activate = () => usePanelStore.getState().requestActivation({ sessionId: link.pane, panelId: link.panel });
  if (loaded()) {
    activate();
    return;
  }
  const stop = usePanelStore.subscribe(() => {
    if (!loaded()) return;
    stop();
    clearTimeout(timer);
    activate();
  });
  const timer = setTimeout(stop, within);
}

/**
 * A tab on another machine, opened the way View live does: the app goes to that machine's Pane, or
 * Session, on that tab, and a browser tab shows the host's live page (where the agent stopped), not this
 * screen's own copy of it.
 */
export async function openTabOnMachine(machineId: string, link: NotifyTabLink, target: MachineTarget, open: typeof openOnMachine = openOnMachine): Promise<MachineOpenOutcome> {
  viewLive(link.panel, undefined);
  const outcome = await open(machineId, target);
  if (outcome.kind === 'opened' || outcome.kind === 'here') activateWhenLoaded(link);
  return outcome;
}

/** Go to Session, or Go to Pane: the real one an approval came from, on the tab that asked, on its own machine. */
export async function openApprovalPlace(place: ApprovalPlace, machineId: string, activeMachineId: string, open: typeof openOnMachine = openOnMachine): Promise<void> {
  const { kind, id, name, paneId, panelId } = place;
  if (machineId === activeMachineId) {
    if (await openSessionTab({ paneId, panelId })) return;
    if (panelId) usePanelStore.getState().requestActivation({ sessionId: paneId, panelId });
    await open(machineId, { kind, id, name });
    return;
  }
  const outcome = await open(machineId, { kind, id, name });
  if (outcome.kind === 'opened' && panelId) activateWhenLoaded({ pane: paneId, panel: panelId });
}
