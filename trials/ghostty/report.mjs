// node report.mjs: turns every results/<system>.json into medians, spreads and criteria verdicts.
// Prints tables and writes results/summary.json, which the report page is built from.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'results');
const sorted = list => list.filter(n => Number.isFinite(n)).sort((a, b) => a - b);
const quantile = (list, q) => { const s = sorted(list); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : null; };
const median = list => { const s = sorted(list); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null; };
/** The median of the runs, with the lowest and highest run. */
const spread = list => ({ median: median(list), low: quantile(list, 0), high: quantile(list, 1), runs: sorted(list).length });

// Each measure: the scenario it comes from, its unit, and one number per run.
const MEASURES = {};
const add = (id, scenario, unit, label, value) => { MEASURES[id] = { scenario, unit, label, value }; };
for (const [s, when] of [['keys', 'idle'], ['keys-busy', 'during heavy output']]) {
  add(`${s}-median`, s, 'ms', `Key to screen, ${when}, median`, v => median(v.samples.map(x => x.screenMs)));
  add(`${s}-p95`, s, 'ms', `Key to screen, ${when}, 95th percentile`, v => quantile(v.samples.map(x => x.screenMs), 0.95));
}
for (const t of ['plain', 'colour', 'unicode', 'redraw']) {
  add(`through-${t}`, 'throughput', 'MB/s', `Through Pane's output path, ${t}`, v => v[t].pane.chars / v[t].pane.ms / 1000);
  add(`raw-${t}`, 'throughput', 'MB/s', `Straight into the terminal, ${t}`, v => v[t].drawn.bytes / v[t].drawn.totalMs / 1000);
}
for (const t of ['plain', 'colour', 'redraw']) add(`cat-${t}`, 'cat', 's', `Printing a 5 MB file from a real shell, ${t}`, v => v[t].ms / 1000);
add('resize', 'resize', 'ms', 'Resize with full scrollback', v => median(v.samples.map(x => x.frameMs)));
add('session-claude', 'sessions', 'ms', 'Claude Code session, main-thread time', v => v['claude-windows'].mainThreadMs);
add('session-codex', 'sessions', 'ms', 'Codex session, main-thread time', v => v['codex-linux'].mainThreadMs);
// macOS reports no private figure, so its number is memory resident in RAM.
const page = u => u.pagePrivateKB || u.pageKB;
const grown = m => (page(m.after) - page(m.before) + m.after.gpuKB - m.before.gpuKB) / 1024;
add('memory', 'memory', 'MB', 'Memory per terminal (10 open, full scrollback)', v => grown(v[1]) / 10);
add('ten-frames', 'ten', 'fps', '10 terminals writing: frames per second', v => v.burst.frames / v.burst.ms * 1000);
add('ten-gap', 'ten', 'ms', '10 terminals writing: longest pause', v => v.burst.longestGapMs);
add('ten-busy', 'ten', '%', '10 terminals writing: main thread busy', v => v.burst.mainThreadMs / v.burst.ms * 100);
add('ten-flood', 'ten', 'MB/s', '10 terminals at full speed, together', v => v.flood.chars / v.flood.ms / 1000);
add('idle', 'ten', '% of a core', '10 terminals idle', v => v.idlePercent);
add('hidden', 'ten', '% of a core', '10 terminals hidden', v => v.hiddenPercent);

