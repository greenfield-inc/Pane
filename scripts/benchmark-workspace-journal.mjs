// Cost of journalling one event (WorkspaceJournal append) into a full journal on disk.
//   node scripts/benchmark-workspace-journal.mjs
//   SRC=/path/to/other/checkout node scripts/benchmark-workspace-journal.mjs   # compare a baseline
//
// Bundles the journal straight from main/src (no build needed) and fills it with
// synthetic data the size of a real one: 4,096 entries (about 2 MB) and 520 KB
// of GitHub watch state. Appends run on the main thread, so each time is a pause.
// A run of 16,000 agent entries is long enough to include folds of the log into the
// snapshot; `folds` counts how often the snapshot was replaced meanwhile.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.resolve(process.env.SRC ?? root);
const APPENDS = Number(process.env.APPENDS ?? 16000);
const COMMITS = Number(process.env.COMMITS ?? 100);
const CAPACITY = 4096;

const directory = fs.mkdtempSync(path.join(tmpdir(), 'workspace-journal-bench-'));
const bundle = path.join(directory, 'journal.cjs');
require(path.join(root, 'node_modules/esbuild')).buildSync({
  entryPoints: [path.join(SRC, 'main/src/services/workspaceJournal.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: bundle, logLevel: 'error',
});
const { WorkspaceJournal } = require(bundle);

const entry = (index) => ({
  kind: index % 2 ? 'agent.ready' : 'agent.busy', panelId: `panel-${index % 40}`, panelTitle: 'Claude: synthetic worker',
  agentType: 'claude', from: index % 2 ? 'working' : 'idle', to: index % 2 ? 'idle' : 'working', source: 'agent', reason: 'x'.repeat(150),
});
const pane = (index) => ({
  paneId: `pane-${index % 40}`, paneName: `Synthetic pane ${index % 40}`, repoId: 1, repoName: 'synthetic', worktreePath: 'C:/synthetic/worktrees/pane',
});
const githubState = (turn) => ({
  watches: Array.from({ length: 130 }, (_, index) => ({ paneId: `pane-${index}`, fullReadAt: turn, baseline: { comments: Array.from({ length: 100 }, (_, id) => `synthetic-comment-${id}-${'x'.repeat(16)}`) } })),
});

const filePath = path.join(directory, 'workspace-journal.json');
fs.writeFileSync(filePath, JSON.stringify({
  epoch: 'synthetic', generation: CAPACITY, githubState: githubState(0),
  entries: Array.from({ length: CAPACITY }, (_, index) => ({ ...pane(index), ...entry(index), gen: index + 1, at: new Date(index).toISOString() })),
}));

function measure(label, count, call) {
  let folds = 0;
  const rename = fs.renameSync;
  fs.renameSync = (...args) => { folds += 1; return rename(...args); };
  const times = [];
  for (let index = 0; index < count; index += 1) {
    const start = performance.now();
    call(index);
    times.push(performance.now() - start);
  }
  fs.renameSync = rename;
  const total = times.reduce((sum, time) => sum + time, 0);
  times.sort((a, b) => a - b);
  const at = (share) => times[Math.floor((count - 1) * share)];
  const cells = [at(0.5), at(0.95), at(1), total / count].map(ms => ms.toFixed(3).padStart(9));
  console.log(label.padEnd(15), String(count).padStart(7), ...cells, String(folds).padStart(6));
}

try {
  console.log(`node ${process.version}  snapshot ${(fs.statSync(filePath).size / 1e6).toFixed(1)} MB  source ${SRC}`);
  console.log('ms per call'.padEnd(15), 'calls'.padStart(7), ...['p50', 'p95', 'max', 'mean'].map(name => name.padStart(9)), 'folds'.padStart(6));
  const journal = new WorkspaceJournal({ filePath });
  journal.startAppending?.(); // Absent in checkouts from before the log.
  measure('agent entry', APPENDS, (index) => journal.append({ ...pane(index), ...entry(index) }));
  const states = [githubState(1), githubState(2)];
  measure('github commit', COMMITS, (index) => journal.commitGithubState(states[index % 2], []));
  measure('reload', 5, () => new WorkspaceJournal({ filePath }));
  measure('close', 1, () => journal.dispose());
  const reloaded = new WorkspaceJournal({ filePath });
  if (reloaded.generation !== CAPACITY + APPENDS) throw new Error(`lost entries: generation ${reloaded.generation}`);
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
