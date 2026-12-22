import { commandOnMachine } from '../../utils/machineRowActions';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import type { MachineSessionRef } from '../../utils/sessionDrag';

/**
 * Moves Sessions of All machines into a group (null: out of their group), one command per Session
 * on its own machine. Resolves to what to tell the person when some did not move, else null.
 */
export async function groupMachineSessions(sessions: readonly MachineSessionRef[], groupId: string | null): Promise<string | null> {
  const results = await Promise.allSettled(sessions.map(one => commandOnMachine(one.machineId, { type: 'group-session', sessionId: one.sessionId, groupId })));
  const failed = sessions.flatMap((one, index) => {
    const result = results[index];
    return result.status === 'rejected' ? [`${one.name || 'Session'} (${ipcErrorMessage(result.reason, 'its machine did not answer').replace(/\.$/, '')})`] : [];
  });
  if (failed.length === 0) return null;
  const which = sessions.length === 1 ? 'The Session was' : `${failed.length} of ${sessions.length} Sessions were`;
  return `${which} not moved: ${failed.join('; ')}.`;
}
