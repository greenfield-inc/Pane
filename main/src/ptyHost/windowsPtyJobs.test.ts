import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { builtCommandThread } from '../test/builtCommandThread';
import { CommandExecutor } from '../utils/commandExecutor';
import { isProcessAlive, waitForProcessesToExit } from '../utils/processTree';
import { createWindowsJob } from '../utils/windowsJobObject';
import { windowsCommandShell } from '../utils/windowsProgram';
import { installWindowsPtyJobs } from './windowsPtyJobs';

it.skipIf(process.platform === 'win32')('leaves other systems alone', () => {
  installWindowsPtyJobs();
  expect(createWindowsJob()).toBeUndefined();
});

describe.runIf(process.platform === 'win32')('Windows job lifetime', () => {
  const thread = builtCommandThread();
  afterAll(() => thread.stop());
  const cleanup: Array<() => void | Promise<void>> = [];
  afterEach(async () => { for (const stop of cleanup.splice(0).reverse()) await stop(); });

  // cmd -> node -> detached node. The last process has no console or pipes
  // tying it to the terminal, so hanging up ConPTY alone cannot end it.
  function tree() {
    const cwd = mkdtempSync(join(tmpdir(), 'pane-job-'));
    cleanup.push(() => rm(cwd, { recursive: true, force: true, maxRetries: 5 }));
    writeFileSync(join(cwd, 'tree.cjs'), `
      const child = require('node:child_process').spawn(process.execPath,
        ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' });
      require('node:fs').writeFileSync('pids', [process.ppid, process.pid, child.pid].join(' '));
      console.log('started');
      const timer = setInterval(() => {
        if (require('node:fs').existsSync('finish')) {
          child.unref();
          clearInterval(timer);
        }
      }, 50);
    `);
    const read = async () => {
      const pids = await vi.waitFor(() => {
        const ids = readFileSync(join(cwd, 'pids'), 'utf8').split(' ').map(Number);
        expect(ids).toHaveLength(3);
        expect(ids.every(isProcessAlive)).toBe(true);
        return ids;
      }, 10_000);
      cleanup.push(async () => {
        const remaining = pids.filter(isProcessAlive);
        for (const pid of remaining) {
          try { process.kill(pid); } catch { /* gone */ }
        }
        // TerminateProcess returns before Windows releases the working directory.
        await waitForProcessesToExit(remaining, 3_000);
      });
      return pids;
    };
    return { cwd, read, command: `"${process.execPath}" tree.cjs` };
  }

  it.each(['built-in', 'bundled', 'shell killed', 'host crash', 'success'])('handles a nested terminal tree (%s)', async mode => {
    const { cwd, read, command } = tree();
    // A separate PTY host lets us end it without running any JS cleanup.
    const hostFile = join(cwd, 'host.cjs');
    buildSync({
      entryPoints: [join(__dirname, 'windowsPtyJobs.ts')], bundle: true, platform: 'node', outfile: hostFile,
      footer: { js: `
        module.exports.installWindowsPtyJobs();
        process.stdin.once('data', () => {
          const terminal = require('@lydell/node-pty').spawn(process.env.SHELL_EXE,
            '/d /s /c "' + process.env.TREE + '"', { useConptyDll: ${mode !== 'built-in'} });
          terminal.onData(data => { if (data.includes('\\x1b[c')) terminal.write('\\x1b[?1;2c'); });
          terminal.onExit(() => console.log('exited'));
          process.stdin.once('data', () => { terminal.kill(); terminal.kill(); });
        });
      ` },
    });
    const host = spawn(process.execPath, [hostFile], {
      cwd, stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, NODE_PATH: join(__dirname, '../../node_modules'), SHELL_EXE: windowsCommandShell(), TREE: command },
    });
    const outer = createWindowsJob();
    cleanup.push(() => { outer?.close(); host.kill(); });
    expect(outer?.assign(host.pid)).toBe(true);
    let output = '';
    host.stdout.on('data', data => { output += data; });
    host.stdin.write('start');
    const pids = await read();
    if (mode === 'host crash') host.kill();
    else if (mode === 'shell killed') process.kill(pids[0]);
    else if (mode === 'success') writeFileSync(join(cwd, 'finish'), '');
    else host.stdin.write('close');
    expect(await waitForProcessesToExit(mode === 'success' ? pids.slice(0, 2) : pids, 5_000)).toEqual([]);
    if (mode !== 'host crash') {
      await vi.waitFor(() => expect(output).toContain('exited'), 5_000);
      expect(host.exitCode).toBeNull();
      host.stdin.end();
      await vi.waitFor(() => expect(host.exitCode).toBe(0), 5_000);
      if (mode === 'success') expect(isProcessAlive(pids[2])).toBe(true);
    }
  }, 25_000);

  it('ends the shell and detached descendants on command timeout', async () => {
    const { cwd, read, command } = tree();
    const timedOut = new CommandExecutor(thread.execute).execAsync(command, { cwd, silent: true, timeout: 3000 });
    const check = expect(timedOut).rejects.toMatchObject({ killed: true });
    const pids = await read();
    await check;
    expect(await waitForProcessesToExit(pids, 5_000)).toEqual([]);
  }, 20_000);

  it('allows a successful command to leave its detached server running', async () => {
    const { cwd, read, command } = tree();
    const result = new CommandExecutor(thread.execute).execAsync(command, { cwd, silent: true });
    const [, , server] = await read();
    writeFileSync(join(cwd, 'finish'), '');
    await result;
    expect(isProcessAlive(server)).toBe(true);
  }, 20_000);

  it('can close twice after the target already exited', async () => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await once(child, 'close');
    const job = createWindowsJob();
    expect(job?.assign(child.pid)).toBe(false);
    job?.close();
    job?.close();
  });
});
