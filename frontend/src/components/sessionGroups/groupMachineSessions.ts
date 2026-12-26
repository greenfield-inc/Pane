import { askingFirst, askToSave } from '../../stores/paneCloudStore';
import { AskToSave } from '../../utils/askToSave';
import { commandOnMachine } from '../../utils/machineRowActions';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import type { PaneCloudAsk } from '../../../../shared/types/paneCloud';
import type { MachineSessionRef } from '../../utils/sessionDrag';

/**
 * Moves Sessions of All machines into a group (null: out of their group), one command per Session
 * on its own machine. Those a machine would start saving to Pane Cloud move once the person said yes.
 * Resolves to what to tell the person when some did not move, else null.
 */
export async function groupMachineSessions(sessions: readonly MachineSessionRef[], groupId: string | null): Promise<string | null> {
  const move = (one: MachineSessionRef, yes?: PaneCloudAsk[]) => commandOnMachine(one.machineId, { type: 'group-session', sessionId: one.sessionId, groupId, ...(yes && { yes }) });
  const first = await Promise.allSettled(sessions.map(one => move(one)));
  const asks = first.map(result => result.status === 'rejected' && result.reason instanceof AskToSave ? result.reason.ask : undefined);
  const results = [...first];
  // One question per organization. Said no: they stay where they are, which needs no message.
  for (const organization of new Set(asks.flatMap(ask => ask?.organization ?? []))) {
    const asked = asks.flatMap((ask, index) => ask?.organization === organization ? [{ ask, index }] : []);
    const yes = await askToSave({ organization, sessions: asked.flatMap(({ ask }) => ask.sessions) }, { is: 'move' });
    // One at a time: a list that changed meanwhile asks again.
    for (const { ask, index } of asked) results[index] = yes ? (await Promise.allSettled([askingFirst(said => move(sessions[index], said), { is: 'move' }, [ask]).then(() => undefined)]))[0] : { status: 'fulfilled', value: undefined };
  }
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
