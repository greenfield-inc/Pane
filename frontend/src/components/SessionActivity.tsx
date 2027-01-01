import type { OrchestrationSessionSummary, SessionActivity } from '../../../shared/types/orchestrationSession';
import { useSessionBlockedPaneCount } from '../hooks/useAgentStatus';
import type { ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useSessionActivity } from '../services/sessionActivitySync';
import { usePanelStore } from '../stores/panelStore';
import { useSessionStore } from '../stores/sessionStore';
import { rollupSessionAgentState } from '../../../shared/utils/agentStatus';
import { cn } from '../utils/cn';
import { Tooltip } from './ui/Tooltip';

interface SessionActivityProps {
  session: OrchestrationSessionSummary;
  paneIds: readonly string[];
}

/** What the working spinner says on hover and to a screen reader (T-163). */
function sessionWorkingLabel(workingPanes: number): string {
  // The host counts working Panes; with none counted, only the Session's own chat is working.
  if (workingPanes <= 0) return 'Session chat working';
  return `${workingPanes} ${workingPanes === 1 ? 'agent' : 'agents'} working`;
}

const NAMES_SHOWN = 5;

/** The working Panes' names under the count; longer lists end in "+N more". */
export function WorkingPaneNames({ names }: { names: readonly string[] }) {
  if (names.length === 0) return null;
  const shown = names.slice(0, NAMES_SHOWN);
  return (
    <span className="mt-0.5 flex flex-col text-xs text-text-secondary" data-testid="session-working-names">
      {shown.map((name, index) => <span key={`${index}-${name}`} className="max-w-64 truncate">{name}</span>)}
      {names.length > shown.length && <span className="text-text-tertiary">+{names.length - shown.length} more</span>}
    </span>
  );
}

/**
 * A Session's activity icon (Option 1, D-363): Pane's working spinner while the host says the
 * Session is working, else an empty ring in the same fixed 12 px box. Never red: the approvals
 * count and the expanded Pane rows carry "needs input". The row shows no working count; the
 * spinner's tooltip and accessible name carry it, with `names` (the working Panes) under it (T-163).
 * Profiles-on desktop rows draw it `neutral` (grey, as the T-63 design draws it).
 */
export function SessionActivityIcon({ state, working = 0, names, className, neutral = false, decorative = false, onClick }: {
  state: SessionActivity['state'];
  /** Working Panes, as the host counts them. */
  working?: number;
  /** Rendered only while the tooltip is open, so it may read stores. */
  names?: ReactNode;
  className?: string;
  neutral?: boolean;
  /** A second copy of a row's spinner (its hover slot): hidden from screen readers, so each row announces one status. */
  decorative?: boolean;
  /** Where the spinner sits above its row's open button (All machines): a click on it opens the row. */
  onClick?: () => void;
}) {
  const isWorking = state === 'working';
  const icon = (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- Keyboard users open the row with its own button; onClick only keeps a click on the spinner opening the row too.
    <span
      className={cn('inline-flex items-center justify-center w-3 h-3 flex-shrink-0', className)}
      role={decorative ? undefined : 'status'}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : isWorking ? sessionWorkingLabel(working) : 'Session idle'}
      title={isWorking ? undefined : 'Idle'}
      data-testid="session-activity-icon"
      data-state={state}
      onClick={onClick}
    >
      <span
        className={cn(
          'inline-block box-border w-3 h-3 rounded-full border-2',
          isWorking
            ? neutral ? 'border-text-tertiary/35 border-t-text-secondary animate-spin' : 'border-status-info/30 border-t-status-info animate-spin'
            : 'border-text-muted/45',
        )}
      />
    </span>
  );
  if (!isWorking) return icon;
  return (
    <Tooltip
      side="bottom"
      delay={WORKING_TOOLTIP_DELAY_MS}
      content={(
        <span className="flex flex-col" data-testid="session-working-tooltip">
          <span>{sessionWorkingLabel(working)}</span>
          {names}
        </span>
      )}
    >
      {icon}
    </Tooltip>
  );
}

/** The spinner's tooltip opens quickly: it answers "what is working?" at a glance. */
const WORKING_TOOLTIP_DELAY_MS = 300;

/** The working Panes' names, read from this computer's stores only while the tooltip is open. */
function LocalWorkingPaneNames({ paneIds }: { paneIds: readonly string[] }) {
  const names = useSessionStore(useShallow(store => {
    const panes = new Map(store.sessions.map(pane => [pane.id, pane]));
    return paneIds.flatMap(id => {
      const pane = panes.get(id);
      return pane ? [pane.gitStatus?.prTitle || pane.name || 'Untitled'] : [];
    });
  }));
  const working = usePanelStore(useShallow(store => paneIds.map(id => rollupSessionAgentState(store.agentStatus, store.agentStatusSession, id) === 'working')));
  return <WorkingPaneNames names={names.filter((_, index) => working[index])} />;
}

/** The Session row's icon (Profiles off, and the phone), from the host's activity for this Session. */
export function SessionActivityDot({ session, paneIds }: SessionActivityProps) {
  const { state, workingPanes } = useSessionActivity(session.id);
  return <SessionActivityIcon state={state} working={workingPanes} names={<LocalWorkingPaneNames paneIds={paneIds} />} />;
}

/**
 * The desktop Session row's working spinner (T-63): shown only while the host says the Session works, in
 * the row's trailing slot, before the approvals count. Idle shows nothing. Its count and working Panes
 * show on hover, as on every Session row (T-163).
 */
export function SessionWorkingSpinner({ session, paneIds = [], className, decorative }: { session: OrchestrationSessionSummary; paneIds?: readonly string[]; className?: string; decorative?: boolean }) {
  const { state, workingPanes } = useSessionActivity(session.id);
  return state === 'working'
    ? <SessionActivityIcon state={state} working={workingPanes} names={<LocalWorkingPaneNames paneIds={paneIds} />} neutral className={className} decorative={decorative} />
    : null;
}

/** How much delegated work is in flight, in place of the plain child count. */
export function SessionActivitySummary({ session, paneIds }: SessionActivityProps) {
  const blocked = useSessionBlockedPaneCount(paneIds);
  const { workingPanes } = useSessionActivity(session.id);
  return <SessionActivityCount blocked={blocked} working={workingPanes} panes={paneIds.length + session.associations.filter(member => member.machine).length} />;
}

/**
 * "N need input", else nothing while Panes work (the spinner carries the count, T-163), else the
 * plain Pane count.
 */
export function SessionActivityCount({ blocked, working, panes }: { blocked: number; working: number; panes: number }) {
  if (blocked > 0) return <span className="pr-1 text-[10px] tabular-nums text-status-error">{blocked} need{blocked === 1 ? 's' : ''} input</span>;
  if (working > 0) return null;
  if (panes === 0) return null;
  return <span className="pr-1 text-[10px] tabular-nums text-text-muted">{panes}</span>;
}
