import { create } from 'zustand';
import { groupMoveMessage, tileOfSession, type SessionGroup } from '../../../shared/types/sessionGroups';
import { groupMachineSessions } from '../components/sessionGroups/groupMachineSessions';
import type { MachineSessionRef } from '../utils/sessionDrag';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';
import { useAllMachinesStore } from './allMachinesStore';
import { showActionError } from './errorStore';
import { useOrchestrationSessionStore } from './orchestrationSessionStore';
import { askingFirst, offerToDelete, stoppedByMove } from './paneCloudStore';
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

/** The listed Session a move names. */
function listed({ machineId, sessionId }: MovedSession) {
  const sessions = machineId ? useAllMachinesStore.getState().snapshots[machineId]?.sessions : useOrchestrationSessionStore.getState().sessions;
  return sessions?.find(session => session.id === sessionId);
}

/**
 * Sends the moves, asking first when they start saving to Pane Cloud, then offers to delete what was
 * saved of those they stop saving. One after another, since only one question can be open.
 * Resolves to those that went through and what to tell the person about the others.
 */
async function send(moves: ReadonlyArray<{ sessions: readonly MovedSession[]; groupId: string | null }>): Promise<{ moved: readonly MovedSession[]; failure: string | null }> {
  const stops = new Map(moves.flatMap(({ sessions, groupId }) => sessions.map(one => {
    const session = listed(one);
    return [one, session ? stoppedByMove([{ session, machineId: one.machineId }], groupId) : []] as const;
  })));
  const results: Array<Awaited<ReturnType<typeof move>>> = [];
  for (const { sessions, groupId } of moves) results.push(await move(sessions, groupId));
  const moved = results.flatMap(result => result.moved);
  offerToDelete(moved.flatMap(one => stops.get(one) ?? []));
  return { moved, failure: results.flatMap(result => result.failure ?? []).join(' ') || null };
}

async function move(sessions: readonly MovedSession[], groupId: string | null): Promise<{ moved: readonly MovedSession[]; failure: string | null }> {
  const onMachines = sessions.filter((one): one is MachineSessionRef => Boolean(one.machineId));
  if (onMachines.length > 0) return groupMachineSessions(onMachines, groupId);
  try {
    const moved = await askingFirst(yes => useSessionGroupsStore.getState().assign(sessions.map(one => one.sessionId), groupId, yes), { is: 'move' });
    return { moved: moved ? sessions : [], failure: null };
  } catch (cause) {
    return { moved: [], failure: `${sessions.length === 1 ? 'The Session was' : 'The Sessions were'} not moved. ${ipcErrorMessage(cause, 'The host did not answer.')}` };
  }
}

/** The tile that lists a Session now. */
const tileNow = (one: MovedSession): string | null => tileOfSession(listed(one) ?? {}, useSessionGroupsStore.getState().groups);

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
  const { moved, failure } = await send([{ sessions: leaving, groupId }]);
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
      const back = await send(origins.map(origin => ({ sessions: moved.filter(one => (from.get(one) ?? null) === origin), groupId: origin })));
      if (back.failure) showActionError('Could not undo the move', back.failure);
    },
  } });
  return failure;
}
