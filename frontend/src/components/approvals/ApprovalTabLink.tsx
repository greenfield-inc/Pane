import { useEffect } from 'react';
import { AppWindow, ExternalLink, Radio } from 'lucide-react';
import type { NotifyItem, NotifyTabLink } from '../../../../shared/types/notify';
import type { ToolPanel } from '../../../../shared/types/panels';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { viewLive } from '../../../../shared/utils/streamChoice';
import { isMachineDimmed, useAllMachinesStore } from '../../stores/allMachinesStore';
import { showActionError } from '../../stores/errorStore';
import { AskingTab } from './ApprovalOrigin';
import { openTabInPane, openTabOnMachine, tabLinkPlace, tabLinkTarget } from './tabLinkOpen';

/**
 * What the person is about to type into, as Pane knows it: the tab's own title, its Pane or
 * Session, and its machine. Any agent can link any tab under any label, so the label only shows when it differs.
 */
export function TabLinkHeader({ link, name, panel, machine }: { link: NotifyTabLink; name: string; panel: Pick<ToolPanel, 'title'>; machine?: string }) {
  const title = panel.title?.trim() || 'Untitled tab';
  const where = machine ? `${name} on ${machine}` : name;
  return (
    <div className="flex min-h-10 shrink-0 items-center gap-2 border-b border-border-primary px-4 py-1.5 text-[13px]" data-testid="approval-tab-link-header">
      <AppWindow className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
      <div className="min-w-0">
        <div className="truncate">
          <span className="font-semibold text-text-primary" data-testid="approval-tab-link-title">{title}</span>
          <span className="text-text-tertiary"> · in {where}</span>
        </div>
        {link.label.trim() !== title && <div className="truncate text-[12px] text-text-tertiary" data-testid="approval-tab-link-label">Linked as “{link.label}”</div>}
      </div>
      <button type="button" onClick={() => void openTabInPane(link).catch(error => showActionError('Could not open the tab in its Pane', error))}
        className="ml-auto inline-flex shrink-0 items-center gap-1 text-text-tertiary hover:text-text-primary" data-testid="approval-tab-link-open-pane">
        Open in Pane <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * A card's link to a Pane tab (#1975): the tab itself, live, in the column beside the question, so
 * the person acts in it (signs in, answers a prompt) without finding its Pane. A tab on another
 * machine opens there, as View live does.
 */
export function ApprovalTabLink({ item, link }: { item: NotifyItem; link: NotifyTabLink }) {
  const activeMachineId = useAllMachinesStore((state) => state.entries.find((entry) => entry.active)?.id ?? LOCAL_MACHINE_ID);
  const snapshots = useAllMachinesStore((state) => state.snapshots);
  const place = tabLinkPlace(item, link, activeMachineId, snapshots);
  const machineId = place.kind === 'machine' ? place.machineId : activeMachineId;
  const machine = useAllMachinesStore((state) => state.entries.find((entry) => entry.id === machineId)?.name)
    ?? (machineId === item.machineId ? item.machine : undefined) ?? 'its computer';
  const offline = useAllMachinesStore((state) => isMachineDimmed(state.machines.find((candidate) => candidate.id === machineId)));
  const remoteHere = place.kind === 'here' && activeMachineId !== LOCAL_MACHINE_ID;
  // On a remote host the window shows, a browser tab shows the host's live page (where the agent
  // stopped), as View live does, not this screen's own copy of it.
  useEffect(() => {
    if (remoteHere) viewLive(link.panel, undefined);
  }, [remoteHere, link.panel]);
  if (place.kind === 'machine') {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-[13.5px] text-text-secondary" data-testid="approval-tab-link-machine">
        {offline ? <p>{machine} is offline, so its tab can’t open now. Pane keeps trying to reach it.</p> : <>
          <p>This card links a tab on {machine}, which the asker calls “{link.label}”. It opens there, with its own title and place.</p>
          <button type="button" onClick={() => void openTabOnMachine(machineId, link, tabLinkTarget(item, link, snapshots[machineId]))}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-interactive px-4 text-[13.5px] font-medium text-text-on-interactive hover:bg-interactive-hover" data-testid="approval-tab-link-open-machine">
            <Radio className="h-3.5 w-3.5" aria-hidden="true" /> View it live on {machine}
          </button>
        </>}
      </div>
    );
  }
  const shownMachine = activeMachineId === LOCAL_MACHINE_ID ? undefined : machine;
  return (
    <div className="absolute inset-0 flex flex-col" data-testid="approval-tab-link" data-panel-id={link.panel}>
      <AskingTab paneId={link.pane} panelId={link.panel} exact machine={shownMachine} header={(name, panel) => <TabLinkHeader link={link} name={name} panel={panel} machine={shownMachine} />} />
    </div>
  );
}
