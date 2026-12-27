#!/usr/bin/env node
// How quickly the desktop app answers a click, a key and background work, A/B between builds, at the
// size of a busy setup: 24 projects, 96 Panes with 4 tabs each, 100 Sessions (20 of them open).
//
//   node scripts/benchmark-snappiness.mjs --seed                       # once: writes the fixture
//   node scripts/benchmark-snappiness.mjs [--app label=dir ...] [--runs 5] [--only name,name]
//     [--json out.json] [--profile dir] [--verbose]
//
// Build each app first: `pnpm build:frontend && pnpm build:main && pnpm electron:rebuild`. --app is a
// checkout, or a folder with its package.json, main/dist and frontend/dist (default: this checkout). Runs alternate
// between the apps, so machine load hits them alike. Each run is one launch of real Electron on a
// fresh copy of the fixture, with its own PANE_DIR, HOME and Electron profile under
// $PANE_BENCH_DIR (default $PANE_SCRATCH_DIR/perf-bench, else ./.pane/scratch/perf-bench); nothing touches the real ~/.pane.
//
// Every latency runs from the input event's own timestamp to the frame after the first one that shows
// the result. `shown` is that first frame: a reply handled right after it delays the frame after, not
// what the person sees. `task` is main-thread time the renderer spent (CDP Performance.getMetrics), which other
// work on the computer disturbs less than wall time. The window never takes focus.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'package.json'));
const { _electron } = require('@playwright/test');

const { values: args } = parseArgs({
  options: {
    seed: { type: 'boolean', default: false },
    app: { type: 'string', multiple: true },
    runs: { type: 'string', default: '5' },
    only: { type: 'string' },
    json: { type: 'string' },
    profile: { type: 'string' },
    verbose: { type: 'boolean', default: false },
  },
});

const benchDir = path.resolve(process.env.PANE_BENCH_DIR ?? path.join(process.env.PANE_SCRATCH_DIR ?? path.join(root, '.pane', 'scratch'), 'perf-bench'));
const seedDir = path.join(benchDir, 'seed');
const live = path.join(benchDir, 'live');
const reposDir = path.join(benchDir, 'repos');
const paneDir = path.join(live, 'pane');
const home = path.join(live, 'home');

const PROJECTS = 24;
const PANES_PER_PROJECT = 4;
const OPEN_SESSIONS = 20;
const ARCHIVED_SESSIONS = 80;
const TURNS = 60;
const endMark = (name) => `END-MARK-${name}`;

// ---------------------------------------------------------------------------
// The app under test

function appEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(PANE_|RUNPANE_|CLAUDE|AGENT_FARM|CODEX_|ELECTRON_RUN_AS_NODE$)/.test(key) || key.toUpperCase() === 'PATH') continue;
    env[key] = value;
  }
  const inherited = Object.entries(process.env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '';
  const bin = path.join(live, 'bin');
  env.PATH = [bin, ...inherited.split(path.delimiter).filter((entry) => !entry.includes(`${path.sep}.pane${path.sep}bin`))].join(path.delimiter);
  return Object.assign(env, {
    PANE_DIR: paneDir,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    CODEX_HOME: path.join(home, '.codex'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    PANE_DISABLE_OS_INTEGRATION: '1',
    PANE_DISABLE_LAUNCH_INTRO: '1',
    PANE_DISABLE_TAILSCALE: '1',
    PANE_TEST_NO_ACTIVATE: '1',
    PANE_CHAT_TEST_AGENT: path.join(root, 'main', 'src', 'services', 'chatTabs', 'testing', 'scriptedAgent.mjs'),
    // The code people run: the built renderer from its files, and none of a dev launch's extra log files.
    // Analytics never runs outside the installed app; this says so twice.
    NODE_ENV: 'production',
    DO_NOT_TRACK: '1',
  });
}

/** Folders a launch needs; a stand-in `claude` keeps a terminal Session from running the real one. */
function prepareLive() {
  for (const dir of [paneDir, path.join(home, 'AppData', 'Roaming'), path.join(home, 'AppData', 'Local'), path.join(home, '.claude'), path.join(home, '.codex'), path.join(live, 'bin')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(live, 'bin', 'claude'), '#!/bin/sh\necho "2.1.999 (Claude Code)"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(live, 'bin', 'claude.cmd'), '@echo 2.1.999 (Claude Code)\r\n');
}

async function launch(appDir) {
  const spawnedAt = Date.now();
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: [
      appDir,
      `--user-data-dir=${path.join(live, 'electron')}`,
      '--use-mock-keychain', '--password-store=basic',
      // Another window over this one must not stop its frames.
      '--disable-features=CalculateNativeWinOcclusion', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling',
    ],
    env: appEnv(),
  });
  const log = fs.createWriteStream(path.join(benchDir, 'app.log'));
  app.process().stdout?.pipe(log, { end: false });
  app.process().stderr?.pipe(log, { end: false });
  const isMain = (page) => page.url().startsWith('file:') && !page.url().includes('notify.html');
  let page;
  for (const until = Date.now() + 60_000; !(page = app.windows().find(isMain)); await sleep(20)) if (Date.now() > until) throw new Error('Pane opened no window in 60 s. See app.log in the bench folder.');
  await page.waitForFunction(() => !!window.electronAPI?.orchestrationSessions, undefined, { timeout: 60_000 });
  return { app, page, spawnedAt, close: async () => { await app.close().catch(() => undefined); log.end(); } };
}

// ---------------------------------------------------------------------------
// The fixture

const git = (cwd, ...rest) => promisify(execFile)('git', ['-c', 'user.name=bench', '-c', 'user.email=bench@example.invalid', '-c', 'core.autocrlf=false', ...rest], { cwd });

/** Runs `work` over the items, a few at a time. */
async function inParallel(items, limit, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: limit }, async () => { while (queue.length) await work(queue.shift()); }));
}

