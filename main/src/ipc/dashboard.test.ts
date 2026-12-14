import fs from 'fs';
import { execFileSync } from 'child_process';
import os from 'os';
import path from 'path';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { CommandRunner } from '../utils/commandRunner';
import { PathResolver } from '../utils/pathResolver';
import type { AppServices } from './types';
import { registerDashboardHandlers } from './dashboard';

const directories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

it('reports main and remote counts after one completed fetch per remote', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-dashboard-'));
  directories.push(directory);
  fs.mkdirSync(path.join(directory, '.git'));
  const project = { id: 1, name: 'Repo', path: directory };
  const runner = new CommandRunner(project);
  const context = { commandRunner: runner, pathResolver: new PathResolver(project) };
  let releaseFetch = () => {};
  const fetchGate = new Promise<void>(resolve => { releaseFetch = resolve; });
  let fetched = false;
  const commands: string[] = [];
  vi.spyOn(runner, 'execFile').mockImplementation(async (file, args) => {
    const command = [file, ...args].join(' ');
    commands.push(command);
    if (command.startsWith('git fetch ')) { await fetchGate; fetched = true; }
    const stdout = command === 'git remote -v'
      ? 'origin\t/tmp/local-origin (fetch)\n'
      : command.startsWith('git rev-list ') ? (fetched ? '0\t2' : '0\t0') : '';
    return { stdout, stderr: '', exitCode: 0 };
  });
  // SAFETY: Registration and this request use only these public service methods.
  const services = {
    databaseService: { getProject: () => project, getAllSessions: () => [] },
    sessionManager: { getProjectContextByProjectId: () => context },
    worktreeManager: { getProjectMainBranch: async () => 'main' },
  } as AppServices;
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>();
  const handle: IpcMain['handle'] = (channel, listener) => { handlers.set(channel, listener); };
  // SAFETY: The registrar only uses IpcMain.handle; no Electron runtime is launched.
  registerDashboardHandlers({ handle } as IpcMain, services);
  const handler = handlers.get('dashboard:get-project-status-progressive');
  if (!handler) throw new Error('Dashboard command was not registered');
  // SAFETY: This command only publishes progressive updates through sender.send.
  const event = { sender: { send: vi.fn() } } as IpcMainInvokeEvent;
  const response = handler(event, 1);
  await vi.waitFor(() => expect(commands).toContain('git fetch origin'));
  releaseFetch();
  const result = decodeBoundary(await response, boundary.object({
    success: boundary.literal(true),
    data: boundary.object({
      mainBranchStatus: boundary.object({ status: boundary.string, behindCount: boundary.optional(boundary.number) }),
      remotes: boundary.array(boundary.object({ name: boundary.string, behindCount: boundary.number })),
    }),
  }));
  expect(result.data.mainBranchStatus).toEqual({ status: 'behind', behindCount: 2 });
  expect(result.data.remotes).toEqual([{ name: 'origin', behindCount: 2 }]);
  expect(commands.filter(command => command === 'git fetch origin')).toHaveLength(1);
});

it('passes branch and remote names with shell syntax to git and gh as literal arguments', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-dashboard-'));
  directories.push(directory);
  // Each runs commands when pasted into a shell line: `;` and `$( )` in sh, `&` and `,` in cmd.exe.
  // All are valid ref and remote names on every file system.
  const rootBranch = 'main;touch${IFS}root-ran&mkdir,root-amp;$(touch${IFS}root-sub)';
  const branch = 'feat;touch${IFS}semicolon-ran&mkdir,amp-ran;$(touch${IFS}substitution-ran)';
  const remote = 'o;touch${IFS}remote-ran&mkdir,remote-amp;$(touch${IFS}remote-sub)';
  const repo = path.join(directory, 'repo');
  const worktree = path.join(directory, 'worktree');
  fs.mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', rootBranch);
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  const rootCommit = git('rev-parse', 'HEAD');
  git('remote', 'add', 'origin', repo);
  git('remote', 'add', remote, repo);
  git('worktree', 'add', '-q', '-b', branch, worktree);
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'work'], { cwd: worktree });
  const project = { id: 1, name: 'Repo', path: repo };
  const runner = new CommandRunner(project);
  const context = { commandRunner: runner, pathResolver: new PathResolver(project) };
  const realExecFile = runner.execFile.bind(runner);
  const ghArgs: string[][] = [];
  vi.spyOn(runner, 'execFile').mockImplementation(async (file, args, cwd, options) => {
    if (file !== 'gh') return realExecFile(file, args, cwd, options);
    ghArgs.push([...args]);
    return { stdout: '', stderr: '', exitCode: 0 };
  });
  const session = { id: 's1', name: 'Work', worktree_path: worktree, base_branch: rootBranch, archived: false };
  // SAFETY: Registration and this request use only these public service methods.
  const services = {
    databaseService: { getProject: () => project, getAllSessions: () => [session] },
    sessionManager: { getProjectContextByProjectId: () => context, getProjectContext: () => context },
    worktreeManager: { getProjectMainBranch: async () => rootBranch },
  } as AppServices;
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>();
  const handle: IpcMain['handle'] = (channel, listener) => { handlers.set(channel, listener); };
  // SAFETY: The registrar only uses IpcMain.handle; no Electron runtime is launched.
  registerDashboardHandlers({ handle } as IpcMain, services);
  const handler = handlers.get('dashboard:get-project-status-progressive');
  if (!handler) throw new Error('Dashboard command was not registered');
  // SAFETY: This command only publishes progressive updates through sender.send.
  const event = { sender: { send: vi.fn() } } as IpcMainInvokeEvent;

  const result = decodeBoundary(await handler(event, 1), boundary.object({
    success: boundary.literal(true),
    data: boundary.object({
      mainBranchStatus: boundary.object({ status: boundary.string }),
      remotes: boundary.array(boundary.object({ name: boundary.string, status: boundary.string })),
      sessionBranches: boundary.array(boundary.object({
        branchName: boundary.string, baseCommit: boundary.string, commitsAhead: boundary.number,
      })),
    }),
  }));

  expect(result.data.mainBranchStatus).toEqual({ status: 'up-to-date' });
  expect(result.data.remotes.map(({ name, status }) => ({ name, status })).sort((a, b) => a.name.localeCompare(b.name)))
    .toEqual([{ name: remote, status: 'up-to-date' }, { name: 'origin', status: 'up-to-date' }].sort((a, b) => a.name.localeCompare(b.name)));
  expect(result.data.sessionBranches).toEqual([{ branchName: branch, baseCommit: rootCommit, commitsAhead: 1 }]);
  expect(ghArgs.map(args => args.slice(0, 4))).toEqual([['pr', 'list', '--head', branch]]);
  expect(fs.readdirSync(directory).sort()).toEqual(['repo', 'worktree']);
  expect(fs.readdirSync(repo)).toEqual(['.git']);
  expect(fs.readdirSync(worktree)).toEqual(['.git']);
});
