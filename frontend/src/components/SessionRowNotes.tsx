import type { ReactElement } from 'react';
import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { readyCount } from './approvals/approvalCard';
import { useSessionApprovals } from './approvals/useSessionApprovals';
import { Tooltip } from './ui/Tooltip';
import { cn } from '../utils/cn';
import { sessionRowNotes, spokenSessionRowNotes, type SessionRowNote } from '../utils/sessionRowNotes';

/** The row's notes, with its approvals read from this computer or `machineId`. */
function useSessionRowNotes(session: OrchestrationSessionSummary, profiles: boolean, machineId?: string): SessionRowNote[] {
  const readyAgain = readyCount(useSessionApprovals(session.id, machineId));
  return sessionRowNotes(session, { profiles, readyAgain });
}

const TONE = { error: 'text-status-error', warning: 'text-status-warning', info: 'text-status-info' } satisfies Record<SessionRowNote['tone'], string>;

/**
 * A Session row's tooltip: its name, then each note in its tone. `children` gets the notes as one
 * sentence for the row's accessible name. Without notes, or `off` (a moving row, which shows its move
 * in their place), the row is left as it is.
 */
export function SessionRowNotesTooltip({ session, name, profiles, machineId, off = false, children }: {
  session: OrchestrationSessionSummary;
  name: string;
  profiles: boolean;
  machineId?: string;
  off?: boolean;
  children: (spoken: string) => ReactElement;
}) {
  const found = useSessionRowNotes(session, profiles, machineId);
  const notes = off ? [] : found;
  const row = children(spokenSessionRowNotes(notes));
  if (notes.length === 0) return row;
  return (
    <Tooltip
      side="right"
      content={(
        <span className="flex w-64 flex-col gap-0.5 whitespace-normal" data-testid="session-row-notes">
          <span className="truncate font-medium">{name}</span>
          {notes.map(note => <span key={note.key} className={cn('text-xs', TONE[note.tone])} data-testid={`session-row-note-${note.key}`}>{note.text}</span>)}
        </span>
      )}
    >
      {row}
    </Tooltip>
  );
}
