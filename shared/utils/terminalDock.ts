import { commandOf, type TerminalPanelState, type ToolPanel } from '../types/panels';

/** Whether the person started the agent in a plain shell: Pane found it running there and launched nothing. */
export function isAgentTypedIntoShell(state: TerminalPanelState | undefined): boolean {
  return !state?.initialCommand?.trim() && !state?.command && (state?.agentDetection === 'process' || state?.agentDetection === 'screen');
}

/**
 * The Pane's terminal dock: the first plain shell, also while the person runs an agent they
 * typed into it. Launched tools stay in working tabs. The renderer docks it, and runpane marks
 * it `dock: true` and leaves it out of Pane status unless an agent runs in it.
 */
export function getDockTerminalPanel(panels: readonly ToolPanel[]): ToolPanel | undefined {
  return panels.find(panel => {
    if (panel.type !== 'terminal') return false;
    // SAFETY: The terminal discriminator determines the custom-state shape.
    const state = panel.state.customState as TerminalPanelState | undefined;
    // initialCommand is available before the process reports its agent metadata.
    return isAgentTypedIntoShell(state) || (!commandOf(panel) && !state?.initialCommand?.trim() && !state?.isCliPanel && !state?.agentType);
  });
}
