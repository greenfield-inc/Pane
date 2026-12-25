import { expect, it } from 'vitest';
import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import type { SessionTrigger, SessionTriggerInput } from '../../../shared/types/sessionTrigger';
import type { PaneCommandValue } from '../daemon/commandRegistry';
import type { OrchestrationSessionManager } from '../services/orchestrationSessionManager';
import type { SessionWebhooks } from '../services/webhooks/sessionWebhooks';
import { registerSessionWebhookHandlers } from './sessionWebhooks';

function partial<Contract>(value: Partial<Contract>): Contract {
  // SAFETY: the test supplies every member these handlers use.
  return value as Contract;
}

/** The handlers over one Session kept in memory, and a secret store that is locked. */
function locked(triggers: SessionTrigger[]) {
  const session = { triggers };
  const handlers = new Map<string, (event: unknown, ...args: PaneCommandValue[]) => Promise<unknown>>();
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
  const webhooks = partial<SessionWebhooks>({ isReady: async () => false, renew: async () => { throw new Error('The keychain is locked'); } });
  registerSessionWebhookHandlers({ handle: (channel, listener) => { handlers.set(channel, async (event, ...args) => listener(partial(event ?? {}), ...args)); } }, { orchestrationSessionManager: manager, sessionWebhooks: webhooks });
  const save = (input: { id?: string; enabled: boolean }) => handlers.get('session-webhooks:save')!({}, { sessionId: 's1' }, { name: 'CI broke on main', prompt: 'Find the cause.', webhook: { from: 'github', repository: 'octo-org/example-app', result: 'failure' }, compact: false, ...input });
  return { session, save };
}

it('leaves no webhook trigger on, or behind, when its secret could not be kept', async () => {
  const proposal = partial<SessionTrigger>({ id: 'p1', name: 'CI broke on main', prompt: 'Find the cause.', enabled: false, runs: [] });
  const at = locked([proposal]);
  expect(await at.save({ id: 'p1', enabled: true })).toMatchObject({ success: false, error: expect.stringContaining('The keychain is locked') });
  expect(at.session.triggers).toMatchObject([{ id: 'p1', enabled: false }]);
  expect(await at.save({ enabled: true })).toMatchObject({ success: false });
  expect(at.session.triggers.map(item => item.id)).toEqual(['p1']);
});
