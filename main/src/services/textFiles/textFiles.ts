import { isUtf8 } from 'buffer';
import fs from 'fs';
import path from 'path';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { mergeText } from '../../../../shared/utils/mergeText';
import type { KeptVersion, TextReadResult, TextWriteRequest, TextWriteResult } from '../../../../shared/types/textFile';
import type { FileVersions } from '../../database/fileVersions';
import { isBinaryFile } from '../../utils/binaryFile';
import { PathResolver } from '../../utils/pathResolver';
import { codeOf, createFile, FileChangedError, swapFile } from './swapFile';
import { withEndingsOf, toLf } from '../../../../shared/utils/lineEndings';

/** A text file by its `/` path in a worktree (`root`), which is also the name its versions are kept under. */
export interface TextFileRef { sessionId: string; filePath: string; root: string }

/**
 * What the file said after one change, and whether Pane made that change: the person's typing, or
 * another program's late write that Pane moved into the file. Pane answers for both not getting lost.
 */
interface KnownText { text: string; byPane: boolean }

interface FileMemory {
  /** Oldest first, so an old copy saved over the person's words is recognised. */
  history: KnownText[];
  /** Per open editor, the last used at the end: the text its last save started from, and what it sent; after a read, what it got. */
  writers: Map<string, { base: string; sent: string }>;
  /** The file as last read, for putting a deleted file back as it was written. */
  raw?: string;
  stopWatching(): void;
}

type Kept = Omit<KeptVersion, 'id'>;
/** The text a file should have, and what to keep once it does. */
interface Change { text: string; keep: Kept[] }

const MAX_FILES = 50;
const MAX_WRITERS_PER_FILE = 20;
const MAX_HISTORY = 200;
const MAX_HISTORY_CHARACTERS = 8_000_000;
const MAX_ATTEMPTS = 20;
/** A program that rewrites a file empties it first, so a change this fresh is read until it holds still. */
const FRESH_MS = 1000;
const SETTLE_MS = 20;
const CHANGING_READS = 3;
const EMPTY_READS = 12;
/** When a replaced file is checked again, for a program that had it open and wrote late. */
const LATE_WRITE_CHECK_MS = 250;
/** How often an open file is looked at for another program's change, whatever this computer's window shows. */
const LOOK_MS = 2000;
/** An older Pane names no writer. */
const OLDER_PANE = '';

interface TextFilesOptions {
  /** Another program changed, deleted or put back a file an editor opened. */
  changed?: (ref: TextFileRef) => void;
}

const pause = (ms: number) => new Promise(resolve => { setTimeout(resolve, ms); });

/**
 * Every text file Pane opens for editing and saves. A save names the text it started from; when the
 * file says something else by now, both changes are merged, and what can't be is kept (`FileVersions`)
 * and offered. Pane writes a file once at a time; other programs write whenever they like, so the file
 * is checked before it is replaced, and the one it replaced is checked after.
 */
export class TextFiles {
  private readonly memory = new Map<string, FileMemory>();
  private readonly turns = new Map<string, Promise<void>>();

  constructor(private readonly versions: FileVersions, private readonly options: TextFilesOptions = {}) {}

  read(ref: TextFileRef, writer?: string): Promise<TextReadResult> {
    return this.inTurn(ref, async target => {
      const file = await fs.promises.open(target, 'r').catch(error => { if (codeOf(error) === 'ENOENT') return null; throw error; });
      if (!file) return { success: false, missing: true, error: deleted(ref), savesSafely: true, kept: this.stored(ref).map(inLf) };
      try {
        const kept = this.stored(ref).map(inLf);
        // A save that broke off inside a character leaves this; its text can still be opened.
        if (kept.some(({ kind }) => kind === 'unsaved') && !await isText(ref, target)) return { success: false, binary: true, error: NOT_AS_TEXT, savesSafely: true, kept };
        if (await isBinaryFile(path.join(ref.root, ref.filePath))) return { success: false, binary: true, error: NOT_AS_TEXT };
        const { raw, text } = await this.readSettled(ref, file);
        // This reader's next save starts from this text, whether or not it says so.
        this.used(ref, writer ?? OLDER_PANE, { base: text, sent: text });
        this.notice(ref, text);
        return { success: true, content: raw, savesSafely: true, kept: this.offered(ref, text) };
      } finally {
        await file.close();
      }
    });
  }

