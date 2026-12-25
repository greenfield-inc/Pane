import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PANE_CHAT_SESSION_ID } from '../../../shared/types/paneChat';
import type { ResumableSession, TerminalPanelState } from '../../../shared/types/panels';
import { DatabaseService } from '../database/database';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { ArchiveProgressManager } from '../services/archiveProgressManager';
import { SessionManager } from '../services/sessionManager';
import { WorkspaceJournal } from '../services/workspaceJournal';
import type { AppServices } from './types';
import { registerSessionHandlers } from './session';

let directory: string;
let db: DatabaseService;
let manager: SessionManager;
let registry: PaneCommandRegistry;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-session-resume-'));
  db = new DatabaseService(path.join(directory, 'sessions.db'));
  db.initialize();
  manager = new SessionManager(db);
  // SAFETY: The resumable-session handler only uses these services in this fixture.
  const services = { sessionManager: manager, databaseService: db, workspaceJournal: new WorkspaceJournal(), archiveProgressManager: new ArchiveProgressManager() } as AppServices;
  registry = new PaneCommandRegistry();
  // SAFETY: Registration only needs the IPC handle boundary; invocation uses the real registry.
  registerSessionHandlers({ handle: vi.fn() } as never, services, registry);
});

afterEach(async () => {
  await manager.cleanup();
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('the startup Resume query', () => {
  it('includes live Session orchestrators once, but not archived, stopped, or non-resumable owners', async () => {
    const activeProject = db.createProject('active', path.join(directory, 'active'));
    const otherProject = db.createProject('other', path.join(directory, 'other'));
    manager.setActiveProject(activeProject);
    const resumableState: TerminalPanelState = { agentType: 'claude', agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11', initialCommand: 'claude', wasInterrupted: true };
    const addOwner = (id: string, projectId: number | null, status: 'interrupted' | 'stopped' = 'interrupted', state: TerminalPanelState = resumableState) => {
      db.createSession({ id, name: id, initial_prompt: '', worktree_name: id, worktree_path: directory, project_id: projectId, tool_type: 'none', is_hidden: projectId === null });
      db.updateSession(id, { status });
      db.createPanel({ id: `${id}:agent`, sessionId: id, type: 'terminal', title: 'Agent', state: { customState: state } });
    };
    addOwner('active-project-pane', activeProject.id);
    addOwner('other-project-pane', otherProject.id);
    addOwner('__orchestration_session_live__terminal__', null);
    addOwner('__orchestration_session_archived__terminal__', null);
    addOwner('__orchestration_session_stopped__terminal__', null, 'stopped');
    addOwner('__orchestration_session_non-resumable__terminal__', null, 'interrupted', { agentType: 'opencode', initialCommand: 'opencode', wasInterrupted: true });
    db.archiveSession('__orchestration_session_archived__terminal__');
    expect(db.getSession('__orchestration_session_live__terminal__')?.project_id).toBeNull();
    const log = vi.mocked(console.log);
    log.mockClear();

    // SAFETY: sessions:get-resumable answers with the standard IPC envelope.
    const response = await registry.invoke('sessions:get-resumable', []) as { success: boolean; data: ResumableSession[] };

    expect(response.success).toBe(true);
    expect(response.data.map(session => session.sessionId)).toEqual(['active-project-pane', '__orchestration_session_live__terminal__']);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/non-resumable.*no resumable conversation was reported/));
  });

  it('does not offer the built-in Pane Chat / Onboarding owner after a warm restart', async () => {
    db.createSession({ id: PANE_CHAT_SESSION_ID, name: 'Onboarding', initial_prompt: '', worktree_name: PANE_CHAT_SESSION_ID, worktree_path: directory, project_id: null, tool_type: 'none', is_hidden: true });
    db.updateSession(PANE_CHAT_SESSION_ID, { status: 'interrupted' });
    db.createPanel({
      id: '__pane_chat_terminal__',
      sessionId: PANE_CHAT_SESSION_ID,
      type: 'terminal',
      title: 'Onboarding',
      state: { customState: { agentType: 'claude', agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11', initialCommand: 'claude', wasInterrupted: true } satisfies TerminalPanelState },
    });

    // SAFETY: sessions:get-resumable answers with the standard IPC envelope.
    const response = await registry.invoke('sessions:get-resumable', []) as { success: boolean; data: ResumableSession[] };
    expect(response).toMatchObject({ success: true, data: [] });
  });
});
