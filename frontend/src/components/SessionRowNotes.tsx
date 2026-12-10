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
 * sentence for the row's accessible name, which carries them for screen readers, so the tooltip itself
 * is not read. Without notes, or `off` (a moving row, which shows its move in their place), the tooltip
 * shows nothing. The `Tooltip` stays mounted either way: swapping it in and out would remount the row's
 * button whenever a note appears or clears, and keyboard focus would go with it (PR #1991 review).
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
  return (
    <Tooltip
      side="right"
      describe={false}
      content={notes.length === 0 ? null : (
        <span className="flex w-64 flex-col gap-0.5 whitespace-normal" data-testid="session-row-notes">
          <span className="truncate font-medium">{name}</span>
          {notes.map(note => <span key={note.key} className={cn('text-xs', TONE[note.tone])} data-testid={`session-row-note-${note.key}`}>{note.text}</span>)}
        </span>
      )}
    >
      {children(spokenSessionRowNotes(notes))}
    </Tooltip>
  );
}