const summary = {};
for (const file of readdirSync(dir).filter(f => /^(windows|linux|linux-wslg|macos|windows-graphemes)\.json$/.test(f))) {
  const runs = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
  const system = file.replace('.json', '');
  const first = runs.find(r => r.cpu);
  const out = summary[system] = {
    machine: { cpu: first.cpu, threads: first.threads, memoryGB: first.memoryGB, release: first.release, electron: first.electron, webgl: first.webgl, display: first.display },
    started: runs[0].startedAt, ended: runs.at(-1).startedAt, engines: {}, failures: [],
  };
  for (const engine of [...new Set(runs.map(r => r.engine))]) {
    const mine = runs.filter(r => r.engine === engine);
    const e = out.engines[engine] = { load: spread(mine.map(r => r.machineBusyPercent)), measures: {} };
    for (const [id, m] of Object.entries(MEASURES)) {
      const good = mine.filter(r => r.scenario === m.scenario && r.scenarios[m.scenario] && !r.scenarios[m.scenario].error);
      const values = good.map(r => { try { return m.value(r.scenarios[m.scenario]); } catch { return null; } });
      const entry = { ...spread(values), load: median(good.map(r => r.machineBusyPercent)) };
      if (m.scenario.startsWith('keys')) {
        // Pooled over every key of every run, which is steadier than a percentile of 60.
        const pool = good.flatMap(r => r.scenarios[m.scenario].samples.map(x => x.screenMs));
        entry.samples = sorted(pool).length;
        entry.sent = good.reduce((n, r) => n + r.scenarios[m.scenario].sent, 0);
        entry.pooled = id.endsWith('p95') ? quantile(pool, 0.95) : median(pool);
      }
      e.measures[id] = entry;
    }
    for (const r of mine) { const error = r.failed ?? r.scenarios[r.scenario]?.error; if (error) out.failures.push({ engine, scenario: r.scenario, run: r.run + 1, error: String(error).split('\n')[0] }); }
  }
  // CRITERIA.md, as arithmetic. b is today's terminal, c the candidate.
  const base = out.engines.xterm?.measures;
  for (const [engine, e] of Object.entries(out.engines)) {
    if (engine === 'xterm' || !base) continue;
    const b = id => base[id].pooled ?? base[id].median;
    const c = id => e.measures[id].pooled ?? e.measures[id].median;
    const types = ['plain', 'colour', 'unicode', 'redraw'];
    const ids = { S1: ['keys-median', 'keys-p95'], S2: ['keys-busy-median', 'keys-busy-p95'], S3: types.map(t => `through-${t}`), S4: ['session-claude', 'session-codex'], S5: ['resize'], S6: ['memory'], S7: ['ten-frames', 'ten-gap'], S8: ['idle', 'hidden'] };
    const rules = {
      S1: [() => c('keys-median') <= b('keys-median') + 2 && c('keys-p95') <= b('keys-p95') + 8, () => c('keys-p95') <= b('keys-p95') - 8],
      S2: [() => c('keys-busy-median') <= b('keys-busy-median') + 4 && c('keys-busy-p95') <= b('keys-busy-p95') + 16, () => c('keys-busy-p95') <= b('keys-busy-p95') - 16],
      S3: [() => types.every(t => c(`through-${t}`) >= 0.9 * b(`through-${t}`)), () => types.some(t => c(`through-${t}`) >= 2 * b(`through-${t}`))],
      S4: [() => ids.S4.every(i => c(i) <= 1.1 * b(i)), () => ids.S4.every(i => c(i) <= 0.7 * b(i))],
      S5: [() => c('resize') <= b('resize') + 5, () => c('resize') <= b('resize') - 50],
      S6: [() => c('memory') <= 1.1 * b('memory') + 2, () => c('memory') <= b('memory') - 10],
      S7: [() => c('ten-frames') >= 0.95 * b('ten-frames') && c('ten-gap') <= b('ten-gap') + 16, () => c('ten-frames') >= 1.2 * b('ten-frames')],
      S8: [() => ids.S8.every(i => c(i) <= b(i) + 1), () => ids.S8.some(i => c(i) <= b(i) - 5)],
    };
    e.criteria = Object.fromEntries(Object.entries(rules).map(([id, [ok, win]]) => [id, ids[id].some(i => c(i) === null) ? 'not measured' : win() && ok() ? 'win' : ok() ? 'no worse' : 'worse']));
  }
}
for (const [system, s] of Object.entries(summary)) {
  const engines = Object.keys(s.engines);
  const n = x => (x === null || x === undefined ? '-' : Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(1));
  console.log(`\n## ${system}: ${s.machine.cpu}, ${s.machine.threads} threads, ${JSON.stringify(s.machine.display)}`);
  console.log(`| measure | ${engines.join(' | ')} |\n|---|${engines.map(() => '---|').join('')}`);
  for (const [id, m] of Object.entries(MEASURES)) console.log(`| ${m.label} (${m.unit}) | ${engines.map(e => { const x = s.engines[e].measures[id]; return `${n(x.pooled ?? x.median)} (${n(x.low)}-${n(x.high)}, n=${x.samples ?? x.runs}, load ${n(x.load)}%)`; }).join(' | ')} |`);
  for (const e of engines.slice(0)) if (s.engines[e].criteria) console.log(e, JSON.stringify(s.engines[e].criteria));
  for (const f of s.failures) console.log('failed:', JSON.stringify(f));
}
writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ measures: Object.fromEntries(Object.entries(MEASURES).map(([k, { scenario, unit, label }]) => [k, { scenario, unit, label }])), systems: summary }, null, 1));
