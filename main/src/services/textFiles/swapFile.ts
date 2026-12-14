import fs from 'fs';
import path from 'path';

/** The file is not the one that was read, so nothing was written: read it again. */
export class FileChangedError extends Error {}

const TEMPORARY = /^\.pane-save-(\d+)-\d+$/u;
let saves = 0;

export const codeOf = (cause: unknown): string | undefined => (cause instanceof Error && 'code' in cause ? String(cause.code) : undefined);

export interface SwapOptions {
  /** The file as it was read. */
  before: fs.BigIntStats;
  rename?: typeof fs.renameSync;
}

/**
 * Puts `content` in place of an existing file so that it always reads as whole, old or new: writes a
 * file beside it and renames it over. Permissions, attributes and (on macOS) access lists carry over.
 *
 * A file that can't be replaced keeping what it is (hard links, another owner, a folder Pane can't
 * write, WSL's network path, where the execute bit would go) is written in place instead. Answers
 * whether the file was replaced.
 */
export async function swapFile(target: string, content: string, { before, rename = fs.renameSync }: SwapOptions): Promise<boolean> {
  // Renaming over a read-only file works, so ask first.
  await fs.promises.access(target, fs.constants.W_OK).catch(error => {
    // Windows answers EPERM, which it also gives for a file another program has open.
    throw process.platform === 'win32' ? Object.assign(new Error('read-only', { cause: error }), { code: 'EROFS' }) : error;
  });
  const inPlace = before.nlink > 1n || target.startsWith('\\\\') || (process.getuid !== undefined && before.uid !== BigInt(process.getuid()));
  const temporary = inPlace ? null : await writeBeside(target, content, Number(before.mode & 0o7777n));
  if (!temporary) {
    await writeInPlace(target, content, before);
    return false;
  }
  try {
    // No await from here to the rename: nothing else in Pane runs in between.
    // Where the replaced file can be read after the rename (not on Windows), its text is checked then,
    // so a program that writes it every few milliseconds can't hold this save up for ever.
    throwIfChanged(target, before, process.platform !== 'win32');
    rename(temporary, target);
    return true;
  } catch (error) {
    await fs.promises.rm(temporary, { force: true });
    throw error;
  }
}

/** The new file beside the old one, or null when this folder can't take one. */
async function writeBeside(target: string, content: string, mode: number): Promise<string | null> {
  const temporary = path.join(path.dirname(target), `.pane-save-${process.pid}-${saves += 1}`);
  try {
    if (process.platform === 'linux') await fs.promises.writeFile(temporary, '', { flag: 'wx', mode });
    // Copying first brings along what a new file would lack: attributes, and access lists on macOS.
    else await fs.promises.copyFile(target, temporary, fs.constants.COPYFILE_EXCL);
    const file = await fs.promises.open(temporary, 'r+');
    try {
      await file.truncate(0);
      await file.writeFile(content, 'utf8');
      if (process.platform !== 'win32') await file.chmod(mode);
    } finally {
      await file.close();
    }
    return temporary;
  } catch (error) {
    await fs.promises.rm(temporary, { force: true });
    if (['EACCES', 'EPERM', 'ENOTSUP'].includes(codeOf(error) ?? '')) return null;
    throw error;
  }
}

async function writeInPlace(target: string, content: string, before: fs.BigIntStats): Promise<void> {
  const file = await fs.promises.open(target, 'r+');
  try {
    const original = await file.readFile();
    throwIfChanged(target, before);
    const bytes = Buffer.from(content, 'utf8');
    try {
      await writeAll(file, bytes);
    } catch (error) {
      // A full disk stops a longer text halfway; the old one still fits.
      await writeAll(file, original);
      throw error;
    }
  } finally {
    await file.close();
  }
}

async function writeAll(file: fs.promises.FileHandle, bytes: Buffer): Promise<void> {
  for (let written = 0; written < bytes.length;) written += (await file.write(bytes, written, bytes.length - written, written)).bytesWritten;
  await file.truncate(bytes.length);
}

function throwIfChanged(target: string, before: fs.BigIntStats, sameFileIsEnough = false): void {
  const now = fs.statSync(target, { bigint: true, throwIfNoEntry: false });
  if (now?.ino === before.ino && sameFileIsEnough) return;
  if (!now || now.ino !== before.ino || now.mtimeNs !== before.mtimeNs || now.size !== before.size) throw new FileChangedError('The file changed while it was being saved.');
}

/** Removes what a Pane that quit halfway through a save left in this folder. */
export async function clearAbandonedSaves(folder: string): Promise<void> {
  for (const name of await fs.promises.readdir(folder)) {
    const pid = Number(TEMPORARY.exec(name)?.[1]);
    if (pid && pid !== process.pid && !isRunning(pid)) await fs.promises.rm(path.join(folder, name), { force: true });
  }
}

function isRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return codeOf(error) === 'EPERM'; }
}
