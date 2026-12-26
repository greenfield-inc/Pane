// node --test scripts/ci-affected.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { guardViolations, LANE_FREE, LANES, mapProblems, selection } from './ci-affected.mjs';

const ALL_JOBS = Object.values(LANES).flatMap((lane) => lane.jobs).sort();
const real = (changed, options = {}) => selection({ event: 'pull_request', changed, ...options });
const running = (changed, options = {}) => ALL_JOBS.filter((job) => !real(changed, options).skip[job]);
const keys = (value) => Object.keys(value).sort();

test('the lane map covers every selectable job exactly once', () => {
  assert.deepEqual(ALL_JOBS, [
    'cross-os-main-tests',
    'functional-smoke-browser',
    'functional-smoke-electron',
    'functional-smoke-webgl',
    'main-tests',
    'pwa-build',
    'relay-rust',
    'relay-tests',
    'renderer-selection',
    'runpane-wrapper-tests',
  ]);
  assert.equal(new Set(ALL_JOBS).size, ALL_JOBS.length);
  assert.ok(!ALL_JOBS.includes('quality-checks'));
  assert.ok(!ALL_JOBS.includes('typecheck-lint'));
  assert.ok(!ALL_JOBS.includes('markdown-links'));
  assert.ok(!ALL_JOBS.includes('functional-smoke-stabilizing'));
  assert.ok(!LANE_FREE.includes('mobile/'), 'the phone app moved from mobile/ to native/');
});

test('a docs change runs the lanes that build or read docs and skips the rest', () => {
  // runpane's docs index bundles docs/*.md; Electron and Relay Tests build it.
  assert.deepEqual(running(['docs/BROWSER_AGENTS.md']), [
    'functional-smoke-electron',
    'relay-tests',
    'runpane-wrapper-tests',
  ]);
  // Main's summaryPage test reads this HTML as well as runpane's docs build.
  assert.deepEqual(running(['docs/approval-page.html']), [
    'cross-os-main-tests',
    'functional-smoke-electron',
    'main-tests',
    'relay-tests',
    'runpane-wrapper-tests',
  ]);
});

test('a main process change runs main, Electron and Relay Tests only', () => {
  assert.deepEqual(running(['main/src/services/example.ts']), [
    'cross-os-main-tests',
    'functional-smoke-electron',
    'main-tests',
    'relay-tests',
  ]);
});

test('a native phone change skips every selectable lane, but not Quality Checks', () => {
  const result = real(['native/src/features/example.ts']);
  assert.deepEqual(keys(result.skip), ALL_JOBS);
  assert.equal(result.skip['quality-checks'], undefined);
  assert.match(result.why, /LANE_FREE/);
});

test('phone web code selects main, renderer, Electron and Relay Tests', () => {
  assert.deepEqual(running(['frontend/src/remote/runtime/example.ts']), [
    'cross-os-main-tests',
    'functional-smoke-browser',
    'functional-smoke-electron',
    'functional-smoke-webgl',
    'main-tests',
    'pwa-build',
    'relay-tests',
    'renderer-selection',
  ]);
});

test('a renderer change also runs main because its shortcut catalog test scans frontend/src', () => {
  assert.deepEqual(running(['frontend/src/components/example.ts']), [
    'cross-os-main-tests',
    'functional-smoke-browser',
    'functional-smoke-electron',
    'functional-smoke-webgl',
    'main-tests',
    'pwa-build',
    'relay-tests',
    'renderer-selection',
  ]);
});

test('a relay-only change runs the Rust relay checks and Relay Tests', () => {
  assert.deepEqual(running(['relay/src/server.rs']), ['relay-rust', 'relay-tests']);
});

for (const changed of [
  ['.github/workflows/quality.yml'],
  ['.github/actions/setup-pnpm/action.yml'],
  ['scripts/ci-gate.mjs'],
  ['scripts/new-shared-helper.mjs'],
  ['package.json'],
  ['pnpm-lock.yaml'],
  ['patches/example.patch'],
  ['new-top-level/file.ts'],
  ['new-root-file.json'],
]) {
  test(`every lane runs for ${changed[0]}`, () => {
    assert.deepEqual(real(changed).skip, {});
  });
}

