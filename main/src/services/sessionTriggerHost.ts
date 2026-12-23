import type { PaneCommandRegistry } from '../daemon/commandRegistry';
import { chatRefused, typeIntoLocalTab } from '../ipc/notify';
import { chatPausedMarkOf, pausedMarkOf, type TerminalPausedMark } from '../../../shared/types/panels';
import { reasonOf } from '../../../shared/paneError';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { AgentMessageHost } from './agentMessages/agentMessageService';
import { getChatTabManager } from './chatTabs';
import type { OrchestrationSessionManager } from './orchestrationSessionManager';
import { panelManager } from './panelManager';
import type { TriggerHost, TriggerSend } from './sessionTriggers';
import { terminalPanelManager } from './terminalPanelManager';

/** How long after a run went out its agent may still read as idle. */
const SETTLE_MS = 10_000;

const resumedSchema = boundary.object({ readiness: boundary.optional(boundary.object({ ok: boundary.boolean })) });

/** Binds triggers to the running Pane: they reach a Session's agent the way Send later does. */
export function createTriggerHost(
  sessions: OrchestrationSessionManager,
  tabs: Pick<AgentMessageHost, 'isPanelDown' | 'resumePanel'>,
  commandRegistry: PaneCommandRegistry,
  lastViewedAt: (paneId: string) => number,
  machine: string,
  log: (message: string, error?: Error) => void,
): TriggerHost {
  /** Agents a run started in a paused tab, by tab, with the mark to put back. */
  const wasPaused = new Map<string, { paneId: string; mark: TerminalPausedMark; since: number; endedAt?: number }>();
  const agentPanel = (sessionId: string) => {
    const panelId = sessions.todoSessionInfo(sessionId)?.orchestratorPanelId;
    return panelId ? panelManager.getPanel(panelId) : undefined;
  };

  /**
   * Windows, WSL and the PTY host can't say what runs in a tab. A run goes there the way Loops sent theirs: once
   * the agent is ready at its own input box, waiting up to 30 seconds for it.
   */
  const readyInTab = async (panelId: string): Promise<boolean> => {
    const { readiness } = decodeBoundary(await commandRegistry.invoke('runpane:panels:resume', [{ panelId, waitReady: true }]), resumedSchema);
    return readiness?.ok === true && terminalPanelManager.seemsAtAgentPrompt(panelId);
  };

  return {
    machine,
    log,
    triggers: () => sessions.triggers(),
    advance: (sessionId, triggerId, change, sent) => sessions.advanceTrigger(sessionId, triggerId, change, sent),

    async send(sessionId, text, sendId): Promise<TriggerSend> {
      const panel = agentPanel(sessionId);
      if (!panel) return { state: 'failed', reason: 'This Session has no agent tab.' };
      if (sessions.isMoving(sessionId)) return { state: 'busy' };
      const chats = getChatTabManager();
      const chat = panel.type === 'chat';
      if (await tabs.isPanelDown(panel.id)) {
        const mark = chat ? chatPausedMarkOf(panel) : pausedMarkOf(panel);
        const problem = () => chat ? chats.view(panel.id, 0, false).problem?.message : undefined;
        try {
          if (!await tabs.resumePanel(panel.id)) return { state: 'failed', reason: problem() ?? 'Pane could not start the agent.' };
        } catch (error) {
          return { state: 'failed', reason: problem() ?? reasonOf(error) };
        }
        if (mark && mark.by !== 'move') wasPaused.set(panel.id, { paneId: panel.sessionId, mark, since: Date.now() });
        if (problem()) return { state: 'failed', reason: problem() ?? '' };
        return { state: 'starting' };
      }
      if (chat) {
        if (chats.agentState(panel.id) !== 'idle') return { state: 'busy' };
        chats.send(panel.id, { operationId: sendId, text });
        return await chatRefused(panel.id, sendId)
          ? { state: 'failed', reason: chats.receipt(panel.id, sendId)?.error ?? 'The agent refused the message.' }
          : { state: 'sent' };
      }
      // `wanted` keeps it out of a composer that holds the person's own unsent text.
      const wanted = () => true;
      let typed = await typeIntoLocalTab(commandRegistry, panel.id, text, { wanted });
      if (typed === 'unsupported' && await readyInTab(panel.id)) typed = await typeIntoLocalTab(commandRegistry, panel.id, text, { wanted, foregroundUnread: true });
      if (typed === 'delivered') return { state: 'sent' };
      if (typed === 'gone') return { state: 'failed', reason: 'This Session has no agent tab.' };
      if (typed === 'unsupported') return { state: 'failed', reason: 'Pane saw no agent ready at its prompt in this terminal, so it typed nothing. Open the Session and start its agent there again.' };
      return { state: 'busy' };
    },

    runEnded(sessionId) {
      const panel = agentPanel(sessionId);
      const entry = panel && wasPaused.get(panel.id);
      if (entry) entry.endedAt = Date.now();
    },

    async pauseAgain(): Promise<boolean> {
      for (const [panelId, entry] of wasPaused) {
        const panel = panelManager.getPanel(panelId);
        // Someone opened the Session meanwhile: it's theirs now, so it stays running.
        if (!panel || lastViewedAt(entry.paneId) > entry.since) {
          wasPaused.delete(panelId);
          continue;
        }
        if (entry.endedAt === undefined || Date.now() - entry.endedAt < SETTLE_MS) continue;
        const chat = panel.type === 'chat';
        if ((chat ? getChatTabManager().agentState(panelId) : terminalPanelManager.getAgentStatus(panelId)) !== 'idle') continue;
        const outcome = chat ? await getChatTabManager().pause([panelId], entry.mark) : await terminalPanelManager.pausePanels([panelId], entry.mark);
        if (outcome.failed.length === 0) wasPaused.delete(panelId);
      }
      return wasPaused.size > 0;
    },
  };
}
