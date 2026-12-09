// node --test scripts/ci-asc-testflight.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AscError, builtFromCommit, changeTitles, chooseGroups, chooseInternalGroups, explainRefusal, notesText, release,
  waitForBuild, whatsNewText,
} from './ci-asc-testflight.mjs';

const SHA = 'a'.repeat(40);
const PREV = 'b'.repeat(40);
const group = (id, name, isInternalGroup, hasAccessToAllBuilds) => ({ id, attributes: { name, isInternalGroup, hasAccessToAllBuilds } });
// Team gets every build by itself; Crew is an internal group builds are added to.
const GROUPS = [group('1', 'Team', true, true), group('2', 'Friends', false), group('3', 'Public', false)];
const CREW = group('4', 'Crew', true, false);

test('every external group gets the build when no names are set', () => {
  assert.deepEqual(chooseGroups(GROUPS, undefined).groups.map((g) => g.id), ['2', '3']);
  assert.deepEqual(chooseGroups(GROUPS, ' , ').groups.map((g) => g.id), ['2', '3']);
});

test('TESTFLIGHT_EXTERNAL_GROUPS picks external groups by name and names the missing and internal ones', () => {
  const { groups, missing, internal } = chooseGroups(GROUPS, 'Public, Nobody, Team');
  assert.deepEqual(groups.map((g) => g.id), ['3']);
  assert.deepEqual(missing, ['Nobody']);
  assert.deepEqual(internal, ['Team']);
});

test('internal groups: builds are added to those that do not get every build by themselves', () => {
  const all = [...GROUPS, CREW];
  const every = chooseInternalGroups(all, undefined);
  assert.deepEqual(every.groups.map((g) => g.id), ['4']);
  assert.deepEqual(every.automatic, ['Team']);
  const named = chooseInternalGroups(all, 'Crew, Nobody, Public');
  assert.deepEqual(named.groups.map((g) => g.id), ['4']);
  assert.deepEqual(named.automatic, []);
  assert.deepEqual(named.missing, ['Nobody']);
  assert.deepEqual(named.external, ['Public']);
});

test('notes become What to Test as given, within the limit', () => {
  assert.equal(notesText({ notes: '  Try the new widget.\n' }), 'Try the new widget.');
  assert.equal(notesText({ notes: 'x'.repeat(5000) }).length, 4000);
});

test('change titles come from squash subjects and merge-commit bodies, pull requests only', () => {
  assert.deepEqual(changeTitles([
    { subject: 'Widgets: pinned (#1888)', body: '' },
    { subject: 'Merge pull request #12 from org/branch', body: '\nFix the thing\n\nMore text' },
    { subject: 'Merge pull request #13 from org/other', body: '' },
    { subject: 'release: v2.4.270', body: '' },
  ]), ['Widgets: pinned (#1888)', 'Fix the thing (#12)']);
});

test('titles are written for testers: no CI, test, refactor or build-number changes, no bookkeeping', () => {
  assert.deepEqual(changeTitles([
    { subject: 'Widgets: Pinned in place of Ready (hold-menu P2, runtime 1.17, native change) (#1888)', body: '' },
    { subject: 'Phone: the Live Activity board on iPhone (live activity L1, runtime 1.18) (#1892)', body: '' },
    { subject: 'Open linked PDFs in a viewer on the phone (web app and desktop too) (#1911)', body: '' },
    { subject: 'Bump the iOS build number to 28: App Store Connect already holds a build 27 (#1877)', body: '' },
    { subject: 'iOS build number 29 for the runtime 1.18 store build (#1900)', body: '' },
    { subject: 'ci: cache the pods (#7)', body: '' },
    { subject: 'Refactor the snapshot store (#8)', body: '' },
    { subject: 'Make CI faster on the Mac (#9)', body: '' },
  ]), [
    'Widgets: Pinned in place of Ready (#1888)',
    'Phone: the Live Activity board on iPhone (#1892)',
    'Open linked PDFs in a viewer on the phone (web app and desktop too) (#1911)',
  ]);
});

test('What to Test names the build and lists the changes since the previous one, with no commit hash', () => {
  const text = whatsNewText({ titles: ['One (#1)', 'Two (#2)'], label: 'Pane 1.3 (31)', since: '30' });
  assert.equal(text, 'Pane 1.3 (31): a new build of the phone app to try.\n\nChanges since build 30:\n• One (#1)\n• Two (#2)');
  assert.doesNotMatch(text, /[0-9a-f]{12}/);
  assert.equal(whatsNewText({ titles: [], label: 'Pane 1.3 (31)', since: '30' }), 'Pane 1.3 (31): a new build of the phone app to try.\n\nNo changes to the phone app since build 30.');
});

