import { isAgentFarmLaunchCommand } from '../../../../shared/types/customCommandResume';
import type { ToolPanel } from '../../../../shared/types/panels';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { decodeChatPanelState } from '../chatTabs/state';
import { databaseService } from '../database';
import { panelManager } from '../panelManager';
import type { CodexTab } from './codex';
import { isTranscriptAgent, type TranscriptLocator } from './index';

const agentState = boundary.object({
  agentSessionId: boundary.optional(boundary.string), agentType: boundary.optional(boundary.string), initialCommand: boundary.optional(boundary.string),
});

/** Codex tabs closed since Pane started, by folder: their chats stay there. */
const closedCodexTabs = new Map<string, CodexTab[]>();
const CLOSED_TABS_KEPT = 100;

const isCodex = (agent: string | undefined) => agent === 'codex';

function createdMs(panel: ToolPanel): number | undefined {
  const createdAt = Date.parse(panel.metadata?.createdAt ?? '');
  return Number.isNaN(createdAt) ? undefined : createdAt;
}

/** The panel as a Codex tab, terminal or chat, that keeps its chats in the person's own Codex folder; undefined for any other. */
function codexTab(panel: ToolPanel): CodexTab | undefined {
  const customState = panel.state?.customState ?? {};
  const chat = panel.type === 'chat' ? decodeChatPanelState(customState) : undefined;
  const terminal = panel.type === 'terminal' ? decodeOptionalBoundary(customState, agentState) : undefined;
  if (!isCodex(chat?.agent) && !isCodex(terminal?.agentType)) return undefined;
  // Agent Farm starts Codex with a private home folder, so none of the chats here can be its.
  if (chat?.launch.kind === 'profile' || isAgentFarmLaunchCommand(terminal?.initialCommand)) return undefined;
  return { threadId: chat?.acpSessionId ?? terminal?.agentSessionId, createdMs: createdMs(panel) ?? 0 };
}

panelManager.onPanelDeleted((_panelId, panel) => {
  const tab = panel && codexTab(panel);
  const cwd = tab && databaseService.getSession(panel.sessionId)?.worktree_path;
  if (cwd) closedCodexTabs.set(cwd, [...(closedCodexTabs.get(cwd) ?? []), { ...tab, closedMs: Date.now() }].slice(-CLOSED_TABS_KEPT));
});

/** The folder's other Codex tabs that were open at `sinceMs` or later, also those of a Pane archived since. */
function otherCodexTabs(panelId: string, cwd: string, sinceMs: number): CodexTab[] {
  const wasOpen = (closedMs: number | null | undefined) => (closedMs ?? Infinity) >= sinceMs;
  const kept = databaseService.getPanesInWorktree(cwd).filter(pane => wasOpen(pane.closedMs)).flatMap(pane => {
    const panels = pane.closedMs === null ? panelManager.getPanelsForSession(pane.id) : databaseService.getPanelsForSession(pane.id);
    return panels.flatMap(panel => {
      const tab = panel.id === panelId ? undefined : codexTab(panel);
      return tab ? [{ ...tab, closedMs: pane.closedMs ?? undefined }] : [];
    });
  });
  return [...kept, ...(closedCodexTabs.get(cwd) ?? []).filter(tab => wasOpen(tab.closedMs))];
}

/**
 * Where a Claude or Codex panel's transcript is: the agent's own files for the panel's working
 * directory (its Pane's worktree), its conversation id when Pane knows it, and nothing written
 * before the panel existed. Undefined for any other agent, or without a working directory.
 */
export function panelTranscriptLocator(panel: ToolPanel, cwd: string | undefined, agentType: string | undefined): TranscriptLocator | undefined {
  if (!cwd || !isTranscriptAgent(agentType)) return undefined;
  const current = panelManager.getPanel(panel.id) ?? panel;
  const sessionId = decodeOptionalBoundary(current.state?.customState ?? {}, agentState)?.agentSessionId;
  return {
    agent: agentType,
    cwd,
    sessionId,
    notBeforeMs: createdMs(panel),
    ...(isCodex(agentType) && !sessionId && { otherTabs: otherCodexTabs(panel.id, cwd, createdMs(panel) ?? 0) }),
  };
}
