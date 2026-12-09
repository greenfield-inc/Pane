#!/usr/bin/env node
// Fails when a workflow could put the App Store Connect key where it is not
// masked:
//
// - a step that has ASC_KEY_P8 in its environment (its own, its job's or the
//   workflow's `env:`) and runs xcodebuild: xcodebuild turns its environment
//   into build settings, and Run Script phases print them into the build log;
// - a job that reads ASC_KEY_P8 and uploads an artifact: artifacts of a
//   public repository are public, and GitHub never masks their contents;
// - a step that writes an ASC_* value or the key into $GITHUB_ENV, which
//   would hand it to every later step of the job;
// - a job that parses to no steps, so a layout this check can't read fails
//   instead of passing.
//
//   node scripts/ci-asc-key-check.mjs [workflow.yml ...]
//
// With no arguments it checks every workflow in .github/workflows. It parses
// them as YAML and reads only what a step says directly: its `run:` script,
// `uses:` and `with:`, and the `env:` of the step, its job and the workflow.
// It can't see xcodebuild started from a script file or a composite action
// (`run: ./build.sh`), nor the key held under a secret of another name.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { load } from 'js-yaml';

const KEY = 'ASC_KEY_P8';
const RUNS_XCODEBUILD = /\bxcodebuild\b/;
const UPLOADS = /^actions\/upload-artifact@/;
const WRITES_ENV = /GITHUB_ENV/;
const ASC_VALUE = /\bASC_[A-Z0-9_]+|AuthKey_/;

/** A `run:` script without its comment lines. */
function script(run) {
  return String(run ?? '').split(/\r?\n/).filter((line) => !line.trim().startsWith('#')).join('\n');
}

/**
 * Whether an `env:` block holds the key, by name or by value; it may be a
 * map or one expression string, and both serialize with the name in them.
 */
function envHasKey(env) {
  return JSON.stringify(env ?? {}).includes(KEY);
}

/**
 * The places in a workflow where the key could leak, as sentences naming the
 * job and step. Empty means the workflow keeps every rule.
 */
export function keyExposures(text) {
  const workflow = load(text);
  const jobs = workflow?.jobs;
  if (!(jobs instanceof Object)) return [];
  const workflowHasKey = envHasKey(workflow.env);
  const found = [];
  for (const [jobName, job] of Object.entries(jobs)) {
    // A job that calls a reusable workflow has no steps of its own.
    if (job?.uses !== undefined) continue;
    const steps = Array.isArray(job?.steps) ? job.steps : [];
    if (steps.length === 0) {
      found.push(`Job ${jobName}: parses to no steps, so this check can't tell whether it keeps ${KEY} safe.`);
      continue;
    }
    const jobHasKey = workflowHasKey || envHasKey(job.env);
    let jobReadsKey = jobHasKey;
    const uploads = [];
    steps.forEach((step, index) => {
      const name = step?.name ?? step?.uses ?? `step ${index + 1}`;
      const run = script(step?.run);
      const hasKey = jobHasKey || envHasKey(step?.env);
      jobReadsKey ||= hasKey || run.includes(KEY) || JSON.stringify(step?.with ?? {}).includes(KEY);
      if (hasKey && RUNS_XCODEBUILD.test(run)) found.push(`Job ${jobName}, step "${name}": runs xcodebuild with ${KEY} in its environment, so build phases can print the key into the log.`);
      if (run.split('\n').some((line) => WRITES_ENV.test(line) && ASC_VALUE.test(line))) found.push(`Job ${jobName}, step "${name}": writes an App Store Connect value into $GITHUB_ENV, which hands it to every later step, xcodebuild included.`);
      if (UPLOADS.test(step?.uses ?? '')) uploads.push(name);
    });
    if (jobReadsKey) {
      for (const name of uploads) found.push(`Job ${jobName}, step "${name}": uploads an artifact in a job that reads ${KEY}; artifacts are public and never masked.`);
    }
  }
  return found;
}

function main(files) {
  const dir = '.github/workflows';
  const paths = files.length > 0 ? files : readdirSync(dir).filter((file) => /\.ya?ml$/.test(file)).map((file) => join(dir, file));
  const found = paths.flatMap((path) => keyExposures(readFileSync(path, 'utf8')).map((line) => `${path}: ${line}`));
  for (const line of found) console.error(`::error::${line}`);
  if (found.length > 0) {
    console.error(`Give the key to xcodebuild only as a file written by a step of its own (see "Write the App Store Connect key" in native-testflight.yml), and print logs in the job output instead of uploading them.`);
    process.exitCode = 1;
  } else {
    console.log(`${paths.length} workflow${paths.length === 1 ? '' : 's'}: no step can leak ${KEY}.`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(process.argv.slice(2));
