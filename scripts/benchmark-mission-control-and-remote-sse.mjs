// Main-process work for a Mission Control poll and for sending terminal output to phones.
//   node scripts/benchmark-mission-control-and-remote-sse.mjs origin/main      # that commit against the working tree
//   node scripts/benchmark-mission-control-and-remote-sse.mjs origin/main 31   # 31 rounds (default 15)
//
// Bundles the real snapshot handler, terminal manager, panel store and HTTP
// server from both versions (no build needed). Rounds alternate which version
// goes first. Needs better-sqlite3 built for Node: pnpm node:rebuild.
//   Mission Control: one mission-control:snapshots call. Live tiles come from
//     real emulator workers, and one of them prints before every poll. Stopped
//     tiles have a saved screen and a history in an in-memory SQLite database.
//   Remote output: one second of terminal:output events through the HTTP
//     server's event sink, with clients connected over HTTP. This is the time
//     the main process is busy sending, not the time until a phone draws.
// Both versions must return the same tiles and deliver the same events.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Worker } from 'node:worker_threads';
import { buildSync } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'main/package.json'));
const [ref, roundsArg = '15'] = process.argv.slice(2);
const rounds = Number(roundsArg);
if (!ref || !(rounds > 0)) {
  console.error('Usage: node scripts/benchmark-mission-control-and-remote-sse.mjs <commit> [rounds]');
  process.exit(1);
}
const WARMUP_ROUNDS = 4;

// Stands in for the parts of Electron the imports touch while loading.
const nothing = new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => '' : nothing), apply: () => nothing, construct: () => nothing });

const bundle = options => buildSync({
  ...options, bundle: true, platform: 'node', format: 'cjs', write: false, outdir: 'unused', logLevel: 'error',
  nodePaths: [path.join(root, 'main/node_modules'), path.join(root, 'node_modules')],
  external: ['electron', 'better-sqlite3-multiple-ciphers', '@lydell/node-pty', 'koffi', 'chokidar', '@greenfieldco/agent-farm'],
  loader: { '.node': 'empty' },
}).outputFiles[0].text;

function load(options, dirname = root) {
  const module = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', '__filename', bundle(options))(
    module, module.exports, id => (id === 'electron' ? nothing : require(id)), dirname, path.join(root, 'bundle.cjs'));
  return module.exports;
}

const { windowsProgramToStart } = load({ entryPoints: [path.join(root, 'main/src/utils/windowsProgram.ts')] });
const run = (program, cwd, args, options) => execFileSync(windowsProgramToStart(program, { cwd }), args, { cwd, maxBuffer: 1 << 30, ...options });

function loadVersion(source, i) {
  const from = path.join(source, 'main/src');
  // Loading the managers opens Pane's database.
  process.env.PANE_DIR = path.join(dir, `pane-${i}`);
  const code = load({
    stdin: {
      resolveDir: from, loader: 'ts',
      contents: `export { registerMissionControlHandlers } from './ipc/missionControl';
        export { panelManager } from './services/panelManager';
        export { terminalPanelManager } from './services/terminalPanelManager';
        export { TerminalEmulatorHostConnection } from './services/terminalEmulatorClient';
        export { PanelBufferStore } from './database/panelBuffers';
        export { PaneCommandRegistry } from './daemon/commandRegistry';
        export { PaneRemoteHttpApiServer } from './daemon/httpApiServer';
        export { hashRemoteDaemonToken } from './daemon/auth';
        export { databaseService } from './services/database';
        export { createDefaultRemoteDaemonConfig } from '../../shared/types/remoteDaemon';`,
    },
  }, path.join(from, 'database'));
  const worker = new Worker(bundle({ entryPoints: [path.join(from, 'services/terminalEmulatorHost.ts')] }), { eval: true, workerData: 'pane-terminal-emulators' });
  const emulators = new code.TerminalEmulatorHostConnection(worker);
  // The connection lets the process exit; the benchmark has to wait for replies.
  worker.ref();
  return { code, worker, emulators };
}

const median = values => [...values].sort((a, b) => a - b)[values.length >> 1];
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Times `measure(version, round)` on both versions and prints one row. */
async function compare(name, count, { prepare = () => {}, measure }) {
  const times = [[], []];
  for (let round = -WARMUP_ROUNDS; round < count; round += 1) {
    await prepare(round);
    const results = [];
    for (const v of round % 2 ? [1, 0] : [0, 1]) {
      const { ms, result } = await measure(v, round);
      results[v] = result;
      if (round >= 0) times[v].push(ms);
    }
    if (!isDeepStrictEqual(results[0], results[1])) throw new Error(`${name}: the versions gave different results in round ${round}`);
  }
  const cells = [median, mean].flatMap(of => {
    const [before, after] = times.map(of);
    return [before.toFixed(2), after.toFixed(2), `${(before / after).toFixed(1)}x`];
  });
  print([name.padEnd(56), ...cells.map(cell => cell.padStart(9))].join(''));
}

