#!/usr/bin/env node
// Says how a pull request that touches the phone app reaches phones, for the
// Native Runtime check (.github/workflows/native-runtime.yml): over the air, or
// only in a new store build. It labels the PR `ota` or `native-change`, writes one
// line to the job summary, and fails when native code changed without a
// `runtimeVersion` bump or when another open PR bumps to the same version: the
// two would build different apps that take each other's updates.
//
//   PR=2297 IS_FORK=false GH_TOKEN=... node scripts/ci-native-runtime.mjs
//
// It reads what scripts/ci-native-fingerprint.sh wrote to $RUNNER_TEMP.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PLATFORMS = ['ios', 'android'];
const LABELS = {
  ota: { color: '0e8a16', description: 'Changes only the phone app\'s JavaScript: reaches phones over the air after merge' },
  'native-change': { color: 'd93f0b', description: 'Changes the phone app\'s native code: not OTA-compatible; ships only in a new store build' },
};

/** `1.25` after `1.24`: the last number, one higher. */
function nextRuntime(runtime) {
  return runtime.replace(/\d+$/, (last) => String(Number(last) + 1));
}

/**
 * What the check says, as { label, summary, error? }. `changed` lists the platforms whose native
 * code differs from the base. `pulls` are the open PRs as { number, head, base }, each side's
 * runtimeVersion: one claims a version when it moves its base to it, so a PR stacked on another
 * that carries the bump along claims nothing.
 */
export function decide({ number, changed, base, head, pulls }) {
  if (base === head) {
    if (changed.length > 0) {
      return { label: 'native-change', summary: `**Store build needed**: native code changed (${changed.join(', ')}).`, error: `Native code changed (${changed.join(', ')}) without a runtimeVersion bump. Bump runtimeVersion in native/app.json; this PR needs a store build.` };
    }
    return { label: 'ota', summary: `**Over the air**: no native change, so after merge this reaches phones on runtime ${head} without a store build.` };
  }
  const what = changed.length > 0 ? `native code changed (${changed.join(', ')})` : 'no native code changed, but runtimeVersion did';
  const verdict = { label: 'native-change', summary: `**Store build needed**: ${what}. runtimeVersion ${base} -> ${head}; phones get this, and every later update, once they install a build with ${head}.` };
  const others = pulls.filter((pull) => pull.number !== number && pull.head !== pull.base);
  const clash = others.filter((pull) => pull.head === head);
  if (clash.length === 0) return verdict;
  let free = head;
  while (free === head || others.some((pull) => pull.head === free)) free = nextRuntime(free);
  const claimants = clash.map((pull) => `#${pull.number}`).join(', ');
  return { ...verdict, error: `runtimeVersion ${head} is also claimed by open PR ${claimants}. Two different native builds with one runtimeVersion would take each other's over-the-air updates. Bump native/app.json here to ${free}, or re-run this check once ${claimants} moves off ${head} or closes.` };
}

const OPEN_PULLS = `query($owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 50, after: $endCursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        headRef { target { ... on Commit { file(path: "native/app.json") { object { ... on Blob { text } } } } } }
        baseRef { target { ... on Commit { file(path: "native/app.json") { object { ... on Blob { text } } } } } }
      }
    }
  }
}`;

/** The runtimeVersion on one side of a PR; undefined when that side has no readable native/app.json. */
function runtimeAt(ref) {
  try {
    return JSON.parse(ref.target.file.object.text).expo.runtimeVersion;
  } catch {
    return undefined;
  }
}

/** Every open PR with the runtimeVersion at its head and at its base, from `gh api graphql --paginate --slurp`. */
export function readPulls(pages) {
  return pages.flatMap((page) => page.data.repository.pullRequests.nodes)
    .map((pull) => ({ number: pull.number, head: runtimeAt(pull.headRef), base: runtimeAt(pull.baseRef) }))
    .filter((pull) => pull.head !== undefined && pull.base !== undefined);
}

function gh(...args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
}

function openPulls(repository) {
  const [owner, name] = repository.split('/');
  return readPulls(JSON.parse(gh('api', 'graphql', '--paginate', '--slurp', '-f', `query=${OPEN_PULLS}`, '-f', `owner=${owner}`, '-f', `name=${name}`)));
}

/** Leaves the PR with `label` and without the other one. */
function applyLabel(repository, number, label) {
  const { color, description } = LABELS[label];
  // POST creates a missing label with no description, so make it first; a label that exists is left as it is.
  try { execFileSync('gh', ['label', 'create', label, '--repo', repository, '--color', color, '--description', description], { stdio: 'ignore' }); } catch { /* It exists. */ }
  gh('api', `repos/${repository}/issues/${number}/labels`, '-f', `labels[]=${label}`, '--silent');
  const other = Object.keys(LABELS).find((name) => name !== label);
  const current = JSON.parse(gh('api', `repos/${repository}/issues/${number}/labels`)).map((entry) => entry.name);
  if (current.includes(other)) gh('api', '-X', 'DELETE', `repos/${repository}/issues/${number}/labels/${other}`, '--silent');
}

function main() {
  const { GITHUB_REPOSITORY: repository, RUNNER_TEMP: folder, PR, IS_FORK } = process.env;
  if (!repository || !folder || !PR) throw new Error('GITHUB_REPOSITORY, RUNNER_TEMP and PR must be set, as native-runtime.yml sets them.');
  const read = (name) => readFileSync(path.join(folder, name), 'utf8').trim();
  const changed = PLATFORMS.filter((platform) => read(`base-${platform}`) !== read(`head-${platform}`));
  const [base, head] = [read('base-runtime'), read('head-runtime')];
  const { label, summary, error } = decide({ number: Number(PR), changed, base, head, pulls: base === head ? [] : openPulls(repository) });
  console.log(summary.replaceAll('**', ''));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n${error ? `\n${error}\n` : ''}`);
  if (IS_FORK === 'true') console.log(`::notice::This is a fork PR, so the check can't label it. A maintainer adds the ${label} label.`);
  else applyLabel(repository, PR, label);
  if (error) {
    console.log(`::error title=Native Runtime::${error}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
