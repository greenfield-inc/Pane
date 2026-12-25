import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIGURED_AGENT_IDS } from '../../../shared/agents';
import {
  ORCHESTRATION_SESSION_STORE_VERSION,
  type OrchestrationSessionRecord,
} from '../../../shared/types/orchestrationSession';
import { PANE_CHAT_SESSION_ID } from '../../../shared/types/paneChat';
import type { ResumableSession, TerminalPanelState } from '../../../shared/types/panels';
import { DatabaseService } from '../database/database';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { ArchiveProgressManager } from '../services/archiveProgressManager';
import { openAppStore } from '../services/orchestrationSessionStore';
import { SessionManager } from '../services/sessionManager';
import { WorkspaceJournal } from '../services/workspaceJournal';
import type { AppServices } from './types';
import { registerSessionHandlers } from './session';

let directory: string;
let db: DatabaseService;
let manager: SessionManager;
let registry: PaneCommandRegistry;

const resumableState: TerminalPanelState = {
  agentType: 'claude',
  agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11',
  initialCommand: 'claude',
  wasInterrupted: true,
};

function orchestrationRecord(id: string, internalSessionId: string, archived = false): OrchestrationSessionRecord {
  const timestamp = '2026-01-01T00:00:00.000Z';
  return {
    id,
    name: id,
    archived,
    archivedAt: archived ? timestamp : undefined,
    isPinned: false,
    agent: 'claude',
    internalSessionId,
    // SAFETY: built from every configured agent id, so it has exactly the PaneChatAgent keys.
    panelIds: Object.fromEntries(CONFIGURED_AGENT_IDS.map(agent => [agent, `${id}:${agent}`])) as OrchestrationSessionRecord['panelIds'],
    goal: '',
    context: '',
    decisions: [],
    blockers: [],
    nextAction: '',
    evidence: [],
    outputs: [],
    associations: [],
    activity: [{ id: `${id}:created`, kind: 'created', message: 'Created Session.', at: timestamp, source: 'user' }],
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function saveSessions(...sessions: OrchestrationSessionRecord[]): void {
  openAppStore().write({ version: ORCHESTRATION_SESSION_STORE_VERSION, sessions });
}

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

function addOwner(id: string, projectId: number | null, status: 'interrupted' | 'stopped' = 'interrupted', state: TerminalPanelState = resumableState): void {
  db.createSession({ id, name: id, initial_prompt: '', worktree_name: id, worktree_path: directory, project_id: projectId, tool_type: 'none', is_hidden: projectId === null });
  db.updateSession(id, { status });
  db.createPanel({ id: `${id}:agent`, sessionId: id, type: 'terminal', title: 'Agent', state: { customState: state } });
}

describe('the startup Resume query', () => {
  it('includes live Session orchestrators once, but not archived, stopped, non-resumable, or built-in owners', async () => {
    const activeProject = db.createProject('active', path.join(directory, 'active'));
    const otherProject = db.createProject('other', path.join(directory, 'other'));
    manager.setActiveProject(activeProject);
    addOwner('active-project-pane', activeProject.id);
    addOwner('other-project-pane', otherProject.id);
    addOwner('__orchestration_session_live__terminal__', null);
    addOwner('__orchestration_session_archived__terminal__', null);
    addOwner('__orchestration_session_stopped__terminal__', null, 'stopped');
    addOwner('__orchestration_session_non-resumable__terminal__', null, 'interrupted', { agentType: 'opencode', initialCommand: 'opencode', wasInterrupted: true });
    addOwner('__orchestration_session_orphan__terminal__', null);
    addOwner(PANE_CHAT_SESSION_ID, null);
    saveSessions(
      orchestrationRecord('live', '__orchestration_session_live__terminal__'),
      orchestrationRecord('archived', '__orchestration_session_archived__terminal__', true),
      orchestrationRecord('stopped', '__orchestration_session_stopped__terminal__'),
      orchestrationRecord('non-resumable', '__orchestration_session_non-resumable__terminal__'),
      orchestrationRecord('legacy-pane-chat', PANE_CHAT_SESSION_ID),
    );
    expect(db.getSession('__orchestration_session_archived__terminal__')?.archived).toBeFalsy();
    const log = vi.mocked(console.log);
    log.mockClear();

    // SAFETY: sessions:get-resumable answers with the standard IPC envelope.
    const response = await registry.invoke('sessions:get-resumable', []) as { success: boolean; data: ResumableSession[] };

    expect(response.success).toBe(true);
    expect(response.data.map(session => session.sessionId)).toEqual(['active-project-pane', '__orchestration_session_live__terminal__']);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/non-resumable.*no resumable conversation was reported/));
  });

  it('excludes an archived Session owner and an orphan owner whose hidden rows are still unarchived', async () => {
    addOwner('__orchestration_session_archived__terminal__', null);
    addOwner('__orchestration_session_orphan__terminal__', null);
    saveSessions(orchestrationRecord('archived', '__orchestration_session_archived__terminal__', true));

    expect(db.getSession('__orchestration_session_archived__terminal__')?.archived).toBeFalsy();
    expect(manager.getResumableSessions(null)).toEqual([]);

    // SAFETY: sessions:get-resumable answers with the standard IPC envelope.
    const response = await registry.invoke('sessions:get-resumable', []) as { success: boolean; data: ResumableSession[] };
    expect(response).toMatchObject({ success: true, data: [] });
  });

  it('does not offer the built-in Pane Chat / Onboarding owner after a warm restart', async () => {
    // The state notes-native-qa and the Electron switch fixtures leave: Pane Chat's terminal was
    // running at quit, so shutdown marked its owner interrupted even though startup restores it.
    addOwner(PANE_CHAT_SESSION_ID, null);
    saveSessions(orchestrationRecord('legacy-pane-chat', PANE_CHAT_SESSION_ID));

    expect(manager.getResumableSessions(null)).toEqual([]);

    // SAFETY: sessions:get-resumable answers with the standard IPC envelope.
    const response = await registry.invoke('sessions:get-resumable', []) as { success: boolean; data: ResumableSession[] };
    expect(response).toMatchObject({ success: true, data: [] });
  });
});
