#!/usr/bin/env node
// Repo budgets: sizes and CI settings that were won once and must not drift back.
//
//   node scripts/check-repo-budgets.mjs   (pnpm check:budgets) prints each gauge
//     and fails when one is over its budget. Type Check and Lint runs it on
//     every pull request, and `pnpm lint` runs it locally.
//
// It reads three files and starts no program, so it takes milliseconds.
//
//   1. The authored part of AGENTS.md (everything outside the
//      pane-agent-context block, which Pane generates) stays within
//      AGENT_GUIDE_BUDGET, and CLAUDE.md stays the one-line pointer to it.
//      Every agent reads both files at the start of every session.
//   2. quality.yml keeps the settings that make CI fast (CI_INVARIANTS below).
//
// The wire-byte budget for remote access is a test, not part of this script:
// main/src/daemon/nbrWireBench.test.ts.

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SKIP_WHEN_UNCHANGED } from './ci-gate.mjs';
import { jobText } from './ci-test-inventory.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Measured on main at v2.4.281: 46 lines, 2,473 bytes (#1995 halved the file).
// The budget is that plus about 20%, so a rule or two fits and a new section does not.
const AGENT_GUIDE_BUDGET = { lines: 55, bytes: 3000 };
const CLAUDE_POINTER = '@AGENTS.md';

const GENERATED_START = '<!-- pane-agent-context:start -->';
const GENERATED_END = '<!-- pane-agent-context:end -->';

/** Tokens are estimated as one per four UTF-8 bytes, the usual rule of thumb for English prose. */
const estimateTokens = (bytes) => Math.ceil(bytes / 4);

/** The size of AGENTS.md without the block Pane generates and without trailing blank lines. */
export function measureAuthoredGuide(agentsText) {
  const text = agentsText.replace(/\r\n/g, '\n');
  const start = text.indexOf(GENERATED_START);
  const end = text.indexOf(GENERATED_END);
  const authored = (start === -1 || end === -1 || end < start
    ? text
    : text.slice(0, start) + text.slice(end + GENERATED_END.length)).trimEnd();
  const bytes = Buffer.byteLength(authored, 'utf8');
  return { lines: authored === '' ? 0 : authored.split('\n').length, bytes, tokens: estimateTokens(bytes) };
}

const percentOver = (actual, budget) => `${(((actual - budget) / budget) * 100).toFixed(1)}%`;

/** Problems with the agent guide files; an empty list means they are within budget. */
export function checkAgentGuide({ agentsText, claudeText, budget = AGENT_GUIDE_BUDGET }) {
  const problems = [];
  const size = measureAuthoredGuide(agentsText);
  for (const unit of ['lines', 'bytes']) {
    if (size[unit] > budget[unit]) {
      problems.push(
        `AGENTS.md: the authored part is ${size[unit]} ${unit}, ${percentOver(size[unit], budget[unit])} over its budget of ${budget[unit]}. `
        + 'Every agent reads this file at the start of every session. Keep each rule to a line or two and move the detail to '
        + 'CONTRIBUTING.md, RUNBOOK.md or docs/, linked from the rule. If the guide has to grow, raise AGENT_GUIDE_BUDGET in '
        + 'scripts/check-repo-budgets.mjs in the same pull request and say why in its description.',
      );
    }
  }
  if (claudeText.trim() !== CLAUDE_POINTER) {
    problems.push(
      `CLAUDE.md: must hold only \`${CLAUDE_POINTER}\`, so Claude Code reads the same guide as every other agent `
      + `(it holds ${Buffer.byteLength(claudeText, 'utf8')} bytes). Put the instructions in AGENTS.md.`,
    );
  }
  return problems;
}

// The settings that make CI fast, each with the cost of losing it.
const CI_INVARIANTS = {
  // Fewer shards than this makes the job, and so the pull request, slower.
  minShards: {
    'main-tests': 5,
    'cross-os-main-tests': 6,
    'functional-smoke-browser': 24,
    'functional-smoke-webgl': 3,
    'renderer-selection': 2,
  },
  // Steps that use actions/cache (restore and save in one), by cache key prefix.
  // Each key names exact content (a pinned version or a lockfile hash), so a
  // pull request that saves one writes what main would have written.
  combinedCacheKeys: ['lychee-', 'electron-', 'relay-', 'pane-direct-'],
  // The job that runs this script and the test inventory.
  checksJob: 'typecheck-lint',
  checkSteps: ['node scripts/check-repo-budgets.mjs', 'node scripts/ci-test-inventory.mjs check'],
};

/** Each step that `uses:` an action matching `pattern`, as its text. */
function stepsUsing(yamlText, pattern) {
  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  const steps = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!pattern.test(lines[index])) continue;
    let from = index;
    while (from > 0 && !/^\s*- /.test(lines[from])) from -= 1;
    const indent = lines[from].search(/\S/);
    let to = from + 1;
    while (to < lines.length && (lines[to].trim() === '' || lines[to].search(/\S/) > indent)) to += 1;
    steps.push(lines.slice(from, to).join('\n'));
  }
  return steps;
}

