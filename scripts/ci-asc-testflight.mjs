#!/usr/bin/env node
// Takes a build that is in TestFlight to testers, for the lanes of the
// TestFlight workflow (.github/workflows/native-testflight.yml): waits until
// App Store Connect has processed it, sets its "What to Test", adds it to the
// internal beta groups that don't get every build by themselves and, on the
// external lane, to the external beta groups, then submits it for Beta App
// Review.
//
//   ASC_KEY_ID=... ASC_ISSUER_ID=... ASC_KEY_P8=<base64 .p8> LANE=internal|external \
//     node scripts/ci-asc-testflight.mjs <bundle-id> <build number|latest> [<commit sha>]
//
// - LANE: internal stops at the internal groups; external (the default) goes
//   on to the external groups and Beta App Review.
// - <commit sha>: the commit a build just made was built from. Leave it out
//   to promote a build made earlier: its commit is read from its What to Test.
// - NOTES: What to Test. Empty: the pull requests merged since the previous
//   TestFlight build, or, for a build made earlier, what it already says.
// - DRY_RUN=true: reads from App Store Connect, prints what the lane would
//   do and changes nothing. `latest` names the newest build.
// - TESTFLIGHT_INTERNAL_GROUPS, TESTFLIGHT_EXTERNAL_GROUPS (comma-separated
//   group names) limit the groups; unset, every group of that kind is used.
//
// Run it in a full clone of the repository so it can list the changes.
//
// It never fails the run: whatever App Store Connect refuses becomes a
// ::warning:: and a job-summary line saying what to do by hand. It never
// submits for App Store review and never touches an App Store version
// (scripts/ci-asc-app-store.mjs does), and it never prints the key.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { appStoreConnectToken } from './ci-asc-build-number.mjs';

const API = 'https://api.appstoreconnect.apple.com/v1';
export const WHATS_NEW_LIMIT = 4000;
const COMMIT_MARKER = /^Built from ([0-9a-f]{40})\.?$/m;
const TESTFLIGHT = 'App Store Connect › Apps › Pane › TestFlight';
// buildBetaDetail.externalBuildState values that mean the build was submitted.
const SUBMITTED_STATES = new Set(['WAITING_FOR_BETA_REVIEW', 'IN_BETA_REVIEW', 'BETA_APPROVED', 'IN_BETA_TESTING']);
// Answers worth another poll while waiting: Apple sends a stray 401 for a
// valid token now and then, and 408/429 ask to come back later.
const RETRY_STATUSES = new Set([401, 408, 429]);
const MAX_RETRIES_IN_A_ROW = 5;

/**
 * The beta groups to add the build to: the external groups named in `wanted`
 * when given (comma-separated), otherwise every external group. Names that
 * match no group come back in `missing`, names of internal groups in
 * `internal`.
 */
export function chooseGroups(groups, wanted) {
  const names = (wanted ?? '').split(',').map((name) => name.trim()).filter(Boolean);
  const external = groups.filter((group) => group.attributes?.isInternalGroup === false);
  if (names.length === 0) return { groups: external, missing: [], internal: [] };
  const all = new Set(groups.map((group) => group.attributes?.name));
  const chosen = external.filter((group) => names.includes(group.attributes?.name));
  const found = new Set(chosen.map((group) => group.attributes?.name));
  return {
    groups: chosen,
    missing: names.filter((name) => !all.has(name)),
    internal: names.filter((name) => all.has(name) && !found.has(name)),
  };
}

/**
 * The internal beta groups for the build: those named in `wanted` when given
 * (comma-separated), otherwise all of them. `groups` are the ones to add the
 * build to; `automatic` names those that get every build by themselves.
 * Names that match no group come back in `missing`, names of external groups
 * in `external`.
 */
