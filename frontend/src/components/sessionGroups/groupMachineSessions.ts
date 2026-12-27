import { askingFirst, askToSave } from '../../stores/paneCloudStore';
import { AskToSave } from '../../utils/askToSave';
import { commandOnMachine } from '../../utils/machineRowActions';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import type { PaneCloudAsk } from '../../../../shared/types/paneCloud';
import type { MachineSessionRef } from '../../utils/sessionDrag';

/**
 * Moves Sessions of All machines into a group (null: out of their group), one command per Session
 * on its own machine. Those a machine would start saving to Pane Cloud move once the person said yes.
 * `moved` are those that did; `failure` says what to tell the person when some did not.
 */
export async function groupMachineSessions(sessions: readonly MachineSessionRef[], groupId: string | null): Promise<{ moved: MachineSessionRef[]; failure: string | null }> {
  const move = (one: MachineSessionRef, yes?: PaneCloudAsk[]) => commandOnMachine(one.machineId, { type: 'group-session', sessionId: one.sessionId, groupId, ...(yes && { yes }) });
  const first = await Promise.allSettled(sessions.map(one => move(one)));
  const asks = first.map(result => result.status === 'rejected' && result.reason instanceof AskToSave ? result.reason.ask : undefined);
  const results: PromiseSettledResult<unknown>[] = [...first];
  // Said no: they stay where they are, which needs no message.
  const stayed = new Set<MachineSessionRef>();
  // One question per organization.
  for (const organization of new Set(asks.flatMap(ask => ask?.organization ?? []))) {
    const asked = asks.flatMap((ask, index) => ask?.organization === organization ? [{ ask, index }] : []);
    const yes = await askToSave({ organization, sessions: asked.flatMap(({ ask }) => ask.sessions) }, { is: 'move' });
    // One at a time: a list that changed meanwhile asks again.
    for (const { ask, index } of asked) {
      const [result] = await Promise.allSettled([yes && askingFirst(said => move(sessions[index], said), { is: 'move' }, [ask])]);
      results[index] = result;
      if (result.status === 'fulfilled' && !result.value) stayed.add(sessions[index]);
    }
  }
  // Sessions refused for the same reason (one machine with groups off, say) share it, given once.
  const byReason = new Map<string, string[]>();
  sessions.forEach((one, index) => {
    const result = results[index];
    if (result.status !== 'rejected') return;
    const reason = ipcErrorMessage(result.reason, 'its machine did not answer').replace(/\.$/, '');
    byReason.set(reason, [...byReason.get(reason) ?? [], one.name || 'Session']);
  });
  const moved = sessions.filter((one, index) => results[index].status === 'fulfilled' && !stayed.has(one));
  const failed = [...byReason].map(([reason, names]) => `${names.join(', ')} (${reason})`);
  const count = [...byReason.values()].flat().length;
  if (count === 0) return { moved, failure: null };
  const which = sessions.length === 1 ? 'The Session was' : `${count} of ${sessions.length} Sessions were`;
  return { moved, failure: `${which} not moved: ${failed.join('; ')}.` };
}
