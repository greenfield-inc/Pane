// node --test scripts/check-repo-budgets.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { checkAgentGuide, checkWorkflow, measureAuthoredGuide } from './check-repo-budgets.mjs';

const QUALITY = '.github/workflows/quality.yml';
const WORKFLOW = readFileSync(new URL(`../${QUALITY}`, import.meta.url), 'utf8');
const BROWSERS_ACTION = readFileSync(new URL('../.github/actions/playwright-browsers/action.yml', import.meta.url), 'utf8');

const GENERATED = '<!-- pane-agent-context:start -->\n## Pane\n\ngenerated text\n<!-- pane-agent-context:end -->\n';

/** quality.yml with one change, which must apply. */
function workflowWith(from, to) {
  assert.ok(WORKFLOW.includes(from), `quality.yml no longer contains ${JSON.stringify(from)}; update this test`);
  return { [QUALITY]: WORKFLOW.replace(from, to) };
}

test('the generated block and trailing blank lines are not measured', () => {
  // "# Guide", "", "Rule one." is 3 lines and 7 + 1 + 0 + 1 + 9 = 18 bytes, so ceil(18 / 4) = 5 tokens.
  assert.deepEqual(measureAuthoredGuide(`# Guide\n\nRule one.\n\n${GENERATED}`), { lines: 3, bytes: 18, tokens: 5 });
});

test('text after the generated block is measured', () => {
  // The 18 bytes above, then three newlines (the end of "Rule one.", the blank line, and the one that
  // followed the block) and "After." (6): 27 bytes on 6 lines.
  assert.deepEqual(measureAuthoredGuide(`# Guide\n\nRule one.\n\n${GENERATED}After.\n`), { lines: 6, bytes: 27, tokens: 7 });
});

test('a guide at its budget passes, and one line or one byte over fails', () => {
  const budget = { lines: 3, bytes: 18 };
  assert.deepEqual(checkAgentGuide({ agentsText: `# Guide\n\nRule one.\n${GENERATED}`, claudeText: '@AGENTS.md\n', budget }), []);

  const [tooLong, ...rest] = checkAgentGuide({ agentsText: `# Guide\n\nRule\n1\n${GENERATED}`, claudeText: '@AGENTS.md\n', budget });
  assert.deepEqual(rest, []);
  assert.match(tooLong, /^AGENTS\.md: the authored part is 4 lines, 33\.3% over its budget of 3\./);
  assert.match(tooLong, /move the detail to CONTRIBUTING\.md, RUNBOOK\.md or docs\//);

  const [tooBig] = checkAgentGuide({ agentsText: `# Guide\n\nRule one!!\n${GENERATED}`, claudeText: '@AGENTS.md\n', budget });
  assert.match(tooBig, /^AGENTS\.md: the authored part is 19 bytes, 5\.6% over its budget of 18\./);
});

test('instructions added to CLAUDE.md fail', () => {
  const [problem] = checkAgentGuide({ agentsText: '# Guide\n', claudeText: '@AGENTS.md\n\nAlways use tabs.\n' });
  assert.match(problem, /^CLAUDE\.md: must hold only `@AGENTS\.md`/);
});

test('a job with fewer shards than its floor fails', () => {
  const files = workflowWith('        shard: [1, 2, 3, 4, 5]\n', '        shard: [1, 2, 3]\n');
  assert.deepEqual(checkWorkflow({ files }).map((problem) => problem.split(',')[0]), ['quality.yml main-tests: runs in 3 shards']);
});

test('a job that lost its shard matrix fails', () => {
  const files = workflowWith('        shard: [1, 2, 3]\n', '        os: [ubuntu-latest]\n');
  assert.match(checkWorkflow({ files }).join('\n'), /^quality\.yml functional-smoke-webgl: runs in 0 shards, under its floor of 3/);
});

test('runs that are not cancelled by a new push fail', () => {
  const problems = checkWorkflow({ files: workflowWith('cancel-in-progress: true', 'cancel-in-progress: false') });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /cancel-in-progress: true/);
});

test('a dropped check step fails', () => {
  const problems = checkWorkflow({ files: workflowWith('      run: node scripts/ci-test-inventory.mjs check\n', '      run: echo skipped\n') });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^quality\.yml typecheck-lint: no step runs `node scripts\/ci-test-inventory\.mjs check`/);
});

test('a skippable checks job fails', () => {
  const problems = checkWorkflow({ files: { [QUALITY]: WORKFLOW }, skippable: { 'typecheck-lint': 'main' } });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /typecheck-lint is in SKIP_WHEN_UNCHANGED/);
});

test('a cache save that runs on pull requests fails, in the workflow or in an action', () => {
  const inWorkflow = checkWorkflow({ files: workflowWith(" && github.event_name == 'push' && github.ref == 'refs/heads/main' && matrix.suite == 'journeys'", " && matrix.suite == 'journeys'") });
  assert.equal(inWorkflow.length, 1);
  assert.match(inWorkflow[0], /^\.github\/workflows\/quality\.yml: the step ".+" saves a cache on events other than a push to main/);

  const guard = " && github.event_name == 'push' && github.ref == 'refs/heads/main'";
  assert.ok(BROWSERS_ACTION.includes(guard), 'the playwright-browsers action no longer guards its save this way; update this test');
  const inAction = checkWorkflow({ files: { [QUALITY]: WORKFLOW, '.github/actions/playwright-browsers/action.yml': BROWSERS_ACTION.replace(guard, '') } });
  assert.equal(inAction.length, 1);
  assert.match(inAction[0], /^\.github\/actions\/playwright-browsers\/action\.yml: the step ".+" saves a cache on events other than a push to main/);
});

test('a new restore-and-save cache step fails unless its key is listed', () => {
  const step = "    - name: Cache the Vite build\n      uses: actions/cache@v5\n      with:\n        path: frontend/dist\n        key: vite-${{ github.sha }}\n\n";
  const files = workflowWith('    - name: Run main process unit tests\n', `${step}    - name: Run main process unit tests\n`);
  const problems = checkWorkflow({ files });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /the step "Cache the Vite build" uses actions\/cache, which also saves on pull requests \(key `vite-\$\{\{ github\.sha \}\}`\)/);
});