/** ACP updates the scripted agent replays on session/load: a request, two tool calls and a markdown reply per turn. */
function conversation(turns, mark) {
  const updates = [];
  for (let turn = 0; turn < turns; turn++) {
    updates.push({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: `Turn ${turn}: look at module ${turn % 37} and fix the failing test. Keep the API stable.` } });
    for (const [kind, title] of [['read', `Read src/feature${turn % 11}.ts`], ['execute', `pnpm vitest run src/feature${turn % 11}.test.ts`]]) {
      const toolCallId = `tool-${randomUUID()}`;
      const output = Array.from({ length: 12 }, (_, line) => `${line + 1}  const value${line} = compute(${line}, options);`).join('\n');
      updates.push({ sessionUpdate: 'tool_call', toolCallId, title, kind, status: 'in_progress', rawInput: kind === 'execute' ? { command: title } : { file_path: title.slice(5) } });
      updates.push({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: output } }] });
    }
    updates.push({ sessionUpdate: 'agent_message_chunk', messageId: randomUUID(), content: { type: 'text', text: [
      `I found the problem in **feature${turn % 11}**. The test failed because \`compute\` returned a stale value.`, '',
      '- The cache key ignored `options.locale`.', '- `reset()` cleared the map but not the pending promise.', '',
      '```ts', `export function compute${turn}(input: number, options: Options): number {`, '  return cache.get(`${input}:${options.locale}`) ?? expensive(input, options);', '}', '```', '',
      `Tests pass now (${(turn % 50) + 3} passed). ${turn === turns - 1 ? mark : ''}`,
    ].join('\n') } });
  }
  return updates;
}

const activity = (count, paneIds) => Array.from({ length: count }, (_, index) => ({
  id: randomUUID(),
  kind: index % 2 ? 'idle' : 'working',
  message: `Agent in feature-${index % 40} ${index % 2 ? 'finished its turn and is idle' : 'started working on the next step'}.`,
  at: new Date(Date.now() - (count - index) * 60_000).toISOString(),
  source: 'system',
  paneId: paneIds[index % paneIds.length],
}));

