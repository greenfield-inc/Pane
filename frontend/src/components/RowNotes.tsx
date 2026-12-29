import { useState, type ReactElement } from 'react';
import { ArrowRightLeft, CircleArrowUp, CircleSlash, Eye, Gauge, Lock, type LucideIcon } from 'lucide-react';
import { cn } from '../utils/cn';
import type { RowNote } from '../utils/rowNotes';
import { AmberCount } from './approvals/AmberCount';
import { WorkingRing } from './ui/WorkingRing';
import { Tooltip } from './ui/Tooltip';

/** A row's notes as lines, for its tooltip. */
export function RowNoteLines({ notes }: { notes: readonly RowNote[] }) {
  return notes.filter(note => !note.spokenOnly).map(note => (
    <span key={note.key} className="block whitespace-normal text-xs text-text-secondary" data-testid={`row-note-${note.key}`}>{note.text}</span>
  ));
}

/**
 * A sidebar row's tooltip: its name, then what its icons, bold and offline look mean. The row's accessible
 * name says the same (`spokenRow`), so the tooltip itself is not read. With nothing to say it shows nothing,
 * but stays mounted: swapping it in and out would remount the row's button and lose keyboard focus. A mark
 * inside the row with a tip of its own (`data-own-tip`) shows that one instead.
 */
export function RowNotesTooltip({ name, notes, children }: { name: string; notes: readonly RowNote[]; children: ReactElement }) {
  const [overOwnTip, setOverOwnTip] = useState(false);
  const shown = notes.some(note => !note.spokenOnly) && !overOwnTip;
  return (
    <Tooltip
      side="right"
      describe={false}
      onMouseOver={event => setOverOwnTip(event.target instanceof Element && event.target.closest('[data-own-tip]') !== null)}
      content={shown ? (
        <span className="flex w-64 flex-col gap-0.5 whitespace-normal" data-testid="row-notes">
          <span className="truncate font-medium">{name}</span>
          <RowNoteLines notes={notes} />
        </span>
      ) : null}
    >
      {children}
    </Tooltip>
  );
}

const NOTE_ICONS = new Map<RowNote['key'], LucideIcon>([
  ['could-not-start', CircleSlash],
  ['limit', Gauge],
  ['moving', ArrowRightLeft],
  ['needs-update', CircleArrowUp],
  ['not-shared', Lock],
  ['read-only', Eye],
]);

/** The icons of a row's notes, each in the row's 18px mark box. The row's tooltip and accessible name say what they mean. */
export function RowNoteIcons({ notes }: { notes: readonly RowNote[] }) {
  return notes.map(({ key }) => {
    const Icon = NOTE_ICONS.get(key);
    return Icon && (
      <span key={key} aria-hidden="true" data-testid={`row-icon-${key}`} className={cn('pane-row-fades pointer-events-none flex h-[18px] w-[18px] shrink-0 items-center justify-center', key === 'limit' ? 'text-status-warning' : 'text-text-tertiary')}>
        <Icon className="h-3.5 w-3.5" />
      </span>
    );
  });
}

/** The marks at a Pane row's end: a gray ring while it works, its icons, and the amber count of its approvals. An idle Pane has none. */
export function PaneRowMarks({ notes, waiting, className }: { notes: readonly RowNote[]; waiting: number; className?: string }) {
  return (
    <span className={cn('pointer-events-none ml-auto flex h-[18px] shrink-0 items-center gap-1.5 self-center empty:hidden', className)} data-testid="pane-row-marks" aria-hidden="true">
      {notes.some(note => note.key === 'working') && <WorkingRing />}
      {/* An approval to answer comes first; the tooltip still says a tab couldn't start. */}
      <RowNoteIcons notes={waiting > 0 ? notes.filter(note => note.key !== 'could-not-start') : notes} />
      {waiting > 0 && <AmberCount count={waiting} />}
    </span>
  );
}