  /** Takes in what another program left in the file: what Pane wrote that it lacks is kept now, while Pane still knows it. */
  private notice(ref: TextFileRef, text: string): void {
    const { history } = this.memoryOf(ref);
    const overwritten = history.length ? this.overwritten(ref, text, text) : [];
    this.remember(ref, text, false);
    this.keep(ref, overwritten);
  }

  /** The file is not as it was a moment ago: says so, unless that was Pane's own save. */
  private look(ref: TextFileRef): Promise<void> {
    return this.inTurn(ref, async target => {
      const file = await fs.promises.open(target, 'r').catch(error => { if (codeOf(error) === 'ENOENT') return null; throw error; });
      if (file) {
        try {
          const { history } = this.memoryOf(ref);
          const { text } = await this.readSettled(ref, file);
          if (text === history[history.length - 1]?.text) return;
          this.notice(ref, text);
        } finally {
          await file.close();
        }
      }
      this.options.changed?.(ref);
    });
  }

  private watch(ref: TextFileRef): () => void {
    const look = () => { void this.look(ref).catch(error => console.error(`Could not look at ${ref.filePath}:`, error)); };
    const file = path.join(ref.root, ref.filePath);
    fs.watchFile(file, { persistent: false, interval: LOOK_MS }, look);
    return () => fs.unwatchFile(file, look);
  }

  write(ref: TextFileRef, request: Pick<TextWriteRequest, 'content' | 'base' | 'writer' | 'recreate' | 'adopts'>): Promise<TextWriteResult> {
    return this.inTurn(ref, async target => {
      const sent = toLf(request.content);
      const writer = request.writer ?? OLDER_PANE;
      const { writers } = this.memoryOf(ref);
      const last = writers.get(writer);
      const said = request.base === undefined ? last?.sent : toLf(request.base);
      // The same base as last time: that save's answer was lost, and the file already has what it sent.
      const base = said !== undefined && said === last?.base ? last.sent : said;

      const store = (from: string, to: string) => this.versions.holdUnsaved(ref.sessionId, ref.filePath, { base: from, content: to, writer }, request.adopts, [...writers.keys()]);
      // Text equal to its base is an edit the person took back: nothing is left to hold.
      if (said === sent) this.attempt(() => store(said, sent));
      else if (said !== undefined) this.storeFirst(ref, () => store(said, sent));
      const there = await fs.promises.stat(target, { bigint: true }).catch(() => null);
      if (there && request.recreate && !await isText(ref, target)) {
        // The person chose this text over bytes nothing can be merged with.
        const raw = withEndingsOf(await fs.promises.readFile(target, 'utf8'), sent);
        await swapFile(target, raw, there).catch(error => { throw explain(error, ref.filePath); });
      } else if (there && await isBinaryFile(path.join(ref.root, ref.filePath))) throw new Error(NOT_AS_TEXT);
      const kept: KeptVersion[] = [];
      const text = await this.change(ref, target, kept, disk => {
        if (disk === null) return request.recreate || request.base === undefined ? { text: sent, keep: [] } : null;
        if (base === undefined) return { text: sent, keep: disk === sent ? [] : [{ kind: 'theirs', base: sent, content: disk }] };
        const merged = mergeKeeping(base, sent, disk);
        // Damage from a save that broke off merges like another program's change, so text left by an earlier editor stays on offer whole.
        const left: Kept[] = request.adopts?.length && said !== sent && merged.text !== sent ? [{ kind: 'mine', base: merged.text, content: sent }] : [];
        return { text: merged.text, keep: [...merged.keep, ...this.overwritten(ref, disk, merged.text), ...left] };
      }, request.content, (from, to) => {
        // Exactly what is in the file and what goes in, when that isn't what was stored above.
        if (said !== undefined && (from !== said || to !== sent)) this.storeFirst(ref, () => store(from, to));
      });
      if (text === null) return { success: false, missing: true, error: deleted(ref) };

      // What this editor took over is in the file with its own text, unless it took all of that back.
      this.attempt(() => this.versions.clearUnsaved(ref.sessionId, ref.filePath, writer, said === sent ? [] : request.adopts));
      this.used(ref, writer, { base: said ?? sent, sent });
      return { success: true, ...(text !== sent && { content: text }), ...(kept.length && { kept }) };
    });
  }