export function chooseInternalGroups(groups, wanted) {
  const names = (wanted ?? '').split(',').map((name) => name.trim()).filter(Boolean);
  const internal = groups.filter((group) => group.attributes?.isInternalGroup === true);
  const chosen = names.length === 0 ? internal : internal.filter((group) => names.includes(group.attributes?.name));
  const all = new Set(groups.map((group) => group.attributes?.name));
  const found = new Set(chosen.map((group) => group.attributes?.name));
  return {
    groups: chosen.filter((group) => group.attributes?.hasAccessToAllBuilds !== true),
    automatic: chosen.filter((group) => group.attributes?.hasAccessToAllBuilds === true).map((group) => group.attributes?.name),
    missing: names.filter((name) => !all.has(name)),
    external: names.filter((name) => all.has(name) && !found.has(name)),
  };
}

/**
 * The titles of the changes on main, newest first, from `git log
 * --first-parent` records ({ subject, body }). A squash merge's subject is
 * the PR title; a merge commit's title is the first line of its body.
 * Commits that are no pull request (a release bump) are left out.
 */
export function changeTitles(commits) {
  return commits.map(({ subject, body }) => {
    const merge = /^Merge pull request #(\d+) from /.exec(subject);
    if (!merge) return subject.trim();
    const title = (body ?? '').split('\n').map((line) => line.trim()).find(Boolean);
    return title ? `${title} (#${merge[1]})` : '';
  }).filter((title) => /\(#\d+\)$/.test(title));
}

/**
 * "What to Test" for the build: one line per change, then the commit it was
 * built from (the next run reads that line to know where to start), within
 * Apple's 4000-character limit. `titles` null means the previous build's
 * commit is unknown.
 */
export function whatsNewText({ titles, sha, limit = WHATS_NEW_LIMIT }) {
  const footer = `Built from ${sha}.`;
  let header;
  if (titles === null) header = 'The previous TestFlight build has no commit on record, so its changes are not listed.';
  else if (titles.length === 0) header = 'No pull requests merged since the previous TestFlight build.';
  else header = 'Changes since the previous TestFlight build:';
  const lines = (titles ?? []).map((title) => `• ${title}`);
  const join = (kept, dropped) => [header, ...kept, ...(dropped ? [`…and ${dropped} more.`] : []), '', footer].join('\n');
  let kept = lines.length;
  let text = join(lines, 0);
  while (text.length > limit && kept > 0) {
    kept -= 1;
    text = join(lines.slice(0, kept), lines.length - kept);
  }
  return text.length > limit ? text.slice(0, limit) : text;
}

/**
 * "What to Test" from the `notes` input: the notes, then the commit the build
 * was built from when it is known, within Apple's limit.
 */
export function notesText({ notes, sha, limit = WHATS_NEW_LIMIT }) {
  const footer = sha ? `\n\nBuilt from ${sha}.` : '';
  return `${notes.trim().slice(0, limit - footer.length).trimEnd()}${footer}`;
}

/** The commit a previous build's "What to Test" says it was built from. */
export function builtFromCommit(whatsNew) {
  return COMMIT_MARKER.exec(whatsNew ?? '')?.[1] ?? null;
}

/** An App Store Connect error answer, kept to one line. */
export class AscError extends Error {
  constructor(status, body) {
    const errors = body?.errors ?? [];
    const text = errors.map((error) => [error.code, error.title, error.detail].filter(Boolean).join(': ')).join('; ');
    super(`${status} ${text || 'with no error detail'}`.replace(/\s+/g, ' ').slice(0, 600));
    this.status = status;
    this.codes = errors.map((error) => error.code ?? '');
    this.text = errors.map((error) => `${error.title ?? ''} ${error.detail ?? ''}`).join(' ');
    // The reasons Apple nests under a refused App Store submission.
    this.associated = errors.flatMap((error) => Object.values(error.meta?.associatedErrors ?? {}).flat());
  }
}

/**
 * What a refusal means for one action, as { warning } saying what to do in
 * App Store Connect, plus `maybeDone` when Apple's words say it was already
 * done. Those words are free text, so the caller confirms the build's state
 * before it believes them.
 */
export function explainRefusal(action, error, number) {
  const status = error?.status;
  const text = `${(error?.codes ?? []).join(' ')} ${error?.text ?? error?.message ?? ''}`.toLowerCase();
  const maybeDone = (action.name === 'submit' && /already|(in|waiting for) (beta )?review|approved/.test(text) && !/another build/.test(text))
    || (/groups$/i.test(action.name) && status === 409 && /already/.test(text));
  return { ...classify(action, error, number, status, text), maybeDone };
}

function classify(action, error, number, status, text) {
  const by = `then ${action.manual}`;
  // Only a 4xx says something about the account; a 5xx text such as "contact support" does not.
  const refused = status >= 400 && status < 500;
  if (refused && /agreement/.test(text)) {
    return { warning: `App Store Connect refused to ${action.what}: an agreement is missing or expired. The Account Holder must accept the latest agreements in App Store Connect › Business, ${by}` };
  }
  if (refused && /another build/.test(text)) {
    return { warning: `App Store Connect refused to ${action.what}: another build of this version is waiting for Beta App Review. When Apple has reviewed it, ${action.manual}` };
  }
  if (refused && /export compliance|encryption/.test(text)) {
    return { warning: `App Store Connect refused to ${action.what}: build ${number} has no export compliance answer. Answer it on the build in ${TESTFLIGHT} (Pane declares ITSAppUsesNonExemptEncryption false in native/app.json), ${by}` };
  }
  if (refused && /contact|beta app description|feedback email|review detail|test information/.test(text)) {
    return { warning: `App Store Connect refused to ${action.what}: the app's beta review details are incomplete. Fill in Test Information (beta app description, feedback email, review contact) in ${TESTFLIGHT}, ${by}` };
  }
  if (status === 401) {
    return { warning: `App Store Connect did not accept the API key (401) to ${action.what}. Check ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8 in the ios-testflight environment, ${by}` };
  }
  if (status === 403) {
    return { warning: `App Store Connect refused to ${action.what} (403: ${error.message}). The ios-testflight key needs the Admin or App Manager role; ${action.manual}` };
  }
  return { warning: `App Store Connect refused to ${action.what} (${error?.message ?? 'no answer'}). ${capitalize(action.manual)}` };
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Calls the App Store Connect API as request(method, path, body); a refusal throws an AscError. */
export function client({ keyId, issuerId, privateKeyPem, fetchImpl = fetch }) {
  return async function request(method, path, body) {
    // A token lasts 10 minutes and the wait is longer: sign one per call.
    const token = appStoreConnectToken({ keyId, issuerId, privateKeyPem });
    const headers = { Authorization: `Bearer ${token}` };
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetchImpl(`${API}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const raw = await response.text();
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = { errors: [{ detail: raw.slice(0, 300) }] }; }
    if (!response.ok) throw new AscError(response.status, parsed);
    return parsed;
  };
}

/**
 * Polls until the build is VALID, gone bad, or `timeoutMs` passes. A network
 * error, a 5xx, 401, 408 or 429 is tried again, waiting twice as long after
 * each one in a row (up to four intervals); other answers, or
 * MAX_RETRIES_IN_A_ROW failures in a row, end the wait with the error. With
 * `mustExist` (a build made earlier), a build App Store Connect does not
 * list ends the wait at once as `missing`.
 */
export async function waitForBuild({ request, appId, number, timeoutMs, intervalMs, sleep, now = Date.now, log = () => {}, mustExist = false }) {
  const deadline = now() + timeoutMs;
  let failures = 0;
  for (;;) {
    let build = null;
    try {
      const found = await request('GET', `/builds?filter[app]=${appId}&filter[version]=${encodeURIComponent(number)}&sort=-uploadedDate&fields[builds]=version,processingState,uploadedDate&limit=1`);
      build = found?.data?.[0] ?? null;
      failures = 0;
    } catch (error) {
      const retry = !(error instanceof AscError) || error.status >= 500 || RETRY_STATUSES.has(error.status);
      failures += 1;
      if (!retry || failures >= MAX_RETRIES_IN_A_ROW) throw error;
      log(`App Store Connect did not answer (${error.message}); trying again.`);
    }
    const state = build?.attributes?.processingState;
    if (state === 'VALID') return { build };
    if (state === 'FAILED' || state === 'INVALID') return { build, failed: state };
    if (mustExist && failures === 0 && !build) return { build, missing: true };
    if (now() >= deadline) return { build, timedOut: true };
    if (failures === 0) log(build ? `Build ${number} is ${state ?? 'not processed yet'}; waiting.` : `Build ${number} is not in App Store Connect yet; waiting.`);
    await sleep(failures === 0 ? intervalMs : intervalMs * Math.min(2 ** (failures - 1), 4));
  }
}

export function gitChanges(previous, sha) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    git('merge-base', '--is-ancestor', previous, sha);
  } catch {
    return null;
  }
  const out = git('log', '--first-parent', '--format=%s%x1f%b%x1e', `${previous}..${sha}`);
  return changeTitles(out.split('\x1e').map((record) => record.trim()).filter(Boolean).map((record) => {
    const [subject, body] = record.split('\x1f');
    return { subject: subject ?? '', body: body ?? '' };
  }));
}

async function previousCommit(request, appId, buildId) {
  const builds = await request('GET', `/builds?filter[app]=${appId}&sort=-uploadedDate&fields[builds]=version&limit=10`);
  for (const build of builds?.data ?? []) {
    if (build.id === buildId) continue;
    const locs = await request('GET', `/builds/${build.id}/betaBuildLocalizations?fields[betaBuildLocalizations]=locale,whatsNew`);
    for (const loc of locs?.data ?? []) {
      const commit = builtFromCommit(loc.attributes?.whatsNew);
      if (commit) return commit;
    }
  }
  return null;
}

async function setWhatsNew(write, buildId, english, whatsNew) {
  if (english) {
    await write('PATCH', `/betaBuildLocalizations/${english.id}`, { data: { type: 'betaBuildLocalizations', id: english.id, attributes: { whatsNew } } });
  } else {
    await write('POST', '/betaBuildLocalizations', { data: { type: 'betaBuildLocalizations', attributes: { locale: 'en-US', whatsNew }, relationships: { build: { data: { type: 'builds', id: buildId } } } } });
  }
}

const names = (groups) => groups.map((group) => group.attributes?.name).join(', ');

/**
 * Takes build `number` through `lane`. `sha` is the commit a build just made
 * was built from; without it the build is one made earlier (a promotion),
 * which must already be in App Store Connect. With `dryRun` nothing is
 * written and each line says what would happen. Returns { done, warnings,
 * number }, `number` being the build `latest` stood for.
 */
export async function release({ request, bundleId, number, sha = null, lane = 'external', notes = '', dryRun = false, wantedGroups, wantedInternalGroups, changes, timeoutMs = 30 * 60_000, intervalMs = 60_000, sleep, now = Date.now, log = console.error }) {
  const done = [];
  const warnings = [];
  const external = lane === 'external';
  const promoted = !sha;
  const write = dryRun ? async () => null : request;
  const say = (did, would) => (dryRun ? would : did);
  const apps = await request('GET', `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=bundleId&limit=1`);
  const appId = apps?.data?.[0]?.id;
  if (!appId) {
    warnings.push(`App Store Connect has no app with the bundle ID ${bundleId} that this key can see, so nothing was sent to testers. Use a key of the team that owns the app.`);
    return { done, warnings, number };
  }
  if (number === 'latest') {
    const newest = await request('GET', `/builds?filter[app]=${appId}&sort=-uploadedDate&fields[builds]=version&limit=1`);
    number = newest?.data?.[0]?.attributes?.version;
    if (!number) {
      warnings.push('App Store Connect lists no build of the app yet, so there is nothing to show. Run a lane without a build number to upload one.');
      return { done, warnings, number: 'latest' };
    }
    done.push(`The newest build in App Store Connect is ${number}.`);
  }
  const manualAll = external
    ? `in ${TESTFLIGHT}, add build ${number} to its groups and submit it for review.`
    : `in ${TESTFLIGHT}, add build ${number} to the internal groups.`;
  const again = `run the workflow again with lane ${lane} and build ${number} (gh workflow run native-testflight.yml --ref main -f lane=${lane} -f build=${number})`;

  const waited = await waitForBuild({ request, appId, number, timeoutMs: dryRun ? 0 : timeoutMs, intervalMs, sleep, now, log, mustExist: promoted });
  if (waited.missing) {
    warnings.push(`App Store Connect has no build ${number} of the app, so nothing was sent to testers. Check the number in ${TESTFLIGHT}, or leave the build input empty to build and upload a new one.`);
    return { done, warnings, number };
  }
  if (waited.timedOut) {
    warnings.push(dryRun
      ? `Build ${number} is ${waited.build ? 'still processing' : 'not in App Store Connect'}, so a real run would wait for it. Nothing was changed.`
      : `Build ${number} was still ${waited.build ? 'processing' : 'missing from App Store Connect'} after ${Math.round(timeoutMs / 60_000)} minutes, so it was not sent to testers. When it shows in TestFlight, ${again}, or ${manualAll}`);
    return { done, warnings, number };
  }
  if (waited.failed) {
    warnings.push(`App Store Connect marked build ${number} ${waited.failed} while processing it (Apple emails the reason to the account holder), so it was not sent to testers. Fix what Apple names and upload again.`);
    return { done, warnings, number };
  }
  const buildId = waited.build.id;
  done.push(`Build ${number} ${promoted ? 'is processed' : 'finished processing'}.`);

  let all = null;
  const allGroups = async () => {
    all ??= (await request('GET', `/betaGroups?filter[app]=${appId}&fields[betaGroups]=name,isInternalGroup,hasAccessToAllBuilds&limit=200`))?.data ?? [];
    return all;
  };
  // One POST adds every group, so "already" may hold for only some of them.
  const addToGroups = (step, pick) => {
    let chosen = [];
    return {
      ...step,
      run: async () => {
        const picked = pick(await allGroups());
        chosen = picked.groups;
        if (chosen.length === 0) return picked.lines;
        await write('POST', `/builds/${buildId}/relationships/betaGroups`, { data: chosen.map((group) => ({ type: 'betaGroups', id: group.id })) });
        return [...picked.lines, say(`Added to ${picked.kind} ${names(chosen)}.`, `Would add it to ${picked.kind} ${names(chosen)}.`)];
      },
      confirm: async () => {
        const has = await request('GET', `/betaGroups?filter[builds]=${buildId}&fields[betaGroups]=name&limit=200`);
        const ids = new Set((has?.data ?? []).map((group) => group.id));
        const absent = chosen.filter((group) => !ids.has(group.id));
        return absent.length === 0 ? null : `it is not in ${names(absent)}`;
      },
    };
  };

  const steps = [
    {
      name: 'whatsNew', what: `set What to Test on build ${number}`,
      manual: `type What to Test on build ${number} in ${TESTFLIGHT}.`,
      run: async () => {
        const locs = await request('GET', `/builds/${buildId}/betaBuildLocalizations?fields[betaBuildLocalizations]=locale,whatsNew`);
        const english = (locs?.data ?? []).find((loc) => loc.attributes?.locale === 'en-US');
        const current = english?.attributes?.whatsNew ?? '';
        const commit = sha ?? builtFromCommit(current);
        if (notes.trim()) {
          await setWhatsNew(write, buildId, english, notesText({ notes, sha: commit }));
          const from = commit ? '' : ' It names no commit: this build has none on record.';
          return say(`What to Test is the notes given.${from}`, `Would set What to Test to the notes given.${from}`);
        }
        if (promoted && current.trim()) return 'What to Test stays as it is (no notes were given).';
        if (!commit) {
          warnings.push(`Build ${number} has no What to Test and no commit on record to list changes from, so it was left empty. Run again with notes, or type What to Test on the build in ${TESTFLIGHT}.`);
          return null;
        }
        let previous = null;
        try { previous = await previousCommit(request, appId, buildId); } catch (error) { log(`Could not read the previous build's What to Test (${error.message}).`); }
        const titles = previous ? changes(previous, commit) : null;
        await setWhatsNew(write, buildId, english, whatsNewText({ titles, sha: commit }));
        const lists = titles === null ? 'no changes (the previous build has no commit on record)' : `${titles.length} change${titles.length === 1 ? '' : 's'}`;
        return say(`What to Test lists ${lists}.`, `Would set What to Test to list ${lists}.`);
      },
    },
    addToGroups({
      name: 'internalGroups', what: `add build ${number} to the internal groups`,
      manual: `add build ${number} to the internal groups in ${TESTFLIGHT}.`,
    }, (groups) => {
      const picked = chooseInternalGroups(groups, wantedInternalGroups);
      for (const name of picked.missing) {
        warnings.push(`TESTFLIGHT_INTERNAL_GROUPS names "${name}", which is not a beta group of the app. Fix the repository variable, or create the group in ${TESTFLIGHT}.`);
      }
      for (const name of picked.external) {
        warnings.push(`TESTFLIGHT_INTERNAL_GROUPS names "${name}", an external group; it was skipped. External groups get a build on the external lane. Remove it from the repository variable.`);
      }
      const lines = [];
      if (picked.automatic.length > 0) lines.push(`${picked.automatic.join(', ')} ${picked.automatic.length === 1 ? 'gets' : 'get'} every build automatically.`);
      else if (picked.groups.length === 0) {
        warnings.push(`The app has no ${wantedInternalGroups ? 'matching ' : ''}internal beta group, so build ${number} went to no internal testers by this run. Create one in ${TESTFLIGHT}${wantedInternalGroups ? ' or fix TESTFLIGHT_INTERNAL_GROUPS' : ''}.`);
      }
      return { groups: picked.groups, lines, kind: 'the internal groups' };
    }),
    ...(external ? [
      addToGroups({
        name: 'groups', what: `add build ${number} to the external groups`,
        manual: `add build ${number} to the external groups in ${TESTFLIGHT}.`,
      }, (groups) => {
        const picked = chooseGroups(groups, wantedGroups);
        for (const name of picked.missing) {
          warnings.push(`TESTFLIGHT_EXTERNAL_GROUPS names "${name}", which is not a beta group of the app. Fix the repository variable, or create the group in ${TESTFLIGHT}.`);
        }
        for (const name of picked.internal) {
          warnings.push(`TESTFLIGHT_EXTERNAL_GROUPS names "${name}", an internal group; it was skipped. Internal groups are set with TESTFLIGHT_INTERNAL_GROUPS. Remove it from the repository variable.`);
        }
        if (picked.groups.length === 0) {
          warnings.push(`The app has no ${wantedGroups ? 'matching' : 'external'} beta group, so build ${number} went to no external testers. Create one in ${TESTFLIGHT}${wantedGroups ? ' or fix TESTFLIGHT_EXTERNAL_GROUPS' : ''}.`);
        }
        return { groups: picked.groups, lines: [], kind: 'the external groups' };
      }),
      {
        name: 'submit', what: `submit build ${number} for Beta App Review`,
        manual: `submit build ${number} for review from its page in ${TESTFLIGHT}.`,
        run: async () => {
          await write('POST', '/betaAppReviewSubmissions', { data: { type: 'betaAppReviewSubmissions', relationships: { build: { data: { type: 'builds', id: buildId } } } } });
          return say('Submitted for Beta App Review; testers get it once Apple approves (often at once for a version already approved).', 'Would submit it for Beta App Review.');
        },
        confirm: async () => {
          const submission = await request('GET', `/builds/${buildId}/betaAppReviewSubmission?fields[betaAppReviewSubmissions]=betaReviewState`);
          const state = submission?.data?.attributes?.betaReviewState;
          if (state && state !== 'REJECTED') return null;
          const detail = await request('GET', `/builds/${buildId}/buildBetaDetail?fields[buildBetaDetails]=externalBuildState`);
          const built = detail?.data?.attributes?.externalBuildState;
          if (SUBMITTED_STATES.has(built)) return null;
          return `its review state is ${state ?? built ?? 'unknown'}`;
        },
      },
    ] : []),
  ];
  for (const step of steps) {
    try {
      const lines = await step.run();
      done.push(...[lines].flat().filter(Boolean));
    } catch (error) {
      const outcome = explainRefusal(step, error, number);
      if (!outcome.maybeDone) {
        warnings.push(outcome.warning);
        continue;
      }
      let gap;
      try { gap = await step.confirm(); } catch (confirmError) { gap = `checking it failed (${confirmError.message})`; }
      if (gap === null) done.push(`${capitalize(step.what)}: already done.`);
      else warnings.push(`App Store Connect answered that it could not ${step.what} because it was already done (${error.message}), but ${gap}. ${capitalize(step.manual)}`);
    }
  }

  // Where the build stands now, read back, so a run (and a dry run) shows it.
  try {
    const has = await request('GET', `/betaGroups?filter[builds]=${buildId}&fields[betaGroups]=name&limit=200`);
    const detail = await request('GET', `/builds/${buildId}/buildBetaDetail?fields[buildBetaDetails]=internalBuildState,externalBuildState`);
    const states = detail?.data?.attributes ?? {};
    done.push(`Build ${number} ${dryRun ? 'is' : 'is now'} in ${names(has?.data ?? []) || 'no group by name'}; internal state ${states.internalBuildState ?? 'unknown'}, external state ${states.externalBuildState ?? 'unknown'}.`);
  } catch (error) {
    log(`Could not read where build ${number} stands (${error.message}).`);
  }
  return { done, warnings, number };
}

function report({ done, warnings, number }, { lane, dryRun }) {
  const summary = process.env.GITHUB_STEP_SUMMARY;
  const heading = `### TestFlight build ${number}: ${lane} testers${dryRun ? ' (dry run: nothing was changed)' : ''}`;
  const lines = [heading, ...done.map((line) => `- ${line}`), ...warnings.map((line) => `- ⚠️ ${line}`)];
  if (dryRun) console.log('Dry run: nothing was changed.');
  for (const line of done) console.log(line);
  // One line each: an annotation shows only the first line.
  for (const line of warnings) console.log(`::warning::${line.replace(/\s+/g, ' ')}`);
  if (summary) appendFileSync(summary, `${lines.join('\n')}\n`);
}

const USAGE = 'Usage: ASC_KEY_ID=... ASC_ISSUER_ID=... ASC_KEY_P8=<base64> LANE=internal|external node scripts/ci-asc-testflight.mjs <bundle-id> <build number|latest> [<40-character commit sha>]; "latest" is for DRY_RUN=true only. Nothing was sent to testers.';

async function main({ lane, dryRun }) {
  const [bundleId, number, sha] = process.argv.slice(2);
  const { ASC_KEY_ID: keyId, ASC_ISSUER_ID: issuerId, ASC_KEY_P8: keyBase64, ASC_KEY_PATH: keyPath } = process.env;
  const numbered = /^\d+$/.test(number ?? '') || (number === 'latest' && dryRun);
  if (!bundleId || !numbered || (sha && !/^[0-9a-f]{40}$/.test(sha)) || !['internal', 'external'].includes(lane) || !keyId || !issuerId || !(keyBase64 || keyPath)) {
    return { done: [], warnings: [USAGE], number: number ?? '?' };
  }
  const privateKeyPem = keyBase64 ? Buffer.from(keyBase64, 'base64').toString('utf8') : readFileSync(keyPath, 'utf8');
  const request = client({ keyId, issuerId, privateKeyPem });
  return release({
    request, bundleId, number, sha: sha || null, lane, dryRun,
    notes: process.env.NOTES ?? '',
    wantedGroups: process.env.TESTFLIGHT_EXTERNAL_GROUPS,
    wantedInternalGroups: process.env.TESTFLIGHT_INTERNAL_GROUPS,
    changes: gitChanges,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const number = process.argv[3] ?? '?';
  const options = { lane: process.env.LANE || 'external', dryRun: process.env.DRY_RUN === 'true' };
  main(options)
    .catch((error) => ({ done: [], number, warnings: [`Sending build ${number} to testers stopped (${error.message}). ${options.dryRun ? 'Nothing was changed.' : `In ${TESTFLIGHT}, add it to its groups${options.lane === 'external' ? ' and submit it for review' : ''}.`}`] }))
    .then((result) => report(result, options));
}
