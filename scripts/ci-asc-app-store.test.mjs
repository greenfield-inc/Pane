// node --test scripts/ci-asc-app-store.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chooseVersion, Refusal, refusalReasons, submitForReview, summaryLines } from './ci-asc-app-store.mjs';
import { AscError } from './ci-asc-testflight.mjs';

const version = (id, versionString, appStoreState) => ({ id, attributes: { versionString, appStoreState } });
const LIVE = version('v12', '1.2', 'READY_FOR_SALE');

test('the build goes to the editable record of its version, a renamed one, or a new one', () => {
  const draft = version('v13', '1.3', 'PREPARE_FOR_SUBMISSION');
  assert.deepEqual(chooseVersion([LIVE, draft], '1.3'), { use: draft });
  assert.deepEqual(chooseVersion([LIVE, version('v13', '1.3', 'REJECTED')], '1.3').use.id, 'v13');
  assert.deepEqual(chooseVersion([LIVE, draft], '1.4'), { rename: draft });
  assert.deepEqual(chooseVersion([LIVE], '1.3'), { create: true });
  assert.deepEqual(chooseVersion([], '1.0'), { create: true });
});

test('a version already with Apple or already out is not touched', () => {
  const waiting = version('v13', '1.3', 'WAITING_FOR_REVIEW');
  assert.deepEqual(chooseVersion([LIVE, waiting], '1.3'), { submitted: waiting });
  assert.deepEqual(chooseVersion([LIVE], '1.2'), { closed: LIVE });
  assert.deepEqual(chooseVersion([version('v13', '1.3', 'PENDING_DEVELOPER_RELEASE')], '1.3').closed.id, 'v13');
});

