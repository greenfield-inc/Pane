import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';

/**
 * Reading a file a page references, without leaving the folder it may read from. A path is
 * probed (its real path inside the root, its identity and size), then opened without following a
 * final link, and the open file is bound to the probe before a byte is read: the same device and
 * inode (as bigints, so Windows' file ids compare exactly), the same size, and the same
 * modification and change times in nanoseconds, a regular file. These times are only as fine as
 * the filesystem and platform record them: where a change time doesn't move for a rewrite (as
 * observed on Windows CI for one within a few milliseconds), a same-size rewrite that also puts
 * the modification time back isn't visible to any stat. Node has no openat(), so this identity check is what ties the read to the file
 * that was checked: whatever path or folder was swapped in between, a different file is refused,
 * and the checked file is inside the root. After the read the open file and its path are checked
 * again, so a file that changed while it was read is refused too. Reads stop at their cap.
 */

/** What a path names now: compared on a cache hit, so a change anywhere means a fresh read. */
export interface Probe {
  /** The path as the page reached it (through any links). */
  logical: string;
  state: 'file' | 'missing' | 'outside' | 'not-file';
  /** The real path, when it resolves. */
  canonical?: string;
  /** Device and inode, as decimal strings of their bigint values. */
  dev?: string;
  ino?: string;
  size?: number;
  /** Modification and change times in nanoseconds, as decimal strings of their bigint values. */
  mtimeNs?: string;
  ctimeNs?: string;
}

export type ReadRefusal = 'outside' | 'missing' | 'not-file' | 'too-large' | 'changed';
export type ReadResult = { bytes: Buffer } | { refused: ReadRefusal };

