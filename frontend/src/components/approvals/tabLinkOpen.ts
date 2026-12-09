import type { NotifyItem, NotifyTabLink } from '../../../../shared/types/notify';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { viewLive } from '../../../../shared/utils/streamChoice';
import { usePanelStore } from '../../stores/panelStore';
import { openOnMachine, type MachineOpenOutcome } from '../../utils/machineRowActions';
import { openPaneTarget } from '../terminal/openPaneLink';

/** Where a card's tab link opens: in the column, live, or on the machine that holds its Pane. */
export type TabLinkPlace = { kind: 'here' } | { kind: 'machine'; machineId: string; machine: string };

/** A tab is on the machine that asked: shown here when the app is on that machine, otherwise opened there. */
export function tabLinkPlace(item: Pick<NotifyItem, 'machineId' | 'machine'>, activeMachineId: string): TabLinkPlace {
  const machineId = item.machineId ?? LOCAL_MACHINE_ID;
  return machineId === activeMachineId ? { kind: 'here' } : { kind: 'machine', machineId, machine: item.machine ?? 'another machine' };
}

/** The tab in its own Pane, on the machine the app is on. */
export function openTabInPane(link: NotifyTabLink, open: typeof openPaneTarget = openPaneTarget): Promise<void> {
  return open({ paneId: link.pane, panelId: link.panel });
}

/**
 * A tab on another machine, opened the way View live does: the app goes to that machine's Pane on
 * that tab, and a browser tab shows the host's live page (where the agent stopped), not this
 * screen's own copy of it.
 */
export function openTabOnMachine(machineId: string, link: NotifyTabLink, paneName: string, open: typeof openOnMachine = openOnMachine): Promise<MachineOpenOutcome> {
  viewLive(link.panel, undefined);
  usePanelStore.getState().requestActivation({ sessionId: link.pane, panelId: link.panel });
  return open(machineId, { kind: 'pane', id: link.pane, name: paneName });
}
