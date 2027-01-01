// Pane's Oxlint rules that came from repeated review comments (docs/lint/oxlint.md, "Rules from review
// comments"): each one fails on the code a reviewer had to catch by hand and passes its fix. Runs Oxlint on
// fixture files in a temporary directory.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const oxlintBin = path.join(repoRoot, 'node_modules', 'oxlint', 'bin', 'oxlint');
const pluginPath = path.join(repoRoot, 'tools/oxlint/pane/index.ts');

const repoConfig = () => JSON.parse(fs.readFileSync(path.join(repoRoot, '.oxlintrc.json'), 'utf8'));
const only = rule => ({ plugins: [], jsPlugins: [{ name: 'pane', specifier: pluginPath }], rules: { [`pane/${rule}`]: 'error' } });

/** The lines `rule` reports in Oxlint's unix-format output, by file. */
function reportedBy(rule, output) {
  const reported = {};
  for (const line of output.split('\n')) {
    const match = /^(.+?):(\d+):\d+: .*\((.+)\)\]$/u.exec(line);
    if (match?.[3] === rule) (reported[match[1]] ??= []).push(Number(match[2]));
  }
  return reported;
}

/** Lints `files` ({ relative path: source }) with `config` and returns the lines `rule` reports, by file. */
function lint(rule, files, config = only(rule)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-lint-rules-'));
  try {
    const plugins = config.jsPlugins.map(plugin => ({ ...plugin, specifier: path.resolve(repoRoot, plugin.specifier) }));
    fs.writeFileSync(path.join(dir, '.oxlintrc.json'), JSON.stringify({ ...config, jsPlugins: plugins }));
    for (const [name, source] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), source);
    }
    const run = spawnSync(process.execPath, [oxlintBin, '--config', '.oxlintrc.json', '--format', 'unix', ...Object.keys(files)], { cwd: dir, encoding: 'utf8' });
    const output = `${run.stdout}${run.stderr}`;
    return { reported: reportedBy(rule, output), status: run.status, output };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** One fixture file per snippet, so a snippet may span lines. */
const asFiles = (snippets, name) => Object.fromEntries(snippets.map((source, index) => [name(index), `${source}\n`]));

/**
 * Tests one rule alone: every `flagged` snippet is reported with `message`, and the `allowed` snippets lint
 * clean. `at` names the fixture files, for rules that read the file name.
 */
function rule(name, { flagged, allowed, message, at = index => `src/sample${index}.tsx` }) {
  test(`${name} reports each flagged snippet`, () => {
    const files = asFiles(flagged, at);
    const { reported, status, output } = lint(name, files);
    assert.deepEqual(Object.keys(reported).sort(), Object.keys(files).sort(), output);
    assert.equal(status, 1, output);
    assert.match(output, message);
  });
  test(`${name} allows the fix and the code it does not cover`, () => {
    const { reported, status, output } = lint(name, asFiles(allowed, at));
    assert.deepEqual(reported, {}, output);
    assert.equal(status, 0, output);
  });
}

// #1911: "Open with the system app" and the PDF viewer's Open button passed a file: URL, which main refuses.
rule('no-file-url-open-external', {
  message: /`openExternal` opens only http, https and mailto links .*`openLocalPage`.*`app:showItemInFolder`/u,
  flagged: [
    'export const Open = ({ path }) => <button type="button" onClick={() => void window.electronAPI.openExternal(`file://${path}`)}>Open</button>;',
    "void shell.openExternal('file:///tmp/report.pdf');",
    "void openExternal('FILE:///C:/Users/me/report.pdf');",
    'const fileUrl = `file://${target}`;\nvoid window.electronAPI.openExternal(fileUrl);',
  ],
  allowed: [
    "await window.electronAPI.openExternal('https://runpane.com/docs');",
    'await window.electronAPI.openExternal(`https://github.com/${repo}/pull/${number}`);',
    "await openExternal('mailto:hello@example.com');",
    'await window.electronAPI.openExternal(url);',
    'await window.electronAPI.openLocalPage(`file://${target}`);',
    "let link = 'file:///tmp/a.html';\nlink = next(link);\nawait openExternal(link);",
    "const note = 'file:// links stay inside Pane';\nshow(note);",
  ],
});

