// How long Commit, Fetch and Stash hold the git buttons, before and after a change.
//   node scripts/benchmark-git-actions.mjs origin/main      # that commit against the working tree
//   node scripts/benchmark-git-actions.mjs origin/main 10   # 10 rounds (default 5)
//
// Bundles the real git handlers, WorktreeManager and GitStatusManager from both
// versions (no build needed) and runs them with real git on two identical
// temporary repositories whose remote is on the same disk. Rounds alternate
// which version goes first. Reports the wait Pane adds after git has finished,
// the time to the handler reply (the answer to the window's request), and the
// time to the manager event (GitStatusManager emits the new status). Neither
// includes drawing in the window. A fetch also refreshes the project's Panes
// through onFetch, as in the app. Both versions must publish the same status.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { buildSync } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'main/package.json'));
const [ref, roundsArg = '5'] = process.argv.slice(2);
const rounds = Number(roundsArg);
if (!ref || !(rounds > 0)) {
  console.error('Usage: node scripts/benchmark-git-actions.mjs <commit> [rounds]');
  process.exit(1);
}

// Stands in for the parts of Electron the handlers' imports touch while loading.
const nothing = new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => '' : nothing), apply: () => nothing, construct: () => nothing });

function load(options) {
  const { text } = buildSync({
    ...options, bundle: true, platform: 'node', format: 'cjs', write: false, outdir: 'unused', logLevel: 'error',
    nodePaths: [path.join(root, 'main/node_modules'), path.join(root, 'node_modules')],
    external: ['electron', 'better-sqlite3-multiple-ciphers', '@lydell/node-pty', 'koffi', 'chokidar'],
    loader: { '.node': 'empty' },
  }).outputFiles[0];
  const module = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', '__filename', text)(
    module, module.exports, id => (id === 'electron' ? nothing : require(id)), root, path.join(root, 'bundle.cjs'));
  return module.exports;
}

