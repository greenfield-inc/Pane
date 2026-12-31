// How long a new Pane waits for its worktree, through the real
// WorktreeManager.resolveWorkingDirectory, for two versions of the source.
//   BASE=/path/to/baseline/checkout node scripts/benchmark-reserve-worktree.mjs
//   REPO=. ROUNDS=3 BASE=... node scripts/benchmark-reserve-worktree.mjs   # a clone of a real repository
//
// Each version works in its own repository. "Aged" moves its clock 31 minutes
// on; "moved" also moves the base branch 20 commits. The base is a local branch,
// so no fetch is timed. The versions alternate, and the reserve that each
// create leaves behind is waited for outside the timing.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.BASE) throw new Error('Set BASE to a checkout of the version to compare with.');
const FILES = 600;
const ROUNDS = Number(process.env.ROUNDS ?? 3);
const temp = mkdtempSync(path.join(tmpdir(), 'pane-reserve-bench-'));
process.env.PANE_DIR = path.join(temp, 'pane');
const git = (cwd, args, input) => execFileSync('git', args, { cwd, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();

function createRepository(dir) {
  if (process.env.REPO) {
    git(root, ['clone', '-q', '--shared', path.resolve(process.env.REPO), dir]);
    return;
  }
  mkdirSync(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  let stream = '';
  for (let commit = 0; commit <= 20; commit++) {
    stream += `commit refs/heads/main\ncommitter Bench <bench@example.test> ${1_700_000_000 + commit} +0000\ndata 0\n`;
    for (let file = 0; file < (commit ? 10 : FILES); file++) {
      const content = `line ${commit} ${file}\n`.repeat(200);
      stream += `M 100644 inline dir-${file % 50}/file-${file}.txt\ndata ${content.length}\n${content}\n`;
    }
  }
  git(dir, ['fast-import', '--quiet'], stream);
  git(dir, ['reset', '-q', '--hard', 'main']);
}

function load(name, source) {
  const entry = path.join(temp, `${name}.ts`);
  const services = path.join(path.resolve(source), 'main/src');
  writeFileSync(entry, [
    `export { WorktreeManager } from ${JSON.stringify(path.join(services, 'services/worktreeManager'))};`,
    `export { worktreePoolManager } from ${JSON.stringify(path.join(services, 'services/worktreePoolManager'))};`,
    `export { CommandRunner } from ${JSON.stringify(path.join(services, 'utils/commandRunner'))};`,
    `export { PathResolver } from ${JSON.stringify(path.join(services, 'utils/pathResolver'))};`,
  ].join('\n'));
  const outfile = path.join(temp, `${name}.cjs`);
  require(path.join(root, 'node_modules/esbuild')).buildSync({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'error', external: ['electron', '*.node'],
  });
  const version = require(outfile);
  const project = path.join(temp, `${name}-repo`);
  createRepository(project);
  const runner = new version.CommandRunner({ path: project });
  const resolver = new version.PathResolver({ path: project });
  const manager = new version.WorktreeManager();
  const tip = git(project, ['rev-parse', 'HEAD']);
  const older = git(project, ['rev-parse', 'HEAD~20']);
  let commit = older;
  git(project, ['branch', 'bench-base', commit]);
  let created = 0;
  return {
    name,
    clockOffset: 0,
    async start() {
      await manager.initializeProject(project, undefined, resolver, runner);
      await this.create();
    },
    moveBase() {
      commit = commit === older ? tip : older;
      git(project, ['update-ref', 'refs/heads/bench-base', commit]);
    },
    async create() {
      const started = performance.now();
      const { worktreePath } = await manager.resolveWorkingDirectory(project, `pane-${created++}`, 'bench-base', true, undefined, resolver, runner);
      const elapsed = performance.now() - started;
      if (git(worktreePath, ['rev-parse', 'HEAD']) !== commit || git(worktreePath, ['status', '--porcelain', '--ignored'])) throw new Error(`${name}: wrong worktree`);
      await version.worktreePoolManager.idle();
      return elapsed;
    },
  };
}

const realNow = Date.now;
let clockOffset = 0;
Date.now = () => realNow() + clockOffset;
console.log = console.warn = console.error = () => {};
try {
  const versions = [load('base', process.env.BASE), load('head', root)];
  for (const version of versions) await version.start();
  const scenarios = {
    'aged, same base': version => { version.clockOffset += 31 * 60_000; },
    'aged, moved base': version => { version.clockOffset += 31 * 60_000; version.moveBase(); },
    'fresh claim': () => {},
  };
  const times = {};
  for (let round = 0; round < ROUNDS; round++) {
    for (const [scenario, prepare] of Object.entries(scenarios)) {
      for (const version of round % 2 ? [...versions].reverse() : versions) {
        prepare(version);
        clockOffset = version.clockOffset;
        ((times[scenario] ??= { base: [], head: [] })[version.name]).push(Math.round(await version.create()));
      }
    }
  }
  const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  for (const [scenario, { base, head }] of Object.entries(times)) {
    console.info(`${scenario}: base ${median(base)} ms, head ${median(head)} ms (${(median(base) / median(head)).toFixed(1)}x)  base [${base}] head [${head}]`);
  }
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
