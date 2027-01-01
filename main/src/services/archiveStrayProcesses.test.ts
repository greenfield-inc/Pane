import { spawn, type ChildProcess } from 'child_process';
import { once } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { archiveStrayRoots, findStrayProcesses, parseWindowsSnapshot, type StrayProcessSnapshotRow } from './archiveStrayProcesses';

const children = new Set<ChildProcess>();
const roots: string[] = [];

async function start(args: string[], cwd: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, args, { cwd, stdio: 'ignore', windowsHide: true });
  children.add(child);
  child.once('exit', () => children.delete(child));
  await once(child, 'spawn');
  return child;
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

afterEach(async () => {
  await Promise.all([...children].map(stop));
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pane-stray-')));
  roots.push(parent);
  const root = path.join(parent, 'worktree');
  const sibling = `${root}-2`;
  fs.mkdirSync(root);
  fs.mkdirSync(sibling);
  return { root, sibling };
}

let syntheticPid = 900_000;
function snapshotRow(command: string, cwd?: string): StrayProcessSnapshotRow {
  syntheticPid += 1;
  return { pid: syntheticPid, parentPid: 1, command, cwd };
}

async function matchingPids(
  roots: string[],
  rows: StrayProcessSnapshotRow[],
  platform: NodeJS.Platform,
): Promise<number[]> {
  const found = await findStrayProcesses(roots, { platform, snapshot: Promise.resolve(rows) });
  return found.map(process => process.pid);
}

describe('archive stray processes', { timeout: 120_000 }, () => {
  it('finds a process working in the folder, but not one that only names it, one in a sibling folder or Pane itself', async () => {
    const { root, sibling } = fixture();
    const inWorktree = await start(['-e', 'setInterval(() => {}, 60000)'], root);
    const inSibling = await start(['-e', 'setInterval(() => {}, 60000)'], sibling);
    const byCommand = await start(['-e', 'setInterval(() => {}, 60000)', root], os.tmpdir());

    const found = await findStrayProcesses([root]);
    const pids = found.map(process => process.pid);

    expect(found.find(process => process.pid === inWorktree.pid)).toEqual({ pid: inWorktree.pid, command: expect.stringContaining('setInterval'), cwd: root });
    expect(pids).not.toContain(byCommand.pid);
    expect(pids).not.toContain(inSibling.pid);
    expect(pids).not.toContain(process.pid);

    const own = await findStrayProcesses([process.cwd()]);
    expect(own.map(process => process.pid)).not.toContain(process.pid);
  });

  it('ignores WSL POSIX roots on a Windows host', async () => {
    const rows = [
      snapshotRow('node C:\\home\\user\\repo\\server.js', 'C:\\home\\user\\repo\\src'),
    ];

    await expect(matchingPids(['/home/user/repo'], rows, 'win32')).resolves.toEqual([]);
    await expect(matchingPids(['C:\\home\\user\\repo'], rows, 'win32')).resolves.toEqual([rows[0].pid]);
  });

  it('leaves a WSL worktree path out of Windows host scanning roots', () => {
    const roots = archiveStrayRoots('pane-wsl', '/home/user/repo', 'win32');

    if (process.platform === 'win32') expect(roots.length).toBeGreaterThan(0);
    expect(roots.some(root => root.includes('/home/user/repo'))).toBe(false);
  });

  it('matches macOS cwd paths case-insensitively', async () => {
    const rows = [snapshotRow('node server.js', '/users/test/worktree/src')];

    await expect(matchingPids(['/Users/Test/Worktree'], rows, 'darwin')).resolves.toEqual([rows[0].pid]);
  });

  it('reads Windows snapshot rows, without the backslash Windows ends a working directory with', () => {
    const encode = (value: string) => Buffer.from(value).toString('base64');
    const row = ['101', '2', encode('C:\\work\\tree\\'), encode('node "C:/work/tree/server.js"')].join('\t');
    const unreadable = ['202', '3', '', ''].join('\t');

    expect(parseWindowsSnapshot(`${row}\r\n${unreadable}\r\n`)).toEqual([
      { pid: 101, parentPid: 2, command: 'node "C:/work/tree/server.js"', cwd: 'C:\\work\\tree' },
      { pid: 202, parentPid: 3, command: '', cwd: undefined },
    ]);
  });

  it.skipIf(process.platform !== 'win32')('finds a process whose cwd is a junction to the worktree', async () => {
    const { root } = fixture();
    const junction = path.join(path.dirname(root), 'worktree-junction');
    fs.symlinkSync(root, junction, 'junction');
    const child = await start(['-e', 'setInterval(() => {}, 60000)'], junction);
    const found = await findStrayProcesses([root]);
    expect(found.map(process => process.pid)).toContain(child.pid);
  });
});