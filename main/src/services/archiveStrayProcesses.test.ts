import { spawn, type ChildProcess } from 'child_process';
import { once } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { findStrayProcesses, stopStrayProcesses } from './archiveStrayProcesses';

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
});