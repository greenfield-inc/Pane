#!/usr/bin/env node
// Submits a build that is in TestFlight for App Store review, for the
// app-store lane of the iOS release workflow
// (.github/workflows/native-testflight.yml): waits until App Store Connect
// has processed it, finds or creates the App Store version the build belongs
// to, sets it to release as soon as Apple approves it, sets What's New,
// attaches the build and submits the version for App Review.
//
//   ASC_KEY_ID=... ASC_ISSUER_ID=... ASC_KEY_P8=<base64 .p8> \
//     node scripts/ci-asc-app-store.mjs <bundle-id> <build number|latest> [new]
//
// - `new`: the build was uploaded by this run, so wait for App Store Connect
//   to list it. Without it the build must already be there.
// - NOTES: What's New, shown on the App Store. Empty: the version keeps the
//   text it has. An update with no text at all is refused: pull request
//   titles are not written for the store.
// - DRY_RUN=true: reads from App Store Connect, prints what the lane would
//   do and changes nothing. `latest` names the newest build.
//
// Unlike the TestFlight lanes it fails the run when App Store Connect
// refuses a step, naming the reason and what to do: a release that did not
// go to review must not end green. The listing itself (screenshots,
// description, App Privacy, age rating) is not written here; Apple names
// what is missing when it refuses the submission. It never prints the key.
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { AscError, client, waitForBuild, WHATS_NEW_LIMIT } from './ci-asc-testflight.mjs';

const VERSIONS = 'App Store Connect › Apps › Pane › Distribution';
// appStoreVersion states in which the version can still be changed and submitted.
const EDITABLE = new Set(['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']);
// States in which the version is with Apple or already out.
const SUBMITTED = new Set(['WAITING_FOR_REVIEW', 'IN_REVIEW']);
const OPEN_REVIEWS = 'READY_FOR_REVIEW,WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES';
// Open submissions this lane submits: a draft, or one Apple sent back after a rejection.
const REUSABLE = new Set(['READY_FOR_REVIEW', 'UNRESOLVED_ISSUES']);
// States of the version's item in such a submission that it can be submitted from.
const SUBMITTABLE_ITEMS = new Set(['READY_FOR_REVIEW', 'REJECTED']);

/** A refusal that fails the run: what happened, and `next`, what to do. */
export class Refusal extends Error {
  constructor(message, next) {
    super(`${message} ${next}`);
    this.next = next;
  }
}

/**
 * Which App Store version record the build goes to, from the app's iOS
 * versions: { use } an editable record of that version, { rename } an
 * editable record of another version (App Store Connect allows one at a
 * time, so it becomes this version), { create } when there is none, or
 * { submitted | closed } when that version is already with Apple or out.
 */
export function chooseVersion(versions, versionString) {
  const state = (version) => version.attributes?.appStoreState;
  const same = versions.find((version) => version.attributes?.versionString === versionString);
  if (same && EDITABLE.has(state(same))) return { use: same };
  if (same && SUBMITTED.has(state(same))) return { submitted: same };
  if (same) return { closed: same };
  const editable = versions.find((version) => EDITABLE.has(state(version)));
  if (editable) return { rename: editable };
  return { create: true };
}

/** Apple's reasons for a refusal, including the ones it nests under a submission error. */
export function refusalReasons(error) {
  if (!(error instanceof AscError)) return error?.message ?? 'no answer';
  const nested = (error.associated ?? []).map((item) => [item.code, item.detail ?? item.title].filter(Boolean).join(': '));
  return [error.message, ...nested].join('; ').slice(0, 1500);
}

function whatToDo(error) {
  const text = `${(error?.codes ?? []).join(' ')} ${error?.text ?? ''}`.toLowerCase();
  if (error?.status === 401) return 'Check ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8 in the ios-app-store environment, then run the lane again.';
  if (error?.status === 403 && /agreement/.test(text)) return 'The Account Holder must accept the latest agreements in App Store Connect › Business; then run the lane again.';
  if (error?.status === 403) return 'The key in the ios-app-store environment needs the Admin or App Manager role; then run the lane again.';
  return `Fix what Apple names in ${VERSIONS}, then run the lane again with the same build.`;
}

