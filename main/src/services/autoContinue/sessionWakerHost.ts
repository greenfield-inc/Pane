import { chatPausedMarkOf, pausedMarkOf } from '../../../../shared/types/panels';
import type { PaneCommandRegistry } from '../../daemon/commandRegistry';
import type { AppServices } from '../../ipc/types';
import { createAgentMessageHost } from '../agentMessages/agentMessageHost';
import { readPanelAgentReport } from '../agentReport';
import type { OrchestrationSessionManager } from '../orchestrationSessionManager';
import { panelManager } from '../panelManager';
import { terminalPanelManager } from '../terminalPanelManager';
import { autoContinueOn, paneTypesInto } from './autoContinueFeature';
import { sessionGetsEvents } from '../sessionEvents/sessionEventsHost';
import { askToRetry, heldByPerson, promptTyping } from '../promptTyping';
import type { SessionWakerHost } from './sessionWaker';

/** Binds SessionWaker to the running Pane, typing the way replies between agents are typed (createAgentMessageHost). */
export function createSessionWakerHost(services: AppServices, commandRegistry: PaneCommandRegistry, manager: OrchestrationSessionManager): SessionWakerHost {
  const tabs = createAgentMessageHost(services, commandRegistry);
  return {
    enabled: autoContinueOn,
    canType: (panelId, sessionId) => paneTypesInto(panelId, manager.todoSessionInfo(sessionId)?.agent ?? ''),
    // A Session that gets events hears more in them than in these notices.
    sessions: () => manager.autoContinueSessions().filter(session => !sessionGetsEvents(services, session.id)).map(session => {
      const orchestrator = session.orchestratorPanelId === null ? undefined : panelManager.getPanel(session.orchestratorPanelId);
      const panes = session.paneIds.flatMap(paneId => services.sessionManager.getSession(paneId) ?? []);
      const paused = heldByPerson(orchestrator && (pausedMarkOf(orchestrator) ?? chatPausedMarkOf(orchestrator)))
        || (panes.length > 0 && panes.length === session.paneIds.length && panes.every(pane => heldByPerson(pane.paused)));
      return { id: session.id, name: session.name, paneIds: session.paneIds, paused };
    }),
    orchestratorPanel: tabs.orchestratorPanel,
    isPanelDown: tabs.isPanelDown,
    resumePanel: tabs.resumePanel,
    ...promptTyping(commandRegistry, tabs),

    needsLook(entry) {
      // A worker on another machine: its tab can't be read from here, so its exit counts.
      if (entry.machine || !entry.panelId) return true;
      const panel = panelManager.getPanel(entry.panelId);
      // A closed tab was closed on purpose, and one that said it finished may end.
      if (!panel || pausedMarkOf(panel) || chatPausedMarkOf(panel)) return false;
      const state = readPanelAgentReport(panel)?.state;
      return state !== 'done' && state !== 'failed';
    },

    async strandedWorkers() {
      const owed = services.expectedReportTracker?.outstanding() ?? [];
      const workerPanes = new Set(manager.autoContinueSessions().flatMap(session => session.paneIds));
      const stranded: Awaited<ReturnType<SessionWakerHost['strandedWorkers']>> = [];
      for (const { panelId, since } of owed) {
        const panel = panelManager.getPanel(panelId);
        if (!panel || !workerPanes.has(panel.sessionId) || pausedMarkOf(panel) || chatPausedMarkOf(panel) || !await tabs.isPanelDown(panelId)) continue;
        const snapshot = terminalPanelManager.getTerminalSnapshot(panelId);
        stranded.push({ since, entry: { paneId: panel.sessionId, panelId, panelTitle: panel.title, agentType: snapshot?.agentType } });
      }
      return stranded;
    },

    askToRetry: (session, why, signal) => askToRetry(services, session.id, why, 'Auto-continue', signal),

    log: (message, error) => { if (error) services.logger?.warn(message, error); else services.logger?.info(message); },
  };
}
