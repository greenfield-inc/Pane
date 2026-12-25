import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DatabaseService } from '../../database/database';
import { getAppDirectory } from '../../utils/appDirectory';
import { SessionManager } from '../sessionManager';
import { takeUpdateRestoreResult } from './restartToUpdate';
import { writeRestoreNote } from './restoreNote';

describe('restart-to-update Pane restoration', () => {
  it('resumes an interrupted Session orchestrator alongside repository Panes', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-update-session-resume-'));
    const db = new DatabaseService(path.join(directory, 'sessions.db'));
    const manager = new SessionManager(db);
    const resume = vi.spyOn(manager, 'resumeInterruptedSessions').mockResolvedValue({ failedSessionIds: [] });
    try {
      db.initialize();
      const project = db.createProject('repo', directory);
      for (const [id, projectId, hidden] of [
        ['project-pane', project.id, false],
        ['__orchestration_session_release__terminal__', null, true],
      ] as const) {
        db.createSession({ id, name: id, initial_prompt: '', worktree_name: id, worktree_path: directory, project_id: projectId, tool_type: 'none', is_hidden: hidden });
        db.updateSession(id, { status: 'interrupted' });
        db.createPanel({ id: `${id}:agent`, sessionId: id, type: 'terminal', title: 'Claude', state: { customState: { agentType: 'claude', agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11', initialCommand: 'claude', wasInterrupted: true } } });
      }
      writeRestoreNote(getAppDirectory(), { source: 'toast', fromVersion: '0.0.1', toVersion: '0.1.0', navigation: null });

      expect(await takeUpdateRestoreResult({ sessionManager: manager, databaseService: db })).toMatchObject({ source: 'toast', panesFailed: 0 });
      expect(resume).toHaveBeenCalledOnce();
      expect(resume.mock.calls[0][0]).toEqual(['project-pane', '__orchestration_session_release__terminal__']);
      expect(new Set(resume.mock.calls[0][0]).size).toBe(2);
    } finally {
      resume.mockRestore();
      await manager.cleanup();
      db.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
