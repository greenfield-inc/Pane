// node --test scripts/ci-native-runtime.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decide, readPulls } from './ci-native-runtime.mjs';

const pr = (over) => decide({ number: 10, changed: [], base: '1.24', head: '1.24', pulls: [], ...over });

test('a PR with no native change is labelled ota and says it ships over the air', () => {
  const verdict = pr({});
  assert.equal(verdict.label, 'ota');
  assert.match(verdict.summary, /Over the air.*runtime 1\.24/);
  assert.equal(verdict.error, undefined);
});

test('native code changed without a bump fails', () => {
  const verdict = pr({ changed: ['ios'] });
  assert.equal(verdict.label, 'native-change');
  assert.match(verdict.error, /\(ios\) without a runtimeVersion bump/);
});

test('a bumped native change needs a store build and passes while no other open PR claims the version', () => {
  const verdict = pr({ changed: ['ios', 'android'], head: '1.25', pulls: [{ number: 10, head: '1.25', base: '1.24' }, { number: 11, head: '1.24', base: '1.24' }] });
  assert.equal(verdict.label, 'native-change');
  assert.match(verdict.summary, /Store build needed.*1\.24 -> 1\.25/);
  assert.equal(verdict.error, undefined);
});

test('two open PRs with one runtimeVersion fail, naming the other and the next free version', () => {
  const pulls = [{ number: 11, head: '1.25', base: '1.24' }, { number: 12, head: '1.26', base: '1.24' }];
  const { error } = pr({ changed: ['ios'], head: '1.25', pulls });
  assert.match(error, /1\.25 is also claimed by open PR #11\./);
  assert.match(error, /Bump native\/app\.json here to 1\.27/);
});

test('a PR stacked on this one carries its version without claiming it', () => {
  assert.equal(pr({ changed: ['ios'], head: '1.25', pulls: [{ number: 11, head: '1.25', base: '1.25' }] }).error, undefined);
});

test('a runtimeVersion bump alone is never called over the air: phones on the old one stop getting updates', () => {
  assert.equal(pr({ head: '1.25' }).label, 'native-change');
});

test('reads each open PR from the GraphQL pages, leaving out one whose app.json is gone', () => {
  const side = (runtimeVersion) => ({ target: { file: { object: { text: JSON.stringify({ expo: { runtimeVersion } }) } } } });
  const page = (nodes) => ({ data: { repository: { pullRequests: { nodes } } } });
  assert.deepEqual(readPulls([
    page([{ number: 1, headRef: side('1.25'), baseRef: side('1.24') }, { number: 2, headRef: null, baseRef: side('1.24') }]),
    page([{ number: 3, headRef: { target: { file: null } }, baseRef: side('1.24') }]),
  ]), [{ number: 1, head: '1.25', base: '1.24' }]);
});
