import { useMemo } from 'react';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { tileOfSession } from '../../../../shared/types/sessionGroups';
import { emptyTodoScope } from '../../../../shared/sessionTodos';
import { useAllMachinesTree } from '../../hooks/useAllMachinesTree';
import { isAllMachinesOn, useAllMachinesStore } from '../../stores/allMachinesStore';
import { sessionWaitingCount, useNotifyStore } from '../../stores/notifyStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { useSessionGroupsStore } from '../../stores/sessionGroupsStore';
import { useSessionMachineScope } from '../../stores/todosStore';

/** Every Session in this window's lists, with its machine in All machines. */
export function useListedSessions(): ReadonlyArray<{ session: OrchestrationSessionSummary; machineId?: string }> {
  const allMachines = useAllMachinesStore(isAllMachinesOn);
  const { tree } = useAllMachinesTree();
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  return useMemo(() => allMachines ? tree.sessions.map(row => ({ session: row.session, machineId: row.machine.id })) : sessions.map(session => ({ session })), [allMachines, tree.sessions, sessions]);
}

export interface GroupCounts { sessions: number; waiting: number }

/**
 * How many Sessions each tile has (null: the first one, with those in no group), and how many cards from them wait on you, as their rows' badges add up:
 * this machine's, or every machine's in All machines.
 */
export function useGroupCounts(): ReadonlyMap<string | null, GroupCounts> {
  const allMachines = useAllMachinesStore(isAllMachinesOn);
  const { tree } = useAllMachinesTree();
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const groups = useSessionGroupsStore(state => state.groups);
  const snapshot = useNotifyStore(state => state.snapshot);
  const machineScope = useSessionMachineScope();
  return useMemo(() => {
    const counts = new Map<string | null, GroupCounts>();
    const rows = allMachines
      ? tree.sessions.map(row => ({ session: row.session, scope: emptyTodoScope(row.machine.id), badge: true }))
      // A row under Snoozed has no badge; All machines lists a snoozed Session like any other.
      : sessions.map(session => ({ session, scope: machineScope, badge: !session.snooze }));
    for (const { session, scope, badge } of rows) {
      if (session.archived) continue;
      const tile = tileOfSession(session, groups);
      const count = counts.get(tile) ?? { sessions: 0, waiting: 0 };
      counts.set(tile, { sessions: count.sessions + 1, waiting: count.waiting + (badge ? sessionWaitingCount(snapshot, session.id, scope) : 0) });
    }
    return counts;
  }, [allMachines, tree.sessions, sessions, groups, snapshot, machineScope]);
}
