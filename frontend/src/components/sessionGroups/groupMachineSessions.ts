import { commandOnMachine } from '../../utils/machineRowActions';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import type { MachineSessionRef } from '../../utils/sessionDrag';

/**
 * Moves Sessions of All machines into a group (null: out of their group), one command per Session
 * on its own machine. Resolves to what to tell the person when some did not move, else null.
 */
export async function groupMachineSessions(sessions: readonly MachineSessionRef[], groupId: string | null): Promise<string | null> {
  const results = await Promise.allSettled(sessions.map(one => commandOnMachine(one.machineId, { type: 'group-session', sessionId: one.sessionId, groupId })));
  // Sessions refused for the same reason (one machine with groups off, say) share it, given once.
  const byReason = new Map<string, string[]>();
  sessions.forEach((one, index) => {
    const result = results[index];
    if (result.status !== 'rejected') return;
    const reason = ipcErrorMessage(result.reason, 'its machine did not answer').replace(/\.$/, '');
    byReason.set(reason, [...byReason.get(reason) ?? [], one.name || 'Session']);
  });
  const failed = [...byReason].map(([reason, names]) => `${names.join(', ')} (${reason})`);
  const count = [...byReason.values()].flat().length;
  if (count === 0) return null;
  const which = sessions.length === 1 ? 'The Session was' : `${count} of ${sessions.length} Sessions were`;
  return `${which} not moved: ${failed.join('; ')}.`;
}
