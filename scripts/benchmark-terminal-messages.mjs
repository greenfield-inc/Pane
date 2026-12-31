#!/usr/bin/env node
// Time main spends routing one message from the terminal host, before and after.
//   node scripts/benchmark-terminal-messages.mjs
//
// "Before" is ptyHostSupervisor.ts at BASE, read with `git show`; "after" is the
// working tree. Both are bundled in memory with esbuild, so no build is needed.
// Each runs the real supervisor on a stand-in for Electron's ports, and is timed
// from the port's message event until the terminal's listener has run. What Pane's
// own listeners then do with the text is not included. Exits non-zero if the two
// treat any of 200,000 seeded random frames, valid or corrupted, differently.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const BASE = '8f82deebe65e7657bb58b59af4304a1593026667';
const FILE = 'main/src/ptyHost/ptyHostSupervisor.ts';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const esbuild = require(path.join(root, 'node_modules/esbuild'));

class Port extends EventEmitter {
  posted = [];
  start() {}
  close() {}
  postMessage(frame) { this.posted.push(frame); }
}
const electron = {
  MessageChannelMain: class { port1 = new Port(); port2 = new Port(); },
  utilityProcess: { fork: () => Object.assign(new EventEmitter(), { pid: 1, kill() {}, postMessage() {} }) },
};

function load(source, file) {
  const { outputFiles } = esbuild.buildSync({
    stdin: { contents: source, loader: 'ts', resolveDir: path.join(root, path.dirname(file)) },
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'], write: false,
  });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', outputFiles[0].text)(
    module, module.exports, (name) => (name === 'electron' ? electron : require(name)), root);
  return module.exports;
}
const readWorkingTree = (file) => readFileSync(path.join(root, file), 'utf8');

const PROGRAM = 'main/src/utils/windowsProgram.ts';
const git = load(readWorkingTree(PROGRAM), PROGRAM).windowsProgramToStart('git', { cwd: root });
const baseSource = execFileSync(git, ['show', `${BASE}:${FILE}`], { cwd: root, encoding: 'utf8' });

const realLog = console.log;
let logged = [];
console.log = (...args) => logged.push(args);

/** A running supervisor with one window, and everything it did with the last frame. */
async function start(source) {
  const { PtyHostSupervisor, PtyHandle } = load(source, FILE);
  const supervisor = new PtyHostSupervisor();
  const started = supervisor.start();
  const { proc, rpcPort } = supervisor.phase;
  proc.emit('message', { type: 'host-ready' });
  await started;
  supervisor.attachWindow({ id: 1, once() {}, postMessage() {} });
  const windowPort = supervisor.windowPorts.get(1).mainPort;

  let events = [];
  supervisor.on('renderer-ack', (...args) => events.push(['ack', ...args]));
  const { dispatcher } = supervisor;
  const handleResponse = dispatcher.handleResponse.bind(dispatcher);
  const openTerminal = (id) => {
    const handle = new PtyHandle(id, 1, supervisor);
    handle.onData((data) => events.push(['data', id, data]));
    handle.onExit((...args) => events.push(['exit', id, ...args]));
    supervisor.liveHandles.set(id, handle);
  };
  return {
    supervisor, rpcPort, openTerminal,
    observe(port, frame) {
      events = [];
      logged = [];
      rpcPort.posted = [];
      windowPort.posted = [];
      dispatcher.handleResponse = (response) => { events.push(['response', response]); handleResponse(response); };
      for (const id of ['a', 'b']) if (!supervisor.liveHandles.has(id)) openTerminal(id);
      const pongTimer = setTimeout(() => {}, 0);
      supervisor.phase.pongTimer = pongTimer;
      (port === 'host' ? rpcPort : windowPort).emit('message', { data: frame });
      const ponged = supervisor.phase.pongTimer === null;
      clearTimeout(pongTimer);
      supervisor.phase.pongTimer = null;
      dispatcher.rejectAll(new Error('dropped'));
      return { events, logged, ponged, toHost: rpcPort.posted, toWindow: windowPort.posted, live: supervisor.getLiveHandleIds() };
    },
  };
}
const before = await start(baseSource);
const after = await start(readWorkingTree(FILE));