  /**
   * Writes what `decide` makes of the file's text, again if the file changes meanwhile, and answers
   * what the file says after. `decide` gets null for a file that isn't there, and answers null to leave it so.
   * `store` gets the file's bytes as text, before and after, and stops the write by throwing.
   */
  private async change(ref: TextFileRef, target: string, kept: KeptVersion[], decide: (disk: string | null) => Change | null, created: string, store?: (from: string, to: string) => void): Promise<string | null> {
    for (let attempt = 1; ; attempt += 1) {
      let file: fs.promises.FileHandle | null = null;
      try {
        file = await fs.promises.open(target, 'r').catch(error => { if (codeOf(error) === 'ENOENT') return null; throw error; });
        const disk = file && await this.readSettled(ref, file);
        if (!file || !disk) {
          const change = decide(null);
          if (!change) return null;
          const memory = this.memoryOf(ref);
          const raw = memory.raw === undefined ? created : withEndingsOf(memory.raw, change.text);
          await fs.promises.mkdir(path.dirname(target), { recursive: true });
          await createFile(target, raw);
          memory.raw = raw;
          this.remember(ref, change.text, true);
          return change.text;
        }
        const change = decide(disk.text);
        if (!change) return null;
        // Kept before the file is replaced, so nothing leaves the file that isn't somewhere else.
        const keeping = this.keepFirst(ref, change.keep);
        let replaced = false;
        if (change.text !== disk.text) {
          try {
            const raw = withEndingsOf(disk.raw, change.text);
            store?.(disk.raw, raw);
            replaced = await swapFile(target, raw, disk.stat);
            this.memoryOf(ref).raw = raw;
          } catch (error) {
            for (const { id } of keeping) this.attempt(() => this.versions.forget(id));
            throw error;
          }
        }
        this.remember(ref, disk.text, false);
        this.remember(ref, change.text, true);
        kept.push(...keeping);
        if (!replaced) return change.text;
        const old = file;
        file = null;
        return await this.takeLateWrites(ref, target, old, disk.text, change.text, kept);
      } catch (error) {
        // Windows refuses a file another program is using, usually for a moment.
        const busy = process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(error) ?? '');
        if (attempt === MAX_ATTEMPTS || !(busy || error instanceof FileChangedError || codeOf(error) === 'EEXIST')) throw explain(error, ref.filePath);
        if (attempt > 3) await pause(Math.min(attempt * 10, 100));
      } finally {
        await file?.close();
      }
    }
  }

  /**
   * A program that had the file open when Pane replaced it writes into the old one. Merges what it
   * wrote there by now, and looks once more a moment later.
   */
  private async takeLateWrites(ref: TextFileRef, target: string, old: fs.promises.FileHandle, replaced: string, text: string, kept: KeptVersion[]): Promise<string> {
    const take = async (from: string, into: KeptVersion[]) => {
      const late = await settle(async () => toLf((await readAll(old)).toString('utf8')), from);
      if (late === from) return { late, text: null };
      return { late, text: await this.change(ref, target, into, disk => {
        if (disk === null) return null;
        const merged = mergeKeeping(from, disk, late);
        return { text: merged.text, keep: [...merged.keep, ...this.overwritten(ref, late, merged.text)] };
      }, '') };
    };
    let first: Awaited<ReturnType<typeof take>>;
    try {
      first = await take(replaced, kept);
    } catch (error) {
      await old.close();
      throw error;
    }
    setTimeout(() => {
      // The path may lead to another file by now, which that program never wrote.
      this.inTurn(ref, async now => { if (now === target) await take(first.late, []); })
        .catch(error => console.error(`Could not merge a late write to ${ref.filePath}:`, error))
        .finally(() => old.close());
    }, LATE_WRITE_CHECK_MS).unref();
    return first.text ?? text;
  }

  private async readSettled(ref: TextFileRef, file: fs.promises.FileHandle): Promise<{ raw: string; text: string; stat: fs.BigIntStats }> {
    let stat = await file.stat({ bigint: true });
    const read = async () => {
      stat = await file.stat({ bigint: true });
      const bytes = await readAll(file);
      const text = bytes.toString('utf8');
      if (!Buffer.from(text, 'utf8').equals(bytes)) throw new PaneError('ERR_FILE_NOT_TEXT', `${ref.filePath} has bytes that are not text, so Pane did not change it.`);
      return text;
    };
    const memory = this.memoryOf(ref);
    const raw = Date.now() - Number(stat.mtimeMs) > FRESH_MS ? await read() : await settle(read, memory.raw);
    memory.raw = raw;
    return { raw, text: toLf(raw), stat };
  }

  /**
   * What Pane put in the file that another program's copy left out. `copy` came from some earlier
   * text of this file; what Pane wrote since then should still be in `now`.
   */
  private overwritten(ref: TextFileRef, copy: string, now: string): Kept[] {
    const { history } = this.memoryOf(ref);
    const latest = history[history.length - 1];
    if (!latest || latest.text === copy) return [];
    let origin = 0;
    let nearest = Infinity;
    history.forEach(({ text }, index) => {
      const distance = differingCharacters(text, copy);
      if (distance <= nearest) { nearest = distance; origin = index; }
    });
    let restored = now;
    for (let step = origin + 1; step < history.length; step += 1) {
      if (!history[step].byPane) continue;
      const merged = mergeText(history[step - 1].text, restored, history[step].text, { union: false });
      // The other program reworked these same words: not an old copy, so nothing is offered, only kept.
      if (merged.conflicts) {
        this.attempt(() => this.versions.keep(ref.sessionId, ref.filePath, { kind: 'mine', base: now, content: latest.text }, { closed: true }));
        return [];
      }
      restored = merged.text;
    }
    return restored === now ? [] : [{ kind: 'mine', base: now, content: restored }];
  }

  private remember(ref: TextFileRef, text: string, byPane: boolean): void {
    const { history } = this.memoryOf(ref);
    if (history[history.length - 1]?.text === text) return;
    history.push({ text, byPane });
    let characters = history.reduce((sum, known) => sum + known.text.length, 0);
    while (history.length > 1 && (history.length > MAX_HISTORY || characters > MAX_HISTORY_CHARACTERS)) {
      // Two of Pane's changes in a row become one; nothing is forgotten until there are none.
      const run = history.findIndex((known, index) => index > 0 && known.byPane && history[index + 1]?.byPane);
      characters -= history.splice(Math.max(run, 0), 1)[0].text.length;
    }
  }

  private memoryOf(ref: TextFileRef): FileMemory {
    const key = keyOf(ref);
    const memory = this.memory.get(key) ?? { history: [], writers: new Map(), stopWatching: this.watch(ref) };
    this.memory.delete(key);
    this.memory.set(key, memory);
    if (this.memory.size > MAX_FILES) {
      const [oldest, { stopWatching }] = [...this.memory][0];
      stopWatching();
      this.memory.delete(oldest);
    }
    return memory;
  }

  private used(ref: TextFileRef, writer: string, last: { base: string; sent: string }): void {
    const { writers } = this.memoryOf(ref);
    writers.delete(writer);
    writers.set(writer, last);
    if (writers.size > MAX_WRITERS_PER_FILE) writers.delete([...writers.keys()][0]);
  }

  /** What is kept of this file. Unsaved text is as it goes in the file (`inLf` makes it an editor's). */
  private stored(ref: TextFileRef): KeptVersion[] {
    return this.attempt(() => this.versions.open(ref.sessionId, ref.filePath)) ?? [];
  }

  /** Stores the text a save is about to write, or stops that save: a write that breaks off would leave it nowhere. */
  private storeFirst(ref: TextFileRef, store: () => void): void {
    try { store(); } catch (error) {
      console.error('Could not store the text of a save:', error);
      throw new PaneError('ERR_FILE_TEXT_NOT_STORED', `Pane could not store your text before writing ${ref.filePath}, so it left the file alone.`, 'Free some space on the disk Pane keeps its data on, then save again.');
    }
  }

  private keep(ref: TextFileRef, versions: readonly Kept[]): KeptVersion[] {
    return versions.flatMap(version => this.attempt(() => this.versions.keep(ref.sessionId, ref.filePath, version)) ?? []);
  }

  /** Keeps what a save is about to take out of the file, or stops that save. */
  private keepFirst(ref: TextFileRef, versions: readonly Kept[]): KeptVersion[] {
    try {
      return versions.map(version => this.versions.keep(ref.sessionId, ref.filePath, version));
    } catch (error) {
      console.error('Could not keep a version of a file:', error);
      throw new PaneError('ERR_FILE_VERSION_NOT_KEPT', `Another program changed the same words in ${ref.filePath}, and Pane could not keep them.`, 'Free some space on the disk Pane keeps its data on, then save again.');
    }
  }

  private offered(ref: TextFileRef, text: string): KeptVersion[] {
    return this.stored(ref).map(inLf).filter(version => {
      // Exactly that text: a save that broke off can leave all its words in a file it damaged further on.
      if (version.kind !== 'unsaved' || version.content !== text) return true;
      // That save did reach the file; Pane quit before it could say so.
      this.attempt(() => this.versions.close(ref.sessionId, version.id));
      return false;
    });
  }

  /** For what no save depends on; `keepFirst` and `storeFirst` are for what one does. */
  private attempt<Result>(run: () => Result): Result | undefined {
    try { return run(); } catch (error) { console.error('Could not keep a version of a file:', error); return undefined; }
  }

  /**
   * Runs `work` on the file itself (links followed) once everything before it on that file is done.
   * Where the path leads is looked up again then: a link can change while a save or a look waits.
   */
  private async inTurn<Result>(ref: TextFileRef, work: (target: string) => Promise<Result>): Promise<Result> {
    const target = await locate(ref);
    const turn = (this.turns.get(target) ?? Promise.resolve()).then(async () => (await locate(ref) === target ? { result: await work(target) } : null));
    const over = turn.then(() => undefined, () => undefined);
    this.turns.set(target, over);
    void over.then(() => { if (this.turns.get(target) === over) this.turns.delete(target); });
    const done = await turn;
    return done ? done.result : this.inTurn(ref, work);
  }
}

