import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { DatabaseService } from '../../database/database';
import { SessionManager } from '../sessionManager';
import { getAppDirectory } from '../../utils/appDirectory';
import { takeUpdateRestoreResult } from './restartToUpdate';
import { writeRestoreNote } from './restoreNote';

const interrupted = { agentType: 'claude', agentSessionId: '0c4c1f2e-4b1b-4e8e-9c4a-2f8f5b8a1d11', initialCommand: 'claude', wasInterrupted: true };

describe('the launch after a restart to update', () => {
  it('resumes interrupted Session orchestrator tabs along with the repository Panes, except archived Sessions', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-update-restore-'));
    const databaseService = new DatabaseService(path.join(tempDir, 'sessions.db'));
    const sessionManager = new SessionManager(databaseService);
    const resume = vi.spyOn(sessionManager, 'resumeInterruptedSessions').mockResolvedValue({ failedSessionIds: [] });
    try {
      databaseService.initialize();
      const project = databaseService.createProject('repo', tempDir);
      databaseService.createSession({ id: 'repo-pane', name: 'repo-pane', initial_prompt: '', worktree_name: 'repo-pane', worktree_path: tempDir, project_id: project.id, tool_type: 'none' });
      for (const id of ['__orchestration_session_live__terminal__', '__orchestration_session_archived__terminal__']) {
        databaseService.createSession({ id, name: 'Session: x', initial_prompt: '', worktree_name: id, worktree_path: tempDir, tool_type: 'none', is_hidden: true });
      }
      for (const id of ['repo-pane', '__orchestration_session_live__terminal__', '__orchestration_session_archived__terminal__']) {
        databaseService.updateSession(id, { status: 'interrupted' });
        databaseService.createPanel({ id: `${id}_claude`, sessionId: id, type: 'terminal', title: 'Claude', state: { customState: interrupted } });
      }

      writeRestoreNote(getAppDirectory(), { source: 'pill', fromVersion: '0.0.9', toVersion: '0.1.0', navigation: null });
      const result = await takeUpdateRestoreResult({
        sessionManager,
        databaseService,
        sessionOwners: () => [{ paneId: '__orchestration_session_live__terminal__', name: 'Pane development' }],
      });

      expect(resume).toHaveBeenCalledWith(['repo-pane', '__orchestration_session_live__terminal__']);
      expect(result?.panesFailed).toBe(0);
    } finally {
      resume.mockRestore();
      databaseService.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
