#!/usr/bin/env node
// Time to save one watch journal entry, and to load the journal, before and after.
//   node scripts/benchmark-watch-journal.mjs
//
// "Before" is workspaceJournal.ts at BASE, read with `git show`; "after" is the
// working tree. Both are bundled in memory with esbuild, so no build is needed.
// Each fills a 4096 entry journal shaped like a real one (2.8 MB, 0.5 MB of it
// GitHub state), then they take turns appending the same entries to real files.
// "After" runs through several whole folds of its log into the snapshot, so its
// mean and max include them. Exits non-zero if the two reload different entries.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const BASE = '8f82deebe65e7657bb58b59af4304a1593026667';
const FILE = 'main/src/services/workspaceJournal.ts';
const ENTRIES = 4096;
const FOLD_EVERY = 513; // 512 logged entries, then one saved with a new snapshot.
const FOLDS = 4;
const BEFORE_PER_ROUND = 100;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const esbuild = require(path.join(root, 'node_modules/esbuild'));

function load(source) {
  const { outputFiles } = esbuild.buildSync({
    stdin: { contents: source, loader: 'ts', resolveDir: path.join(root, path.dirname(FILE)) },
    bundle: true, platform: 'node', format: 'cjs', write: false,
  });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', outputFiles[0].text)(module, module.exports, require);
  return module.exports.WorkspaceJournal;
}

// Sizes follow a real journal: most entries near 450 bytes, one in twelve a 1.9 KB report.
const entry = (i) => {
  const name = `feature-branch-${i % 60}`;
  const common = {
    paneId: `0b6c1f2e-1111-4222-8333-${String(i % 60).padStart(12, '0')}`, paneName: name, repoId: 3, repoName: 'Pane',
    worktreePath: `C:\\repos\\Pane\\worktrees\\${name}`, panelId: `0b6c1f2e-2222-4222-8333-${String(i % 60).padStart(12, '0')}`,
    panelTitle: 'Claude Code', agentType: 'claude', source: 'agent', reason: 'osc_title_working',
  };
  return i % 12 === 0
    ? { ...common, kind: 'agent.report', report: { state: 'done', reportedAt: '2026-12-30T10:00:00.000Z', summary: 'Ran the checks and pushed the fix. '.repeat(42) } }
    : { ...common, kind: i % 2 ? 'agent.busy' : 'agent.ready', from: 'idle', to: 'working' };
};
const githubState = { watches: Array.from({ length: 200 }, (_, i) => ({ paneId: entry(i).paneId, comments: Array.from({ length: 65 }, (_, c) => `IC_kwDOComment${i}-${c}:2026-12-30`) })) };

const directory = mkdtempSync(path.join(tmpdir(), 'pane-journal-benchmark-'));
try {
  const sides = [
    ['before', execFileSync('git', ['show', `${BASE}:${FILE}`], { cwd: root, encoding: 'utf8' })],
    ['after', readFileSync(path.join(root, FILE), 'utf8')],
  ].map(([name, source]) => {
    const Journal = load(source);
    const filePath = path.join(directory, `${name}.json`);
    const journal = new Journal({ filePath, now: () => 1798624800000 });
    journal.commitGithubState(githubState, Array.from({ length: ENTRIES }, (_, i) => entry(i)));
    return { name, Journal, filePath, journal, times: [], next: 0 };
  });
  const [before, after] = sides;
  console.log(`${ENTRIES} entries, ${(statSync(before.filePath).size / 1e6).toFixed(2)} MB on disk, Node ${process.version}, ${process.platform}`);

  const append = (side, count) => {
    for (let i = 0; i < count; i++) {
      const value = entry(side.next++);
      const started = performance.now();
      side.journal.append(value);
      side.times.push(performance.now() - started);
    }
  };
  for (const side of sides) { append(side, 20); side.times = []; } // Warm up.
  for (let round = 0; round < FOLDS; round++) {
    append(before, BEFORE_PER_ROUND);
    append(after, FOLD_EVERY);
  }
  // Whole fold cycles only, so the mean carries its exact share of folds.
  const cycles = [...after.times];
  // Both reach the same entries, with the log about half full for the load.
  append(after, 256);
  before.journal.commitGithubState(githubState, Array.from({ length: after.next - before.next }, (_, i) => entry(before.next + i)));

  const loads = { before: [], after: [] };
  for (let i = 0; i < 15; i++) {
    for (const side of sides) {
      const started = performance.now();
      side.loaded = new side.Journal({ filePath: side.filePath });
      loads[side.name].push(performance.now() - started);
    }
  }
  const everything = (side) => side.loaded.readAfter(0, { kinds: ['agent.busy', 'agent.ready', 'agent.report'] }, ENTRIES);
  assert.deepEqual(everything(after), everything(before), 'the reloaded journals differ');
  assert.equal(everything(after).entries.length, ENTRIES);

  const at = (times, share) => [...times].sort((a, b) => a - b)[Math.min(times.length - 1, Math.floor(times.length * share))];
  const mean = (times) => times.reduce((sum, time) => sum + time, 0) / times.length;
  const row = (measure, a, b) => ({ measure, 'before ms': a.toFixed(3), 'after ms': b.toFixed(3), speedup: `${(a / b).toFixed(1)}x` });
  console.log(`append: ${before.times.length} samples before, ${cycles.length} after (${FOLDS} folds included)`);
  console.table([
    row('append p50', at(before.times, 0.5), at(cycles, 0.5)),
    row('append p95', at(before.times, 0.95), at(cycles, 0.95)),
    row('append mean, folds included', mean(before.times), mean(cycles)),
    row('append max', at(before.times, 1), at(cycles, 1)),
    row('load p50, log half full', at(loads.before, 0.5), at(loads.after, 0.5)),
  ]);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
