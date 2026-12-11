#!/usr/bin/env node
// Decides what a run of the iOS release workflow does
// (.github/workflows/native-testflight.yml) before any job asks for the App
// Store Connect key: which lane, whether it builds, and which environment
// holds the key. It refuses a manual run that may not ship, so nobody is
// asked to approve one.
//
//   EVENT_NAME=workflow_dispatch REF=refs/heads/main ACTOR=... TRIGGERING_ACTOR=... \
//     LANE=internal|external|app-store BUILD= DRY_RUN=false RELEASERS=parsakhaz node scripts/ci-ios-release-plan.mjs
//
// It writes lane, mode, environment, build and dry_run to $GITHUB_OUTPUT. The
// check of who started the run is a courtesy: it is a line anyone who can
// push may edit. What keeps the key is the environment's required reviewer
// and its limit to main (docs/NATIVE_MOBILE.md, "iOS releases").
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAIN = 'refs/heads/main';
export const TESTFLIGHT_LANES = ['internal', 'external'];
const LANES = ['build-only', ...TESTFLIGHT_LANES, 'app-store'];
// The same key in both. The second name makes a public release unmistakable
// in the approval prompt.
const ENVIRONMENTS = { internal: 'ios-testflight', external: 'ios-testflight', 'app-store': 'ios-app-store' };

/**
 * What the run does, as { lane, mode, environment, build, dryRun }, or
 * { error } when it may not run. `mode` is `unsigned` (an archive nobody
 * signs, no key), `upload` (build the tip of main, sign and upload it, then
 * the lane) or `promote` (no build: the lane on a build already uploaded, or
 * a dry run).
 */
export function planRun({ event, ref, actor, triggeringActor, lane, build, dryRun, releasers }) {
  const unsigned = { lane: 'build-only', mode: 'unsigned', environment: '', build: '', dryRun: false };
  // A native change merged to main goes to external testers once approved.
  if (event === 'push') {
    if (ref !== MAIN) return unsigned;
    return { lane: 'external', mode: 'upload', environment: ENVIRONMENTS.external, build: '', dryRun: false };
  }
  if (event !== 'workflow_dispatch') return unsigned;

  lane = lane || 'build-only';
  build = (build ?? '').trim();
  if (!LANES.includes(lane)) {
    return { error: `"${lane}" is not a lane. Run the workflow with lane ${LANES.join(', ')}.` };
  }
  if (lane === 'build-only') {
    if (build || dryRun) {
      return { error: 'The build-only lane builds an unsigned archive and uploads nothing, so it takes no build number and no dry run. Clear both inputs, or choose the lane the build should go to.' };
    }
    return unsigned;
  }
  if (ref !== MAIN) {
    return { error: `The ${lane} lane runs from main only, and this run is on ${ref.replace(/^refs\/(heads|tags)\//, '')}. Run the workflow on main, or choose the build-only lane to build an unsigned archive here.` };
  }
  const allowed = (releasers ?? '').split(',').map((name) => name.trim().toLowerCase()).filter(Boolean);
  const may = allowed.join(', ') || 'nobody (RELEASERS is empty in the workflow)';
  for (const [who, did] of [[actor, 'started'], [triggeringActor, 're-ran']]) {
    if (!allowed.includes((who ?? '').toLowerCase())) {
      return { error: `${who || 'An unknown account'} ${did} this run, and only ${may} may run the ${lane} lane. Ask them to run it. Anyone may run the build-only lane.` };
    }
  }
  if (build && !/^[1-9]\d*$/.test(build)) {
    return { error: `"${build}" is not a build number. Give the number of a build already in TestFlight, such as 31, or leave it empty to build the tip of main.` };
  }
  return { lane, mode: build || dryRun ? 'promote' : 'upload', environment: ENVIRONMENTS[lane], build, dryRun: Boolean(dryRun) };
}

/** What the run will do, in one line, for the summary the approver reads. */
export function describePlan(plan, { version, sha, actor }) {
  if (plan.mode === 'unsigned') return `Builds an unsigned archive of Pane ${version} from ${sha}. Nothing is uploaded and no key is used.`;
  const what = plan.build ? `build ${plan.build} (already in TestFlight)` : plan.dryRun ? 'the newest build in TestFlight' : `a new build of Pane ${version} from the tip of main`;
  const far = {
    internal: 'internal testers',
    external: 'internal and external testers, with Beta App Review',
    'app-store': 'App Store review; it is released to the public as soon as Apple approves it',
  }[plan.lane];
  const verb = plan.dryRun ? 'Dry run: shows what would happen taking' : 'Takes';
  return `${verb} ${what} to ${far}. Started by ${actor}. It waits for approval in the ${plan.environment} environment before it can read the App Store Connect key.`;
}

function main() {
  const env = process.env;
  const plan = planRun({
    event: env.EVENT_NAME, ref: env.REF ?? '', actor: env.ACTOR, triggeringActor: env.TRIGGERING_ACTOR,
    lane: env.LANE, build: env.BUILD, dryRun: env.DRY_RUN === 'true', releasers: env.RELEASERS,
  });
  if (plan.error) {
    console.log(`::error::${plan.error} Nothing was built or uploaded.`);
    process.exit(1);
  }
  let version = '?';
  try { version = JSON.parse(readFileSync('native/app.json', 'utf8')).expo.version; } catch { /* the summary says "?" */ }
  const line = describePlan(plan, { version, sha: (env.SHA ?? '').slice(0, 9) || 'this commit', actor: env.TRIGGERING_ACTOR || env.ACTOR });
  console.log(line);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `### iOS ${plan.lane}\n${line}\n`);
  if (env.GITHUB_OUTPUT) {
    appendFileSync(env.GITHUB_OUTPUT, `lane=${plan.lane}\nmode=${plan.mode}\nenvironment=${plan.environment}\nbuild=${plan.build}\ndry_run=${plan.dryRun}\n`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
