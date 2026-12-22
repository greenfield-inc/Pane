import { describe, expect, it } from 'vitest';
import {
  AGENT_LAUNCH_PRESETS,
  agentPresetsForPlatform,
  isAgentSupportedOnPlatform,
} from '../../../../shared/constants/agentLaunchPresets';
import { RUNPANE_CONTRACT } from '../../../../shared/types/generatedRunpaneContract';
import { agentTerminalCommand, effectivePermissionMode, isAgentTerminalCommand } from '../../../../shared/agents';

describe('AGENT_LAUNCH_PRESETS', () => {
  it('builds each terminal launch command from the agents config: executable, full-access flags, then args', () => {
    expect(AGENT_LAUNCH_PRESETS.map(p => p.id).sort()).toEqual([...RUNPANE_CONTRACT.enums.agents].sort());
    expect(Object.fromEntries(AGENT_LAUNCH_PRESETS.map(p => [p.id, p.command]))).toEqual({
      claude: 'claude --dangerously-skip-permissions',
      codex: 'codex --yolo',
      cursor: 'cursor-agent --force --trust',
      opencode: 'opencode --auto',
      pi: 'pi',
      agy: 'agy --dangerously-skip-permissions',
    });
  });

  it('gives each preset its own hotkey and hotkey id', () => {
    expect(new Set(AGENT_LAUNCH_PRESETS.map(p => p.hotkey)).size).toBe(AGENT_LAUNCH_PRESETS.length);
    expect(new Set(AGENT_LAUNCH_PRESETS.map(p => p.hotkeyId)).size).toBe(AGENT_LAUNCH_PRESETS.length);
    expect(AGENT_LAUNCH_PRESETS.find(p => p.id === 'opencode')).toMatchObject({
      hotkeyId: 'add-tool-terminal-opencode',
      hotkey: 'mod+alt+6',
    });
    expect(AGENT_LAUNCH_PRESETS.find(p => p.id === 'agy')).toMatchObject({
      hotkeyId: 'add-tool-terminal-agy',
      hotkey: 'mod+alt+shift+a',
    });
  });

  it('supports cursor on POSIX hosts and WSL repos, but not native Windows', () => {
    expect(agentPresetsForPlatform('win32').map(p => p.id)).toEqual(['claude', 'codex', 'opencode', 'pi', 'agy']);
    expect(agentPresetsForPlatform('darwin').map(p => p.id)).toEqual(['claude', 'codex', 'cursor', 'opencode', 'pi', 'agy']);
    expect(agentPresetsForPlatform('linux').map(p => p.id)).toEqual(['claude', 'codex', 'cursor', 'opencode', 'pi', 'agy']);
    expect(agentPresetsForPlatform('windows').map(p => p.id)).toEqual(['claude', 'codex', 'opencode', 'pi', 'agy']);
    expect(agentPresetsForPlatform('macos').map(p => p.id)).toEqual(['claude', 'codex', 'cursor', 'opencode', 'pi', 'agy']);
    expect(agentPresetsForPlatform('wsl').map(p => p.id)).toEqual(['claude', 'codex', 'cursor', 'opencode', 'pi', 'agy']);
    expect(isAgentSupportedOnPlatform('cursor', 'windows')).toBe(false);
    expect(isAgentSupportedOnPlatform('cursor', 'wsl')).toBe(true);
    expect(isAgentSupportedOnPlatform('opencode', 'darwin')).toBe(true);
    expect(isAgentSupportedOnPlatform('opencode', 'linux')).toBe(true);
    expect(isAgentSupportedOnPlatform('opencode', 'wsl')).toBe(true);
    expect(isAgentSupportedOnPlatform('opencode', 'windows')).toBe(true);
    expect(AGENT_LAUNCH_PRESETS.find(p => p.id === 'opencode')?.platforms).toBeUndefined();
    expect(isAgentSupportedOnPlatform('pi', 'windows')).toBe(true);
    expect(AGENT_LAUNCH_PRESETS.find(p => p.id === 'pi')?.platforms).toBeUndefined();
    expect(isAgentSupportedOnPlatform('agy', 'windows')).toBe(true);
    expect(AGENT_LAUNCH_PRESETS.find(p => p.id === 'agy')?.platforms).toBeUndefined();
  });

  it('adds the full-access flags only in ignore mode (#1658)', () => {
    for (const preset of AGENT_LAUNCH_PRESETS) expect(agentTerminalCommand(preset.id, 'ignore')).toBe(preset.command);
    expect(Object.fromEntries(AGENT_LAUNCH_PRESETS.map(p => [p.id, agentTerminalCommand(p.id, 'approve')]))).toEqual({
      claude: 'claude',
      codex: 'codex',
      cursor: 'cursor-agent --trust',
      opencode: 'opencode',
      pi: 'pi',
      agy: 'agy',
    });
    expect(isAgentTerminalCommand('claude', 'claude')).toBe(true);
    expect(isAgentTerminalCommand('claude', 'claude --dangerously-skip-permissions')).toBe(true);
    expect(isAgentTerminalCommand('claude', 'claude --model opus')).toBe(false);
  });

  it("uses the Pane's own permission mode, then the configured default, then ignore (#1658)", () => {
    expect(effectivePermissionMode('approve', 'ignore')).toBe('approve');
    expect(effectivePermissionMode('ignore', 'approve')).toBe('ignore');
    expect(effectivePermissionMode(undefined, 'approve')).toBe('approve');
    expect(effectivePermissionMode(null, null)).toBe('ignore');
    expect(effectivePermissionMode()).toBe('ignore');
  });
});