const NOT_AS_TEXT = 'Binary files cannot be edited as text';
/** Text by its name and all its bytes. `target` is the file itself, whose own name can differ. */
const isText = async (ref: TextFileRef, target: string) => !await isBinaryFile(path.join(ref.root, ref.filePath)) && isUtf8(await fs.promises.readFile(target));
const inLf = (version: KeptVersion): KeptVersion => ({ ...version, base: toLf(version.base), content: toLf(version.content) });
const deleted = ({ filePath }: TextFileRef) => `${filePath} was deleted or renamed.`;
const keyOf = ({ sessionId, filePath }: TextFileRef) => `${sessionId}\0${filePath}`;

/** The file a path in a worktree leads to, there or not; never one outside the worktree. */
async function locate({ root, filePath }: TextFileRef): Promise<string> {
  const target = await follow(path.join(root, filePath));
  if (!await new PathResolver({ path: root }).isWithin(await follow(root), target)) throw new PaneError('ERR_FILE_OUTSIDE_WORKTREE', `${filePath} leads outside the worktree.`);
  return target;
}

/** `realpath`, also for a file or folder that isn't there yet. */
async function follow(name: string, links = 40): Promise<string> {
  const real = await fs.promises.realpath(name).catch(() => null);
  const folder = path.dirname(name);
  if (real !== null || folder === name) return real ?? name;
  const link = links > 0 ? await fs.promises.readlink(name).catch(() => null) : null;
  const parent = await follow(folder, links);
  return link === null ? path.join(parent, path.basename(name)) : follow(path.resolve(parent, link), links - 1);
}

