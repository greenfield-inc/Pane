import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { DatabaseService } from '../database/database';
import { SessionManager } from './sessionManager';

const interrupted = { agentType: 'claude', agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11', initialCommand: 'claude', wasInterrupted: true };

describe('Session orchestrator tabs across app restarts', () => {
  it('are offered for resume by their owner Pane, which has no project, and only for Sessions that are not archived', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-owner-resume-'));
    const db = new DatabaseService(path.join(tempDir, 'sessions.db'));
    const manager = new SessionManager(db);
    try {
      db.initialize();
      const project = db.createProject('repo', tempDir);
      db.createSession({ id: 'repo-pane', name: 'repo-pane', initial_prompt: '', worktree_name: 'repo-pane', worktree_path: tempDir, project_id: project.id, tool_type: 'none' });
      db.updateSession('repo-pane', { status: 'interrupted' });
      db.createPanel({ id: 'repo-pane:claude', sessionId: 'repo-pane', type: 'terminal', title: 'Claude', state: { customState: interrupted } });
      const owners = ['__orchestration_session_live__terminal__', '__orchestration_session_archived__terminal__', '__orchestration_session_dismissed__terminal__'];
      for (const id of owners) {
        // The row keeps the name the Session had when it was created.
        db.createSession({ id, name: 'Session: Old name', initial_prompt: '', worktree_name: id, worktree_path: tempDir, tool_type: 'none', is_hidden: true });
        db.updateSession(id, { status: 'interrupted' });
        db.createPanel({ id: `${id}_claude`, sessionId: id, type: 'terminal', title: 'Lead · Claude', state: { customState: interrupted } });
      }
      await manager.dismissInterruptedSessions(['__orchestration_session_dismissed__terminal__']);

      // The archived Session is not among the live owners the Sessions store names.
      const liveOwners = [
        { paneId: '__orchestration_session_live__terminal__', name: 'Pane development' },
        { paneId: '__orchestration_session_dismissed__terminal__', name: 'Dismissed' },
      ];
      expect(manager.getResumableSessionOwners(liveOwners)).toEqual([{
        sessionId: '__orchestration_session_live__terminal__',
        sessionName: 'Session: Pane development',
        panels: [{ panelId: '__orchestration_session_live__terminal___claude', panelType: 'terminal', resumeId: interrupted.agentSessionId }],
      }]);
      expect(manager.getResumableSessions(project.id).map(session => session.sessionId)).toEqual(['repo-pane']);
    } finally {
      db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