test("a refusal carries the reasons Apple nests under a submission error", () => {
  const error = new AscError(409, { errors: [{ code: 'STATE_ERROR', title: 'Not ready', detail: 'Items are missing.', meta: { associatedErrors: { '/v1/appStoreVersions/v13': [{ code: 'ENTITY_ERROR.ATTRIBUTE.REQUIRED', detail: "You must provide a value for the attribute 'whatsNew'." }] } } }] });
  assert.match(refusalReasons(error), /Items are missing\.; ENTITY_ERROR\.ATTRIBUTE\.REQUIRED: You must provide a value for the attribute 'whatsNew'\./);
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
const writes = (calls) => calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
const err = (status, detail, code = 'ENTITY_ERROR') => new AscError(status, { errors: [{ code, title: 'Refused', detail }] });

/** An app whose version 1.2 is live, with processed build 30 of version 1.3 and no open submission. */
const routes = ({ versions = [LIVE], whatsNew = '', open = [], after = 'WAITING_FOR_REVIEW' } = {}) => [
  ['GET /apps?', () => ({ data: [{ id: 'app' }] })],
  ['GET /builds?filter[app]=app&filter[version]=30', () => ({ data: [{ id: 'b30', attributes: { processingState: 'VALID' } }] })],
  ['GET /builds?filter[app]=app&sort', () => ({ data: [{ id: 'b30', attributes: { version: '30' } }] })],
  ['GET /builds/b30/preReleaseVersion', () => ({ data: { attributes: { version: '1.3' } } })],
  ['GET /apps/app/appStoreVersions', () => ({ data: versions })],
  ['POST /appStoreVersions', () => ({ data: version('v13', '1.3', 'PREPARE_FOR_SUBMISSION') })],
  ['PATCH /appStoreVersions/v13/relationships/build', () => null],
  ['PATCH /appStoreVersions/v13', () => null],
  ['GET /appStoreVersions/v13/appStoreVersionLocalizations', () => ({ data: [{ id: 'l1', attributes: { locale: 'en-US', whatsNew } }] })],
  ['GET /appStoreVersions/v13/build', () => ({ data: { attributes: { version: '30' } } })],
  ['PATCH /appStoreVersionLocalizations/l1', () => null],
  ['GET /reviewSubmissions?', () => ({ data: open })],
  ['POST /reviewSubmissions', () => ({ data: { id: 'r1' } })],
  ['GET /reviewSubmissions/r1/items', () => ({ data: [] })],
  ['POST /reviewSubmissionItems', () => null],
  ['PATCH /reviewSubmissions/r1', () => null],
  ['GET /reviewSubmissions/r1', () => ({ data: { attributes: { state: after } } })],
];
const submit = (api, over = {}) => submitForReview({ request: api.request, bundleId: 'com.example', number: '30', notes: 'New things', sleep: async () => {}, log: () => {}, ...over });

test('a new version is created to release after approval, gets the notes and the build, and is submitted', async () => {
  const api = fakeApi(routes());
  const result = await submit(api);
  assert.deepEqual(writes(api.calls), [
    'POST /appStoreVersions', 'PATCH /appStoreVersionLocalizations/l1', 'PATCH /appStoreVersions/v13/relationships/build',
    'POST /reviewSubmissions', 'POST /reviewSubmissionItems', 'PATCH /reviewSubmissions/r1',
  ]);
  const created = api.calls.find((c) => c.path === '/appStoreVersions').body.data;
  assert.deepEqual(created.attributes, { platform: 'IOS', versionString: '1.3', releaseType: 'AFTER_APPROVAL' });
  assert.equal(api.calls.find((c) => c.path === '/appStoreVersionLocalizations/l1').body.data.attributes.whatsNew, 'New things');
  assert.deepEqual(api.calls.find((c) => c.path.endsWith('/relationships/build')).body, { data: { type: 'builds', id: 'b30' } });
  assert.equal(api.calls.find((c) => c.path === '/reviewSubmissionItems').body.data.relationships.appStoreVersion.data.id, 'v13');
  assert.deepEqual(api.calls.find((c) => c.method === 'PATCH' && c.path === '/reviewSubmissions/r1').body.data.attributes, { submitted: true });
  assert.equal(result.state, 'WAITING_FOR_REVIEW');
  assert.deepEqual(result.done, [
    'Build 30 is processed; it is a build of version 1.3.',
    'Created App Store version 1.3.',
    'It releases automatically as soon as Apple approves it.',
    "What's New is the notes given (en-US).",
    'Build 30 is attached to version 1.3.',
    'Submitted version 1.3 with build 30 for App Review; its state is WAITING_FOR_REVIEW.',
  ]);
});

test('an existing draft of the version is set to release after approval; another draft is renamed', async () => {
  const same = fakeApi(routes({ versions: [LIVE, version('v13', '1.3', 'PREPARE_FOR_SUBMISSION')] }));
  await submit(same);
  assert.ok(!writes(same.calls).includes('POST /appStoreVersions'));
  assert.deepEqual(same.calls.find((c) => c.method === 'PATCH' && c.path === '/appStoreVersions/v13').body.data.attributes, { versionString: '1.3', releaseType: 'AFTER_APPROVAL' });

  const other = fakeApi(routes({ versions: [LIVE, version('v13', '1.25', 'PREPARE_FOR_SUBMISSION')] }));
  const result = await submit(other);
  assert.ok(result.done.includes('The version being prepared, 1.25, is now 1.3.'));
});

test("without notes the version keeps its What's New, and an update with none is refused before anything is written", async () => {
  const kept = fakeApi(routes({ versions: [LIVE, version('v13', '1.3', 'PREPARE_FOR_SUBMISSION')], whatsNew: 'Earlier text' }));
  const result = await submit(kept, { notes: '' });
  assert.ok(result.done.includes("What's New stays as it is (no notes were given)."));
  assert.ok(!writes(kept.calls).includes('PATCH /appStoreVersionLocalizations/l1'));

  // Refused before any write: nothing is created, renamed or attached.
  const none = fakeApi(routes({ versions: [LIVE, version('v13', '1.25', 'PREPARE_FOR_SUBMISSION')] }));
  await assert.rejects(submit(none, { notes: ' ' }), (error) => error instanceof Refusal && error.message.startsWith("Version 1.3 has no What's New (en-US), and no notes were given. Run the lane again with notes"));
  assert.deepEqual(writes(none.calls), []);
  const fresh = fakeApi(routes());
  await assert.rejects(submit(fresh, { notes: '' }), /Version 1\.3 would be new, with no What's New, and no notes were given\./);
  assert.deepEqual(writes(fresh.calls), []);
});

test("the app's first version has no What's New", async () => {
  const api = fakeApi(routes({ versions: [] }));
  const result = await submit(api);
  assert.ok(result.done.some((line) => /first App Store version/.test(line)));
  assert.ok(!writes(api.calls).includes('PATCH /appStoreVersionLocalizations/l1'));
});

test('a version that is out, or with Apple with another build, is refused with what to do', async () => {
  const out = fakeApi([['GET /builds/b30/preReleaseVersion', () => ({ data: { attributes: { version: '1.2' } } })], ...routes()]);
  await assert.rejects(submit(out), /Version 1\.2 is already READY_FOR_SALE .* Bump `version` in native\/app\.json/);
  assert.deepEqual(writes(out.calls), []);

  const waiting = [LIVE, version('v13', '1.3', 'WAITING_FOR_REVIEW')];
  const other = fakeApi([['GET /appStoreVersions/v13/build', () => ({ data: { attributes: { version: '29' } } })], ...routes({ versions: waiting })]);
  await assert.rejects(submit(other), /already WAITING_FOR_REVIEW with build 29, not 30/);
  const same = fakeApi(routes({ versions: waiting }));
  const result = await submit(same);
  assert.deepEqual(writes(same.calls), []);
  assert.match(result.done.at(-1), /already WAITING_FOR_REVIEW; nothing to do/);
});

test('a submission Apple already has is refused; a draft one is reused', async () => {
  const busy = fakeApi(routes({ open: [{ id: 'r0', attributes: { state: 'IN_REVIEW' } }] }));
  await assert.rejects(submit(busy), /already has a submission with Apple \(IN_REVIEW\)/);
  assert.deepEqual(writes(busy.calls), []);

  const draft = fakeApi(routes({ open: [{ id: 'r1', attributes: { state: 'READY_FOR_REVIEW' } }] }));
  await submit(draft);
  assert.ok(!writes(draft.calls).includes('POST /reviewSubmissions'));
  assert.ok(writes(draft.calls).includes('PATCH /reviewSubmissions/r1'));
});

test('what Apple refuses fails the lane, naming the step, the reason and what to do', async () => {
  const api = fakeApi([['PATCH /reviewSubmissions/r1', () => { throw err(409, 'The app is missing screenshots.'); }], ...routes()]);
  await assert.rejects(submit(api), (error) => error instanceof Refusal
    && /refused to submit version 1\.3 for App Review \(409 .*missing screenshots\.\)\. Fix what Apple names in App Store Connect › Apps › Pane › Distribution, then run the lane again with the same build\./.test(error.message));
  const agreement = fakeApi([['POST /appStoreVersions', () => { throw err(403, 'You must accept the latest agreement.', 'FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED'); }], ...routes()]);
  await assert.rejects(submit(agreement), /refused to create version 1\.3 .* Account Holder must accept/);
});

test('a submission that does not reach review fails the lane', async () => {
  await assert.rejects(submit(fakeApi(routes({ after: 'UNRESOLVED_ISSUES' }))), /its state is UNRESOLVED_ISSUES/);
});

test('a build number App Store Connect does not have is refused at once', async () => {
  const api = fakeApi([['GET /apps?', () => ({ data: [{ id: 'app' }] })], ['GET /builds?', () => ({ data: [] })]]);
  await assert.rejects(submit(api, { number: '99', sleep: () => assert.fail('no waiting') }), /has no build 99/);
});

test('a dry run reads, says what it would do and writes nothing', async () => {
  const api = fakeApi(routes());
  const result = await submit(api, { number: 'latest', dryRun: true });
  assert.deepEqual(writes(api.calls), []);
  assert.deepEqual(result.done, [
    'The newest build in App Store Connect is 30.',
    'Build 30 is processed; it is a build of version 1.3.',
    'Would create App Store version 1.3.',
    'Would set it to release automatically as soon as Apple approves it.',
    "Would set What's New to the notes given.",
    'Would attach build 30 to version 1.3.',
    'Would submit version 1.3 for App Review. Apple checks the listing only then, so a dry run cannot say whether it is complete.',
  ]);
  const noNotes = await submit(fakeApi(routes()), { number: '30', dryRun: true, notes: '' });
  assert.ok(noNotes.done.some((line) => /A real run would stop here/.test(line)));
  const draft = await submit(fakeApi(routes({ versions: [LIVE, version('v13', '1.3', 'PREPARE_FOR_SUBMISSION')] })), { dryRun: true, notes: '' });
  assert.ok(draft.done.some((line) => /A real run would stop here: version 1\.3 has no What's New \(en-US\)/.test(line)));
});

/**
 * What App Store Connect answers after Apple rejects version 1.3: the version
 * is REJECTED, and its review submission r9 is sent back (UNRESOLVED_ISSUES)
 * with the version as a REJECTED item. `extra` adds other items.
 */
const rejected = (extra = []) => [
  ['GET /reviewSubmissions/r9/items', () => ({
    data: [
      { type: 'reviewSubmissionItems', id: 'i13', attributes: { state: 'REJECTED' }, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: 'v13' } } } },
      ...extra,
    ],
    included: [{ type: 'appStoreVersions', id: 'v13' }],
  })],
  ['PATCH /reviewSubmissionItems/i13', () => null],
  ['PATCH /reviewSubmissions/r9', () => null],
  ['GET /reviewSubmissions/r9', () => ({ data: { type: 'reviewSubmissions', id: 'r9', attributes: { state: 'WAITING_FOR_REVIEW' } } })],
  ...routes({ versions: [LIVE, version('v13', '1.3', 'REJECTED')], open: [{ type: 'reviewSubmissions', id: 'r9', attributes: { state: 'UNRESOLVED_ISSUES' } }] }),
];

test('a version Apple rejected is resubmitted: its item is marked resolved and the sent-back submission submitted again', async () => {
  const api = fakeApi(rejected());
  const result = await submit(api);
  assert.deepEqual(writes(api.calls), [
    'PATCH /appStoreVersions/v13', 'PATCH /appStoreVersionLocalizations/l1', 'PATCH /appStoreVersions/v13/relationships/build',
    'PATCH /reviewSubmissionItems/i13', 'PATCH /reviewSubmissions/r9',
  ]);
  assert.deepEqual(api.calls.find((c) => c.path === '/reviewSubmissionItems/i13').body, { data: { type: 'reviewSubmissionItems', id: 'i13', attributes: { resolved: true } } });
  const firstWrite = api.calls.findIndex((c) => c.method !== 'GET');
  assert.ok(api.calls.findIndex((c) => c.path.startsWith('/reviewSubmissions/r9/items')) < firstWrite, 'the submission and its items are read before any write');
  assert.deepEqual(api.calls.find((c) => c.method === 'PATCH' && c.path === '/reviewSubmissions/r9').body.data.attributes, { submitted: true });
  assert.equal(result.state, 'WAITING_FOR_REVIEW');
  assert.deepEqual(result.done.slice(-2), [
    'Marked version 1.3, which Apple had rejected, resolved in the submission Apple sent back.',
    'Resubmitted version 1.3 with build 30 for App Review; its state is WAITING_FOR_REVIEW.',
  ]);
});

test('a sent-back submission with another rejected item is refused before anything is written, also in a dry run', async () => {
  const event = { type: 'reviewSubmissionItems', id: 'i2', attributes: { state: 'REJECTED' }, relationships: { appEvent: { data: { type: 'appEvents', id: 'e1' } } } };
  const api = fakeApi(rejected([event]));
  await assert.rejects(submit(api), /also holds 1 other rejected item \(not version 1\.3\).* Resolve or remove it/);
  assert.deepEqual(writes(api.calls), [], 'refused before the version, What\'s New or the build is touched');
  const dry = fakeApi(rejected([event]));
  await assert.rejects(submit(dry, { dryRun: true }), /also holds 1 other rejected item/);
});

test('a dry run says it would resubmit a rejected version', async () => {
  const api = fakeApi(rejected());
  const result = await submit(api, { dryRun: true });
  assert.deepEqual(writes(api.calls), []);
  assert.match(result.done.at(-1), /^Would submit version 1\.3 for App Review, in the submission Apple sent back \(UNRESOLVED_ISSUES\), marking the rejected version resolved\./);
});

test("a failed run's summary lists what it already changed before the reason it stopped", async () => {
  const api = fakeApi([['PATCH /reviewSubmissions/r1', () => { throw err(409, 'The app is missing screenshots.'); }], ...routes({ versions: [LIVE, version('v13', '1.25', 'PREPARE_FOR_SUBMISSION')] })]);
  const error = await submit(api).then(() => assert.fail('should refuse'), (refusal) => refusal);
  assert.ok(error instanceof Refusal);
  const lines = summaryLines({ done: error.done, number: '30' }, false, error.message);
  assert.deepEqual(lines.slice(0, 7), [
    '### App Store: build 30',
    'Before it stopped (any change below stays in App Store Connect):',
    '- Build 30 is processed; it is a build of version 1.3.',
    '- The version being prepared, 1.25, is now 1.3.',
    '- It releases automatically as soon as Apple approves it.',
    "- What's New is the notes given (en-US).",
    '- Build 30 is attached to version 1.3.',
  ]);
  assert.match(lines.at(-1), /^- ❌ App Store Connect refused to submit version 1\.3 for App Review/);
  assert.deepEqual(summaryLines({ done: [], number: '30' }, false, 'Usage'), ['### App Store: build 30', '- ❌ Usage']);
});

test('the version removed from a sent-back submission, or in another state there, is refused before anything is written', async () => {
  for (const state of ['REMOVED', 'ACCEPTED']) {
    const api = fakeApi([
      ['GET /reviewSubmissions/r9/items', () => ({ data: [{ type: 'reviewSubmissionItems', id: 'i13', attributes: { state }, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: 'v13' } } } }] })],
      ...rejected(),
    ]);
    await assert.rejects(submit(api), new RegExp(`Version 1\\.3 is ${state} in the app's open review submission \\(UNRESOLVED_ISSUES\\), so it can't be submitted from there\\. Cancel that submission`));
    assert.deepEqual(writes(api.calls), []);
  }
});