async function seed() {
  const { DatabaseSync } = await import('node:sqlite');
  for (const dir of [seedDir, live, reposDir]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  prepareLive();
  console.log(`Writing ${PROJECTS} repositories with ${PANES_PER_PROJECT} worktrees each...`);
  const repos = Array.from({ length: PROJECTS }, (_, index) => ({ name: `project-${String(index + 1).padStart(2, '0')}`, dir: path.join(reposDir, `project-${String(index + 1).padStart(2, '0')}`) }));
  const panes = repos.flatMap((repo) => Array.from({ length: PANES_PER_PROJECT }, (_, index) => {
    const name = `${repo.name}-feature-${index + 1}`;
    return { id: randomUUID(), name, dir: path.join(repo.dir, 'worktrees', name), repo };
  }));
  await inParallel(repos, 6, async (repo) => {
    fs.mkdirSync(path.join(repo.dir, 'src'), { recursive: true });
    await git(repo.dir, 'init', '-q', '-b', 'main');
    for (let file = 0; file < 20; file++) fs.writeFileSync(path.join(repo.dir, 'src', `file${file}.ts`), `export const value${file} = ${file};\n`.repeat(30));
    fs.writeFileSync(path.join(repo.dir, '.gitignore'), 'worktrees/\n');
    await git(repo.dir, 'add', '.');
    await git(repo.dir, 'commit', '-qm', 'first');
    for (const pane of panes.filter((candidate) => candidate.repo === repo)) {
      await git(repo.dir, 'worktree', 'add', '-q', '-b', pane.name, pane.dir);
      fs.appendFileSync(path.join(pane.dir, 'src', 'file0.ts'), 'export const changed = true;\n');
    }
  });

  console.log('Creating projects and Sessions through the app...');
  const { page, close } = await launch(root);
  const created = await page.evaluate(async ({ repos, sessions }) => {
    const api = window.electronAPI;
    const need = (result) => { if (!result?.success) throw new Error(JSON.stringify(result)); return result.data; };
    await api.config.update({ chatTabsEnabled: true, sessionProfilesEnabled: true, quitBehavior: 'stop-agents', keymapNotice: 'seen' });
    for (const key of ['onboarding_repo_setup', 'hide_welcome', 'onboarding_gh_prompt_shown']) await api.preferences.set(key, 'true');
    const projects = [];
    for (const repo of repos) projects.push(need(await api.projects.create({ name: repo.name, path: repo.dir, active: false })).id);
    await api.uiState.saveExpandedProjects(projects);
    const made = [];
    for (const name of sessions) {
      const { session, panel } = need(await api.orchestrationSessions.create({ name, agent: 'claude' }));
      made.push({ name, id: session.id, panelId: panel.id });
    }
    return { projects, made };
  }, { repos, sessions: Array.from({ length: OPEN_SESSIONS }, (_, index) => `session-${String(index + 1).padStart(2, '0')}`) });
  // Every chat's agent has saved its conversation, which names the Session's folder it runs in.
  const store = path.join(paneDir, 'scripted-agent');
  const stores = () => (fs.existsSync(store) ? fs.readdirSync(store) : []);
  for (const until = Date.now() + 60_000; stores().length < OPEN_SESSIONS; await sleep(200)) if (Date.now() > until) throw new Error(`Only ${stores().length} of ${OPEN_SESSIONS} chats started in 60 s. See app.log in ${benchDir}.`);
  await sleep(1000);
  await close();

  console.log('Writing Panes, tabs, histories and archived Sessions...');
  for (const name of stores()) {
    const file = path.join(store, name);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const session = created.made.find((candidate) => candidate.id === path.basename(saved.cwd));
    saved.updates = conversation(TURNS, endMark(session.name));
    fs.writeFileSync(file, JSON.stringify(saved));
  }
  const db = new DatabaseSync(path.join(paneDir, 'sessions.db'));
  db.exec('BEGIN');
  const addPane = db.prepare("INSERT INTO sessions (id, name, initial_prompt, worktree_name, worktree_path, status, project_id, permission_mode, is_main_repo, worktree_ownership, display_order, tool_type, base_branch, is_favorite, favorite_pinned_at, is_hidden, active_panel_id) VALUES (?, ?, '', ?, ?, 'stopped', ?, 'ignore', 0, 'pane', ?, 'none', 'main', ?, ?, 0, ?)");
  const addPanel = db.prepare('INSERT INTO tool_panels (id, session_id, type, title, state, metadata) VALUES (?, ?, ?, ?, ?, ?)');
  panes.forEach((pane, index) => {
    const now = new Date().toISOString();
    // The Pane's first terminal is its bottom dock; the second is the tab it opens on.
    pane.terminalId = randomUUID();
    const pinned = index % 12 === 0;
    addPane.run(pane.id, pane.name, pane.name, pane.dir, created.projects[repos.indexOf(pane.repo)], index % PANES_PER_PROJECT, pinned ? 1 : 0, pinned ? now : null, pane.terminalId);
    [['explorer', 'Explorer', randomUUID()], ['diff', 'Diff', randomUUID()], ['terminal', 'Terminal', randomUUID()], ['terminal', 'Terminal 2', pane.terminalId]].forEach(([type, title, id], position) => {
      addPanel.run(id, pane.id, type, title, JSON.stringify({ isActive: id === pane.terminalId, hasBeenViewed: false, customState: {} }), JSON.stringify({ createdAt: now, lastActiveAt: now, position, permanent: position < 2 }));
    });
  });
  db.exec('COMMIT');
  db.close();

  const sessionsFile = path.join(paneDir, 'orchestration-sessions.json');
  const data = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
  const owners = created.made.map((session) => data.sessions.find((record) => record.id === session.id));
  owners.forEach((record, index) => {
    const own = panes.slice(index * 3, index * 3 + 3);
    record.isPinned = index < 8;
    record.associations = own.map((pane) => ({ paneId: pane.id, panelIds: [], attachedAt: new Date().toISOString() }));
    record.activity = [...record.activity, ...activity(index < 6 ? 480 : 120, own.map((pane) => pane.id))];
  });
  for (let index = 0; index < ARCHIVED_SESSIONS; index++) {
    const id = `__orchestration_session_${randomUUID()}__`;
    const source = owners[0];
    data.sessions.push({ ...source, id, name: `archived-${index + 1}`, archived: true, archivedAt: new Date().toISOString(), isPinned: false, internalSessionId: `${id}terminal__`,
      panelIds: Object.fromEntries(Object.keys(source.panelIds).map((agent) => [agent, `__orchestration_panel_${id}_${agent}`])),
      associations: [], activity: activity(index < 8 ? 480 : 100, [panes[index].id]) });
  }
  fs.writeFileSync(sessionsFile, JSON.stringify(data));

  await saveFixture({ sessions: created.made, panes: panes.map(({ repo: _repo, ...pane }) => pane) });
}

async function saveFixture(fixture) {
  console.log('Opening each chat once, so Pane keeps its newest messages as it does for any chat that ran...');
  const { page, close } = await launch(root);
  for (const session of fixture.sessions) {
    await page.getByTestId(`orchestration-session-${session.id}`).click();
    await page.locator('[aria-label="Conversation messages"]').filter({ hasText: endMark(session.name) }).first().waitFor({ timeout: 60_000 });
  }
  await sleep(2000);
  await close();
  fs.mkdirSync(seedDir, { recursive: true });
  fs.cpSync(paneDir, path.join(seedDir, 'pane'), { recursive: true });
  fs.cpSync(home, path.join(seedDir, 'home'), { recursive: true });
  fs.writeFileSync(path.join(seedDir, 'fixture.json'), JSON.stringify(fixture, null, 1));
  console.log(`Fixture written to ${seedDir}`);
}

// ---------------------------------------------------------------------------
// Probes

/** In the page: runs `check` every frame from the arming on, and times it from the next input event. */
function installProbes() {
  const shown = (element) => !!element && element.getClientRects().length > 0;
  // Live collections: a selector over the whole document every frame would add to what is measured.
  const screens = document.getElementsByClassName('xterm-screen');
  const boxes = document.getElementsByTagName('textarea');
  const composer = (panelId) => [...boxes].find((box) => box.dataset.chatComposer === panelId);
  /** The conversation beside a message box. */
  const conversation = (box) => {
    for (let element = box?.parentElement; element; element = element.parentElement) {
      const region = element.querySelector('[aria-label="Conversation messages"]');
      if (region) return region;
    }
    return undefined;
  };
  const checks = {
    row: (key) => {
      const row = window.__bench.rows.get(key) ?? [...document.querySelectorAll(`[id^="project-sessions-"] [data-sidebar-key="${CSS.escape(key)}"]`)][0];
      window.__bench.rows.set(key, row);
      return row?.getAttribute('aria-current') === 'page';
    },
    // The Pane's terminal is laid out, drawn, and no loading cover lies over it.
    terminal: (id) => {
      const panel = [...screens].map((screen) => screen.closest('[data-terminal-panel-id]')).find((element) => element?.dataset.terminalPanelId === id);
      return shown(panel) && !panel.querySelector('[data-testid="terminal-activation-mask"]');
    },
    // The Session's own message box is laid out, and the chat's last message is on screen.
    chat: ({ panelId, mark }) => {
      const box = composer(panelId);
      if (!shown(box)) return false;
      const region = conversation(box);
      if (!shown(region) || !region.textContent.includes(mark)) return false;
      const view = region.getBoundingClientRect();
      const last = [...region.querySelectorAll('p, li')].findLast((element) => element.textContent.includes(mark))?.getBoundingClientRect();
      return !!last && last.height > 0 && last.top >= view.top && last.bottom <= view.bottom;
    },
    // New is open, its message box takes typing, and the keyboard is in the page.
    newPage: () => {
      const message = [...boxes].find((box) => box.dataset.testid === 'create-new-message');
      const page = message?.closest('[data-testid="create-new-page"]');
      return shown(message) && !message.disabled && page.contains(document.activeElement) && document.activeElement !== page;
    },
    // The sent text is in a conversation on screen.
    text: (text) => [...boxes].some((box) => box.dataset.chatComposer && shown(box) && conversation(box)?.textContent.includes(text)),
  };
  window.__bench = {
    rows: new Map(),
    arm(name, arg, first) {
      const state = { done: false };
      const input = (event) => { state.input ??= event.timeStamp; };
      for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, input, { capture: true, once: true });
      const started = performance.now();
      const tick = () => {
        const now = performance.now();
        if (state.input !== undefined) {
          if (first && state.first === undefined && checks[first.name](first.arg)) state.first = now;
          if (state.seen === undefined) { if (checks[name](arg)) state.seen = now; }
          else state.painted = now;
        }
        if (state.painted === undefined && now - started < 90_000) { requestAnimationFrame(tick); return; }
        for (const type of ['pointerdown', 'keydown']) window.removeEventListener(type, input, { capture: true });
        state.done = true;
      };
      requestAnimationFrame(tick);
      this.state = state;
    },
    /** Gaps between frames, and tasks of 50 ms and up, until `stop`. */
    frames() {
      const gaps = []; const long = [];
      const observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) long.push(entry.duration); });
      observer.observe({ type: 'longtask' });
      let last; let on = true;
      const tick = (now) => { if (last !== undefined) gaps.push(now - last); last = now; if (on) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      this.stop = () => { on = false; observer.disconnect(); return { gaps, long }; };
    },
    /** Each keydown to the frame after the one that drew it. */
    keys() {
      const times = [];
      const listener = (event) => { const at = event.timeStamp; requestAnimationFrame(() => requestAnimationFrame(() => times.push(performance.now() - at))); };
      window.addEventListener('keydown', listener, true);
      this.stopKeys = () => { window.removeEventListener('keydown', listener, true); return times; };
    },
  };
}

