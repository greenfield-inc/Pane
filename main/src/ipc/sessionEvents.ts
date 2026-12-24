import { PaneError } from '../../../shared/paneError';
import { parseMessageRef } from '../../../shared/types/agentMessages';
import { leadingQn } from '../../../shared/leadingQn';
import type { AskCardResult, SessionNextResult } from '../../../shared/types/sessionEvents';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { paneCommandCaller, paneCommandSignal, type PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import { sessionGetsEvents } from '../services/sessionEvents/sessionEventsHost';
import type { NotifyService } from '../services/notify/notifyService';
import type { AppServices } from './types';

/** The longest a timer runs: 24 days. */
const MAX_WAIT_MS = 2 ** 31 - 1;

const postedSchema = boundary.object({
  id: boundary.optional(boundary.string),
  unavailable: boundary.optional(boundary.string),
  next: boundary.optional(boundary.string),
  warnings: boundary.optional(boundary.array(boundary.string)),
});

/** The Session whose orchestrator calls; from its first call on, it gets events. Where it gets none now, `next` still reads what was recorded. */
async function requireEventSession(services: Pick<AppServices, 'configManager' | 'orchestrationSessionManager' | 'sessionEvents'>, reads = false): Promise<string> {
  const manager = services.orchestrationSessionManager;
  const caller = paneCommandCaller();
  const session = caller?.panelId ? manager?.todoSessionOfPanel(caller.panelId, caller.paneId) : undefined;
  const on = services.configManager.getConfig().sessionWorkersEnabled === true;
  const leftover = reads && session !== undefined && services.sessionEvents?.hasUnread(session.sessionId) === true;
  if (!manager || !on && !leftover) {
    throw new PaneError('ERR_EVENTS_OFF', 'Session events are off on this computer. Nothing was changed.',
      'Use runpane watch, inbox and notify, or ask the person to turn on Settings > Advanced > Experimental > Sessions: Branches and Workers.');
  }
  const current = session && manager.todoSessionInfo(session.sessionId);
  if (!current || current.orchestratorPanelId !== caller?.panelId) {
    throw new PaneError('ERR_EVENTS_ORCHESTRATOR', session
      ? `Only the current orchestrator of "${session.sessionName}" gets its events, and this tab is not it. Nothing was changed.`
      : 'This command runs in a Session\'s orchestrator tab, and this is not one. Nothing was changed.',
    'A worker tells its orchestrator something with runpane report.');
  }
  if (sessionGetsEvents(services, current.id) || leftover) return current.id;
  // Moved back while its orchestrator worked: this call follows the old text, so it isn't its choice to switch.
  if (services.sessionEvents?.takeUntold(current.id)) {
    throw new PaneError('ERR_EVENTS_MOVED_BACK', 'This Session is back on its earlier Pane commands. Nothing was changed.', 'Read AGENTS.md in this folder again and use the commands it gives.');
  }
  await manager.turnOnEvents(current.id);
  void services.sessionEvents?.tellCommandsChanged([current.id]);
  return current.id;
}

export function registerSessionEventHandlers(services: AppServices, commandRegistry: PaneCommandRegistry, notify: NotifyService): void {
  const events = () => {
    if (!services.sessionEvents) throw new PaneError('ERR_EVENTS_UNAVAILABLE', 'This Pane has not started its Session events. Nothing was changed.', 'Try again in a moment.');
    return services.sessionEvents;
  };

  commandRegistry.register('runpane:next', async (value: PaneCommandValue): Promise<SessionNextResult> => {
    const { wait, timeoutMs } = decodeBoundary(value, boundary.object({ wait: boundary.boolean, timeoutMs: boundary.optional(boundary.number) }));
    const signal = paneCommandSignal();
    const waitMs = wait ? Math.min(timeoutMs || MAX_WAIT_MS, MAX_WAIT_MS) : 0;
    const { events: unread, waiting } = await events().next(await requireEventSession(services, true), waitMs, signal);
    return waiting > 0 ? { ok: true, events: unread, waiting } : { ok: true, events: unread };
  });

  // `runpane ask` with a card: what `notify` takes, posted, and its answer comes as an event.
  commandRegistry.register('runpane:ask', async (request: PaneCommandValue): Promise<AskCardResult> => {
    await requireEventSession(services);
    const result = decodeBoundary(await commandRegistry.invoke('runpane:notify', [request, true]), postedSchema);
    if (result.unavailable !== undefined) throw new PaneError('ERR_ASK_NOT_POSTED', `The card was not posted: ${result.unavailable}`, result.next ?? 'Try again in a moment.');
    const posted: AskCardResult = { ok: true };
    if (result.id) {
      posted.id = result.id;
      const ref = leadingQn(notify.queue.find(result.id)?.title ?? '');
      if (ref) posted.ref = ref;
    }
    if (result.warnings) posted.warnings = result.warnings;
    return posted;
  });

  // The command printed them: only now are they read.
  commandRegistry.register('runpane:next:confirm', async (value: PaneCommandValue): Promise<{ ok: true }> => {
    const { events: refs } = decodeBoundary(value, boundary.object({ events: boundary.array(boundary.string) }));
    events().confirm(await requireEventSession(services, true), refs.flatMap(ref => parseMessageRef(ref) ?? []));
    return { ok: true };
  });
}
