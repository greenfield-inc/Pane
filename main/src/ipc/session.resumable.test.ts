import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseService } from '../database/database';
import { SessionManager } from '../services/sessionManager';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import { registerSessionHandlers } from './session';

const interrupted = { agentType: 'claude', agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11', initialCommand: 'claude', wasInterrupted: true };
const LIVE_OWNER = '__orchestration_session_live__terminal__';
const ARCHIVED_OWNER = '__orchestration_session_archived__terminal__';

let directory: string;
let db: DatabaseService;
let manager: SessionManager;
let registry: PaneCommandRegistry;

const interruptedPane = (id: string, projectId?: number) => {
  db.createSession({ id, name: 'Session: Old name', initial_prompt: '', worktree_name: id, worktree_path: directory, project_id: projectId, tool_type: 'none', is_hidden: projectId === undefined });
  db.updateSession(id, { status: 'interrupted' });
  db.createPanel({ id: `${id}_claude`, sessionId: id, type: 'terminal', title: 'Claude', state: { customState: interrupted } });
};

const resumable = async () => {
  // SAFETY: sessions:get-resumable answers with the ResumableSession list envelope; success is checked below.
  const response = await registry.invoke('sessions:get-resumable', []) as { success: boolean; data: Array<{ sessionId: string; sessionName: string }> };
  expect(response).toMatchObject({ success: true });
  return response.data.map(session => [session.sessionId, session.sessionName]);
};

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-resumable-'));
  db = new DatabaseService(path.join(directory, 'sessions.db'));
  db.initialize();
  manager = new SessionManager(db);
  // SAFETY: sessions:get-resumable reads only the Session manager and the Sessions store; the other services stay unused.
  const services: AppServices = {
    sessionManager: manager, databaseService: db,
    // SAFETY: sessions:get-resumable reads only the Sessions store's resumable owners.
    orchestrationSessionManager: { resumableOwnerPanes: () => [{ paneId: LIVE_OWNER, name: 'Pane development' }] } as never,
  } as AppServices;
  registry = new PaneCommandRegistry();
  // SAFETY: Registration only needs the IPC handle boundary; invocation uses the real registry.
  registerSessionHandlers({ handle: vi.fn() } as never, services, registry);
  interruptedPane(LIVE_OWNER);
  interruptedPane(ARCHIVED_OWNER);
});

afterEach(async () => {
  await manager.cleanup();
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('the Resume prompt at launch', () => {
  it('offers interrupted Session orchestrator tabs, named after their Session, with the active project\'s Panes', async () => {
    const project = db.createProject('repo', directory);
    manager.setActiveProject(project);
    interruptedPane('repo-pane', project.id);

    expect(await resumable()).toEqual([
      ['repo-pane', 'Session: Old name'],
      [LIVE_OWNER, 'Session: Pane development'],
    ]);
  });

  it('offers them when no project is active', async () => {
    expect(await resumable()).toEqual([[LIVE_OWNER, 'Session: Pane development']]);
  });
});
