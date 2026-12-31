import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DATABASE_SCHEMA_VERSION, DatabaseService } from './database';

const NEW_INDEXES = [
  'idx_approvals_acked_created', 'idx_approvals_ended_created', 'idx_approvals_session_id',
  'idx_prompt_markers_panel_time', 'idx_prompt_markers_session_time',
  'idx_session_outputs_panel_time', 'idx_session_outputs_session_time',
];

describe('database schema version', () => {
  let directory: string;
  let file: string;
  const opened: DatabaseService[] = [];

  /** Opens the database as a start of Pane does, after `change` left it as an older Pane would. */
  const start = (change?: (db: DatabaseService) => void): DatabaseService => {
    const last = opened.pop();
    if (last && change) change(last);
    last?.close();
    const db = new DatabaseService(file);
    db.initialize();
    opened.push(db);
    return db;
  };
  const version = (db: DatabaseService) => db.getDb().pragma('user_version', { simple: true });
  const names = (db: DatabaseService, type: string) => db.getDb().prepare('SELECT name FROM sqlite_master WHERE type = ? ORDER BY name').pluck().all(type);
  const pane = (db: DatabaseService, id: string) => db.createSession({
    id, name: id, initial_prompt: '', worktree_name: id, worktree_path: directory, project_id: null, tool_type: 'none',
  });

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-schema-version-'));
    file = path.join(directory, 'sessions.db');
  });
  afterEach(() => {
    for (const db of opened.splice(0)) db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('gives a new database every index and the current version', () => {
    const db = start();
    expect(names(db, 'index')).toEqual(expect.arrayContaining(NEW_INDEXES));
    expect(version(db)).toBe(2);
  });

  // Every released Pane so far left 1; one from before the terminal-buffer move left 0.
  it.each([0, 1])('upgrades a database at version %i with its rows', oldVersion => {
    start();
    const db = start(old => {
      pane(old, 'kept');
      old.addSessionOutput('kept', 'stdout', 'first');
      for (const index of NEW_INDEXES) old.getDb().exec(`DROP INDEX ${index}`);
      old.getDb().exec('DROP TABLE project_env_vars');
      old.getDb().pragma(`user_version = ${oldVersion}`);
    });
    expect(names(db, 'index')).toEqual(expect.arrayContaining(NEW_INDEXES));
    expect(names(db, 'table')).toContain('project_env_vars');
    expect(version(db)).toBe(2);
    expect(db.getSessionOutputs('kept').map(output => output.data)).toEqual(['first']);
  });

  it('skips the migrations on a current database, and on one a newer Pane upgraded', () => {
    start();
    // An index only the migrations create stays gone when they don't run.
    let db = start(old => old.getDb().exec('DROP INDEX idx_sessions_worktree_ownership'));
    expect(names(db, 'index')).not.toContain('idx_sessions_worktree_ownership');
    db = start(old => old.getDb().pragma('user_version = 9'));
    expect(names(db, 'index')).not.toContain('idx_sessions_worktree_ownership');
    expect(version(db)).toBe(9);
  });

  it('runs a migration that failed again on the next start', () => {
    start();
    const failed = start(old => {
      pane(old, 'without-diff');
      old.getDb().exec(`
        DELETE FROM user_preferences WHERE key = 'diff_panels_migrated';
        CREATE TRIGGER refuse BEFORE INSERT ON tool_panels BEGIN SELECT RAISE(ABORT, 'disk full'); END;
        PRAGMA user_version = 1;
      `);
    });
    expect(version(failed)).toBe(1);
    const retried = start(old => old.getDb().exec('DROP TRIGGER refuse'));
    expect(retried.getPanelsForSession('without-diff').map(panel => panel.type)).toEqual(['diff']);
    expect(version(retried)).toBe(2);
  });

  it('moves terminal buffers on the next start when the move failed, instead of marking it done', () => {
    start();
    const failed = start(old => {
      pane(old, 'terminal-pane');
      old.getDb().prepare("INSERT INTO tool_panels (id, session_id, type, title, state) VALUES ('t', 'terminal-pane', 'terminal', 'T', ?)")
        .run(JSON.stringify({ customState: { scrollbackBuffer: 'history' } }));
      old.getDb().exec(`
        CREATE TRIGGER refuse BEFORE INSERT ON panel_buffers BEGIN SELECT RAISE(ABORT, 'disk full'); END;
        PRAGMA user_version = 0;
      `);
    });
    expect(failed.getPanelBufferMigration().error).toBeInstanceOf(Error);
    expect(version(failed)).toBe(0);
    const retried = start(old => old.getDb().exec('DROP TRIGGER refuse'));
    expect(retried.getPanelBuffers('t')?.scrollback).toBe('history');
    expect(version(retried)).toBe(2);
  });

  it('raises the version whenever the schema changes', () => {
    const sql = start().getDb().prepare('SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name').raw().all();
    const fingerprint = createHash('sha256').update(JSON.stringify(sql).replace(/(\\[rnt]|\s)+/gu, ' ')).digest('hex').slice(0, 16);
    // Different? Existing databases skip the migrations until DATABASE_SCHEMA_VERSION goes up: raise it, then update both.
    expect({ version: DATABASE_SCHEMA_VERSION, fingerprint }).toEqual({ version: 2, fingerprint: '87086e3d49c2100b' });
  });

  describe('output and prompt reads', () => {
    it('list rows by time then id, take the newest when limited, and never sort', () => {
      const db = start();
      pane(db, 'a');
      pane(db, 'b');
      for (const id of ['a', 'b']) db.createPanel({ id: `${id}-tab`, sessionId: id, type: 'claude', title: 'Claude' });
      const insert = db.getDb().prepare("INSERT INTO session_outputs (session_id, panel_id, type, data, timestamp) VALUES (?, ?, 'stdout', ?, ?)");
      // Written out of time order, with a tie, and another Pane's rows between them.
      insert.run('a', 'a-tab', 'late', '2026-01-03 00:00:00');
      insert.run('b', 'b-tab', 'other', '2026-01-02 00:00:00');
      insert.run('a', 'a-tab', 'tie 1', '2026-01-02 00:00:00');
      insert.run('a', 'a-tab', 'tie 2', '2026-01-02 00:00:00');
      insert.run('a', 'a-tab', 'early', '2026-01-01 00:00:00');
      for (const read of [(limit?: number) => db.getSessionOutputs('a', limit), (limit?: number) => db.getPanelOutputs('a-tab', limit)]) {
        expect(read().map(output => output.data)).toEqual(['early', 'tie 1', 'tie 2', 'late']);
        expect(read(2).map(output => output.data)).toEqual(['tie 2', 'late']);
        expect(read(0)).toHaveLength(4);
      }
      expect(db.getSessionOutputs('missing')).toEqual([]);

      const plan = (sql: string) => JSON.stringify(db.getDb().prepare(`EXPLAIN QUERY PLAN ${sql}`).all('a'));
      for (const [table, column, index] of [
        ['session_outputs', 'session_id', 'idx_session_outputs_session_time'], ['session_outputs', 'panel_id', 'idx_session_outputs_panel_time'],
        ['prompt_markers', 'session_id', 'idx_prompt_markers_session_time'], ['prompt_markers', 'panel_id', 'idx_prompt_markers_panel_time'],
      ]) {
        const detail = plan(`SELECT * FROM ${table} WHERE ${column} = ? ORDER BY timestamp DESC, id DESC LIMIT 5`);
        expect(detail).toContain(index);
        expect(detail).not.toContain('TEMP B-TREE');
      }
    });
  });
});
