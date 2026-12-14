import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';

const run = promisify(execFile);

/** The file is not the one that was read, so nothing was written: read it again. */
export class FileChangedError extends Error {}

class CopyError extends Error {}

export const codeOf = (cause: unknown): string | undefined => (cause instanceof Error && 'code' in cause ? String(cause.code) : undefined);
const isRefused = (cause: unknown) => ['EACCES', 'EPERM', 'ENOTSUP'].includes(codeOf(cause) ?? '');
const besideOf = (target: string) => path.join(path.dirname(target), `.pane-save-${randomUUID()}`);

/**
 * Puts `content` in place of the file read as `before`, and answers whether the file was replaced.
 *
 * On macOS a new file is written beside it and renamed over it, so it always reads as whole, old or
 * new. Its group, access list and attributes come along. Nothing copies those for certain on every
 * Linux and Windows, so there the file is written in place, as is one that can't be replaced keeping
 * what it is: hard links, another owner, a folder Pane can't write or that gives new files an access
 * list, an access list that forbids deleting it.
 */
export async function swapFile(target: string, content: string, before: fs.BigIntStats): Promise<boolean> {
  // Renaming over a read-only file works, so ask first.
  await fs.promises.access(target, fs.constants.W_OK).catch(error => {
    // Windows answers EPERM, which it also gives for a file another program has open.
    throw process.platform === 'win32' ? Object.assign(new Error('read-only', { cause: error }), { code: 'EROFS' }) : error;
  });
  const replaceable = process.platform === 'darwin' && before.nlink === 1n && before.uid === BigInt(process.getuid!());
  if (replaceable && await replaceFile(target, content, before)) return true;
  await writeInPlace(target, content, before);
  return false;
}

/** False, with nothing changed, when this file or its folder doesn't allow it. */
async function replaceFile(target: string, content: string, before: fs.BigIntStats): Promise<boolean> {
  const temporary = besideOf(target);
  try {
    // A folder can hand an access list to every new file in it, also one its owner kept private.
    const folder = await run('/bin/ls', ['-lde', path.dirname(target)]).catch(() => null);
    if (!folder || folder.stdout.includes('file_inherit')) return false;
    // Node's own copy leaves the access list and attributes behind; this one fails when it can't bring them.
    await run('/bin/cp', ['-p', target, temporary]).catch(() => { throw new CopyError(); });
    const file = await fs.promises.open(temporary, 'r+');
    try {
      await file.truncate(0);
      await file.writeFile(content, 'utf8');
      await file.chown(Number(before.uid), Number(before.gid));
      await file.chmod(Number(before.mode & 0o7777n));
    } finally {
      await file.close();
    }
    // No await from here to the rename: nothing else in Pane runs in between. Text written to the same
    // file since is found after the rename, so a program that never pauses can't hold this save up for ever.
    if (fs.statSync(target, { bigint: true, throwIfNoEntry: false })?.ino !== before.ino) throw new FileChangedError();
    fs.renameSync(temporary, target);
    return true;
  } catch (error) {
    await fs.promises.rm(temporary, { force: true }).catch(async () => {
      // The access list that forbids deleting the file came along.
      await run('/bin/chmod', ['-N', temporary]);
      await fs.promises.rm(temporary, { force: true });
    });
    if (error instanceof CopyError || isRefused(error)) return false;
    throw error;
  }
}

/** Creates a file that isn't there, whole from the moment it has its name. */
export async function createFile(target: string, content: string): Promise<void> {
  const temporary = besideOf(target);
  try {
    await fs.promises.writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' });
    // No await between these two, as above.
    if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new FileChangedError();
    fs.renameSync(temporary, target);
  } catch (error) {
    if (codeOf(error) !== 'EEXIST') await fs.promises.rm(temporary, { force: true });
    throw error;
  }
}

/** Writes into the file read as `before`. Killed part way, it leaves what `isPartWritten` recognises. */
export async function writeInPlace(target: string, content: string, before: fs.BigIntStats): Promise<void> {
  const file = await fs.promises.open(target, 'r+');
  try {
    const original = await file.readFile();
    // No await from here to the last byte: what another program writes in between would be lost.
    const now = fs.statSync(target, { bigint: true, throwIfNoEntry: false });
    if (!now || now.ino !== before.ino || now.mtimeNs !== before.mtimeNs || now.size !== before.size) throw new FileChangedError();
    try {
      writeAll(file.fd, Buffer.from(content, 'utf8'));
    } catch (error) {
      // A full disk stops a longer text halfway; the old one still fits.
      writeAll(file.fd, original);
      throw error;
    }
  } finally {
    await file.close();
  }
}

/** `bytes` start as `next` and go on as `old` from that same place, so writing `next` over `old` stopped there. */
export function isPartWritten(bytes: Buffer, old: Buffer, next: Buffer): boolean {
  if (bytes.equals(old) || bytes.equals(next)) return false;
  let written = 0;
  while (written < bytes.length && bytes[written] === next[written]) written += 1;
  return written === bytes.length ? written >= old.length : bytes.length === old.length && bytes.subarray(written).equals(old.subarray(written));
}

function writeAll(file: number, bytes: Buffer): void {
  for (let written = 0; written < bytes.length;) written += fs.writeSync(file, bytes, written, bytes.length - written, written);
  fs.ftruncateSync(file, bytes.length);
}
