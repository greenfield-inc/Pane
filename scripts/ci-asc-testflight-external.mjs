#!/usr/bin/env node
// Hands a build the TestFlight workflow just uploaded to external testers
// (.github/workflows/native-testflight.yml, D-38): waits until App Store
// Connect has processed it, sets its "What to Test" to the pull requests
// merged since the previous TestFlight build, adds it to the app's external
// beta groups and submits it for Beta App Review.
//
//   ASC_KEY_ID=... ASC_ISSUER_ID=... ASC_KEY_P8=<base64 .p8> \
//     node scripts/ci-asc-testflight-external.mjs <bundle-id> <build number> <commit sha>
//
// TESTFLIGHT_EXTERNAL_GROUPS (comma-separated group names) limits the groups;
// unset, every external group gets the build. Run it in a full clone of the
// repository so it can list the changes.
//
// It never fails the run: whatever App Store Connect refuses becomes a
// ::warning:: and a job-summary line saying what to do by hand. It never
// submits for App Store review, never touches an App Store version and never
// prints the key.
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
    || (action.name === 'groups' && status === 409 && /already/.test(text));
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

function client({ keyId, issuerId, privateKeyPem, fetchImpl = fetch }) {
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
 * MAX_RETRIES_IN_A_ROW failures in a row, end the wait with the error.
 */
export async function waitForBuild({ request, appId, number, timeoutMs, intervalMs, sleep, now = Date.now, log = () => {} }) {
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

async function setWhatsNew(request, buildId, whatsNew) {
  const locs = await request('GET', `/builds/${buildId}/betaBuildLocalizations?fields[betaBuildLocalizations]=locale`);
  const english = (locs?.data ?? []).find((loc) => loc.attributes?.locale === 'en-US');
  if (english) {
    await request('PATCH', `/betaBuildLocalizations/${english.id}`, { data: { type: 'betaBuildLocalizations', id: english.id, attributes: { whatsNew } } });
  } else {
    await request('POST', '/betaBuildLocalizations', { data: { type: 'betaBuildLocalizations', attributes: { locale: 'en-US', whatsNew }, relationships: { build: { data: { type: 'builds', id: buildId } } } } });
  }
}

export async function release({ request, bundleId, number, sha, wantedGroups, changes, timeoutMs = 30 * 60_000, intervalMs = 60_000, sleep, now = Date.now, log = console.error }) {
  const done = [];
  const warnings = [];
  const manualAll = `in ${TESTFLIGHT}, add build ${number} to the external groups and submit it for review.`;
  const apps = await request('GET', `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=bundleId&limit=1`);
  const appId = apps?.data?.[0]?.id;
  if (!appId) {
    warnings.push(`App Store Connect has no app with the bundle ID ${bundleId} that this key can see, so build ${number} was not sent to external testers. Use a key of the team that owns the app, or ${manualAll}`);
    return { done, warnings };
  }

  const waited = await waitForBuild({ request, appId, number, timeoutMs, intervalMs, sleep, now, log });
  if (waited.timedOut) {
    warnings.push(`Build ${number} was still ${waited.build ? 'processing' : 'missing from App Store Connect'} after ${Math.round(timeoutMs / 60_000)} minutes, so it was not sent to external testers. When it shows in TestFlight, re-run the "Send to external testers" job, or ${manualAll}`);
    return { done, warnings };
  }
  if (waited.failed) {
    warnings.push(`App Store Connect marked build ${number} ${waited.failed} while processing it (Apple emails the reason to the account holder), so it was not sent to external testers. Fix what Apple names and upload again.`);
    return { done, warnings };
  }
  const buildId = waited.build.id;
  done.push(`Build ${number} finished processing.`);
  let chosenGroups = [];

  const steps = [
    {
      name: 'whatsNew', what: `set What to Test on build ${number}`,
      manual: `type What to Test on build ${number} in ${TESTFLIGHT}.`,
      run: async () => {
        let previous = null;
        try { previous = await previousCommit(request, appId, buildId); } catch (error) { log(`Could not read the previous build's What to Test (${error.message}).`); }
        const titles = previous ? changes(previous, sha) : null;
        await setWhatsNew(request, buildId, whatsNewText({ titles, sha }));
        return `What to Test lists ${titles === null ? 'no changes (the previous build has no commit on record)' : `${titles.length} change${titles.length === 1 ? '' : 's'}`}.`;
      },
    },
    {
      name: 'groups', what: `add build ${number} to the external groups`,
      manual: `add build ${number} to the external groups in ${TESTFLIGHT}.`,
      run: async () => {
        const all = await request('GET', `/betaGroups?filter[app]=${appId}&fields[betaGroups]=name,isInternalGroup&limit=200`);
        const { groups, missing, internal } = chooseGroups(all?.data ?? [], wantedGroups);
        for (const name of missing) {
          warnings.push(`TESTFLIGHT_EXTERNAL_GROUPS names "${name}", which is not a beta group of the app. Fix the repository variable, or create the group in ${TESTFLIGHT}.`);
        }
        for (const name of internal) {
          warnings.push(`TESTFLIGHT_EXTERNAL_GROUPS names "${name}", an internal group, which gets every build already; it was skipped. Remove it from the repository variable.`);
        }
        chosenGroups = groups;
        if (groups.length === 0) {
          warnings.push(`The app has no ${wantedGroups ? 'matching' : 'external'} beta group, so build ${number} went to no external testers. Create one in ${TESTFLIGHT}${wantedGroups ? ' or fix TESTFLIGHT_EXTERNAL_GROUPS' : ''}.`);
          return null;
        }
        await request('POST', `/builds/${buildId}/relationships/betaGroups`, { data: groups.map((group) => ({ type: 'betaGroups', id: group.id })) });
        return `Added to ${groups.map((group) => group.attributes?.name).join(', ')}.`;
      },
      // One POST adds every group, so "already" may hold for only some of them.
      confirm: async () => {
        const has = await request('GET', `/builds/${buildId}/betaGroups?fields[betaGroups]=name&limit=200`);
        const ids = new Set((has?.data ?? []).map((group) => group.id));
        const absent = chosenGroups.filter((group) => !ids.has(group.id));
        return absent.length === 0 ? null : `it is not in ${absent.map((group) => group.attributes?.name).join(', ')}`;
      },
    },
    {
      name: 'submit', what: `submit build ${number} for Beta App Review`,
      manual: `submit build ${number} for review from its page in ${TESTFLIGHT}.`,
      run: async () => {
        await request('POST', '/betaAppReviewSubmissions', { data: { type: 'betaAppReviewSubmissions', relationships: { build: { data: { type: 'builds', id: buildId } } } } });
        return 'Submitted for Beta App Review; testers get it once Apple approves (often at once for a version already approved).';
      },
      confirm: async () => {
        const submission = await request('GET', `/builds/${buildId}/betaAppReviewSubmission?fields[betaAppReviewSubmissions]=betaReviewState`);
        const state = submission?.data?.attributes?.betaReviewState;
        if (state && state !== 'REJECTED') return null;
        const detail = await request('GET', `/builds/${buildId}/buildBetaDetail?fields[buildBetaDetails]=externalBuildState`);
        const external = detail?.data?.attributes?.externalBuildState;
        if (SUBMITTED_STATES.has(external)) return null;
        return `its review state is ${state ?? external ?? 'unknown'}`;
      },
    },
  ];
  for (const step of steps) {
    try {
      const line = await step.run();
      if (line) done.push(line);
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
  return { done, warnings };
}

function report({ done, warnings }, number) {
  const summary = process.env.GITHUB_STEP_SUMMARY;
  const lines = [`### TestFlight build ${number}: external testers`, ...done.map((line) => `- ${line}`), ...warnings.map((line) => `- ⚠️ ${line}`)];
  for (const line of done) console.log(line);
  // One line each: an annotation shows only the first line.
  for (const line of warnings) console.log(`::warning::${line.replace(/\s+/g, ' ')}`);
  if (summary) appendFileSync(summary, `${lines.join('\n')}\n`);
}

async function main() {
  const [bundleId, number, sha] = process.argv.slice(2);
  const { ASC_KEY_ID: keyId, ASC_ISSUER_ID: issuerId, ASC_KEY_P8: keyBase64, ASC_KEY_PATH: keyPath } = process.env;
  if (!bundleId || !number || !/^[0-9a-f]{40}$/.test(sha ?? '') || !keyId || !issuerId || !(keyBase64 || keyPath)) {
    return { done: [], warnings: ['Usage: ASC_KEY_ID=... ASC_ISSUER_ID=... ASC_KEY_P8=<base64> node scripts/ci-asc-testflight-external.mjs <bundle-id> <build number> <40-character commit sha>. Nothing was sent to external testers.'] };
  }
  const privateKeyPem = keyBase64 ? Buffer.from(keyBase64, 'base64').toString('utf8') : readFileSync(keyPath, 'utf8');
  const request = client({ keyId, issuerId, privateKeyPem });
  return release({
    request, bundleId, number, sha,
    wantedGroups: process.env.TESTFLIGHT_EXTERNAL_GROUPS,
    changes: gitChanges,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const number = process.argv[3] ?? '?';
  main()
    .catch((error) => ({ done: [], warnings: [`Sending build ${number} to external testers stopped (${error.message}). In ${TESTFLIGHT}, add it to the external groups and submit it for review.`] }))
    .then((result) => report(result, number));
}
