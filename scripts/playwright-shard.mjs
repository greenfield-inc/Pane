#!/usr/bin/env node
// Runs one shard of a Playwright config, split by measured time.
//
//   node scripts/playwright-shard.mjs --config=<config> --shard=<i>/<n> [--by=file] [-- <playwright args>]
//     lists the config's tests (`playwright test --list`), splits them into n
//     shards of about equal time, and runs shard i. Playwright's own --shard
//     splits by test count in file order, so the slow specs landed together:
//     the slowest of 16 browser shards took 3.4 times the fastest.
//
//   node scripts/playwright-shard.mjs record --run=<run id>
//     rewrites scripts/ci-test-durations.json from the logs of a Code Quality
//     run's Functional Smoke jobs, read through `gh api` (needs `gh auth login`).
//
// Every listed test is in exactly one shard: each goes to the shard with the
// least time so far, longest first. A test's time is its file's seconds per
// test in scripts/ci-test-durations.json; a file the manifest does not name
// (a new spec) gets the manifest's default, so nothing waits on the manifest.
// The split is by test (`file:line`); --by=file keeps each file whole, for
// configs whose tests share a worker in file order. After the run, the shard
// fails if Playwright ran fewer tests than the split gave it.

import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DURATIONS = path.join(ROOT, 'scripts/ci-test-durations.json');

// `record` gives a test this slow its own entry: one such test outweighs its file's average.
const OWN_ENTRY_SECONDS = 60;

/** One entry per listed test (a spec once per project), from `playwright test --list --reporter=json`. */
export function listedTests(report, root = ROOT) {
  const testDir = path.resolve(root, report.config.rootDir ?? '.');
  const tests = [];
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      const file = path.relative(root, path.resolve(testDir, spec.file)).split(path.sep).join('/');
      for (let index = 0; index < spec.tests.length; index += 1) tests.push({ file, line: spec.line, title: [...titles, spec.title].join(' › ') });
    }
    // A file's own suite is titled with its path, which is not part of a test's title.
    for (const child of suite.suites ?? []) walk(child, child.file && child.title === child.file ? titles : [...titles, child.title]);
  };
  for (const suite of report.suites) walk(suite, []);
  return tests;
}

/** The pieces a shard is made of: one per `file:line`, or one per file. Each has its tests' count and seconds. */
export function units(tests, durations, by = 'test') {
  const byKey = new Map();
  for (const test of tests) {
    const key = by === 'file' ? test.file : `${test.file}:${test.line}`;
    const unit = byKey.get(key) ?? { key, tests: 0, seconds: 0 };
    unit.tests += 1;
    unit.seconds += durations.tests?.[`${test.file} › ${test.title}`] ?? durations.files?.[test.file] ?? durations.default;
    byKey.set(key, unit);
  }
  return [...byKey.values()];
}

/** Splits units into `total` shards of about equal seconds: longest first, each to the lightest shard so far. */
export function shards(allUnits, total) {
  const result = Array.from({ length: total }, () => ({ units: [], tests: 0, seconds: 0 }));
  const longestFirst = [...allUnits].sort((a, b) => b.seconds - a.seconds || (a.key < b.key ? -1 : 1));
  for (const unit of longestFirst) {
    const lightest = result.reduce((least, shard) => (shard.seconds < least.seconds ? shard : least));
    lightest.units.push(unit);
    lightest.tests += unit.tests;
    lightest.seconds += unit.seconds;
  }
  return result;
}

const LIST_LINE = /✓ +\d+ (?:\[[^\]]+\] › )?(\S+?):\d+:\d+ › (.*) \((\d+(?:\.\d+)?)(ms|s|m)\)\s*$/;

/** The durations manifest from a run's log: the passed tests the list reporter printed. */
export function durationsFromLog(log) {
  const byFile = new Map();
  const own = {};
  for (const line of log.split(/\r?\n/)) {
    const match = LIST_LINE.exec(line);
    if (!match) continue;
    const [, file, title, value, unit] = match;
    const seconds = Number(value) * { ms: 0.001, s: 1, m: 60 }[unit];
    if (seconds >= OWN_ENTRY_SECONDS) own[`${file} › ${title}`] = Math.round(seconds);
    else byFile.set(file, [...(byFile.get(file) ?? []), seconds]);
  }
  const round = (seconds) => Math.round(seconds * 10) / 10;
  const files = Object.fromEntries([...byFile].sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, all]) => [file, round(all.reduce((sum, each) => sum + each, 0) / all.length)]));
  const sorted = Object.values(files).sort((a, b) => a - b);
  if (sorted.length === 0) throw new Error('The log has no passed Playwright test lines, so there is nothing to record. Give a Code Quality run whose Functional Smoke jobs ran: --run=<run id>.');
  return { default: sorted[Math.floor(sorted.length / 2)], files, tests: Object.fromEntries(Object.entries(own).sort(([a], [b]) => (a < b ? -1 : 1))) };
}