const heading = title => print(['', [title.padEnd(56), ...['before', 'after', 'median', 'before', 'after', 'mean'].map(h => h.padStart(9))].join('')].join('\n'));

// ---- Mission Control ----

const history = lines => Array.from({ length: lines }, (_, i) =>
  `✔ Build ${i}  src/services/terminalPanelManager.ts  finished validation of streamed response after updating the tab`).join('\r\n');
const screen = (word, pane) => Array.from({ length: 32 }, (_, line) => `${word} ${pane} line ${line}  ${'src/services/terminalStateEmulator.ts       '.repeat(2)}`).join('\n');

async function missionControl(versions) {
  const Database = require('better-sqlite3-multiple-ciphers');
  const db = new Database(':memory:');
  const schema = fs.readFileSync(path.join(root, 'main/src/database/schema.sql'), 'utf8');
  db.exec(`CREATE TABLE tool_panels (id TEXT PRIMARY KEY); ${schema.match(/CREATE TABLE IF NOT EXISTS panel_buffers [^;]+;/)[0]}`);
  const ids = Array.from({ length: 64 }, (_, i) => `panel-${i}`);
  for (const id of ids) db.prepare('INSERT INTO tool_panels VALUES (?)').run(id);

  const sides = await Promise.all(versions.map(async ({ code, emulators }) => {
    const store = new code.PanelBufferStore(db);
    const registry = new code.PaneCommandRegistry();
    code.registerMissionControlHandlers({ handle() {} }, { databaseService: { getPanelBuffers: id => store.get(id) } }, registry);
    const terminals = ids.map((id, i) => {
      const screenEmulator = emulators.createEmulator(120, 36);
      screenEmulator.write(screen('live', i).replaceAll('\n', '\r\n'));
      return { panelId: id, screenEmulator, pty: { cols: 120, rows: 36 }, scrollbackBuffer: 'raw', lastActivity: new Date(0) };
    });
    await Promise.all(terminals.map(terminal => terminal.screenEmulator.refresh()));
    return { store, registry, terminals, panels: code.panelManager.panels, running: code.terminalPanelManager.terminals };
  }));

  heading('Mission Control, one poll (ms)');
  for (const { name, tiles, running, lines, saved = true, resize = false } of [
    { name: '64 tiles, 4 live', tiles: 64, running: 4, lines: 1600 },
    { name: '20 tiles, 4 live', tiles: 20, running: 4, lines: 1600 },
    { name: '20 tiles, all stopped', tiles: 20, running: 0, lines: 1600 },
    { name: 'control: 20 tiles, all live', tiles: 20, running: 20, lines: 1600 },
    { name: 'control: 20 stopped, no saved screen', tiles: 20, running: 0, lines: 1600, saved: false },
    { name: 'control: 64 tiles, 4 live, tile size changes every poll', tiles: 64, running: 4, lines: 1600, resize: true },
  ]) {
    const shown = ids.slice(0, tiles);
    for (const [i, id] of shown.entries()) {
      sides[0].store.apply(id, { scrollback: history(lines), serialized: null, alternate: null });
      for (const side of sides) {
        side.panels.set(id, { id, state: { customState: { isCliPanel: true, agentType: 'claude', screenText: saved ? screen('saved', i) : '', dimensions: { cols: 120, rows: 36 } } } });
        if (i < running) side.running.set(id, side.terminals[i]);
        else side.running.delete(id);
      }
    }
    await compare(name, rounds, {
      prepare: async round => {
        if (!running) return;
        for (const side of sides) {
          side.terminals[0].screenEmulator.write(`\r\nstep ${round}`);
          await side.terminals[0].screenEmulator.refresh();
        }
      },
      measure: async (v, round) => {
        const start = performance.now();
        const answer = await sides[v].registry.invoke('mission-control:snapshots', [{ panelIds: shown, maxLines: resize && round % 2 ? 40 : 16 }]);
        const ms = performance.now() - start;
        if (!answer.success || answer.data.snapshots.length !== tiles) throw new Error(`${name}: ${answer.error ?? 'a tile is missing'}`);
        if (running && !answer.data.snapshots[0].text.endsWith(`step ${round}`)) throw new Error(`${name}: the live tile is out of date`);
        return { ms, result: answer.data.snapshots };
      },
    });
  }
  db.close();
}

// ---- Remote output ----

const output = length => ('\x1b[?2026h\x1b[H' + Array.from({ length: 1000 }, (_, i) =>
  `\x1b[${i % 42 + 1};1H\x1b[32m  check ${i} src/services/terminalPanelManager.ts   streaming output for build  ✔\x1b[0m`).join('')).slice(0, length - 8) + '\x1b[?2026l';

