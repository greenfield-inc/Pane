import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { AppServices } from './types';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { CommandRunner } from '../utils/commandRunner';
import { PathResolver } from '../utils/pathResolver';
import { WorktreeManager } from '../services/worktreeManager';
import { registerFileHandlers } from './file';
import { registerGitHandlers } from './git';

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
      getProjectContext: () => ({ commandRunner: new CommandRunner({ path: worktree }), pathResolver: new PathResolver({ path: worktree }) }),
      getProjectContextByProjectId: (projectId: number) => projectId === 1
        ? {
            project: { id: 1, path: worktree },
            commandRunner: new CommandRunner({ path: worktree }),
            pathResolver: new PathResolver({ path: worktree }),
          }
        : null,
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

describe('file IPC symlink containment and git project execution', () => {
  it.skipIf(process.platform === 'win32')('rejects post-rename dangling symlink in file:write-binary', async () => {
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-outside-'));
    try {
      fs.writeFileSync(path.join(worktree, 'photo.png'), 'existing');
      const outsideTarget = path.join(outsideDir, 'escaped.png');
      fs.symlinkSync(outsideTarget, path.join(worktree, 'photo (1).png'));

      const result = await registry.invoke('file:write-binary', [{
        sessionId: 's1',
        fileName: 'photo.png',
        contentBase64: Buffer.from('payload').toString('base64'),
      }]);

      expect(result).toMatchObject({ success: false });
      expect(fs.existsSync(outsideTarget)).toBe(false);
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('blocks symlinks escaping worktree/project in file:exists, file:read-project, file:write-project, and file:resolveAbsolutePath', async () => {
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-outside-'));
    try {
      const secretFile = path.join(outsideDir, 'secret.txt');
      fs.writeFileSync(secretFile, 'top-secret');
      fs.symlinkSync(secretFile, path.join(worktree, 'leak.txt'));
      fs.symlinkSync(outsideDir, path.join(worktree, 'escape-dir'));

      await expect(registry.invoke('file:exists', [{ sessionId: 's1', filePath: 'leak.txt' }])).resolves.toBe(false);
      await expect(registry.invoke('file:read-project', [{ projectId: 1, filePath: 'leak.txt' }])).resolves.toMatchObject({ success: false });
      await expect(registry.invoke('file:write-project', [{
        projectId: 1,
        filePath: 'escape-dir/nested/pwn.txt',
        content: 'owned',
      }])).resolves.toMatchObject({ success: false });
      expect(fs.existsSync(path.join(outsideDir, 'nested', 'pwn.txt'))).toBe(false);
      await expect(registry.invoke('file:resolveAbsolutePath', [{ sessionId: 's1', path: 'leak.txt' }])).resolves.toMatchObject({ success: false });
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('runs git:execute-project via execFile without shell interpretation', async () => {
    const marker = path.join(worktree, 'pwned-exec-project');
    await registry.invoke('git:execute-project', [{
      projectId: 1,
      args: ['status', `$(touch "${marker}")`],
    }]);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('rejects invalid repo names and avoids shell execution in git:clone-repo', async () => {
    const gitRegistry = new PaneCommandRegistry();
    const ipcMain: Partial<IpcMain> = { handle: vi.fn() };
    const worktreeManager = new WorktreeManager();
    // SAFETY: git:clone-repo and sessions:get-last-commits only read sessionManager and worktreeManager.
    const gitServices = {
      sessionManager: {
        getSession: (id: string) => ({ id, worktreePath: worktree }),
        getProjectContext: () => ({ commandRunner: new CommandRunner({ path: worktree }) }),
      },
      gitDiffManager: {},
      worktreeManager,
      claudeCodeManager: {},
      gitStatusManager: {},
    } as AppServices;
    // SAFETY: registerGitHandlers only accesses ipcMain.handle via bindChannels.
    registerGitHandlers(ipcMain as IpcMain, gitServices, gitRegistry);

    const badCountMarker = path.join(worktree, 'pwned-count');
    await expect(
      gitRegistry.invoke('sessions:get-last-commits', ['s1', `5; touch "${badCountMarker}"`]),
    ).resolves.toMatchObject({ success: false });
    expect(fs.existsSync(badCountMarker)).toBe(false);

    for (const badUrl of [
      'https://github.com/org/..',
      'https://github.com/org/.',
      'https://github.com/org/-evil',
    ]) {
      await expect(gitRegistry.invoke('git:clone-repo', [badUrl, worktree])).resolves.toMatchObject({
        success: false,
      });
    }

    // A relative name, so the folder is also a valid one on Windows.
    const maliciousDest = path.join(worktree, '$(touch pwned-clone)');
    const marker = path.join(maliciousDest, 'pwned-clone');
    fs.mkdirSync(maliciousDest, { recursive: true });
    const execFileSpy = vi.spyOn(CommandRunner.prototype, 'execFile').mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
    });
    const execAsyncSpy = vi.spyOn(CommandRunner.prototype, 'execAsync');
    try {
      const res = await gitRegistry.invoke('git:clone-repo', ['https://github.com/org/demo.git', maliciousDest]);
      expect(res).toMatchObject({ success: true });
      expect(execAsyncSpy).not.toHaveBeenCalled();
      expect(execFileSpy).toHaveBeenCalledWith(
        'git',
        ['clone', '--', 'https://github.com/org/demo.git', path.join(maliciousDest, 'demo')],
        maliciousDest,
        expect.objectContaining({ timeout: 300000 }),
      );
      expect(fs.existsSync(marker)).toBe(false);
    } finally {
      execFileSpy.mockRestore();
      execAsyncSpy.mockRestore();
    }
  });
});
