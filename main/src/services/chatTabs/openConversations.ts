import type { TerminalPanelState, ToolPanel } from '../../../../shared/types/panels';
import { agentConfig } from '../../../../shared/agents';
import { databaseService } from '../database';
import { panelManager } from '../panelManager';
import { decodeChatPanelState } from './state';

/**
 * Conversations open in Pane tabs on this machine other than `panelId` and the terminal it replaced
 * (D-282): every chat tab's saved conversation, and every terminal tab's whose conversation a chat can load, running or
 * not, since a terminal resumes its conversation when it starts again.
 */
export function openConversations(panelId: string): Map<string, { panelId: string; title: string }> {
  const replaced = panelManager.getPanel(panelId)?.metadata.replacesPanelId;
  const open = new Map<string, { panelId: string; title: string }>();
  for (const row of databaseService.getActivePanels()) {
    if (row.id === panelId || row.id === replaced) continue;
    const panel = panelManager.getPanel(row.id) ?? row;
    const id = conversationOf(panel);
    if (id && !open.has(id)) open.set(id, { panelId: panel.id, title: panel.title });
  }
  return open;
}

function conversationOf(panel: ToolPanel): string | undefined {
  if (panel.type === 'chat') return decodeChatPanelState(panel.state.customState)?.acpSessionId;
  if (panel.type !== 'terminal') return undefined;
  // SAFETY: terminal panels persist TerminalPanelState as their custom state.
  const state = (panel.state.customState ?? {}) as TerminalPanelState;
  return state.agentType && agentConfig(state.agentType)?.chat?.terminalConversationsLoad ? state.agentSessionId : undefined;
}
