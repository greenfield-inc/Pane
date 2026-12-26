// node --test scripts/repeat-changed-tests.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { passesFor, plan } from './repeat-changed-tests.mjs';

test('sorts changed tests by what runs them and ignores every other file', () => {
  assert.deepEqual(plan([
    'main/src/ipc/notify.test.ts', 'main/src/ipc/notify.ts', 'native/src/features/terminal/panels.test.ts',
    'scripts/ci-gate.test.mjs', 'tests/notify.spec.ts', 'tests/electronApiMock.ts', 'tests/renderer/races.renderer.ts',
    'scripts/test-runpane-contract.js', 'relay/tests/acme.rs', 'docs/README.md',
  ]), {
    vitest: { main: ['main/src/ipc/notify.test.ts'], native: ['native/src/features/terminal/panels.test.ts'] },
    node: ['scripts/ci-gate.test.mjs'],
    specs: ['tests/notify.spec.ts', 'tests/renderer/races.renderer.ts'],
    other: ['scripts/test-runpane-contract.js', 'relay/tests/acme.rs'],
  });
});

test("sends the phone app's Kotlin tests to no Vitest run", () => {
  assert.deepEqual(plan(['native/modules/pane-content/android/src/test/java/PaneTest.kt']).vitest, {});
});

test('repeats 10 times, fewer for specs too slow for the time budget, and always more than once', () => {
  assert.equal(passesFor(30, 12), 10);
  // 12 minutes on 3 workers is 2,160 s of tests: four passes of 500 s.
  assert.equal(passesFor(500, 12), 4);
  assert.equal(passesFor(5_000, 12), 2);
});

test('plan prints what the job reads from $GITHUB_OUTPUT', () => {
  const out = execFileSync(process.execPath, [fileURLToPath(new URL('./repeat-changed-tests.mjs', import.meta.url)), 'plan'], { encoding: 'utf8', env: { ...process.env, REPEAT_BASE: 'HEAD' } });
  assert.equal(out, 'unit=false\nmain=false\nbrowser=false\n');
});
