// node --test scripts/ci-gate.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load } from 'js-yaml';

import { EXPECTED_JOBS, REPORTED_ONLY_JOBS, SKIPPABLE_JOBS, evaluate, workflowJobIds } from './ci-gate.mjs';

const WORKFLOW = readFileSync(new URL('../.github/workflows/quality.yml', import.meta.url), 'utf8');
const ALL_JOBS = [...EXPECTED_JOBS, ...Object.keys(REPORTED_ONLY_JOBS), 'ci-result'];
const PR_SKIP = { 'relay-tests': 'no changed path is in the relay-tests lane' };

function needsWith(overrides = {}, skip = PR_SKIP) {
  const needs = Object.fromEntries(EXPECTED_JOBS.map((job) => [job, { result: 'success', outputs: {} }]));
  needs.changes.outputs.skip = JSON.stringify(skip);
  for (const [job, value] of Object.entries(overrides)) {
    if (value === undefined) delete needs[job];
    else needs[job] = { ...needs[job], ...value };
  }
  return needs;
}

test('every job succeeding passes', () => {
  const verdict = evaluate({ needs: needsWith(), workflowJobs: ALL_JOBS });
  assert.deepEqual(verdict.problems, []);
  assert.equal(verdict.ok, true);
});

test('a skip the manifest declares passes, with its reason', () => {
  const verdict = evaluate({ needs: needsWith({ 'relay-tests': { result: 'skipped' } }), workflowJobs: ALL_JOBS });
  assert.equal(verdict.ok, true);
  assert.match(verdict.rows.find((row) => row.job === 'relay-tests').reason, /relay-tests lane/);
});

for (const result of ['failure', 'cancelled']) {
  test(`a ${result} job fails`, () => {
    const verdict = evaluate({ needs: needsWith({ 'markdown-links': { result } }), workflowJobs: ALL_JOBS });
    assert.equal(verdict.ok, false);
    assert.deepEqual(verdict.problems, [`markdown-links: ${result}.`]);
  });
}

test('a skip the manifest does not declare fails', () => {
  const verdict = evaluate({ needs: needsWith({ 'cross-os-main-tests': { result: 'skipped' } }), workflowJobs: ALL_JOBS });
  assert.equal(verdict.ok, false);
  assert.match(verdict.problems[0], /^cross-os-main-tests: was skipped/);
});

test('a skipped job that is never skippable fails', () => {
  const verdict = evaluate({ needs: needsWith({ 'quality-checks': { result: 'skipped' } }), workflowJobs: ALL_JOBS });
  assert.equal(verdict.ok, false);
});

