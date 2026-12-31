import type { ReactNode } from 'react';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { sessionWaitingCount, useNotifyStore } from '../../stores/notifyStore';
import { readyCount } from './approvalCard';
import { useSessionApprovals } from './useSessionApprovals';
import { useSessionTodoScope } from '../../stores/todosStore';
import { SessionActivityCount } from '../SessionActivity';
import { AmberCount } from './AmberCount';

/** A Session's count of approvals waiting on the person, and what its label adds for those back ready again. */
function useWaitingCounts(sessionId: string, machineId?: string) {
  // Its to-dos' approvals (their own hidden Sessions' too) count on its row, each once (T-22).
  const todos = useSessionTodoScope(sessionId, machineId);
  const count = useNotifyStore((state) => sessionWaitingCount(state.snapshot, sessionId, todos));
  const ready = readyCount(useSessionApprovals(sessionId, machineId));
  return { count, readyLabel: ready > 0 ? `, ${ready} ready again` : '' };
}

function ApprovalsBadge({ sessionId, count, readyLabel, opensApprovals }: { sessionId: string; count: number; readyLabel: string; opensApprovals: boolean }) {
  return (
    <AmberCount
      count={count}
      className={opensApprovals ? 'pointer-events-auto cursor-pointer' : undefined}
      aria-label={`${count} ${count === 1 ? 'approval' : 'approvals'} waiting${readyLabel}`}
      data-testid="session-approvals-count"
      // Inside the row's button: the row's click opens the Session, and on the count, its approvals too.
      data-opens-approvals={opensApprovals ? sessionId : undefined}
    />
  );
}

/**
 * A Session row's indicator (D-38): the amber count of approvals waiting from it, or, at zero,
 * whatever the row shows otherwise. Both sit in one fixed-height box, so the row never shifts.
 * One that came back ready again is said in the row's tooltip and in this count's label. With
 * `opensApprovals`, a click on the count also opens the Session's newest ready-again approval, or its
 * first waiting one (J15); the row's own click opens the Session.
 */
export function SessionApprovalsCount({ sessionId, machineId, otherwise, opensApprovals = false }: {
  sessionId: string;
  machineId?: string;
  otherwise: ReactNode;
  opensApprovals?: boolean;
}) {
  const { count, readyLabel } = useWaitingCounts(sessionId, machineId);
  return (
    <span className="pointer-events-none ml-auto inline-flex h-[18px] shrink-0 items-center justify-end" data-testid="session-approvals-slot">
      {count > 0 ? <ApprovalsBadge sessionId={sessionId} count={count} readyLabel={readyLabel} opensApprovals={opensApprovals} /> : otherwise}
    </span>
  );
}

/**
 * Profiles on: a Session row's count, the same in every list. One that shows nothing takes no space, so
 * what a row does show sits together at its end. A count that shows keeps one column, as wide as a
 * one-digit badge (a wider one overflows it evenly), so badges and the marks beside them line up from row to row.
 */
export function SessionRowCounts({ session, machineId, opensApprovals = false, working, panes }: {
  session: OrchestrationSessionSummary;
  machineId?: string;
  opensApprovals?: boolean;
  working: number;
  panes: number;
}) {
  const { count, readyLabel } = useWaitingCounts(session.id, machineId);
  return (
    <span className="pointer-events-none flex h-[18px] w-[18px] shrink-0 items-center justify-center empty:hidden" data-testid="session-approvals-slot">
      {count > 0
        ? <ApprovalsBadge sessionId={session.id} count={count} readyLabel={readyLabel} opensApprovals={opensApprovals} />
        : <SessionActivityCount working={working} panes={panes} />}
    </span>
  );
}
