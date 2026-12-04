import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';

/**
 * Reading a file a page references, without leaving the folder it may read from. A path is
 * checked, then opened, then checked again on the open file: its real path inside the root, every
 * folder on the way a real folder (no link), the file itself opened without following a link,
 * regular, read only up to its cap however much it grows, and still the same file at the same
 * path once read. A file swapped, a folder replaced by a link, or a FIFO in its place is refused.
 */

/** What a path names now: compared on a cache hit, so a change anywhere means a fresh read. */
export interface Probe {
  /** The path as the page reached it (through any links). */
  logical: string;
  state: 'file' | 'missing' | 'outside' | 'not-file';
  /** The real path, when it resolves. */
  canonical?: string;
  dev?: number;
  ino?: number;
  size?: number;
  mtimeMs?: number;
  ctimeMs?: number;
}

export type ReadRefusal = 'outside' | 'missing' | 'not-file' | 'too-large' | 'changed';
export type ReadResult = { bytes: Buffer } | { refused: ReadRefusal };

/** Points between the checks and the read, for tests that change the disk at exactly that moment. */
export interface ReadHooks {
  /** After the path was checked, before it is opened. */
  beforeOpen?: (canonical: string) => void | Promise<void>;
  /** After the file was opened and checked, before its bytes are read. */
  beforeRead?: (canonical: string) => void | Promise<void>;
}

const NO_FOLLOW = fs.constants.O_NOFOLLOW ?? 0;
// A FIFO opened for reading would wait for a writer: opened non-blocking, its fstat refuses it first.
const NON_BLOCK = fs.constants.O_NONBLOCK ?? 0;

/** True when `target` is `root` or inside it. Both are real paths. */
export function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** A missing file's path through its nearest existing folder's real path. */
async function realParent(file: string): Promise<string> {
  const resolved = path.resolve(file);
  for (let dir = path.dirname(resolved); ; dir = path.dirname(dir)) {
    try {
      return path.join(await fsp.realpath(dir), path.relative(dir, resolved));
    } catch {
      if (dir === path.dirname(dir)) return resolved;
    }
  }
}

/** Where `logical` leads now, and whether the root allows it. Reads nothing. */
export async function probe(logical: string, root: string): Promise<Probe> {
  let canonical: string;
  try {
    canonical = await fsp.realpath(logical);
  } catch {
    return { logical, state: inside(root, await realParent(logical)) ? 'missing' : 'outside' };
  }
  if (!inside(root, canonical)) return { logical, state: 'outside', canonical };
  let stat: fs.Stats;
  try {
    stat = await fsp.lstat(canonical);
  } catch {
    return { logical, state: 'missing', canonical };
  }
  const known = { logical, canonical, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs };
  return { ...known, state: stat.isFile() ? 'file' : 'not-file' };
}

/** The folders from the root down to the file's own: each must be a real folder, not a link. */
async function folderChain(root: string, canonical: string): Promise<Array<{ dir: string; dev: number; ino: number }> | undefined> {
  const chain: Array<{ dir: string; dev: number; ino: number }> = [];
  const parts = path.relative(root, path.dirname(canonical)).split(path.sep).filter(Boolean);
  let dir = root;
  for (let index = 0; index <= parts.length; index++) {
    if (index > 0) dir = path.join(dir, parts[index - 1]);
    const stat = await fsp.lstat(dir).catch(() => undefined);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return undefined;
    chain.push({ dir, dev: stat.dev, ino: stat.ino });
  }
  return chain;
}

async function sameChain(chain: Array<{ dir: string; dev: number; ino: number }>): Promise<boolean> {
  for (const link of chain) {
    const stat = await fsp.lstat(link.dir).catch(() => undefined);
    if (!stat || stat.isSymbolicLink() || stat.dev !== link.dev || stat.ino !== link.ino) return false;
  }
  return true;
}

/**
 * The file's bytes, up to `cap`, read from the path a probe found inside `root` (a real path).
 * Refused when anything about the path changed between the checks and the read.
 */
export async function readInside(found: Probe, root: string, cap: number, hooks?: ReadHooks): Promise<ReadResult> {
  if (found.state !== 'file' || !found.canonical) return { refused: found.state === 'file' ? 'missing' : found.state };
  const canonical = found.canonical;
  const chain = await folderChain(root, canonical);
  if (!chain) return { refused: 'changed' };
  await hooks?.beforeOpen?.(canonical);
  let handle: fsp.FileHandle;
  try {
    handle = await fsp.open(canonical, fs.constants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
  } catch (error) {
    // O_NOFOLLOW refuses a link put in the file's place (ELOOP); anything else is gone.
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    return { refused: code === 'ELOOP' || code === 'EMLINK' ? 'changed' : 'missing' };
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { refused: 'not-file' };
    await hooks?.beforeRead?.(canonical);
    // Read on the open file, one byte past the cap, so growth after the stat is caught.
    const buffer = Buffer.alloc(Math.min(cap, Math.max(stat.size, 0)) + 1);
    let read = 0;
    while (read < buffer.length) {
      const { bytesRead } = await handle.read(buffer, read, buffer.length - read, read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    if (read > cap) return { refused: 'too-large' };
    // A file that grew past what the stat said (but not past the cap) reads as changed: its size was planned.
    if (read > stat.size) return { refused: 'changed' };
    // Still the same file at the same real path, under the same folders.
    const now = await fsp.lstat(canonical).catch(() => undefined);
    if (!now || now.dev !== stat.dev || now.ino !== stat.ino) return { refused: 'changed' };
    if (await fsp.realpath(canonical).catch(() => '') !== canonical) return { refused: 'changed' };
    if (!await sameChain(chain)) return { refused: 'changed' };
    return { bytes: buffer.subarray(0, read) };
  } finally {
    await handle.close();
  }
}

/** A page the card links, read with the same checks against its own folder: regular, bounded, unchanged. */
export async function readPage(file: string, cap: number): Promise<{ text: string } | { refused: ReadRefusal }> {
  // The page's own real folder: a page that is a link is read where it really is.
  const real = await fsp.realpath(file).catch(() => undefined);
  if (!real) return { refused: 'missing' };
  const folder = path.dirname(real);
  const found = await probe(file, folder);
  const result = await readInside(found, folder, cap);
  return 'bytes' in result ? { text: result.bytes.toString('utf8') } : result;
}