test('a job removed from the workflow and the needs fails', () => {
  const verdict = evaluate({
    needs: needsWith({ 'typecheck-lint': undefined }),
    workflowJobs: ALL_JOBS.filter((job) => job !== 'typecheck-lint'),
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.problems.join('\n'), /typecheck-lint: is not in quality.yml/);
});

test('a job left out of the needs fails', () => {
  const verdict = evaluate({ needs: needsWith({ 'markdown-links': undefined }), workflowJobs: ALL_JOBS });
  assert.equal(verdict.ok, false);
  assert.match(verdict.problems.join('\n'), /markdown-links: is not in CI result's needs/);
});

test('a workflow job the gate does not know fails', () => {
  const verdict = evaluate({ needs: needsWith(), workflowJobs: [...ALL_JOBS, 'new-lane'] });
  assert.equal(verdict.ok, false);
  assert.match(verdict.problems[0], /^new-lane: is in quality.yml but not in/);
});

test('when Detect changed areas fails, nothing may skip', () => {
  const verdict = evaluate({
    needs: needsWith({ changes: { result: 'failure', outputs: {} }, 'relay-tests': { result: 'skipped' } }),
    workflowJobs: ALL_JOBS,
  });
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.problems, ['changes: failure.', 'relay-tests: was skipped, and the skip manifest gives no reason for it to skip.']);
});

test('an unreadable manifest allows no skip', () => {
  const verdict = evaluate({ needs: needsWith({ changes: { result: 'success', outputs: { skip: '' } } }), workflowJobs: ALL_JOBS });
  assert.equal(verdict.ok, false);
  assert.match(verdict.problems[0], /skip manifest is not JSON/);
});

test('a non-object skip manifest allows no skip', () => {
  for (const raw of ['null', '[]']) {
    const verdict = evaluate({
      needs: needsWith({ changes: { result: 'success', outputs: { skip: raw } } }),
      workflowJobs: ALL_JOBS,
    });
    assert.equal(verdict.ok, false);
    assert.match(verdict.problems[0], /skip manifest is not JSON/);
  }
});

test('a forged skip reason cannot skip an always-run job', () => {
  const verdict = evaluate({
    needs: needsWith({ 'quality-checks': { result: 'skipped' } }, { 'quality-checks': 'forged' }),
    workflowJobs: ALL_JOBS,
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.problems.join('\n'), /quality-checks: the skip manifest names a job that must always run/);
});

test('the selector maps every skippable gate job and no other expected job', () => {
  assert.deepEqual([...SKIPPABLE_JOBS].sort(), [
    'cross-os-main-tests',
    'functional-smoke-browser',
    'functional-smoke-electron',
    'functional-smoke-webgl',
    'main-tests',
    'pwa-build',
    'relay-rust',
    'relay-tests',
    'renderer-selection',
    'runpane-wrapper-tests',
  ]);
  for (const job of SKIPPABLE_JOBS) assert.ok(EXPECTED_JOBS.includes(job), job);
});

for (const file of ['build.yml', 'notify-website.yml']) {
  test(`${file} dispatches pane-release to the website repository`, () => {
    const workflow = load(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8'));
    const steps = Object.values(workflow.jobs).flatMap(job => job.steps ?? []);
    const releases = steps.filter(step => step.with?.['event-type'] === 'pane-release');
    assert.deepEqual(releases.map(step => step.with.repository), ['greenfield-inc/runpane-website']);
  });
}

// The contract with the real workflow file.
// A required check that never reports on a merge group holds the queue until
// it times out, so CI result must run on merge groups.
test('Code Quality runs on merge groups', () => {
  const on = WORKFLOW.replace(/\r\n/g, '\n').split(/^on:\n/m)[1].split(/^\S/m)[0];
  assert.match(on, /^ {2}merge_group:\n {4}types: \[ checks_requested \]$/m);
});

test('quality.yml has exactly the expected and reported-only jobs plus CI result', () => {
  assert.deepEqual(workflowJobIds(WORKFLOW).sort(), [...ALL_JOBS].sort());
});

test("CI result's needs are exactly the expected jobs", () => {
  const needs = /^ {2}ci-result:\n(?: {4}.*\n)*? {4}needs: \[([^\]]*)\]/m.exec(WORKFLOW.replace(/\r\n/g, '\n'));
  assert.ok(needs, 'ci-result has a one-line needs list');
  assert.deepEqual(needs[1].split(',').map((job) => job.trim()).sort(), [...EXPECTED_JOBS].sort());
});

test('CI result runs even when jobs fail or the run is cancelled', () => {
  const block = WORKFLOW.replace(/\r\n/g, '\n').split(/^ {2}ci-result:\n/m)[1];
  assert.match(block, /^ {4}if: \$\{\{ always\(\) \}\}$/m);
});

test('each skippable job needs changes and skips only through the manifest', () => {
  const text = WORKFLOW.replace(/\r\n/g, '\n');
  for (const job of SKIPPABLE_JOBS) {
    const block = text.split(new RegExp(`^ {2}${job}:\\n`, 'm'))[1].split(/^ {2}\S/m)[0];
    assert.match(block, /^ {4}needs: changes$/m, job);
    assert.match(block, new RegExp(`^ {4}if: \\$\\{\\{ !fromJSON\\(needs\\.changes\\.outputs\\.skip\\)\\['${job}'\\] \\}\\}$`, 'm'), job);
  }
});

test('no always-run or reported-only job reads the skip manifest', () => {
  const text = WORKFLOW.replace(/\r\n/g, '\n');
  for (const job of ALL_JOBS.filter((job) => !SKIPPABLE_JOBS.includes(job))) {
    const block = text.split(new RegExp(`^ {2}${job}:\\n`, 'm'))[1].split(/^ {2}\S/m)[0];
    assert.doesNotMatch(block, /fromJSON\(needs\.changes\.outputs\.skip\)/, job);
  }
});

test('main, browser, WebGL and renderer-selection keep every current shard', () => {
  const text = WORKFLOW.replace(/\r\n/g, '\n');
  const counts = {
    'main-tests': 5,
    'cross-os-main-tests': 6,
    'functional-smoke-browser': 24,
    'functional-smoke-webgl': 3,
    'renderer-selection': 2,
  };
  for (const [job, count] of Object.entries(counts)) {
    const block = text.split(new RegExp(`^ {2}${job}:\\n`, 'm'))[1].split(/^ {2}\S/m)[0];
    const shards = /^ {8}shard: \[([^\]]+)\]$/m.exec(block);
    assert.ok(shards, `${job} has a one-line shard list`);
    assert.deepEqual(shards[1].split(',').map((shard) => Number(shard.trim())), Array.from({ length: count }, (_, index) => index + 1), job);
  }
});

// A matrix job reports one result for all its lanes, so a dropped lane would
// leave part of the wrapper suites unrun with CI result still green.
test('the wrapper lanes are package plus 1/n to n/n, with none missing', () => {
  const block = WORKFLOW.replace(/\r\n/g, '\n').split(/^ {2}runpane-wrapper-tests:\n/m)[1].split(/^ {2}\S/m)[0];
  const lanes = /^ {8}lane: \[([^\]]*)\]$/m.exec(block);
  assert.ok(lanes, 'runpane-wrapper-tests has a one-line lane list');
  const [first, ...parts] = lanes[1].split(',').map((lane) => lane.trim());
  assert.equal(first, 'package');
  assert.ok(parts.length > 0, 'at least one numbered lane');
  assert.deepEqual(parts, parts.map((_, index) => `${index + 1}/${parts.length}`));
});

// The same for the Electron lanes: each suite's entries are shards 1 to n of n.
test('each Electron suite has shards 1/n to n/n, with none missing', () => {
  const block = WORKFLOW.replace(/\r\n/g, '\n').split(/^ {2}functional-smoke-electron:\n/m)[1].split(/^ {2}\S/m)[0];
  const bySuite = {};
  for (const [, suite, shard, of] of block.matchAll(/^ {10}- \{ suite: (\w+), shard: (\d+), of: (\d+) \}$/gm)) {
    (bySuite[suite] ??= []).push(`${shard}/${of}`);
  }
  assert.deepEqual(Object.keys(bySuite).sort(), ['checks', 'journeys', 'remote', 'switch']);
  for (const [suite, lanes] of Object.entries(bySuite)) {
    assert.deepEqual(lanes, lanes.map((_, index) => `${index + 1}/${lanes.length}`), suite);
  }
  for (const suite of ['journeys', 'switch', 'remote']) {
    assert.match(block, new RegExp(`matrix\\.suite == '${suite}'[^\\n]*\\n {6}run: [^\\n]*--shard=\\$\\{\\{ matrix\\.shard \\}\\}/\\$\\{\\{ matrix\\.of \\}\\}`), suite);
  }
});
