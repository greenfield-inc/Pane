import type { PaneCommandRegistry } from '../daemon/commandRegistry';
import { typeIntoLocalTab } from '../ipc/notify';
import { composerFor } from '../ipc/runpane';
import type { AppServices } from '../ipc/types';
import type { AgentMessageHost } from './agentMessages/agentMessageService';
import type { SessionWakerHost } from './autoContinue/sessionWaker';
import { getChatTabManager } from './chatTabs';
import { panelManager } from './panelManager';
import { terminalPanelManager } from './terminalPanelManager';

/** Whether a person's pause (or a move) holds a tab; auto-pause only saves memory, so news brings the tab back. */
export function heldByPerson(mark: { by: 'manual' | 'auto' | 'move' } | undefined): boolean {
  return mark !== undefined && mark.by !== 'auto';
}

const RETRY = 'Try again';
const LEAVE = 'Leave it';
const CARDS = {
  restart: { title: 'An orchestrator did not restart', context: (name: string) => `Workers in "${name}" have news, and its orchestrator would not start again after three tries. Its updates wait in the Session.` },
  type: { title: 'An orchestrator could not be reached', context: (name: string) => `Workers in "${name}" have news, and Pane could not get a message through to its orchestrator. Unsent text in its box or an open menu can be in the way. Its updates wait in the Session.` },
} as const;

/** The card about an orchestrator Pane can't reach; true means try again. */
export async function askToRetry(services: AppServices, sessionId: string, why: 'restart' | 'type', from: string, signal: AbortSignal): Promise<boolean> {
  const queue = services.notifyService?.queue;
  const session = services.orchestrationSessionManager?.approvalSessionRecord(sessionId);
  if (!queue || !session) return false;
  const result = await queue.ask({
    question: { ui: 'options', title: CARDS[why].title, context: CARDS[why].context(session.name), optionsOnly: true, choices: [{ label: RETRY, recommended: true }, { label: LEAVE }] },
    source: { name: from, agent: 'Pane', session: { id: sessionId, name: session.name, paneId: session.paneId } },
  }, signal);
  return 'answer' in result && (result.answer === RETRY || result.answers?.[0] === RETRY);
}

export interface PromptTyping extends Pick<SessionWakerHost, 'promptShows' | 'typeIntoTab'> {
  /** No turn is running and no prompt of the agent's waits, whatever its input box holds. */
  atRest(panelId: string): boolean;
}

/** Typing at an orchestrator's empty prompt, never over the person: Auto-continue's notices and Session events. */
export function promptTyping(commandRegistry: PaneCommandRegistry, tabs: Pick<AgentMessageHost, 'isMidTurn'>): PromptTyping {
  const isIdle = (panelId: string): boolean => {
    const type = panelManager.getPanel(panelId)?.type;
    return (type === 'chat' ? getChatTabManager().agentState(panelId) : terminalPanelManager.getAgentStatus(panelId)) === 'idle';
  };
  const atRest = (panelId: string) => (isIdle(panelId) || terminalPanelManager.restsWithBackgroundWork(panelId)) && !tabs.isMidTurn(panelId);
  return {
    atRest,
    promptShows(panelId, left) {
      if (!atRest(panelId)) return 'other';
      return panelManager.getPanel(panelId)?.type === 'chat' ? 'empty' : composerFor(panelId, left);
    },
    typeIntoTab: async (panelId, text, wanted) => await terminalPanelManager.typeUndisturbed(panelId, async () =>
      panelManager.getPanel(panelId)?.type !== 'chat' && composerFor(panelId, text) === 'other'
        ? undefined
        : typeIntoLocalTab(commandRegistry, panelId, text, { withBackgroundWork: true, wanted })) ?? 'typing',
  };
}