for (const options of [
  { event: 'push', ref: 'refs/heads/main' },
  { event: 'merge_group', ref: 'refs/heads/gh-readonly-queue/main/pr-1' },
  { event: 'workflow_dispatch', ref: 'refs/heads/feature' },
  { event: 'release', ref: 'refs/tags/v2.4.291' },
  { event: 'pull_request', ref: 'refs/pull/1/merge', headRef: 'release/2.5' },
  { event: 'pull_request', ref: 'refs/pull/1/merge', headRef: 'releases/2.5' },
  { event: 'pull_request', ref: 'refs/pull/1/merge', baseRef: 'release-hotfix' },
  { event: 'pull_request', ref: 'refs/tags/v2.4.291' },
  { event: 'pull_request', ref: 'refs/heads/release-2.5' },
]) {
  test(`every lane runs for ${options.event} on ${options.headRef ?? options.baseRef ?? options.ref}`, () => {
    assert.deepEqual(real(['docs/BROWSER_AGENTS.md'], options).skip, {});
  });
}

test('empty, unreadable and malformed diffs fail open', () => {
  assert.deepEqual(real([]).skip, {});
  assert.deepEqual(real(null).skip, {});
  assert.deepEqual(real(undefined).skip, {});
  assert.deepEqual(real(['main/src/a.ts', '']).skip, {});
  assert.deepEqual(selection({ event: 'pull_request', changed: ['main/src/a.ts'], lanes: null }).skip, {});
});

test('renames and deletes select by both path names', () => {
  // --no-renames turns a rename into a deleted old path and an added new path.
  assert.deepEqual(running(['docs/old-name.md', 'native/new-name.ts']), [
    'functional-smoke-electron',
    'relay-tests',
    'runpane-wrapper-tests',
  ]);
  assert.deepEqual(running(['main/src/deleted.ts']), [
    'cross-os-main-tests',
    'functional-smoke-electron',
    'main-tests',
    'relay-tests',
  ]);
});

const FIXTURE_LANES = {
  main: { jobs: ['main-tests'], inputs: ['main/', 'lib/'] },
  frontend: { jobs: ['pwa-build'], inputs: ['frontend/', 'lib/'] },
};
const FIXTURE_FREE = ['notes/'];
const pr = (changed) => selection({ event: 'pull_request', changed, lanes: FIXTURE_LANES, laneFree: FIXTURE_FREE });

test('selection skips only lanes no changed path reaches', () => {
  assert.deepEqual(keys(pr(['frontend/page.ts']).skip), ['main-tests']);
  assert.deepEqual(keys(pr(['lib/util.ts']).skip), []);
  assert.deepEqual(keys(pr(['notes/a.md']).skip), ['main-tests', 'pwa-build']);
  assert.deepEqual(pr([]).why, 'the diff lists no files');
  assert.deepEqual(pr(null).why, 'the pull request base or diff could not be read');
});

const FILES = [
  'main/src/a.ts', 'main/src/b.ts', 'lib/util.ts', 'frontend/page.ts', 'frontend/example.test.ts',
  'frontend/playwright.config.ts', 'frontend/assets/logo.png',
  'notes/a.md', 'scripts/tool.js', 'package.json', 'browser.config.ts',
];
const scan = (sources, notRead = []) => guardViolations({
  lanes: FIXTURE_LANES,
  laneFree: FIXTURE_FREE,
  files: [...FILES, ...Object.keys(sources).filter((file) => !FILES.includes(file))],
  read: (file) => sources[file] ?? '',
  notRead,
}).map(({ lane, file, line, target }) => `${lane} ${file}:${line} ${target}`);

test('the guard passes reads inside a lane and reads of unmapped paths', () => {
  assert.deepEqual(scan({
    'main/src/a.ts': "import { x } from '../../lib/util';\nimport './b';\nconst p = require('../../package.json');\nconst t = readFileSync('scripts/tool.js');",
  }), []);
});

