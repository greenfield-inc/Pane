import type Database from 'better-sqlite3-multiple-ciphers';
import type { KeptVersion } from '../../../shared/types/textFile';

/**
 * Text Pane kept because it is not in the file (one table in sessions.db, additive, so an older Pane
 * still opens the database). `session_id` is the Pane's id, named like every other table's so a
 * deleted Pane's rows go with it and a moved Session's follow it.
 */
export function ensureFileVersionsSchema(db: Database.Database): void {
  db.prepare(`CREATE TABLE IF NOT EXISTS file_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    file_path TEXT NOT NULL,
    kind TEXT NOT NULL,
    base TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    closed_at INTEGER,
    writer TEXT
  )`).run();
  db.prepare('CREATE INDEX IF NOT EXISTS idx_file_versions_file ON file_versions(session_id, file_path, id)').run();
}

const MAX_VERSIONS_PER_FILE = 200;
const MAX_CHARACTERS_PER_FILE = 50_000_000;

/** A kept version as it travels with a moved Session. */
export type MovedFileVersion = Omit<KeptVersion, 'id' | 'writer'> & { filePath: string; createdAt: number; closedAt: number | null };

export class FileVersions {
  constructor(private readonly db: () => Database.Database) {}

  /** Keeps a version; a closed one is only a record, and is never offered. */
  keep(sessionId: string, filePath: string, kept: Omit<KeptVersion, 'id'>, { closed = false } = {}): KeptVersion {
    const now = Date.now();
    const { lastInsertRowid } = this.insert(sessionId, { ...kept, filePath, createdAt: now, closedAt: closed ? now : null });
    this.db().prepare(`DELETE FROM file_versions WHERE id IN (
      SELECT id FROM (
        SELECT id, ROW_NUMBER() OVER newest AS place, SUM(LENGTH(base) + LENGTH(content)) OVER newest AS characters
        FROM file_versions WHERE session_id = ? AND file_path = ? AND kind != 'unsaved' WINDOW newest AS (ORDER BY id DESC)
      ) WHERE place > 1 AND (place > ? OR characters > ?))`).run(sessionId, filePath, MAX_VERSIONS_PER_FILE, MAX_CHARACTERS_PER_FILE);
    return { id: Number(lastInsertRowid), ...kept };
  }

  /** Drops a version kept for a change that then wasn't made. */
  forget(id: number): void {
    this.db().prepare('DELETE FROM file_versions WHERE id = ?').run(id);
  }

  /**
   * Records the text an editor is about to save, so it outlives Pane quitting or the save failing. It
   * takes the place of what that editor held before, and of texts it took over (`adopts`); another
   * editor's stays. Text equal to its base leaves nothing held.
   */
  holdUnsaved(sessionId: string, filePath: string, held: { base: string; content: string; writer: string }, adopts: readonly number[] = []): void {
    this.db().transaction(() => {
      this.clearUnsaved(sessionId, filePath, held.writer);
      const adopt = this.db().prepare("DELETE FROM file_versions WHERE session_id = ? AND file_path = ? AND kind = 'unsaved' AND id = ?");
      for (const id of adopts) adopt.run(sessionId, filePath, id);
      if (held.content !== held.base) this.insert(sessionId, { filePath, kind: 'unsaved', base: held.base, content: held.content, createdAt: Date.now(), closedAt: null }, held.writer);
    })();
  }

  clearUnsaved(sessionId: string, filePath: string, writer: string): void {
    this.db().prepare("DELETE FROM file_versions WHERE session_id = ? AND file_path = ? AND kind = 'unsaved' AND writer = ?").run(sessionId, filePath, writer);
  }

  /** What is still offered for a file, oldest first: the newest version of each kind, and every editor's unsaved text. */
  open(sessionId: string, filePath: string): KeptVersion[] {
    // SAFETY: the projection names KeptVersion's columns, and only `insert` writes `kind`.
    const rows = this.db().prepare(`SELECT id, kind, base, content, writer FROM file_versions WHERE id IN (
      SELECT MAX(id) FROM file_versions WHERE session_id = ? AND file_path = ? AND closed_at IS NULL
      GROUP BY kind, CASE kind WHEN 'unsaved' THEN id END) ORDER BY id`).all(sessionId, filePath) as Array<KeptVersion & { writer: string | null }>;
    return rows.map(({ writer, ...version }) => ({ ...version, ...(writer !== null && { writer }) }));
  }

  /** Stops offering a version and the older ones of its kind. Text that was never saved is dropped; the rest stays as a record. */
  close(sessionId: string, id: number): void {
    const db = this.db();
    db.prepare("DELETE FROM file_versions WHERE session_id = ? AND id = ? AND kind = 'unsaved'").run(sessionId, id);
    db.prepare(`UPDATE file_versions SET closed_at = ? WHERE closed_at IS NULL AND session_id = ? AND id <= ?
      AND (file_path, kind) = (SELECT file_path, kind FROM file_versions WHERE session_id = ? AND id = ?)`).run(Date.now(), sessionId, id, sessionId, id);
  }

  countOpen(sessionId: string): number {
    // SAFETY: COUNT(*) answers one row with one number.
    return (this.db().prepare('SELECT COUNT(*) AS count FROM file_versions WHERE session_id = ? AND closed_at IS NULL').get(sessionId) as { count: number }).count;
  }

  forMove(sessionId: string): MovedFileVersion[] {
    // SAFETY: the projection names MovedFileVersion's columns, and only `insert` writes them.
    return this.db().prepare('SELECT file_path AS filePath, kind, base, content, created_at AS createdAt, closed_at AS closedAt FROM file_versions WHERE session_id = ? ORDER BY id').all(sessionId) as MovedFileVersion[];
  }

  /** Takes in a moved Session's versions, in place of those an earlier stay here left. */
  arrive(sessionId: string, versions: readonly MovedFileVersion[]): void {
    this.db().transaction(() => {
      this.db().prepare('DELETE FROM file_versions WHERE session_id = ?').run(sessionId);
      for (const version of versions) this.insert(sessionId, version);
    })();
  }

  private insert(sessionId: string, version: MovedFileVersion, writer: string | null = null): Database.RunResult {
    return this.db().prepare('INSERT INTO file_versions (session_id, file_path, kind, base, content, created_at, closed_at, writer) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(sessionId, version.filePath, version.kind, version.base, version.content, version.createdAt, version.closedAt, writer);
  }
}