/** Merges another program's change into the person's. Where both changed the same words, the file gets the person's. */
function mergeKeeping(base: string, person: string, other: string): Change {
  const { text, conflicts } = mergeText(base, person, other);
  if (!conflicts) return { text, keep: [] };
  return { text, keep: [{ kind: 'theirs', base: text, content: mergeText(base, person, other, { prefer: 'theirs' }).text }] };
}

/** How much of two texts lies between their common start and common end. */
function differingCharacters(a: string, b: string): number {
  const shortest = Math.min(a.length, b.length);
  let start = 0;
  while (start < shortest && a.charCodeAt(start) === b.charCodeAt(start)) start += 1;
  let end = 0;
  while (end < shortest - start && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)) end += 1;
  return a.length + b.length - 2 * (start + end);
}

/**
 * Reads until the text is `known` or holds still. Only an empty file gets all the reads, as its text
 * may be on its way; text that keeps changing is taken as it is, and what follows is merged next time.
 */
async function settle(read: () => Promise<string>, known: string | undefined): Promise<string> {
  let text = await read();
  for (let reads = 1; text !== known && reads < (text === '' ? EMPTY_READS : CHANGING_READS); reads += 1) {
    await pause(SETTLE_MS);
    const next = await read();
    if (next === text && next !== '') return next;
    text = next || text;
  }
  return text;
}

