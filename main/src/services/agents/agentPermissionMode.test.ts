import { describe, expect, it } from 'vitest';
import { agentPermissionArgs, withAgentPermissionMode } from './agentPermissionMode';

describe('withAgentPermissionMode', () => {
  it('launches Claude Code in auto mode instead of skipping permissions', () => {
    expect(withAgentPermissionMode('claude --dangerously-skip-permissions', 'claude', 'auto', 'linux')).toBe('claude --permission-mode auto');
    expect(withAgentPermissionMode('claude --dangerously-skip-permissions --model opus', 'claude', 'auto', 'linux')).toBe('claude --permission-mode auto --model opus');
    expect(withAgentPermissionMode('/home/dev/.local/bin/claude --dangerously-skip-permissions', 'claude', 'auto', 'linux')).toBe('/home/dev/.local/bin/claude --permission-mode auto');
  });

  it('leaves the command unchanged for ignore, approve and an unset mode', () => {
    for (const mode of ['ignore', 'approve', undefined] as const) {
      expect(withAgentPermissionMode('claude --dangerously-skip-permissions', 'claude', mode, 'linux')).toBe('claude --dangerously-skip-permissions');
    }
  });

  it('keeps a permission mode the command already names', () => {
    expect(withAgentPermissionMode('claude --dangerously-skip-permissions --permission-mode plan', 'claude', 'auto', 'linux'))
      .toBe('claude --dangerously-skip-permissions --permission-mode plan');
  });

  it('rewrites only the flag word, never text inside a quoted argument', () => {
    const command = 'claude --append-system-prompt "Never use --dangerously-skip-permissions"';
    expect(withAgentPermissionMode(command, 'claude', 'auto', 'linux')).toBe(command);
    expect(withAgentPermissionMode(`${command} --dangerously-skip-permissions`, 'claude', 'auto', 'linux'))
      .toBe('claude --append-system-prompt "Never use --dangerously-skip-permissions" --permission-mode auto');
  });

  it('treats auto as ignore for agents with no auto mode, and leaves wrappers alone', () => {
    for (const [command, agent] of [
      ['agy --dangerously-skip-permissions', 'agy'],
      ['codex --yolo', 'codex'],
      ['cursor-agent --force --trust', 'cursor'],
      ['bash -lc "claude --dangerously-skip-permissions"', 'claude'],
      ['agent-farm run tyler/sales:claude --native-arg=--dangerously-skip-permissions', 'claude'],
    ] as const) {
      expect(withAgentPermissionMode(command, agent, 'auto', 'linux')).toBe(command);
    }
  });
});

describe('agentPermissionArgs', () => {
  it('gives Claude its auto-mode flags only under auto', () => {
    expect(agentPermissionArgs('claude', 'ignore')).toEqual(['--dangerously-skip-permissions']);
    expect(agentPermissionArgs('claude', undefined)).toEqual(['--dangerously-skip-permissions']);
    expect(agentPermissionArgs('claude', 'auto')).toEqual(['--permission-mode', 'auto']);
  });

  it('keeps full access for an agent with no auto mode', () => {
    expect(agentPermissionArgs('codex', 'auto')).toEqual(['--yolo']);
  });
});
