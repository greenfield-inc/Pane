// The one command: node trials/ghostty/run.mjs
//   --engines xterm,ghostty-webgl,ghostty-web   which engines (also: ghostty-web-next, t3)
//   --only keys,keys-busy,throughput,cat,resize,sessions,memory,ten   which measurements
//   --runs 5        fresh Electron processes per engine and measurement
//   --max-busy 40   wait while the machine is busier than this many percent ...
//   --wait 20       ... but for at most this many minutes each time, then run and record the load
//   --correctness   the pass or fail checks instead of the measurements
//   --quick         short versions, to check that everything works
// Results land in results/<system>.json; report.mjs turns every results file into tables.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const engines = arg('engines', 'xterm,ghostty-webgl,ghostty-web').split(',');
const only = arg('only', 'keys,keys-busy,throughput,cat,resize,sessions,memory,ten').split(',');
const runs = Number(arg('runs', '5'));
const maxBusy = Number(arg('max-busy', '40'));
const waitMs = Number(arg('wait', '20')) * 60_000;
const quick = process.argv.includes('--quick');
const isWsl = process.platform === 'linux' && /microsoft/i.test(os.release());
const system = arg('system', isWsl ? 'linux-wslg' : { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform]);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

if (!existsSync(path.join(here, 'dist/page.js'))) {
  const built = spawnSync(process.execPath, [path.join(here, 'build.mjs')], { stdio: 'inherit' });
  if (built.status !== 0) process.exit(1);
}
const electron = createRequire(path.join(here, 'main.cjs'))('electron');
const raw = path.join(here, 'results/raw');
mkdirSync(raw, { recursive: true });

const times = () => os.cpus().reduce((s, { times: t }) => ({ idle: s.idle + t.idle, all: s.all + t.user + t.nice + t.sys + t.irq + t.idle }), { idle: 0, all: 0 });
async function busy(ms = 3000) {
  const a = times();
  await sleep(ms);
  const b = times();
  return 100 - (b.idle - a.idle) / (b.all - a.all) * 100;
}
async function quietMachine() {
  const deadline = Date.now() + waitMs;
  let level = await busy();
  while (level > maxBusy && Date.now() < deadline) { await sleep(5000); level = await busy(); }
  return level;
}
const resultsDir = path.join(here, 'results');
const sweep = () => { for (const dir of [raw, resultsDir]) for (const f of readdirSync(dir)) if (/^\.(profile|trace|cat)-/.test(f)) try { rmSync(path.join(dir, f), { recursive: true, force: true }); } catch { /* still held: next sweep */ } };

const once = (engine, scenario, file) => launch(['main.cjs', '--engine', engine, '--scenarios', scenario, '--out', file, ...(quick ? ['--quick'] : [])], 240_000);
function launch([script, ...rest], limitMs) {
  return new Promise(resolve => {
    const args = [path.join(here, script), ...rest];
    if (process.platform === 'linux') args.unshift('--no-sandbox');
    // Chromium blocks WebGL2 under WSLg's software-flagged GPU, where Pane would fall back to the DOM
    // renderer. The trial turns it back on so every system compares the same renderer.
    const env = { ...process.env, ...(isWsl ? { TRIAL_SWITCHES: '--use-gl=angle --use-angle=gl --ignore-gpu-blocklist' } : {}) };
    const child = spawn(electron, args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    child.stderr.on('data', d => { errors = (errors + d).slice(-4000); });
    const timer = setTimeout(() => { errors += `\ntimed out after ${limitMs / 60_000} minutes`; child.kill('SIGKILL'); }, limitMs);
    child.on('exit', code => { clearTimeout(timer); resolve({ code, errors }); });
  });
}

// --correctness runs the pass or fail checks instead, once per engine and display scale.
if (process.argv.includes('--correctness')) {
  for (const engine of engines) for (const scale of [null, '1.25', '1.5']) {
    const file = path.join(here, 'results', `correctness-${system}-${engine}${scale ? `-${scale}` : ''}.json`);
    const { code, errors } = await launch(['correctness.cjs', '--engine', engine, '--out', file, ...(scale ? ['--scale', scale] : [])], 900_000);
    const found = existsSync(file) ? Object.values(JSON.parse(readFileSync(file, 'utf8')).results) : [];
    console.log(`${engine}${scale ? ` at ${scale}` : ''}: ${found.filter(r => r.pass).length} of ${found.length} pass${code ? ` (exit ${code}) ${errors.slice(-300)}` : ''}`);
    sweep();
  }
  process.exit(0);
}

const out = path.join(here, 'results', `${system}.json`);
const results = existsSync(out) && !process.argv.includes('--fresh') ? JSON.parse(readFileSync(out, 'utf8')) : [];
for (let run = 0; run < runs; run++) {
  for (const scenario of only) {
    // A different engine goes first each run, so drift in the machine's load is shared out.
    for (let i = 0; i < engines.length; i++) {
      const engine = engines[(i + run) % engines.length];
      const before = await quietMachine();
      const file = path.join(raw, `${process.pid}.json`);
      rmSync(file, { force: true });
      const { code, errors } = await once(engine, scenario, file);
      const result = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { engine, failed: `exit ${code}`, errors, scenarios: {} };
      rmSync(file, { force: true });
      results.push({ ...result, system, scenario, run, busyBeforePercent: before });
      writeFileSync(out, JSON.stringify(results));
      console.log(`${new Date().toLocaleTimeString()} run ${run + 1}/${runs} ${scenario} ${engine}: ${result.failed ?? result.scenarios[scenario]?.error ?? 'ok'} (busy ${Math.round(before)}% before, ${Math.round(result.machineBusyPercent ?? 0)}% during)`);
      sweep();
    }
  }
}
console.log('wrote', out);
