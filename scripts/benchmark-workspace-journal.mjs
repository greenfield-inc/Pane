// Time per entry appended to the saved workspace journal, for a ring of 1,000 and 4,096 entries.
//   node scripts/benchmark-workspace-journal.mjs              # the working tree
//   node scripts/benchmark-workspace-journal.mjs origin/main  # that commit against the working tree
//
// Bundles the journal straight from main/src (no build needed) and writes to a
// temporary folder. Each pass appends 1,100 entries to a full ring, so the times
// include the periodic full snapshots; the mean carries their cost. With a
// commit, whole passes alternate between the versions (one version's disk writes
// slow the other's when single appends alternate), and both must hold and reload
// the same entries. The working tree must also recover from a log cut at any byte.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { buildSync } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = 'main/src/services/workspaceJournal.ts';
const RINGS = [1000, 4096];
const APPENDS = 1100;
const PASSES = 2;

function load(options) {
  const { text } = buildSync({ ...options, bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0];
  const module = { exports: {} };
  new Function('module', 'exports', 'require', text)(module, module.exports, createRequire(import.meta.url));
  return module.exports;
}

const { windowsProgramToStart } = load({ entryPoints: [path.join(root, 'main/src/utils/windowsProgram.ts')] });
const git = (...args) => execFileSync(windowsProgramToStart('git', { cwd: root }), args, { cwd: root, encoding: 'utf8' });

function agentEntry(i) {
  const id = String(i % 24).padStart(12, '0');
  return {
    paneId: `3f0c2a9e-0000-4000-8000-${id}`, paneName: `feature-branch-${i % 24}`, repoId: 1, repoName: 'Pane',
    worktreePath: `C:/repos/Pane/worktrees/feature-branch-${i % 24}`, kind: i % 2 ? 'agent.ready' : 'agent.busy',
    panelId: `9b1d5c7a-0000-4000-8000-${id}`, panelTitle: 'Claude', agentType: 'claude',
    from: 'working', to: 'idle', source: 'agent', reason: 'osc_title_idle', settledMs: 1500,
  };
}

const now = () => Date.UTC(2026, 0, 1);
const at = new Date(now()).toISOString();
const seed = (filePath, size) => fs.writeFileSync(filePath, JSON.stringify({
  epoch: 'benchmark', generation: size, githubState: {},
  entries: Array.from({ length: size }, (_, i) => ({ ...agentEntry(i), gen: i + 1, at })),
}));
const entriesOf = journal => journal.readAfter(0, {}, Infinity).entries;

function stats(times) {
  const sorted = [...times].sort((a, b) => a - b);
  return { median: sorted[sorted.length >> 1], mean: times.reduce((sum, t) => sum + t, 0) / times.length };
}

function appendTimes(versions, size, dir) {
  const times = versions.map(() => []);
  let expected;
  for (let pass = 0; pass < PASSES; pass += 1) {
    versions.forEach((Journal, v) => {
      const filePath = path.join(dir, `ring-${size}-${v}-${pass}.json`);
      seed(filePath, size);
      const options = { filePath, now, capacity: size };
      const journal = new Journal(options);
      for (let i = 0; i < APPENDS; i += 1) {
        const start = performance.now();
        journal.append(agentEntry(i));
        times[v].push(performance.now() - start);
      }
      expected ??= entriesOf(journal);
      if (expected.length !== size || expected.at(-1).gen !== size + APPENDS) throw new Error('The ring holds the wrong entries');
      // Reloaded without dispose(), as after a crash.
      if (!isDeepStrictEqual(entriesOf(journal), expected) || !isDeepStrictEqual(entriesOf(new Journal(options)), expected)) {
        throw new Error(`The versions or their reloads differ at ring ${size}`);
      }
    });
  }
  return times.map(stats);
}

/** Cuts the log at every byte: each complete line must load, and an append after the cut must survive a reload. */
function checkTornLog(Journal, dir) {
  const filePath = path.join(dir, 'torn.json');
  const logPath = `${filePath}.log`;
  const journal = new Journal({ filePath, now });
  for (let i = 0; i < 4; i += 1) journal.append(agentEntry(i));
  const snapshot = fs.readFileSync(filePath);
  const log = fs.readFileSync(logPath);
  for (let cut = 0; cut <= log.length; cut += 1) {
    fs.writeFileSync(filePath, snapshot);
    fs.writeFileSync(logPath, log.subarray(0, cut));
    // The first entry is in the snapshot; each newline ends one logged entry.
    const complete = 1 + log.subarray(0, cut).filter(byte => byte === 10).length;
    const recovered = new Journal({ filePath, now });
    if (recovered.generation !== complete) throw new Error(`Cut at byte ${cut}: loaded ${recovered.generation} entries, expected ${complete}`);
    recovered.append(agentEntry(9));
    if (new Journal({ filePath, now }).generation !== complete + 1) throw new Error(`Cut at byte ${cut}: the next append was lost`);
  }
  console.log(`log cut at each of ${log.length + 1} byte positions: every complete entry loaded and the next append survived`);
}

const versions = [load({ entryPoints: [path.join(root, SRC)] }).WorkspaceJournal];
const ref = process.argv[2];
if (ref) {
  const commit = git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
  versions.unshift(load({ stdin: { contents: git('show', `${commit}:${SRC}`), loader: 'ts', resolveDir: path.join(root, path.dirname(SRC)) } }).WorkspaceJournal);
  console.log(`before = ${commit.slice(0, 9)}, after = working tree`);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-journal-benchmark-'));
try {
  console.log(`node ${process.version}, ms per append, ${PASSES} passes of ${APPENDS} appends`);
  console.log(['ring', 'measure', ...(ref ? ['before', 'after', 'speedup'] : ['time'])].map(h => h.padStart(9)).join(''));
  for (const size of RINGS) {
    const results = appendTimes(versions, size, dir);
    for (const measure of ['median', 'mean']) {
      const values = results.map(result => result[measure]);
      const cells = values.map(value => value.toFixed(3));
      if (ref) cells.push(`${(values[0] / values[1]).toFixed(1)}x`);
      console.log([size, measure, ...cells].map(cell => String(cell).padStart(9)).join(''));
    }
  }
  console.log('both rings reloaded with the same entries');
  checkTornLog(versions.at(-1), dir);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
