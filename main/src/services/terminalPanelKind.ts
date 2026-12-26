import { commandOf, type TerminalPanelState, type ToolPanel } from '../../../shared/types/panels';
import { getDockTerminalPanel, isAgentTypedIntoShell } from '../../../shared/utils/terminalDock';
import { resolveAgentTypeFromCommand } from './agents/agentIdentity';

/**
 * What a terminal panel is for, exported to its shell as `PANE_PANEL_KIND` so shell
 * startup files can tell the bottom dock shell from agent and command tabs.
 */
export type TerminalPanelKind = 'agent' | 'command' | 'dock' | 'shell';

export function resolveTerminalPanelKind(panel: ToolPanel, sessionPanels: readonly ToolPanel[]): TerminalPanelKind {
  // SAFETY: Terminal panels carry TerminalPanelState as their custom state.
  const state = panel.state.customState as TerminalPanelState | undefined;
  const initialCommand = state?.initialCommand?.trim();
  // An agent typed into a plain shell is gone when that shell starts again.
  if (!isAgentTypedIntoShell(state) && (state?.isCliPanel || state?.agentType || resolveAgentTypeFromCommand(initialCommand))) {
    return 'agent';
  }
  if (initialCommand || commandOf(panel)) {
    return 'command';
  }
  // The spawning panel's own state is the freshest; it may not be stored yet.
  const panels = sessionPanels.some(candidate => candidate.id === panel.id)
    ? sessionPanels.map(candidate => candidate.id === panel.id ? panel : candidate)
    : [...sessionPanels, panel];
  return getDockTerminalPanel(panels)?.id === panel.id ? 'dock' : 'shell';
}