test('the guard detects hidden cross-lane reads, including lane-free paths', () => {
  assert.deepEqual(scan({ 'main/src/a.ts': "import page from '../../frontend/page';" }), ['main main/src/a.ts:1 frontend/page.ts']);
  assert.deepEqual(scan({ 'main/src/a.ts': "readFileSync('frontend/assets/logo.png');" }), ['main main/src/a.ts:1 frontend/assets/logo.png']);
  assert.deepEqual(scan({ 'main/src/a.ts': "readFileSync('notes/a.md');" }), ['main main/src/a.ts:1 notes/a.md']);
  assert.deepEqual(scan({ 'main/src/a.ts': "x;\nconst p = path.join(__dirname, '..', '..', 'frontend', 'page.ts');" }), ['main main/src/a.ts:2 frontend/page.ts']);
  assert.deepEqual(scan({ 'main/src/a.ts': "const p = resolve(process.cwd(), '..', 'notes', 'a.md');" }), ['main main/src/a.ts:1 notes/a.md']);
  assert.deepEqual(scan({ 'main/src/a.ts': 'const u = new URL("../../notes/a.md", import.meta.url);' }), ['main main/src/a.ts:1 notes/a.md']);
});

test('the guard strips Vite query and hash suffixes', () => {
  assert.deepEqual(scan({ 'main/src/a.ts': "import x from '../../frontend/page.ts?raw';" }), ['main main/src/a.ts:1 frontend/page.ts']);
  assert.deepEqual(scan({ 'main/src/a.ts': "const x = require('../../frontend/page.ts?url');" }), ['main main/src/a.ts:1 frontend/page.ts']);
});

test('the guard follows a name for the repository root', () => {
  const source = "const repoRoot = path.join(__dirname, '..', '..');\nconst front = path.join(repoRoot, 'frontend');\nconst lib = path.join(repoRoot, 'lib', 'util.ts');";
  assert.deepEqual(scan({ 'main/src/a.ts': source }), ['main main/src/a.ts:2 frontend']);
});

test('the guard fails computed climbs and root names it cannot follow', () => {
  assert.deepEqual(scan({ 'main/src/a.ts': "const root = join(__dirname, '../..');\nspawn('node', ['x'], { cwd: root });" }), ['main main/src/a.ts:1 .']);
  assert.deepEqual(scan({ 'main/src/a.ts': "const root = join(__dirname, '../..');\nlistFiles(root);" }), ['main main/src/a.ts:1 .']);
  assert.deepEqual(scan({ 'main/src/a.ts': "const p = join(__dirname, '..', '..', name);" }), ['main main/src/a.ts:1 .']);
  assert.deepEqual(scan({ 'main/src/a.ts': 'const p = `../../${dir}/page.ts`;' }), ['main main/src/a.ts:1 .']);
});

test('the guard fails a computed path through a bound folder, even with no literal suffix', () => {
  const root = "const root = join(__dirname, '../..');\n";
  assert.deepEqual(scan({ 'main/src/a.ts': `${root}read(join(root, name));` }), ['main main/src/a.ts:2 .']);
  assert.deepEqual(scan({ 'main/src/a.ts': `${root}read(join(root, 'main', name));` }), []);
});

const NARROW_LANES = {
  selected: { jobs: ['pwa-build'], inputs: ['main/src/a.ts'] },
  other: { jobs: ['main-tests'], inputs: ['main/src/b.ts'] },
};
const scanNarrow = (source) => guardViolations({
  lanes: NARROW_LANES,
  laneFree: [],
  files: FILES,
  read: (file) => file === 'main/src/a.ts' ? source : '',
  notRead: [],
}).map(({ lane, file, line, target }) => `${lane} ${file}:${line} ${target}`);

test('an unfollowed current-folder binding can hide other files in that folder', () => {
  assert.deepEqual(scanNarrow('const here = __dirname; listFiles(here);'), ['selected main/src/a.ts:1 main/src']);
});

