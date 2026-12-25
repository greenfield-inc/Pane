import type { IpcMain } from 'electron';
import { expect, it } from 'vitest';
import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import type { SessionTrigger, SessionTriggerInput } from '../../../shared/types/sessionTrigger';
import type { OrchestrationSessionManager } from '../services/orchestrationSessionManager';
import type { SessionWebhooks } from '../services/webhooks/sessionWebhooks';
import { registerSessionWebhookHandlers } from './sessionWebhooks';

function partial<Contract>(value: Partial<Contract>): Contract {
  // SAFETY: the test supplies every member these handlers use.
  return value as Contract;
}

/** The handlers over one Session kept in memory, and a secret store that is locked. `isReady`: whether a trigger has a secret there. */
function locked(triggers: SessionTrigger[], isReady: SessionWebhooks['isReady'] = async () => false) {
  const session = { triggers };
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>();
  const manager = partial<OrchestrationSessionManager>({
    get: async () => partial<OrchestrationSessionRecord>({ name: 'App', triggers: session.triggers }),
    saveTrigger: async (_selector, input: SessionTriggerInput & { id?: string }) => {
      const id = input.id ?? 'new';
      const trigger = partial<SessionTrigger>({ id, name: input.name, prompt: input.prompt, webhook: input.webhook, enabled: input.enabled, runs: [] });
      session.triggers = [...session.triggers.filter(item => item.id !== id), trigger];
      return { trigger, session: partial<OrchestrationSessionRecord>({ triggers: session.triggers }) };
    },
    deleteTrigger: async (_selector, id: string) => {
      session.triggers = session.triggers.filter(item => item.id !== id);
      return partial<OrchestrationSessionRecord>({ triggers: session.triggers });
    },
  });
  const webhooks = partial<SessionWebhooks>({ isReady, renew: async () => { throw new Error('The keychain is locked'); } });
  registerSessionWebhookHandlers({ handle: (channel, listener) => { handlers.set(channel, listener); } }, { orchestrationSessionManager: manager, sessionWebhooks: webhooks });
  const save = async (input: { id?: string; enabled: boolean }, secret?: string): Promise<{ success: boolean; error?: string }> =>
    handlers.get('session-webhooks:save')!(partial({}), { sessionId: 's1' }, { name: 'New order', prompt: 'Look at it.', webhook: { from: 'signed', fields: ['type'] }, compact: false, ...input }, secret);
  return { session, save };
}

it('leaves no webhook trigger on, or behind, when its secret could not be kept', async () => {
  const proposal = partial<SessionTrigger>({ id: 'p1', name: 'New order', prompt: 'Look at it.', enabled: false, runs: [] });
  const at = locked([proposal]);
  expect(await at.save({ id: 'p1', enabled: true })).toMatchObject({ success: false, error: expect.stringContaining('The keychain is locked') });
  expect(at.session.triggers).toMatchObject([{ id: 'p1', enabled: false }]);
  expect(await at.save({ enabled: true })).toMatchObject({ success: false });
  expect(at.session.triggers.map(item => item.id)).toEqual(['p1']);
});

it('leaves a stopped webhook trigger as it was when it can’t start again', async () => {
  const stopped = partial<SessionTrigger>({ id: 'w1', name: 'New order', prompt: 'Look at it.', enabled: false, runs: [], limit: 4, sentRuns: 4, stopped: { at: '2026-01-15T07:30:00.000Z', by: 'limit' } });
  const at = locked([stopped], async () => { throw new Error('Pane can’t read this webhook’s secret'); });
  expect(await at.save({ id: 'w1', enabled: true })).toMatchObject({ success: false });
  expect(await at.save({ id: 'w1', enabled: true }, `whsec_${'x'.repeat(32)}`)).toMatchObject({ success: false, error: expect.stringContaining('not a whole secret') });
  expect(at.session.triggers).toEqual([stopped]);
});
