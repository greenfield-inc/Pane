import { AgentLaunchPreset, agentPresetsForPlatform } from '../../../shared/constants/agentLaunchPresets';
import { agentTerminalCommand, effectivePermissionMode, type AgentPermissionMode } from '../../../shared/agents';
import type { ProjectEnvironment } from '../../../shared/types/panels';
import { isMac, isWindows } from './platformUtils';

export type { AgentLaunchPreset };

export function visibleAgentPresets(projectEnvironment?: ProjectEnvironment): readonly AgentLaunchPreset[] {
  const platform = projectEnvironment ?? (isWindows() ? 'win32' : isMac() ? 'darwin' : 'linux');
  return agentPresetsForPlatform(platform);
}

/**
 * The command a preset's tab runs in a Pane: with the agent's full-access flags only when the
 * Pane's permission mode (its own, else `configDefault`) is `ignore` (#1658).
 */
export function presetCommand(preset: AgentLaunchPreset, own?: AgentPermissionMode | null, configDefault?: AgentPermissionMode | null): string {
  return agentTerminalCommand(preset.id, effectivePermissionMode(own, configDefault));
}