// #1806, #1926, #1928: a failed open looked like a dead button, because nothing read main's answer.
rule('no-discarded-ipc-result', {
  message: /`openExternal` answers `\{ success: false, error \}` or rejects .*reportActionFailure/u,
  flagged: [
    'void window.electronAPI.openExternal(url);',
    'window.electronAPI.openExternal(url);',
    'void window.electronAPI?.openExternal(url);',
    'void window.electronAPI.openLocalPage(fileUrl);',
    'export const Link = ({ url }) => <button type="button" onClick={() => void window.electronAPI.openExternal(url)}>Docs</button>;',
  ],
  allowed: [
    'await window.electronAPI.openExternal(url);',
    "void reportActionFailure('Could not open the link', window.electronAPI.openExternal(url));",
    'void window.electronAPI.openExternal(url).then(result => { if (!result.success) setError(result.error); });',
    'void window.electronAPI.openExternal(url).catch(() => undefined);',
    'const opening = window.electronAPI.openExternal(url);\nawait opening;',
    'void window.electronAPI.getConfig();',
  ],
});

test('no-discarded-ipc-result leaves test files alone', () => {
  const { reported, output } = lint('no-discarded-ipc-result', { 'src/open.test.tsx': 'void window.electronAPI.openExternal(url);\n' });
  assert.deepEqual(reported, {}, output);
});

// #1694: the guard on a Session runtime file. A dangling link fails existsSync, so the write went through it.
rule('no-symlink-following-guard', {
  message: /`existsSync` follows symbolic links.*`lstatSync\(file\)` never sees it.*`ENOENT`/u,
  at: index => `src/sample${index}.ts`,
  flagged: [
    "if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error('Session runtime file must not be a symbolic link');",
    'if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) fs.unlinkSync(file);',
    'if (existsSync(file)) {\n  if (!lstatSync(file).isFile()) skip();\n}',
    'const linked = existsSync(file) ? lstatSync(file).isSymbolicLink() : false;',
    'const plain = !fs.existsSync(file) || fs.lstatSync(file).isDirectory();',
  ],
  allowed: [
    'const stat = fs.lstatSync(file);\nif (stat.isSymbolicLink()) refuse();',
    'if (fs.existsSync(marker) && fs.lstatSync(file).isFile()) run();',
    'if (fs.existsSync(file)) fs.readFileSync(file);',
    'if (fs.existsSync(file)) run();\nelse if (fs.lstatSync(file).isSymbolicLink()) refuse();',
    'function entry(file) {\n  if (!fs.existsSync(file)) return undefined;\n  return fs.lstatSync(file);\n}',
  ],
});

// #1761 and #1786: Enter sent a message while a Japanese, Chinese or Korean composition was still open.
rule('require-ime-safe-keydown', {
  message: /React's key event has no `isComposing`.*isImeComposing\(e\)/u,
  flagged: [
    'export const A = () => <input onKeyDown={(e) => { if (e.isComposing) return; send(); }} />;',
    'function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {\n  if (event.key === "Enter" && !event.isComposing) send();\n}',
    "import type { KeyboardEvent } from 'react';\nconst onKey = (event: KeyboardEvent) => { if (event.isComposing) return; send(); };",
    'const onKeyDown: React.KeyboardEventHandler<HTMLInputElement> = event => { if (event.isComposing) return; send(); };',
    'export const B = () => <textarea onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) send(); }} />;',
    'function onKeyDown(event: React.KeyboardEvent) {\n  if (event.nativeEvent.isComposing) return;\n  send();\n}',
  ],
  allowed: [
    "window.addEventListener('keydown', (e) => { if (e.isComposing) return; act(); });",
    'const keydown = (event: KeyboardEvent) => { if (event.isComposing || event.repeat) return; act(); };',
    'export const A = () => <textarea onKeyDown={event => { if (event.nativeEvent.isComposing || event.keyCode === 229) return; send(); }} />;',
    'export const B = () => <input onKeyDown={event => { if (isImeComposing(event)) return; send(); }} />;',
    'export function isImeComposing(event: { nativeEvent: { isComposing: boolean }; keyCode: number }): boolean {\n  return event.nativeEvent.isComposing || event.keyCode === 229;\n}',
    'export const C = () => <input onChange={(e) => { if (e.isComposing) return; }} />;',
  ],
});