test('with no previous build on record, What to Test lists recent changes and never mentions records', () => {
  assert.equal(whatsNewText({ titles: ['One (#1)'], label: 'Pane 1.3 (31)' }), 'Pane 1.3 (31): a new build of the phone app to try.\n\nRecent changes:\n• One (#1)');
  assert.equal(whatsNewText({ titles: [] }), 'No recent changes to the phone app.');
});

test('the commit line of builds made before the tags still reads back', () => {
  assert.equal(builtFromCommit(`Old notes\n\nBuilt from ${SHA}.`), SHA);
  assert.equal(builtFromCommit('Hand-typed notes'), null);
});

test('What to Test stays within 4000 characters and says how many were left out', () => {
  const titles = Array.from({ length: 200 }, (_, i) => `A long pull request title number ${i} that takes room (#${i})`);
  const text = whatsNewText({ titles, label: 'Pane 1.3 (31)', since: '30' });
  assert.ok(text.length <= 4000, `length ${text.length}`);
  const kept = text.split('\n').filter((line) => line.startsWith('• ')).length;
  assert.match(text, new RegExp(`…and ${200 - kept} more\\.$`));
});

const err = (status, detail, code = 'ENTITY_ERROR') => new AscError(status, { errors: [{ code, title: 'Refused', detail }] });
const SUBMIT = { name: 'submit', what: 'submit build 30 for Beta App Review', manual: 'submit build 30 for review by hand.' };
const GROUPS_STEP = { name: 'groups', what: 'add build 30 to the external groups', manual: 'add it by hand.' };

test('"already submitted", "approved" or "already in the group" only proposes done', () => {
  assert.equal(explainRefusal(SUBMIT, err(409, 'This build has already been submitted.'), '30').maybeDone, true);
  assert.equal(explainRefusal(SUBMIT, err(409, 'The build is already approved.'), '30').maybeDone, true);
  assert.equal(explainRefusal(GROUPS_STEP, err(409, 'The build is already in the group.'), '30').maybeDone, true);
  assert.equal(explainRefusal(SUBMIT, err(409, 'Another build is already in review.'), '30').maybeDone, false);
});

