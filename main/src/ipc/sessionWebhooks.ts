import type { IpcMain } from 'electron';
import { PaneError, paneErrorText } from '../../../shared/paneError';
import type { OrchestrationSessionSelector } from '../../../shared/types/orchestrationSession';
import type { SessionTrigger } from '../../../shared/types/sessionTrigger';
import type { SessionWebhook, SessionWebhookSaved } from '../../../shared/types/sessionWebhook';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { PaneCommandValue } from '../daemon/commandRegistry';
import type { SessionWebhooks } from '../services/webhooks/sessionWebhooks';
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
    const secret = decodeBoundary(typed, secretSchema)?.trim() || undefined;
    if (!input.webhook) throw new PaneError('ERR_TRIGGER_WEBHOOK', 'Say what the webhook trigger waits for. Nothing was saved.', 'Pick GitHub or another app.');
    const { trigger } = await manager.saveTrigger(selector, input, 'user', { window: true });
    const { webhook } = trigger;
    // Paused, it needs no address yet.
    if (!webhook || (!trigger.enabled && !secret) || (!secret && await webhooks.isReady(trigger.id, webhook))) return { triggerId: trigger.id };
    try {
      return { triggerId: trigger.id, link: await webhooks.renew(trigger.id, webhook, secret) };
    } catch (error) {
      // A new one whose secret could not be kept is not left behind for the next try to add a second.
      if (!input.id) await manager.deleteTrigger(selector, trigger.id, 'user');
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