test('require-ime-safe-keydown names the missing Safari check, and leaves test files alone', () => {
  const source = 'export const A = () => <input onKeyDown={event => { if (event.nativeEvent.isComposing) return; send(); }} />;\n';
  const { reported, output } = lint('require-ime-safe-keydown', { 'src/Field.tsx': source, 'src/Field.test.tsx': source });
  assert.deepEqual(reported, { 'src/Field.tsx': [1] }, output);
  assert.match(output, /Safari sends the Enter that commits a composition with `isComposing` false and `keyCode` 229/u);
});

// #1996, #1897, #1731: a program named without a folder, started straight from child_process.
const fromChildProcess = "import { execFile, execFileSync, spawn, spawnSync } from 'child_process';\n";
rule('no-bare-windows-spawn', {
  message: /Windows would run a `git` file from the working folder .*windowsProgramToStart\('git', \{ cwd \}\)/u,
  at: index => `src/sample${index}.ts`,
  flagged: [
    `${fromChildProcess}execFile('git', ['rev-parse', 'HEAD'], { cwd }, done);`,
    `${fromChildProcess}spawn('gh', ['auth', 'token'], { windowsHide: true });`,
    `${fromChildProcess}spawnSync(\`tar\`, ['-xf', archive]);`,
    `${fromChildProcess}execFileSync('claude', ['--version']);`,
    "import * as childProcess from 'node:child_process';\nchildProcess.spawn('codex', args);",
    "import { spawn as start } from 'node:child_process';\nstart('pnpm', ['install']);",
    "const { execFileSync } = require('child_process');\nexecFileSync('npm', ['--version']);",
    "import { execFile } from 'child_process';\nimport { promisify } from 'util';\nconst execFileAsync = promisify(execFile);\nawait execFileAsync('powershell.exe', ['-NoProfile', '-Command', script]);",
  ],
  allowed: [
    `${fromChildProcess}spawn(process.execPath, [script]);`,
    `${fromChildProcess}spawn(windowsProgramToStart('git', { cwd }), args, { cwd });`,
    `${fromChildProcess}execFile(windowsSystemProgram('taskkill.exe'), ['/pid', pid], done);`,
    `${fromChildProcess}execFile('/usr/bin/git', ['status'], done);`,
    `${fromChildProcess}execFileSync('C:\\\\Windows\\\\System32\\\\tar.exe', ['-xf', archive]);`,
    `${fromChildProcess}spawn(program, args);`,
    `${fromChildProcess}execFile('ps', ['-Ao', 'pid=,ppid='], done);`,
    `${fromChildProcess}await commandRunner.execFile('git', ['status'], cwd);\nexecFile(tool, [], done);`,
    "import * as pty from '@lydell/node-pty';\npty.spawn('gh', args, options);",
    "function spawn(name) { return name; }\nspawn('git');",
  ],
});

