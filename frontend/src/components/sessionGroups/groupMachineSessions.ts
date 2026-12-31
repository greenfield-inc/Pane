import { commandOnMachine } from '../../utils/machineRowActions';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import type { MachineSessionRef } from '../../utils/sessionDrag';

/**
 * Moves Sessions of All machines into a group (null: out of their group), one command per Session
 * on its own machine. `moved` are those that did; `failure` says what to tell the person when some did not.
 */
export async function groupMachineSessions(sessions: readonly MachineSessionRef[], groupId: string | null): Promise<{ moved: MachineSessionRef[]; failure: string | null }> {
  const results = await Promise.allSettled(sessions.map(one => commandOnMachine(one.machineId, { type: 'group-session', sessionId: one.sessionId, groupId })));
  // Sessions refused for the same reason (one machine with groups off, say) share it, given once.
  const byReason = new Map<string, string[]>();
  sessions.forEach((one, index) => {
    const result = results[index];
    if (result.status !== 'rejected') return;
    const reason = ipcErrorMessage(result.reason, 'its machine did not answer').replace(/\.$/, '');
    byReason.set(reason, [...byReason.get(reason) ?? [], one.name || 'Session']);
  });
  const moved = sessions.filter((_, index) => results[index].status === 'fulfilled');
  const failed = [...byReason].map(([reason, names]) => `${names.join(', ')} (${reason})`);
  const count = [...byReason.values()].flat().length;
  if (count === 0) return { moved, failure: null };
  const which = sessions.length === 1 ? 'The Session was' : `${count} of ${sessions.length} Sessions were`;
  return { moved, failure: `${which} not moved: ${failed.join('; ')}.` };
}
