import assert from 'node:assert/strict';
import test from 'node:test';

import { durationsFromLog, listedTests, shards, units } from './playwright-shard.mjs';

const DURATIONS = {
  default: 5,
  files: { 'tests/slow.spec.ts': 20, 'tests/quick.spec.ts': 2 },
  tests: { 'tests/slow.spec.ts › group › the long one': 100 },
};

const spec = (file, line, title, projects = 1) => ({ file, line, title, tests: Array.from({ length: projects }, () => ({})) });

// What `playwright test --list --reporter=json` prints: a suite per file, describes nested in it.
const REPORT = {
  config: { rootDir: '/repo/tests' },
  suites: [
    { title: 'slow.spec.ts', file: 'slow.spec.ts', specs: [spec('slow.spec.ts', 10, 'plain')], suites: [
      { title: 'group', file: 'slow.spec.ts', specs: [spec('slow.spec.ts', 20, 'the long one')] },
    ] },
    { title: 'quick.spec.ts', file: 'quick.spec.ts', specs: [spec('quick.spec.ts', 5, 'at two sizes', 2), spec('quick.spec.ts', 9, 'once')] },
    { title: 'new.spec.ts', file: 'new.spec.ts', specs: [spec('new.spec.ts', 3, 'not in the manifest')] },
  ],
};

test('a listed spec counts once per project, with its file from the repo root and its describes in its title', () => {
  assert.deepEqual(listedTests(REPORT, '/repo'), [
    { file: 'tests/slow.spec.ts', line: 10, title: 'plain' },
    { file: 'tests/slow.spec.ts', line: 20, title: 'group › the long one' },
    { file: 'tests/quick.spec.ts', line: 5, title: 'at two sizes' },
    { file: 'tests/quick.spec.ts', line: 5, title: 'at two sizes' },
    { file: 'tests/quick.spec.ts', line: 9, title: 'once' },
    { file: 'tests/new.spec.ts', line: 3, title: 'not in the manifest' },
  ]);
});

test('a test takes its own time, else its file\'s, else the default; a file:line sums its projects', () => {
  assert.deepEqual(units(listedTests(REPORT, '/repo'), DURATIONS), [
    { key: 'tests/slow.spec.ts:10', tests: 1, seconds: 20 },
    { key: 'tests/slow.spec.ts:20', tests: 1, seconds: 100 },
    { key: 'tests/quick.spec.ts:5', tests: 2, seconds: 4 },
    { key: 'tests/quick.spec.ts:9', tests: 1, seconds: 2 },
    { key: 'tests/new.spec.ts:3', tests: 1, seconds: 5 },
  ]);
});

test('--by=file keeps each file whole', () => {
  assert.deepEqual(units(listedTests(REPORT, '/repo'), DURATIONS, 'file'), [
    { key: 'tests/slow.spec.ts', tests: 2, seconds: 120 },
    { key: 'tests/quick.spec.ts', tests: 3, seconds: 6 },
    { key: 'tests/new.spec.ts', tests: 1, seconds: 5 },
  ]);
});

test('the long test gets a shard to itself and the rest share the other', () => {
  const split = shards(units(listedTests(REPORT, '/repo'), DURATIONS), 2);
  assert.deepEqual(split.map((shard) => ({ keys: shard.units.map((unit) => unit.key), tests: shard.tests, seconds: shard.seconds })), [
    { keys: ['tests/slow.spec.ts:20'], tests: 1, seconds: 100 },
    { keys: ['tests/slow.spec.ts:10', 'tests/new.spec.ts:3', 'tests/quick.spec.ts:5', 'tests/quick.spec.ts:9'], tests: 5, seconds: 31 },
  ]);
});

test('every test is in exactly one shard, however many shards there are', () => {
  const all = units(listedTests(REPORT, '/repo'), DURATIONS);
  for (const total of [1, 2, 3, 5, 8]) {
    const keys = shards(all, total).flatMap((shard) => shard.units.map((unit) => unit.key));
    assert.deepEqual(keys.sort(), ['tests/new.spec.ts:3', 'tests/quick.spec.ts:5', 'tests/quick.spec.ts:9', 'tests/slow.spec.ts:10', 'tests/slow.spec.ts:20'], `${total} shards`);
  }
});

test('a run log becomes seconds per test by file, with its own entry for a test of a minute or more', () => {
  const log = [
    'Functional Smoke (browser 1/24)\tRun tests\t2026-12-10T02:14:12Z   ✓    1 [chromium] › tests/quick.spec.ts:5:5 › at two sizes (1.0s)',
    '2026-12-10T02:14:13Z   ✓    2 [phone] › tests/quick.spec.ts:5:5 › at two sizes (500ms)',
    '2026-12-10T02:14:14Z   ✓    3 tests/slow.spec.ts:10:5 › plain (30.0s)',
    '2026-12-10T02:14:15Z   ✓    4 tests/slow.spec.ts:20:7 › group › the long one (1.5m)',
    '2026-12-10T02:14:16Z   -    5 tests/slow.spec.ts:30:5 › skipped here',
    '2026-12-10T02:14:17Z   6 passed (2.1m)',
  ].join('\n');
  assert.deepEqual(durationsFromLog(log), {
    default: 30,
    files: { 'tests/quick.spec.ts': 0.8, 'tests/slow.spec.ts': 30 },
    tests: { 'tests/slow.spec.ts › group › the long one': 90 },
  });
});

test('a log with no test lines records nothing', () => {
  assert.throws(() => durationsFromLog('no tests here\n'), /no passed Playwright test lines/);
});
