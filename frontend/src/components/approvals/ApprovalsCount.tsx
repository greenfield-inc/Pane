import type { ReactNode } from 'react';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { sessionWaitingCount, useNotifyStore } from '../../stores/notifyStore';
import { readyCount } from './approvalCard';
import { useSessionApprovals } from './useSessionApprovals';
import { useSessionTodoScope } from '../../stores/todosStore';
import { SessionActivityCount } from '../SessionActivity';
import { ProfileChangedDot } from '../SessionProfileMenu';

function useWaitingCounts(sessionId: string, machineId?: string): { count: number; ready: number } {
  // Its to-dos' approvals (their own hidden Sessions' too) count on its row, each once (T-22).
  const todos = useSessionTodoScope(sessionId, machineId);
  const count = useNotifyStore((state) => sessionWaitingCount(state.snapshot, sessionId, todos));
  return { count, ready: readyCount(useSessionApprovals(sessionId, machineId)) };
}

function ReadyDot({ ready }: { ready: number }) {
  return (
    <span className="pointer-events-none flex h-2 w-2 shrink-0 items-center justify-center" aria-label={`${ready} ready again`} data-testid="session-approvals-ready-dot">
      <span className="h-1.5 w-1.5 rounded-full bg-status-info" />
    </span>
  );
}

function ApprovalsBadge({ sessionId, count, opensApprovals }: { sessionId: string; count: number; opensApprovals: boolean }) {
  return (
    <span
      className={`${opensApprovals ? 'pointer-events-auto cursor-pointer' : ''} inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-status-warning px-[5px] text-[11px] font-semibold tabular-nums text-text-on-status-warning`}
      aria-label={`${count} ${count === 1 ? 'approval' : 'approvals'} waiting`}
      data-testid="session-approvals-count"
      // Inside the row's button: the row's click opens the Session, and on the count, its approvals too.
      data-opens-approvals={opensApprovals ? sessionId : undefined}
    >
      {count}
    </span>
  );
}

/**
 * A Session row's indicator (D-38): the amber count of approvals waiting from it, or, at zero,
 * whatever the row shows otherwise. Both sit in one fixed-height box, so the row never shifts.
 * A blue dot says one came back ready again. With `opensApprovals`, a click on the count also
 * opens the Session's newest ready-again approval, or its first waiting one (J15); the row's own
 * click opens the Session.
 */
export function SessionApprovalsCount({ sessionId, machineId, otherwise, opensApprovals = false }: {
  sessionId: string;
  machineId?: string;
  otherwise: ReactNode;
  opensApprovals?: boolean;
}) {
  const { count, ready } = useWaitingCounts(sessionId, machineId);
  return (
    <span className="pointer-events-none ml-auto inline-flex h-[18px] shrink-0 items-center justify-end gap-1.5" data-testid="session-approvals-slot">
      {count > 0 && ready > 0 && <ReadyDot ready={ready} />}
      {count > 0 ? <ApprovalsBadge sessionId={sessionId} count={count} opensApprovals={opensApprovals} /> : otherwise}
    </span>
  );
}

/**
 * Profiles on: the end of a Session row's marks, the same in every list. The changed-profile dot and the
 * count each keep one column on every row, the count's even when it is empty, so whatever else a row shows
 * goes to their left. The count's column is as wide as a one-digit badge; a wider one overflows it evenly.
 */
export function SessionRowCounts({ session, machineId, opensApprovals = false, blocked = 0, working, panes }: {
  session: OrchestrationSessionSummary;
  machineId?: string;
  opensApprovals?: boolean;
  blocked?: number;
  working: number;
  panes: number;
}) {
  const { count, ready } = useWaitingCounts(session.id, machineId);
  const needsInput = count === 0 && blocked > 0;
  return (<>
    {count > 0 && ready > 0 && <ReadyDot ready={ready} />}
    {needsInput && <span className="min-w-0 truncate"><SessionActivityCount blocked={blocked} working={working} panes={panes} /></span>}
    {!session.paused && <ProfileChangedDot session={session} />}
    <span className="pointer-events-none flex h-[18px] w-[18px] shrink-0 items-center justify-center" data-testid="session-approvals-slot">
      {count > 0
        ? <ApprovalsBadge sessionId={session.id} count={count} opensApprovals={opensApprovals} />
        : !needsInput && <SessionActivityCount blocked={0} working={working} panes={panes} />}
    </span>
  </>);
}