/**
 * Takes build `number` to App Review. `uploaded` says this run uploaded it,
 * so it may not be listed yet. With `dryRun` nothing is written and each
 * line says what would happen. Returns { done, number }; throws a Refusal
 * when the build can't go to review. Whatever it throws carries `done`, the
 * lines for what it read and changed before it stopped (a rename, What's
 * New, the attached build), so a failed run can say what it left behind.
 */
export async function submitForReview(options) {
  const done = [];
  try {
    return await submitSteps({ ...options, done });
  } catch (error) {
    if (error instanceof Error) error.done = done;
    throw error;
  }
}

async function submitSteps({ done, request, bundleId, number, notes = '', uploaded = false, dryRun = false, timeoutMs = 30 * 60_000, intervalMs = 60_000, sleep, now = Date.now, log = console.error }) {
  const write = dryRun ? async () => null : request;
  const say = (did, would) => (dryRun ? would : did);
  // Every write goes through here, so a refusal names the step it stopped at.
  const attempt = async (what, run) => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof Refusal) throw error;
      throw new Refusal(`App Store Connect refused to ${what} (${refusalReasons(error)}).`, whatToDo(error));
    }
  };

  const apps = await request('GET', `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=bundleId&limit=1`);
  const appId = apps?.data?.[0]?.id;
  if (!appId) throw new Refusal(`App Store Connect has no app with the bundle ID ${bundleId} that this key can see.`, 'Use a key of the team that owns the app.');
  if (number === 'latest') {
    const newest = await request('GET', `/builds?filter[app]=${appId}&sort=-uploadedDate&fields[builds]=version&limit=1`);
    number = newest?.data?.[0]?.attributes?.version;
    if (!number) throw new Refusal('App Store Connect lists no build of the app yet.', 'Run the lane without a build number to upload one.');
    done.push(`The newest build in App Store Connect is ${number}.`);
  }

  const waited = await waitForBuild({ request, appId, number, timeoutMs: dryRun ? 0 : timeoutMs, intervalMs, sleep, now, log, mustExist: !uploaded });
  const again = `run the workflow again with lane app-store and build ${number} (gh workflow run native-testflight.yml --ref main -f lane=app-store -f build=${number}).`;
  if (waited.missing) throw new Refusal(`App Store Connect has no build ${number} of the app.`, 'Check the number in App Store Connect › TestFlight, or leave the build input empty to build and upload a new one.');
  if (waited.timedOut) throw new Refusal(`Build ${number} was still ${waited.build ? 'processing' : 'missing from App Store Connect'}${dryRun ? '' : ` after ${Math.round(timeoutMs / 60_000)} minutes`}, so it was not submitted.`, `When it shows in TestFlight, ${again}`);
  if (waited.failed) throw new Refusal(`App Store Connect marked build ${number} ${waited.failed} while processing it (Apple emails the reason to the account holder).`, 'Fix what Apple names and upload again.');
  const buildId = waited.build.id;
  const pre = await request('GET', `/builds/${buildId}/preReleaseVersion?fields[preReleaseVersions]=version`);
  const versionString = pre?.data?.attributes?.version;
  if (!versionString) throw new Refusal(`App Store Connect does not say which app version build ${number} belongs to.`, `Check the build in App Store Connect › TestFlight, then ${again}`);
  done.push(`Build ${number} is processed; it is a build of version ${versionString}.`);

  // The version record.
  const listed = await request('GET', `/apps/${appId}/appStoreVersions?filter[platform]=IOS&fields[appStoreVersions]=versionString,appStoreState,releaseType&limit=50`);
  const versions = listed?.data ?? [];
  const choice = chooseVersion(versions, versionString);
  const first = versions.every((version) => EDITABLE.has(version.attributes?.appStoreState));
  if (choice.closed) {
    throw new Refusal(`Version ${versionString} is already ${choice.closed.attributes.appStoreState} in App Store Connect, which takes no more builds of it.`, 'Bump `version` in native/app.json, merge, and run the lane on a build of the new version.');
  }
  let version = choice.use ?? choice.rename ?? choice.submitted ?? null;
  if (choice.submitted) {
    const attached = await request('GET', `/appStoreVersions/${version.id}/build?fields[builds]=version`);
    const has = attached?.data?.attributes?.version;
    if (has === String(number)) {
      done.push(`Version ${versionString} with build ${number} is already ${version.attributes.appStoreState}; nothing to do.`);
      return { done, number, version: versionString, state: version.attributes.appStoreState };
    }
    throw new Refusal(`Version ${versionString} is already ${version.attributes.appStoreState} with build ${has ?? 'unknown'}, not ${number}.`, `To replace it, remove that version from review in ${VERSIONS}, then ${again}`);
  }
  // Every read, and every refusal it settles, comes before the first write,
  // so a refusal leaves App Store Connect as it was.
  const text = notes.trim().slice(0, WHATS_NEW_LIMIT);
  const locs = version ? (await request('GET', `/appStoreVersions/${version.id}/appStoreVersionLocalizations?fields[appStoreVersionLocalizations]=locale,whatsNew&limit=200`))?.data ?? [] : [];
  const empty = version ? locs.filter((loc) => !(loc.attributes?.whatsNew ?? '').trim()).map((loc) => loc.attributes?.locale) : ['a new version'];
  const noWhatsNew = !first && !text && empty.length > 0;
  if (noWhatsNew && !dryRun) {
    const which = version ? `Version ${versionString} has no What's New (${empty.join(', ')})` : `Version ${versionString} would be new, with no What's New`;
    throw new Refusal(`${which}, and no notes were given.`, `Run the lane again with notes: gh workflow run native-testflight.yml --ref main -f lane=app-store -f build=${number} -f notes='<what is new, for the App Store>'.`);
  }

  // One review submission per app can be open. A draft is reused. So is one
  // Apple sent back (UNRESOLVED_ISSUES, after a rejection): its rejected
  // version is marked resolved and the submission is submitted again, as
  // "Resubmit to App Review" does in App Store Connect. One Apple has is
  // refused.
  const open = (await request('GET', `/reviewSubmissions?filter[app]=${appId}&filter[platform]=IOS&filter[state]=${OPEN_REVIEWS}&fields[reviewSubmissions]=state`))?.data ?? [];
  const stateOf = (submission) => submission?.attributes?.state;
  const busy = open.find((submission) => !REUSABLE.has(stateOf(submission)));
  if (busy) {
    throw new Refusal(`The app already has a submission with Apple (${stateOf(busy)}).`, `Wait for Apple's answer, or remove it from review in ${VERSIONS}; then ${again}`);
  }
  let submission = open.find((candidate) => stateOf(candidate) === 'UNRESOLVED_ISSUES') ?? open[0];
  const sentBack = stateOf(submission) === 'UNRESOLVED_ISSUES';
  const items = submission ? (await request('GET', `/reviewSubmissions/${submission.id}/items?fields[reviewSubmissionItems]=state,appStoreVersion&include=appStoreVersion&limit=50`))?.data ?? [] : [];
  const ours = version ? items.find((item) => item.relationships?.appStoreVersion?.data?.id === version.id) : undefined;
  const othersRejected = items.filter((item) => item !== ours && item.attributes?.state === 'REJECTED');
  if (othersRejected.length > 0) {
    throw new Refusal(`The submission Apple sent back also holds ${othersRejected.length} other rejected item${othersRejected.length === 1 ? '' : 's'} (not version ${versionString}), which this lane does not resolve.`, `Resolve or remove ${othersRejected.length === 1 ? 'it' : 'them'} in ${VERSIONS}, then ${again}`);
  }
  // In the submission, the version can be ready (a draft) or rejected (sent
  // back). Removed, or in any other state, it can't simply be submitted again.
  const oursState = ours?.attributes?.state;
  if (ours && !SUBMITTABLE_ITEMS.has(oursState)) {
    throw new Refusal(`Version ${versionString} is ${oursState} in the app's open review submission (${stateOf(submission)}), so it can't be submitted from there.`, `Cancel that submission in ${VERSIONS} › App Review, then ${again}`);
  }

  // The writes.
  if (choice.create) {
    const created = await attempt(`create version ${versionString}`, () => write('POST', '/appStoreVersions', {
      data: { type: 'appStoreVersions', attributes: { platform: 'IOS', versionString, releaseType: 'AFTER_APPROVAL' }, relationships: { app: { data: { type: 'apps', id: appId } } } },
    }));
    version = created?.data ?? null;
    done.push(say(`Created App Store version ${versionString}.`, `Would create App Store version ${versionString}.`));
  } else {
    const was = version.attributes.versionString;
    await attempt(`set version ${versionString} to release after approval`, () => write('PATCH', `/appStoreVersions/${version.id}`, {
      data: { type: 'appStoreVersions', id: version.id, attributes: { versionString, releaseType: 'AFTER_APPROVAL' } },
    }));
    if (choice.rename) done.push(say(`The version being prepared, ${was}, is now ${versionString}.`, `Would rename the version being prepared, ${was}, to ${versionString}.`));
    else done.push(`App Store version ${versionString} exists (${version.attributes.appStoreState}).`);
  }
  done.push(say('It releases automatically as soon as Apple approves it.', 'Would set it to release automatically as soon as Apple approves it.'));

  // What's New, on every language of the version. The app's first version
  // has none; a new one's languages are only known once it exists.
  if (first) {
    done.push(`This is the app's first App Store version, which has no What's New${text ? '; the notes were not used' : ''}.`);
  } else if (noWhatsNew) {
    done.push(version && !choice.create
      ? `A real run would stop here: version ${versionString} has no What's New (${empty.join(', ')}), and no notes were given.`
      : "A real run would stop here: a new version has no What's New, and no notes were given.");
  } else if (!text) {
    done.push("What's New stays as it is (no notes were given).");
  } else if (dryRun && choice.create) {
    done.push("Would set What's New to the notes given.");
  } else {
    const targets = choice.create ? (await request('GET', `/appStoreVersions/${version.id}/appStoreVersionLocalizations?fields[appStoreVersionLocalizations]=locale,whatsNew&limit=200`))?.data ?? [] : locs;
    for (const loc of targets) {
      await attempt(`set What's New (${loc.attributes?.locale})`, () => write('PATCH', `/appStoreVersionLocalizations/${loc.id}`, {
        data: { type: 'appStoreVersionLocalizations', id: loc.id, attributes: { whatsNew: text } },
      }));
    }
    const languages = targets.map((loc) => loc.attributes?.locale).join(', ');
    done.push(say(`What's New is the notes given (${languages}).`, `Would set What's New to the notes given (${languages}).`));
  }

  await attempt(`attach build ${number} to version ${versionString}`, () => write('PATCH', `/appStoreVersions/${version?.id}/relationships/build`, { data: { type: 'builds', id: buildId } }));
  done.push(say(`Build ${number} is attached to version ${versionString}.`, `Would attach build ${number} to version ${versionString}.`));

  if (dryRun) {
    const where = sentBack ? ', in the submission Apple sent back (UNRESOLVED_ISSUES), marking the rejected version resolved' : submission ? ', in the submission already drafted' : '';
    done.push(`Would submit version ${versionString} for App Review${where}. Apple checks the listing only then, so a dry run cannot say whether it is complete.`);
    return { done, number, version: versionString, state: version?.attributes?.appStoreState ?? 'not created' };
  }
  if (!submission) {
    submission = (await attempt('open a review submission', () => request('POST', '/reviewSubmissions', {
      data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: appId } } } },
    })))?.data;
  }
  if (!ours) {
    await attempt(`add version ${versionString} to the review submission`, () => request('POST', '/reviewSubmissionItems', {
      data: { type: 'reviewSubmissionItems', relationships: { reviewSubmission: { data: { type: 'reviewSubmissions', id: submission.id } }, appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } } },
    }));
  } else if (oursState === 'REJECTED') {
    await attempt(`mark the rejected version ${versionString} resolved`, () => request('PATCH', `/reviewSubmissionItems/${ours.id}`, {
      data: { type: 'reviewSubmissionItems', id: ours.id, attributes: { resolved: true } },
    }));
    done.push(`Marked version ${versionString}, which Apple had rejected, resolved in the submission Apple sent back.`);
  }
  await attempt(`submit version ${versionString} for App Review`, () => request('PATCH', `/reviewSubmissions/${submission.id}`, {
    data: { type: 'reviewSubmissions', id: submission.id, attributes: { submitted: true } },
  }));
  const after = await request('GET', `/reviewSubmissions/${submission.id}?fields[reviewSubmissions]=state`);
  const state = after?.data?.attributes?.state ?? 'unknown';
  if (state !== 'WAITING_FOR_REVIEW' && state !== 'IN_REVIEW') {
    throw new Refusal(`App Store Connect took the submission of version ${versionString}, but its state is ${state}.`, `Open the version in ${VERSIONS} and submit it from there, or ${again}`);
  }
  done.push(`${sentBack ? 'Resubmitted' : 'Submitted'} version ${versionString} with build ${number} for App Review; its state is ${state}.`);
  return { done, number, version: versionString, state };
}