test('dynamic top-level templates and calls inside interpolations cannot hide reads', () => {
  assert.deepEqual(scan({ 'main/src/a.ts': 'const p = `frontend/${name}`;' }), ['main main/src/a.ts:1 frontend']);
  assert.deepEqual(scan({ 'main/src/a.ts': 'const p = `${readFileSync("../../frontend/page.ts")}`;' }), ['main main/src/a.ts:1 frontend/page.ts']);
  assert.deepEqual(scan({ 'main/src/a.ts': 'const p = `${path.join(__dirname, "../../frontend/page.ts")}`;' }), ['main main/src/a.ts:1 frontend/page.ts']);
  assert.deepEqual(scan({ 'main/src/a.ts': 'const p = `${foo("}") + readFileSync("../../frontend/page.ts")}`;' }), ['main main/src/a.ts:1 frontend/page.ts']);
});

test('new URL resolves a static path from import.meta.url relative to the file', () => {
  assert.deepEqual(scanNarrow("const u = new URL('./b.ts', import.meta.url);"), ['selected main/src/a.ts:1 main/src/b.ts']);
  assert.deepEqual(scanNarrow("const u = new URL('./' + name, import.meta.url);"), ['selected main/src/a.ts:1 main/src']);
  assert.deepEqual(scan({ 'main/src/a.ts': "import './b';\nconst u = new URL('./b.ts', import.meta.url);" }), []);
});

test('the guard ignores comments and honours scoped NOT_READ entries', () => {
  assert.deepEqual(scan({ 'main/src/a.ts': "// see '../../frontend/page'\n/* frontend/page.ts */\nconst ok = 1;" }), []);
  const source = { 'main/src/a.ts': "expect(paths).toEqual(['frontend/assets/logo.png']);" };
  assert.deepEqual(scan(source, [{ file: 'main/src/a.ts', target: 'frontend/assets/logo.png', lanes: ['main'] }]), []);
  assert.deepEqual(scan(source, [{ file: 'main/src/a.ts', target: 'frontend/assets/logo.png', lanes: ['frontend'] }]), ['main main/src/a.ts:1 frontend/assets/logo.png']);
});

const WORKFLOW = `jobs:
  main-tests:
    steps:
    - run: node main/src/a.ts
  pwa-build:
    steps:
    - run: pnpm --filter website build && node scripts/tool.js
  ci-result:
    steps: []
`;

test('the map check accepts a sound map and rejects broken jobs, paths and filters', () => {
  const check = (lanes, laneFree = FIXTURE_FREE, workflowText = WORKFLOW) => mapProblems({ lanes, laneFree, files: FILES, workflowText });
  assert.deepEqual(check(FIXTURE_LANES), ['lane frontend: job pwa-build filters pnpm workspace website, which FILTERS does not map to a folder.']);
  const workflow = WORKFLOW.replace('--filter website ', '');
  assert.deepEqual(check(FIXTURE_LANES, FIXTURE_FREE, workflow), []);
  assert.deepEqual(check({}, FIXTURE_FREE, workflow), ['LANES is empty, so nothing could be selected.']);
  assert.deepEqual(check({ ...FIXTURE_LANES, extra: { jobs: ['not-a-job'], inputs: ['gone/'] } }, FIXTURE_FREE, workflow), [
    'lane extra: job not-a-job is not in scripts/ci-gate.mjs EXPECTED_JOBS.',
    'lane extra: job not-a-job is not in quality.yml.',
    'lane extra: input gone/ names no tracked file.',
  ]);
  assert.deepEqual(check(FIXTURE_LANES, ['notes/', 'gone/'], workflow), ['LANE_FREE entry gone/ names no tracked file.']);
  assert.deepEqual(check(FIXTURE_LANES, FIXTURE_FREE, workflow.replace('main/src/a.ts', 'frontend/page.ts')), [
    "lane main: job main-tests names frontend/page.ts in quality.yml, which is outside the lane's inputs.",
  ]);
});

test('the map check rejects an inventory test outside its lane inputs', () => {
  const testLanes = [{ workflow: 'quality.yml', job: 'main-tests', list: { named: ['frontend/page.ts', 'scripts/tool.js'] } }];
  const workflowText = WORKFLOW.replace('--filter website ', '');
  assert.deepEqual(mapProblems({ lanes: FIXTURE_LANES, laneFree: FIXTURE_FREE, files: FILES, workflowText, testLanes }), [
    "lane main: job main-tests runs frontend/page.ts (scripts/ci-test-inventory.mjs), which is outside the lane's inputs.",
  ]);
});

