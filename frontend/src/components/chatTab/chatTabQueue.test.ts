import { expect, it } from 'vitest';
import { REMOVED_FROM_QUEUE, takeOffQueue } from '../../../../shared/chatTabQueue';
import type { AgentChatReceipt } from '../../../../shared/types/agentChat';

const REFUSED = 'That message is no longer waiting';
/** Edit on a message whose take-back the computer refuses, or whose answer is lost, with what its record says then. */
const edit = (record: () => Promise<Pick<AgentChatReceipt, 'state' | 'error'> | undefined>) => takeOffQueue({
  unqueue: async () => { throw new Error(REFUSED); },
  receipt: async (_panelId, operationId) => { const found = await record(); return found && { operationId, generation: 1, fingerprint: '', ...found }; },
}, 'p1', { operationId: 'op-1', text: 'run the linter' });

it('takes a message back when only the answer to it got lost', async () => {
  await expect(edit(async () => ({ state: 'failed', error: REMOVED_FROM_QUEUE }))).resolves.toBeUndefined();
});

it('leaves a message the agent took, also when its turn then failed', async () => {
  await expect(edit(async () => ({ state: 'accepted' }))).rejects.toThrow(REFUSED);
  await expect(edit(async () => ({ state: 'failed', error: 'Pane closed before the turn finished.' }))).rejects.toThrow(REFUSED);
  await expect(edit(async () => undefined)).rejects.toThrow(REFUSED);
});

it('gives the words back in the error when nobody can say whether the message left the queue', async () => {
  await expect(edit(async () => { throw new Error('The connection to the host dropped.'); })).rejects.toThrow('run the linter');
});