// #2002, #2003, #1987: a failure that reached the person with no code and no next step.
rule('require-pane-error', {
  message: /Throw `new PaneError\(code, message, next\)` from shared\/paneError\.ts/u,
  at: index => `src/sample${index}.ts`,
  flagged: [
    "export function close(deleted) {\n  if (!deleted.success) throw new Error(deleted.error ?? 'Pane could not close the tab.');\n}",
    "export function send() {\n  throw new Error('PTY_HOST_NOT_READY');\n}",
    'export function check(value) {\n  if (!value) throw Error(`No value for ${name}`);\n}',
  ],
  allowed: [
    "export function close() {\n  throw new PaneError('ERR_BROWSER_TAB_CLOSE_FAILED', 'Pane could not close the browser tab. The tab was kept.', 'Close the tab in Pane, then try again.');\n}",
    'export function rethrow(error) {\n  throw error;\n}',
    "export function stopped() {\n  return new Error('not thrown here');\n}",
  ],
});

test('require-pane-error leaves test files alone', () => {
  const { reported, output } = lint('require-pane-error', { 'src/host.test.ts': "throw new Error('expected in a test');\n" });
  assert.deepEqual(reported, {}, output);
});

rule('require-outbound-timeout', {
  message: /Outbound `fetch` must pass a `signal`|Pass an `Error` to `destroy\(new Error\('\.\.\.'\)\)`|Inline `new Promise\(\.\.\., \(\) => setTimeout\(\.\.\.\)\)` inside `Promise\.race`/u,
  at: index => `src/sample${index}.ts`,
  flagged: [
    "await fetch('https://api.example.com/v1/status');",
    "await fetch('https://api.example.com/v1/status', { method: 'POST', body: '{}' });",
    "await net.fetch('https://runpane.com/api/c/capture/', { method: 'POST' });",
    "export const r = await (config.fetch ?? fetch)(url, { method: 'GET' });",
    "request.once('timeout', () => request.destroy());",
    "request.on('timeout', () => { request.destroy(); });",
    "await Promise.race([work, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 30_000))]);",
    "await Promise.race([job.exited, new Promise((resolve) => setTimeout(resolve, 5_000).unref())]);",
    "async function run() { let t; await Promise.race([work, new Promise(resolve => { t = setTimeout(resolve, 5_000); })]); }",
    "function unrelated(id) { clearTimeout(id); } async function leaky() { let t; await Promise.race([work, new Promise(resolve => { t = setTimeout(resolve, 5_000); })]); }",
  ],
  allowed: [
    "await fetch('https://api.example.com/v1/status', { signal: AbortSignal.timeout(15_000) });",
    "await net.fetch('https://runpane.com/api/c/capture/', { method: 'POST', signal: controller.signal });",
    "await fetch('data:image/png;base64,AAAA');",
    "await fetch(`pane-preview://${id}/index.html`);",
    "async function decode(dataUrl: string) { return fetch(dataUrl); }",
    "function wrapper(url: string, init?: RequestInit) { return fetch(url, init); }",
    "function wrapper2(url: string, init: RequestInit) { return fetch(url, { ...init }); }",
    "request.once('timeout', () => request.destroy(new Error('probe timed out')));",
    "request.once('error', () => request.destroy());",
    "async function withTimer(p: Promise<void>) { let timer; try { await Promise.race([p, new Promise(resolve => { timer = setTimeout(resolve, 1_000); })]); } finally { clearTimeout(timer); } }",
  ],
});

test('require-outbound-timeout leaves test files alone', () => {
  const { reported, output } = lint('require-outbound-timeout', {
    'src/client.test.ts': "await fetch('https://example.test');\nrequest.once('timeout', () => request.destroy());\n",
  });
  assert.deepEqual(reported, {}, output);
});

