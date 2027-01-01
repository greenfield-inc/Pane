#!/usr/bin/env node
// How long starting git commands holds Electron's main thread on Windows, before (each program is
// started on the main thread) and after (on the command thread). Same executor, same commands.
//
//   pnpm build:main && node scripts/benchmark-command-spawn.mjs [--repo dir]
//
// Runs real Electron without a window, with its own PANE_DIR, HOME and Electron profile in a
// temporary folder. The two ways take turns, so machine load hits both.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const built = path.join(root, 'main', 'dist', 'main', 'src', 'utils');

if (process.versions.electron) measure().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
else launch();

function launch() {
  const { values: args } = parseArgs({ options: { repo: { type: 'string', default: root } } });
  if (process.platform !== 'win32') throw new Error('Commands start on the main thread on this system, before and after.');
  if (!fs.existsSync(path.join(built, 'commandThread.js'))) throw new Error('Run `pnpm build:main` first.');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-command-spawn-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(PANE_|RUNPANE_|ELECTRON_RUN_AS_NODE$)/.test(key)));
  Object.assign(env, {
    PANE_DIR: path.join(home, 'pane'),
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    PANE_TEST_NO_ACTIVATE: '1',
    PANE_DISABLE_OS_INTEGRATION: '1',
    BENCH_REPO: path.resolve(args.repo),
  });
  for (const dir of [env.PANE_DIR, env.APPDATA, env.LOCALAPPDATA]) fs.mkdirSync(dir, { recursive: true });
  spawn(require('electron'), [fileURLToPath(import.meta.url), `--user-data-dir=${path.join(home, 'electron')}`], { env, stdio: 'inherit' })
    .on('exit', (code) => {
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
      process.exitCode = code ?? 1;
    });
}

async function measure() {
  await require('electron').app.whenReady();
  const { CommandExecutor } = require(path.join(built, 'commandExecutor.js'));
  const { createCommandThread } = require(path.join(built, 'commandThread.js'));
  const cwd = process.env.BENCH_REPO;
  const large = path.join(process.env.HOME, 'large.txt');
  fs.writeFileSync(large, 'a line of output from a command\n'.repeat(1_600_000));

  const git = (executor) => executor.execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, silent: true, windowsHide: true });
  const ways = [['before', createCommandThread(() => undefined)], ['after', createCommandThread()]].map(([name, start]) => {
    const way = { name, held: [] };
    way.executor = new CommandExecutor((...command) => {
      const from = performance.now();
      try { return start(...command); } finally { way.held.push(performance.now() - from); }
    });
    return way;
  });
  const scratch = { cwd: process.env.HOME, silent: true, windowsHide: true };
  const setup = ways[0].executor;
  await setup.execFileAsync('git', ['init', '--quiet'], scratch);
  const blob = (await setup.execFileAsync('git', ['hash-object', '-w', '--no-filters', large], scratch)).stdout.trim();
  const print = (executor) => executor.execFileAsync('git', ['cat-file', 'blob', blob], scratch);

  const firsts = [];
  for (const { name, executor } of ways) {
    const from = performance.now();
    await git(executor);
    firsts.push(`${name} ${(performance.now() - from).toFixed(1)}`);
  }
  console.log(`First command, ms: ${firsts.join(', ')}`);

  const at = (values, share) => values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))].toFixed(2).padStart(8);
  console.log('                                 main thread held per start | longest hold per round |  all done after');
  console.log('milliseconds                          p50      p95      max |      p50      p95      |      p50      p95');
  for (const [label, command, together, rounds] of [['git, one at a time', git, 1, 50], ['git, ten at once', git, 10, 16], ['51 MB of output', print, 1, 6]]) {
    const results = ways.map(() => ({ longest: [], done: [] }));
    for (const way of ways) way.held.length = 0;
    for (let round = 0; round < rounds; round++) {
      for (const index of round % 2 ? [1, 0] : [0, 1]) {
        // Turns of the event loop, back to back: a gap is time the main thread was held.
        // Timers cannot show it, because Windows rounds them to 15.6 ms here.
        let last = performance.now();
        let longest = 0;
        let watching = true;
        const watch = () => {
          const now = performance.now();
          longest = Math.max(longest, now - last);
          last = now;
          if (watching) setImmediate(watch);
        };
        setImmediate(watch);
        const from = performance.now();
        await Promise.all(Array.from({ length: together }, () => command(ways[index].executor)));
        results[index].done.push(performance.now() - from);
        await new Promise((resolve) => { setTimeout(resolve, 5); });
        watching = false;
        results[index].longest.push(longest);
      }
    }
    ways.forEach(({ name, held }, index) => {
      const { longest, done } = results[index];
      console.log(`${label.padEnd(20)}${name.padEnd(12)}${at(held, 0.5)} ${at(held, 0.95)} ${at(held, 1)} | ${at(longest, 0.5)} ${at(longest, 0.95)}      | ${at(done, 0.5)} ${at(done, 0.95)}`);
    });
  }
}
