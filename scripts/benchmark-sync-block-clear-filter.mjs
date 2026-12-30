// Time per PTY chunk in filterSyncBlockClears, for an agent redraw of each size.
//   node scripts/benchmark-sync-block-clear-filter.mjs              # the working tree
//   node scripts/benchmark-sync-block-clear-filter.mjs origin/main  # that commit against the working tree
//
// Bundles the filter straight from main/src (no build needed). Each redraw is
// one chunk: a DEC 2026 block holding a clear and coloured diff rows. Times are
// the median of 31 batches of 64 chunks. With a commit, batches alternate
// between the versions, and both also filter 20,000 random streams cut into
// random chunks: any difference in output or state fails the run.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = 'main/src/services/syncBlockClearFilter.ts';
const ROWS = [1, 5, 40, 200, 500];
const FRAMES = 64;
const BATCHES = 31;
const STREAMS = 20_000;
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });

function load(options) {
  const { text } = buildSync({ ...options, bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0];
  const module = { exports: {} };
  new Function('module', 'exports', 'require', text)(module, module.exports, createRequire(import.meta.url));
  return module.exports.filterSyncBlockClears;
}

function redraw(rows, n) {
  let frame = '\x1b[?2026h\x1b[2J\x1b[H';
  for (let r = 0; r < rows; r += 1) {
    frame += `\x1b[38;2;136;136;136m${String(r + n).padStart(5)} \x1b[39m\x1b[48;2;34;92;43m+ \x1b[38;2;248;248;242mconst value${r} = \x1b[38;2;166;226;46mcompute\x1b[39m(input[${n}], options);\x1b[49m\x1b[K\r\n`;
  }
  return Buffer.from(`${frame}\x1b[?2026l`).toString('utf8');
}

const fresh = () => ({ inSyncBlock: false, filterInAltScreen: false });

function batchMicros(filter, chunks) {
  const state = fresh();
  const start = performance.now();
  for (const chunk of chunks) {
    const out = filter(state, chunk);
    // Searching the result makes V8 finish any string it only joined lazily, as real readers do.
    if (out.includes('\x07')) throw new Error('The redraw has no BEL');
  }
  return ((performance.now() - start) * 1000) / chunks.length;
}

function medians(filters, chunks) {
  const times = filters.map(() => []);
  for (let batch = -10; batch < BATCHES; batch += 1) {
    filters.forEach((filter, f) => {
      const micros = batchMicros(filter, chunks);
      if (batch >= 0) times[f].push(micros);
    });
  }
  return times.map(t => t.sort((a, b) => a - b)[BATCHES >> 1]);
}

const PARTS = ['\x1b[?2026h', '\x1b[?2026h', '\x1b[?2026l', '\x1b[?1049h', '\x1b[?1049l', '\x1b[2J', '\x1b[2J', '\x1b[2J', '\x1b[2K', '\x1b[?25l', '\x1b', '\x1b[', '\x1b[?', '2J', '26l', 'h', 'text', '\x1b[0m', 'é😀', '\r\n'];

function compareRandomStreams([base, change]) {
  // Fixed seed, so a mismatch can be reproduced.
  let seed = 2026;
  const random = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % n; };
  let strippedStreams = 0;
  for (let s = 0; s < STREAMS; s += 1) {
    const stream = Array.from({ length: 1 + random(24) }, () => PARTS[random(PARTS.length)]).join('');
    const [a, b] = [fresh(), fresh()];
    let stripped = false;
    for (let at = 0; at < stream.length;) {
      const chunk = stream.slice(at, at += 1 + random(40));
      const [expected, actual] = [base(a, chunk), change(b, chunk)];
      if (expected !== actual || JSON.stringify(a) !== JSON.stringify(b)) {
        throw new Error(`Stream ${s} differs at chunk ${JSON.stringify(chunk)}:\n${JSON.stringify({ expected, actual, a, b })}`);
      }
      if (expected !== chunk) stripped = true;
    }
    if (stripped) strippedStreams += 1;
  }
  console.log(`${STREAMS} random streams: same output and state (${strippedStreams} had a clear stripped)`);
}

const filters = [load({ entryPoints: [path.join(root, SRC)] })];
const ref = process.argv[2];
if (ref) {
  const commit = git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
  filters.unshift(load({ stdin: { contents: git('show', `${commit}:${SRC}`), loader: 'ts' } }));
  console.log(`before = ${commit.slice(0, 9)}, after = working tree`);
}

console.log(`node ${process.version}, median µs per chunk`);
console.log('chunk'.padStart(9), ...(ref ? ['before', 'after', 'speedup'] : ['time']).map(h => h.padStart(9)));
for (const rows of ROWS) {
  const chunks = Array.from({ length: FRAMES }, (_, n) => redraw(rows, n));
  const times = medians(filters, chunks);
  const cells = times.map(t => t.toFixed(2));
  if (ref) cells.push(`${(times[0] / times[1]).toFixed(1)}x`);
  console.log(`${chunks[0].length} B`.padStart(9), ...cells.map(c => c.padStart(9)));
}
if (ref) compareRandomStreams(filters);