/** Puts the fixture back as it was. The Sessions' folders hold thousands of small files no run changes, so they stay. */
function restoreFixture() {
  prepareLive();
  const seeded = path.join(seedDir, 'pane');
  // Windows keeps a just-closed app's files for a moment.
  const remove = (target) => fs.rmSync(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  remove(path.join(live, 'electron'));
  for (const name of fs.readdirSync(paneDir)) if (name !== 'sessions') remove(path.join(paneDir, name));
  for (const name of fs.readdirSync(seeded)) if (name !== 'sessions') fs.cpSync(path.join(seeded, name), path.join(paneDir, name), { recursive: true });
  const folders = path.join(paneDir, 'sessions');
  fs.mkdirSync(folders, { recursive: true });
  const kept = new Set(fs.readdirSync(path.join(seeded, 'sessions')));
  for (const name of fs.readdirSync(folders)) if (!kept.has(name)) remove(path.join(folders, name));
  for (const name of kept) if (!fs.existsSync(path.join(folders, name))) fs.cpSync(path.join(seeded, 'sessions', name), path.join(folders, name), { recursive: true });
}

const results = [];

/** One launch of one app: every scenario, its samples pushed to `results`. */
async function run(app, index, fixture) {
  restoreFixture();
  const wanted = args.only?.split(',');
  const on = (name) => !wanted || wanted.includes(name);
  const record = (scenario, sample) => { results.push({ app: app.label, run: index, scenario, ...sample }); };

  // How fast the computer itself starts a small program now: a busy spell shows here for both apps.
  for (let start = 0; start < 5; start++) {
    const before = performance.now();
    await git(benchDir, '--version');
    record('computer', { ms: performance.now() - before });
  }
  const { app: electron, page, spawnedAt, close } = await launch(app.dir);
  page.setDefaultTimeout(10_000);
  try {
    await page.waitForSelector(`[id^="project-sessions-"] [data-sidebar-key="pane-${fixture.panes.at(-1).id}"]`, { timeout: 30_000 });
    const boot = await page.evaluate(() => ({ now: performance.timeOrigin + performance.now(), nav: performance.timeOrigin, fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime }));
    record('launch', { ms: boot.now - spawnedAt, first: boot.nav + (boot.fcp ?? NaN) - spawnedAt, renderer: boot.now - boot.nav });

    await page.evaluate(installProbes);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const taskMs = async () => (await cdp.send('Performance.getMetrics')).metrics.find((metric) => metric.name === 'TaskDuration').value * 1000;
    if (args.profile) await cdp.send('Profiler.enable');
    // Main's side: how late its event loop runs, and what each IPC call costs.
    await electron.evaluate(({ ipcMain, BrowserWindow }) => {
      const { Session } = process.getBuiltinModule('node:inspector');
      const inspector = new Session();
      inspector.connect();
      const { monitorEventLoopDelay } = process.getBuiltinModule('node:perf_hooks');
      const loop = monitorEventLoopDelay({ resolution: 5 });
      loop.enable();
      const calls = new Map(); const events = new Map();
      const add = (map, key, ms, bytes) => { const entry = map.get(key) ?? { n: 0, ms: 0, bytes: 0 }; entry.n += 1; entry.ms += ms; entry.bytes += bytes; map.set(key, entry); };
      for (const [channel, handler] of ipcMain._invokeHandlers) {
        ipcMain._invokeHandlers.set(channel, async (...rest) => {
          const start = performance.now();
          const answer = await handler(...rest);
          // oxlint-disable-next-line anti-slop/no-runtime-typeof -- The bridge's arguments: the command's name is the first string.
          const named = channel === 'daemon:invoke' ? rest.slice(1).find((part) => typeof part === 'string') ?? rest[1]?.channel : channel;
          add(calls, named ?? channel, performance.now() - start, 0);
          return answer;
        });
      }
      for (const window of BrowserWindow.getAllWindows()) {
        const send = window.webContents.send.bind(window.webContents);
        window.webContents.send = (channel, ...rest) => { add(events, channel, 0, 0); send(channel, ...rest); };
      }
      globalThis.__bench = {
        reset() { loop.reset(); calls.clear(); events.clear(); },
        profile: (on) => new Promise((resolve) => {
          if (on) inspector.post('Profiler.enable', () => inspector.post('Profiler.start', () => resolve()));
          else inspector.post('Profiler.stop', (_error, result) => resolve(JSON.stringify(result.profile)));
        }),
        read: () => ({ loopP95: loop.percentile(95) / 1e6 - 5, loopMax: loop.max / 1e6 - 5, calls: Object.fromEntries(calls), events: Object.fromEntries(events) }),
      };
    });
    /** Runs a scenario's steps, with the renderer's task time, main's loop delay and IPC around them. */
    const scenario = async (name, steps) => {
      if (!on(name)) return;
      await electron.evaluate(() => globalThis.__bench.reset());
      if (args.profile) {
        await electron.evaluate(() => globalThis.__bench.profile(true));
        await cdp.send('Profiler.start');
      }
      const started = Date.now();
      const before = await taskMs();
      const samples = await steps();
      if (args.verbose) console.log(`  ${name}: ${((Date.now() - started) / 1000).toFixed(1)} s`);
      const task = (await taskMs()) - before;
      if (args.profile) {
        fs.mkdirSync(args.profile, { recursive: true });
        fs.writeFileSync(path.join(args.profile, `${app.label}-${name}.cpuprofile`), JSON.stringify((await cdp.send('Profiler.stop')).profile));
        fs.writeFileSync(path.join(args.profile, `${app.label}-${name}-main.cpuprofile`), await electron.evaluate(() => globalThis.__bench.profile(false)));
      }
      const main = await electron.evaluate(() => globalThis.__bench.read());
      record(`${name}:total`, { task: task / Math.max(1, samples), ...main });
    };
    /** Arms the probe, runs the input and waits for the result to be painted. */
    const timed = async (name, check, arg, input, first) => {
      await page.evaluate(({ check, arg, first }) => window.__bench.arm(check, arg, first), { check, arg, first });
      const before = await taskMs();
      await input();
      await page.waitForFunction(() => window.__bench.state.done, undefined, { polling: 30, timeout: 100_000 });
      const state = await page.evaluate(() => window.__bench.state);
      const sample = { ms: state.painted === undefined ? NaN : state.painted - state.input, shown: state.seen - state.input, first: state.first === undefined ? undefined : state.first - state.input };
      await sleep(250);
      record(name, { ...sample, task: (await taskMs()) - before });
    };
    const click = async (locator) => { await locator.scrollIntoViewIfNeeded(); await locator.click(); };

    // Startup work (git status of every Pane, chat agents) settles first; its own cost is `startup:total`.
    await scenario('startup', async () => { await sleep(12_000); return 1; });

    const paneRow = (pane) => page.locator(`[id^="project-sessions-"] [data-sidebar-key="pane-${pane.id}"]`);
    const openPane = (name, pane) => timed(name, 'terminal', pane.terminalId, () => click(paneRow(pane)), { name: 'row', arg: `pane-${pane.id}` });
    const panes = fixture.panes.filter((_, position) => position % 4 === 1).slice(1, 6);
    await scenario('pane-first', async () => { for (const pane of panes) await openPane('pane-first', pane); return panes.length; });
    await scenario('pane-again', async () => { for (let visit = 0; visit < 10; visit++) await openPane('pane-again', panes[visit % panes.length]); return 10; });

    const sessionRow = (session) => page.getByTestId(`orchestration-session-${session.id}`);
    const openSession = (name, session) => timed(name, 'chat', { panelId: session.panelId, mark: endMark(session.name) }, () => click(sessionRow(session)));
    const sessions = fixture.sessions.slice(0, 5);
    await scenario('session-first', async () => { for (const session of sessions) await openSession('session-first', session); return sessions.length; });
    await scenario('session-again', async () => { for (let visit = 0; visit < 10; visit++) await openSession('session-again', sessions[visit % sessions.length]); return 10; });

    await scenario('new', async () => {
      for (let visit = 0; visit < 8; visit++) {
        await timed('new', 'newPage', null, () => page.locator('[data-sidebar-key="new"]').click());
        await page.keyboard.press('Escape');
        await page.locator('[data-testid="create-new-page"]').waitFor({ state: 'detached', timeout: 10_000 });
      }
      return 8;
    });

    await scenario('typing', async () => {
      await click(sessionRow(sessions[0]));
      const composer = page.locator(`textarea[data-chat-composer="${sessions[0].panelId}"]`);
      await composer.click();
      await page.evaluate(() => { window.__bench.keys(); });
      await page.keyboard.type('Please look at the failing test in module 12 and fix', { delay: 40 });
      await sleep(200);
      for (const ms of await page.evaluate(() => window.__bench.stopKeys())) record('typing', { ms });
      await composer.fill('');
      return 52;
    });

    await scenario('send', async () => {
      const composer = page.locator(`textarea[data-chat-composer="${sessions[0].panelId}"]`);
      for (let message = 0; message < 4; message++) {
        const text = `Bench message ${index}-${message}`;
        await composer.click();
        await page.keyboard.type(text);
        await sleep(100);
        await timed('send', 'text', text, () => page.keyboard.press('Enter'));
        await page.locator('[aria-label="Conversation messages"]').filter({ hasText: `You said: ${text}` }).first().waitFor({ timeout: 20_000 });
        await sleep(200);
      }
      return 4;
    });

    await scenario('chat-stream', async () => {
      await click(sessionRow(sessions[0]));
      const composer = page.locator(`textarea[data-chat-composer="${sessions[0].panelId}"]`);
      await composer.fill('bench-stream');
      await sleep(300);
      await page.evaluate(() => window.__bench.frames());
      await composer.press('Enter');
      await page.locator('[aria-label="Conversation messages"]').filter({ hasText: 'Stream complete.' }).first().waitFor({ timeout: 30_000 });
      const { gaps, long } = await page.evaluate(() => window.__bench.stop());
      for (const ms of gaps) record('chat-stream-frame', { ms });
      record('chat-stream-long', { ms: long.reduce((total, ms) => total + ms, 0) });
      return 1;
    });

    await scenario('create', async () => {
      for (let made = 0; made < 2; made++) {
        const text = `Bench Session ${index}-${made}`;
        await page.locator('[data-sidebar-key="new"]').click();
        await page.getByTestId('create-new-message').click();
        await page.keyboard.type(text);
        await sleep(200);
        await timed('create', 'text', text, () => page.keyboard.press('Enter'));
        await sleep(500);
      }
      return 2;
    });

    // The terminal on screen prints 20,000 lines while other Panes' statuses change.
    await scenario('stream', async () => {
      await openPane('stream-open', panes[0]);
      await page.locator(`[data-terminal-panel-id="${panes[0].terminalId}"]`).click();
      await page.keyboard.type('for i in $(seq 1 20000); do echo "line $i of some build output, with a path src/feature/file.ts and a time 12:34:56"; done; echo all-done');
      await page.evaluate(() => { window.__bench.frames(); });
      await page.keyboard.press('Enter');
      await sleep(4000);
      const { gaps, long } = await page.evaluate(() => window.__bench.stop());
      for (const ms of gaps) record('stream-frame', { ms });
      record('stream-long', { ms: long.reduce((total, ms) => total + ms, 0) });
      return 1;
    });
  } finally {
    await close();
  }
}

function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : NaN;
}
const show = (value) => (Number.isFinite(value) ? value.toFixed(value < 10 ? 1 : 0) : '-').padStart(7);