/** A scan can cancel a read. Tests can change the disk between checks. */
export interface ReadHooks {
  signal?: AbortSignal;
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
async function realParent(file: string, signal?: AbortSignal): Promise<string> {
  const resolved = path.resolve(file);
  for (let dir = path.dirname(resolved); ; dir = path.dirname(dir)) {
    signal?.throwIfAborted();
    try {
      return path.join(await fsp.realpath(dir), path.relative(dir, resolved));
    } catch {
      if (dir === path.dirname(dir)) return resolved;
    }
  }
}

/** Where `logical` leads now, and whether the root allows it. Reads nothing. */
export async function probe(logical: string, root: string, signal?: AbortSignal): Promise<Probe> {
  let canonical: string;
  try {
    canonical = await fsp.realpath(logical);
  } catch {
    return { logical, state: inside(root, await realParent(logical, signal)) ? 'missing' : 'outside' };
  }
  signal?.throwIfAborted();
  if (!inside(root, canonical)) return { logical, state: 'outside', canonical };
  let stat: fs.BigIntStats;
  try {
    stat = await fsp.lstat(canonical, { bigint: true });
  } catch {
    return { logical, state: 'missing', canonical };
  }
  const known = { logical, canonical, dev: String(stat.dev), ino: String(stat.ino), size: Number(stat.size), mtimeNs: String(stat.mtimeNs), ctimeNs: String(stat.ctimeNs) };
  return { ...known, state: stat.isFile() ? 'file' : 'not-file' };
}

interface ChainLink { dir: string; dev: bigint; ino: bigint }

/** The folders from the root down to the file's own: each must be a real folder, not a link. */
async function folderChain(root: string, canonical: string, signal?: AbortSignal): Promise<ChainLink[] | undefined> {
  const chain: ChainLink[] = [];
  const parts = path.relative(root, path.dirname(canonical)).split(path.sep).filter(Boolean);
  let dir = root;
  for (let index = 0; index <= parts.length; index++) {
    signal?.throwIfAborted();
    if (index > 0) dir = path.join(dir, parts[index - 1]);
    const stat = await fsp.lstat(dir, { bigint: true }).catch(() => undefined);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return undefined;
    chain.push({ dir, dev: stat.dev, ino: stat.ino });
  }
  return chain;
}

async function sameChain(chain: ChainLink[], signal?: AbortSignal): Promise<boolean> {
  for (const link of chain) {
    signal?.throwIfAborted();
    const stat = await fsp.lstat(link.dir, { bigint: true }).catch(() => undefined);
    if (!stat || stat.isSymbolicLink() || stat.dev !== link.dev || stat.ino !== link.ino) return false;
  }
  return true;
}

/** The open file is the file the probe checked: same identity, size, and modification and change times to the nanosecond. */
function isProbed(stat: fs.BigIntStats, found: Probe): boolean {
  return String(stat.dev) === found.dev && String(stat.ino) === found.ino && Number(stat.size) === found.size
    && String(stat.mtimeNs) === found.mtimeNs && String(stat.ctimeNs) === found.ctimeNs;
}

/** Test seam: how an open file is stat'ed. */
export const descriptorStat = { of: (handle: fsp.FileHandle) => handle.stat({ bigint: true }) };

/**
 * The file's bytes, up to `cap`, read from the file a probe found inside `root` (a real path).
 * Refused when the open file isn't the probed one, or anything about it changed by the end of the read.
 */
export async function readInside(found: Probe, root: string, cap: number, hooks?: ReadHooks): Promise<ReadResult> {
  if (found.state !== 'file' || !found.canonical) return { refused: found.state === 'file' ? 'missing' : found.state };
  const canonical = found.canonical;
  // Planned past the cap: refused before anything is opened.
  if ((found.size ?? 0) > cap) return { refused: 'too-large' };
  const signal = hooks?.signal;
  const chain = await folderChain(root, canonical, signal);
  if (!chain) return { refused: 'changed' };
  await hooks?.beforeOpen?.(canonical);
  signal?.throwIfAborted();
  let handle: fsp.FileHandle;
  try {
    handle = await fsp.open(canonical, fs.constants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
  } catch (error) {
    // O_NOFOLLOW refuses a link put in the file's place (ELOOP); anything else is gone.
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    return { refused: code === 'ELOOP' || code === 'EMLINK' ? 'changed' : 'missing' };
  }
  const close = () => { void handle.close().catch(() => undefined); };
  signal?.addEventListener('abort', close, { once: true });
  try {
    signal?.throwIfAborted();
    return await readOpen(handle, found, chain, cap, hooks);
  } catch {
    // The open file couldn't be stat'ed or read (removed under a network share, an I/O error): a
    // transient refusal, shown as the file having changed, never an exception out of serving.
    return { refused: 'changed' };
  } finally {
    signal?.removeEventListener('abort', close);
    await handle.close().catch(() => undefined);
  }
}

async function readOpen(handle: fsp.FileHandle, found: Probe, chain: ChainLink[], cap: number, hooks?: ReadHooks): Promise<ReadResult> {
  const canonical = found.canonical ?? '';
  const opened = await descriptorStat.of(handle);
  if (!opened.isFile()) return { refused: 'not-file' };
  // Bound to the checked file before a byte is read.
  if (!isProbed(opened, found)) return { refused: 'changed' };
  await hooks?.beforeRead?.(canonical);
  // Read on the open file, one byte past the planned size, so growth is caught.
  const buffer = Buffer.alloc(Math.min(cap, found.size ?? 0) + 1);
  let read = 0;
  while (read < buffer.length) {
    hooks?.signal?.throwIfAborted();
    const { bytesRead } = await handle.read(buffer, read, buffer.length - read, read);
    if (bytesRead === 0) break;
    read += bytesRead;
  }
  if (read > cap) return { refused: 'too-large' };
  if (read !== found.size) return { refused: 'changed' };
  // The open file unchanged by the end of the read, and still the file at its real path, under the same folders.
  hooks?.signal?.throwIfAborted();
  if (!isProbed(await descriptorStat.of(handle), found)) return { refused: 'changed' };
  hooks?.signal?.throwIfAborted();
  const now = await fsp.lstat(canonical, { bigint: true }).catch(() => undefined);
  if (!now || String(now.dev) !== found.dev || String(now.ino) !== found.ino) return { refused: 'changed' };
  hooks?.signal?.throwIfAborted();
  if (await fsp.realpath(canonical).catch(() => '') !== canonical) return { refused: 'changed' };
  if (!await sameChain(chain, hooks?.signal)) return { refused: 'changed' };
  return { bytes: buffer.subarray(0, read) };
}

/** A file read where it really is, checked against its own folder: regular, bounded, the file that was checked. */
export async function readServed(file: string, cap: number, hooks?: ReadHooks): Promise<ReadResult> {
  // The file's own real folder: a file that is a link is read where it really is.
  const real = await fsp.realpath(file).catch(() => undefined);
  if (!real) return { refused: 'missing' };
  const folder = path.dirname(real);
  return readInside(await probe(file, folder), folder, cap, hooks);
}

/** A page, read with readServed's checks, as text. */
export async function readPage(file: string, cap: number): Promise<{ text: string } | { refused: ReadRefusal }> {
  const result = await readServed(file, cap);
  return 'bytes' in result ? { text: result.bytes.toString('utf8') } : result;
}
