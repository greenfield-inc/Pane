#!/usr/bin/env node
// Windows only: how long the first window waits for Pane's host when the WSL distro is stopped.
//
// Times createPaneDaemonHost (the window opens when it resolves) in built checkouts (`pnpm build:main`),
// base and head in alternating pairs. Everything is synthetic and removed afterwards: PANE_DIR, the home
// folder, 31 Windows and 25 WSL repositories. The two startup steps that write to the real WSL (its
// inotify limits and the home skill) are replaced with ones that only read, the skill from a synthetic home.
// It never stops WSL: before each launch it waits for the distro to stop by itself, so close anything
// that uses it first. WSL's virtual machine may stay up; after a reboot the wait would be longer.
//
//   BASE=../base-checkout [HEAD=.] [PAIRS=5] [DISTRO=Ubuntu-24.04] [SKILL_CHANGED=1] node scripts/benchmark-wsl-cold-launch.mjs
//
// SKILL_CHANGED=1 reports the Windows skill copies as just updated, as on the first launch after a skill change.
// SQLITE=<better_sqlite3.node built for Electron> is needed when node_modules holds the Node build.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const script = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(script), '..');
const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const wsl = path.join(system32, 'wsl.exe');
const distro = process.env.DISTRO ?? 'Ubuntu-24.04';
const WINDOWS_REPOS = 31;
const WSL_REPOS = 25;

async function launch() {
  const { app } = await import('electron');
  const run = promisify(execFile);
  const appDir = process.env.BENCH_APP;
  const load = createRequire(path.join(appDir, 'main/package.json'));
  const service = name => load(path.join(appDir, 'main/dist/main/src', name));
  if (process.env.SQLITE) {
    const built = load.resolve('better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node');
    load(process.env.SQLITE);
    load.cache[built] = load.cache[load.resolve(process.env.SQLITE)];
  }

  const wslUtils = service('utils/wslUtils');
  wslUtils.bumpWSLInotifyLimits = distros => run(wsl, ['-d', distros[0], '-u', 'root', '--', 'sysctl', 'fs.inotify.max_user_watches'], { windowsHide: true });
  const homeSkill = service('services/paneHomeSkill');
  const wslSkill = Promise.withResolvers();
  // The real function, reading instead of writing: one queue, the Windows home, then each distro's.
  let queue = Promise.resolve();
  let skipped = false;
  homeSkill.syncPaneHomeSkill = (_config, dirs = homeSkill.paneHomeSkillDirs(), distros = []) => {
    const read = async dir => { for (const file of [dir, path.join(dir, 'SKILL.md')]) await fs.promises.lstat(file).catch(() => {}); };
    queue = queue.then(async () => {
      for (const dir of dirs) await read(dir);
      for (const name of new Set(distros)) {
        // Like the real one, gives a distro 5 seconds to answer, then skips it.
        try {
          await run(wsl, ['-d', name, '--', 'bash', '-lc', 'printf "%s\\n%s\\n" "$HOME" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"'], { timeout: 5000, windowsHide: true });
          const home = process.env.BENCH_WSL_HOME;
          for (const dir of homeSkill.paneWslHomeSkillDirs(name, home, `${home}/.claude`)) await read(dir);
        } catch { skipped = true; }
        wslSkill.resolve();
      }
      return process.env.SKILL_CHANGED ? dirs.map(skillPath => ({ skillPath, outcome: 'written' })) : [];
    });
    return queue;
  };
  const { WorktreeManager } = service('services/worktreeManager');
  const exclude = WorktreeManager.prototype.excludeWorktreeFolder;
  const allChecked = Promise.withResolvers();
  let checked = 0;
  WorktreeManager.prototype.excludeWorktreeFolder = async function (...args) {
    await exclude.apply(this, args);
    if (++checked === WINDOWS_REPOS + WSL_REPOS) allChecked.resolve();
  };

  const { createPaneDaemonHost } = service('daemon/bootstrap');
  await app.whenReady();
  const started = performance.now();
  const host = await createPaneDaemonHost({ app, getMainWindow: () => null, getPtyHostRuntime: () => null, mode: 'headless', restoreSpotlights: false, startRemoteTransport: false });
  const ready = performance.now() - started;
  let background = null;
  if (process.env.BENCH_SEED) {
    const [windowsRepos, wslRepos] = JSON.parse(process.env.BENCH_SEED);
    const db = host.services.databaseService;
    for (let i = 1; i <= WINDOWS_REPOS; i++) db.createProject(`w${i}`, path.join(windowsRepos, `r${i}`));
    for (let i = 1; i <= WSL_REPOS; i++) db.createProject(`l${i}`, `${wslRepos}/r${i}`, undefined, undefined, undefined, undefined, undefined, true, distro);
  } else {
    await Promise.race([Promise.all([wslSkill.promise, allChecked.promise]), sleep(120_000).then(() => { throw new Error(`background work unfinished: ${checked} repositories checked`); })]);
    background = performance.now() - started;
  }
  fs.writeFileSync(process.env.BENCH_OUT, JSON.stringify({ ready, background, skipped }));
  await Promise.race([host.shutdown(), sleep(8_000)]);
  app.exit(0);
}

