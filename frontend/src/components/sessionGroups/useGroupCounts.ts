import { useMemo } from 'react';
import { useAllMachinesTree } from '../../hooks/useAllMachinesTree';
import { isAllMachinesOn, useAllMachinesStore } from '../../stores/allMachinesStore';
import { sessionWaitingCount, useNotifyStore } from '../../stores/notifyStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { useSessionTodoScopes } from '../../stores/todosStore';

export interface GroupCounts { sessions: number; waiting: number }

/**
 * How many Sessions each group has, and how many cards from them wait on you, as its Sessions' rows count them
 * (SessionApprovalsCount): this machine's, or every machine's in All machines.
 */
export function useGroupCounts(): ReadonlyMap<string, GroupCounts> {
  const allMachines = useAllMachinesStore(isAllMachinesOn);
  const { tree } = useAllMachinesTree();
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const snapshot = useNotifyStore(state => state.snapshot);
  const scopeOf = useSessionTodoScopes();
  return useMemo(() => {
    const counts = new Map<string, GroupCounts>();
    const rows = allMachines
      ? tree.sessions.map(row => ({ session: row.session, machineId: row.machine.id, counted: true }))
      // Under Snoozed a row has no count; All machines lists a snoozed Session like any other.
      : sessions.map(session => ({ session, machineId: undefined, counted: !session.snooze }));
    for (const { session, machineId, counted } of rows) {
      if (!session.groupId || session.archived) continue;
      const count = counts.get(session.groupId) ?? { sessions: 0, waiting: 0 };
      const waiting = counted ? sessionWaitingCount(snapshot, session.id, scopeOf(session.id, machineId)) : 0;
      counts.set(session.groupId, { sessions: count.sessions + 1, waiting: count.waiting + waiting });
    }
    return counts;
  }, [allMachines, tree.sessions, sessions, snapshot, scopeOf]);
}
