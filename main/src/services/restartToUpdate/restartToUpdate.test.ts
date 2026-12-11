import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../../database/database';
import type { SessionManager, SessionOwnerPane } from '../sessionManager';

const interrupted = { agentType: 'claude', agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11', initialCommand: 'claude', wasInterrupted: true };
const LIVE = '__orchestration_session_live__terminal__';
const ARCHIVED = '__orchestration_session_archived__terminal__';
const LIVE_OWNER: SessionOwnerPane = { paneId: LIVE, name: 'Pane development', leadPanelId: `${LIVE}_claude` };

let tempDir: string;
let databaseService: DatabaseService;
let sessionManager: SessionManager;
let takeUpdateRestoreResult: typeof import('./restartToUpdate').takeUpdateRestoreResult;
let launched: string[];
let failLaunch: Set<string>;
// Loading the modules afresh sets PANE_DIR and wraps console again; each case puts them back.
const paneDir = process.env.PANE_DIR;
const realConsole = globalThis.console;

beforeEach(async () => {
  // The restore runs once per launch, so each case loads the modules afresh.
  vi.resetModules();
  const { DatabaseService } = await import('../../database/database');
  const { SessionManager } = await import('../sessionManager');
  const { terminalPanelManager } = await import('../terminalPanelManager');
  const { panelManager } = await import('../panelManager');
  const { getAppDirectory } = await import('../../utils/appDirectory');
  const { writeRestoreNote } = await import('./restoreNote');
  ({ takeUpdateRestoreResult } = await import('./restartToUpdate'));

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-update-restore-'));
  databaseService = new DatabaseService(path.join(tempDir, 'sessions.db'));
  sessionManager = new SessionManager(databaseService);
  databaseService.initialize();
  const project = databaseService.createProject('repo', tempDir);
  databaseService.createSession({ id: 'repo-pane', name: 'repo-pane', initial_prompt: '', worktree_name: 'repo-pane', worktree_path: tempDir, project_id: project.id, tool_type: 'none' });
  for (const id of [LIVE, ARCHIVED]) {
    databaseService.createSession({ id, name: 'Session: x', initial_prompt: '', worktree_name: id, worktree_path: tempDir, tool_type: 'none', is_hidden: true });
  }
  for (const id of ['repo-pane', LIVE, ARCHIVED]) {
    databaseService.updateSession(id, { status: 'interrupted' });
    databaseService.createPanel({ id: `${id}_claude`, sessionId: id, type: 'terminal', title: 'Claude', state: { customState: interrupted } });
  }

  launched = [];
  failLaunch = new Set();
  vi.spyOn(terminalPanelManager, 'initializeTerminal').mockImplementation(async panel => {
    if (failLaunch.has(panel.id)) throw new Error('launch failed');
    launched.push(panel.id);
  });
  vi.spyOn(panelManager, 'getPanel').mockImplementation((panelId: string) => databaseService.getPanel(panelId));
  vi.spyOn(panelManager, 'updatePanel').mockImplementation(async (panelId, update) => { databaseService.updatePanel(panelId, update); });
  writeRestoreNote(getAppDirectory(), { source: 'pill', fromVersion: '0.0.9', toVersion: '0.1.0', navigation: null });
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env.PANE_DIR = paneDir;
  globalThis.console = realConsole;
  databaseService.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('the launch after a restart to update', () => {
  it('resumes interrupted Session orchestrator tabs along with the repository Panes, except archived Sessions', async () => {
    const result = await takeUpdateRestoreResult({ sessionManager, databaseService, sessionOwners: () => [LIVE_OWNER] });

    expect(launched).toEqual(['repo-pane_claude', `${LIVE}_claude`]);
    expect(result?.panesFailed).toBe(0);
  });

  it('counts an orchestrator that could not start as failed', async () => {
    failLaunch.add(`${LIVE}_claude`);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await takeUpdateRestoreResult({ sessionManager, databaseService, sessionOwners: () => [LIVE_OWNER] });

    expect(launched).toEqual(['repo-pane_claude']);
    expect(result?.panesFailed).toBe(1);
  });

  it('still resumes the repository Panes when the Sessions store cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await takeUpdateRestoreResult({
      sessionManager,
      databaseService,
      sessionOwners: () => { throw new Error('Unable to read orchestration Session store: EACCES'); },
    });

    expect(launched).toEqual(['repo-pane_claude']);
    expect(result?.panesFailed).toBe(0);
  });
});
