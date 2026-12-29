import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import type { PaneCommandRegistry } from '../../daemon/commandRegistry';
import { typeIntoLocalTab } from '../../ipc/notify';
import type { AppServices } from '../../ipc/types';
import { hasReadableComposer } from '../agents/agentScreenSignature';
import { getChatTabManager } from '../chatTabs';
import { panelManager } from '../panelManager';
import { terminalPanelManager } from '../terminalPanelManager';
import { sessionGetsEvents } from '../sessionEvents/sessionEventsHost';
import { normalizeRemoteDaemonConfig } from '../../../../shared/types/remoteDaemon';
import { readTailscaleStatus } from '../tailnetMachines';
import type { AgentMessageHost, MessagePanelInfo } from './agentMessageService';
import { movedToName } from './otherComputerSender';

const panelAgentSchema = boundary.object({ agentType: boundary.optional(boundary.string) });
const resumeResultSchema = boundary.object({ action: boundary.optional(boundary.string) });
const screenSchema = boundary.object({ composer: boundary.object({ hasUndeliveredText: boundary.boolean }) });

/**
 * Binds AgentMessageService to the running Pane. A reply is typed the way to-do messages and owed
 * answers are (typeIntoLocalTab: only at a live agent's prompt), and a tab that is down is resumed
 * through `runpane panels resume`.
 */
export function createAgentMessageHost(services: AppServices, commandRegistry: PaneCommandRegistry): AgentMessageHost {
  const panel = (panelId: string): MessagePanelInfo | null => {
    const found = panelManager.getPanel(panelId);
    if (!found) return null;
    const membership = services.orchestrationSessionManager?.todoSessionOfPanel(panelId, found.sessionId);
    const pane = services.sessionManager.getSession(found.sessionId);
    const paneName = pane?.name ?? found.title;
    const name = membership?.orchestrator
      ? `the "${membership.sessionName}" Session orchestrator`
      : membership ? `${paneName} (in the "${membership.sessionName}" Session)` : paneName;
    const moved = services.orchestrationSessionManager?.movedAway(panelId);
    // The copy a moved Session leaves here runs nothing: a message with its id comes from the tab on the other computer.
    const agent = !moved && (found.type === 'chat' || decodeOptionalBoundary(found.state.customState, panelAgentSchema)?.agentType !== undefined);
    return { panelId, paneId: found.sessionId, sessionId: membership?.sessionId ?? null, name, orchestrator: membership?.orchestrator ?? false, agent, moved };
  };

  return {
    panel,
    orchestratorPanel: sessionId => services.orchestrationSessionManager?.todoSessionInfo(sessionId)?.orchestratorPanelId ?? null,

    isMidTurn(panelId: string): boolean {
      const found = panelManager.getPanel(panelId);
      if (!found) return false;
      return found.type === 'chat' ? getChatTabManager().isMidTurn(panelId) : terminalPanelManager.isMidTurn(panelId);
    },

    typedAtPrompt: (panelId, pid) => terminalPanelManager.runpaneTypedAtPrompt(panelId, pid),

    async hasUnsentText(panelId: string): Promise<boolean> {
      const found = panelManager.getPanel(panelId);
      if (!found || found.type !== 'terminal' || !terminalPanelManager.isTerminalInitialized(panelId)) return false;
      try {
        const screen = decodeOptionalBoundary(await commandRegistry.invoke('runpane:panels:screen', [{ panelId }]), screenSchema);
        // Unknown counts as unsent: Pane never types over the person.
        return screen?.composer.hasUndeliveredText !== false;
      } catch {
        return true;
      }
    },

    async isPanelDown(panelId: string): Promise<boolean> {
      const found = panelManager.getPanel(panelId);
      if (!found) return true;
      if (found.type === 'chat') return !getChatTabManager().isRunning(panelId);
      if (!terminalPanelManager.isTerminalInitialized(panelId)) return true;
      return terminalPanelManager.hasLaunchCommandExited(panelId);
    },

    async resumePanel(panelId: string): Promise<boolean> {
      const result = decodeOptionalBoundary(await commandRegistry.invoke('runpane:panels:resume', [{ panelId }]), resumeResultSchema);
      return result?.action === 'resumed' || result?.action === 'already-running';
    },

    async typeIntoTab(panelId, text, wanted, staged) {
      const typed = await typeIntoLocalTab(commandRegistry, panelId, text, { wanted, foregroundUnread: 'defer', staged });
      if (typed !== 'unsupported') return typed;
      // Windows, WSL and the PTY host can't say what runs in a tab. A reply goes there only to an agent whose prompt Pane can read, while its
      // input box shows: with any other, it could run in the shell after the agent quit, or go out with the person's unsent text.
      const agentType = terminalPanelManager.getTerminalSnapshot(panelId)?.agentType;
      if (agentType !== undefined && !hasReadableComposer(agentType)) return 'unsupported';
      if (agentType === undefined || !await terminalPanelManager.seemsAtAgentPrompt(panelId)) return 'not-ready';
      return typeIntoLocalTab(commandRegistry, panelId, text, { wanted, foregroundUnread: 'verify', staged: false });
    },

    nameOf: move => movedToName(move, normalizeRemoteDaemonConfig(services.configManager.getConfig().remoteDaemon).client.computers, readTailscaleStatus),

    getsEvents: sessionId => sessionGetsEvents(services, sessionId),

    log(message: string, error?: Error | string): void {
      if (error) services.logger?.warn(message, error instanceof Error ? error : new Error(error));
      else services.logger?.info(message);
    },
  };
}
