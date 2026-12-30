#!/usr/bin/env node
// Time of the two main-process terminal text scans, before and after:
// sanitizeTerminalOutput (plain-text scrollback reads) and
// filterSyncBlockClears (runs on every chunk of terminal output).
//   node scripts/benchmark-terminal-text.mjs
//
// "Before" is each file at BASE, read with `git show`; "after" is the working
// tree. Both load the same way, so no build is needed. Exits non-zero if their
// output or filter state differs on any workload or seeded random input.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const BASE = '8f82deebe65e7657bb58b59af4304a1593026667';
const SANITIZER = 'main/src/utils/terminalOutputSanitizer.ts';
const FILTER = 'main/src/services/syncBlockClearFilter.ts';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const load = (source) => import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(source))}`);
const loadPair = async (file) => [
  await load(git('show', `${BASE}:${file}`)),
  await load(readFileSync(path.join(root, file), 'utf8')),
];
const [{ sanitizeTerminalOutput: sanitizeBefore }, { sanitizeTerminalOutput: sanitizeAfter }] = await loadPair(SANITIZER);
const [{ filterSyncBlockClears: filterBefore }, { filterSyncBlockClears: filterAfter }] = await loadPair(FILTER);

/** Runs a stream of chunks through the filter; returns each chunk's output and the state after it. */
function runFilter(filter, chunks) {
  const state = { inSyncBlock: false, filterInAltScreen: false };
  return chunks.map((chunk) => [filter(state, chunk), { ...state }]);
}

// Same output on random inputs built from the pieces the scans react to.
let seed = 20261230;
function random(limit) { // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) % limit;
}
const randomText = (pieces, length) => Array.from({ length: random(length + 1) }, () => pieces[random(pieces.length)]).join('');
const TEXT_PIECES = ['a', 'b ', '\r', '\n', '\r\n', '\u2028', '\x1b', '\x1b[31m', '\x1b]0;t\x07', '[?25h', '[?2004l', '$ '];
const STREAM_PIECES = ['\x1b', '[', '?', '2J', '2026', '1049', 'h', 'l', 'x', 'é', '\x1b[2J', '\x1b[?2026h', '\x1b[?2026l', '\x1b[?1049h', '\x1b[?1049l'];
const CASES = 100_000;
for (let i = 0; i < CASES; i++) {
  const text = randomText(TEXT_PIECES, 16);
  assert.equal(sanitizeAfter(text), sanitizeBefore(text), `sanitizeTerminalOutput differs on ${JSON.stringify(text)}`);
  const chunks = Array.from({ length: 4 }, () => randomText(STREAM_PIECES, 8));
  assert.deepEqual(runFilter(filterAfter, chunks), runFilter(filterBefore, chunks), `filterSyncBlockClears differs on ${JSON.stringify(chunks)}`);
}
console.log(`Same output and state on ${CASES} random inputs for each function.\n`);

function medianMs(run, samples, repeats) {
  run(); // warm up
  const times = Array.from({ length: samples }, () => {
    const started = performance.now();
    for (let i = 0; i < repeats; i++) run();
    return (performance.now() - started) / repeats;
  });
  return times.sort((a, b) => a - b)[samples >> 1];
}

const rows = [];
function compare(workload, before, after, { samples = 9, repeats = 1 } = {}) {
  assert.deepEqual(after(), before(), `${workload}: output differs`);
  const beforeMs = medianMs(before, samples, repeats);
  const afterMs = medianMs(after, samples, repeats);
  rows.push({ workload, 'before ms': beforeMs.toFixed(4), 'after ms': afterMs.toFixed(4), speedup: `${(beforeMs / afterMs).toFixed(1)}x` });
}

// Terminals end lines with CRLF. 500 KB is the size of a full saved scrollback.
const SCROLLBACK = 500_000;
const gitLog = git('log', '--color=always', '--stat=120', '-500', BASE).replaceAll('\n', '\r\n').slice(0, SCROLLBACK);
const buildLog = (width) => {
  let text = '';
  for (let i = 0; text.length < SCROLLBACK; i++) {
    text += `\x1b[32m${i}\x1b[0m ${'src/services/foo.ts: compiled ok '.repeat(9).slice(0, width)}\r\n`;
  }
  return text;
};
for (const [name, text, options] of [
  ['sanitize: git log --stat in color, 500 KB', gitLog],
  ['sanitize: 60-column build log, 500 KB', buildLog(60)],
  ['sanitize: 120-column build log, 500 KB', buildLog(120)],
  ['sanitize: 250-column build log, 500 KB', buildLog(250)],
  ['sanitize: one 50 KB JSON line', '{"id":1,"name":"x"},'.repeat(2500), { samples: 3 }],
]) compare(name, () => sanitizeBefore(text), () => sanitizeAfter(text), options);

// Synchronized redraws shaped like Claude Code's inline frames. Buffer.byteLength
// reads the whole result, as sending it to the terminal does.
const frame = (lines, clear = '') => `\x1b[?2026h${clear}${`\x1b[2K\x1b[1A\x1b[38;5;246m${'some text drawn by an agent in the frame here '.repeat(2)}\r\n`.repeat(lines)}\x1b[?2026l`;
for (const [name, chunk] of [
  ['filter: 6-line redraw', frame(6)],
  ['filter: 40-line redraw', frame(40)],
  ['filter: 40-line redraw with a clear', frame(40, '\x1b[2J')],
  ['filter: plain output, no frame', gitLog.slice(0, 4096)],
]) {
  const run = (filter) => () => {
    const text = filter({ inSyncBlock: false, filterInAltScreen: false }, chunk);
    Buffer.byteLength(text);
    return text;
  };
  compare(name, run(filterBefore), run(filterAfter), { samples: 31, repeats: 300 });
}
console.table(rows);
