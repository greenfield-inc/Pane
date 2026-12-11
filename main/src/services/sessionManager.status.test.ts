import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { DatabaseService } from '../database/database';
import { SessionManager } from './sessionManager';

describe('the status of an archived Pane', () => {
  it('is stopped when it was archived while starting or running, and still an error when it had failed', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-archived-status-'));
    const db = new DatabaseService(path.join(tempDir, 'sessions.db'));
    const manager = new SessionManager(db);
    try {
      db.initialize();
      const project = db.createProject('repo', tempDir);
      for (const status of ['pending', 'running', 'failed'] as const) {
        db.createSession({ id: status, name: status, initial_prompt: '', worktree_name: status, worktree_path: tempDir, project_id: project.id, tool_type: 'none' });
        db.updateSession(status, { status });
      }
      expect(manager.getSession('running')).toMatchObject({ status: 'running', archived: false });

      // Archiving leaves the row's status as it was.
      for (const id of ['pending', 'running', 'failed']) db.archiveSession(id);

      expect(manager.getSession('pending')).toMatchObject({ status: 'stopped', archived: true });
      expect(manager.getSession('running')).toMatchObject({ status: 'stopped', archived: true });
      expect(manager.getSession('failed')).toMatchObject({ status: 'error', archived: true });
    } finally {
      db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
