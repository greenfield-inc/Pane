#!/usr/bin/env node
// Fails when a workflow could put the App Store Connect key where it is not
// masked:
//
// - a step that has ASC_KEY_P8 in its environment (its own, its job's or the
//   workflow's) and runs xcodebuild: xcodebuild turns its environment into
//   build settings, and Run Script phases print them into the build log;
// - a job that reads ASC_KEY_P8 and uploads an artifact: artifacts of a
//   public repository are public, and GitHub never masks their contents.
//
//   node scripts/ci-asc-key-check.mjs [workflow.yml ...]
//
// With no arguments it checks every workflow in .github/workflows. It reads
// the workflows as text, by indentation, the way they are written here (jobs
// at two spaces, steps at four), and ignores comments.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const KEY = 'ASC_KEY_P8';
const RUNS_XCODEBUILD = /\bxcodebuild\b/;
const UPLOADS = /uses:\s*actions\/upload-artifact@/;

/** The workflow's lines without comments and blank lines. */
function codeLines(text) {
  return text.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('#'));
}

/**
 * The places in a workflow where the key could leak, as sentences naming the
 * job and step. Empty means the workflow keeps both rules.
 */
export function keyExposures(text) {
  const lines = codeLines(text);
  const jobsAt = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  const workflowHasKey = lines.slice(0, jobsAt < 0 ? lines.length : jobsAt).some((line) => line.includes(KEY));
  if (jobsAt < 0) return [];
  const jobs = [];
  for (const line of lines.slice(jobsAt + 1)) {
    const job = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (job) jobs.push({ name: job[1], head: [], steps: [], inSteps: false });
    else if (jobs.length === 0) continue;
    else if (/^ {4}steps:\s*$/.test(line)) jobs.at(-1).inSteps = true;
    else if (!jobs.at(-1).inSteps) jobs.at(-1).head.push(line);
    else if (/^ {4}- /.test(line)) jobs.at(-1).steps.push([line]);
    else jobs.at(-1).steps.at(-1)?.push(line);
  }
  const found = [];
  for (const job of jobs) {
    const jobHasKey = workflowHasKey || job.head.some((line) => line.includes(KEY));
    let jobReadsKey = jobHasKey;
    const uploads = [];
    for (const step of job.steps) {
      const text = step.join('\n');
      const name = /name:\s*(.+)/.exec(text)?.[1]?.trim() ?? step[0].trim();
      const hasKey = jobHasKey || text.includes(KEY);
      jobReadsKey ||= hasKey;
      if (hasKey && RUNS_XCODEBUILD.test(text)) found.push(`Job ${job.name}, step "${name}": runs xcodebuild with ${KEY} in its environment, so build phases can print the key into the log.`);
      if (UPLOADS.test(text)) uploads.push(name);
    }
    if (jobReadsKey) {
      for (const name of uploads) found.push(`Job ${job.name}, step "${name}": uploads an artifact in a job that reads ${KEY}; artifacts are public and never masked.`);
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
