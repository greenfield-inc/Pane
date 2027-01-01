import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as claudeCodeTest from '../../../utils/claudeCodeTest';
import { ConfigManager } from '../../configManager';
import { databaseService } from '../../database';
import { SessionManager } from '../../sessionManager';
import { getAppDirectory } from '../../../utils/appDirectory';
import { ClaudeCodeManager } from './claudeCodeManager';

afterEach(() => { vi.restoreAllMocks(); });

it('keeps project MCP servers when the app selects Auto, even with permission IPC available', async () => {
  vi.spyOn(claudeCodeTest, 'testClaudeCodeInDirectory').mockResolvedValue({ success: true });
  vi.spyOn(claudeCodeTest, 'testClaudeCodeAvailability').mockResolvedValue({ available: false, error: 'offline' });
  const config = new ConfigManager();
  await config.initialize();
  expect(config.getConfig().defaultPermissionMode).toBe('ignore');
  await config.updateConfig({ defaultPermissionMode: 'auto' });
  const restarted = new ConfigManager();
  await restarted.initialize();
  const repo = join(getAppDirectory(), 'repo');
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, '.mcp.json'), '{"mcpServers":{}}');
  const project = databaseService.createProject('Example', repo);
  databaseService.createSession({
    id: 'example', project_id: project.id, name: 'Example', initial_prompt: '',
    worktree_name: 'example', worktree_path: repo,
  });
  const manager = new ClaudeCodeManager(new SessionManager(databaseService), undefined, restarted, 'socket');
  const output = vi.fn();
  manager.on('output', output);
  manager.on('error', () => {});
  // The launch event exposes the complete command before the installation check.
  await expect(manager.startSession('example', repo, 'Review')).rejects.toMatchObject({ code: 'CLAUDE_NOT_AVAILABLE' });
  const command = output.mock.calls[0][0].data.claude_command;
  expect(command).toContain('--permission-mode auto');
  expect(command).toContain(`--mcp-config ${join(repo, '.mcp.json')}`);
  expect(command).not.toContain('--dangerously-skip-permissions');
  expect(command).not.toContain('--permission-prompt-tool');
});

it('refuses to start Claude in Approve mode when approvals are unavailable, and still starts it in Ignore mode', async () => {
  vi.spyOn(claudeCodeTest, 'testClaudeCodeInDirectory').mockResolvedValue({ success: true });
  vi.spyOn(claudeCodeTest, 'testClaudeCodeAvailability').mockResolvedValue({ available: false, error: 'offline' });
  const repo = join(getAppDirectory(), 'approve-repo');
  mkdirSync(repo, { recursive: true });
  const project = databaseService.createProject('Approve example', repo);
  databaseService.createSession({
    id: 'approve-example', project_id: project.id, name: 'Approve example', initial_prompt: '',
    worktree_name: 'approve-example', worktree_path: repo,
  });
  // The approval service did not start, so there is no socket.
  const manager = new ClaudeCodeManager(new SessionManager(databaseService), undefined, undefined, null);
  const output = vi.fn();
  manager.on('output', output);
  manager.on('error', () => {});

  await expect(manager.startSession('approve-example', repo, 'Review', 'approve')).rejects.toMatchObject({ code: 'CLAUDE_APPROVALS_UNAVAILABLE' });
  expect(output).not.toHaveBeenCalled();

  await expect(manager.startSession('approve-example', repo, 'Review', 'ignore')).rejects.toMatchObject({ code: 'CLAUDE_NOT_AVAILABLE' });
  expect(output.mock.calls[0][0].data.claude_command).toContain('--dangerously-skip-permissions');
});
