import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseService } from '../database/database';
import { SessionManager } from '../services/sessionManager';
import { WorkspaceJournal } from '../services/workspaceJournal';
import { ArchiveProgressManager } from '../services/archiveProgressManager';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import { registerSessionHandlers } from './session';

let checkout: string;
let db: DatabaseService;
let directory: string;
let manager: SessionManager;
let projectId: number;
let registry: PaneCommandRegistry;

const createAdoptedPane = (id: string, worktreePath: string) => {
  db.createSession({
    id,
    name: id,
    initial_prompt: '',
    worktree_name: id,
    worktree_path: worktreePath,
    project_id: projectId,
    tool_type: 'none',
    worktree_ownership: 'external',
  });
};

const restore = async (id: string) => {
  // SAFETY: sessions:restore answers with the standard IPC envelope.
  return await registry.invoke('sessions:restore', [id]) as { success: boolean; error?: string };
};

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-restore-'));
  checkout = path.join(directory, 'web');
  fs.mkdirSync(checkout);
  execFileSync('git', ['init', '-q'], { cwd: checkout });
  db = new DatabaseService(path.join(directory, 'sessions.db'));
  db.initialize();
  manager = new SessionManager(db);
  projectId = db.createProject('web', checkout).id;
  // SAFETY: Restore only uses the supplied services in this fixture.
  const services = {
    sessionManager: manager, databaseService: db, workspaceJournal: new WorkspaceJournal(),
    archiveProgressManager: new ArchiveProgressManager(),
  } as AppServices;
  registry = new PaneCommandRegistry();
  // SAFETY: Registration only needs the IPC handle boundary; invocation uses the real registry.
  registerSessionHandlers({ handle: vi.fn() } as never, services, registry);
});

afterEach(async () => {
  await manager.cleanup();
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('restoring an archived Pane onto its folder', () => {
  it('restores it when no active Pane works in the folder', async () => {
    createAdoptedPane('old', checkout);
    db.archiveSession('old');

    expect(await restore('old')).toEqual({ success: true });
    expect(db.getSession('old')?.archived).toBeFalsy();
  });

  it('refuses while an active Pane works in the same folder, reached through a symlink', async () => {
    createAdoptedPane('old', checkout);
    db.archiveSession('old');
    const alias = path.join(directory, 'web-alias');
    fs.symlinkSync(checkout, alias, process.platform === 'win32' ? 'junction' : 'dir');
    createAdoptedPane('new', alias);

    const result = await restore('old');

    expect(result.success).toBe(false);
    expect(result.error).toContain('active Pane "new" (new) now works in its folder');
    expect(result.error).toContain('Next: Archive "new" first');
    expect(db.getSession('old')?.archived).toBeTruthy();
  });
});
