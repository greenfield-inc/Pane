import { describe, expect, it } from 'vitest';
import { withAgentPermissionMode } from './agentPermissionMode';

describe('withAgentPermissionMode', () => {
  it('launches Claude Code in auto mode instead of skipping permissions', () => {
    expect(withAgentPermissionMode('claude --dangerously-skip-permissions', 'claude', 'auto', 'linux')).toBe('claude --permission-mode auto');
    expect(withAgentPermissionMode('claude --dangerously-skip-permissions --model opus', 'claude', 'auto', 'linux')).toBe('claude --permission-mode auto --model opus');
    expect(withAgentPermissionMode('/home/dev/.local/bin/claude --dangerously-skip-permissions', 'claude', 'auto', 'linux')).toBe('/home/dev/.local/bin/claude --permission-mode auto');
  });

  it('reads a Windows command with the Windows tokenizer', () => {
    expect(withAgentPermissionMode('"C:\\Program Files\\Claude\\claude.exe" --dangerously-skip-permissions --model opus', 'claude', 'auto', 'win32'))
      .toBe('"C:\\Program Files\\Claude\\claude.exe" --permission-mode auto --model opus');
    expect(withAgentPermissionMode('claude.cmd --dangerously-skip-permissions', 'claude', 'auto', 'win32')).toBe('claude.cmd --permission-mode auto');
  });

  it('keeps --allow-dangerously-skip-permissions, which only lets Shift+Tab reach bypass mode', () => {
    expect(withAgentPermissionMode('claude --dangerously-skip-permissions --allow-dangerously-skip-permissions', 'claude', 'auto', 'linux'))
      .toBe('claude --permission-mode auto --allow-dangerously-skip-permissions');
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