test('the map check reads Vitest and Playwright inventory entries', () => {
  const testLanes = [
    { workflow: 'quality.yml', job: 'main-tests', list: { vitest: 'frontend' } },
    { workflow: 'quality.yml', job: 'main-tests', list: { playwright: 'frontend/playwright.config.ts' }, files: ['frontend/resolved.spec.ts'] },
  ];
  const workflowText = WORKFLOW.replace('--filter website ', '');
  assert.deepEqual(mapProblems({ lanes: FIXTURE_LANES, laneFree: FIXTURE_FREE, files: FILES, workflowText, testLanes }), [
    "lane main: job main-tests runs frontend/example.test.ts (scripts/ci-test-inventory.mjs), which is outside the lane's inputs.",
    "lane main: job main-tests runs frontend/playwright.config.ts (scripts/ci-test-inventory.mjs), which is outside the lane's inputs.",
    "lane main: job main-tests runs frontend/resolved.spec.ts (scripts/ci-test-inventory.mjs), which is outside the lane's inputs.",
  ]);
});

test('the workflow check sees tracked root config names without a slash', () => {
  const lanes = { ...FIXTURE_LANES, frontend: { ...FIXTURE_LANES.frontend, inputs: [...FIXTURE_LANES.frontend.inputs, 'browser.config.ts'] } };
  const workflowText = WORKFLOW.replace('--filter website ', '').replace('main/src/a.ts', 'browser.config.ts');
  assert.deepEqual(mapProblems({ lanes, laneFree: FIXTURE_FREE, files: FILES, workflowText }), [
    "lane main: job main-tests names browser.config.ts in quality.yml, which is outside the lane's inputs.",
  ]);
});

test('a regex literal holding a backtick does not hide the rest of a file', () => {
  const source = "const SHELL = /[;&|<>`\\n]|\\$\\(/;\nconst m = /read and follow `([^`]+)`/;\nimport page from '../../frontend/page';";
  assert.deepEqual(scan({ 'main/src/a.ts': source }), ['main main/src/a.ts:3 frontend/page.ts']);
});

test('an unclosed template fails as unreadable', () => {
  assert.deepEqual(scan({ 'main/src/a.ts': 'const ratio = a / b; const s = `open\nimport x from "../../frontend/page";' }), ['main main/src/a.ts:1 (unreadable)']);
});

test('the guard sees URL, template, concatenation and dirname path forms', () => {
  const forms = {
    url: "const REPO = fileURLToPath(new URL('../..', import.meta.url));\nconst x = join(REPO, 'frontend');",
    template: 'const x = readFileSync(`${__dirname}/../../frontend/page.ts`);',
    templateOnRoot: "const root = join(__dirname, '..', '..');\nconst x = `${root}/frontend/page.ts`;",
    concatenation: "const x = readFileSync(__dirname + '/../../frontend/page.ts');",
    dirnameRoot: 'const root = path.dirname(path.dirname(__dirname));\nconst x = path.join(root, "frontend");',
    dirnameBase: "const x = path.join(path.dirname(path.dirname(__dirname)), 'frontend', 'page.ts');",
    nestedJoin: "const data = readFileSync(join(__dirname, '../../frontend/page.ts'));",
    fileUrl: "const here = path.dirname(fileURLToPath(import.meta.url));\nconst x = join(here, '..', '..', 'frontend');",
  };
  const found = Object.fromEntries(Object.entries(forms).map(([form, source]) => [form, scan({ 'main/src/a.ts': source })]));
  assert.deepEqual(found, {
    url: ['main main/src/a.ts:2 frontend'],
    template: ['main main/src/a.ts:1 frontend/page.ts'],
    templateOnRoot: ['main main/src/a.ts:2 frontend/page.ts'],
    concatenation: ['main main/src/a.ts:1 frontend/page.ts'],
    dirnameRoot: ['main main/src/a.ts:2 frontend'],
    dirnameBase: ['main main/src/a.ts:1 frontend/page.ts'],
    nestedJoin: ['main main/src/a.ts:1 frontend/page.ts'],
    fileUrl: ['main main/src/a.ts:2 frontend'],
  });
});
