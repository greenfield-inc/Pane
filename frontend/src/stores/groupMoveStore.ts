import { create } from 'zustand';
import { groupMoveMessage, tileOfSession, type SessionGroup } from '../../../shared/types/sessionGroups';
import { groupMachineSessions } from '../components/sessionGroups/groupMachineSessions';
import type { MachineSessionRef } from '../utils/sessionDrag';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';
import { useAllMachinesStore } from './allMachinesStore';
import { showActionError } from './errorStore';
import { useOrchestrationSessionStore } from './orchestrationSessionStore';
import { useSessionGroupsStore } from './sessionGroupsStore';

interface GroupMove {
  key: number;
  message: string;
  /** The group they went to; undefined when they left theirs. */
  group: SessionGroup | undefined;
  /** The host whose Sessions moved, for those of the one-computer sidebar. */
  hostRevision: number | null;
  undo: () => Promise<void>;
}

/** The last move into or out of a group, while its note with Undo shows. */
export const useGroupMoveStore = create<{ move: GroupMove | null }>(() => ({ move: null }));

let moves = 0;

/** A Session to move: on its own machine in All machines, else on the host the window shows. */
export type MovedSession = Omit<MachineSessionRef, 'machineId'> & { machineId?: string };

/** Sends the moves; resolves to those that went through and what to tell the person about the others. */
async function send(sessions: readonly MovedSession[], groupId: string | null): Promise<{ moved: readonly MovedSession[]; failure: string | null }> {
  const onMachines = sessions.filter((one): one is MachineSessionRef => Boolean(one.machineId));
  if (onMachines.length > 0) return groupMachineSessions(onMachines, groupId);
  try {
    await useSessionGroupsStore.getState().assign(sessions.map(one => one.sessionId), groupId);
    return { moved: sessions, failure: null };
  } catch (cause) {
    return { moved: [], failure: `${sessions.length === 1 ? 'The Session was' : 'The Sessions were'} not moved. ${ipcErrorMessage(cause, 'The host did not answer.')}` };
  }
}

/** The tile that lists a Session now. */
function tileNow({ machineId, sessionId }: MovedSession): string | null {
  const sessions = machineId ? useAllMachinesStore.getState().snapshots[machineId]?.sessions : useOrchestrationSessionStore.getState().sessions;
  return tileOfSession(sessions?.find(session => session.id === sessionId) ?? {}, useSessionGroupsStore.getState().groups);
}

/**
 * Moves Sessions into a group (null: out of theirs), from a tile drop or Move to group, and shows the
 * note with Undo. Undo gives each its group back; a move never changes the Sessions' order, so they
 * return to their places. Resolves to what to tell the person when some did not move, else null.
 */
export async function moveSessionsToGroup(sessions: readonly MovedSession[], groupId: string | null): Promise<string | null> {
  const from = new Map(sessions.map(one => [one, tileNow(one)]));
  const leaving = sessions.filter(one => from.get(one) !== groupId);
  if (leaving.length === 0) return null;
  const { hostRevision } = useOrchestrationSessionStore.getState();
  const { moved, failure } = await send(leaving, groupId);
  if (moved.length === 0) return failure;

  const origins = [...new Set(moved.map(one => from.get(one) ?? null))];
  const { groups } = useSessionGroupsStore.getState();
  const find = (id: string | null) => groups.find(group => group.id === id);
  useGroupMoveStore.setState({ move: {
    key: ++moves,
    message: groupMoveMessage(moved.map(one => one.name), find(groupId), origins.length === 1 ? find(origins[0]) : undefined),
    group: find(groupId),
    hostRevision: moved.some(one => one.machineId) ? null : hostRevision,
    undo: async () => {
      useGroupMoveStore.setState({ move: null });
      const back = await Promise.all(origins.map(origin => send(moved.filter(one => (from.get(one) ?? null) === origin), origin)));
      const failures = back.flatMap(result => result.failure ?? []);
      if (failures.length > 0) showActionError('Could not undo the move', failures.join(' '));
    },
  } });
  return failure;
}
