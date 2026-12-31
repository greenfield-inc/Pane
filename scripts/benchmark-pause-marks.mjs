// Cost of listing Panes through the real SessionManager, before and after a change.
//   BASE=/path/to/base/checkout node scripts/benchmark-pause-marks.mjs
//
// Bundles both checkouts from main/src (no build needed) over one seeded synthetic
// database: 56 repositories, 88 live Panes, 706 archived ones and 2,003 terminal tabs,
// some paused and some with unreadable state. Fails unless both return the same Panes.
// "all repositories" is the loop the sessions:get-all-with-projects handler runs.
import { createRequire } from 'node:module';
import { deepStrictEqual } from 'node:assert';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'main/package.json'));
if (!process.env.BASE) throw new Error('Set BASE to a checkout of the commit to compare with');
const checkouts = { base: path.resolve(process.env.BASE), head: root };
const ROUNDS = 100;
const directory = fs.mkdtempSync(path.join(tmpdir(), 'pause-marks-bench-'));
process.env.PANE_DIR = directory;

let seed = 20261230;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = (count) => Math.floor(random() * count);

function load(name) {
  const outfile = path.join(directory, `${name}.cjs`);
  const services = path.join(checkouts[name], 'main/src').replaceAll('\\', '/');
  createRequire(path.join(root, 'package.json'))('esbuild').buildSync({
    stdin: { contents: `export { SessionManager } from '${services}/services/sessionManager'; export { databaseService } from '${services}/services/database';`, resolveDir: root },
    bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'error',
    nodePaths: [path.join(root, 'main/node_modules'), path.join(root, 'node_modules')],
    external: ['electron', '@greenfieldco/agent-farm', '@lydell/node-pty', 'better-sqlite3-multiple-ciphers'],
  });
  // The bundle sits in a temporary folder: its packages and schema files are read from the checkouts.
  const module = { exports: {} };
  const load = (id) => (id === 'electron' ? { app: undefined } : require(id));
  new Function('require', 'module', 'exports', '__dirname', '__filename', fs.readFileSync(outfile, 'utf8'))(load, module, module.exports, `${services}/database`, outfile);
  const { SessionManager, databaseService } = module.exports;
  return { db: databaseService, manager: new SessionManager(databaseService) };
}

function fill(db) {
  const projects = Array.from({ length: 56 }, (_, index) => db.createProject(`repo-${index}`, path.join(directory, `repo-${index}`)).id);
  db.getDb().transaction(() => {
    for (let index = 0; index < 794; index += 1) {
      db.createSession({ id: `pane-${index}`, name: `pane-${index}`, initial_prompt: '', worktree_name: `pane-${index}`, worktree_path: directory, project_id: projects[pick(56)], tool_type: 'none' });
      if (index >= 88) db.archiveSession(`pane-${index}`);
    }
    const breakState = db.getDb().prepare("UPDATE tool_panels SET state = '{' WHERE id = ?");
    for (let index = 0; index < 2003; index += 1) {
      const pane = index < 794 ? index : pick(794);
      const paused = pane % 2 ? { at: new Date(1.79e12 + pick(1e9)).toISOString(), by: 'manual' } : undefined;
      db.createPanel({ id: `tab-${index}`, sessionId: `pane-${pane}`, type: 'terminal', title: 'Terminal', state: { customState: { paused, initialCommand: 'x'.repeat(1500) } } });
      if (pick(50) === 0) breakState.run(`tab-${index}`);
    }
  })();
  return projects;
}

const loaded = { base: load('base'), head: load('head') };
try {
  const projects = fill(loaded.base.db);
  const reads = {
    'all repositories': (manager) => projects.map((id) => manager.getSessionsForProject(id)),
    'getAllSessions': (manager) => manager.getAllSessions(),
  };
  console.log(`node ${process.version}  ${ROUNDS} alternating rounds, ms per read`);
  for (const [label, read] of Object.entries(reads)) {
    const expected = read(loaded.base.manager);
    deepStrictEqual(read(loaded.head.manager), expected);
    const panes = expected.flat();
    console.log(`${label}: ${panes.length} Panes equal, ${panes.filter((pane) => pane.paused).length} paused`);
    const times = { base: [], head: [] };
    for (let round = 0; round < ROUNDS; round += 1) {
      for (const name of round % 2 ? ['head', 'base'] : ['base', 'head']) {
        const start = performance.now();
        read(loaded[name].manager);
        times[name].push(performance.now() - start);
      }
    }
    for (const [name, list] of Object.entries(times)) {
      list.sort((a, b) => a - b);
      const at = (share) => list[Math.floor((ROUNDS - 1) * share)].toFixed(3).padStart(9);
      console.log(`  ${name}  p50 ${at(0.5)}  p95 ${at(0.95)}`);
    }
  }
} finally {
  for (const { db } of Object.values(loaded)) db.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
