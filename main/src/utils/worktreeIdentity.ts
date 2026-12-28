import fs from 'fs';
import path from 'path';
import type { PathResolver } from './pathResolver';

/** The Pane whose worktree is the folder at `identityPath`, matched after symlinks are resolved. */
export function findSessionByWorktreeIdentity<T extends { worktree_path: string }>(
  sessions: readonly T[],
  identityPath: string,
  pathResolver: PathResolver,
): T | undefined {
  return sessions.find(session => {
    try {
      return pathsHaveSameIdentity(resolvePathIdentity(session.worktree_path, pathResolver), identityPath);
    } catch {
      return false;
    }
  });
}

export function pathsHaveSameIdentity(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const normalized = path.normalize(value).replace(/[\\/]+$/u, '');
    return process.platform === 'win32' ? normalized.toLocaleLowerCase('en-US') : normalized;
  };
  return normalize(left) === normalize(right);
}

export function resolvePathIdentity(storedPath: string, pathResolver: PathResolver): string {
  return fs.realpathSync.native(pathResolver.toFileSystem(storedPath));
}