function parseArgs(argv) {
  const split = argv.indexOf('--');
  const own = split === -1 ? argv : argv.slice(0, split);
  const options = { by: 'test', passthrough: split === -1 ? [] : argv.slice(split + 1) };
  for (const arg of own) {
    const match = /^--(config|shard|by)=(.+)$/.exec(arg);
    if (!match) throw new Error(`Unknown argument ${arg}. Use --config=<config> --shard=<i>/<n> [--by=file] [-- <playwright args>].`);
    options[match[1]] = match[2];
  }
  const shard = /^(\d+)\/(\d+)$/.exec(options.shard ?? '');
  if (!options.config || !shard) throw new Error('Both --config=<config> and --shard=<i>/<n> are required.');
  options.index = Number(shard[1]);
  options.total = Number(shard[2]);
  if (options.index < 1 || options.index > options.total) throw new Error(`--shard=${options.shard} names no shard: the first number runs from 1 to the second.`);
  if (options.by !== 'test' && options.by !== 'file') throw new Error(`--by=${options.by} is not a split. Use --by=test (the default) or --by=file.`);
  return options;
}

function runShard(options) {
  const config = `--config=${options.config}`;
  const report = JSON.parse(execFileSync('pnpm', ['exec', 'playwright', 'test', '--list', '--reporter=json', config], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] }));
  if (report.errors?.length) throw new Error(`Playwright could not list ${options.config}, so no shard ran:\n${report.errors.map((error) => error.message).join('\n')}`);
  const tests = listedTests(report);
  if (tests.length === 0) throw new Error(`${options.config} lists no tests, so this shard would check nothing. Fix the config's testMatch.`);
  const durations = JSON.parse(readFileSync(DURATIONS, 'utf8'));
  const shard = shards(units(tests, durations, options.by), options.total)[options.index - 1];
  console.log(`Shard ${options.index}/${options.total} of ${options.config}: ${shard.tests} of ${tests.length} tests, about ${Math.round(shard.seconds)} s of test time (scripts/ci-test-durations.json).`);
  // Playwright with no file argument runs everything, so an empty shard runs nothing.
  if (shard.units.length === 0) return;

  const child = spawn('pnpm', ['exec', 'playwright', 'test', config, ...options.passthrough, ...shard.units.map((unit) => unit.key).sort()], { cwd: ROOT, stdio: ['inherit', 'pipe', 'inherit'] });
  let head = '';
  let ran = null;
  child.stdout.on('data', (chunk) => {
    process.stdout.write(chunk);
    if (ran !== null) return;
    head += chunk;
    const match = /Running (\d+) tests? using/.exec(head);
    if (match) ran = Number(match[1]);
  });
  child.on('close', (code, signal) => {
    if (code === 0 && (ran === null || ran < shard.tests)) {
      console.error(`::error title=Shard ran too few tests::The split gave shard ${options.index}/${options.total} of ${options.config} ${shard.tests} tests, and Playwright ${ran === null ? 'did not say how many it ran' : `ran ${ran}`}, so the rest ran nowhere. scripts/playwright-shard.mjs reads the count from Playwright's "Running N tests" line and selects tests as file:line; check both against this Playwright version.`);
      process.exit(1);
    }
    process.exit(code ?? (signal ? 1 : 0));
  });
}

/** The logs of a run's Functional Smoke jobs (first attempt), one after another. */
function smokeLogs(run) {
  // Job logs hold color codes, which gh 2.101 prints only with --allow-escape-sequences.
  const gh = (endpoint, ...args) => execFileSync('gh', ['api', '--allow-escape-sequences', endpoint, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const jobs = gh(`repos/greenfield-inc/Pane/actions/runs/${run}/attempts/1/jobs?per_page=100`, '--paginate', '--jq', '.jobs[] | select(.name | startswith("Functional Smoke")) | .id');
  return jobs.split('\n').filter(Boolean).map((id) => gh(`repos/greenfield-inc/Pane/actions/jobs/${id}/logs`)).join('\n');
}

function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'record') {
    const run = /^--run=(\d+)$/.exec(argv[1] ?? '');
    if (!run) throw new Error('record needs the run to read: node scripts/playwright-shard.mjs record --run=<run id>.');
    const durations = durationsFromLog(smokeLogs(run[1]));
    writeFileSync(DURATIONS, `${JSON.stringify(durations, null, 2)}\n`);
    console.log(`Wrote ${path.relative(ROOT, DURATIONS)}: ${Object.keys(durations.files).length} files, ${Object.keys(durations.tests).length} tests with their own time.`);
    return;
  }
  runShard(parseArgs(argv));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
