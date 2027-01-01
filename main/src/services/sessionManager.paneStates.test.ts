import fs from 'fs';
import os from 'os';
import path from 'path';
import { expect, it } from 'vitest';
import { DatabaseService } from '../database/database';
import { SessionManager } from './sessionManager';

it('reads many Panes\' states as getSession answers them one by one', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-states-'));
  const db = new DatabaseService(path.join(directory, 'sessions.db'));
  try {
    db.initialize();
    const manager = new SessionManager(db);
    const early = { at: '2026-12-01T10:00:00.000Z', by: 'auto' };
    const late = { at: '2026-12-01T11:00:00.000Z', by: 'manual' };
    const panes = ['empty', 'chat-only', 'all-paused', 'one-running', 'archived'];
    for (const id of panes) {
      db.createSession({ id, name: id, initial_prompt: '', worktree_name: id, worktree_path: `/work/${id}`, project_id: null, tool_type: 'none' });
    }
    const tab = (id: string, sessionId: string, type: 'terminal' | 'chat' | 'logs', paused?: typeof early) =>
      db.createPanel({ id, sessionId, type, title: id, state: { customState: { paused } } });
    tab('t1', 'chat-only', 'chat', early);
    tab('t2', 'all-paused', 'terminal', late);
    tab('t3', 'all-paused', 'terminal', early);
    tab('t4', 'all-paused', 'logs');
    tab('t5', 'one-running', 'terminal', late);
    tab('t6', 'one-running', 'terminal');
    tab('t7', 'archived', 'terminal', early);
    db.archiveSession('archived');
    db.getDb().prepare("UPDATE sessions SET last_viewed_at = '2026-12-01 12:00:00' WHERE id = 'empty'").run();

    const states = manager.paneStates([...panes, 'missing']);

    expect(Object.fromEntries([...states].map(([id, state]) => [id, [state.archived, state.paused?.at, state.hasTerminals]]))).toEqual({
      empty: [false, undefined, false],
      'chat-only': [false, undefined, false],
      'all-paused': [false, late.at, true],
      'one-running': [false, undefined, true],
      archived: [true, early.at, true],
    });
    expect(states.get('empty')?.lastViewedAt).toBe('2026-12-01 12:00:00');
    for (const [id, { hasTerminals: _own, ...state }] of states) {
      const session = manager.getSession(id);
      expect(state).toEqual({ archived: session?.archived, lastViewedAt: session?.lastViewedAt ?? undefined, worktreePath: session?.worktreePath, paused: session?.paused });
    }
    expect(manager.paneStates([])).toEqual(new Map());
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