const { windowsProgramToStart } = load({ entryPoints: [path.join(root, 'main/src/utils/windowsProgram.ts')] });
const run = (program, cwd, args, options) => execFileSync(windowsProgramToStart(program, { cwd }), args, { cwd, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'], ...options });
const git = (cwd, ...args) => run('git', cwd, args).toString().trim();

const loadVersion = source => load({
  stdin: {
    resolveDir: path.join(source, 'main/src'), loader: 'ts',
    contents: `export { registerGitHandlers } from './ipc/git';
      export { GitStatusManager } from './services/gitStatusManager';
      export { WorktreeManager } from './services/worktreeManager';
      export { onFetch } from './services/worktreeBaseRefresh';
      export { CommandRunner } from './utils/commandRunner';
      export { PaneCommandRegistry } from './daemon/commandRegistry';`,
  },
});

/** A repository with 200 files, a Pane worktree on its own branch, and a teammate who pushes to the same remote. */
function createRepository(dir) {
  const [remote, repo, worktree, teammate] = ['remote.git', 'repo', 'worktree', 'teammate'].map(name => path.join(dir, name));
  fs.mkdirSync(repo, { recursive: true });
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(repo, 'init', '-q', '-b', 'main');
  for (let i = 0; i < 200; i += 1) {
    fs.mkdirSync(path.join(repo, `d${i % 10}`), { recursive: true });
    fs.writeFileSync(path.join(repo, `d${i % 10}`, `f${i}.ts`), `line ${i}\n`);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-qu', 'origin', 'main');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature', worktree);
  git(worktree, 'push', '-qu', 'origin', 'feature');
  git(dir, 'clone', '-q', remote, teammate);
  return { repo, worktree, teammate };
}

function createPane(version, dir) {
  const { repo, worktree, teammate } = createRepository(dir);
  const project = { id: 1, path: repo, name: 'benchmark' };
  const session = { id: 'pane', projectId: 1, name: 'pane', status: 'stopped', worktreePath: worktree, baseBranch: 'origin/main' };
  const commandRunner = new version.CommandRunner(project);
  const execFile = commandRunner.execFile.bind(commandRunner);
  // The pull request lookup that follows a status is not part of the action.
  commandRunner.execFile = (program, ...rest) => (program === 'gh' ? Promise.reject(new Error('no gh here')) : execFile(program, ...rest));
  const sessionManager = {
    getSession: () => session, getAllSessions: () => [session], getProjectForSession: () => project,
    getProjectContext: () => ({ project, commandRunner }), addSessionOutput() {},
  };
  const worktreeManager = new version.WorktreeManager();
  let gitFinished = 0;
  for (const name of ['gitStageAllAndCommit', 'gitFetch', 'gitStash']) {
    const command = worktreeManager[name].bind(worktreeManager);
    worktreeManager[name] = async (...args) => {
      const result = await command(...args);
      gitFinished = performance.now();
      return result;
    };
  }
  const gitStatusManager = new version.GitStatusManager(sessionManager, worktreeManager, {});
  // As main/src/daemon/bootstrap.ts does.
  version.onFetch(projectPath => void gitStatusManager.refreshProjectAfterFetch(projectPath));
  const registry = new version.PaneCommandRegistry();
  version.registerGitHandlers({ handle() {} }, { sessionManager, worktreeManager, gitStatusManager, gitDiffManager: {}, configManager: { getConfig: () => ({}) } }, registry);

  const edit = () => fs.appendFileSync(path.join(worktree, 'd1', 'f1.ts'), 'edit\n');
  const actions = {
    'stage and commit': { channel: 'sessions:git-stage-and-commit', args: ['message'], prepare: edit },
    fetch: {
      channel: 'sessions:git-fetch', args: [],
      prepare: () => { git(teammate, 'commit', '-q', '--allow-empty', '-m', 'news'); git(teammate, 'push', '-q'); },
    },
    stash: { channel: 'sessions:git-stash', args: [], prepare: edit },
  };
  return {
    actions: Object.keys(actions),
    async time(name) {
      const { channel, args, prepare } = actions[name];
      prepare();
      const published = once(gitStatusManager, 'git-status-updated').then(([, status]) => ({ status, at: performance.now() }));
      const start = performance.now();
      const answer = await registry.invoke(channel, ['pane', ...args]);
      const answered = performance.now();
      if (!answer.success) throw new Error(`${name} failed: ${answer.error}`);
      const { status, at } = await published;
      const { lastChecked: _checked, lastFetchedAt: _fetched, ...comparable } = status;
      return { times: { 'wait after git': answered - gitFinished, 'handler reply': answered - start, 'manager event': at - start }, status: comparable };
    },
  };
}

const median = values => [...values].sort((a, b) => a - b)[values.length >> 1];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-git-actions-'));
// Pane's own git commands read this too, so the person's git settings and hooks do not take part.
process.env.GIT_CONFIG_GLOBAL = path.join(dir, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.PANE_DIR = path.join(dir, 'pane');
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[user]\n\tname = Benchmark\n\temail = benchmark@example.com\n[commit]\n\tgpgsign = false\n[core]\n\tautocrlf = false\n[gc]\n\tauto = 0\n');
const print = console.log;
let exitCode = 0;
try {
  const commit = git(root, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`);
  const source = path.join(dir, 'source');
  fs.mkdirSync(source);
  run('tar', source, ['-xf', '-'], { input: run('git', root, ['archive', '--format=tar', commit, 'main/src', 'main/tsconfig.json', 'shared']) });
  // The handlers and managers log every step.
  console.log = console.info = console.warn = () => {};
  const panes = [source, root].map((from, i) => createPane(loadVersion(from), path.join(dir, `version-${i}`)));

  print(`before = ${commit.slice(0, 9)}, after = working tree; node ${process.version}, ${process.platform}, median ms of ${rounds} rounds`);
  const results = new Map();
  // Round 0 warms both versions up and is not counted.
  for (let round = 0; round <= rounds; round += 1) {
    for (const action of panes[0].actions) {
      const measured = [];
      for (const v of round % 2 ? [0, 1] : [1, 0]) measured[v] = await panes[v].time(action);
      if (!isDeepStrictEqual(measured[0].status, measured[1].status)) {
        throw new Error(`${action}: the versions published different statuses: ${JSON.stringify(measured.map(m => m.status))}`);
      }
      if (round === 0) continue;
      const row = results.get(action) ?? results.set(action, []).get(action);
      row.push(measured.map(m => m.times));
    }
  }
  print(['action'.padEnd(18), 'measure'.padEnd(18), ...['before', 'after', 'speedup'].map(h => h.padStart(11))].join(''));
  for (const [action, samples] of results) {
    for (const measure of Object.keys(samples[0][0])) {
      const [before, after] = [0, 1].map(v => median(samples.map(sample => sample[v][measure])));
      const digits = after < 10 ? 2 : 0;
      print([action.padEnd(18), measure.padEnd(18), before.toFixed(digits).padStart(11), after.toFixed(digits).padStart(11), `${(before / after).toFixed(1)}x`.padStart(11)].join(''));
    }
  }
  print('both versions published the same status after every action');
} catch (error) {
  console.error(error);
  exitCode = 1;
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
// Pull request lookups may still be scheduled.
process.exit(exitCode);
