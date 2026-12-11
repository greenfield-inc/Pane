import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { sessionWatchCursorName } from '../../../packages/runpane/src/watchCursor';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';

export interface WorkspaceCursor {
  gen: number;
  epoch: string;
  pendingGen?: number;
  updatedAt: string;
  /** The Session whose orchestrator reads with this cursor. */
  session?: string;
  /** Set while Auto-continue reads from this place instead of the orchestrator's own watch. */
  readBy?: 'pane';
  /** The line Pane still owes the orchestrator: stop watching, or watch again. */
  tell?: 'stop' | 'watch';
}

/** Who reads a Session's place and what its orchestrator is still to be told. */
export type SessionPlaceOwner = Pick<WorkspaceCursor, 'readBy' | 'tell'>;

interface CursorFile {
  version: 1;
  cursors: Record<string, WorkspaceCursor>;
}

const CURSOR_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const SAVE_SOON_MS = 100;
const workspaceCursorSchema = boundary.object({
  gen: boundary.number,
  epoch: boundary.string,
  pendingGen: boundary.optional(boundary.number),
  updatedAt: boundary.string,
  session: boundary.optional(boundary.string),
  readBy: boundary.optional(boundary.literal('pane')),
  tell: boundary.optional(boundary.enumeration('stop', 'watch')),
});
const cursorFileSchema = boundary.object({
  version: boundary.literal(1),
  cursors: boundary.jsonObject,
});

export class WorkspaceCursorStore {
  private deferring = false;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private loaded = false;
  private cursors = new Map<string, WorkspaceCursor>();

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = Date.now,
  ) {}

  get(name: string): WorkspaceCursor | undefined {
    this.ensureLoaded();
    const value = this.cursors.get(name);
    return value ? { ...value } : undefined;
  }

  create(name: string, gen: number, epoch: string): void {
    this.ensureLoaded();
    this.cursors.set(name, { ...sessionFields(this.cursors.get(name)), gen, epoch, updatedAt: new Date(this.now()).toISOString() });
    this.persist();
  }

  /** The place a Session's orchestrator reads from, under the name its watch last used. */
  forSession(session: string): (WorkspaceCursor & { name: string }) | undefined {
    this.ensureLoaded();
    for (const [name, cursor] of this.cursors) if (cursor.session === session) return { ...cursor, name };
    // A watch from before cursors named their Session.
    const name = sessionWatchCursorName(session);
    const cursor = this.cursors.get(name);
    return cursor && cursor.session === undefined ? { ...cursor, name } : undefined;
  }

  /** The orchestrator of `session` watches as `name`: that is the Session's place from now on. */
  bindSession(name: string, session: string): void {
    const previous = this.forSession(session);
    const current = this.cursors.get(name);
    if (!current || current.session === session) return;
    if (previous && previous.name !== name) {
      const { name: previousName, session: _session, readBy: _readBy, tell: _tell, ...place } = previous;
      this.cursors.set(previousName, place);
    }
    this.cursors.set(name, { ...current, session, readBy: previous?.readBy, tell: previous?.tell });
    this.persist();
  }

  /** Records who reads `name` for `session`, and the line its orchestrator is owed. */
  setOwner(name: string, session: string, owner: SessionPlaceOwner): void {
    this.ensureLoaded();
    const current = this.cursors.get(name);
    if (!current) return;
    this.cursors.set(name, { ...current, session, readBy: owner.readBy, tell: owner.tell });
    this.persist();
  }

  advance(name: string, gen: number, epoch: string, pending = false): void {
    this.ensureLoaded();
    const current = this.cursors.get(name);
    const committedGeneration = current?.epoch === epoch ? current.gen : gen;
    const latestGeneration = Math.max(gen, current?.epoch === epoch ? current.pendingGen ?? current.gen : gen);
    const next: WorkspaceCursor = {
      ...sessionFields(current),
      gen: pending ? committedGeneration : latestGeneration,
      epoch,
      pendingGen: pending ? latestGeneration : undefined,
      updatedAt: new Date(this.now()).toISOString(),
    };
    this.cursors.set(name, next);
    this.persist();
  }

  commitPending(name: string): WorkspaceCursor | undefined {
    this.ensureLoaded();
    const current = this.cursors.get(name);
    if (current?.pendingGen === undefined) return current ? { ...current } : undefined;
    const committed = {
      ...sessionFields(current),
      gen: current.pendingGen,
      epoch: current.epoch,
      updatedAt: new Date(this.now()).toISOString(),
    };
    this.cursors.set(name, committed);
    this.persist();
    return { ...committed };
  }

  evictStale(): string[] {
    this.ensureLoaded();
    const cutoff = this.now() - CURSOR_MAX_AGE_MS;
    const evicted: string[] = [];
    for (const [name, cursor] of this.cursors) {
      if (Date.parse(cursor.updatedAt) >= cutoff) continue;
      this.cursors.delete(name);
      evicted.push(name);
    }
    if (evicted.length > 0) this.persist();
    return evicted;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const parsed = decodeBoundary(JSON.parse(fs.readFileSync(this.filePath, 'utf8')), cursorFileSchema);
      for (const [name, value] of Object.entries(parsed.cursors)) {
        const cursor = decodeOptionalBoundary(value, workspaceCursorSchema);
        if (cursor && isValidCursor(cursor)) this.cursors.set(name, cursor);
      }
    } catch (error) {
      const details = decodeOptionalBoundary(error, boundary.object({ code: boundary.optional(boundary.string) }));
      if (details?.code !== 'ENOENT') {
        console.warn('[WorkspaceCursorStore] Ignoring unreadable cursor file:', error);
      }
    }
  }

  /**
   * Makes `change` now and saves it with any others a moment later: Auto-continue may move many
   * Sessions' places at once. A crash before the save repeats a message, which orchestrators expect.
   */
  saveSoon(change: () => void): void {
    this.deferring = true;
    try { change(); } finally { this.deferring = false; }
  }

  /** Saves what `saveSoon` still holds. */
  flush(): void {
    if (this.saveTimer) this.persist();
  }

  private persist(): void {
    if (this.deferring) {
      this.saveTimer ??= setTimeout(() => this.persist(), SAVE_SOON_MS);
      return;
    }
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.filePath}.tmp-${process.pid}-${randomUUID()}`;
    const payload: CursorFile = { version: 1, cursors: Object.fromEntries(this.cursors) };
    try {
      fs.writeFileSync(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(temporaryPath, this.filePath);
      fs.chmodSync(this.filePath, 0o600);
    } finally {
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
    }
  }
}

function sessionFields(cursor: WorkspaceCursor | undefined): Pick<WorkspaceCursor, 'session' | 'readBy' | 'tell'> {
  return cursor ? { session: cursor.session, readBy: cursor.readBy, tell: cursor.tell } : {};
}

function isValidCursor(value: WorkspaceCursor): boolean {
  return Number.isInteger(value.gen) && value.gen >= 0 &&
    (value.pendingGen === undefined || (Number.isInteger(value.pendingGen) && value.pendingGen >= 0));
}
