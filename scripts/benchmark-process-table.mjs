#!/usr/bin/env node
// Cost of reading the Windows process table, before and after (Windows only):
//   node scripts/benchmark-process-table.mjs
//
// "Before" is processTree.ts at BASE, read with `git show`, which starts
// PowerShell; "after" is the working tree. Both are bundled with esbuild, so no
// build is needed. CPU counts this process and any PowerShell it starts, but not
// the Windows service that answers PowerShell's query. Takes under a minute.
import childProcess, { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

if (process.platform !== 'win32') throw new Error('This benchmark reads the Windows process table, so it runs only on Windows.');

const BASE = '8f82deebe65e7657bb58b59af4304a1593026667';
const TIMEOUT_MS = 20_000; // Pane allows 5 s, which PowerShell can exceed on a busy computer.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const utils = path.join(root, 'main/src/utils');
const require = createRequire(import.meta.url);
const koffi = createRequire(path.join(utils, 'processTree.ts'))('koffi');
const directory = mkdtempSync(path.join(os.tmpdir(), 'pane-process-table-'));
process.on('exit', () => rmSync(directory, { recursive: true, force: true }));

function bundle(name, stdin) {
  const outfile = path.join(directory, `${name}.cjs`);
  require('esbuild').buildSync({
    stdin: { contents: stdin, loader: 'ts', resolveDir: utils }, outfile, bundle: true, platform: 'node', logLevel: 'error',
    define: { __filename: JSON.stringify(path.join(utils, 'processTree.ts')) }, // Koffi resolves from here.
  });
  return outfile;
}

// Keep a handle to every program the readers start, so its CPU time can be read after it exits.
const kernel = koffi.load('kernel32.dll');
const openProcess = kernel.func('void *OpenProcess(uint32_t, int, uint32_t)');
const closeHandle = kernel.func('int CloseHandle(void *)');
const processTimes = kernel.func('int GetProcessTimes(void *, void *, void *, _Out_ int64_t *, _Out_ int64_t *)');
let started = [];
const execFileAsync = promisify(childProcess.execFile);
const watched = (...args) => childProcess.execFile(...args);
watched[promisify.custom] = (...args) => {
  const running = execFileAsync(...args);
  started.push(openProcess(0x1000, 0, running.child.pid));
  return running;
};
function startedCpuMs() {
  let total = 0;
  for (const handle of started) {
    const created = Buffer.alloc(8), exited = Buffer.alloc(8), system = [0], user = [0];
    if (!processTimes(handle, created, exited, system, user)) throw new Error('Could not read the CPU time of a started program');
    total += (Number(system[0]) + Number(user[0])) / 10_000;
    closeHandle(handle);
  }
  started = [];
  return total;
}

const { windowsProgramToStart } = require(bundle('program', "export { windowsProgramToStart } from './windowsProgram';"));
const git = windowsProgramToStart('git', { cwd: root });
const before = bundle('before', execFileSync(git, ['show', `${BASE}:main/src/utils/processTree.ts`], { cwd: root, encoding: 'utf8' }));
const after = bundle('after', "export * from './processTree';");
const original = childProcess.execFile;
childProcess.execFile = watched;
const readers = { before: require(before), after: require(after) };
childProcess.execFile = original;

/** Longest time this thread could not run other work during `task`. */
async function longestBlock(task) {
  let done = false, longest = 0, last = performance.now();
  const tick = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    if (!done) setImmediate(tick);
  };
  setImmediate(tick);
  await task();
  done = true;
  tick();
  return longest;
}

const quantile = (values, q) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))];
const summary = (values) => `p50 ${quantile(values, 0.5).toFixed(1).padStart(7)}  p95 ${quantile(values, 0.95).toFixed(1).padStart(7)}  max ${Math.max(...values).toFixed(1).padStart(7)}`;

// A shell with one program under it, as the check before closing a terminal tab sees it.
const shell = spawn(process.env.ComSpec, ['/d', '/s', '/c', `""${process.execPath}" -e "console.log(process.pid);setInterval(()=>{},1000)""`],
  { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, windowsVerbatimArguments: true });
const [output] = await once(shell.stdout, 'data');
const program = Number(output);

try {
  // One read each to load everything; the first native read also loads Koffi.
  const first = await longestBlock(() => readers.after.readProcessTable(TIMEOUT_MS));
  await readers.before.readProcessTable(TIMEOUT_MS);
  startedCpuMs();
  const results = { before: { time: [], cpu: [], block: [], close: [] }, after: { time: [], cpu: [], block: [], close: [] } };
  const idle = [];
  let rows = 0;
  // Alternate, so both meet the same load. A fast read is repeated for a steadier number.
  for (let round = 0; round < 4; round++) {
    for (const [name, repeats] of [['before', 1], ['after', 15]]) {
      const { readProcessTable, listProgramsUnderShell } = readers[name];
      const result = results[name];
      for (let repeat = 0; repeat < repeats; repeat++) {
        const cpu = process.cpuUsage();
        const start = performance.now();
        rows = (await readProcessTable(TIMEOUT_MS)).length;
        result.time.push(performance.now() - start);
        const own = process.cpuUsage(cpu);
        result.cpu.push((own.user + own.system) / 1000 + startedCpuMs());
        if (rows === 0) throw new Error(`The ${name} read failed`);

        result.block.push(await longestBlock(() => readProcessTable(TIMEOUT_MS)));

        // The same thread with nothing to do: what other programs on this computer cost it.
        if (name === 'after') idle.push(await longestBlock(() => new Promise((resolve) => setTimeout(resolve, result.time.at(-1)))));

        const closeStart = performance.now();
        const programs = await listProgramsUnderShell(shell.pid, TIMEOUT_MS);
        result.close.push(performance.now() - closeStart);
        if (programs.join() !== String(program)) throw new Error(`The ${name} close check found [${programs}], not [${program}]`);
        startedCpuMs();
      }
    }
  }
  console.log(`${rows} processes, Node ${process.version}, milliseconds`);
  for (const [label, key] of [['Read the table', 'time'], ['CPU per read', 'cpu'], ['Longest main-thread block per read', 'block'], ['Close check, table read', 'close']]) {
    console.log(`\n${label}`);
    for (const name of ['before', 'after']) console.log(`  ${name.padEnd(6)} ${summary(results[name][key])}  (${results[name][key].length} samples)`);
  }
  console.log(`\nLongest block with no read running\n  idle   ${summary(idle)}  (${idle.length} samples)`);
  console.log(`\nFirst native read, which loads Koffi: longest block ${first.toFixed(1)}`);
} finally {
  process.kill(program);
  shell.kill();
}