function report(labels) {
  const scenarios = [...new Set(results.map((result) => result.scenario))];
  console.log(`\n${'scenario'.padEnd(22)}${'app'.padEnd(10)}${'n'.padStart(5)}${'p50'.padStart(8)}${'p95'.padStart(8)}${'shown50'.padStart(8)}${'first50'.padStart(8)}${'task50'.padStart(8)}${'loop95'.padStart(8)}${'loopMax'.padStart(8)}`);
  for (const scenario of scenarios) {
    for (const label of labels) {
      const rows = results.filter((result) => result.scenario === scenario && result.app === label);
      const column = (key) => rows.map((row) => row[key]);
      console.log(`${scenario.padEnd(22)}${label.padEnd(10)}${String(rows.length).padStart(5)} ${show(percentile(column('ms'), 50))} ${show(percentile(column('ms'), 95))} ${show(percentile(column('shown'), 50))} ${show(percentile(column('first'), 50))} ${show(percentile(column('task'), 50))} ${show(percentile(column('loopP95'), 50))} ${show(percentile(column('loopMax'), 50))}`);
    }
  }
}

async function main() {
  const fixtureFile = path.join(seedDir, 'fixture.json');
  if (!fs.existsSync(fixtureFile)) throw new Error(`No fixture in ${seedDir}. Run this script with --seed first.`);
  const fixture = JSON.parse(fs.readFileSync(fixtureFile, 'utf8'));
  const apps = (args.app ?? [`this=${root}`]).map((value) => {
    const [label, dir] = value.split('=');
    if (!label || !dir) throw new Error(`--app takes label=dir, not ${value}`);
    const app = { label, dir: path.resolve(dir) };
    for (const file of ['package.json', 'frontend/dist/index.html', 'main/dist/main/src/index.js']) if (!fs.existsSync(path.join(app.dir, file))) throw new Error(`${label} is not built: ${path.join(app.dir, file)} is missing. Run \`pnpm build:frontend && pnpm build:main\` there.`);
    return app;
  });
  for (let index = 0; index < Number(args.runs); index++) {
    // The app that goes first changes each round, so neither always gets the warmer computer.
    for (const app of index % 2 ? [...apps].reverse() : apps) {
      const started = Date.now();
      await run(app, index, fixture);
      console.log(`run ${index + 1}/${args.runs} ${app.label}: ${((Date.now() - started) / 1000).toFixed(0)} s`);
      if (args.json) fs.writeFileSync(args.json, JSON.stringify(results));
    }
  }
  report(apps.map((app) => app.label));
}

export { benchDir, conversation, endMark, launch, live, paneDir, restoreFixture, saveFixture, seedDir };

if (import.meta.main) {
  await (args.seed ? seed() : main());
  process.exit(0);
}
