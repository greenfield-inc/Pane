import { TerminalPanelState } from '../../../../shared/types/panels';
import { effectiveCustomResume } from '../../../../shared/types/customCommandResume';
import { CliAgentType } from './agentIdentity';
import { readPanelLoggedSessionIdSync, usesPanelSessionIdLog } from './chosenSessionLaunch';
import { isValidOpenCodeSessionId } from './opencodeLaunch';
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
  switch (agentType) {
    case 'claude':
      return state.agentSessionId ?? (state.orchestrationSessionId ? undefined : panelId);
    case 'codex':
      return state.agentSessionId ?? (state.orchestrationSessionId ? undefined : 'interactive');
    case 'cursor':
      return state.agentSessionId ?? (state.orchestrationSessionId ? undefined : 'latest');
    case 'opencode':
      return state.agentSessionId && isValidOpenCodeSessionId(state.agentSessionId)
        ? state.agentSessionId
        : undefined;
    default: {
      const direct = !state.sshHost && state.launchMode !== 'wrapped' && !state.preserveLaunchCommand;
      const logged = agentType && direct && state.initialCommand !== undefined && usesPanelSessionIdLog(state.initialCommand, agentType)
        ? readPanelLoggedSessionIdSync(agentType, panelId)
        : undefined;
      const candidate = logged ?? state.agentSessionId;
      return isAgentSessionId(agentType, candidate) ? candidate : undefined;
    }
  }
}
