#!/usr/bin/env node
// Runs the test files a pull request adds or changes 10 times, so a flaky one
// fails on the pull request that brings it instead of on someone else's
// (Repeat Changed Tests in .github/workflows/quality.yml).
//
//   node scripts/repeat-changed-tests.mjs plan      prints unit=, main= and browser= for
//     $GITHUB_OUTPUT: which suites have changed tests, so the job installs only what they need.
//   node scripts/repeat-changed-tests.mjs unit      runs the changed Vitest and node:test files, pass after pass.
//   node scripts/repeat-changed-tests.mjs browser   runs the changed Playwright specs with --repeat-each.
//
// The changes are HEAD against its first parent: on a pull request, the merge commit against its
// base. To run it by hand on a branch: REPEAT_BASE=origin/main node scripts/repeat-changed-tests.mjs unit.
//
// Ten passes of the slowest files would take half an hour, so a suite stops at BUDGET_MINUTES and
// says how many passes it made. Specs that launch Electron, and tests in shell, Rust, Kotlin or a
// packaged app, are named as not repeated.

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LANES, TEST_FILE_PATTERNS } from './ci-test-inventory.mjs';
import { listedTests } from './playwright-shard.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PASSES = 10;
const BUDGET_MINUTES = 12;
/** The workers the CI Playwright configs use, to turn test seconds into minutes. */
const WORKERS = 3;

const VITEST_DIRS = [...new Set(LANES.flatMap((lane) => lane.list.vitest ?? []))];
/** The Playwright configs that need only a browser. The rest launch Electron. */
const BROWSER_CONFIGS = [...new Set(LANES.filter((lane) => lane.job !== 'functional-smoke-electron' && !/electron/.test(lane.list.playwright ?? 'electron')).map((lane) => lane.list.playwright))];
const NODE_TEST = /^scripts\/[^/]+\.test\.m?js$/;

/** The changed test files by what runs them: Vitest files by workspace folder, node:test files, and possible Playwright specs. */
export function plan(changedFiles) {
  const vitest = {};
  const suites = { vitest, node: [], specs: [], other: [] };
  for (const file of changedFiles.filter((name) => TEST_FILE_PATTERNS.some((pattern) => pattern.test(name)))) {
    const dir = VITEST_DIRS.find((name) => file.startsWith(`${name}/`) && !file.includes('/src/androidTest/') && /\.[cm]?[jt]sx?$/.test(file));
    if (dir) (vitest[dir] ??= []).push(file);
    else if (NODE_TEST.test(file)) suites.node.push(file);
    else if (file.startsWith('tests/')) suites.specs.push(file);
    else suites.other.push(file);
  }
  return suites;
}

/** How often `seconds` of tests fit the budget, up to PASSES. */
export function passesFor(seconds, budgetMinutes = BUDGET_MINUTES) {
  return Math.min(PASSES, Math.floor((budgetMinutes * 60 * WORKERS) / Math.max(seconds, 1)));
}

function changedTests() {
  const base = process.env.REPEAT_BASE ?? 'HEAD^1';
  return plan(execFileSync('git', ['diff', '--name-only', '--diff-filter=AMR', '-z', base, 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean));
}

function say(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
}

function run(args, cwd = ROOT) {
  return spawnSync('pnpm', ['exec', ...args], { cwd, stdio: 'inherit', env: { ...process.env, CI: '1' }, shell: process.platform === 'win32' }).status === 0;
}

function fail(what) {
  say(`**Flaky or failing**: ${what}`);
  console.log(`::error title=Repeat Changed Tests::${what} Every pass runs the same code, so fix what differs between them: a fixed wait, shared state or an unawaited step.`);
  process.exitCode = 1;
}

function runUnit() {
  const { vitest, node, other } = changedTests();
  const files = [...Object.values(vitest).flat(), ...node];
  if (other.length > 0) say(`Not repeated (no Vitest, node:test or browser lane runs them): ${other.join(', ')}.`);
  if (files.length === 0) return say('No changed unit tests.');
  const started = Date.now();
  let pass = 0;
  while (pass < PASSES && (pass === 0 || Date.now() - started < BUDGET_MINUTES * 60_000)) {
    pass += 1;
    console.log(`\n--- Pass ${pass} of ${PASSES} ---`);
    for (const [dir, names] of Object.entries(vitest)) {
      if (!run(['vitest', 'run', ...names.map((name) => path.posix.relative(dir, name))], path.join(ROOT, dir))) return fail(`pass ${pass} of ${PASSES} failed in ${dir}: ${names.join(', ')}.`);
    }
    if (node.length > 0 && !run(['node', '--test', ...node])) return fail(`pass ${pass} of ${PASSES} failed: ${node.join(', ')}.`);
  }
  say(`Passed ${pass} times${pass < PASSES ? ` (${BUDGET_MINUTES} minutes were up before ${PASSES})` : ''}: ${files.join(', ')}.`);
}

function runBrowser() {
  const { specs } = changedTests();
  if (specs.length === 0) return say('No changed browser specs.');
  const durations = JSON.parse(readFileSync(path.join(ROOT, 'scripts/ci-test-durations.json'), 'utf8'));
  const left = new Set(specs);
  for (const config of BROWSER_CONFIGS) {
    const report = JSON.parse(execFileSync('pnpm', ['exec', 'playwright', 'test', '--list', '--reporter=json', `--config=${config}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] }));
    const tests = listedTests(report).filter((test) => specs.includes(test.file));
    const files = [...new Set(tests.map((test) => test.file))];
    if (files.length === 0) continue;
    const seconds = tests.reduce((sum, test) => sum + (durations.tests?.[`${test.file} › ${test.title}`] ?? durations.files?.[test.file] ?? durations.default), 0);
    const passes = passesFor(seconds);
    for (const file of files) left.delete(file);
    if (passes < 2) {
      say(`Not repeated (about ${Math.round(seconds)} s of tests a pass, so two would not fit ${BUDGET_MINUTES} minutes): ${files.join(', ')}. Changing fewer specs in one pull request repeats them.`);
      continue;
    }
    if (!run(['playwright', 'test', `--config=${config}`, `--repeat-each=${passes}`, ...files])) fail(`${files.join(', ')} failed at least once in ${passes} passes (${config}).`);
    else say(`Passed ${passes} times${passes < PASSES ? ` (about ${Math.round(seconds)} s of tests a pass, so ${PASSES} would not fit ${BUDGET_MINUTES} minutes)` : ''}: ${files.join(', ')} (${config}).`);
  }
  if (left.size > 0) say(`Not repeated (they launch Electron, or run in no CI lane): ${[...left].join(', ')}.`);
}

const COMMANDS = {
  plan() {
    const { vitest, node, specs } = changedTests();
    console.log(`unit=${Object.keys(vitest).length > 0 || node.length > 0}\nmain=${vitest.main !== undefined}\nbrowser=${specs.length > 0}`);
  },
  unit: runUnit,
  browser: runBrowser,
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = COMMANDS[process.argv[2]];
  if (!command) {
    console.error('Use `plan`, `unit` or `browser`.');
    process.exit(1);
  }
  command();
}
