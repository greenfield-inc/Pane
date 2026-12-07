import type { IpcMain } from 'electron';
import { approvalHolder } from '../../../shared/approvalStatus';
import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import type { NotifySharedState } from '../../../shared/types/notify';
import type { StatusHistory } from '../../../shared/types/statusHistory';
import type { PaneCommandRegistry } from '../daemon/commandRegistry';
import { StatusHistoryRecorder } from '../services/statusHistory';

const STATUS_HISTORY_CHANNEL = 'mobile:status-history';
const HEARTBEAT_MS = 60_000;

/** What the record is made from; the registrar owns no service of its own, so a test hands it stand-ins. */
export interface StatusHistorySources {
  /** Where finished slots are kept. */
  file: string;
  /** The agent-status stream terminal and chat tabs share (`terminalPanelManager`). */
  agents: { on(event: 'agent-status', listener: (event: PanelAgentStatusEvent) => void): void };
  /** This computer's approvals: `queue` emits `change`, `sharedState` lists them. */
  notify: { queue: { on(event: 'change', listener: () => void): void }; sharedState(): NotifySharedState };
  /** Whether a tab still has an agent; a closed tab sends no last status. */
  stillOpen(panelId: string): boolean;
  now?: () => number;
}

/**
 * Records this computer's last two hours and serves them as `mobile:status-history`, for the phone's
 * Status board widget. Returns what to call when Pane quits.
 */
export function registerStatusHistoryHandlers(ipcMain: IpcMain, commandRegistry: PaneCommandRegistry, sources: StatusHistorySources) {
  const history = new StatusHistoryRecorder({ now: sources.now ?? Date.now, file: sources.file });

  sources.agents.on('agent-status', event => history.observe(event.panelId, event.state));
  // Approvals waiting on the person: still open, and not with the agent after a reply.
  const countWaiting = () => history.setWaiting(sources.notify.sharedState().items.filter(item => approvalHolder(item) === 'you').length);
  sources.notify.queue.on('change', countWaiting);
  countWaiting();

  const heartbeat = setInterval(() => {
    for (const panelId of history.tracked()) if (!sources.stillOpen(panelId)) history.forget(panelId);
    history.tick();
  }, HEARTBEAT_MS);
  // Never hold the process open just to keep the record.
  heartbeat.unref();

  commandRegistry.register(STATUS_HISTORY_CHANNEL, (): StatusHistory => history.read());
  commandRegistry.bindChannels(ipcMain, [STATUS_HISTORY_CHANNEL]);

  return {
    stop() {
      clearInterval(heartbeat);
      history.flush();
    },
  };
}
