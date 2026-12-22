import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_LAUNCH_PRESETS } from '../../../shared/constants/agentLaunchPresets';
import { configuredAgent } from '../../../shared/agents';
import { presetCommand, visibleAgentPresets } from './agentPresets';

describe('visibleAgentPresets', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows Cursor for WSL repos on a Windows host', () => {
    vi.stubGlobal('navigator', { platform: 'Win32' });

    expect(visibleAgentPresets('wsl').map(preset => preset.id)).toEqual([
      'claude',
      'codex',
      'cursor',
      'opencode',
      'pi',
      'agy',
    ]);
  });

  it('keeps Cursor hidden for native Windows repos and host-level tools', () => {
    vi.stubGlobal('navigator', { platform: 'Win32' });

    expect(visibleAgentPresets('windows').map(preset => preset.id)).toEqual([
      'claude',
      'codex',
      'opencode',
      'pi',
      'agy',
    ]);
    expect(visibleAgentPresets().map(preset => preset.id)).toEqual([
      'claude',
      'codex',
      'opencode',
      'pi',
      'agy',
    ]);
  });

  it('uses the remote repository environment instead of the renderer platform', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    expect(visibleAgentPresets('windows').map(preset => preset.id)).toEqual([
      'claude',
      'codex',
      'opencode',
      'pi',
      'agy',
    ]);

    vi.stubGlobal('navigator', { platform: 'Win32' });
    expect(visibleAgentPresets('macos').map(preset => preset.id)).toEqual([
      'claude',
      'codex',
      'cursor',
      'opencode',
      'pi',
      'agy',
    ]);
    expect(visibleAgentPresets('linux').map(preset => preset.id)).toEqual([
      'claude',
      'codex',
      'cursor',
      'opencode',
      'pi',
      'agy',
    ]);
  });
});

describe('presetCommand (#1658)', () => {
  const preset = AGENT_LAUNCH_PRESETS.find(candidate => candidate.id === 'claude');
  if (!preset) throw new Error('No Claude preset');
  const fullAccess = configuredAgent('claude').terminal.fullAccessArgs.join(' ');

  it('starts the plain agent in approve mode, so its own permission settings apply', () => {
    expect(presetCommand(preset, 'approve')).toBe('claude');
    expect(presetCommand(preset, 'approve', 'ignore')).toBe('claude');
    expect(presetCommand(preset, undefined, 'approve')).toBe('claude');
  });

  it('adds the full-access flags in ignore mode, and when no mode is set', () => {
    expect(presetCommand(preset, 'ignore')).toBe(`claude ${fullAccess}`);
    expect(presetCommand(preset, 'ignore', 'approve')).toBe(`claude ${fullAccess}`);
    expect(presetCommand(preset)).toBe(preset.command);
  });
});
