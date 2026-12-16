import { chatPausedMarkOf, pausedMarkOf } from '../../../../shared/types/panels';
import type { PaneCommandRegistry } from '../../daemon/commandRegistry';
import { typeIntoLocalTab } from '../../ipc/notify';
import { composerFor } from '../../ipc/runpane';
import type { AppServices } from '../../ipc/types';
import { createAgentMessageHost } from '../agentMessages/agentMessageHost';
import { readPanelAgentReport } from '../agentReport';
import { getChatTabManager } from '../chatTabs';
import type { OrchestrationSessionManager } from '../orchestrationSessionManager';
import { panelManager } from '../panelManager';
import { terminalPanelManager } from '../terminalPanelManager';
import { autoContinueOn, paneTypesInto } from './autoContinueFeature';
import type { SessionWakerHost } from './sessionWaker';

const RETRY = 'Try again';
const LEAVE = 'Leave it';
const CARDS = {
  restart: { title: 'An orchestrator did not restart', context: (name: string) => `Workers in "${name}" have news, and its orchestrator would not start again after three tries. Its updates wait in the Session.` },
  type: { title: 'An orchestrator could not be reached', context: (name: string) => `Workers in "${name}" have news, and Pane could not confirm a message to its orchestrator after three tries. Its updates wait in the Session.` },
} as const;

/** Why a person's pause (or a move) holds a tab; auto-pause only saves memory, so news brings the tab back. */
function heldByPerson(mark: { by: 'manual' | 'auto' | 'move' } | undefined): boolean {
  return mark !== undefined && mark.by !== 'auto';
}

/** Binds SessionWaker to the running Pane, typing the way replies between agents are typed (createAgentMessageHost). */
export function createSessionWakerHost(services: AppServices, commandRegistry: PaneCommandRegistry, manager: OrchestrationSessionManager): SessionWakerHost {
  const tabs = createAgentMessageHost(services, commandRegistry);
  const isIdle = (panelId: string): boolean => {
    const type = panelManager.getPanel(panelId)?.type;
    return (type === 'chat' ? getChatTabManager().agentState(panelId) : terminalPanelManager.getAgentStatus(panelId)) === 'idle';
  };
  return {
    enabled: autoContinueOn,
    canType: (panelId, sessionId) => paneTypesInto(panelId, manager.todoSessionInfo(sessionId)?.agent ?? ''),
    sessions: () => manager.autoContinueSessions().map(session => {
      const orchestrator = session.orchestratorPanelId === null ? undefined : panelManager.getPanel(session.orchestratorPanelId);
      const panes = session.paneIds.flatMap(paneId => services.sessionManager.getSession(paneId) ?? []);
      const paused = heldByPerson(orchestrator && (pausedMarkOf(orchestrator) ?? chatPausedMarkOf(orchestrator)))
        || (panes.length > 0 && panes.length === session.paneIds.length && panes.every(pane => heldByPerson(pane.paused)));
      return { id: session.id, name: session.name, paneIds: session.paneIds, paused };
    }),
    orchestratorPanel: tabs.orchestratorPanel,
    isPanelDown: tabs.isPanelDown,
    resumePanel: tabs.resumePanel,
    promptShows(panelId, left) {
      if (!(isIdle(panelId) || terminalPanelManager.restsWithBackgroundWork(panelId)) || tabs.isMidTurn(panelId)) return 'other';
      return panelManager.getPanel(panelId)?.type === 'chat' ? 'empty' : composerFor(panelId, left);
    },
    typeIntoTab: async (panelId, text, wanted) => await terminalPanelManager.typeUndisturbed(panelId, async () =>
      panelManager.getPanel(panelId)?.type !== 'chat' && composerFor(panelId, text) === 'other'
        ? undefined
        : typeIntoLocalTab(commandRegistry, panelId, text, { withBackgroundWork: true, wanted })) ?? 'typing',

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

    async askToRetry(session, why, signal) {
      const queue = services.notifyService?.queue;
      if (!queue) return false;
      const record = manager.approvalSessionRecord(session.id);
      const result = await queue.ask({
        question: { ui: 'options', title: CARDS[why].title, context: CARDS[why].context(session.name), optionsOnly: true, choices: [{ label: RETRY, recommended: true }, { label: LEAVE }] },
        source: { name: 'Auto-continue', agent: 'Pane', ...(record && { session: { id: session.id, name: record.name, paneId: record.paneId } }) },
      }, signal);
      return 'answer' in result && (result.answer === RETRY || result.answers?.[0] === RETRY);
    },

    log: (message, error) => { if (error) services.logger?.warn(message, error); else services.logger?.info(message); },
  };
}