const stepName = (step) => /name:\s*(.+)/.exec(step)?.[1].trim() ?? '(unnamed step)';

/**
 * Problems with the CI workflow; an empty list means every invariant holds.
 * `files` maps each workflow or action file's repo path to its text, with
 * quality.yml among them.
 */
export function checkWorkflow({ files, invariants = CI_INVARIANTS, skippable = SKIP_WHEN_UNCHANGED }) {
  const problems = [];
  const workflow = files['.github/workflows/quality.yml'] ?? '';
  const fix = 'If this is intended, change CI_INVARIANTS in scripts/check-repo-budgets.mjs in the same pull request and say why in its description.';

  if (!/^ {2}cancel-in-progress: true\s*$/m.test(workflow)) {
    problems.push(`quality.yml: \`concurrency\` no longer sets \`cancel-in-progress: true\`, so a new push to a pull request leaves the old run using runners. ${fix}`);
  }

  for (const [job, min] of Object.entries(invariants.minShards)) {
    const shards = /^ {8}shard: \[([^\]]*)\]/m.exec(jobText(workflow, job) ?? '')?.[1].split(',').filter((entry) => entry.trim()).length ?? 0;
    if (shards < min) {
      problems.push(`quality.yml ${job}: runs in ${shards} shard${shards === 1 ? '' : 's'}, under its floor of ${min}, so the job takes longer. ${fix}`);
    }
  }

  const checksJob = jobText(workflow, invariants.checksJob) ?? '';
  for (const command of invariants.checkSteps) {
    if (!checksJob.includes(command)) {
      problems.push(`quality.yml ${invariants.checksJob}: no step runs \`${command}\`, so that check no longer runs on pull requests. ${fix}`);
    }
  }
  if (skippable[invariants.checksJob]) {
    problems.push(`scripts/ci-gate.mjs: ${invariants.checksJob} is in SKIP_WHEN_UNCHANGED, so a pull request that changes only AGENTS.md or a workflow would skip the budget checks. ${fix}`);
  }

  for (const [file, text] of Object.entries(files)) {
    for (const step of stepsUsing(text, /uses:\s*actions\/cache\/save@/)) {
      if (!(/if:.*github\.event_name == 'push'/.test(step) && /if:.*github\.ref == 'refs\/heads\/main'/.test(step))) {
        problems.push(
          `${file}: the step "${stepName(step)}" saves a cache on events other than a push to main. Pull requests would each write their own copy, `
          + "which fills the repository's cache quota and evicts main's. Add `github.event_name == 'push' && github.ref == 'refs/heads/main'` to its `if:`.",
        );
      }
    }
    for (const step of stepsUsing(text, /uses:\s*actions\/cache@/)) {
      const key = /^\s*key:\s*(.+)$/m.exec(step)?.[1].trim() ?? '';
      if (!invariants.combinedCacheKeys.some((prefix) => key.startsWith(prefix))) {
        problems.push(
          `${file}: the step "${stepName(step)}" uses actions/cache, which also saves on pull requests (key \`${key}\`). `
          + 'Use actions/cache/restore, and an actions/cache/save step that runs only on pushes to main. '
          + "If the key names exact content (a pinned version or a lockfile hash), add its prefix to CI_INVARIANTS.combinedCacheKeys in scripts/check-repo-budgets.mjs instead.",
        );
      }
    }
  }
  return problems;
}

/** quality.yml and every local action it can call, by repo path. */
function readCiFiles() {
  const files = { '.github/workflows/quality.yml': readFileSync(path.join(ROOT, '.github/workflows/quality.yml'), 'utf8') };
  for (const entry of readdirSync(path.join(ROOT, '.github/actions'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = `.github/actions/${entry.name}/action.yml`;
    try {
      files[file] = readFileSync(path.join(ROOT, file), 'utf8');
    } catch {
      // A folder without an action.yml is not an action.
    }
  }
  return files;
}

function main() {
  const started = performance.now();
  const agentsText = readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8');
  const claudeText = readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8');
  const size = measureAuthoredGuide(agentsText);
  const problems = [...checkAgentGuide({ agentsText, claudeText }), ...checkWorkflow({ files: readCiFiles() })];

  console.log('Repo budgets');
  for (const unit of ['lines', 'bytes']) {
    const budget = AGENT_GUIDE_BUDGET[unit];
    console.log(`  AGENTS.md authored ${unit}: ${size[unit]} of ${budget} (${Math.round((size[unit] / budget) * 100)}%)`);
  }
  console.log(`  AGENTS.md authored tokens: about ${size.tokens} of ${estimateTokens(AGENT_GUIDE_BUDGET.bytes)} (bytes / 4)`);
  console.log(`  CI invariants: ${Object.keys(CI_INVARIANTS.minShards).length} shard floors, cache saves on main only, ${CI_INVARIANTS.checkSteps.length} check steps`);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`\nFAIL ${problem}`);
    console.error(`\ncheck-repo-budgets: ${problems.length} problem${problems.length === 1 ? '' : 's'}.`);
    process.exit(1);
  }
  console.log(`ok (${(performance.now() - started).toFixed(0)} ms)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
