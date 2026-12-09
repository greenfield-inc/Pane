import { AppWindow, ExternalLink, Radio } from 'lucide-react';
import type { NotifyItem, NotifyTabLink } from '../../../../shared/types/notify';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { useAllMachinesStore } from '../../stores/allMachinesStore';
import { showActionError } from '../../stores/errorStore';
import { AskingTab } from './ApprovalOrigin';
import { openTabInPane, openTabOnMachine, tabLinkPlace } from './tabLinkOpen';

/**
 * A card's link to a Pane tab (#1975): the tab itself, live, in the column beside the question, so
 * the person acts in it (signs in, answers a prompt) without finding its Pane. A tab on another
 * machine opens there, as View live does.
 */
export function ApprovalTabLink({ item, link }: { item: NotifyItem; link: NotifyTabLink }) {
  const activeMachineId = useAllMachinesStore((state) => state.entries.find((entry) => entry.active)?.id ?? LOCAL_MACHINE_ID);
  const place = tabLinkPlace(item, activeMachineId);
  if (place.kind === 'machine') {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-[13.5px] text-text-secondary" data-testid="approval-tab-link-machine">
        <p>{link.label} is a tab on {place.machine}.</p>
        <button type="button" onClick={() => void openTabOnMachine(place.machineId, link, item.source.name)}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-interactive px-4 text-[13.5px] font-medium text-text-on-interactive hover:bg-interactive-hover" data-testid="approval-tab-link-open-machine">
          <Radio className="h-3.5 w-3.5" aria-hidden="true" /> View it live on {place.machine}
        </button>
      </div>
    );
  }
  return (
    <div className="absolute inset-0 flex flex-col" data-testid="approval-tab-link" data-panel-id={link.panel}>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border-primary px-4 text-[13px]">
        <AppWindow className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
        <span className="min-w-0 truncate font-semibold text-text-primary">{link.label}</span>
        <button type="button" onClick={() => void openTabInPane(link).catch(error => showActionError('Could not open the tab in its Pane', error))}
          className="ml-auto inline-flex shrink-0 items-center gap-1 text-text-tertiary hover:text-text-primary" data-testid="approval-tab-link-open-pane">
          Open in Pane <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <AskingTab paneId={link.pane} panelId={link.panel} exact />
    </div>
  );
}
