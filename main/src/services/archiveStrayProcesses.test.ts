import { spawn, type ChildProcess } from 'child_process';
import { once } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { archiveStrayRoots, findStrayProcesses, parseWindowsSnapshot, stopStrayProcesses, type StrayProcessSnapshotRow } from './archiveStrayProcesses';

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
  return { pid: syntheticPid, parentPid: 1, started: 'Mon Nov 16 09:00:00 2026', command, cwd };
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
  it('finds a process by cwd and a command-line path, but not a sibling folder or Pane itself', async () => {
    const { root, sibling } = fixture();
    const inWorktree = await start(['-e', 'setInterval(() => {}, 60000)'], root);
    const inSibling = await start(['-e', 'setInterval(() => {}, 60000)'], sibling);
    const byCommand = await start(['-e', 'setInterval(() => {}, 60000)', root], os.tmpdir());

    const found = await findStrayProcesses([root]);
    const pids = found.map(process => process.pid);

    expect(pids).toContain(inWorktree.pid);
    expect(pids).toContain(byCommand.pid);
    expect(pids).not.toContain(inSibling.pid);
    expect(pids).not.toContain(process.pid);
    expect(found.find(process => process.pid === inWorktree.pid)?.matchedBy).toBe('cwd');
    expect(found.find(process => process.pid === byCommand.pid)?.matchedBy).toBe('command');

    const own = await findStrayProcesses([process.cwd()]);
    expect(own.map(process => process.pid)).not.toContain(process.pid);
  });

  it('stops the matching process tree and leaves the sibling running', async () => {
    const { root, sibling } = fixture();
    const child = await start(['-e', 'setInterval(() => {}, 60000)'], root);
    const siblingChild = await start(['-e', 'setInterval(() => {}, 60000)'], sibling);
    const exited = once(child, 'exit');

    const stopped = await stopStrayProcesses([root]);

    expect(stopped.map(process => process.pid)).toContain(child.pid);
    await exited;
    expect(siblingChild.exitCode).toBeNull();
    expect(siblingChild.signalCode).toBeNull();
  });

  it('honors explicit exclusions for Pane helper processes', async () => {
    const { root } = fixture();
    const child = await start(['-e', 'setInterval(() => {}, 60000)'], root);

    const found = await findStrayProcesses([root], { excludePids: [child.pid!] });

    expect(found.map(process => process.pid)).not.toContain(child.pid);
  });

  it('does not match sibling folders with spaces, punctuation, or parent escapes in command paths', async () => {
    const { root } = fixture();
    const separator = process.platform === 'win32' ? '\\' : '/';
    const rows = [
      snapshotRow(`node "${root} 2${separator}server.js"`),
      snapshotRow(`node "${root},old${separator}server.js"`),
      snapshotRow(`node "${root}:old${separator}server.js"`),
      snapshotRow(`node "${root}${separator}..${separator}other${separator}server.js"`),
      snapshotRow(`node "${root}${separator}src${separator}server.js"`),
      snapshotRow(`node --config=${root}${separator}pane.json`),
    ];

    const pids = await matchingPids([root], rows, process.platform);

    expect(pids).toEqual([rows[4].pid, rows[5].pid]);
  });

  it('treats a backslash as a plain character in POSIX command paths', async () => {
    const root = '/tmp/pane-stray-root';
    const rows = [
      snapshotRow(`node "${root}/server.js"`),
      snapshotRow(`node "${root}\\..\\other\\server.js"`),
    ];

    const pids = await matchingPids([root], rows, 'linux');

    expect(pids).toEqual([rows[0].pid]);
  });

  it('keeps an unquoted POSIX ps backslash literal', async () => {
    const root = '/tmp/pane-stray-root';
    const rows = [snapshotRow(String.raw`node ${root}\/other/server.js`)];

    await expect(matchingPids([root], rows, 'linux')).resolves.toEqual([]);
  });

  it('uses exact Linux argv boundaries instead of flattened ps text', async () => {
    const rows = [
      {
        ...snapshotRow('node /tmp/worktree 2/server.js'),
        args: ['node', '/tmp/worktree 2/server.js'],
      },
      {
        ...snapshotRow('node /tmp/work tree/server.js'),
        args: ['node', '/tmp/work tree/server.js'],
      },
      {
        ...snapshotRow(String.raw`node /tmp/pane-stray-root\/other/server.js`),
        args: ['node', String.raw`/tmp/pane-stray-root\/other/server.js`],
      },
    ];

    await expect(matchingPids(['/tmp/worktree'], [rows[0]], 'linux')).resolves.toEqual([]);
    await expect(matchingPids(['/tmp/work tree'], [rows[1]], 'linux')).resolves.toEqual([rows[1].pid]);
    await expect(matchingPids(['/tmp/pane-stray-root'], [rows[2]], 'linux')).resolves.toEqual([]);
  });

  it('handles unquoted flattened ps paths with spaces and literal backslashes', async () => {
    const rows = [
      snapshotRow('node /tmp/worktree 2/server.js'),
      snapshotRow('node /tmp/work tree/server.js'),
      snapshotRow(String.raw`node /tmp/pane-stray-root\/other/server.js`),
    ];

    await expect(matchingPids(['/tmp/worktree'], [rows[0]], 'linux')).resolves.toEqual([]);
    await expect(matchingPids(['/tmp/work tree'], [rows[1]], 'linux')).resolves.toEqual([rows[1].pid]);
    await expect(matchingPids(['/tmp/pane-stray-root'], [rows[2]], 'linux')).resolves.toEqual([]);
  });

  it('matches paths inside quoted compound shell commands', async () => {
    const posix = snapshotRow('sh -c "cd /tmp/root && node server.js"');
    const cmd = snapshotRow('cmd /c "cd /d C:\\work\\tree && node server.js"');
    const powershell = snapshotRow('powershell -Command "Set-Location C:\\work\\tree; node server.js"');

    await expect(matchingPids(['/tmp/root'], [posix], 'linux')).resolves.toEqual([posix.pid]);
    await expect(matchingPids(['C:\\work\\tree'], [cmd], 'win32')).resolves.toEqual([cmd.pid]);
    await expect(matchingPids(['C:\\work\\tree'], [powershell], 'win32')).resolves.toEqual([powershell.pid]);
  });

  it('keeps plain quoted paths whole during shell command handling', async () => {
    const posix = snapshotRow('node "/tmp/worktree 2/server.js"');
    const windows = snapshotRow('node "C:\\work\\tree 2\\server.js"');

    await expect(matchingPids(['/tmp/worktree'], [posix], 'linux')).resolves.toEqual([]);
    await expect(matchingPids(['C:\\work\\tree'], [windows], 'win32')).resolves.toEqual([]);
  });

  it.skipIf(process.platform !== 'linux')('reads exact argv boundaries from /proc', async () => {
    const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pane-stray-argv-')));
    roots.push(parent);
    const root = path.join(parent, 'work  tree');
    const sibling = `${root} 2`;
    fs.mkdirSync(root);
    fs.mkdirSync(sibling);
    const inRoot = await start(['-e', 'setInterval(() => {}, 60000)', path.join(root, 'server.js')], os.tmpdir());
    const inSibling = await start(['-e', 'setInterval(() => {}, 60000)', path.join(sibling, 'server.js')], os.tmpdir());

    const pids = (await findStrayProcesses([root])).map(process => process.pid);

    expect(pids).toContain(inRoot.pid);
    expect(pids).not.toContain(inSibling.pid);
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

  it('parses both normal and constrained-language Windows snapshot rows', () => {
    const cwd = 'C:/work/tree';
    const command = 'node "C:/work/tree/server.js"';
    const base64Row = [
      '101',
      '2',
      '133000000000000000',
      Buffer.from(cwd).toString('base64'),
      Buffer.from(command).toString('base64'),
    ].join('\t');
    const plainRow = ['PANE1', '202', '3', '133000000000000000', cwd, 'node C:/work/tree/server.js'].join('\t');

    expect(parseWindowsSnapshot(`${base64Row}\r\n${plainRow}\r\n`)).toEqual([
      { pid: 101, parentPid: 2, started: '133000000000000000', command, cwd },
      { pid: 202, parentPid: 3, started: '133000000000000000', command: 'node C:/work/tree/server.js', cwd },
    ]);
  });

  it.skipIf(process.platform !== 'win32')('matches and stops a process whose cwd is a junction to the worktree', async () => {
    const { root } = fixture();
    const junction = path.join(path.dirname(root), 'worktree-junction');
    fs.symlinkSync(root, junction, 'junction');
    const child = await start(['-e', 'setInterval(() => {}, 60000)'], junction);
    const exited = once(child, 'exit');

    const found = await findStrayProcesses([root]);
    expect(found.map(process => process.pid)).toContain(child.pid);

    const stopped = await stopStrayProcesses([root]);
    expect(stopped.map(process => process.pid)).toContain(child.pid);
    await exited;
  });
});