// Time to read a terminal's screen for a Pane that is shown again.
//   node scripts/benchmark-terminal-restore-reuse.mjs              # the working tree
//   node scripts/benchmark-terminal-restore-reuse.mjs origin/main  # that commit against the working tree
//
// Bundles the emulator client and its worker straight from main/src (no build
// needed). Each version gets its own worker thread and the same terminals. A
// round visits every terminal in turn and times the two reads that showing it
// makes; structuredClone stands in for the IPC copy to the renderer. Versions
// take turns going first, and every snapshot must be byte-identical between them.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROUNDS = 9;
const SCENARIOS = [
  { name: '6 quiet, 1,600 lines', panes: 6, lines: 1600 },
  { name: '8 quiet, 2,400 lines', panes: 8, lines: 2400 },
  { name: '6 all writing, 1,600 lines', panes: 6, lines: 1600, writing: true },
  { name: '6 first visit, 1,600 lines', panes: 6, lines: 1600, cold: true },
];

const requireFromMain = createRequire(path.join(root, 'main/package.json'));
async function bundle(entry, commit) {
  const fromCommit = {
    name: 'from-commit',
    setup: ({ onLoad }) => onLoad({ filter: /\.ts$/ }, ({ path: file }) => ({
      contents: git('show', `${commit}:${path.relative(root, file).replaceAll('\\', '/')}`), loader: 'ts',
    })),
  };
  const result = await build({
    entryPoints: [path.join(root, 'main/src', entry)], bundle: true, platform: 'node', format: 'cjs', write: false,
    plugins: commit ? [fromCommit] : [],
  });
  return result.outputFiles[0].text;
}
function load(code) {
  const module = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', code)(module, module.exports, requireFromMain, root);
  return module.exports;
}

const { windowsProgramToStart } = load(await bundle('utils/windowsProgram.ts'));
const git = (...args) => execFileSync(windowsProgramToStart('git', { cwd: root }), args, { cwd: root, encoding: 'utf8' });

/** One version's emulator connection, on its own worker thread. */
async function start(commit) {
  const client = load(await bundle('services/terminalEmulatorClient.ts', commit));
  const worker = new Worker(await bundle('services/terminalEmulatorHost.ts', commit), { eval: true, workerData: 'pane-terminal-emulators' });
  const connection = new client.TerminalEmulatorHostConnection(worker);
  // The connection lets the process exit; the benchmark has to wait for replies.
  worker.ref();
  return { worker, connection };
}

const history = (pane, lines) => Array.from({ length: lines }, (_, i) =>
  `\x1b[32m✔\x1b[0m pane ${pane} build ${i}  src/services/terminalPanelManager.ts  passed terminal screen tests in 15 ms`).join('\r\n');

function stats(times) {
  const sorted = [...times].sort((a, b) => a - b);
  return { median: sorted[sorted.length >> 1], mean: times.reduce((sum, t) => sum + t, 0) / times.length };
}

async function measure(versions, { panes, lines, writing, cold }) {
  const times = versions.map(() => []);
  let terminals = [];
  const open = async () => {
    terminals = versions.map(({ connection }) => Array.from({ length: panes }, () => connection.createEmulator(120, 36)));
    for (const list of terminals) list.forEach((terminal, pane) => terminal.write(history(pane, lines)));
    // Parsing the history is not part of a visit.
    for (const list of terminals) await Promise.all(list.map(terminal => terminal.refresh()));
  };
  const close = () => Promise.all(terminals.flat().map(terminal => {
    terminal.dispose();
    return terminal.restoreSnapshot();
  }));

  // Round 0 is every terminal's first visit: untimed, except for the cold control.
  for (let round = 0; round < ROUNDS; round += 1) {
    if (round === 0 || cold) {
      await close();
      await open();
    }
    for (let pane = 0; pane < panes; pane += 1) {
      const order = versions.map((_, v) => v);
      if ((round + pane) % 2) order.reverse();
      const seen = [];
      for (const v of order) {
        const terminal = terminals[v][pane];
        if (writing) terminal.write(`\r\nupdate ${round}`);
        const began = performance.now();
        const first = structuredClone(await terminal.restoreSnapshot());
        const second = structuredClone(await terminal.restoreSnapshot());
        const took = performance.now() - began;
        if (round > 0 || cold) times[v].push(took);
        seen.push(JSON.stringify(first), JSON.stringify(second));
      }
      if (new Set(seen).size !== 1) throw new Error(`Snapshots of pane ${pane} differ in round ${round}`);
      const last = writing ? `update ${round}` : `pane ${pane} build ${lines - 1} `;
      if (!seen[0].includes(last)) throw new Error(`The snapshot of pane ${pane} is missing "${last}"`);
    }
  }
  await close();
  return times.map(stats);
}

const ref = process.argv[2];
const versions = [];
try {
  if (ref) {
    const commit = git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
    versions.push(await start(commit));
    console.log(`before = ${commit.slice(0, 9)}, after = working tree`);
  }
  versions.push(await start());
  console.log(`node ${process.version}, ms for the two reads of one visit`);
  console.log('terminals'.padEnd(28) + ['measure', ...(ref ? ['before', 'after', 'speedup'] : ['time'])].map(h => h.padStart(10)).join(''));
  for (const scenario of SCENARIOS) {
    const results = await measure(versions, scenario);
    for (const measureName of ['median', 'mean']) {
      const values = results.map(result => result[measureName]);
      const cells = [measureName, ...values.map(value => value.toFixed(3))];
      if (ref) cells.push(`${(values[0] / values[1]).toFixed(1)}x`);
      console.log(scenario.name.padEnd(28) + cells.map(cell => cell.padStart(10)).join(''));
    }
  }
  if (ref) console.log('every snapshot was byte-identical between the versions');
} finally {
  await Promise.all(versions.map(({ worker }) => worker.terminate()));
}
