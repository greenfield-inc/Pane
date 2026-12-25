import type { IpcMain } from 'electron';
import { PaneError } from '../../../shared/paneError';
import type { OrchestrationSessionSelector } from '../../../shared/types/orchestrationSession';
import type { SessionTrigger } from '../../../shared/types/sessionTrigger';
import type { SessionWebhook, SessionWebhookSaved } from '../../../shared/types/sessionWebhook';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { PaneCommandValue } from '../daemon/commandRegistry';
import { ownSecret, type SessionWebhooks } from '../services/webhooks/sessionWebhooks';
import { decodeSelector, invokeSafely, saveTriggerSchema } from './orchestrationSessions';
import type { AppServices } from './types';

const secretSchema = boundary.optional(boundary.string);

/**
 * Setting up webhook triggers: the only way to turn one on, change it, or see a new secret. These channels are
 * this window's own. They are not daemon commands, so no agent, `runpane`, phone, linked computer or teammate reaches them.
 */
export function registerSessionWebhookHandlers(ipcMain: Pick<IpcMain, 'handle'>, services: Pick<AppServices, 'orchestrationSessionManager' | 'sessionWebhooks'>): void {
  const parts = () => {
    const { orchestrationSessionManager: manager, sessionWebhooks: webhooks } = services;
    if (!manager || !webhooks) throw new PaneError('ERR_WEBHOOKS_STARTING', 'Pane is still starting, so webhooks are not ready.', 'Try again in a moment.');
    return { manager, webhooks };
  };
  const webhookTrigger = async (selector: OrchestrationSessionSelector, id: string): Promise<{ trigger: SessionTrigger; webhook: SessionWebhook; webhooks: SessionWebhooks }> => {
    const { manager, webhooks } = parts();
    const session = await manager.get(selector);
    const trigger = session.triggers?.find(item => item.id === id);
    if (!trigger?.webhook) throw new PaneError('ERR_TRIGGER_NOT_FOUND', `Session ${session.name} has no such webhook trigger. It may have been deleted.`, 'Close the list and open it again.');
    return { trigger, webhook: trigger.webhook, webhooks };
  };

  ipcMain.handle('session-webhooks:save', (_event, value: PaneCommandValue, request?: PaneCommandValue, typed?: PaneCommandValue) => invokeSafely(async (): Promise<SessionWebhookSaved> => {
    const { manager, webhooks } = parts();
    const selector = decodeSelector(value);
    const input = decodeBoundary(request, saveTriggerSchema);
    if (!input.webhook) throw new PaneError('ERR_TRIGGER_WEBHOOK', 'Say what the webhook trigger waits for. Nothing was saved.', 'Pick GitHub or another app.');
    // Refused, where that can be told, before anything is saved: turning a stopped trigger on forgets why it had stopped.
    const secret = ownSecret(input.webhook, decodeBoundary(typed, secretSchema));
    const previous = input.id === undefined ? undefined : (await manager.get(selector)).triggers?.find(item => item.id === input.id);
    if (previous && input.enabled && !secret) await webhooks.isReady(previous.id, input.webhook);
    const { trigger } = await manager.saveTrigger(selector, input, 'user', { window: true });
    const { webhook } = trigger;
    try {
      // Paused, it needs no address yet.
      if (!webhook || (!trigger.enabled && !secret) || (!secret && await webhooks.isReady(trigger.id, webhook))) return { triggerId: trigger.id };
      return { triggerId: trigger.id, link: await webhooks.renew(trigger.id, webhook, secret) };
    } catch (error) {
      // Its secret could not be kept: a new one is not left behind for the next try to add a second, and no other is left on without an address.
      if (!input.id) await manager.deleteTrigger(selector, trigger.id, 'user');
      else if (trigger.enabled && !previous?.enabled) await manager.saveTrigger(selector, { ...input, enabled: false }, 'user', { window: true });
      throw error;
    }
  }));

  ipcMain.handle('session-webhooks:status', (_event, value: PaneCommandValue, id: PaneCommandValue) => invokeSafely(async () => {
    const { trigger, webhook, webhooks } = await webhookTrigger(decodeSelector(value), decodeBoundary(id, boundary.nonEmptyString));
    return webhooks.status(trigger.id, webhook);
  }));

  ipcMain.handle('session-webhooks:renew', (_event, value: PaneCommandValue, id: PaneCommandValue, typed?: PaneCommandValue) => invokeSafely(async () => {
    const { trigger, webhook, webhooks } = await webhookTrigger(decodeSelector(value), decodeBoundary(id, boundary.nonEmptyString));
    return webhooks.renew(trigger.id, webhook, decodeBoundary(typed, secretSchema));
  }));
}
