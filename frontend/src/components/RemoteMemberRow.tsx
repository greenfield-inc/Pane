import { Monitor } from 'lucide-react';
import type { OrchestrationAssociation, OrchestrationMemberMachine } from '../../../shared/types/orchestrationSession';
import { machineLetter } from '../../../shared/utils/machineMarks';
import { useAllMachinesStore } from '../stores/allMachinesStore';
import { cn } from '../utils/cn';
import { memberNote, spokenRow } from '../utils/rowNotes';
import { MachineMark } from './machines/MachineMark';
import { RowNoteIcons, RowNotesTooltip } from './RowNotes';

/** A Session can name a worker even when this window has no connection to its computer. */
export function RemoteMemberRow({ association, machine, readOnly = false }: {
  association: OrchestrationAssociation;
  machine: OrchestrationMemberMachine;
  readOnly?: boolean;
}) {
  const title = association.name || association.paneId;
  const note = memberNote(machine, readOnly);
  const notes = note ? [note] : [];
  const unreachable = note?.key === 'unreachable';
  const slot = useAllMachinesStore(state => state.entries.find(entry => entry.name === machine.label)?.slot ?? 4);
  return (
    <RowNotesTooltip name={title} notes={notes}>
      <button type="button" disabled aria-label={spokenRow(`${title} on ${machine.label}`, notes)}
        className="mx-2 flex w-[calc(100%-1rem)] items-center gap-1.5 rounded-md px-2 py-1 text-left">
        <Monitor className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
        <span className={cn('min-w-0 flex-1 truncate text-[13px]', unreachable ? 'text-text-muted' : 'text-text-primary')}>{title}</span>
        <RowNoteIcons notes={notes} />
        <MachineMark letters={machineLetter(machine.label)} slot={slot} size="row" presence={unreachable ? 'struck' : 'solid'} />
      </button>
    </RowNotesTooltip>
  );
}