test('a 5xx is never read as an account problem', () => {
  assert.match(explainRefusal(SUBMIT, err(500, 'Please contact support.'), '30').warning, /^App Store Connect refused .*\(500 /);
});

test('refusals name what to do in App Store Connect', () => {
  assert.match(explainRefusal(SUBMIT, err(403, 'You must accept the latest agreement.', 'FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED'), '30').warning, /Account Holder must accept/);
  assert.match(explainRefusal(SUBMIT, err(409, 'Beta contact email is missing.'), '30').warning, /Fill in Test Information/);
  assert.match(explainRefusal(SUBMIT, err(422, 'Missing export compliance.'), '30').warning, /export compliance answer/);
  assert.match(explainRefusal(SUBMIT, err(409, 'Another build is already in review for this version.'), '30').warning, /another build of this version/);
  assert.match(explainRefusal(SUBMIT, err(401, 'Bad token', 'NOT_AUTHORIZED'), '30').warning, /did not accept the API key/);
  assert.match(explainRefusal(GROUPS_STEP, err(403, 'Nope', 'FORBIDDEN_ERROR'), '30').warning, /Admin or App Manager/);
  assert.match(explainRefusal(GROUPS_STEP, err(500, 'Oops'), '30').warning, /^App Store Connect refused .*Add it by hand\.$/);
});

/** `routes` are [prefix, answer] pairs; an answer is a function of the request body. */
function fakeApi(routes) {
  const calls = [];
  const request = async (method, path, body) => {
    calls.push({ method, path, body });
    for (const [match, answer] of routes) {
      if (`${method} ${path}`.startsWith(match)) return answer(body);
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { request, calls };
}

test('waiting polls until the build is VALID and gives up at the deadline', async () => {
  let clock = 0;
  const states = ['PROCESSING', 'VALID'];
  const { request } = fakeApi([['GET /builds?', () => ({ data: [{ id: 'b1', attributes: { processingState: states.shift() } }] })]]);
  const sleep = async (ms) => { clock += ms; };
  const ok = await waitForBuild({ request, appId: 'app', number: '30', timeoutMs: 10_000, intervalMs: 1000, sleep, now: () => clock });
  assert.equal(ok.build.id, 'b1');
  assert.equal(clock, 1000);

  const missing = fakeApi([['GET /builds?', () => ({ data: [] })]]);
  const late = await waitForBuild({ request: missing.request, appId: 'app', number: '30', timeoutMs: 5000, intervalMs: 1000, sleep, now: () => clock });
  assert.equal(late.timedOut, true);
});

test('a processed build gets What to Test, the external groups and a review submission', async () => {
  const { request, calls } = fakeApi([
    ['GET /apps?', () => ({ data: [{ id: 'app' }] })],
    ['GET /builds?filter[app]=app&filter[version]=30', () => ({ data: [{ id: 'b30', attributes: { processingState: 'VALID' } }] })],
    ['GET /builds?filter[app]=app&sort', () => ({ data: [{ id: 'b30', attributes: { version: '30' } }, { id: 'b29', attributes: { version: '29' } }] })],
    ['GET /builds/b30/preReleaseVersion', () => ({ data: { attributes: { version: '1.3' } } })],
    ['GET /builds/b29/betaBuildLocalizations', () => ({ data: [{ id: 'l29', attributes: { locale: 'en-US', whatsNew: `x\n\nBuilt from ${PREV}.` } }] })],
    ['GET /builds/b30/betaBuildLocalizations', () => ({ data: [] })],
    ['POST /betaBuildLocalizations', () => null],
    ['GET /betaGroups?', () => ({ data: GROUPS })],
    ['POST /builds/b30/relationships/betaGroups', () => null],
    ['POST /betaAppReviewSubmissions', () => { throw err(409, 'The build has already been submitted for review.'); }],
    ['GET /builds/b30/betaAppReviewSubmission', () => ({ data: { id: 's30', attributes: { betaReviewState: 'WAITING_FOR_REVIEW' } } })],
  ]);
  const seen = [];
  const result = await release({
    request, bundleId: 'com.example', number: '30', sha: SHA, wantedGroups: '',
    changes: (from, to) => { seen.push([from, to]); return ['Thing (#5)']; },
    sleep: async () => {}, log: () => {},
  });
  assert.deepEqual(seen, [[PREV, SHA]]);
  assert.deepEqual(result.warnings, []);
  const loc = calls.find((c) => c.method === 'POST' && c.path === '/betaBuildLocalizations');
  assert.equal(loc.body.data.attributes.locale, 'en-US');
  assert.equal(loc.body.data.attributes.whatsNew, 'Pane 1.3 (30): a new build of the phone app to try.\n\nChanges since build 29:\n• Thing (#5)');
  const adds = calls.filter((c) => c.path === '/builds/b30/relationships/betaGroups');
  assert.deepEqual(adds.map((c) => c.body.data.map((g) => g.id)), [['2', '3']]);
  assert.ok(result.done.includes('Team gets every build automatically.'));
  assert.ok(result.done.some((line) => /already done/.test(line)));
  assert.ok(!calls.some((c) => /appStoreVersion|reviewSubmissions/.test(c.path)), 'never touches the App Store version or App Store review');
});

test('a refused step warns and the later steps still run', async () => {
  const { request, calls } = fakeApi([
    ['GET /apps?', () => ({ data: [{ id: 'app' }] })],
    ['GET /builds?filter[app]=app&filter[version]=30', () => ({ data: [{ id: 'b30', attributes: { processingState: 'VALID' } }] })],
    ['GET /builds?filter[app]=app&sort', () => ({ data: [] })],
    ['GET /builds/b30/betaBuildLocalizations', () => ({ data: [{ id: 'l30', attributes: { locale: 'en-US' } }] })],
    ['PATCH /betaBuildLocalizations/l30', () => null],
    ['GET /betaGroups?', () => { throw err(403, 'You must accept the latest agreement.', 'FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED'); }],
    ['POST /betaAppReviewSubmissions', () => null],
  ]);
  const result = await release({
    request, bundleId: 'com.example', number: '30', sha: SHA, wantedGroups: undefined,
    changes: () => assert.fail('no previous commit, so no git log'), sleep: async () => {}, log: () => {},
  });
  assert.equal(result.warnings.length, 2, 'the internal and the external groups');
  for (const warning of result.warnings) assert.match(warning, /Account Holder must accept/);
  assert.ok(calls.some((c) => c.method === 'PATCH'));
  assert.ok(calls.some((c) => c.path === '/betaAppReviewSubmissions'));
});

test('a build that never finishes processing warns and changes nothing', async () => {
  let clock = 0;
  const { request, calls } = fakeApi([
    ['GET /apps?', () => ({ data: [{ id: 'app' }] })],
    ['GET /builds?', () => ({ data: [{ id: 'b30', attributes: { processingState: 'PROCESSING' } }] })],
  ]);
  const result = await release({
    request, bundleId: 'com.example', number: '30', sha: SHA, changes: () => [],
    timeoutMs: 30 * 60_000, intervalMs: 60_000, sleep: async (ms) => { clock += ms; }, now: () => clock, log: () => {},
  });
  assert.match(result.warnings[0], /still processing after 30 minutes/);
  assert.equal(clock, 30 * 60_000);
  assert.ok(calls.every((c) => c.method === 'GET'));
});

const VALID_ROUTES = [
  ['GET /apps?', () => ({ data: [{ id: 'app' }] })],
  ['GET /builds?filter[app]=app&filter[version]=30', () => ({ data: [{ id: 'b30', attributes: { processingState: 'VALID' } }] })],
  ['GET /builds?filter[app]=app&sort', () => ({ data: [] })],
  ['GET /builds/b30/betaBuildLocalizations', () => ({ data: [{ id: 'l30', attributes: { locale: 'en-US' } }] })],
  ['PATCH /betaBuildLocalizations/l30', () => null],
  ['GET /betaGroups?', () => ({ data: GROUPS })],
];
const run = (routes) => release({
  request: fakeApi([...routes, ...VALID_ROUTES]).request, bundleId: 'com.example', number: '30', sha: SHA,
  changes: () => [], sleep: async () => {}, log: () => {},
});

test('"already submitted" that the build does not bear out stays a warning', async () => {
  const result = await run([
    ['POST /builds/b30/relationships/betaGroups', () => null],
    ['POST /betaAppReviewSubmissions', () => { throw err(409, 'The build must be approved before it can be submitted.'); }],
    ['GET /builds/b30/betaAppReviewSubmission', () => ({ data: null })],
    ['GET /builds/b30/buildBetaDetail', () => ({ data: { attributes: { externalBuildState: 'READY_FOR_BETA_SUBMISSION' } } })],
  ]);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /already done .* but its review state is READY_FOR_BETA_SUBMISSION\. Submit build 30/);
  assert.ok(!result.done.some((line) => /already done/.test(line)));
});

test('an approved build with no submission record counts as submitted', async () => {
  const result = await run([
    ['POST /builds/b30/relationships/betaGroups', () => null],
    ['POST /betaAppReviewSubmissions', () => { throw err(409, 'The build is already approved.'); }],
    ['GET /builds/b30/betaAppReviewSubmission', () => ({ data: null })],
    ['GET /builds/b30/buildBetaDetail', () => ({ data: { attributes: { externalBuildState: 'BETA_APPROVED' } } })],
  ]);
  assert.deepEqual(result.warnings, []);
  assert.ok(result.done.includes('Submit build 30 for Beta App Review: already done.'));
});

test('"already in a group" names the groups the build is still missing from', async () => {
  const result = await run([
    ['POST /builds/b30/relationships/betaGroups', () => { throw err(409, 'The build is already in group Friends.'); }],
    ['GET /betaGroups?filter[builds]=b30', () => ({ data: [{ id: '2' }] })],
    ['POST /betaAppReviewSubmissions', () => null],
  ]);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /but it is not in Public\. Add build 30/);
});

test('the wait tries again after 429, 401 and 5xx answers, backing off', async () => {
  let clock = 0;
  const sleeps = [];
  const answers = [err(429, 'Too many'), err(401, 'Not authorized'), err(503, 'Down'), { data: [{ id: 'b1', attributes: { processingState: 'VALID' } }] }];
  const request = async () => { const next = answers.shift(); if (next instanceof Error) throw next; return next; };
  const result = await waitForBuild({ request, appId: 'app', number: '30', timeoutMs: 60 * 60_000, intervalMs: 1000, sleep: async (ms) => { sleeps.push(ms); clock += ms; }, now: () => clock });
  assert.equal(result.build.id, 'b1');
  assert.deepEqual(sleeps, [1000, 2000, 4000]);
});

test('the wait ends on another 4xx, or on five failures in a row', async () => {
  const sleep = async () => {};
  await assert.rejects(waitForBuild({ request: async () => { throw err(404, 'Gone'); }, appId: 'app', number: '30', timeoutMs: 60_000, intervalMs: 1, sleep }), /404/);
  let calls = 0;
  await assert.rejects(waitForBuild({ request: async () => { calls += 1; throw err(401, 'Not authorized'); }, appId: 'app', number: '30', timeoutMs: 60 * 60_000, intervalMs: 1, sleep }), /401/);
  assert.equal(calls, 5);
});

/** A processed build 30 whose What to Test is `whatsNew`, in an app with the groups Team, Crew, Friends and Public. */
const promoteRoutes = (whatsNew) => [
  ['GET /apps?', () => ({ data: [{ id: 'app' }] })],
  ['GET /builds?filter[app]=app&filter[version]=30', () => ({ data: [{ id: 'b30', attributes: { processingState: 'VALID' } }] })],
  ['GET /builds/b30/betaBuildLocalizations', () => ({ data: [{ id: 'l30', attributes: { locale: 'en-US', whatsNew } }] })],
  ['PATCH /betaBuildLocalizations/l30', () => null],
  ['GET /betaGroups?filter[builds]=b30', () => ({ data: [CREW] })],
  ['GET /betaGroups?', () => ({ data: [...GROUPS, CREW] })],
  ['POST /builds/b30/relationships/betaGroups', () => null],
  ['POST /betaAppReviewSubmissions', () => null],
  ['GET /builds/b30/buildBetaDetail', () => ({ data: { attributes: { internalBuildState: 'IN_BETA_TESTING', externalBuildState: 'READY_FOR_BETA_SUBMISSION' } } })],
];
const writes = (calls) => calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
const noGit = () => assert.fail('no git log');

test('the internal lane adds the build to internal groups and stops before external testers', async () => {
  const { request, calls } = fakeApi(promoteRoutes(`Old\n\nBuilt from ${PREV}.`));
  const result = await release({ request, bundleId: 'com.example', number: '30', lane: 'internal', changes: noGit, sleep: async () => {}, log: () => {} });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(writes(calls), ['POST /builds/b30/relationships/betaGroups']);
  assert.deepEqual(calls.find((c) => c.method === 'POST').body.data.map((g) => g.id), ['4']);
  assert.deepEqual(result.done, [
    'Build 30 is processed.',
    'What to Test stays as it is (no notes were given).',
    'Team gets every build automatically.',
    'Added to the internal groups Crew.',
    'Build 30 is now in Crew; internal state IN_BETA_TESTING, external state READY_FOR_BETA_SUBMISSION.',
  ]);
});

test('promoting a build with notes sets them as given', async () => {
  const { request, calls } = fakeApi(promoteRoutes(`Old\n\nBuilt from ${PREV}.`));
  await release({ request, bundleId: 'com.example', number: '30', lane: 'external', notes: 'Try this', changes: noGit, sleep: async () => {}, log: () => {} });
  assert.equal(calls.find((c) => c.method === 'PATCH').body.data.attributes.whatsNew, 'Try this');
  assert.deepEqual(writes(calls), [
    'PATCH /betaBuildLocalizations/l30', 'POST /builds/b30/relationships/betaGroups',
    'POST /builds/b30/relationships/betaGroups', 'POST /betaAppReviewSubmissions',
  ]);
});

test('a new build with notes gets them and nothing else', async () => {
  const { request, calls } = fakeApi(promoteRoutes(undefined));
  await release({ request, bundleId: 'com.example', number: '30', sha: SHA, lane: 'internal', notes: 'Try this', changes: noGit, sleep: async () => {}, log: () => {} });
  assert.equal(calls.find((c) => c.method === 'PATCH').body.data.attributes.whatsNew, 'Try this');
});

test('promoting a build number App Store Connect does not have warns at once and changes nothing', async () => {
  const { request, calls } = fakeApi([
    ['GET /apps?', () => ({ data: [{ id: 'app' }] })],
    ['GET /builds?', () => ({ data: [] })],
  ]);
  const result = await release({ request, bundleId: 'com.example', number: '99', lane: 'external', changes: noGit, sleep: noGit, log: () => {} });
  assert.match(result.warnings[0], /has no build 99/);
  assert.deepEqual(writes(calls), []);
});

test('a dry run reads, says what it would do and writes nothing', async () => {
  const { request, calls } = fakeApi([
    ['GET /builds?filter[app]=app&sort', () => ({ data: [{ id: 'b30', attributes: { version: '30' } }] })],
    ...promoteRoutes(''),
  ]);
  const result = await release({ request, bundleId: 'com.example', number: 'latest', lane: 'external', notes: 'Try this', dryRun: true, changes: noGit, sleep: noGit, log: () => {} });
  assert.deepEqual(writes(calls), []);
  assert.equal(result.number, '30');
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.done, [
    'The newest build in App Store Connect is 30.',
    'Build 30 is processed.',
    'Would set What to Test to the notes given.',
    'Team gets every build automatically.',
    'Would add it to the internal groups Crew.',
    'Would add it to the external groups Friends, Public.',
    'Would submit it for Beta App Review.',
    'Build 30 is in Crew; internal state IN_BETA_TESTING, external state READY_FOR_BETA_SUBMISSION.',
  ]);
});

