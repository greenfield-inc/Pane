// Rewrites main/src/test/testDurations.json, which splits the main process unit tests into
// shards of about equal time (main/src/test/timedSequencer.ts), from the logs of a Code
// Quality run whose Main Process Tests all passed, read through `gh api`:
//
//   node scripts/record-main-test-durations.mjs --run=<run id>

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DURATIONS = fileURLToPath(new URL('../main/src/test/testDurations.json', import.meta.url));

/** A file this slow gets its own entry; the rest count as their average. */
const OWN_ENTRY_SECONDS = 3;

const FILE_LINE = /✓ (?:\|\w+\| )?(src\/\S+?) \(\d+ tests?[^)]*\) (\d+)ms/g;

/** Seconds by test file, from the file lines of vitest's default reporter. */
export function fileSeconds(log) {
  // Job logs keep vitest's color codes, which sit inside these lines.
  // oxlint-disable-next-line no-control-regex -- ESC is the character to remove.
  const plain = log.replace(/\u001b\[[0-9;]*m/g, '');
  return Object.fromEntries([...plain.matchAll(FILE_LINE)].map(([, file, ms]) => [file, Number(ms) / 1000]));
}

/** The manifest for each platform's seconds by file. */
export function manifest(platforms) {
  const rest = Object.values(platforms).flatMap((files) => Object.values(files).filter((seconds) => seconds < OWN_ENTRY_SECONDS));
  if (rest.length === 0) throw new Error('The logs name no test files, so there is nothing to record. Give a Code Quality run whose Main Process Tests passed: --run=<run id>.');
  const own = (files) => Object.fromEntries(Object.entries(files).filter(([, seconds]) => seconds >= OWN_ENTRY_SECONDS)
    .map(([file, seconds]) => [file, Math.round(seconds)]).sort(([a], [b]) => (a < b ? -1 : 1)));
  return {
    default: Math.round((rest.reduce((sum, seconds) => sum + seconds, 0) / rest.length) * 100) / 100,
    ...Object.fromEntries(Object.entries(platforms).map(([platform, files]) => [platform, own(files)])),
  };
}

function main() {
  const run = /^--run=(\d+)$/.exec(process.argv[2] ?? '')?.[1];
  if (!run) throw new Error('Give the run to read: node scripts/record-main-test-durations.mjs --run=<run id>.');
  // Job logs hold color codes, which gh 2.101 prints only with --allow-escape-sequences.
  const gh = (endpoint, ...args) => execFileSync('gh', ['api', '--allow-escape-sequences', endpoint, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const jobs = gh(`repos/greenfield-inc/Pane/actions/runs/${run}/attempts/1/jobs?per_page=100`, '--paginate', '--jq', '.jobs[] | select(.name | startswith("Main Process Tests")) | "\\(.id) \\(.conclusion) \\(.name)"')
    .split('\n').filter(Boolean).map((line) => /^(\d+) (\S+) (.*)$/.exec(line));
  // A file that failed has no time in the log and would count as a fast one, also when a rerun then passed.
  const failed = jobs.filter(([, , conclusion]) => conclusion !== 'success').map(([, , , name]) => name);
  if (failed.length > 0) throw new Error(`The first attempt of run ${run} did not pass ${failed.join(', ')}, so its times are incomplete. Give a run whose Main Process Tests passed at the first try.`);
  const read = (platform) => Object.assign({}, ...jobs.filter(([, , , name]) => name.includes(platform)).map(([, id]) => fileSeconds(gh(`repos/greenfield-inc/Pane/actions/jobs/${id}/logs`))));
  const durations = manifest({ linux: read('ubuntu'), windows: read('windows') });
  writeFileSync(DURATIONS, `${JSON.stringify(durations, null, 2)}\n`);
  console.log(`Wrote main/src/test/testDurations.json: ${Object.keys(durations.linux).length} Linux and ${Object.keys(durations.windows).length} Windows files of ${OWN_ENTRY_SECONDS} s or more.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
