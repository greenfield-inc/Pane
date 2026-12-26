import { execFile } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { getShellPath } from '../../utils/shellPath';
import { windowsProgramToStart } from '../../utils/windowsProgram';

const run = promisify(execFile);

/** Where a moved Pane's ignored files wait in its repository until Restore here (`.git/pane-moved/<pane id>`). */
async function keptFolder(worktreePath: string, paneId: string): Promise<string> {
  const { stdout } = await run(windowsProgramToStart('git', { cwd: worktreePath, path: getShellPath() }), ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: worktreePath, env: { ...process.env, PATH: getShellPath() }, windowsHide: true });
  return path.join(stdout.trim(), 'pane-moved', paneId);
}

/** The copy was complete and verified, but removing the source failed partway: `to` holds the only whole copy. */
class SourceNotRemoved extends Error {
  constructor(readonly cause: unknown) {
    super(reasonOf(cause));
  }
}

async function fileHash(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** True when `copy` has every entry of `original`, with the same bytes and link targets. */
export async function sameTree(original: string, copy: string): Promise<boolean> {
  const [a, b] = await Promise.all([fs.promises.lstat(original), fs.promises.lstat(copy).catch(() => undefined)]);
  if (!b) return false;
  if (a.isSymbolicLink()) return b.isSymbolicLink() && (await fs.promises.readlink(original)) === (await fs.promises.readlink(copy));
  if (a.isDirectory()) {
    if (!b.isDirectory()) return false;
    const [names, copied] = await Promise.all([fs.promises.readdir(original), fs.promises.readdir(copy)]);
    if (names.length !== copied.length) return false;
    for (const name of names) if (!(await sameTree(path.join(original, name), path.join(copy, name)))) return false;
    return true;
  }
  return b.isFile() && a.size === b.size && (await fileHash(original)) === (await fileHash(copy));
}

async function moveEntry(from: string, to: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  try {
    await fs.promises.rename(from, to);
    return;
  } catch {
    // Another volume: copy, check the copy is whole, and only then remove the source.
  }
  await fs.promises.cp(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
  if (!(await sameTree(from, to))) throw new Error(`the copy of ${from} in ${to} didn't match it`);
  try {
    await fs.promises.rm(from, { recursive: true, force: true });
  } catch (error) {
    throw new SourceNotRemoved(error);
  }
}

/**
 * Retiring a Pane that moved away removes its worktree. Its ignored files (`.env`, local config,
 * dependencies) never travel, so they move into the repository's git folder first, where Restore
 * here finds them. All or nothing: if any entry can't be set aside, the ones already moved go back,
 * an earlier kept copy stays as it was, and it throws so the caller keeps the worktree. A file that
 * can't go back either stays in the staging folder, named in the error, and a later retire refuses
 * to start until that folder is emptied: staging is never deleted while it holds the only copy.
 * Returns the entries kept.
 */
export async function keepIgnoredFiles(worktreePath: string, paneId: string, entries: readonly string[]): Promise<string[]> {
  if (entries.length === 0) return [];
  const kept = await keptFolder(worktreePath, paneId);
  const staging = `${kept}.incoming`;
  if (fs.existsSync(staging)) {
    throw new PaneError('ERR_MOVE_IGNORED_STAGED', `files from an earlier attempt to set this Pane's ignored files aside are still in ${staging}`, `Move what you need from ${staging} back into ${worktreePath} and delete that folder. Then copy any ignored files you still need out of the worktree before you archive the Pane, because archiving deletes the worktree.`);
  }
  const moved: string[] = [];
  let current: string | undefined;
  try {
    for (const entry of entries) {
      const relative = entry.replace(/\/+$/, '');
      if (!relative || relative.split('/').some(part => part === '..')) continue;
      const from = path.join(worktreePath, ...relative.split('/'));
      // Not existsSync: a link to nothing is an entry too.
      if (!(await fs.promises.lstat(from).catch(() => undefined))) continue;
      current = relative;
      await moveEntry(from, path.join(staging, ...relative.split('/')));
      moved.push(relative);
    }
  } catch (error) {
    const stranded: string[] = [];
    // Copied whole, then only partly removed: the staged copy is the only complete one, and the
    // rest in the worktree is left as it is rather than overwritten.
    if (error instanceof SourceNotRemoved && current) stranded.push(current);
    for (const relative of moved) {
      await moveEntry(path.join(staging, ...relative.split('/')), path.join(worktreePath, ...relative.split('/'))).catch(() => stranded.push(relative));
    }
    if (stranded.length === 0) {
      // Nothing in staging is the only copy: each entry is back, or never left, the worktree.
      await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    throw new PaneError('ERR_MOVE_IGNORED_STRANDED', `${reasonOf(error)}; ${stranded.join(', ')} ${stranded.length === 1 ? 'is' : 'are'} kept whole in ${staging}, and what is left in the worktree may be incomplete`, `Move ${stranded.join(', ')} from ${staging} back into ${worktreePath} and delete that folder. Then copy any ignored files you still need out of the worktree before you archive the Pane, because archiving deletes the worktree.`);
  }
  if (!fs.existsSync(staging)) return moved;
  // Files an earlier move kept and that never went back may be the only copy: they stay, under their own name.
  const earlier = `${kept}.earlier-${Date.now()}`;
  const hadKept = fs.existsSync(kept);
  if (hadKept) await fs.promises.rename(kept, earlier);
  try {
    await fs.promises.rename(staging, kept);
  } catch (error) {
    if (hadKept) await fs.promises.rename(earlier, kept).catch(() => undefined);
    throw new PaneError('ERR_MOVE_IGNORED_STRANDED', `${reasonOf(error)}; ${moved.join(', ')} ${moved.length === 1 ? 'is' : 'are'} kept in ${staging}`, `Move ${moved.join(', ')} from ${staging} back into ${worktreePath} and delete that folder. Then copy any ignored files you still need out of the worktree before you archive the Pane, because archiving deletes the worktree.`);
  }
  if (hadKept) console.warn(`[SessionMove] Ignored files an earlier move kept for Pane ${paneId} never went back; they are in ${earlier}.`);
  return moved;
}

/**
 * Puts back the ignored files a move kept, for Restore here and for a Session that moves back. Nothing
 * in the worktree is overwritten: a kept file that differs from the one there, or can't be put back,
 * stays in the kept folder. With `copy` every kept file also stays there, so a move back that fails,
 * and removes its worktree, loses none. Returns the kept folder, whether the worktree now has all of
 * it, and what was put back; without `copy`, the folder is removed once the worktree has it all.
 */
export async function bringBackIgnoredFiles(worktreePath: string, paneId: string, { copy = false } = {}): Promise<{ folder: string; whole: boolean; entries: string[] } | undefined> {
  const folder = await keptFolder(worktreePath, paneId).catch(() => undefined);
  if (!folder || !fs.existsSync(folder)) return undefined;
  let whole = true;
  const entries: string[] = [];
  const walk = async (relative: string): Promise<void> => {
    const source = path.join(folder, relative);
    const target = path.join(worktreePath, relative);
    const [kept, there] = await Promise.all([fs.promises.lstat(source), fs.promises.lstat(target).catch(() => undefined)]);
    if (there) {
      if (kept.isDirectory() && there.isDirectory()) for (const name of await fs.promises.readdir(source)) await walk(path.join(relative, name));
      else if (!(await sameTree(source, target))) whole = false;
      return;
    }
    try {
      if (copy) await fs.promises.cp(source, target, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
      else await moveEntry(source, target);
      entries.push(relative);
    } catch (error) {
      whole = false;
      console.warn(`[SessionMove] ${relative} wasn't put back whole; it is kept in ${folder}:`, error);
      if (copy) await fs.promises.rm(target, { recursive: true, force: true }).catch(() => undefined);
    }
  };
  for (const name of await fs.promises.readdir(folder)) await walk(name);
  if (whole && !copy) await fs.promises.rm(folder, { recursive: true, force: true });
  return { folder, whole, entries };
}