/** Builds 31 (new), 30 and 29 in App Store Connect; `whatsNew29` is what build 29 says. */
const historyRoutes = (whatsNew29 = '') => [
  ['GET /apps?', () => ({ data: [{ id: 'app' }] })],
  ['GET /builds?filter[app]=app&filter[version]=31', () => ({ data: [{ id: 'b31', attributes: { processingState: 'VALID' } }] })],
  ['GET /builds?filter[app]=app&sort', () => ({ data: [{ id: 'b31', attributes: { version: '31' } }, { id: 'b30', attributes: { version: '30' } }, { id: 'b29', attributes: { version: '29' } }] })],
  ['GET /builds/b31/preReleaseVersion', () => ({ data: { attributes: { version: '1.3' } } })],
  ['GET /builds/b31/betaBuildLocalizations', () => ({ data: [] })],
  ['GET /builds/b30/betaBuildLocalizations', () => ({ data: [] })],
  ['GET /builds/b29/betaBuildLocalizations', () => ({ data: [{ id: 'l29', attributes: { locale: 'en-US', whatsNew: whatsNew29 } }] })],
  ['POST /betaBuildLocalizations', () => null],
  ['GET /betaGroups?', () => ({ data: GROUPS })],
];
const written = (calls) => calls.find((c) => c.method === 'POST' && c.path === '/betaBuildLocalizations').body.data.attributes.whatsNew;