// The repository config: where each rule is on.
const scoped = {
  'no-file-url-open-external': { source: "void shell.openExternal('file:///tmp/a.pdf');\n", on: ['frontend/src/a.tsx', 'main/src/a.ts', 'packages/runpane/src/a.ts', 'scripts/a.mjs'], off: [] },
  'no-symlink-following-guard': { source: 'if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) refuse();\n', on: ['main/src/b.ts', 'packages/runpane/src/b.ts', 'scripts/b.mjs', 'main/src/b.test.ts'], off: [] },
  'no-discarded-ipc-result': { source: 'void window.electronAPI.openExternal(url);\n', on: ['frontend/src/c.tsx'], off: ['frontend/src/c.test.tsx', 'tests/c.spec.ts'] },
  'require-ime-safe-keydown': { source: 'export const A = () => <input onKeyDown={e => { if (e.isComposing) return; }} />;\n', on: ['frontend/src/d.tsx'], off: ['frontend/src/d.test.tsx'] },
  'no-bare-windows-spawn': { source: "import { execFile } from 'child_process';\nexecFile('git', ['status'], () => undefined);\n", on: ['main/src/e.ts', 'main/src/services/e.ts'], off: ['main/src/e.test.ts', 'scripts/e.mjs', 'packages/runpane/src/e.ts'] },
  'require-pane-error': { source: "export function fail() {\n  throw new Error('no code');\n}\n", on: ['main/src/services/browser/f.ts', 'main/src/ptyHost/f.ts'], off: ['main/src/services/browser/f.test.ts', 'main/src/services/f.ts', 'main/src/ipc/f.ts'] },
  'require-outbound-timeout': { source: "await fetch('https://example.test');\n", on: ['main/src/g.ts', 'shared/remoteClient/g.ts', 'packages/runpane/src/g.ts', 'packages/pane-cloud-contract/src/g.ts', 'glasses/src/g.ts', 'frontend/src/g.tsx'], off: ['main/src/g.test.ts', 'scripts/g.mjs'] },
};

for (const [name, { source, on, off }] of Object.entries(scoped)) {
  test(`the repository config turns ${name} on where it applies`, () => {
    const files = Object.fromEntries([...on, ...off].map(file => [file, source]));
    const { reported, output } = lint(name, files, repoConfig());
    assert.deepEqual(Object.keys(reported).sort(), [...on].sort(), output);
  });
}

// The files in main/src that still start a program by bare name are listed in one override. The list only
// shrinks: a file is listed only while the rule still reports it, so a fixed file comes off the list.
test('the no-bare-windows-spawn baseline lists only files the rule still reports', () => {
  const RULE = 'pane/no-bare-windows-spawn';
  const baseline = repoConfig().overrides.filter(override => override.rules?.[RULE] === 'off').flatMap(override => override.files);
  for (const file of baseline) assert.match(file, /^main\/src\/[^*]+\.ts$/u, 'the baseline names files, not globs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-lint-rules-'));
  try {
    const config = path.join(dir, 'baseline.json');
    fs.writeFileSync(config, JSON.stringify(only('no-bare-windows-spawn')));
    const run = spawnSync(process.execPath, [oxlintBin, '--config', config, '--format', 'unix', ...baseline], { cwd: repoRoot, encoding: 'utf8' });
    const output = `${run.stdout}${run.stderr}`;
    assert.deepEqual(Object.keys(reportedBy('no-bare-windows-spawn', output)).sort(), [...baseline].sort(), output);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the require-outbound-timeout baseline lists only files the rule still reports', () => {
  const RULE = 'pane/require-outbound-timeout';
  const baseline = repoConfig().overrides.filter(override => override.rules?.[RULE] === 'off').flatMap(override => override.files);
  for (const file of baseline) assert.match(file, /^[^*]+\.tsx?$/u, 'the baseline names files, not globs');
  if (baseline.length === 0) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-lint-rules-'));
  try {
    const config = path.join(dir, 'baseline.json');
    fs.writeFileSync(config, JSON.stringify(only('require-outbound-timeout')));
    const run = spawnSync(process.execPath, [oxlintBin, '--config', config, '--format', 'unix', ...baseline], { cwd: repoRoot, encoding: 'utf8' });
    const output = `${run.stdout}${run.stderr}`;
    assert.deepEqual(Object.keys(reportedBy('require-outbound-timeout', output)).sort(), [...baseline].sort(), output);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
