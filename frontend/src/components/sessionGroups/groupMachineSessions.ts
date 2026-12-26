import { askToSave } from '../../stores/paneCloudStore';
import { AskToSave } from '../../utils/askToSave';
import { commandOnMachine } from '../../utils/machineRowActions';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import type { MachineSessionRef } from '../../utils/sessionDrag';

/**
 * Moves Sessions of All machines into a group (null: out of their group), one command per Session
 * on its own machine. Those a machine would start saving to Pane Cloud move once the person said yes.
 * Resolves to what to tell the person when some did not move, else null.
 */
export async function groupMachineSessions(sessions: readonly MachineSessionRef[], groupId: string | null): Promise<string | null> {
  const move = (one: MachineSessionRef, confirmed?: true) => commandOnMachine(one.machineId, { type: 'group-session', sessionId: one.sessionId, groupId, ...(confirmed && { confirmed }) });
  const first = await Promise.allSettled(sessions.map(one => move(one)));
  const asks = first.map(result => result.status === 'rejected' && result.reason instanceof AskToSave ? result.reason.ask : undefined);
  const organization = asks.find(ask => ask)?.organization;
  const yes = organization !== undefined && await askToSave({ organization, sessions: sessions.filter((_, index) => asks[index]).map(one => one.name || 'Session') }, { is: 'move' });
  const results = await Promise.allSettled(sessions.map(async (one, index) => {
    const result = first[index];
    // Said no: they stay where they are, which needs no message.
    if (asks[index]) { if (yes) await move(one, true); } else if (result.status === 'rejected') throw result.reason;
  }));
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