/** The run summary's lines: what the run did and, when it failed, why. */
export function summaryLines({ done, number }, dryRun, failure) {
  const lines = [`### App Store: build ${number}${dryRun ? ' (dry run: nothing was changed)' : ''}`];
  // A failed run's lines say what it did before it stopped; what it changed
  // stays in App Store Connect.
  if (failure && done.length > 0 && !dryRun) lines.push('Before it stopped (any change below stays in App Store Connect):');
  lines.push(...done.map((line) => `- ${line}`));
  if (failure) lines.push(`- ❌ ${failure}`);
  return lines;
}

function report({ done, number }, dryRun, failure) {
  const summary = process.env.GITHUB_STEP_SUMMARY;
  const lines = summaryLines({ done, number }, dryRun, failure);
  if (dryRun) console.log('Dry run: nothing was changed.');
  for (const line of done) console.log(line);
  // One line: an annotation shows only the first.
  if (failure) console.log(`::error::${failure.replace(/\s+/g, ' ')}`);
  if (summary) appendFileSync(summary, `${lines.join('\n')}\n`);
}

async function main() {
  const [bundleId, number, fresh] = process.argv.slice(2);
  const dryRun = process.env.DRY_RUN === 'true';
  const { ASC_KEY_ID: keyId, ASC_ISSUER_ID: issuerId, ASC_KEY_P8: keyBase64, ASC_KEY_PATH: keyPath } = process.env;
  const numbered = /^\d+$/.test(number ?? '') || (number === 'latest' && dryRun);
  try {
    if (!bundleId || !numbered || (fresh && fresh !== 'new') || !keyId || !issuerId || !(keyBase64 || keyPath)) {
      throw new Refusal('Usage: ASC_KEY_ID=... ASC_ISSUER_ID=... ASC_KEY_P8=<base64> node scripts/ci-asc-app-store.mjs <bundle-id> <build number|latest> [new]; "latest" is for DRY_RUN=true only.', 'Nothing was submitted.');
    }
    const privateKeyPem = keyBase64 ? Buffer.from(keyBase64, 'base64').toString('utf8') : readFileSync(keyPath, 'utf8');
    const result = await submitForReview({
      request: client({ keyId, issuerId, privateKeyPem }), bundleId, number, dryRun, uploaded: fresh === 'new',
      notes: process.env.NOTES ?? '', sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    report(result, dryRun, null);
  } catch (error) {
    const failure = error instanceof Refusal ? error.message : `Submitting build ${number ?? '?'} for App Review stopped (${refusalReasons(error)}). Run the lane again; if it stops again, submit the version from ${VERSIONS}.`;
    report({ done: error?.done ?? [], number: number ?? '?' }, dryRun, failure);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
