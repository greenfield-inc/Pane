// node page.mjs [out.html]: writes the report page from results/summary.json and results/correctness-*.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] ?? path.join(here, '../../tmp/greenfield/ghostty-trial/index.html'));
const read = file => JSON.parse(readFileSync(path.join(here, 'results', file), 'utf8'));
const { systems } = read('summary.json');
const SYSTEMS = [['windows', 'Windows'], ['macos', 'macOS'], ['linux-wslg', 'Linux (WSLg)']].filter(([id]) => systems[id]);
const ENGINES = [['xterm', 'Today (xterm.js)'], ['ghostty-webgl', 'Ghostty engine'], ['ghostty-web', 'ghostty-web']];

const num = x => (x === null || x === undefined ? 'n/a' : Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(x < 1 ? 2 : 1));
const m = (system, engine, id) => systems[system]?.engines[engine]?.measures[id];
const value = (system, engine, id) => { const x = m(system, engine, id); return x?.pooled ?? x?.median ?? null; };
const v = (system, engine, id) => num(value(system, engine, id));
const cell = (system, engine, id) => { const x = m(system, engine, id); return x && x.median !== null ? `<b>${num(x.pooled ?? x.median)}</b> <small>${num(x.low)}–${num(x.high)}</small>` : '<small>not run</small>'; };

const ROWS = [
  ['S1', 'keys-median', 'Key to screen, idle: typical (ms)'], ['S1', 'keys-p95', 'Key to screen, idle: slowest 5% (ms)'],
  ['S2', 'keys-busy-median', 'Key to screen while output streams: typical (ms)'], ['S2', 'keys-busy-p95', 'Key to screen while output streams: slowest 5% (ms)'],
  [null, 'cat-plain', 'Print a 5 MB file from a real shell (s)'],
  ['S3', 'through-plain', 'Through Pane’s output path, plain text (MB/s)'], ['S3', 'through-colour', '… colour-heavy (MB/s)'], ['S3', 'through-unicode', '… Unicode (MB/s)'], ['S3', 'through-redraw', '… full-screen redraw (MB/s)'],
  [null, 'raw-plain', 'Straight into the terminal, plain text (MB/s)'],
  ['S4', 'session-claude', 'Recorded Claude Code session: work on the page’s main thread (ms)'], ['S4', 'session-codex', 'Recorded Codex session: the same (ms)'],
  ['S5', 'resize', 'Resize with full scrollback (ms)'], ['S6', 'memory', 'Memory per terminal, full scrollback (MB)'],
  ['S7', 'ten-frames', '10 terminals writing: frames per second'], ['S7', 'ten-gap', '10 terminals writing: longest pause (ms)'],
  ['S8', 'idle', '10 terminals idle (% of one core)'], ['S8', 'hidden', '10 terminals hidden (% of one core)'],
];
const chip = verdict => `<span class="chip ${{ win: 'good', 'no worse': 'ok', worse: 'bad' }[verdict] ?? 'none'}">${{ win: 'better', 'no worse': 'same', worse: 'worse' }[verdict] ?? 'not run'}</span>`;
const machine = id => { const { machine: x } = systems[id]; return `${x.cpu.replace(/\s+/g, ' ').replace(/ w\/.*/, '').trim()}, ${x.threads} threads, ${Math.round(x.display.displayFrequency)} Hz screen`; };
const load = (id, engine) => { const x = systems[id].engines[engine].load; return `${num(x.median)}% <small>${num(x.low)}–${num(x.high)}</small>`; };
const runs = (id, engine) => Math.max(...Object.values(systems[id].engines[engine].measures).map(x => x.runs));

const systemTable = ([id, name]) => `
<h3 id="${id}">${name}</h3>
<p>${machine(id)}. ${runs(id, 'xterm')} runs per engine, each in a fresh Electron process, engines in rotating order. How busy the machine was during the runs: ${ENGINES.map(([e, n]) => `${n} ${load(id, e)}`).join(', ')}.</p>
<div class="scroll"><table><thead><tr><th>Middle run <small>lowest–highest run</small></th>${ENGINES.map(([, n]) => `<th>${n}</th>`).join('')}</tr></thead><tbody>
${ROWS.map(([, row, label]) => `<tr><td>${label}</td>${ENGINES.map(([e]) => `<td>${cell(id, e, row)}</td>`).join('')}</tr>`).join('\n')}
</tbody></table></div>`;

const CRITERIA = [['S1', 'Typing, idle'], ['S2', 'Typing while output streams'], ['S3', 'Output speed'], ['S4', 'Claude Code and Codex sessions'], ['S5', 'Resize'], ['S6', 'Memory'], ['S7', '10 terminals at once'], ['S8', 'Idle and hidden CPU']];
const verdicts = `<div class="scroll"><table><thead><tr><th rowspan="2">Against today’s terminal</th><th colspan="${SYSTEMS.length}">Ghostty engine</th><th colspan="${SYSTEMS.length}">ghostty-web</th></tr><tr>${['', ''].map(() => SYSTEMS.map(([, n]) => `<th>${n}</th>`).join('')).join('')}</tr></thead><tbody>
${CRITERIA.map(([c, label]) => `<tr><td>${label}</td>${['ghostty-webgl', 'ghostty-web'].map(e => SYSTEMS.map(([s]) => `<td>${chip(systems[s].engines[e].criteria[c])}</td>`).join('')).join('')}</tr>`).join('\n')}
</tbody></table></div>`;

