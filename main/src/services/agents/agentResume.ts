import { TerminalPanelState } from '../../../../shared/types/panels';
import { effectiveCustomResume } from '../../../../shared/types/customCommandResume';
import { codexResumeBase, hasClaudeResumeFlag, type CliAgentType } from './agentIdentity';
import { readPanelLoggedSessionIdSync, takesSessionFlag, usesPanelSessionIdLog } from './chosenSessionLaunch';
import { isValidOpenCodeSessionId, resolveOpenCodeLaunchCommand } from './opencodeLaunch';
import { isAgentSessionId } from '../../../../shared/agents';

/**
 * The resume id surfaced to the resume-sessions dialog. Claude's panel id was
 * its --session-id at launch; Codex and Cursor own their ids, so an uncaptured
 * id falls back to each CLI's own recovery entry point ('interactive' picker /
 * 'latest' chat). OpenCode resumes only a captured, validated session id, and
 * another agent with a session flag only an id of the form its config gives.
 * Session orchestrators use composite panel ids and skip the CLI recovery
 * pickers. They and custom commands need a recorded conversation.
 */
export function resolveResumeId(
  agentType: CliAgentType | undefined,
  panelId: string,
  state: Pick<TerminalPanelState, 'agentSessionId' | 'orchestrationSessionId' | 'customResume' | 'initialCommand' | 'launchMode' | 'preserveLaunchCommand' | 'sshHost'>,
): string | undefined {
  if (effectiveCustomResume(state)) return state.agentSessionId;
  const { initialCommand = '', agentSessionId, orchestrationSessionId } = state;
  if (orchestrationSessionId && state.launchMode === 'wrapped') return;
  // Native OpenCode validates its command and adds the saved selector even on older preserved launches.
  if (agentType === 'opencode') {
    if (!agentSessionId || !isValidOpenCodeSessionId(agentSessionId)) return;
    if (!orchestrationSessionId) return agentSessionId;
    try {
      const launch = resolveOpenCodeLaunchCommand({ baseCommand: initialCommand, persistedSessionId: agentSessionId });
      return launch.sessionId === agentSessionId ? agentSessionId : undefined;
    } catch {
      return;
    }
  }
  if (orchestrationSessionId && state.preserveLaunchCommand) return;
  switch (agentType) {
    case 'claude':
      if (!orchestrationSessionId) return agentSessionId ?? panelId;
      if (initialCommand.includes('--session-id') || hasClaudeResumeFlag(initialCommand)) return;
      return agentSessionId;
    case 'codex':
      if (!orchestrationSessionId) return agentSessionId ?? 'interactive';
      return codexResumeBase(initialCommand) ? agentSessionId : undefined;
    case 'cursor':
      if (!orchestrationSessionId) return agentSessionId ?? 'latest';
      return /--resume\b|--continue\b/.test(initialCommand) ? undefined : agentSessionId;
    default: {
      if (orchestrationSessionId && (!agentType || !takesSessionFlag(initialCommand, agentType))) return;
      const direct = !state.sshHost && state.launchMode !== 'wrapped' && !state.preserveLaunchCommand;
      const logged = agentType && direct && state.initialCommand !== undefined && usesPanelSessionIdLog(state.initialCommand, agentType)
        ? readPanelLoggedSessionIdSync(agentType, panelId)
        : undefined;
      const candidate = logged ?? state.agentSessionId;
      return isAgentSessionId(agentType, candidate) ? candidate : undefined;
    }
  }
}
