// Lint suppressions: one is an `oxlint-disable` comment that names a rule and gives a reason after ` -- `
// (pane/lint-disable-hygiene, with unicorn/no-abusive-eslint-disable for a suppression that names no rule),
// and still suppresses something (scripts/oxlint.mjs). Runs Oxlint on fixture files in a temporary directory.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const oxlintBin = path.join(repoRoot, 'node_modules', 'oxlint', 'bin', 'oxlint');
const RULE = 'pane/lint-disable-hygiene';

const repoConfig = () => JSON.parse(fs.readFileSync(path.join(repoRoot, '.oxlintrc.json'), 'utf8'));
const onlyTheRule = () => ({
  plugins: [],
  jsPlugins: [{ name: 'pane', specifier: path.join(repoRoot, 'tools/oxlint/pane/index.ts') }],
  rules: { [RULE]: 'error' },
});

/** Lints `files` ({ relative path: source }) and returns the lines `rule` reports, by file. */
function lint(files, config = onlyTheRule(), rule = 'lint-disable-hygiene') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-disable-hygiene-'));
  try {
    const plugins = config.jsPlugins.map(plugin => ({ ...plugin, specifier: path.resolve(repoRoot, plugin.specifier) }));
    fs.writeFileSync(path.join(dir, '.oxlintrc.json'), JSON.stringify({ ...config, jsPlugins: plugins }));
    for (const [name, source] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), source);
    }
    const run = spawnSync(process.execPath, [oxlintBin, '--config', '.oxlintrc.json', '--format', 'unix', ...Object.keys(files)], { cwd: dir, encoding: 'utf8' });
    const output = `${run.stdout}${run.stderr}`;
    const reported = {};
    for (const line of output.split('\n')) {
      const match = /^(.+?):(\d+):\d+: .*\((.+)\)\]$/u.exec(line);
      if (match?.[3] === rule) (reported[match[1]] ??= []).push(Number(match[2]));
    }
    return { reported, status: run.status, output };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Each directive on an odd line with a statement after it: a `disable-next-line` that names no rule
 * turns off every rule on the line below, this one included.
 */
const lines = directives => directives.map(directive => `${directive}\nf();\n`).join('');
const oddLines = directives => directives.map((_, index) => index * 2 + 1);

const legacy = [
  '// eslint-disable-next-line no-console -- mirrors main-process logs',
  '// eslint-disable-next-line react-hooks/exhaustive-deps',
  'f(); // eslint-disable-line no-console -- a reason does not make it Oxlint\'s',
  '/* eslint-disable no-console -- the whole file */',
  '/* eslint-enable no-console */',
  '// eslint-disable',
];

const blanket = [
  '// oxlint-disable-next-line',
  'export const y = 1; // oxlint-disable-line',
  '/* oxlint-disable */',
  '// oxlint-disable-next-line -- a reason, but for every rule',
];

const noReason = [
  '// oxlint-disable-next-line eslint/no-control-regex',
  'f(); // oxlint-disable-line react/exhaustive-deps',
  '/* oxlint-disable eslint/no-console, eslint/no-alert */',
  '// oxlint-disable-next-line eslint/no-console --',
  '// oxlint-disable-next-line eslint/no-console --no space after the dashes',
];

const allowed = [
  '// oxlint-disable-next-line eslint/no-control-regex -- ESC starts the codes this strips',
  'f(); // oxlint-disable-line react/exhaustive-deps -- the key stands in for the list',
  '/* oxlint-disable eslint/no-console, eslint/no-alert -- a script for people */',
  '/* oxlint-enable */',
  '/* oxlint-enable eslint/no-console */',
  '// Not a directive: eslint-disable-next-line is what Pane used to write.',
  'const text = "// eslint-disable-next-line no-console";',
  '// oxlint-disabled is a word, not a directive',
];

for (const [name, directives] of Object.entries({ 'eslint-disable and eslint-enable comments': legacy, 'a suppression with no reason': noReason })) {
  test(`fails on ${name}, one line each`, () => {
    const { reported, output } = lint({ 'main/src/sample.ts': lines(directives) });
    assert.deepEqual(reported['main/src/sample.ts'], oddLines(directives), output);
  });
}

test('says which of the two is wrong', () => {
  const { output } = lint({ 'main/src/sample.ts': lines([legacy[0], noReason[0]]) });
  assert.match(output, /:1:\d+: .*Write `oxlint-disable-next-line`/u);
  assert.match(output, /:3:\d+: .*Say why .*eslint\/no-control-regex -- <reason>/u);
});

// A suppression that names no rule turns off this plugin's rule too, so the repository config's
// built-in rule is what reports it. One file each: `/* oxlint-disable */` covers the rest of a file.
test('the repository config fails on a suppression that names no rule', () => {
  const files = Object.fromEntries(blanket.map((directive, index) => [`main/src/blanket${index}.ts`, `${directive}\nexport const x = 1;\n`]));
  const { reported, output } = lint(files, repoConfig(), 'no-abusive-eslint-disable');
  assert.deepEqual(reported, Object.fromEntries(Object.keys(files).map(file => [file, [1]])), output);
});

test('allows a named rule with a reason, oxlint-enable, and text that only mentions a directive', () => {
  const { reported, status, output } = lint({ 'main/src/sample.ts': lines(allowed) });
  assert.deepEqual(reported, {}, output);
  assert.equal(status, 0, output);
});

test('reads a directive in a JSX comment', () => {
  const source = 'export const A = () => <div>\n  {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions */}\n  <span />\n  {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the input owns the keys */}\n  <span />\n</div>;\n';
  const { reported, output } = lint({ 'frontend/src/Sample.tsx': source });
  assert.deepEqual(reported, { 'frontend/src/Sample.tsx': [2] }, output);
});

test('is on in the repository config, and no override turns it off', () => {
  const config = repoConfig();
  assert.equal(config.rules[RULE], 'error');
  const offIn = (config.overrides ?? []).filter(override => override.rules?.[RULE] !== undefined).flatMap(override => override.files);
  assert.deepEqual(offIn, []);
});

test('the repository config reports a reasonless suppression in sources, tests and scripts', () => {
  const places = ['frontend/src/sample.tsx', 'main/src/sample.test.ts', 'packages/runpane/src/sample.ts', 'shared/sample.ts', 'tests/sample.spec.ts', 'scripts/sample.mjs'];
  const { reported, output } = lint(Object.fromEntries(places.map(place => [place, lines([noReason[0], 'export const x = 1;'])])), repoConfig());
  assert.deepEqual(Object.keys(reported).sort(), [...places].sort(), output);
});

test('pnpm lint:ox fails on a suppression that suppresses nothing', () => {
  const runner = fs.readFileSync(path.join(repoRoot, 'scripts/oxlint.mjs'), 'utf8');
  assert.match(runner, /--report-unused-disable-directives-severity=error/u);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-disable-hygiene-'));
  try {
    fs.writeFileSync(path.join(dir, '.oxlintrc.json'), JSON.stringify({ plugins: ['eslint'], rules: { 'eslint/no-debugger': 'error' } }));
    fs.writeFileSync(path.join(dir, 'stale.ts'), '// oxlint-disable-next-line eslint/no-debugger -- nothing here needs it\nexport const x = 1;\n');
    const run = spawnSync(process.execPath, [oxlintBin, '--config', '.oxlintrc.json', '--report-unused-disable-directives-severity=error', 'stale.ts'], { cwd: dir, encoding: 'utf8' });
    assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
    assert.match(`${run.stdout}${run.stderr}`, /Unused oxlint-disable directive/u);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