let seed = 20261230;
function random(limit) { // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) % limit;
}
const pick = (values) => values[random(values.length)];
const VALID = [
  { type: 'data', ptyId: 'a', data: 'text' },
  { type: 'data', ptyId: 'gone', data: '' },
  { type: 'exit', ptyId: 'b', exitCode: 0, signal: null },
  { type: 'exit', ptyId: 'a', exitCode: null, signal: 11 },
  { type: 'heartbeat-pong' },
  { id: 1, ok: true },
  { id: 2, ok: true, result: { ptyId: 'a', pid: 5, bundledConpty: true } },
  { id: 3, ok: false, error: { code: 'ENOENT', message: 'missing' } },
  { type: 'ack', ptyId: 'a', bytes: 5 },
  { type: 'write', ptyId: 'a', data: 'ls' },
];
const VALUES = ['data', 'exit', 'heartbeat-pong', 'ack', 'write', 'a', '', 0, 1.5, NaN, true, false, null, undefined, [], {}, { ptyId: 'a', pid: 1 }, 5n, new Date(0), new Map()];
const KEYS = ['type', 'ptyId', 'data', 'exitCode', 'signal', 'id', 'ok', 'result', 'error', 'bytes', 'extra'];
function randomFrame() {
  if (random(50) === 0) return pick(VALUES);
  const frame = { ...pick(VALID) };
  if (random(3) === 0) Object.assign(frame, pick(VALID)); // Two shapes in one frame.
  for (let changes = random(4); changes > 0; changes--) {
    if (random(2)) delete frame[pick(Object.keys(frame).concat('type'))];
    else frame[pick(KEYS)] = pick(VALUES);
  }
  return frame;
}
const FRAMES = 200_000;
const outcomes = {};
for (let i = 0; i < FRAMES; i++) {
  const frame = randomFrame();
  const port = random(4) ? 'host' : 'window';
  const expected = before.observe(port, frame);
  assert.deepStrictEqual(after.observe(port, frame), expected, `frame ${i} from the ${port} is treated differently`);
  const outcome = `${port} ${expected.ponged ? 'pong' : expected.events[0]?.[0] ?? expected.logged[0]?.[0] ?? (expected.toHost.length ? 'write' : 'dropped silently')}`;
  outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
}

/** Median microseconds per message, the two versions taking turns. */
function compare(name, frame) {
  const sides = [before, after].map(({ supervisor, rpcPort, openTerminal }) => {
    openTerminal('quiet');
    let characters = 0;
    const handle = supervisor.getHandle('quiet');
    handle.dataListeners.clear();
    handle.onData((data) => { characters += data.length; });
    delete supervisor.dispatcher.handleResponse;
    return { rpcPort, times: [] };
  });
  const MESSAGES = 1000;
  for (let sample = 0; sample < 12; sample++) {
    for (const { rpcPort, times } of sides) {
      const started = performance.now();
      for (let i = 0; i < MESSAGES; i++) rpcPort.emit('message', { data: frame });
      if (sample > 0) times.push(((performance.now() - started) / MESSAGES) * 1000); // The first sample warms up.
    }
  }
  const [beforeUs, afterUs] = sides.map(({ times }) => times.sort((a, b) => a - b)[times.length >> 1]);
  return { message: name, 'before us': beforeUs.toFixed(2), 'after us': afterUs.toFixed(2), speedup: `${(beforeUs / afterUs).toFixed(1)}x` };
}
// Sizes recorded from a Windows pseudoterminal: words printed one at a time (p50 7),
// 20,000 short lines (p50 41, 19,670 messages), git log --stat (p50 67, largest 2,172).
const rows = [7, 41, 67, 2172].map((size) => compare(`output, ${size} characters`, { type: 'data', ptyId: 'quiet', data: 'x'.repeat(size) }));
rows.push(
  compare('response to a write', { id: 1, ok: true }),
  compare('response to a spawn', { id: 1, ok: true, result: { ptyId: 'quiet', pid: 5, bundledConpty: true } }),
  compare('heartbeat pong', { type: 'heartbeat-pong' }),
);
before.supervisor.stop();
after.supervisor.stop();

console.log = realLog;
console.log(`Same treatment of ${FRAMES} random frames:`, outcomes);
console.log(`Node ${process.version}, ${process.platform}`);
console.table(rows);
