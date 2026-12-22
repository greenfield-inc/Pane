import type { PaneCommandRegistry } from '../daemon/commandRegistry';
import { typeIntoLocalTab } from '../ipc/notify';
import { composerFor } from '../ipc/runpane';
import type { AgentMessageHost } from './agentMessages/agentMessageService';
import type { SessionWakerHost } from './autoContinue/sessionWaker';
import { getChatTabManager } from './chatTabs';
import { panelManager } from './panelManager';
import { terminalPanelManager } from './terminalPanelManager';

/** Whether a person's pause (or a move) holds a tab; auto-pause only saves memory, so news brings the tab back. */
export function heldByPerson(mark: { by: 'manual' | 'auto' | 'move' } | undefined): boolean {
  return mark !== undefined && mark.by !== 'auto';
}

/** Typing at an orchestrator's empty prompt, never over the person: Auto-continue's notices and Session events. */
export function promptTyping(commandRegistry: PaneCommandRegistry, tabs: Pick<AgentMessageHost, 'isMidTurn'>): Pick<SessionWakerHost, 'promptShows' | 'typeIntoTab'> {
  const isIdle = (panelId: string): boolean => {
    const type = panelManager.getPanel(panelId)?.type;
    return (type === 'chat' ? getChatTabManager().agentState(panelId) : terminalPanelManager.getAgentStatus(panelId)) === 'idle';
  };
  return {
    promptShows(panelId, left) {
      if (!(isIdle(panelId) || terminalPanelManager.restsWithBackgroundWork(panelId)) || tabs.isMidTurn(panelId)) return 'other';
      return panelManager.getPanel(panelId)?.type === 'chat' ? 'empty' : composerFor(panelId, left);
    },
    typeIntoTab: async (panelId, text, wanted) => await terminalPanelManager.typeUndisturbed(panelId, async () =>
      panelManager.getPanel(panelId)?.type !== 'chat' && composerFor(panelId, text) === 'other'
        ? undefined
        : typeIntoLocalTab(commandRegistry, panelId, text, { withBackgroundWork: true, wanted })) ?? 'typing',
  };
}
