import type { PaneCommandRegistry } from '../daemon/commandRegistry';
import { chatRefused, typeIntoLocalTab, type TabTypeOutcome } from '../ipc/notify';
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

const waitedSchema = boundary.object({ ok: boundary.boolean });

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
   * Windows, WSL and the PTY host can't say what runs in a tab. A run goes there, as Loops did, once the agent is
   * ready at its own input box, waiting up to 30 seconds for it. A wait, not a resume: it leaves a tab the person
   * pauses meanwhile paused.
   */
  const readyInTab = async (panelId: string): Promise<boolean> => {
    const { ok } = decodeBoundary(await commandRegistry.invoke('runpane:panels:wait', [{ panelId, condition: 'ready' }]), waitedSchema);
    return ok && terminalPanelManager.seemsAtAgentPrompt(panelId);
  };

  return {
    machine,
    log,
    triggers: () => sessions.triggers(),
    advance: (sessionId, triggerId, change, sent) => sessions.advanceTrigger(sessionId, triggerId, change, sent),

    async send(sessionId, text, sendId, wanted): Promise<TriggerSend> {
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
        // A trigger is new work, but it must not wait for a report an earlier message is owed.
        const submitted = decodeBoundary(await commandRegistry.invoke('runpane:panels:submit', [{
          panelId: panel.id, input: text, source: 'agent', expectReport: false, fromPane: true, operationId: sendId,
        }]), boundary.object({ ok: boundary.boolean }));
        if (!submitted.ok) {
          return { state: 'failed', reason: chats.receipt(panel.id, sendId)?.error ?? 'The agent did not accept the message.' };
        }
        return await chatRefused(panel.id, sendId)
          ? { state: 'failed', reason: chats.receipt(panel.id, sendId)?.error ?? 'The agent refused the message.' }
          : { state: 'sent' };
      }
      // `wanted` also keeps it out of a Claude or Codex composer that holds the person's own unsent text.
      let typed: TabTypeOutcome | 'unconfirmed' = await typeIntoLocalTab(commandRegistry, panel.id, text, { wanted });
      if (typed === 'unsupported') {
        if (await readyInTab(panel.id)) typed = await typeIntoLocalTab(commandRegistry, panel.id, text, { wanted, foregroundUnread: true });
        // The agent began a turn or asked something while Pane waited for its prompt.
        else if (terminalPanelManager.getAgentStatus(panel.id) !== 'idle') return { state: 'busy' };
      }
      if (typed === 'delivered') return { state: 'sent' };
      if (typed === 'unconfirmed') return { state: 'failed', reason: 'Pane could not see the agent take this message, so it will not type it again by itself. Open the Session. If the agent did not get the message, clear what is left of it, then send it again.' };
      if (typed === 'gone') return { state: 'failed', reason: 'This Session has no agent tab.' };
      if (typed === 'unsupported') return { state: 'failed', reason: 'Pane saw no agent ready at its prompt in this terminal, so it typed nothing. Open the Session. Start its agent again if it quit, or clear the text in its prompt. Then send the message again.' };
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
