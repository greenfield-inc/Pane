import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isolatedPane, launchIsolated, runpane } from './isolatedPane';

// docs/KEEP_RUNNING.md end to end, with stand-ins for an agent, a dev server started with & and a run script: quit and
// keep them running, open Pane again, then quit and stop them, pressing quit twice.

// Writes a rising number and its own process ID twice a second, to its file only: a program that prints
// would end by itself once nothing reads it.
const COUNTER = `const { appendFileSync } = require('node:fs');
let n = 0;
setInterval(() => { appendFileSync(process.argv[2], ++n + ' ' + process.pid + '\\n'); }, 500);
`;

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

test('agents, terminals and run scripts outlive a quit, and all stop when asked', async ({ baseURL }) => {
  test.setTimeout(120_000);
  const pane = isolatedPane('pane-keep-running');
  const repo = path.join(pane.root, 'repo');
  const counter = path.join(pane.root, 'counter.cjs');
  mkdirSync(repo);
  writeFileSync(counter, COUNTER);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['-c', 'user.email=qa@example.com', '-c', 'user.name=QA', 'commit', '-qm', 'init', '--allow-empty'], { cwd: repo });
  const output = (name: string): string => path.join(pane.root, `${name}.txt`);
  const command = (name: string): string => `node '${counter}' '${output(name)}'`;
  const programs = ['agent', 'server', 'script'];
  const latest = (): Array<{ n: number; pid: number }> => programs.map((name) => {
    let line = '';
    try { line = readFileSync(output(name), 'utf8').trim().split('\n').at(-1) ?? ''; } catch { /* not started yet */ }
    const [n, pid] = line.split(' ').map(Number);
    return { n, pid };
  });

  const { app, page } = await launchIsolated(pane, baseURL);
  // Electron can drop an evaluate's result under memory pressure; a poll asks again.
  const windowShows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
    .some(window => window.isVisible() && !window.webContents.getURL().includes('notify.html'))).catch(() => null);
  const quit = () => app.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => undefined);
  const slow = { timeout: 20_000 };
  const pids: number[] = [];
  try {
    await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    await runpane(pane, ['repos', 'add', '--path', repo, '--yes', '--json']);
    // SAFETY: `panes create --json` prints this shape, and the created Pane is its first item.
    const created = JSON.parse(await runpane(pane, ['panes', 'create', '--repo', 'repo', '--name', 'keep', '--agent', 'claude', '--tool-command', command('agent'), '--focus', '--yes', '--json'])) as { items: Array<{ paneId: string; worktreePath: string }> };
    const { paneId, worktreePath } = created.items[0];
    await runpane(pane, ['panels', 'create', '--pane', paneId, '--tool-command', `${command('server')} &`, '--title', 'Server', '--yes', '--json']);
    await page.evaluate(([id, line, cwd]) => window.electronAPI.logs.runScript(id, line, cwd), [paneId, command('script'), worktreePath]);
    await expect.poll(() => latest().every(({ n }) => n > 0), { timeout: 60_000 }).toBe(true);
    const before = latest();
    pids.push(...before.map(({ pid }) => pid));

    await page.evaluate(() => window.electronAPI.config.update({ quitBehavior: 'keep-running' }));
    await quit();
    await expect.poll(windowShows, slow).toBe(false);
    await expect.poll(() => latest().every(({ n }, i) => n >= before[i].n + 4), slow).toBe(true);
    expect(latest().map(({ pid }) => pid)).toEqual(pids);
    // Quitting this soon after launch can come before the window's first paint, which must not bring it back.
    await expect.poll(windowShows, slow).toBe(false);

    await app.evaluate(({ app: electronApp }) => electronApp.emit(process.platform === 'darwin' ? 'activate' : 'second-instance', {}, [])).catch(() => undefined);
    await expect.poll(windowShows, slow).toBe(true);

    const exit = new Promise<number | null>(resolve => app.process().once('exit', resolve));
    let log = '';
    app.process().stdout?.on('data', (chunk: Buffer) => { log += chunk.toString(); });
    await page.evaluate(() => { void window.electronAPI.window.quitAndStopAgents(); });
    // A second quit while the first one waits for agents to finish must not cut it short.
    await expect.poll(() => log, slow).toContain('sending Ctrl+C to all terminals');
    await quit();
    expect(await exit).toBe(0);
    expect(log).toContain('Graceful shutdown complete');
    await expect.poll(() => pids.filter(alive), slow).toEqual([]);
  } finally {
    // With Keep running on, closing would only hide Pane.
    await page.evaluate(() => window.electronAPI.config.update({ quitBehavior: 'stop-agents' })).catch(() => undefined);
    await app.close().catch(() => undefined);
    for (const pid of pids.filter(alive)) process.kill(pid, 'SIGKILL');
    rmSync(pane.root, { recursive: true, force: true });
  }
});
