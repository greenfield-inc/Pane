import { useMemo } from 'react';
import { emptyTodoScope } from '../../../../shared/sessionTodos';
import { useAllMachinesTree } from '../../hooks/useAllMachinesTree';
import { isAllMachinesOn, useAllMachinesStore } from '../../stores/allMachinesStore';
import { sessionWaitingCount, useNotifyStore } from '../../stores/notifyStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { useSessionMachineScope } from '../../stores/todosStore';

export interface GroupCounts { sessions: number; waiting: number }

/**
 * How many Sessions each group has, and how many cards from them wait on you, as their rows' badges add up:
 * this machine's, or every machine's in All machines.
 */
export function useGroupCounts(): ReadonlyMap<string, GroupCounts> {
  const allMachines = useAllMachinesStore(isAllMachinesOn);
  const { tree } = useAllMachinesTree();
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const snapshot = useNotifyStore(state => state.snapshot);
  const machineScope = useSessionMachineScope();
  return useMemo(() => {
    const counts = new Map<string, GroupCounts>();
    const rows = allMachines
      ? tree.sessions.map(row => ({ session: row.session, scope: emptyTodoScope(row.machine.id), badge: true }))
      // A row under Snoozed has no badge; All machines lists a snoozed Session like any other.
      : sessions.map(session => ({ session, scope: machineScope, badge: !session.snooze }));
    for (const { session, scope, badge } of rows) {
      if (!session.groupId || session.archived) continue;
      const count = counts.get(session.groupId) ?? { sessions: 0, waiting: 0 };
      counts.set(session.groupId, { sessions: count.sessions + 1, waiting: count.waiting + (badge ? sessionWaitingCount(snapshot, session.id, scope) : 0) });
    }
    return counts;
  }, [allMachines, tree.sessions, sessions, snapshot, machineScope]);
}