async function startRemote({ code }) {
  const TOKEN = 'benchmark-token';
  const remoteDaemon = code.createDefaultRemoteDaemonConfig();
  Object.assign(remoteDaemon.host.config, { enabled: true, listenHost: '127.0.0.1', listenPort: 0 });
  remoteDaemon.host.clients = [{ id: 'phone', label: 'Phone', createdAt: '2026-01-01T00:00:00.000Z', tokenHash: code.hashRemoteDaemonToken(TOKEN) }];
  const registry = new code.PaneCommandRegistry();
  registry.register('terminal:setVisibility', async () => true);
  const server = new code.PaneRemoteHttpApiServer(registry, { getConfig: () => ({ remoteDaemon }) });
  await server.start();
  const { host, port } = server.getAddress();
  const headers = { Authorization: `Bearer ${TOKEN}` };

  return {
    stop: () => server.stop(),
    send: event => server.getEventSink().send('terminal:output', event),
    async connect(runtime, visiblePanel) {
      const response = await new Promise((resolve, reject) => {
        http.get({ host, port, path: '/events', headers: { ...headers, 'X-Pane-Remote-Runtime-Id': runtime } }, resolve).once('error', reject);
      });
      if (response.statusCode !== 200) throw new Error(`/events answered ${response.statusCode}`);
      let buffer = '';
      let events = [];
      let wake = () => {};
      response.setEncoding('utf8');
      response.on('data', chunk => {
        buffer += chunk;
        const frames = buffer.split('\n\n');
        buffer = frames.pop();
        for (const frame of frames) {
          if (!frame.startsWith('event: daemon-event\n')) continue;
          const { timestamp: _timestamp, ...event } = JSON.parse(frame.slice(frame.indexOf('data: ') + 6));
          events.push(event);
        }
        wake();
      });
      if (visiblePanel) {
        const answer = await fetch(`http://${host}:${port}/invoke`, {
          method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel: 'terminal:setVisibility', args: [visiblePanel, true, 'viewer'], runtimeId: runtime }),
        });
        if (!answer.ok) throw new Error(`terminal:setVisibility answered ${answer.status}`);
      }
      return {
        close: () => response.destroy(),
        /** Everything delivered so far. Output that names no panel reaches every client, so it marks the end. */
        async take() {
          while (events.at(-1)?.args[0].data !== 'end') await new Promise(resolve => { wake = resolve; });
          const taken = events;
          events = [];
          return taken;
        },
      };
    },
  };
}

async function remoteOutput(versions) {
  heading('Remote output, one second of events (ms)');
  for (const { name, hidden, length = 28_000, watched = 30, clients = [['phone', 'panel-0']] } of [
    { name: '20 hidden terminals, 1 watched', hidden: 20 },
    { name: '60 hidden terminals, 1 watched', hidden: 60 },
    { name: '20 hidden terminals, none printing on screen', hidden: 20, watched: 0 },
    { name: '20 hidden terminals, small batches, 1 watched', hidden: 20, length: 8192 },
    { name: 'control: no hidden terminals, 1 watched', hidden: 0 },
    { name: 'control: a client that never reported its panels', hidden: 20, clients: [['old-client']] },
  ]) {
    const servers = await Promise.all(versions.map(startRemote));
    const streams = await Promise.all(servers.map(server => Promise.all(clients.map(client => server.connect(...client)))));
    // A hidden terminal sends four times a second; the watched one sends 30 times.
    const events = [];
    for (let tick = 0; tick < 4; tick += 1) {
      for (let i = 1; i <= hidden; i += 1) events.push({ sessionId: 's', panelId: `panel-${i}`, output: output(length) });
      for (let i = tick; i < watched; i += 4) events.push({ sessionId: 's', panelId: 'panel-0', output: output(2048) });
    }
    const expected = clients[0][1] ? watched : events.length;
    await compare(name, rounds * 3, {
      measure: async v => {
        const start = performance.now();
        for (const event of events) servers[v].send(event);
        const ms = performance.now() - start;
        servers[v].send({ sessionId: 's', data: 'end' });
        const result = await Promise.all(streams[v].map(stream => stream.take()));
        for (const received of result) if (received.length !== expected + 1) throw new Error(`${name}: ${received.length - 1} events arrived, not ${expected}`);
        return { ms, result };
      },
    });
    for (const stream of streams.flat()) stream.close();
    await Promise.all(servers.map(server => server.stop()));
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-mission-control-'));
const print = console.log;
let exitCode = 0;
let versions = [];
try {
  const commit = run('git', root, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).toString().trim();
  const source = path.join(dir, 'source');
  fs.mkdirSync(source);
  run('tar', source, ['-xf', '-'], { input: run('git', root, ['archive', '--format=tar', commit, 'main/src', 'main/tsconfig.json', 'shared', 'packages/runpane/src']) });
  // The managers log what they do.
  console.log = console.info = console.warn = () => {};
  versions = [source, root].map(loadVersion);
  print(`before = ${commit.slice(0, 9)}, after = working tree; node ${process.version}, ${process.platform}`);
  await missionControl(versions);
  await remoteOutput(versions);
  print('\nboth versions returned the same tiles and delivered the same events');
} catch (error) {
  console.error(error);
  exitCode = 1;
} finally {
  await Promise.all(versions.map(({ code, worker }) => { code.databaseService.close(); return worker.terminate(); }));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(exitCode);
