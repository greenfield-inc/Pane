import fs from 'fs';
import os from 'os';
import path from 'path';
import SQLite from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseService } from '../database/database';
import { SessionManager } from '../services/sessionManager';
import { WorkspaceJournal } from '../services/workspaceJournal';
import { ArchiveProgressManager } from '../services/archiveProgressManager';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { panelManager } from '../services/panelManager';
import type { AppServices } from './types';
import { registerSessionHandlers } from './session';

let directory: string;
let db: DatabaseService;
let manager: SessionManager;
let registry: PaneCommandRegistry;
let stopListening: () => void;
const deleted: string[] = [];

const addPane = (projectId: number, id: string, panelIds: string[], archived = true): void => {
  db.createSession({ id, name: id, initial_prompt: '', worktree_name: '', worktree_path: directory, project_id: projectId, tool_type: 'none' });
  for (const panelId of panelIds) db.createPanel({ id: panelId, sessionId: id, type: 'terminal', title: panelId });
  if (archived) db.archiveSession(id);
};

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-permanent-delete-'));
  db = new DatabaseService(path.join(directory, 'sessions.db'));
  db.initialize();
  const project = db.createProject('Repo', directory);
  addPane(project.id, 'pane-a', ['tab-a1', 'tab-a2']);
  addPane(project.id, 'pane-b', ['tab-b1']);
  addPane(project.id, 'pane-live', ['tab-live'], false);
  manager = new SessionManager(db);
  // SAFETY: The deletion handlers only use these services in this fixture.
  const services = { sessionManager: manager, databaseService: db, workspaceJournal: new WorkspaceJournal(), archiveProgressManager: new ArchiveProgressManager() } as AppServices;
  registry = new PaneCommandRegistry();
  // SAFETY: Registration only needs the IPC handle boundary; invocation uses the real registry.
  registerSessionHandlers({ handle: vi.fn() } as never, services, registry);
  deleted.length = 0;
  stopListening = panelManager.onPanelDeleted(panelId => deleted.push(panelId));
});

afterEach(async () => {
  stopListening();
  await manager.cleanup();
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

// Terminal size ownership (and the browser host's per-tab state) is forgotten on this notice, so a
// Pane deleted with its tabs must send it for each tab, as closing each tab would.
describe('permanent Pane deletion tells tab-deletion listeners', () => {
  it('announces every tab of the one Pane deleted', async () => {
    expect(await registry.invoke('sessions:permanent-delete', ['pane-a'])).toMatchObject({ success: true });
    expect(deleted.sort()).toEqual(['tab-a1', 'tab-a2']);
  });

  it('announces nothing when the Pane is not deleted', async () => {
    expect(await registry.invoke('sessions:permanent-delete', ['pane-live'])).toMatchObject({ success: false });
    expect(deleted).toEqual([]);
  });

  it('announces the tabs of every Pane a bulk deletion removes, and only those', async () => {
    // Bulk deletion keeps hidden archived Panes (a Pane set aside during a move).
    const fixture = new SQLite(path.join(directory, 'sessions.db'));
    fixture.prepare("UPDATE sessions SET is_hidden = 1 WHERE id = 'pane-b'").run();
    fixture.close();
    expect(await registry.invoke('sessions:permanent-delete-archived', [])).toMatchObject({ success: true });
    expect(db.getSession('pane-b')).toBeTruthy();
    expect(deleted.sort()).toEqual(['tab-a1', 'tab-a2']);
  });
});