async function readAll(file: fs.promises.FileHandle): Promise<Buffer> {
  const chunks: Buffer[] = [];
  // One byte more than the file has, so one read usually finds its end.
  for (let position = 0, size = (await file.stat()).size + 1; ; size = 64 * 1024) {
    const { bytesRead, buffer } = await file.read(Buffer.allocUnsafe(size), 0, size, position);
    chunks.push(buffer.subarray(0, bytesRead));
    position += bytesRead;
    if (bytesRead < size) return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
  }
}

/** The failures a person can do something about, in their words. */
function explain(cause: unknown, filePath: string): Error {
  if (cause instanceof PaneError) return cause;
  const code = codeOf(cause) ?? '';
  if (code === 'ENOSPC' || code === 'EDQUOT') return new PaneError('ERR_FILE_DISK_FULL', 'The disk is full.', 'Free some space, then save again.');
  if (process.platform === 'win32' && ['EPERM', 'EBUSY'].includes(code)) return new PaneError('ERR_FILE_BUSY', `Another program has ${filePath} open.`, 'Close it there, then save again.');
  if (['EACCES', 'EPERM', 'EROFS'].includes(code)) return new PaneError('ERR_FILE_READ_ONLY', `${filePath} is read-only.`, 'Make it writable, then save again.');
  if (cause instanceof FileChangedError || code === 'EEXIST') return new PaneError('ERR_FILE_BUSY', `${filePath} keeps changing.`, 'Save again when the other program is done.');
  return cause instanceof Error ? cause : new Error(reasonOf(cause));
}