const baseline = `<div class="scroll"><table><thead><tr><th>Today’s terminal (xterm.js)</th>${SYSTEMS.map(([, n]) => `<th>${n}</th>`).join('')}</tr></thead><tbody>
<tr><td>Machine</td>${SYSTEMS.map(([s]) => `<td>${machine(s)}</td>`).join('')}</tr>
<tr><td>Machine load, typing idle / while output streams</td>${SYSTEMS.map(([s]) => `<td>${num(m(s, 'xterm', 'keys-median').load)}% / ${num(m(s, 'xterm', 'keys-busy-median').load)}%</td>`).join('')}</tr>
<tr><td>Key presses measured, idle / while output streams</td>${SYSTEMS.map(([s]) => `<td>${m(s, 'xterm', 'keys-median').samples} of ${m(s, 'xterm', 'keys-median').sent} / ${m(s, 'xterm', 'keys-busy-median').samples} of ${m(s, 'xterm', 'keys-busy-median').sent}</td>`).join('')}</tr>
<tr><td>Runs of every other measure</td>${SYSTEMS.map(([s]) => `<td>${m(s, 'xterm', 'resize').runs}</td>`).join('')}</tr>
${ROWS.map(([, row, label]) => `<tr><td>${label}</td>${SYSTEMS.map(([s]) => `<td>${cell(s, 'xterm', row)}</td>`).join('')}</tr>`).join('\n')}
</tbody></table></div>`;

// The pass or fail checks.
const checks = {};
const CE = [['xterm', 'Today'], ['ghostty-webgl', 'Ghostty engine'], ['ghostty-web', 'ghostty-web'], ['t3', 'T3 Code’s']];
for (const [s] of SYSTEMS) for (const [e] of CE) for (const scale of ['', '-1.25', '-1.5']) {
  const file = `correctness-${s}-${e}${scale}.json`;
  if (existsSync(path.join(here, 'results', file))) for (const [id, r] of Object.entries(read(file).results)) ((checks[id] ??= { title: r.title, by: {} }).by[e] ??= {})[s] = r;
}
// A check an engine cannot be asked: it has no xterm.js API, or the trial cannot read the answer from it.
for (const [id, c] of Object.entries(checks)) for (const e of Object.keys(c.by)) if ((id === 'line-bounds' && !/^(xterm|ghostty-webgl)/.test(e)) || (id === 'scrollback-size' && e === 't3')) delete c.by[e];
// Whose gap each Ghostty engine failure is.
const GAP = { 'agent-replay': 'ours: one setting', 'search-trim': 'ours', 'colours-set-by-program': 'ours', 'cursor-shape': 'ours', title: 'ours', 'custom-sequences': 'ours', images: 'Ghostty', 'screen-title': 'every engine, today’s too' };
const score = (e, s) => { const all = Object.values(checks).filter(c => c.by[e]?.[s]); return `${all.filter(c => c.by[e][s].pass).length} of ${all.length}`; };
const mark = (c, e) => {
  const r = SYSTEMS.map(([s, n]) => [n, c.by[e]?.[s]]).filter(([, x]) => x);
  if (!r.length) return '<small>n/a</small>';
  const failed = r.filter(([, x]) => !x.pass);
  return failed.length === 0 ? '<span class="chip ok">pass</span>' : `<span class="chip bad">fails</span>${failed.length === r.length ? '' : ` <small>${failed.map(([n]) => n).join(', ')}</small>`}`;
};
const full = `<div class="scroll"><table><thead><tr><th>Check</th>${CE.map(([, n]) => `<th>${n}</th>`).join('')}<th>Whose gap, Ghostty engine</th></tr></thead><tbody>
<tr><td>Passed, ${SYSTEMS.map(([, n]) => n).join(' / ')}</td>${CE.map(([e]) => `<td>${SYSTEMS.map(([s]) => score(e, s)).join(' / ')}</td>`).join('')}<td></td></tr>
${Object.entries(checks).map(([id, c]) => `<tr><td>${c.title}</td>${CE.map(([e]) => `<td>${mark(c, e)}</td>`).join('')}<td>${mark(c, 'ghostty-webgl').includes('fails') ? GAP[id] ?? '?' : ''}</td></tr>`).join('\n')}
</tbody></table></div>`;

const template = readFileSync(path.join(here, 'page.template.html'), 'utf8');
const parts = { verdicts, baseline, full, systems: SYSTEMS.map(systemTable).join('\n') };
const html = template.replace(/\{\{(.+?)\}\}/g, (_, key) => {
  if (key in parts) return parts[key];
  const [kind, system, engine, id] = key.split(' ');
  if (kind === 'v') return v(system, engine, id);
  if (kind === 'score') return score(engine, system);
  if (kind === 'x') return (value(system, engine, id) / value(system, 'xterm', id)).toFixed(1);
  throw new Error(`unknown placeholder ${key}`);
});
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, html);
console.log('wrote', out, `${Math.round(html.length / 1024)} KB`);