async function compare() {
  if (process.platform !== 'win32' || !process.env.BASE) throw new Error('Run on Windows with BASE=<built checkout of the commit to compare with>');
  const apps = { base: path.resolve(process.env.BASE), head: path.resolve(process.env.HEAD ?? root) };
  const inWsl = command => execFileSync(wsl, ['-d', distro, '--exec', 'bash', '-c', command], { encoding: 'utf8', windowsHide: true }).trim();
  const work = fs.mkdtempSync(path.join(process.env.PANE_SCRATCH_DIR ?? process.env.TEMP, 'wsl-launch-'));
  let wslRepos;
  try {
    const [pane, home, windowsRepos] = ['pane', 'home', 'repos'].map(name => path.join(work, name));
    for (const dir of [pane, path.join(home, 'AppData/Roaming'), path.join(home, 'AppData/Local'), path.join(work, 'tmp')]) fs.mkdirSync(dir, { recursive: true });
    for (let i = 1; i <= WINDOWS_REPOS; i++) {
      fs.mkdirSync(path.join(windowsRepos, `r${i}`, 'worktrees'), { recursive: true });
      execFileSync('git', ['init', '-q', path.join(windowsRepos, `r${i}`)], { windowsHide: true });
    }
    wslRepos = inWsl('mktemp -d /var/tmp/pane-wsl-launch-XXXXXX');
    inWsl(`for i in $(seq ${WSL_REPOS}); do mkdir -p ${wslRepos}/r$i/worktrees && git init -q ${wslRepos}/r$i; done`);

    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PANE_|RUNPANE_|CLAUDE|CODEX_|ELECTRON_RUN_AS_NODE$)/.test(name)));
    Object.assign(env, {
      PANE_DIR: pane, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'),
      TEMP: path.join(work, 'tmp'), TMP: path.join(work, 'tmp'), PANE_DISABLE_OS_INTEGRATION: '1', PANE_DISABLE_TAILSCALE: '1', PANE_TEST_NO_ACTIVATE: '1',
      BENCH_OUT: path.join(work, 'out.json'),
    });
    env.BENCH_WSL_HOME = `${wslRepos}/home`;
    if (process.env.SQLITE) env.SQLITE = path.resolve(process.env.SQLITE);
    const start = (label, extra = {}) => {
      fs.rmSync(env.BENCH_OUT, { force: true });
      const child = spawnSync(createRequire(script)('electron'), [script, `--user-data-dir=${path.join(work, 'profile')}`],
        { env: { ...env, BENCH_APP: apps[label], ...extra }, windowsHide: true, encoding: 'utf8', timeout: 240_000 });
      if (!fs.existsSync(env.BENCH_OUT)) throw new Error(`${label} did not start (${child.status})\n${(child.stdout + child.stderr).slice(-3000)}`);
      return JSON.parse(fs.readFileSync(env.BENCH_OUT, 'utf8'));
    };
    const stopped = async () => {
      for (const deadline = Date.now() + 15 * 60_000; Date.now() < deadline; await sleep(2_000)) {
        // Exits non-zero when nothing runs, so the list decides.
        const running = spawnSync(wsl, ['-l', '--running', '-q'], { encoding: 'utf16le', windowsHide: true });
        if (running.error) throw running.error;
        if (!running.stdout.split(/\r?\n/).includes(distro)) return;
      }
      throw new Error(`${distro} did not stop by itself in 15 minutes; something is using it`);
    };

    start('base', { BENCH_SEED: JSON.stringify([windowsRepos, wslRepos]) });
    addSessions(path.join(pane, 'orchestration-sessions.json'));
    // Once each, uncounted: the first launch installs Pane's files and writes each repository's exclude line.
    for (const label of ['base', 'head']) start(label);
    const results = { base: [], head: [] };
    for (let pair = 1; pair <= Number(process.env.PAIRS ?? 5); pair++) {
      const order = pair % 2 ? ['base', 'head'] : ['head', 'base'];
      const now = {};
      for (const label of order) {
        await stopped();
        now[label] = start(label);
        results[label].push(now[label].ready);
      }
      const show = label => `${label} ${now[label].ready.toFixed(0)} ms (background done at ${now[label].background.toFixed(0)}${now[label].skipped ? ', skill lookup timed out' : ''})`;
      console.log(`pair ${pair}, ${order[0]} first: ${show('base')}, ${show('head')}, ${(now.base.ready / now.head.ready).toFixed(1)}x`);
    }
    const middle = values => { const v = [...values].sort((a, b) => a - b); return (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2; };
    for (const [name, of] of [['median', middle], ['worst', values => Math.max(...values)]]) {
      console.log(`${name}: base ${of(results.base).toFixed(0)} ms, head ${of(results.head).toFixed(0)} ms, ${(of(results.base) / of(results.head)).toFixed(1)}x`);
    }
  } finally {
    if (wslRepos?.startsWith('/var/tmp/pane-wsl-launch-')) inWsl(`rm -rf ${wslRepos}`);
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

/** 102 more Sessions, 21 of them live, so the rest of startup does a normal amount of work. */
function addSessions(file) {
  const store = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { profile } = store.sessions[0];
  for (let i = 0; i < 102; i++) {
    const at = new Date(Date.now() - i * 3_600_000).toISOString();
    store.sessions.push({
      id: `synthetic-${i}`, name: `Session ${i}`, archived: i >= 21, ...(i >= 21 && { archivedAt: at }), isPinned: false, agent: 'claude', launchCommand: '', profile,
      internalSessionId: `__orchestration_session_synthetic-${i}__`, panelIds: Object.fromEntries(['claude', 'codex', 'cursor', 'opencode', 'pi', 'agy'].map(agent => [agent, randomUUID()])),
      goal: 'Synthetic goal '.repeat(20), context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: Array.from({ length: 7 }, () => ({ paneId: randomUUID(), panelIds: [], attachedAt: at })),
      activity: Array.from({ length: 143 }, () => ({ id: randomUUID(), kind: 'updated', message: 'synthetic activity entry '.repeat(5), source: 'agent', at })),
      revision: 1, createdAt: at, updatedAt: at,
    });
  }
  fs.writeFileSync(file, JSON.stringify(store));
}

if (process.env.BENCH_OUT) launch().catch(error => { console.error(error); process.exit(1); });
else await compare();
