import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as claudeCodeTest from '../../../utils/claudeCodeTest';
import { ConfigManager } from '../../configManager';
import { databaseService } from '../../database';
import { SessionManager } from '../../sessionManager';
import { getAppDirectory } from '../../../utils/appDirectory';
import { ClaudeCodeManager } from './claudeCodeManager';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it('starts Claude in Approve mode with Pane\'s approval script', async () => {
  vi.spyOn(claudeCodeTest, 'testClaudeCodeInDirectory').mockResolvedValue({ success: true });
  vi.spyOn(claudeCodeTest, 'testClaudeCodeAvailability').mockResolvedValue({ available: false, error: 'offline' });
  const repo = join(getAppDirectory(), 'bridge-repo');
  mkdirSync(repo, { recursive: true });
  const project = databaseService.createProject('Bridge example', repo);
  databaseService.createSession({
    id: 'bridge-example', project_id: project.id, name: 'Bridge example', initial_prompt: '',
    worktree_name: 'bridge-example', worktree_path: repo,
  });
  const manager = new ClaudeCodeManager(new SessionManager(databaseService), undefined, undefined, 'socket');
  const output = vi.fn();
  manager.on('output', output);
  manager.on('error', () => {});
  // The build compiles services/mcpPermissionBridge.ts to a .js beside it; the sources have only the .ts.
  const script = join(__dirname, '../../mcpPermissionBridge.js');
  expect(existsSync(script.replace(/js$/, 'ts'))).toBe(true);
  writeFileSync(script, '');
  try {
    await expect(manager.startSession('bridge-example', repo, 'Review', 'approve')).rejects.toMatchObject({ code: 'CLAUDE_NOT_AVAILABLE' });
  } finally {
    rmSync(script);
  }
  const command: string = output.mock.calls[0][0].data.claude_command;
  expect(command).toContain('--permission-prompt-tool mcp__pane-permissions__approve_permission');
  expect(command).not.toContain('--dangerously-skip-permissions');
  const config = JSON.parse(readFileSync(join(getAppDirectory(), 'pane-mcp-bridge-example.json'), 'utf8'));
  expect(config.mcpServers['pane-permissions'].args).toEqual([script, 'bridge-example', 'socket']);
});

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

// Windows has no owner-only mode bits to check.
it.skipIf(process.platform === 'win32').each([
  ['approve', 'pane-mcp'],
  ['ignore', 'pane-base-mcp'],
] as const)('keeps Claude\'s MCP settings readable only by their owner in %s mode', async (mode, prefix) => {
  vi.spyOn(claudeCodeTest, 'testClaudeCodeInDirectory').mockResolvedValue({ success: true });
  vi.spyOn(claudeCodeTest, 'testClaudeCodeAvailability').mockResolvedValue({ available: false, error: 'offline' });
  const id = `private-${mode}`;
  const home = join(getAppDirectory(), `${id}-home`);
  const repo = join(home, 'repo');
  mkdirSync(repo, { recursive: true });
  vi.stubEnv('HOME', home);
  const docs = { command: 'docs-server', env: { DOCS_TOKEN: 'example' } };
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { docs } }));
  const project = databaseService.createProject(id, repo);
  databaseService.createSession({
    id, project_id: project.id, name: id, initial_prompt: '', worktree_name: id, worktree_path: repo,
  });
  const manager = new ClaudeCodeManager(new SessionManager(databaseService), undefined, undefined, 'socket');
  manager.on('error', () => {});
  const script = join(__dirname, '../../mcpPermissionBridge.js');
  writeFileSync(script, '');
  const start = () => expect(manager.startSession(id, repo, 'Review', mode)).rejects.toMatchObject({ code: 'CLAUDE_NOT_AVAILABLE' });
  const file = join(getAppDirectory(), `${prefix}-${id}.json`);
  try {
    await start();
    expect(statSync(file).mode & 0o777).toBe(0o600);

    // An earlier version left a file others can read, and one of them still has it open.
    writeFileSync(file, 'old');
    chmodSync(file, 0o644);
    const openedBefore = openSync(file, 'r');
    try {
      await start();
      expect(readFileSync(openedBefore, 'utf8')).toBe('old');
    } finally {
      closeSync(openedBefore);
    }
  } finally {
    rmSync(script);
  }
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(file, 'utf8')).mcpServers.docs).toEqual(docs);
});
