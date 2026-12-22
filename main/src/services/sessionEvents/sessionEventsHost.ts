import { chatPausedMarkOf, pausedMarkOf } from '../../../../shared/types/panels';
import type { PaneCommandRegistry } from '../../daemon/commandRegistry';
import type { AppServices } from '../../ipc/types';
import { createAgentMessageHost } from '../agentMessages/agentMessageHost';
import { readPanelAgentReport } from '../agentReport';
import type { SessionWakerHost } from '../autoContinue/sessionWaker';
import type { OrchestrationSessionManager } from '../orchestrationSessionManager';
import { panelManager } from '../panelManager';
import { askToRetry, heldByPerson, promptTyping } from '../promptTyping';
import type { SessionEventRecorderHost } from './sessionEventRecorder';
import type { SessionEventsHost } from './sessionEvents';

type EventServices = Pick<AppServices, 'configManager' | 'orchestrationSessionManager'>;

/** Sessions: Branches and Workers is on, and this open Session's orchestrator asked for events. */
export function sessionGetsEvents(services: EventServices, sessionId: string): boolean {
  return services.configManager.getConfig().sessionWorkersEnabled === true
    && services.orchestrationSessionManager?.eventSessions().some(session => session.id === sessionId) === true;
}

/** Binds SessionEvents to the running Pane, typing as Auto-continue does. */
export function createSessionEventsHost(services: AppServices, commandRegistry: PaneCommandRegistry, manager: OrchestrationSessionManager): SessionEventsHost {
  const tabs = createAgentMessageHost(services, commandRegistry);
  return {
    getsEvents: sessionId => sessionGetsEvents(services, sessionId),
    askedForEvents: sessionId => manager.eventSessions().some(session => session.id === sessionId),
    sessionOf: panelId => manager.eventSessions().find(session => session.orchestratorPanelId === panelId && sessionGetsEvents(services, session.id))?.id,
    orchestratorPanel: tabs.orchestratorPanel,
    orchestrator(sessionId) {
      const panelId = tabs.orchestratorPanel(sessionId);
      const session = manager.todoSessionInfo(sessionId);
      return session ? { panelId, paneId: session.ownPaneId, sessionId, name: `the "${session.name}" Session orchestrator`, orchestrator: true } : null;
    },
    isPanelDown: tabs.isPanelDown,
    resumePanel: tabs.resumePanel,
    isPaused(panelId) {
      const panel = panelManager.getPanel(panelId);
      return heldByPerson(panel && (pausedMarkOf(panel) ?? chatPausedMarkOf(panel)));
    },
    ...promptTyping(commandRegistry, tabs),
    askToRetry: (sessionId, why, signal) => askToRetry(services, sessionId, why, 'Session events', signal),
    workerName: async (sessionId, sender) => sender.paneId === null || sender.sessionId !== sessionId || sender.orchestrator ? undefined
      : manager.workerName(sessionId, sender.paneId, sender.panelId ?? undefined),
    log: tabs.log,
  };
}

export function createSessionEventRecorderHost(services: AppServices, manager: OrchestrationSessionManager, waker: Pick<SessionWakerHost, 'needsLook' | 'strandedWorkers' | 'log'>): SessionEventRecorderHost {
  return {
    sessionsOf: (paneId, panelId) => manager.workedForBy(paneId, panelId).filter(sessionId => sessionGetsEvents(services, sessionId)),
    fullReport: panelId => readPanelAgentReport(panelManager.getPanel(panelId)),
    workerStatus: panelId => manager.workerStatusOf(panelId),
    needsLook: waker.needsLook,
    strandedWorkers: waker.strandedWorkers,
    inboxItem: (sessionId, entry) => services.sessionInbox?.list(sessionId).find(item => item.kind === 'report' && item.panelId === entry.panelId && item.at === entry.at)?.id,
    log: waker.log,
  };
}
