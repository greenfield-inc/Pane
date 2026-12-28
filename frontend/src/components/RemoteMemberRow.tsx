import { Monitor } from 'lucide-react';
import { remoteMemberStatus, type OrchestrationAssociation, type OrchestrationMemberMachine } from '../../../shared/types/orchestrationSession';

/** A Session can name a worker even when this window has no connection to its computer. */
export function RemoteMemberRow({ association, machine, readOnly, name, open }: {
  association: OrchestrationAssociation;
  machine: OrchestrationMemberMachine;
  readOnly?: boolean;
  name?: string;
  open?: () => void;
}) {
  const title = name || association.name || association.paneId;
  const status = readOnly ? 'not shared with you' : remoteMemberStatus(machine);
  return (
    <button type="button" disabled={!open} onClick={open} title={`${title} on ${machine.label}, ${status}`}
      className="mx-2 flex w-[calc(100%-1rem)] items-center gap-2 rounded-md px-2 py-1 text-left text-text-secondary enabled:hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-interactive">
      <Monitor className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px]">{title}</span>
        <span className="flex gap-1 text-[11px] text-text-tertiary"><span className="truncate">{machine.label}</span><span className="shrink-0">&middot; {status}</span></span>
      </span>
    </button>
  );
}