test("the previous build's commit comes from its tag, which testers never see", async () => {
  const { request, calls } = fakeApi(historyRoutes());
  const seen = [];
  await release({
    request, bundleId: 'com.example', number: '31', sha: SHA, lane: 'internal',
    commitOf: (number) => (number === '30' ? PREV : null),
    changes: (from, to) => { seen.push([from, to]); return ['Thing (#5)']; }, recentChanges: noGit, sleep: async () => {}, log: () => {},
  });
  assert.deepEqual(seen, [[PREV, SHA]]);
  assert.equal(written(calls), 'Pane 1.3 (31): a new build of the phone app to try.\n\nChanges since build 30:\n• Thing (#5)');
});

test('an older build without a tag is still found by the commit line in its What to Test', async () => {
  const { request, calls } = fakeApi(historyRoutes(`Old\n\nBuilt from ${PREV}.`));
  await release({ request, bundleId: 'com.example', number: '31', sha: SHA, lane: 'internal', changes: () => [], recentChanges: noGit, sleep: async () => {}, log: () => {} });
  assert.equal(written(calls), 'Pane 1.3 (31): a new build of the phone app to try.\n\nNo changes to the phone app since build 29.');
});

test('with no previous commit on record, What to Test lists recent changes', async () => {
  const { request, calls } = fakeApi(historyRoutes());
  const result = await release({ request, bundleId: 'com.example', number: '31', sha: SHA, lane: 'internal', changes: noGit, recentChanges: (sha) => [`Recent thing for ${sha === SHA} (#6)`], sleep: async () => {}, log: () => {} });
  assert.equal(written(calls), 'Pane 1.3 (31): a new build of the phone app to try.\n\nRecent changes:\n• Recent thing for true (#6)');
  assert.deepEqual(result.warnings, []);
  assert.ok(result.done.includes('What to Test lists 1 recent change.'));
});
