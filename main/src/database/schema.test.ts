import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { DatabaseService } from './database';

/**
 * `DatabaseService.initializeSchema` splits this file on `;` and prepares each
 * fragment. A `;` inside a comment therefore produces a comment-only fragment,
 * which better-sqlite3 rejects with "The supplied SQL string contains no
 * statements" — taking the whole database down with it, on every startup.
 *
 * The failure is total but the cause is invisible in review, so it is checked
 * here rather than left to be rediscovered.
 */
describe('schema.sql', () => {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');

  it('splits into fragments that all contain a real statement', () => {
    const offenders: string[] = [];

    for (const fragment of sql.split(';')) {
      const trimmed = fragment.trim();
      if (!trimmed) continue;

      const hasStatement = trimmed
        .split('\n')
        .some(line => line.trim() && !line.trim().startsWith('--'));

      if (!hasStatement) offenders.push(trimmed.slice(0, 120));
    }

    expect(
      offenders,
      'A comment in schema.sql contains a ";" — remove it, or startup will throw.'
    ).toEqual([]);
  });

  it('every statement is idempotent, since the file runs on every startup', () => {
    const creates = sql.match(/CREATE\s+(TABLE|INDEX)(?!\s+IF\s+NOT\s+EXISTS)/gi) ?? [];
    expect(creates).toEqual([]);
  });
});

describe('fresh database initialization', () => {
  it('can save a session failure message on the first launch', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-fresh-schema-'));
    const database = new DatabaseService(path.join(directory, 'sessions.db'));
    try {
      database.initialize();
      const project = database.createProject('Test', path.join(directory, 'repo'));
      database.createSession({
        id: 'first-pane',
        name: 'First pane',
        initial_prompt: '',
        worktree_name: 'first-pane',
        worktree_path: path.join(directory, 'worktree'),
        project_id: project.id,
      });
      database.updateSession('first-pane', {
        status: 'error',
        status_message: 'Agent executable was not found',
        run_started_at: '2026-09-25 00:00:00',
      });
      expect(database.getSession('first-pane')).toMatchObject({
        status: 'error',
        status_message: 'Agent executable was not found',
        run_started_at: '2026-09-25 00:00:00',
      });
    } finally {
      database.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

it('upgrades legacy permissions and resolves Pane overrides before repository defaults', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-permissions-'));
  const file = path.join(directory, 'sessions.db');
  let db = new DatabaseService(file);
  try {
    db.initialize();
    const project = db.createProject('Test', directory);
    const pane = { name: 'Example', project_id: project.id, worktree_name: 'example', worktree_path: directory, initial_prompt: '' };
    db.createSession({ ...pane, id: 'first' });
    db.createSession({ ...pane, id: 'second' });
    db.getDb().exec(`
      ALTER TABLE projects DROP COLUMN default_permission_mode;
      ALTER TABLE projects ADD COLUMN default_permission_mode TEXT DEFAULT 'ignore' CHECK(default_permission_mode IN ('approve', 'ignore'));
      ALTER TABLE sessions DROP COLUMN permission_mode;
      ALTER TABLE sessions ADD COLUMN permission_mode TEXT DEFAULT 'ignore' CHECK(permission_mode IN ('approve', 'ignore'));
      UPDATE sessions SET permission_mode = 'approve' WHERE id = 'second';
      PRAGMA user_version = 1;
    `);
    db.close();
    db = new DatabaseService(file);
    db.initialize();
    expect(db.getPermissionMode('first')).toBeUndefined();
    db.updateProject(project.id, { default_permission_mode: 'auto' });
    expect(db.getPermissionMode('first')).toBe('auto');
    expect(db.getPermissionMode('second')).toBe('approve');
    db.createSession({ ...pane, id: 'third', permission_mode: 'ignore' });
    expect(db.getPermissionMode('third')).toBe('ignore');
    db.createSession({ ...pane, id: 'fourth', permission_mode: 'auto' });
    db.updateProject(project.id, { default_permission_mode: null });
    expect(db.getPermissionMode('first')).toBeUndefined();
    expect(db.getPermissionMode('fourth')).toBe('auto');
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
