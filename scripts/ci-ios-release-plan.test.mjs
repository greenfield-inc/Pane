// node --test scripts/ci-ios-release-plan.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { describePlan, planRun } from './ci-ios-release-plan.mjs';

const MAIN = 'refs/heads/main';
const manual = (over) => planRun({
  event: 'workflow_dispatch', ref: MAIN, actor: 'parsakhaz', triggeringActor: 'parsakhaz',
  lane: 'internal', build: '', dryRun: false, releasers: 'parsakhaz', ...over,
});

test('a pull request and a build-only run get no environment, so no key', () => {
  for (const plan of [
    planRun({ event: 'pull_request', ref: 'refs/pull/1/merge', actor: 'someone' }),
    manual({ lane: 'build-only', ref: 'refs/heads/feature', actor: 'someone', triggeringActor: 'someone' }),
    manual({ lane: '', actor: 'someone', triggeringActor: 'someone' }),
  ]) {
    assert.deepEqual(plan, { lane: 'build-only', mode: 'unsigned', environment: '', build: '', dryRun: false });
  }
});

test('a push to main builds, uploads and goes to external testers, behind the environment', () => {
  assert.deepEqual(planRun({ event: 'push', ref: MAIN, actor: 'tbrownio', triggeringActor: 'tbrownio', releasers: 'parsakhaz' }),
    { lane: 'external', mode: 'upload', environment: 'ios-testflight', build: '', dryRun: false });
});

test('a manual lane builds and uploads, or promotes a build number without building', () => {
  assert.deepEqual(manual({}), { lane: 'internal', mode: 'upload', environment: 'ios-testflight', build: '', dryRun: false });
  assert.deepEqual(manual({ lane: 'external', build: ' 31 ' }), { lane: 'external', mode: 'promote', environment: 'ios-testflight', build: '31', dryRun: false });
});

test('the app-store lane runs in its own environment', () => {
  assert.deepEqual(manual({ lane: 'app-store' }), { lane: 'app-store', mode: 'upload', environment: 'ios-app-store', build: '', dryRun: false });
  assert.deepEqual(manual({ lane: 'app-store', build: '31' }), { lane: 'app-store', mode: 'promote', environment: 'ios-app-store', build: '31', dryRun: false });
  assert.match(manual({ lane: 'app-store', actor: 'tbrownio' }).error, /only parsakhaz may run the app-store lane/);
  assert.match(manual({ lane: 'app-store', ref: 'refs/heads/feature' }).error, /main only/);
});

test('a dry run never builds', () => {
  assert.equal(manual({ dryRun: true }).mode, 'promote');
  assert.equal(manual({ dryRun: true, build: '31' }).mode, 'promote');
});

test('a manual run by anyone else is refused, naming who may run it', () => {
  const other = manual({ actor: 'tbrownio', triggeringActor: 'tbrownio' });
  assert.match(other.error, /^tbrownio started this run, and only parsakhaz may run the internal lane\./);
  assert.equal(other.environment, undefined);
  assert.equal(manual({ actor: 'ParsaKhaz', triggeringActor: 'parsakhaz' }).error, undefined);
});

test('a re-run by someone else of a run the releaser started is refused too', () => {
  assert.match(manual({ triggeringActor: 'tbrownio' }).error, /^tbrownio re-ran this run, and only parsakhaz may/);
});

test('an empty list of releasers lets nobody ship', () => {
  assert.match(manual({ releasers: '' }).error, /only nobody/);
});

test('a lane that uses the key is refused off main', () => {
  assert.match(manual({ ref: 'refs/heads/feature' }).error, /internal lane runs from main only, and this run is on feature/);
  assert.match(manual({ ref: 'refs/heads/feature', dryRun: true }).error, /main only/);
});

test('bad inputs are refused with what to give instead', () => {
  assert.match(manual({ lane: 'production' }).error, /"production" is not a lane/);
  assert.match(manual({ build: 'v31' }).error, /"v31" is not a build number/);
  assert.match(manual({ lane: 'build-only', build: '31' }).error, /takes no build number/);
});

test('the summary says what is being approved', () => {
  const about = { version: '1.9.0', sha: 'abc123456', actor: 'parsakhaz' };
  assert.match(describePlan(manual({ lane: 'external' }), about), /^Takes a new build of Pane 1\.9\.0 from the tip of main to internal and external testers, with Beta App Review\. Started by parsakhaz\./);
  assert.match(describePlan(manual({ build: '31' }), about), /^Takes build 31 \(already in TestFlight\) to internal testers\./);
  assert.match(describePlan(manual({ dryRun: true }), about), /^Dry run: shows what would happen taking the newest build in TestFlight to internal testers\./);
  assert.match(describePlan(manual({ lane: 'app-store', build: '31' }), about), /^Takes build 31 \(already in TestFlight\) to App Store review; it is released to the public as soon as Apple approves it\. .* in the ios-app-store environment/);
  assert.match(describePlan(manual({ lane: 'build-only' }), about), /unsigned archive of Pane 1\.9\.0 from abc123456/);
});
