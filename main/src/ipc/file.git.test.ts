import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { AppServices } from './types';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { CommandRunner } from '../utils/commandRunner';
import { registerFileHandlers } from './file';

let worktree: string;
let registry: PaneCommandRegistry;
const refreshGitStatus = vi.fn(async () => undefined);

const git = (...args: string[]) => execFileSync('git', args, { cwd: worktree, encoding: 'utf8' }).trim();
const read = (file: string) => fs.readFileSync(path.join(worktree, file), 'utf8');
const commit = (content: string) => {
  fs.writeFileSync(path.join(worktree, 'notes.txt'), content);
  git('add', 'notes.txt');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', content);
  return git('rev-parse', 'HEAD');
};

beforeEach(() => {
  worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-file-git-'));
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  refreshGitStatus.mockClear();
  registry = new PaneCommandRegistry();
  // SAFETY: the git handlers read only these members of their services.
  const services = {
    sessionManager: {
      getSession: (id: string) => ({ id, worktreePath: worktree }),
      getProjectContext: () => ({ commandRunner: new CommandRunner({ path: worktree }) }),
    },
    gitStatusManager: { refreshSessionGitStatus: refreshGitStatus },
  } as AppServices;
  const ipcMain: Partial<IpcMain> = { handle: vi.fn() };
  // SAFETY: registration only uses the IpcMain handle method.
  registerFileHandlers(ipcMain as IpcMain, services, registry);
});
afterEach(() => fs.rmSync(worktree, { recursive: true, force: true }));

describe('git:revert', () => {
  it('reverts the commit and has the Pane\'s git status read again', async () => {
    commit('first');
    const second = commit('second');

    await expect(registry.invoke('git:revert', [{ sessionId: 's1', commitHash: second }])).resolves.toEqual({ success: true });

    expect(read('notes.txt')).toBe('first');
    expect(refreshGitStatus).toHaveBeenCalledWith('s1', false);
  });

  it('reverts a commit named by its short hash', async () => {
    commit('first');
    const second = commit('second');

    await expect(registry.invoke('git:revert', [{ sessionId: 's1', commitHash: second.slice(0, 7) }])).resolves.toEqual({ success: true });

    expect(read('notes.txt')).toBe('first');
  });

  it.each([
    ['a shell command after the hash', (hash: string) => `${hash} && echo owned > owned.txt`],
    ['a git option', () => '--abort'],
  ])('refuses %s, and neither reverts nor runs it', async (_what, hashOf) => {
    commit('first');
    const second = commit('second');

    await expect(registry.invoke('git:revert', [{ sessionId: 's1', commitHash: hashOf(second) }])).resolves.toMatchObject({ success: false });

    expect(read('notes.txt')).toBe('second');
    expect(fs.existsSync(path.join(worktree, 'owned.txt'))).toBe(false);
    expect(git('rev-parse', 'HEAD')).toBe(second);
  });
});

describe('git:restore', () => {
  it('drops uncommitted changes and has the Pane\'s git status read again', async () => {
    commit('first');
    fs.writeFileSync(path.join(worktree, 'notes.txt'), 'edited');
    fs.writeFileSync(path.join(worktree, 'scratch.txt'), 'new');

    await expect(registry.invoke('git:restore', [{ sessionId: 's1' }])).resolves.toEqual({ success: true });

    expect(read('notes.txt')).toBe('first');
    expect(fs.existsSync(path.join(worktree, 'scratch.txt'))).toBe(false);
    expect(refreshGitStatus).toHaveBeenCalledWith('s1', false);
  });
});
