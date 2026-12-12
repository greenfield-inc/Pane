import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseService } from '../database/database';
import { SessionManager } from '../services/sessionManager';
import type { OrchestrationSessionManager } from '../services/orchestrationSessionManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { panelManager } from '../services/panelManager';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { interruptedOwner, sessionRecord, sessionsOver } from '../test/sessionOwnerFixtures';
import type { AppServices } from './types';
import { registerSessionHandlers } from './session';

const live = sessionRecord('live', 'Pane development');
const archived = sessionRecord('archived', 'Archived', { archived: true });
const moving = sessionRecord('moving', 'Moving', { move: { state: 'moving', machine: 'laptop', moveId: 'move-1', at: '2026-12-11T09:00:00.000Z' } });
const interrupted = { agentType: 'claude', agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11', initialCommand: 'claude', wasInterrupted: true };

let directory: string;
let storeDirectory: string;
let db: DatabaseService;
let manager: SessionManager;
let sessions: OrchestrationSessionManager;
let registry: PaneCommandRegistry;
let launched: string[];

const resumable = async () => {
  // SAFETY: sessions:get-resumable answers with the ResumableSession list envelope; success is checked below.
  const response = await registry.invoke('sessions:get-resumable', []) as { success: boolean; data: Array<{ sessionId: string; sessionName: string }> };
  expect(response).toMatchObject({ success: true });
  return response.data.map(session => [session.sessionId, session.sessionName]);
};

const activeRepositoryPane = () => {
  const project = db.createProject('repo', directory);
  manager.setActiveProject(project);
  db.createSession({ id: 'repo-pane', name: 'repo-pane', initial_prompt: '', worktree_name: 'repo-pane', worktree_path: directory, project_id: project.id, tool_type: 'none' });
  db.updateSession('repo-pane', { status: 'interrupted' });
  db.createPanel({ id: 'repo-pane:claude', sessionId: 'repo-pane', type: 'terminal', title: 'Claude', state: { customState: interrupted } });
};

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-resumable-'));
  db = new DatabaseService(path.join(directory, 'sessions.db'));
  db.initialize();
  manager = new SessionManager(db);
  ({ manager: sessions, directory: storeDirectory } = sessionsOver(manager, [live, archived, moving]));
  // SAFETY: The resume handlers read only the Session manager and the Sessions store; the other services stay unused.
  const services = { sessionManager: manager, databaseService: db, orchestrationSessionManager: sessions } as AppServices;
  registry = new PaneCommandRegistry();
  // SAFETY: Registration only needs the IPC handle boundary; invocation uses the real registry.
  registerSessionHandlers({ handle: vi.fn() } as never, services, registry);
  for (const record of [live, archived, moving]) interruptedOwner(db, record, directory);
  launched = [];
  vi.spyOn(terminalPanelManager, 'initializeTerminal').mockImplementation(async panel => { launched.push(panel.id); });
  vi.spyOn(panelManager, 'getPanel').mockImplementation((panelId: string) => db.getPanel(panelId));
  vi.spyOn(panelManager, 'updatePanel').mockImplementation(async (panelId, update) => { db.updatePanel(panelId, update); });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await manager.cleanup();
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
  fs.rmSync(storeDirectory, { recursive: true, force: true });
});

describe('the Resume prompt at launch', () => {
  it('offers interrupted Session orchestrator tabs, named after their Session, with the active project\'s Panes', async () => {
    activeRepositoryPane();
    expect(await resumable()).toEqual([
      ['repo-pane', 'repo-pane'],
      [live.internalSessionId, 'Session: Pane development'],
    ]);
  });

  it('offers them when no project is active, leaving out archived and moving Sessions', async () => {
    expect(await resumable()).toEqual([[live.internalSessionId, 'Session: Pane development']]);
  });

  it('still offers the active project\'s Panes when the Sessions store cannot be read', async () => {
    activeRepositoryPane();
    vi.spyOn(sessions, 'resumableOwnerPanes').mockImplementation(() => { throw new Error('Unable to read orchestration Session store: EBUSY'); });
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await resumable()).toEqual([['repo-pane', 'repo-pane']]);
  });
});

describe('Resume in the dialog', () => {
  it('starts the orchestrator of a Session the dialog listed', async () => {
    expect(await registry.invoke('sessions:resume-interrupted', [[live.internalSessionId]])).toEqual({ success: true });
    expect(launched).toEqual([live.panelIds.claude]);
  });

  it('skips a Session archived or moved after the dialog listed it', async () => {
    expect(await registry.invoke('sessions:resume-interrupted', [[archived.internalSessionId, moving.internalSessionId]])).toEqual({ success: true });
    expect(launched).toEqual([]);
  });

  it('says to open the Session when its orchestrator could not start', async () => {
    vi.mocked(terminalPanelManager.initializeTerminal).mockRejectedValue(new Error('launch failed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await registry.invoke('sessions:resume-interrupted', [[live.internalSessionId]])).toEqual({
      success: false,
      error: '1 Session orchestrator could not resume and stays interrupted. Open the Session to start its orchestrator.',
    });
  });
});
