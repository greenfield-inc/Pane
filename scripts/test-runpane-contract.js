#!/usr/bin/env node
const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { inShard } = require('./runpane-test-shard');

const rootDir = path.resolve(__dirname, '..');
const npmCli = path.join(rootDir, 'packages', 'runpane', 'dist', 'cli.js');
const pythonSource = path.join(rootDir, 'packages', 'runpane-py', 'src');
const contractPath = path.join(rootDir, 'contracts', 'runpane', 'contract.json');
const contractFixturePath = path.join(rootDir, 'scripts', 'fixtures', 'runpane-contract.json');
const contract = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
const contractFixture = JSON.parse(fs.readFileSync(contractFixturePath, 'utf8'));
const parserSamples = contractFixture.parserSamples;

process.env.RUNPANE_TELEMETRY_DISABLED = '1';
// Run as a caller outside any Pane terminal; checks that need Pane's env set it themselves.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('PANE_') && key !== 'PANE_DIR') delete process.env[key];
}

const platformCases = [
  { platform: { os: 'darwin', arch: 'arm64' }, target: 'client' },
  { platform: { os: 'darwin', arch: 'arm64' }, target: 'daemon' },
  { platform: { os: 'linux', arch: 'x64' }, target: 'client' },
  { platform: { os: 'linux', arch: 'arm64' }, target: 'daemon' },
  { platform: { os: 'win32', arch: 'x64' }, target: 'client' },
  { platform: { os: 'win32', arch: 'arm64' }, target: 'daemon' }
];

const daemonEndpointCases = [
  { appDirectory: '/Users/parsa/.pane', platform: 'darwin' },
  { appDirectory: '/tmp/.pane-test', platform: 'linux' },
  { appDirectory: 'C:\\Users\\Parsa\\.pane', platform: 'win32' },
  { appDirectory: 'c:\\users\\parsa\\.pane', platform: 'win32' }
];

const artifactRelease = {
  tag_name: 'v2.2.8',
  name: 'v2.2.8',
  body: '',
  html_url: 'https://github.com/greenfield-inc/Pane/releases/tag/v2.2.8',
  published_at: '2026-01-01T00:00:00Z',
  prerelease: false,
  draft: false,
  assets: [
    { name: 'Pane-2.2.8-linux-x86_64.AppImage', browser_download_url: 'https://example.test/linux-x64.AppImage' },
    { name: 'Pane-2.2.8-linux-arm64.AppImage', browser_download_url: 'https://example.test/linux-arm64.AppImage' },
    { name: 'Pane-2.2.8-linux-x86_64.deb', browser_download_url: 'https://example.test/linux-x64.deb' },
    { name: 'Pane-2.2.8-linux-arm64.deb', browser_download_url: 'https://example.test/linux-arm64.deb' },
    { name: 'Pane-2.2.8-macOS-arm64.dmg', browser_download_url: 'https://example.test/macos-arm64.dmg' },
    { name: 'Pane-2.2.8-macOS-arm64.zip', browser_download_url: 'https://example.test/macos-arm64.zip' },
    { name: 'Pane-2.2.8-macOS-x64.dmg', browser_download_url: 'https://example.test/macos-x64.dmg' },
    { name: 'Pane-2.2.8-macOS-x64.zip', browser_download_url: 'https://example.test/macos-x64.zip' },
    { name: 'Pane-2.2.8-Windows-x64.exe', browser_download_url: 'https://example.test/win-x64.exe' },
    { name: 'Pane-2.2.8-Windows-arm64.exe', browser_download_url: 'https://example.test/win-arm64.exe' }
  ]
};

const artifactCases = [
  { platform: { os: 'linux', arch: 'x64' }, format: 'appimage' },
  { platform: { os: 'linux', arch: 'arm64' }, format: 'appimage' },
  { platform: { os: 'linux', arch: 'x64' }, format: 'deb' },
  { platform: { os: 'darwin', arch: 'arm64' }, format: 'dmg' },
  { platform: { os: 'darwin', arch: 'x64' }, format: 'zip' },
  { platform: { os: 'win32', arch: 'x64' }, format: 'exe' },
  { platform: { os: 'win32', arch: 'arm64' }, format: 'exe' }
];

const existingReuseCases = [
  { args: ['install', 'daemon', '--pane-path', '/tmp/pane'], expected: true },
  { args: ['install', 'client', '--pane-path', '/tmp/pane'], expected: false },
  { args: ['install', '--pane-path', '/tmp/pane'], expected: false },
  { args: ['update', '--pane-path', '/tmp/pane'], expected: false }
];

const platformEdgeRelease = {
  tag_name: 'v2.2.8',
  name: 'v2.2.8',
  body: '',
  html_url: 'https://github.com/greenfield-inc/Pane/releases/tag/v2.2.8',
  published_at: '2026-01-01T00:00:00Z',
  prerelease: false,
  draft: false,
  assets: [
    { name: 'Pane-2.2.8-darwin-x64.zip', browser_download_url: 'https://example.test/darwin-x64.zip' },
    { name: 'Pane-2.2.8-Windows-x64.zip', browser_download_url: 'https://example.test/windows-x64.zip' }
  ]
};

function ensureBuiltCli() {
  if (!fs.existsSync(npmCli)) {
    throw new Error('packages/runpane/dist/cli.js is missing. Run "pnpm --filter runpane build" first.');
  }
}

function checkGeneratedContractFresh() {
  childProcess.execFileSync(process.execPath, [path.join(rootDir, 'scripts', 'generate-runpane-contract.js'), '--check'], {
    cwd: rootDir,
    stdio: 'inherit'
  });
}

function checkContractDocListsEveryCommand() {
  const doc = fs.readFileSync(path.join(rootDir, 'docs', 'RUNPANE_CLI_CONTRACT.md'), 'utf8');
  const missing = contract.commands
    .flatMap((command) => command.usage)
    .filter((usage) => !doc.includes(usage));
  assert.deepStrictEqual(missing, [], 'docs/RUNPANE_CLI_CONTRACT.md is missing command usages');
}

function findPython() {
  for (const command of [process.env.PYTHON, 'python3', 'python'].filter(Boolean)) {
    try {
      childProcess.execFileSync(command, ['--version'], { stdio: 'ignore' });
      return command;
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error('Could not find a Python executable. Set PYTHON to override.');
}

function runPythonSnippet(source, input) {
  return childProcess.execFileSync(findPython(), ['-c', source], {
    cwd: rootDir,
    encoding: 'utf8',
    input,
    env: {
      ...process.env,
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONPATH: pythonSource
    }
  }).trim();
}

function assertIncludes(text, expected) {
  assert.ok(text.includes(expected), `Expected output to include: ${expected}`);
}

function matchesJsonSchema(value, schema) {
  if (schema.oneOf) {
    return schema.oneOf.filter((candidate) => matchesJsonSchema(value, candidate)).length === 1;
  }
  if (Object.prototype.hasOwnProperty.call(schema, 'const') && value !== schema.const) {
    return false;
  }
  if (schema.type === 'string') {
    return Object.prototype.toString.call(value) === '[object String]' && (!schema.minLength || value.length >= schema.minLength);
  }
  if (schema.type === 'number') {
    return Object.prototype.toString.call(value) === '[object Number]' && Number.isFinite(value);
  }
  if (schema.type === 'object') {
    if (Object.prototype.toString.call(value) !== '[object Object]') return false;
    const properties = schema.properties ?? {};
    const required = schema.required ?? [];
    if (required.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) return false;
    if (schema.additionalProperties === false && Object.keys(value).some((key) => !Object.prototype.hasOwnProperty.call(properties, key))) return false;
    return Object.entries(properties).every(([key, propertySchema]) => (
      !Object.prototype.hasOwnProperty.call(value, key) || matchesJsonSchema(value[key], propertySchema)
    ));
  }
  return true;
}

function assertMatchesJsonSchema(value, schema, label) {
  assert.ok(matchesJsonSchema(value, schema), `${label} does not match its JSON schema: ${JSON.stringify(value)}`);
}

function checkWatchFormatterGoldens() {
  const lines = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'watchLines.js'));
  assert.strictEqual(lines.effectiveWatchHeartbeatMs(180), 120_000);
  assert.strictEqual(lines.effectiveWatchHeartbeatMs(60), 60_000);
  const pythonHeartbeat = JSON.parse(runPythonSnippet(`
import json
from runpane.local_control import effective_watch_heartbeat_ms
print(json.dumps([effective_watch_heartbeat_ms(180), effective_watch_heartbeat_ms(60)]))
`));
  assert.deepStrictEqual(pythonHeartbeat, [120_000, 60_000]);
  const base = {
    gen: 7,
    at: '2026-08-28T00:00:00.000Z',
    paneId: 'pane-1',
    paneName: 'Issue\n538',
    panelId: 'panel-1',
  };
  const pr = { number: 747, url: 'https://github.com/acme/app/pull/747', headOid: 'abc123' };
  const expected = [
    ['agent.ready', 'READY Issue 538 pane pane-1 panel panel-1'],
    ['agent.busy', 'BUSY Issue 538 pane pane-1 panel panel-1'],
    ['agent.blocked', 'BLOCKED Issue 538 pane pane-1 panel panel-1'],
    ['agent.unknown', 'UNKNOWN Issue 538 pane pane-1 panel panel-1'],
    ['agent.idle', 'IDLE Issue 538 10m pane pane-1 panel panel-1', { idleMs: 600000, idleCount: 1 }],
    ['pane.created', 'NEW Issue 538 pane pane-1'],
    ['pane.gone', 'GONE Issue 538 pane pane-1'],
    ['panel.exited', 'EXIT Issue 538 pane pane-1 panel panel-1 code 3', { exitCode: 3 }],
    ['panel.stopped', 'STOPPED Issue 538 pane pane-1 panel panel-1', { running: false }],
    ['panel.stopped', 'STOPPED Issue 538 pane pane-1 panel panel-1', { running: false, baseline: true, changedWhileAway: true }],
    ['panel.paused', 'PAUSED Issue 538 pane pane-1 panel panel-1', { running: false }],
    ['panel.unpaused', 'UNPAUSED Issue 538 pane pane-1 panel panel-1'],
    ['pane.associated', 'JOINED Issue 538 pane pane-1 session session-9', { sessionId: 'session-9' }],
    ['pane.detached', 'LEFT Issue 538 pane pane-1 session session-9', { sessionId: 'session-9' }],
    ['pr.conflicted', 'PR Issue 538 pane pane-1 #747 CONFLICTED', { panelId: undefined, pr }],
    ['pr.checks', 'PR Issue 538 pane pane-1 #747 CHECKS PASSED', { panelId: undefined, pr, checks: 'passed' }],
    [
      'pr.checks',
      'PR Issue 538 pane pane-1 #747 CHECKS FAILED lint,unit_tests,e2e_a',
      { panelId: undefined, pr, checks: 'failed', failingChecks: ['lint', 'unit tests', 'e2e\na'] },
    ],
    ['pr.merged', 'PR Issue 538 pane pane-1 #747 MERGED', { panelId: undefined, pr }],
    [
      'pr.base_changed',
      'PR Issue 538 pane pane-1 #747 BASE CHANGED: The base changed from release/monday to main.',
      { panelId: undefined, pr, base: { from: 'release/monday', to: 'main' }, reason: 'The base changed from release/monday to main.' },
    ],
    [
      'pr.base_deleted',
      'PR Issue 538 pane pane-1 #747 BASE DELETED: The base branch release/monday was deleted.',
      { panelId: undefined, pr, base: { from: 'release/monday', to: 'release/monday' }, reason: 'The base branch release/monday was deleted.' },
    ],
    [
      'agent.report',
      'REPORT Issue 538 pane pane-1 panel panel-1 ready pr#747 fc5dce9',
      { source: 'agent', report: { state: 'ready', pr: 747, head: 'fc5dce9a0b1c', reportedAt: 'T' } },
    ],
    [
      'agent.report',
      `REPORT Issue 538 pane pane-1 panel panel-1 blocked: Which API version? ${'x'.repeat(180)}…`,
      { source: 'agent', report: { state: 'blocked', question: `Which API\nversion? ${'x'.repeat(400)}`, reportedAt: 'T' } },
    ],
    ['agent.report', 'REPORT Issue 538 pane pane-1 panel panel-1 done', { source: 'agent', report: { state: 'done', reportedAt: 'T' } }],
    ['agent.report.missing', 'MISSING REPORT Issue 538 pane pane-1 panel panel-1 ready', { source: 'agent', reason: 'ready', lastOutput: 'Done.' }],
    ['agent.report.missing', 'MISSING REPORT Issue 538 pane pane-1 panel panel-1 exited', { source: 'agent', reason: 'exited' }],
    ['item.created', 'ITEM Issue 538 pane pane-1 panel panel-1 n-1: Ship it?', { source: 'agent', itemId: 'n-1', reason: 'Ship\nit?' }],
    ['item.answered', 'ANSWERED Issue 538 pane pane-1 n-1: Ship it?', { panelId: undefined, source: 'session', itemId: 'n-1', reason: 'Ship it?' }],
    ['session.created', 'SESSION NEW Issue 538 pane pane-1 session session-9', { panelId: undefined, source: 'session', sessionId: 'session-9' }],
    ['session.archived', 'SESSION ARCHIVED Issue 538 pane pane-1 session session-9', { panelId: undefined, source: 'session', sessionId: 'session-9' }],
    ['orchestrator.turn_ended', 'TURN ENDED Issue 538 pane pane-1 panel panel-1 session session-9', { source: 'agent', sessionId: 'session-9', from: 'working', to: 'idle' }],
  ];
  for (const [kind, line, extra = {}] of expected) {
    assert.deepStrictEqual(
      lines.formatWaitResult({ epoch: 'epoch-1', generation: 7, entries: [{ ...base, kind, ...extra }] }, 'lines'),
      [line],
    );
  }
  const pythonLines = JSON.parse(runPythonSnippet(`
import json
import sys
from runpane.local_control import format_workspace_entry_line
print(json.dumps([format_workspace_entry_line(entry) for entry in json.loads(sys.stdin.read())]))
`, JSON.stringify(expected.map(([kind, , extra = {}]) => ({ ...base, kind, ...extra })))));
  assert.deepStrictEqual(pythonLines, expected.map(([, line]) => line), 'Python watch lines must match npm');
  assert.deepStrictEqual(
    lines.formatWaitResult({ epoch: 'epoch-1', generation: 7, entries: [{ ...base, kind: 'agent.ready', baseline: true }] }, 'lines'),
    [],
  );
  // A replayed baseline entry keeps its replay flag in JSON and prints nothing in lines mode.
  const replayed = { ...base, kind: 'agent.ready', baseline: true, replay: true };
  assert.deepStrictEqual(lines.formatWaitResult({ epoch: 'epoch-1', generation: 7, entries: [replayed] }, 'lines'), []);
  assert.deepStrictEqual(
    lines.formatWaitResult({ epoch: 'epoch-1', generation: 7, entries: [replayed] }, 'json').map(JSON.parse),
    [{ ...replayed, epoch: 'epoch-1' }],
  );
  assert.deepStrictEqual(
    lines.formatWaitResult({
      epoch: 'epoch-1',
      generation: 7,
      entries: [{ ...base, kind: 'agent.ready', baseline: true, changedWhileAway: true }],
    }, 'lines'),
    ['CHANGED Issue 538 pane pane-1 panel panel-1'],
  );
  const result = {
    epoch: 'epoch-1',
    generation: 7,
    reset: { reason: 'cursor-truncated' },
    dropped: 2,
    entries: [{ ...base, kind: 'agent.ready', heldInput: '[REDACTED]' }],
  };
  assert.deepStrictEqual(lines.formatWaitResult(result, 'lines'), [
    'RESET cursor-truncated epoch epoch-1',
    'DROPPED 2',
    'READY Issue 538 pane pane-1 panel panel-1',
    'STUCK Issue 538 pane pane-1 panel panel-1 held-input-present',
  ]);
  const jsonLines = lines.formatWaitResult(result, 'json').map(JSON.parse);
  assert.deepStrictEqual(jsonLines[0], { kind: '_reset', reason: 'cursor-truncated', epoch: 'epoch-1', generation: result.generation });
  assert.deepStrictEqual(jsonLines[1], { kind: '_dropped', count: 2, epoch: 'epoch-1', generation: result.generation });
  assert.deepStrictEqual(jsonLines[2], { ...result.entries[0], epoch: result.epoch }, 'JSON mode must preserve structured fields');
  assert.strictEqual(lines.formatNonEntry('_ok', { generation: 7, epoch: 'epoch-1' }, 'lines'), 'WATCH OK gen 7 epoch epoch-1');
  assert.strictEqual(lines.formatNonEntry('_heartbeat', { generation: 7, at: 'T' }, 'lines'), 'HEARTBEAT gen 7 at T');
  assert.strictEqual(lines.formatNonEntry('_reconnected', { generation: 8 }, 'lines'), 'WATCH RECONNECTED gen 8');
  assert.strictEqual(
    lines.formatNonEntry('_error', { code: 'E_BAD\nCODE', message: 'unsafe\nmessage' }, 'lines'),
    'WATCH ERROR E_BAD CODE: unsafe message',
  );
}

function watchResult(generation) {
  return {
    ok: true,
    epoch: 'test-epoch',
    generation,
    entries: [],
    timedOut: true,
    nextCommand: `runpane watch --since ${generation}`,
  };
}

function isExpectedClientDisconnect(error, socket) {
  if (error === null || error === undefined) return false;
  if ((error.code === 'EPIPE' || error.code === 'ENOTCONN') && error.syscall === 'write') return true;
  if (error.code === 'ECONNRESET' && error.syscall === 'read') return true;
  return error.code === 'ERR_STREAM_DESTROYED' && socket.destroyed;
}

async function withFakeDaemon(paneDir, onRequest, action, onFrame = () => {}) {
  const { getPaneDaemonEndpoint } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const endpoint = getPaneDaemonEndpoint(paneDir);
  if (endpoint.transport === 'unix') {
    const socketDir = path.dirname(endpoint.path);
    fs.mkdirSync(socketDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(socketDir, 0o700);
    fs.rmSync(endpoint.path, { force: true });
  }
  const pendingResponseTimers = new Map();
  const unexpectedSocketErrors = [];
  const rememberSocketError = (error, socket) => {
    if (isExpectedClientDisconnect(error, socket)) return;
    unexpectedSocketErrors.push(error);
  };
  const clearResponseTimers = (socket) => {
    const timers = pendingResponseTimers.get(socket);
    if (!timers) return;
    for (const timer of timers) clearTimeout(timer);
    pendingResponseTimers.delete(socket);
  };
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.on('error', (error) => rememberSocketError(error, socket));
    socket.once('close', () => clearResponseTimers(socket));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      while (buffer.includes('\n')) {
        const index = buffer.indexOf('\n');
        const raw = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!raw.trim()) continue;
        const frame = JSON.parse(raw);
        onFrame(frame);
        if (frame.type !== 'request' || frame.id !== 1) continue;
        const response = onRequest(frame);
        if (response.destroy) {
          socket.destroy();
          continue;
        }
        const timer = setTimeout(() => {
          const timers = pendingResponseTimers.get(socket);
          timers?.delete(timer);
          if (timers?.size === 0) pendingResponseTimers.delete(socket);
          if (!socket.destroyed) {
            const reply = response.error
              ? { type: 'response', id: 1, ok: false, error: response.error }
              : { type: 'response', id: 1, ok: true, result: response.result };
            // macOS throws ENOTCONN here, instead of passing it to the
            // callback, when the client hung up during the delay.
            try {
              socket.end(`${JSON.stringify(reply)}\n`, (error) => {
                if (error) rememberSocketError(error, socket);
              });
            } catch (error) {
              rememberSocketError(error, socket);
            }
          }
        }, response.delayMs || 0);
        const timers = pendingResponseTimers.get(socket) ?? new Set();
        timers.add(timer);
        pendingResponseTimers.set(socket, timers);
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint.path, resolve);
  });
  let actionResult;
  let actionError;
  let actionFailed = false;
  try {
    actionResult = await action();
  } catch (error) {
    actionFailed = true;
    actionError = error;
  } finally {
    for (const timers of pendingResponseTimers.values()) {
      for (const timer of timers) clearTimeout(timer);
    }
    pendingResponseTimers.clear();
    await new Promise((resolve) => server.close(resolve));
    if (endpoint.transport === 'unix') {
      fs.rmSync(endpoint.path, { force: true });
      fs.rmSync(path.dirname(endpoint.path), { recursive: true, force: true });
    }
  }
  if (actionFailed) throw actionError;
  if (unexpectedSocketErrors.length > 0) throw unexpectedSocketErrors[0];
  return actionResult;
}

/** Run watch until it exits by itself, for checking its exit code. */
function runWatchToExit(runtime, args, paneDir, timeoutMs = 8_000) {
  return runWatchCli(runtime, args, paneDir, () => false, timeoutMs, {}, true);
}

function runWatchCli(runtime, args, paneDir, until, timeoutMs = 8_000, extraEnv = {}, toExit = false) {
  const python = runtime === 'pip' ? findPython() : undefined;
  const command = runtime === 'npm' ? process.execPath : python;
  const commandArgs = runtime === 'npm' ? [npmCli, ...args] : ['-m', 'runpane', ...args];
  const env = {
    ...process.env,
    PANE_DIR: paneDir,
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONPATH: pythonSource,
    RUNPANE_TELEMETRY_DISABLED: '1',
  };
  delete env.PANE_PANEL_ID;
  Object.assign(env, extraEnv);
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(command, commandArgs, { cwd: rootDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let matched = false;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${runtime} watch timed out. stdout=${stdout} stderr=${stderr}`));
    }, timeoutMs);
    const inspect = () => {
      if (!matched && until(stdout, stderr)) {
        matched = true;
        child.kill();
      }
    };
    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); inspect(); });
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); inspect(); });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (!toExit && !matched && !until(stdout, stderr)) {
        reject(new Error(`${runtime} watch exited before expected output (${code}/${signal}). stdout=${stdout} stderr=${stderr}`));
        return;
      }
      resolve({ stdout, stderr, code, signal });
    });
  });
}

function runCliOnce(runtime, args, paneDir, timeoutMs = 20_000, extraEnv = {}, input = undefined) {
  const command = runtime === 'npm' ? process.execPath : findPython();
  const commandArgs = runtime === 'npm' ? [npmCli, ...args] : ['-m', 'runpane', ...args];
  const env = {
    ...process.env,
    PANE_DIR: paneDir,
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONPATH: pythonSource,
    // The suite reads output as UTF-8; a Windows runner's console code page would turn ` · ` into `�`.
    PYTHONIOENCODING: 'utf-8',
    RUNPANE_TELEMETRY_DISABLED: '1',
  };
  delete env.PANE_PANEL_ID;
  Object.assign(env, extraEnv);
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(command, commandArgs, { cwd: rootDir, env, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    if (input !== undefined) child.stdin.end(input);
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${runtime} ${args.join(' ')} timed out. stdout=${stdout} stderr=${stderr}`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function checkPanesAdoptCliParity() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-adopt-'));
  const args = [
    'panes', 'adopt', '--repo', 'active', '--path', path.join(paneDir, 'existing-worktree'),
    '--name', 'adopted', '--agent', 'claude', '--resume', 'agent-session-1', '--folder', 'Imported',
    '--launch', '--yes', '--json',
  ];
  const daemonResult = {
    ok: true,
    repo: { id: 1, name: 'Pane', path: '/repo', active: true, sessionCount: 1 },
    items: [{ ok: true, index: 0, name: 'adopted', pinned: true, sessionId: 'session-1' }],
  };
  const frames = {};
  try {
    for (const runtime of ['npm', 'pip']) {
      const run = await withFakeDaemon(
        paneDir,
        (frame) => {
          frames[runtime] = frame;
          return { result: daemonResult };
        },
        () => runCliOnce(runtime, args, paneDir),
      );
      assert.strictEqual(run.code, 0, `${runtime} panes adopt exited ${run.code}. stdout=${run.stdout} stderr=${run.stderr}`);
      assert.deepStrictEqual(JSON.parse(run.stdout), daemonResult, `${runtime} panes adopt printed the wrong result`);
    }
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
  assert.strictEqual(frames.npm.channel, 'runpane:panes:adopt');
  assert.deepStrictEqual(frames.pip, frames.npm, 'Python and Node panes adopt sent different daemon requests');
}

async function checkStartLinkParity() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-start-link-'));
  const prompt = 'Fix "can\'t log in" (run *42*) ~ 100% — naïve 日本\nSee the log.';
  const cases = [
    [['links', 'create', '--repo', 'owner/app', '--prompt', prompt, '--agent', 'codex', '--json'], 0],
    [['links', 'create', '--repo', '3', '--prompt', 'hi'], 0],
    [['links', 'create', '--pane', 'p', '--agent', 'codex'], 1],
    [['links', 'create', '--repo', 'a/../b', '--prompt', 'hi'], 1],
    [['links', 'create', '--repo', '3', '--prompt', 'a\u001b[2Jb'], 1],
    [['links', 'create', '--repo', '3', '--prompt', 'x'.repeat(4001)], 1],
    // 1,400 emoji fit the 4,000-character cap but encode to more than the 16,384 characters Pane opens.
    [['links', 'create', '--repo', '3', '--prompt', '\u{1F600}'.repeat(1400)], 1],
    // Invisible and format characters, edge characters npm trim() and Python strip() treat differently, a leading dash.
    [['links', 'create', '--repo', '3', '--prompt', 'hi\u{E0041}'], 1],
    [['links', 'create', '--repo', '3', '--prompt', 'a\u200Bb'], 1],
    [['links', 'create', '--repo', '3', '--prompt', '\uFEFFhi'], 1],
    [['links', 'create', '--repo', '3', '--prompt', '\u001Chi'], 1],
    [['links', 'create', '--repo', '3', '--prompt', 'a\u2028b'], 1],
    // Default-ignorable characters; one emoji variation selector after a visible character is kept.
    [['links', 'create', '--repo', '3', '--prompt', 'a\uFE00b'], 1],
    [['links', 'create', '--repo', '3', '--prompt', 'a\uFE0F\uFE0Fb'], 1],
    [['links', 'create', '--repo', '3', '--prompt', 'a\u3164b'], 1],
    [['links', 'create', '--repo', '3', '--prompt', 'Fix the \u26A0\uFE0F warning'], 0],
    [['links', 'create', '--repo', '3', '--prompt', '--settings=/tmp/x'], 1],
    [['links', 'create', '--repo', '3', '--prompt', 'Fix it.   \n\n\n\n  \nThen stop.', '--json'], 0],
    // No repo: a new Session. A Session by name. --repo with --session, --agent with --session.
    [['links', 'create', '--prompt', prompt, '--agent', 'claude', '--json'], 0],
    [['links', 'create', '--prompt', 'hi', '--session', ' Build fixes ', '--json'], 0],
    [['links', 'create', '--prompt', 'hi', '--repo', '3', '--session', 's'], 1],
    [['links', 'create', '--prompt', 'hi', '--session', 's', '--agent', 'codex'], 1],
    [['links', 'create', '--prompt', 'hi', '--session', '\u200Bs'], 1],
    [['links', 'create', '--prompt', 'hi', '--session', 'a\tb'], 1],
    [['links', 'create', '--prompt', 'hi', '--session', 's'.repeat(101)], 1],
    [['links', 'create', '--pane', 'p', '--web'], 1],
    // --web prints the runpane.com/open form, refused past the 2,048 characters Chrome and Edge pass.
    [['links', 'create', '--prompt', prompt, '--agent', 'codex', '--web'], 0],
    [['links', 'create', '--prompt', 'x'.repeat(2020), '--web'], 1],
    [['links', 'create', '--prompt', 'x'.repeat(2020)], 0],
  ];
  try {
    for (const [args, code] of cases) {
      const [npm, pip] = await Promise.all([runCliOnce('npm', args, paneDir), runCliOnce('pip', args, paneDir)]);
      assert.strictEqual(npm.code, code, `npm ${args.slice(0, 4).join(' ')} exited ${npm.code}: ${npm.stderr}`);
      assert.deepStrictEqual({ code: pip.code, stdout: lf(pip.stdout), stderr: lf(pip.stderr) }, { code: npm.code, stdout: lf(npm.stdout), stderr: lf(npm.stderr) }, `Python and Node differ on links create ${args.slice(2, 4).join(' ')}`);
    }
    const { url, webUrl, html, target } = JSON.parse((await runCliOnce('npm', cases[0][0], paneDir)).stdout);
    assert.deepStrictEqual(target, { kind: 'new', id: 'owner/app', prompt, agent: 'codex', repo: 'owner/app' });
    const parsed = new URL(url);
    assert.strictEqual(parsed.host, 'new');
    assert.deepStrictEqual([...parsed.searchParams], [['agent', 'codex'], ['repo', 'owner/app'], ['prompt', prompt]]);
    assert.strictEqual(webUrl, `https://runpane.com/open${parsed.search}`);
    assert.strictEqual(html, `<a href="${webUrl.replace(/&/g, '&amp;')}">Open in Pane with Codex</a>`);
    const web = await runCliOnce('npm', ['links', 'create', '--prompt', prompt, '--agent', 'codex', '--repo', 'owner/app', '--web'], paneDir);
    assert.strictEqual(web.stdout.trim(), webUrl);
    const session = JSON.parse((await runCliOnce('npm', ['links', 'create', '--prompt', 'hi', '--session', ' Build fixes ', '--json'], paneDir)).stdout);
    assert.deepStrictEqual(session, {
      ok: true,
      url: 'pane://new?session=Build+fixes&prompt=hi',
      webUrl: 'https://runpane.com/open?session=Build+fixes&prompt=hi',
      html: '<a href="https://runpane.com/open?session=Build+fixes&amp;prompt=hi">Open in Pane</a>',
      target: { kind: 'new', prompt: 'hi', session: 'Build fixes' },
    });
    const tooLong = await runCliOnce('npm', ['links', 'create', '--prompt', 'x'.repeat(2020), '--web'], paneDir);
    assertIncludes(tooLong.stderr, 'Chrome and Edge open links up to 2048');
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
}

// Review #1863: the printed switch-back command must work, so a switch back that starts a new
// conversation says so and carries --new-conversation, as switch-profile then requires.
async function checkSwitchProfileGuidance() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-switch-back-'));
  const at = '2026-12-03T00:00:00.000Z';
  const session = (agent, ref) => ({
    id: 'orch-1', name: 'Sales', agent, agentProfile: { ref, hash: 'h' }, internalSessionId: 'internal-1', panelIds: {},
    goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [], associations: [], activity: [],
    revision: 3, createdAt: at, updatedAt: at,
  });
  const cases = [
    { result: { ok: true, session: session('claude', 'tyler/sales'), previous: { agent: 'claude', ref: 'greenfield/orchestrator' }, effect: 'kept', applied: 'now' },
      back: '  to switch back: runpane sessions switch-profile --session orch-1 --profile greenfield/orchestrator\n' },
    { result: { ok: true, session: session('codex', 'greenfield/product-researcher'), previous: { agent: 'codex', ref: 'greenfield/codex-reviewer' }, effect: 'new-conversation', applied: 'now' },
      back: '  to switch back (another new conversation; pass --new-conversation only with the person\'s OK): runpane sessions switch-profile --session orch-1 --profile greenfield/codex-reviewer --new-conversation\n' },
    { result: { ok: true, session: session('codex', 'greenfield/product-researcher'), previous: { agent: 'claude', ref: 'greenfield/orchestrator' }, effect: 'new-conversation', applied: 'now' },
      back: '  to switch back (another new conversation; pass --new-conversation only with the person\'s OK): runpane sessions switch-profile --session orch-1 --profile greenfield/orchestrator --agent claude --new-conversation\n' },
  ];
  try {
    for (const runtime of ['npm', 'pip']) {
      for (const { result, back } of cases) {
        const run = await withFakeDaemon(paneDir, () => ({ result }), () => runCliOnce(runtime, ['sessions', 'switch-profile', '--session', 'orch-1', '--profile', result.session.agentProfile.ref], paneDir));
        assert.strictEqual(run.code, 0, `${runtime} switch-profile exited ${run.code}. stdout=${run.stdout} stderr=${run.stderr}`);
        assertIncludes(run.stdout.replace(/\r\n/g, '\n'), back);
      }
    }
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
}

async function checkPanesCreateBaseNotice() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-create-base-'));
  const notice = 'Could not refresh origin/main before creating this Pane (git fetch timed out after 10s). '
    + 'It starts from the local origin/main at b08541d, which may be behind the remote. '
    + 'Check the network or credentials, then run `git pull --rebase origin main` in the Pane if it needs newer commits.';
  const item = {
    ok: true, index: 0, name: 'worker', pinned: false, sessionId: 'session-1', paneId: 'session-1',
    base: { ref: 'origin/main', commit: 'b08541d7', refresh: 'failed', notice },
  };
  const daemonResult = { ok: true, repo: { id: 1, name: 'Pane', path: '/repo', active: true, sessionCount: 1 }, items: [item] };
  // A field this CLI doesn't know yet is dropped, not rejected: that is how an
  // older CLI reads `base`.
  const futureResult = { ...daemonResult, items: [{ ...item, fromAFutureDaemon: { anything: true } }] };
  try {
    for (const runtime of ['npm', 'pip']) {
      const run = (args) => withFakeDaemon(paneDir, () => ({ result: futureResult }), () => runCliOnce(runtime, args, paneDir));
      const human = await run(['panes', 'create', '--repo', 'active', '--name', 'worker', '--agent', 'claude', '--yes']);
      assert.strictEqual(human.code, 0, `${runtime} panes create exited ${human.code}. stdout=${human.stdout} stderr=${human.stderr}`);
      assertIncludes(human.stdout.replace(/\r\n/g, '\n'), `\n  ! ${notice}\n`);
      const json = await run(['panes', 'create', '--repo', 'active', '--name', 'worker', '--agent', 'claude', '--yes', '--json']);
      assert.strictEqual(json.code, 0, `${runtime} panes create --json exited ${json.code}. stderr=${json.stderr}`);
      assert.deepStrictEqual(JSON.parse(json.stdout).items[0].base, item.base, `${runtime} panes create --json lost base`);
      if (runtime === 'npm') {
        assert.deepStrictEqual(JSON.parse(json.stdout), daemonResult, 'npm panes create --json kept an unknown field');
      }
    }
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
}

async function checkWatchStreamParity() {
  for (const runtime of ['npm', 'pip']) {
    const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), `runpane-watch-${runtime}-`));
    const requests = [];
    try {
      const selfTest = await withFakeDaemon(
        paneDir,
        (frame) => {
          requests.push(frame.args[0]);
          return { result: watchResult(5) };
        },
        () => runWatchCli(runtime, ['watch', '--self-test', '--as', 'named-backlog'], paneDir, stdout => stdout.includes('WATCH OK gen 5 epoch test-epoch')),
      );
      assertIncludes(selfTest.stdout, 'WATCH OK gen 5 epoch test-epoch');
      assert.strictEqual(requests.length, 1);
      assert.strictEqual(requests[0].as, undefined, 'self-test must not use or advance a named cursor');
      assert.strictEqual(requests[0].since, undefined);
      assert.strictEqual(requests[0].from, 'now');
      assert.strictEqual(requests[0].timeoutMs, 0);
      assert.strictEqual(requests[0].idleAfterMs, 0);

      const oneShot = await withFakeDaemon(
        paneDir,
        () => ({ result: {
          ...watchResult(6),
          entries: [{
            gen: 6,
            at: '2026-08-28T00:00:00.000Z',
            kind: 'agent.ready',
            paneId: 'pane-1',
            paneName: 'One',
            panelId: 'panel-1',
            source: 'agent',
          }],
        } }),
        () => runWatchCli(runtime, ['watch', '--json', '--timeout-ms', '0'], paneDir, stdout => stdout.includes('"kind":"agent.ready"')),
      );
      assert.ok(!oneShot.stdout.includes('"kind":"_ok"'), 'one-shot JSON must retain its legacy entry-only shape');

      const healthyTimeouts = [];
      const healthy = await withFakeDaemon(
        paneDir,
        frame => {
          healthyTimeouts.push(frame.args[0].timeoutMs);
          return { result: watchResult(7), delayMs: Math.min(700, frame.args[0].timeoutMs) };
        },
        () => runWatchCli(
          runtime,
          ['watch', '--follow', '--heartbeat', '1', '--idle-after', '0', '--no-held-input'],
          paneDir,
          stdout => stdout.includes('HEARTBEAT gen 7 at '),
        ),
      );
      assertIncludes(healthy.stdout, 'HEARTBEAT gen 7 at ');
      assert.ok(healthyTimeouts.length >= 2, 'healthy follow must issue a second wait after the early response');
      assert.ok(healthyTimeouts[1] <= 600, 'second wait must use the remaining heartbeat deadline');

      let requestCount = 0;
      const followRequests = [];
      const follow = await withFakeDaemon(
        paneDir,
        (frame) => {
          followRequests.push(frame.args[0]);
          requestCount += 1;
          if (requestCount === 2) return { destroy: true };
          return { result: watchResult(requestCount === 1 ? 1 : 2), delayMs: requestCount >= 3 ? 1_100 : 0 };
        },
        () => runWatchCli(
          runtime,
          ['watch', '--follow', '--heartbeat', '1', '--idle-after', '0', '--no-held-input', '--timeout-ms', '1000'],
          paneDir,
          stdout => stdout.includes('WATCH RECONNECTED gen 2') && stdout.includes('HEARTBEAT gen 2 at '),
        ),
      );
      const markers = follow.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
        if (line.startsWith('WATCH OK')) return 'OK';
        if (line.startsWith('WATCH ERROR')) return 'ERROR';
        if (line.startsWith('WATCH RECONNECTED')) return 'RECONNECTED';
        if (line.startsWith('HEARTBEAT')) return 'HEARTBEAT';
        return line;
      });
      assert.deepStrictEqual(markers.slice(0, 4), ['OK', 'ERROR', 'RECONNECTED', 'HEARTBEAT']);
      assert.ok(followRequests[0].as.startsWith('follow-'));
      assert.strictEqual(followRequests[1].idleWindowStartMs, undefined, 'follow cadence uses a named cursor');

      // A retry from this same process replaces its own wait: no WATCH ERROR for it, and every
      // request, across the reconnect too, carries the one owner token.
      const ownerRequests = [];
      const ownRetry = await withFakeDaemon(
        paneDir,
        (frame) => {
          ownerRequests.push(frame.args[0]);
          if (ownerRequests.length === 1) {
            return { error: { code: 'ERR_WORKSPACE_WATCH_REPLACED', message: 'Workspace watch replaced by a retry from the same watcher for this cursor' } };
          }
          if (ownerRequests.length === 2) return { destroy: true };
          return { result: watchResult(30), delayMs: ownerRequests.length >= 4 ? 1_100 : 0 };
        },
        () => runWatchCli(
          runtime,
          ['watch', '--follow', '--as', 'owner-check', '--idle-after', '0', '--no-held-input', '--timeout-ms', '1000'],
          paneDir,
          stdout => stdout.includes('WATCH OK gen 30'),
        ),
      );
      const ownRetryLines = ownRetry.stdout.split(/\r?\n/).filter(Boolean);
      assert.strictEqual(ownRetryLines.filter(line => line.startsWith('WATCH ERROR')).length, 1, `${runtime} must report only the dropped connection. stdout=${ownRetry.stdout}`);
      assert.ok(!ownRetry.stdout.includes('replaced'), `${runtime} must re-arm silently after its own retry replaced its wait`);
      assert.ok(ownerRequests.length >= 3, `${runtime} must re-arm after a replacement and after a reconnect`);
      assert.match(String(ownerRequests[0].owner), /^watch-\d+-[0-9a-f-]+$/u, `${runtime} must send an owner token with a named watch`);
      for (const ownerRequest of ownerRequests) {
        assert.strictEqual(ownerRequest.as, 'owner-check');
        assert.strictEqual(ownerRequest.owner, ownerRequests[0].owner, `${runtime} must reuse its owner token across retries and reconnects`);
      }

      // A different watcher taking the cursor still ends this one with a WATCH ERROR.
      const superseded = await withFakeDaemon(
        paneDir,
        () => ({ error: { code: 'ERR_WORKSPACE_WATCH_SUPERSEDED', message: 'Workspace watch superseded by a new request for this cursor' } }),
        () => runWatchToExit(runtime, ['watch', '--follow', '--as', 'owner-check', '--idle-after', '0', '--no-held-input', '--timeout-ms', '1000'], paneDir),
      );
      assert.strictEqual(superseded.code, 2, `${runtime} superseded watch must exit 2. stdout=${superseded.stdout}`);
      assertIncludes(superseded.stdout, 'WATCH ERROR');
      assertIncludes(superseded.stdout, 'superseded');

      const anonymousRequests = [];
      await withFakeDaemon(
        paneDir,
        (frame) => {
          anonymousRequests.push(frame.args[0]);
          return { result: watchResult(31) };
        },
        () => runWatchToExit(runtime, ['watch', '--json', '--timeout-ms', '0'], paneDir),
      );
      assert.strictEqual(anonymousRequests[0].owner, undefined, `${runtime} must not send an owner without a named cursor`);

      const cadenceRequests = [];
      await withFakeDaemon(
        paneDir,
        (frame) => {
          cadenceRequests.push(frame.args[0]);
          return { result: watchResult(3), delayMs: 0 };
        },
        () => runWatchCli(
          runtime,
          ['watch', '--follow', '--heartbeat', '1', '--idle-after', '0', '--no-held-input', '--timeout-ms', '1000',
            '--kinds', 'agent.ready,agent.blocked', '--ready-settle', '180000', '--blocked-settle', '30000', '--min-interval', '600000'],
          paneDir,
          stdout => stdout.includes('WATCH OK gen 3'),
        ),
      );
      assert.deepStrictEqual(
        {
          settleMs: cadenceRequests[0].settleMs,
          blockedSettleMs: cadenceRequests[0].blockedSettleMs,
          minIntervalMs: cadenceRequests[0].minIntervalMs,
          idleBackoff: cadenceRequests[0].idleBackoff,
          kinds: cadenceRequests[0].kinds,
        },
        { settleMs: 180000, blockedSettleMs: 30000, minIntervalMs: 600000, idleBackoff: true, kinds: ['agent.ready', 'agent.blocked'] },
      );
      assert.ok(String(cadenceRequests[0].as).startsWith('follow-'), 'cadence follow must name its consumer');

      const selfTestRequests = [];
      await withFakeDaemon(
        paneDir,
        (frame) => {
          selfTestRequests.push(frame.args[0]);
          return { result: watchResult(4) };
        },
        () => runWatchCli(
          runtime,
          ['watch', '--follow', '--self-test', '--ready-settle', '180000', '--min-interval', '600000'],
          paneDir,
          stdout => stdout.includes('WATCH OK gen 4'),
        ),
      );
      assert.strictEqual(selfTestRequests[0].as, undefined, 'self-test must stay anonymous so the daemon applies no cadence');

      // --quiet drops HEARTBEAT and RECONNECTED but keeps WATCH OK once, WATCH ERROR, and entries.
      let quietCount = 0;
      const quiet = await withFakeDaemon(
        paneDir,
        () => {
          quietCount += 1;
          if (quietCount === 2) return { destroy: true };
          const entries = quietCount >= 4 ? [{
            gen: quietCount, at: '2026-09-27T00:00:00.000Z', kind: 'agent.ready', paneId: 'pane-1', paneName: 'Quiet', panelId: 'panel-1', source: 'agent',
          }] : [];
          return { result: { ...watchResult(quietCount), entries }, delayMs: quietCount >= 3 ? 1_100 : 0 };
        },
        () => runWatchCli(
          runtime,
          ['watch', '--follow', '--heartbeat', '1', '--idle-after', '0', '--no-held-input', '--timeout-ms', '1000'],
          paneDir,
          stdout => stdout.includes('READY Quiet pane pane-1 panel panel-1'),
        ),
      );
      assertIncludes(quiet.stdout, 'WATCH ERROR');
      assert.strictEqual(quiet.stdout.split('WATCH OK').length - 1, 1, `${runtime} --quiet must print WATCH OK exactly once: ${quiet.stdout}`);
      assertIncludes(quiet.stdout, 'WATCH RECONNECTED');

      // --expire-after ends a quiet follow with WATCH EXPIRED and exit 0; IDLE re-fires don't count as activity.
      const idleOnly = await withFakeDaemon(
        paneDir,
        (frame) => ({ result: { ...watchResult(20), entries: [{
          gen: 20, at: '2026-09-27T00:00:00.000Z', kind: 'agent.idle', paneId: 'pane-1', paneName: 'Idle', panelId: 'panel-1', source: 'agent',
        }] }, delayMs: Math.min(frame.args[0].timeoutMs, 300) }),
        () => runWatchToExit(runtime, ['watch', '--follow', '--json', '--idle-after', '0', '--no-held-input', '--expire-after', '1500'], paneDir),
      );
      assert.strictEqual(idleOnly.code, 0, `${runtime} --expire-after must exit 0: ${idleOnly.stdout} ${idleOnly.stderr}`);
      const idleKinds = idleOnly.stdout.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line).kind);
      assert.strictEqual(idleKinds[0], '_ok', `${runtime} must arm with _ok first: ${idleOnly.stdout}`);
      assert.strictEqual(idleKinds.at(-1), '_expired', `${runtime} must end with _expired: ${idleOnly.stdout}`);
      assert.ok(idleKinds.includes('agent.idle'), `${runtime} must still print IDLE lines: ${idleOnly.stdout}`);

      // Visible events and activity hidden by output filters both reset quiet expiry.
      for (const hiddenActivity of [false, true]) {
      let resetCount = 0;
      const startedAt = Date.now();
      const reset = await withFakeDaemon(
        paneDir,
        (frame) => {
          resetCount += 1;
          const entries = !hiddenActivity && resetCount === 2 ? [{
            gen: 21, at: '2026-09-27T00:00:00.000Z', kind: 'agent.ready', paneId: 'pane-1', paneName: 'Busy', panelId: 'panel-1', source: 'agent',
          }] : [];
          return { result: { ...watchResult(21), entries, activityGeneration: resetCount === 1 ? 20 : 21 }, delayMs: resetCount === 1 ? 0 : Math.min(frame.args[0].timeoutMs, 1_000) };
        },
        () => runWatchToExit(runtime, ['watch', '--follow', '--idle-after', '0', '--no-held-input', '--expire-after', '1500'], paneDir),
      );
      const elapsedMs = Date.now() - startedAt;
      assert.strictEqual(reset.code, 0, `${runtime}: ${reset.stdout} ${reset.stderr}`);
      if (!hiddenActivity) assertIncludes(reset.stdout, 'READY Busy pane pane-1 panel panel-1');
      assertIncludes(reset.stdout, 'WATCH EXPIRED after 1500ms quiet');
      assert.ok(elapsedMs >= 2_400, `${runtime} activity (hidden=${hiddenActivity}) must reset expiry (exited after ${elapsedMs}ms)`);
      }

      for (const [args, message] of [
        [['watch', '--expire-after', '1000'], '--expire-after require --follow'],
      ]) {
        const invalid = await runCliOnce(runtime, args, paneDir);
        assert.notStrictEqual(invalid.status ?? invalid.code, 0, `${runtime} ${args.join(' ')} must fail`);
        assertIncludes(`${invalid.stdout}${invalid.stderr}`, message);
      }

      const quietSelfTest = await withFakeDaemon(
        paneDir,
        () => ({ result: watchResult(9) }),
        () => runWatchCli(runtime, ['watch', '--self-test'], paneDir, stdout => stdout.includes('WATCH OK gen 9')),
      );
      assertIncludes(quietSelfTest.stdout, 'WATCH OK gen 9');

      // JSON follow requests held-input presence (STUCK's JSON form) and shortens a long PANE_PANEL_ID cursor.
      const longPanelId = `__orchestration_panel___orchestration_session_${'a'.repeat(36)}__terminal___claude`;
      const jsonRequests = [];
      const jsonFollow = await withFakeDaemon(
        paneDir,
        (frame) => {
          jsonRequests.push(frame.args[0]);
          return { result: {
            ...watchResult(11),
            entries: [{
              gen: 11, at: '2026-09-27T00:00:00.000Z', kind: 'agent.ready', paneId: 'pane-1', paneName: 'Held', panelId: 'panel-1', source: 'agent', heldInputPresent: true,
            }],
          } };
        },
        () => runWatchCli(
          runtime,
          ['watch', '--follow', '--json', '--idle-after', '0'],
          paneDir,
          stdout => stdout.includes('"heldInputPresent":true'),
          8_000,
          { PANE_PANEL_ID: longPanelId },
        ),
      );
      assert.strictEqual(jsonFollow.stdout.split('"kind":"_ok"').length - 1, 1, `${runtime} --quiet must keep exactly one _ok in JSON`);
      assert.strictEqual(jsonRequests[0].includeHeldInputPresence, true, `${runtime} JSON follow must request held-input presence`);
      const expectedCursor = `panel-${require('crypto').createHash('sha256').update(longPanelId).digest('hex').slice(0, 12)}`;
      assert.strictEqual(jsonRequests[0].as, expectedCursor, `${runtime} must shorten a long derived cursor name`);

      // --session forwards the selector to the daemon, names its cursor session-<uuid>, and prints JOINED/LEFT.
      const sessionId = `__orchestration_session_${'b'.repeat(8)}-2fa1-11d2-883f-0016d3cca427__`;
      const sessionRequests = [];
      const sessionFollow = await withFakeDaemon(
        paneDir,
        (frame) => {
          sessionRequests.push(frame.args[0]);
          return { result: {
            ...watchResult(12),
            session: { id: sessionId, name: 'Release' },
            entries: [
              { gen: 12, at: '2026-09-27T00:00:00.000Z', kind: 'pane.associated', paneId: 'pane-2', paneName: 'Worker', source: 'session', sessionId, sessionName: 'Release' },
              { gen: 13, at: '2026-09-27T00:00:00.000Z', kind: 'pane.detached', paneId: 'pane-2', paneName: 'Worker', source: 'session', sessionId, sessionName: 'Release' },
              { gen: 14, at: '2026-09-27T00:00:00.000Z', kind: 'pr.conflicted', paneId: 'pane-3', paneName: 'Worker 3', source: 'github', pr: { number: 747, url: 'https://github.com/acme/app/pull/747', headOid: 'abc' } },
              { gen: 15, at: '2026-09-27T00:00:00.000Z', kind: 'pr.checks', paneId: 'pane-3', paneName: 'Worker 3', source: 'github', pr: { number: 747, url: 'https://github.com/acme/app/pull/747', headOid: 'abc' }, checks: 'failed', failingChecks: ['lint', 'test'] },
              { gen: 16, at: '2026-09-27T00:00:00.000Z', kind: 'pr.merged', paneId: 'pane-3', paneName: 'Worker 3', source: 'github', pr: { number: 747, url: 'https://github.com/acme/app/pull/747', headOid: 'abc' } },
            ],
          } };
        },
        () => runWatchCli(
          runtime,
          ['watch', '--session', sessionId, '--follow', '--idle-after', '0', '--no-held-input'],
          paneDir,
          stdout => stdout.includes('#747 MERGED'),
          8_000,
          { PANE_PANEL_ID: 'panel-orchestrator' },
        ),
      );
      assertIncludes(sessionFollow.stdout, `JOINED Worker pane pane-2 session ${sessionId}`);
      assertIncludes(sessionFollow.stdout, 'LEFT Worker pane pane-2');
      assertIncludes(sessionFollow.stdout, 'PR Worker 3 pane pane-3 #747 CONFLICTED');
      assertIncludes(sessionFollow.stdout, 'PR Worker 3 pane pane-3 #747 CHECKS FAILED lint,test');
      assertIncludes(sessionFollow.stdout, 'PR Worker 3 pane pane-3 #747 MERGED');
      assert.strictEqual(sessionRequests[0].session, sessionId, `${runtime} must forward --session to the daemon`);
      assert.strictEqual(sessionRequests[0].paneIds, undefined);
      assert.strictEqual(sessionRequests[0].as, 'session-bbbbbbbb-2fa1-11d2-883f-0016d3cca427', `${runtime} must default the cursor to session-<uuid>`);

      const namedSessionRequests = [];
      const namedSession = await withFakeDaemon(
        paneDir,
        (frame) => {
          namedSessionRequests.push(frame.args[0]);
          return { result: { ...watchResult(14), session: { id: sessionId, name: 'Release train' } } };
        },
        () => runWatchCli(runtime, ['watch', '--session', 'Release train', '--follow', '--json'], paneDir, stdout => stdout.includes('"kind":"_ok"')),
      );
      assertIncludes(namedSession.stdout, '"kind":"_ok"');
      const expectedNamedCursor = `session-${require('crypto').createHash('sha256').update('session-Release train').digest('hex').slice(0, 12)}`;
      assert.strictEqual(namedSessionRequests[0].as, expectedNamedCursor, `${runtime} must shorten a Session name that is not a portable cursor`);

      const oldDaemon = await withFakeDaemon(
        paneDir,
        () => ({ result: watchResult(15) }),
        () => runWatchCli(runtime, ['watch', '--session', sessionId, '--follow'], paneDir, stdout => stdout.includes('WATCH ERROR')),
      );
      assertIncludes(oldDaemon.stdout, 'does not support runpane watch --session');
      assert.ok(!oldDaemon.stdout.includes('WATCH OK'), `${runtime} must not arm a --session watch on a daemon that ignores it`);

      for (const badWatchArgs of [
        ['watch', '--heartbeat', 'nope'],
        ['watch', '--follow', '--ready-settle', 'nope'],
        ['watch', '--ready-settle', '5'],
        ['watch', '--follow', '--since', '42', '--ready-settle', '180000'],
        ['watch', '--follow', '--session', 'my-session', '--pane', 'pane-1'],
        ['watch', '--until-event', '--follow'],
        ['watch', '--until-event', '--self-test'],
        ['watch', '--until-event', '--timeout-ms', '0'],
      ]) {
        const badWatch = spawnWatchCli(runtime, badWatchArgs, paneDir);
        assert.strictEqual(badWatch.status, 2, `${badWatchArgs.join(' ')} must fail`);
        assertIncludes(badWatch.stdout, 'WATCH ERROR');
        assertIncludes(badWatch.stderr, 'WATCH ERROR');
      }
    } finally {
      fs.rmSync(paneDir, { recursive: true, force: true });
    }
  }
}

/** Python prints CRLF on Windows; exact-output checks compare lines. */
function lf(text) {
  return text.replace(/\r\n/g, '\n');
}

function reportEntry(gen, panelId, extra = {}) {
  return {
    gen, at: '2026-10-14T20:00:00.000Z', kind: 'agent.report', paneId: 'pane-1', paneName: 'Worker', panelId, source: 'agent',
    report: { state: 'blocked', question: 'q', reportedAt: '2026-10-14T20:00:00.000Z' }, ...extra,
  };
}

/** A fake daemon that answers the n-th watch request with `responses[n]` (the last one repeats). */
function scriptedWatch(responses, requests) {
  return (frame) => {
    requests.push(frame.args[0]);
    return responses[Math.min(requests.length, responses.length) - 1];
  };
}

/** `panels submit --wait`: deliver, then follow the journal from the daemon's pre-delivery position, on that panel only. */
async function checkDispatchWait() {
  const submitted = {
    ok: true, epoch: 'dispatch-epoch', generation: 10, panelId: 'panel-2', paneId: 'pane-1', inputBytes: 7, enter: 'cr', sequenceName: 'enter-cr',
    verifiedSubmitted: true, sentAt: '2026-10-16T19:00:00.000Z', expectedReport: { since: '2026-10-16T19:00:00.000Z' },
  };
  const at = '2026-10-16T19:01:00.000Z';
  const otherPanel = { gen: 11, at, kind: 'agent.blocked', paneId: 'pane-1', paneName: 'Worker', panelId: 'panel-9', source: 'agent', screenLines: ['Allow?'] };
  const missing = {
    gen: 12, at, kind: 'agent.report.missing', paneId: 'pane-1', paneName: 'Worker', panelId: 'panel-2', source: 'agent',
    reason: 'ready', lastOutput: 'DONE', lastOutputSource: 'transcript', expectedSince: submitted.expectedReport.since,
  };
  const report = { ...reportEntry(12, 'panel-2'), report: { state: 'done', pr: 7, head: 'abc1234', summary: 'Shipped.', summaryPath: '/tmp/s.md', reportedAt: at } };
  const dispatch = ['panels', 'submit', '--panel', 'panel-2', '--text', 'ship it', '--wait', '--yes'];
  for (const runtime of ['npm', 'pip']) {
    const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), `runpane-dispatch-${runtime}-`));
    try {
      const daemon = (waits, requests) => (frame) => {
        requests.push({ channel: frame.channel, ...frame.args[0] });
        if (frame.channel === 'runpane:panels:submit') return { result: submitted };
        const index = requests.filter(request => request.channel === 'runpane:workspace:wait').length;
        return waits[Math.min(index, waits.length) - 1];
      };

      let requests = [];
      let run = await withFakeDaemon(paneDir, daemon([
        { result: { ...watchResult(11), timedOut: false, entries: [otherPanel] } },
        { result: { ...watchResult(12), timedOut: false, entries: [missing] }, delayMs: 100 },
      ], requests), () => runCliOnce(runtime, dispatch, paneDir));
      assert.strictEqual(run.code, 3, `${runtime} --wait exits 3 for a missing report. stdout=${run.stdout} stderr=${run.stderr}`);
      assert.deepStrictEqual(JSON.parse(run.stdout), {
        ok: false, outcome: 'missing', paneId: 'pane-1', paneName: 'Worker', generation: 12, at, panelId: 'panel-2',
        lastOutput: 'DONE', lastOutputSource: 'transcript', reason: 'ready',
      }, `${runtime} prints one compact line and skips another panel's prompt`);
      assert.strictEqual(lf(run.stdout).split('\n').filter(Boolean).length, 1);
      assert.strictEqual(requests[0].expectReport, true, `${runtime} --wait turns the expected report on`);
      const waits = requests.filter(request => request.channel === 'runpane:workspace:wait');
      assert.deepStrictEqual(waits.map(request => request.since), [10, 11], `${runtime} follows from the pre-delivery generation`);
      assert.strictEqual(waits[0].epoch, 'dispatch-epoch');
      assert.strictEqual(waits[1].epoch, 'test-epoch');
      assert.deepStrictEqual(waits[0].paneIds, ['pane-1']);
      assert.deepStrictEqual(waits[0].kinds, ['agent.report', 'agent.report.missing', 'agent.blocked', 'panel.exited', 'pane.gone']);

      requests = [];
      run = await withFakeDaemon(paneDir, daemon([{ result: { ...watchResult(12), timedOut: false, entries: [report] } }], requests),
        () => runCliOnce(runtime, dispatch, paneDir));
      assert.strictEqual(run.code, 0, `${runtime} --wait exits 0 for a report. stderr=${run.stderr}`);
      assert.deepStrictEqual(JSON.parse(run.stdout).report, { state: 'done', pr: 7, head: 'abc1234', summary: 'Shipped.', summaryPath: '/tmp/s.md' });

      // Dispatch promises one JSON record even when its watch reconnects.
      for (const flags of [[], ['--json']]) {
        requests = [];
        run = await withFakeDaemon(paneDir, daemon([
          { destroy: true },
          { result: { ...watchResult(12), timedOut: false, entries: [report] } },
        ], requests), () => runCliOnce(runtime, [...dispatch, ...flags], paneDir));
        assert.strictEqual(run.code, 0, `${runtime} reconnects dispatch successfully: ${run.stderr}`);
        assert.strictEqual(lf(run.stdout).split('\n').filter(Boolean).length, 1,
          `${runtime} reconnect diagnostics must not pollute the single dispatch result: ${run.stdout}`);
        assert.strictEqual(JSON.parse(run.stdout).outcome, 'report');
        assert.strictEqual(requests.filter(request => request.channel === 'runpane:workspace:wait').length, 2);
      }

      requests = [];
      run = await withFakeDaemon(paneDir, daemon([{ result: { ...watchResult(10), timedOut: true }, delayMs: 50 }], requests),
        () => runCliOnce(runtime, [...dispatch, '--timeout', '1s'], paneDir));
      assert.strictEqual(run.code, 124, `${runtime} --wait --timeout exits 124. stdout=${run.stdout} stderr=${run.stderr}`);
      assert.strictEqual(JSON.parse(run.stdout).outcome, 'timeout');

      for (const reset of ['cursor-truncated', 'epoch-changed']) {
        requests = [];
        run = await withFakeDaemon(paneDir, daemon([{ result: {
          ...watchResult(20), reset: { reason: reset }, dropped: reset === 'cursor-truncated' ? 4 : undefined,
          entries: [{ ...report, replay: true }],
        } }], requests), () => runCliOnce(runtime, [...dispatch, '--timeout', '1s'], paneDir));
        assert.strictEqual(run.code, 6, `${runtime} reports lost history without accepting replay or timing out: ${run.stdout} ${run.stderr}`);
        assert.strictEqual(JSON.parse(run.stdout).outcome, 'indeterminate');
        assert.match(JSON.parse(run.stdout).nextCommand, /inbox|screen/);
        assert.strictEqual(requests.filter(request => request.channel === 'runpane:workspace:wait').length, 1);
      }
      requests = [];
      const multiPaneFile = path.join(paneDir, 'multi.json');
      fs.writeFileSync(multiPaneFile, JSON.stringify({ repo: 'active', panes: [
        { name: 'one', tool: { agent: 'claude' } }, { name: 'two', tool: { agent: 'claude' } },
      ] }));
      run = await withFakeDaemon(paneDir, daemon([], requests), () => runCliOnce(runtime, [
        'panes', 'create', '--from-json', multiPaneFile, '--wait', '--yes',
      ], paneDir));
      assert.notStrictEqual(run.code, 0);
      assert.match(run.stderr, /accepts one Pane/);
      assert.deepStrictEqual(requests, [], `${runtime} rejects multi-Pane wait before any daemon mutation`);

      for (const args of [[...dispatch, '--no-expect-report'], ['panels', 'submit', '--panel', 'panel-2', '--text', 'x', '--timeout', '1s', '--yes']]) {
        run = await runCliOnce(runtime, args, paneDir);
        assert.notStrictEqual(run.code, 0, `${runtime} refuses ${args.slice(-2).join(' ')}`);
      }
    } finally {
      fs.rmSync(paneDir, { recursive: true, force: true });
    }
  }
}

async function checkWatchUntilEvent() {
  const quietJson = ['watch', '--as', 'orch', '--until-event', '--json', '--kinds', 'agent.report'];
  for (const runtime of ['npm', 'pip']) {
    const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), `runpane-until-${runtime}-`));
    try {
      // Exit-to-wake: the first event is printed alone and the process exits 0 by itself.
      const entry = reportEntry(6, 'panel-2');
      let requests = [];
      let run = await withFakeDaemon(paneDir, scriptedWatch([
        { result: { ...watchResult(6), timedOut: false, entries: [entry] }, delayMs: 200 },
      ], requests), () => runCliOnce(runtime, quietJson, paneDir));
      assert.strictEqual(run.code, 0, `${runtime} --until-event must exit 0 on its event. stdout=${run.stdout} stderr=${run.stderr}`);
      assert.strictEqual(lf(run.stdout), `${JSON.stringify({ ...entry, epoch: watchResult(6).epoch })}\n`, `${runtime} --until-event --json prints the event and its epoch`);
      assert.strictEqual(requests.length, 1);
      assert.strictEqual(requests[0].as, 'orch');
      assert.deepStrictEqual(requests[0].kinds, ['agent.report']);
      assert.strictEqual(requests[0].agentsOnly, true, `${runtime} --until-event keeps the --follow agents-only default`);
      for (const field of ['settleMs', 'blockedSettleMs', 'minIntervalMs']) {
        assert.strictEqual(requests[0][field], undefined, `${runtime} --until-event must not send follow cadence`);
      }
      assert.ok(!requests[0].idleBackoff, `${runtime} --until-event must not enable follow backoff`);

      requests = [];
      run = await withFakeDaemon(paneDir, scriptedWatch([
        { result: { ...watchResult(6), timedOut: false, entries: [entry] } },
      ], requests), () => runCliOnce(runtime, ['watch', '--as', 'orch', '--until-event', '--kinds', 'agent.report'], paneDir));
      assert.strictEqual(run.code, 0);
      assert.strictEqual(lf(run.stdout), 'REPORT Worker pane pane-1 panel panel-2 blocked: q\n', `${runtime} lines mode prints the REPORT line`);

      // A new cursor's RESET is printed and does not end the wait.
      requests = [];
      run = await withFakeDaemon(paneDir, scriptedWatch([
        { result: { ...watchResult(5), timedOut: false, reset: { reason: 'first-use' } } },
        { result: { ...watchResult(6), timedOut: false, entries: [entry] }, delayMs: 100 },
      ], requests), () => runCliOnce(runtime, quietJson, paneDir));
      assert.strictEqual(run.code, 0);
      assert.ok(lf(run.stdout).endsWith(`${JSON.stringify({ ...entry, epoch: watchResult(6).epoch })}\n`), `${runtime} must keep waiting past RESET`);
      assertIncludes(run.stdout, '_reset');
      assert.deepStrictEqual(requests.map(request => request.as), ['orch', 'orch'], `${runtime} re-arms the same named cursor`);

      // A numeric cursor detects epoch rollover even if the new journal has caught up.
      requests = [];
      run = await withFakeDaemon(paneDir, scriptedWatch([
        { result: { ...watchResult(8), epoch: 'new-epoch', reset: { reason: 'epoch-changed' }, timedOut: false,
          entries: [reportEntry(8, 'panel-2', { replay: true, baseline: true })] } },
        { result: { ...watchResult(9), epoch: 'new-epoch', timedOut: false, entries: [reportEntry(9, 'panel-2')] } },
      ], requests), () => runCliOnce(runtime, ['watch', '--since', '6', '--epoch', 'old-epoch', '--until-event', '--json', '--kinds', 'agent.report'], paneDir));
      assert.strictEqual(run.code, 0);
      const resetOutput = run.stdout.trim().split('\n').map(JSON.parse);
      assert.deepStrictEqual(resetOutput[0], { kind: '_reset', reason: 'epoch-changed', epoch: 'new-epoch', generation: 8 });
      assert.deepStrictEqual(requests.map(request => [request.since, request.epoch, request.as]), [[6, 'old-epoch', undefined], [8, 'new-epoch', undefined]]);
      assert.strictEqual(resetOutput.at(-1).gen, 9);
      assert.strictEqual(resetOutput.at(-1).epoch, 'new-epoch');

      // A new process resumes after exactly the processed gen, not the response watermark.
      requests = [];
      const delivered = resetOutput.at(-1);
      run = await withFakeDaemon(paneDir, scriptedWatch([
        { result: { ...watchResult(11), epoch: delivered.epoch, timedOut: false, entries: [reportEntry(10, 'panel-2'), reportEntry(11, 'panel-2')] } },
      ], requests), () => runCliOnce(runtime, ['watch', '--since', String(delivered.gen), '--epoch', delivered.epoch, '--until-event', '--json', '--kinds', 'agent.report'], paneDir));
      assert.strictEqual(run.code, 0);
      assert.deepStrictEqual(run.stdout.trim().split('\n').map(JSON.parse).map(event => [event.gen, event.epoch]), [[10, 'new-epoch'], [11, 'new-epoch']]);
      assert.strictEqual(requests[0].since, 9);

      // Waits past the per-call cap: empty, timed-out calls re-arm with no overall limit.
      requests = [];
      run = await withFakeDaemon(paneDir, scriptedWatch([
        { result: watchResult(5) },
        { result: watchResult(5) },
        { result: { ...watchResult(6), timedOut: false, entries: [entry] } },
      ], requests), () => runCliOnce(runtime, quietJson, paneDir));
      assert.strictEqual(run.code, 0);
      assert.strictEqual(requests.length, 3, `${runtime} must re-arm after an empty call`);
      assert.ok(requests.every(request => request.timeoutMs > 0 && request.timeoutMs <= 120_000), `${runtime} per-call wait stays capped`);

      // The caller's own panel never ends the wait; another panel's entry does.
      requests = [];
      const ownEntry = reportEntry(5, 'panel-own');
      run = await withFakeDaemon(paneDir, scriptedWatch([
        { result: { ...watchResult(5), timedOut: false, entries: [ownEntry] } },
        { result: { ...watchResult(6), timedOut: false, entries: [entry] } },
      ], requests), () => runCliOnce(runtime, ['watch', '--until-event', '--json', '--kinds', 'agent.report'], paneDir, 20_000, { PANE_PANEL_ID: 'panel-own' }));
      assert.strictEqual(run.code, 0);
      assert.strictEqual(lf(run.stdout), `${JSON.stringify({ ...entry, epoch: watchResult(6).epoch })}\n`, `${runtime} must drop its own panel's entries`);
      assert.strictEqual(requests.length, 2);
      // Without --as, a Pane terminal gets a stable cursor apart from its --follow cursor (the panel id).
      assert.strictEqual(requests[0].as, 'until-panel-own', `${runtime} derives a stable --until-event cursor`);
      assert.strictEqual(requests[1].as, 'until-panel-own');

      // --timeout-ms is a total deadline: exit 124 with a timeout control line.
      for (const [format, expected] of [['lines', 'WATCH TIMEOUT'], ['json', '"kind":"_timeout"']]) {
        requests = [];
        const startedAt = Date.now();
        run = await withFakeDaemon(paneDir, (frame) => {
          requests.push(frame.args[0]);
          return { result: watchResult(5), delayMs: Math.min(700, frame.args[0].timeoutMs) };
        }, () => runCliOnce(runtime, ['watch', '--until-event', ...(format === 'json' ? ['--json'] : []), '--timeout-ms', '2s'], paneDir));
        const elapsed = Date.now() - startedAt;
        assert.strictEqual(run.code, 124, `${runtime} --until-event deadline must exit 124. stdout=${run.stdout} stderr=${run.stderr}`);
        assertIncludes(run.stdout, expected);
        assert.ok(elapsed >= 1_900 && elapsed < 6_000, `${runtime} deadline took ${elapsed}ms`);
        assert.ok(requests.every(request => request.timeoutMs <= 2_000), `${runtime} never waits past the deadline`);
      }
      run = await withFakeDaemon(paneDir, () => ({ result: watchResult(5), delayMs: 100 }),
        () => runCliOnce(runtime, ['watch', '--until-event', '--timeout-ms', '500'], paneDir));
      assert.strictEqual(run.code, 124);
      assertIncludes(run.stdout, 'WATCH TIMEOUT');

      // A closed reader ends a --follow watch at its next write, with exit 0 and no stack trace.
      let served = 0;
      const closed = await withFakeDaemon(paneDir, () => {
        served += 1;
        return { result: { ...watchResult(10 + served), timedOut: false, entries: [reportEntry(10 + served, 'panel-2')] }, delayMs: 50 };
      }, () => new Promise((resolve, reject) => {
        const command = runtime === 'npm' ? process.execPath : findPython();
        const commandArgs = runtime === 'npm' ? [npmCli] : ['-m', 'runpane'];
        const child = childProcess.spawn(command, [...commandArgs, 'watch', '--follow', '--json', '--kinds', 'agent.report'], {
          cwd: rootDir,
          env: { ...process.env, PANE_DIR: paneDir, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: pythonSource, RUNPANE_TELEMETRY_DISABLED: '1' },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        const timer = setTimeout(() => { child.kill(); reject(new Error(`${runtime} watch kept running after its reader closed`)); }, 10_000);
        child.stdout.once('data', () => child.stdout.destroy());
        child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
        child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stderr }); });
      }));
      assert.strictEqual(closed.code, 0, `${runtime} closed reader must exit 0 (${closed.signal}). stderr=${closed.stderr}`);
      assert.strictEqual(closed.stderr, '', `${runtime} closed reader must not print a stack trace`);
    } finally {
      fs.rmSync(paneDir, { recursive: true, force: true });
    }
  }
}

/** A reader closed under a socket pair (macOS) fails the write with ENOTCONN, not EPIPE; Python must exit 0 for both. */
function checkPythonWatchReaderClosedErrnos() {
  const result = runPythonSnippet(`
import errno, json, os, sys, tempfile
import runpane.local_control as local_control
from runpane.cli import parse_args

entry = {"gen": 6, "at": "T", "kind": "agent.report", "paneId": "pane-1", "paneName": "Worker", "panelId": "panel-2", "source": "agent"}
local_control.invoke_daemon = lambda *args, **kwargs: {"ok": True, "epoch": "e", "generation": 6, "entries": [entry], "timedOut": False}

class ClosedReader:
    def __init__(self, code):
        self.code = code
        self.spare = tempfile.TemporaryFile()
    def write(self, text):
        raise OSError(self.code, os.strerror(self.code))
    def flush(self):
        pass
    def fileno(self):
        return self.spare.fileno()

codes = {}
real = sys.stdout
# errno.errorcode names ENOTCONN WSAENOTCONN on Windows, so name the codes here.
for name, code in (("EPIPE", errno.EPIPE), ("ENOTCONN", errno.ENOTCONN), ("EINVAL", errno.EINVAL)):
    sys.stdout = ClosedReader(code)
    try:
        codes[name] = local_control.run_watch(parse_args(["watch", "--until-event", "--json"]))
    finally:
        sys.stdout = real
print(json.dumps(codes))
`);
  assert.deepStrictEqual(JSON.parse(result), { EPIPE: 0, ENOTCONN: 0, EINVAL: 0 }, `Python watch must exit 0 when its reader is gone: ${result}`);
}

async function checkReportDeliveryLine() {
  const report = { state: 'blocked', reportedAt: '2026-10-14T20:00:00.000Z' };
  const base = { ok: true, paneId: 'pane-1', panelId: 'panel-1', report, sessionIds: [] };
  const hint = 'No Session recorded this report and no watcher was waiting for it. It is stored on the panel '
    + '(runpane agents status --panel panel-1), and a watch with a named cursor '
    + '(runpane watch --as <name> --kinds agent.report) still receives it when it next waits.\n'
    + 'If this Pane belongs to a Session on another computer, that computer records it there.';
  const cases = [
    [{ ...base, liveWatchers: 1 }, 'Reported blocked for panel panel-1. Delivered to 1 waiting watcher.\n'],
    [{ ...base, report: { ...report, state: 'done' }, sessionIds: ['s-1', 's-2'], liveWatchers: 2 },
      'Reported done for panel panel-1. Recorded on Session s-1, s-2. Delivered to 2 waiting watchers.\n'],
    [{ ...base, liveWatchers: 0 }, `Reported blocked for panel panel-1.\n${hint}\n`],
    [{ ...base, sessionIds: ['s-1'], liveWatchers: 0 }, 'Reported blocked for panel panel-1. Recorded on Session s-1.\n'],
    [base, 'Reported blocked for panel panel-1.\nNo Session recorded this report. It is stored on the panel '
      + '(runpane agents status --panel panel-1), and only watchers that list agent.report receive it.\n'
      + 'If this Pane belongs to a Session on another computer, that computer records it there.\n'],
  ];
  for (const runtime of ['npm', 'pip']) {
    const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), `runpane-report-line-${runtime}-`));
    try {
      for (const [result, expected] of cases) {
        const run = await withFakeDaemon(paneDir, () => ({ result }),
          () => runCliOnce(runtime, ['report', '--state', result.report.state, '--question', 'q', '--panel', 'panel-1'], paneDir));
        assert.strictEqual(run.code, 0, `${runtime} report exits 0. stderr=${run.stderr}`);
        assert.strictEqual(lf(run.stdout), expected, `${runtime} report line for ${JSON.stringify(result)}`);
      }
      const json = await withFakeDaemon(paneDir, () => ({ result: { ...base, liveWatchers: 3 } }),
        () => runCliOnce(runtime, ['report', '--state', 'blocked', '--question', 'q', '--panel', 'panel-1', '--json'], paneDir));
      assert.strictEqual(JSON.parse(json.stdout).liveWatchers, 3, `${runtime} --json passes liveWatchers through`);
    } finally {
      fs.rmSync(paneDir, { recursive: true, force: true });
    }
  }
}

/**
 * A blocked report's options: `--choices` and `--questions` take notify's schema and checks, and
 * are sent to the daemon as parsed JSON. A refusal sends nothing.
 */
async function checkReportStructuredOptions() {
  const report = { state: 'blocked', question: 'Q-3: Id or number?', reportedAt: '2026-11-15T00:00:00.000Z' };
  const result = { ok: true, paneId: 'pane-1', panelId: 'panel-1', report, sessionIds: [], liveWatchers: 0 };
  const choices = [{ label: 'Invoice id', detail: 'Stable', recommended: true }, { label: 'Invoice number' }];
  const questions = [
    { title: 'Filename key?', choices: [{ label: 'Id', recommended: true }, { label: 'Number' }] },
    { title: 'Zip them?', why: 'Large batches', choices: [{ label: 'Yes', recommended: true }, { label: 'No' }] },
  ];
  const blocked = ['report', '--state', 'blocked', '--question', 'Q-3: Id or number?', '--panel', 'panel-1'];
  for (const runtime of ['npm', 'pip']) {
    const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), `runpane-report-options-${runtime}-`));
    try {
      for (const [flag, value] of [['--choices', choices], ['--questions', questions]]) {
        const frames = [];
        const run = await withFakeDaemon(paneDir, () => ({ result }),
          () => runCliOnce(runtime, [...blocked, flag, JSON.stringify(value), '--json'], paneDir),
          (frame) => { if (frame.type === 'request' && frame.id === 1) frames.push(frame); });
        assert.strictEqual(run.code, 0, `${runtime} report ${flag} exits 0. stderr=${run.stderr}`);
        assert.deepStrictEqual(frames[0].args[0][flag.slice(2)], value, `${runtime} report sends ${flag} as parsed JSON`);
      }
      for (const [args, code, message] of [
        [['--choices', 'not json'], 'ERR_NOTIFY_INVALID', 'choices must be a JSON array of choices, such as [{"label":"Ship it","recommended":true},{"label":"Wait"}]. Nothing was shown to the person.'],
        [['--choices', '[]'], 'ERR_NOTIFY_INVALID', 'choices takes 1 to 9 choices; got 0. Nothing was shown to the person.'],
        [['--questions', JSON.stringify(questions.slice(0, 1))], 'ERR_NOTIFY_INVALID', 'questions takes 2 to 4 questions; got 1. For one question, use choices. Nothing was shown to the person.'],
        [['--choices', JSON.stringify(choices), '--questions', JSON.stringify(questions)], 'ERR_NOTIFY_INVALID', 'questions asks several questions in place of choices; give choices or questions, not both. Nothing was shown to the person.'],
      ]) {
        let sent = 0;
        const run = await withFakeDaemon(paneDir, () => { sent += 1; return { result }; }, () => runCliOnce(runtime, [...blocked, ...args, '--json'], paneDir));
        assert.strictEqual(run.code, 1, `${runtime} report ${args.join(' ')} exits 1. stdout=${run.stdout}`);
        const { error } = JSON.parse(run.stdout);
        assert.strictEqual(error.code, code, `${runtime} ${args.join(' ')}`);
        assert.strictEqual(error.message, message, `${runtime} ${args.join(' ')}`);
        assertIncludes(error.next, 'runpane report', `${runtime} ${args.join(' ')} says how to fix the report`);
        assert.strictEqual(sent, 0, `${runtime} a refused report sends nothing`);
      }
      // The notify message is the same text, so the two commands can't drift apart.
      const notify = await withFakeDaemon(paneDir, () => ({ result: { answer: 'x' } }),
        () => runCliOnce(runtime, ['notify', '--ui', 'options', '--title', 'T', '--choices', 'not json', '--json'], paneDir));
      assert.strictEqual(JSON.parse(notify.stdout).error.message, 'choices must be a JSON array of choices, such as [{"label":"Ship it","recommended":true},{"label":"Wait"}]. Nothing was shown to the person.', `${runtime} notify's message`);
      const unblocked = await withFakeDaemon(paneDir, () => ({ result }),
        () => runCliOnce(runtime, ['report', '--state', 'ready', '--choices', JSON.stringify(choices), '--panel', 'panel-1', '--json'], paneDir));
      assert.strictEqual(unblocked.code, 1, `${runtime} --choices without --state blocked is refused. stdout=${unblocked.stdout}`);
      assertIncludes(JSON.parse(unblocked.stdout).error.message, '--state blocked', `${runtime} names --state blocked`);
    } finally {
      fs.rmSync(paneDir, { recursive: true, force: true });
    }
  }
}

/** Runs the CLI with its stdin held open until `holdMs` passes, and times the run. */
function runCliHoldingStdin(runtime, args, paneDir, extraEnv, holdMs) {
  const command = runtime === 'npm' ? process.execPath : findPython();
  const commandArgs = runtime === 'npm' ? [npmCli, ...args] : ['-m', 'runpane', ...args];
  const env = { ...process.env, PANE_DIR: paneDir, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: pythonSource, RUNPANE_TELEMETRY_DISABLED: '1', ...extraEnv };
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = childProcess.spawn(command, commandArgs, { cwd: rootDir, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const release = setTimeout(() => child.stdin.end(), holdMs);
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${runtime} ${args.join(' ')} did not exit. stdout=${stdout} stderr=${stderr}`)); }, holdMs + 20_000);
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.once('error', (error) => { clearTimeout(timer); clearTimeout(release); reject(error); });
    child.once('close', (code) => {
      clearTimeout(timer);
      clearTimeout(release);
      resolve({ code, stdout, stderr, elapsedMs: Date.now() - started });
    });
  });
}

/** `runpane run` in both CLIs, against a Pane that answers each call from `answers` (the last one repeats). */
async function checkRunCommand() {
  const Ajv = require(require.resolve('ajv', { paths: [rootDir] }));
  const ajv = new Ajv({ allErrors: true });
  ajv.addSchema({ jsonSchemas: contract.jsonSchemas }, 'contract');
  const validResult = ajv.compile({ $ref: 'contract#/jsonSchemas/runResult' });
  const running = { state: 'running', startedAt: '2026-12-10T10:00:00.000Z' };
  const ended = (state, extra) => ({ ...running, state, finishedAt: '2026-12-10T10:00:01.000Z', ...extra });
  const wait = (command) => ({ result: { ok: command.state !== 'running', command, output: { text: 'hi\n', hasMore: true }, nextCommand: 'runpane panels output --panel panel-9' } });
  const exitedWith3 = wait(ended('exited', { exitCode: 3 }));
  const tabClosed = { error: { code: 'ERR_RUNPANE_PANEL_NOT_FOUND', message: 'No Pane panel found with id panel-9.' } };
  const tooOld = { error: { code: 'ERR_UNKNOWN_CHANNEL', message: 'This Pane does not have that command. Nothing was changed.', next: 'Update Pane.' } };

  for (const runtime of ['npm', 'pip']) {
    const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-run-'));
    const run = async (args, { start = running, waits = [exitedWith3], env = { PANE_SESSION_ID: 'pane-1', PANE_PANEL_ID: 'panel-own' }, fail } = {}) => {
      const requests = [];
      const answers = [...waits];
      let startedAt = 0;
      const result = await withFakeDaemon(paneDir, (frame) => {
        startedAt ||= Date.now();
        requests.push({ channel: frame.channel, ...frame.args[0] });
        if (fail) return fail;
        if (frame.channel === 'runpane:panels:run') {
          return { result: { ok: true, paneId: 'pane-1', panelId: 'panel-9', title: 'echo hi', command: start, nextCommand: 'runpane panels wait --panel panel-9 --for exit' } };
        }
        if (frame.channel === 'runpane:panels:wait') return { delayMs: 20, ...(answers.length > 1 ? answers.shift() : answers[0]) };
        throw new Error(`unexpected channel ${frame.channel}`);
      }, async () => {
        const ended = await runCliOnce(runtime, ['run', ...args], paneDir, 20_000, env);
        return { ...ended, waitedMs: Date.now() - startedAt };
      });
      return { ...result, requests };
    };
    const json = (result) => {
      const value = JSON.parse(result.stdout);
      assert.ok(validResult(value), `${runtime} ${ajv.errorsText(validResult.errors)}`);
      return value;
    };
    try {
      // The words after -- become one line; the caller's own Pane takes the tab, in the background.
      let result = await run(['--wait', '--', 'echo', 'hi;', 'exit 3'], { waits: [wait(running), exitedWith3] });
      assert.strictEqual(result.code, 3, `${runtime} exits with the command's own status. stderr=${result.stderr}`);
      assert.strictEqual(lf(result.stdout), 'hi\n', `${runtime} prints only the command's output on stdout`);
      assertIncludes(result.stderr, 'earlier output not shown');
      assert.deepStrictEqual(result.requests[0], { channel: 'runpane:panels:run', paneId: 'pane-1', command: 'echo hi; exit 3', callerPanelId: 'panel-own' });
      assert.strictEqual(result.requests.filter(request => request.channel === 'runpane:panels:run').length, 1);

      result = await run(['--wait', '--json', '--limit', '5', '--pane', 'pane-2', '--focus', '--title', 'T', '--', 'echo hi; exit 3']);
      assert.strictEqual(result.code, 3);
      const exited = json(result);
      assert.deepStrictEqual([exited.ok, exited.outcome, exited.exitCode, exited.output, exited.outputTruncated], [false, 'exited', 3, 'hi\n', true]);
      assert.deepStrictEqual([result.requests[0].paneId, result.requests[0].focus, result.requests[0].title], ['pane-2', true, 'T']);
      assert.deepStrictEqual([result.requests.at(-1).startedAt, result.requests.at(-1).outputLimit], [running.startedAt, 5], `${runtime} waits for its own run, output included`);

      // A command's leading and trailing spaces are its own.
      result = await run(['--wait', '--', ' echo hi; exit 3 ']);
      assert.strictEqual(result.requests[0].command, ' echo hi; exit 3 ');

      result = await run(['--wait', '--', 'true'], { waits: [wait(ended('exited', { exitCode: 0 }))] });
      assert.strictEqual(result.code, 0);

      result = await run(['--wait', '--timeout', '200ms', '--json', '--', 'sleep 60'], { waits: [wait(running)] });
      assert.strictEqual(result.code, 124, `${runtime} timeout. stderr=${result.stderr}`);
      assert.deepStrictEqual([json(result).outcome, json(result).output], ['timeout', 'hi\n']);

      // --timeout holds while Pane is out of reach.
      result = await run(['--wait', '--timeout', '600ms', '--json', '--', 'sleep 60'], { waits: [{ destroy: true }] });
      assert.deepStrictEqual([result.code, json(result).outcome], [124, 'timeout'], `${runtime} stops waiting on time. stderr=${result.stderr}`);

      // It also holds when Pane takes the call and never answers; output from an earlier answer is kept.
      const silent = { result: {}, delayMs: 60_000 };
      for (const [waits, output] of [[[silent], undefined], [[wait(running), silent], 'hi\n']]) {
        result = await run(['--wait', '--timeout', '500ms', '--json', '--', 'sleep 60'], { waits });
        assert.deepStrictEqual([result.code, json(result).outcome, json(result).output], [124, 'timeout', output], `${runtime} with an unanswered wait. stderr=${result.stderr}`);
        assert.ok(result.waitedMs >= 400 && result.waitedMs < 1_500, `${runtime} waited ${result.waitedMs} ms of a 500 ms --timeout`);
      }

      for (const [outcome, options] of [
        ['stopped', { waits: [wait(ended('stopped', { reason: 'Pane stopped it when Pane quit.' }))] }],
        ['stopped', { waits: [tabClosed] }],
        ['unknown', { waits: [wait(ended('unknown', { reason: 'Pane lost it.' }))] }],
        ['failed-to-start', { start: { state: 'failed-to-start', reason: 'No shell.' } }],
      ]) {
        result = await run(['--wait', '--json', '--', 'x'], options);
        assert.strictEqual(result.code, 125, `${runtime} ${outcome} has no exit status`);
        assert.strictEqual(json(result).outcome, outcome);
        assert.ok(json(result).reason, `${runtime} ${outcome} says why`);
      }

      // A Pane that restarts mid-wait answers again; the command is never started a second time.
      result = await run(['--wait', '--', 'x'], { waits: [{ destroy: true }, { destroy: true }, exitedWith3] });
      assert.strictEqual(result.code, 3, `${runtime} waits through a restart. stderr=${result.stderr}`);
      assert.strictEqual(result.requests.filter(request => request.channel === 'runpane:panels:run').length, 1);

      result = await run(['--json', '--', 'pnpm dev']);
      assert.strictEqual(result.code, 0, `${runtime} without --wait returns once the command started`);
      assert.deepStrictEqual([json(result).ok, json(result).outcome, json(result).output], [true, 'running', undefined]);
      assert.strictEqual(result.requests.length, 1);

      // Nothing ran: 125, so 1 always means the command's own status.
      for (const [args, options, message] of [
        [['--wait'], {}, 'needs a command'],
        [['--wait', '--', 'x'], { env: { PANE_SESSION_ID: '', PANE_PANEL_ID: '' } }, '--pane <pane-id>'],
        [['--wait', '--bogus', '--', 'x'], {}, '--bogus'],
        [['--wait', '--', 'x'], { fail: tooOld }, 'Update Pane'],
      ]) {
        result = await run(args, options);
        assert.strictEqual(result.code, 125, `${runtime} run ${args.join(' ')}`);
        assertIncludes(result.stderr, message);
      }
    } finally {
      fs.rmSync(paneDir, { recursive: true, force: true });
    }
  }
}

/**
 * Every way out of `run --wait`, through both CLIs' own loops on a clock that only their calls and
 * pauses move. Each wait call takes the next step, and the last step repeats: `silent` uses up the
 * time the call was given, `gone` is refused at once, and an answer arrives after a second.
 */
async function checkRunWaitExits() {
  const running = { state: 'running', startedAt: '2026-12-10T10:00:00.000Z' };
  const said = (command, text) => ({ ok: true, command: { ...running, ...command }, output: { text, hasMore: false }, nextCommand: 'next' });
  const early = said({}, 'early');
  const exited = said({ state: 'exited', exitCode: 3 }, 'all of it');
  const lostByPane = said({ state: 'unknown', reason: 'Pane lost it while it was running.' }, 'saved part');
  const cases = [
    { name: 'quiet to the limit', timeout: 60_000, steps: [early, 'silent'], want: [124, 'timeout', 'early', 60_000] },
    { name: 'quiet for an hour', timeout: 3_600_000, steps: [early, 'silent'], want: [124, 'timeout', 'early', 3_600_000] },
    { name: 'never answers', timeout: 60_000, steps: ['silent'], want: [124, 'timeout', undefined, 60_000] },
    { name: 'quiet, then answers', timeout: 60_000, steps: [early, 'silent', exited], want: [3, 'exited', 'all of it'] },
    { name: 'quiet, then quits', timeout: 60_000, steps: [early, 'silent', 'gone'], want: [125, 'unknown', 'early'] },
    { name: 'quits', timeout: 60_000, steps: [early, 'gone'], want: [125, 'unknown', 'early', 6_000] },
    { name: 'quits just before the limit', timeout: 3_000, steps: [early, 'gone'], want: [124, 'timeout', 'early', 3_000] },
    { name: 'restarts and knows the result', timeout: 60_000, steps: [early, 'gone', 'gone', 'gone', exited], want: [3, 'exited', 'all of it'] },
    { name: 'restarts and lost the command', timeout: 60_000, steps: [early, 'gone', 'gone', lostByPane], want: [125, 'unknown', 'saved part'] },
    { name: 'tab closed', timeout: 60_000, steps: [early, 'closed'], want: [125, 'stopped', 'early', 1_000] },
    { name: 'no limit, ends', steps: [early, early, exited], want: [3, 'exited', 'all of it'] },
    { name: 'no limit, quiet once', steps: [early, 'silent', exited], want: [3, 'exited', 'all of it'] },
    // With no limit to wait for, a Pane that stays quiet ends the wait, so it always ends.
    { name: 'no limit, stays quiet', steps: [early, 'silent'], want: [125, 'unknown', 'early'] },
    { name: 'no limit, quits', steps: [early, 'gone'], want: [125, 'unknown', 'early', 6_000] },
    { name: 'no limit, tab closed', steps: [early, 'closed'], want: [125, 'stopped', 'early', 1_000] },
  ];
  const started = { ok: true, paneId: 'pane-1', panelId: 'panel-9', title: 'x', command: running, nextCommand: 'next' };
  const input = JSON.stringify({ cases, started });
  const npmLoop = `
const dist = ${JSON.stringify(path.join(rootDir, 'packages', 'runpane', 'dist'))};
const client = require(dist + '/daemonClient.js');
const { cases, started } = JSON.parse(process.argv[1]);
let now = 0;
Date.now = () => now;
globalThis.setTimeout = (done, ms) => { now += ms; setImmediate(done); };
const fail = (message, code) => { throw new client.PaneDaemonClientError(message, code); };
(async () => {
  const { runCommandInTab } = require(dist + '/run.js');
  const results = [];
  for (const { timeout, steps } of cases) {
    now = 0;
    let call = 0;
    client.invokeDaemon = async (channel, args, schema, options) => {
      if (channel === 'runpane:panels:run') return started;
      const step = steps[Math.min(call++, steps.length - 1)];
      if (step === 'silent') { now += options.timeoutMs; fail('no answer', 'ERR_RUNPANE_DAEMON_TIMEOUT'); }
      if (step === 'gone') fail('refused', 'ECONNREFUSED');
      if (step === 'closed') fail('no such tab', 'ERR_RUNPANE_PANEL_NOT_FOUND');
      now += 1000;
      return step;
    };
    let printed = '';
    const log = console.log;
    console.log = (text) => { printed = text; };
    const code = await runCommandInTab({ execCommand: ['x'], paneId: 'pane-1', waitForResult: true, waitTimeoutMs: timeout, json: true });
    console.log = log;
    const { outcome, output } = JSON.parse(printed);
    results.push([code, outcome, output, now]);
  }
  console.log(JSON.stringify(results));
})();`;
  const pipLoop = `
import contextlib, io, json, sys, types
from runpane import run
from runpane.daemon_client import PaneDaemonClientError
data = json.loads(sys.argv[1])
now = 0.0
def sleep(seconds):
    global now
    now += seconds
run.time = types.SimpleNamespace(monotonic=lambda: now, sleep=sleep)
results = []
for case in data["cases"]:
    now = 0.0
    calls = []
    def invoke(channel, args, pane_dir=None, timeout_ms=None):
        global now
        if channel == "runpane:panels:run":
            return data["started"]
        calls.append(channel)
        step = case["steps"][min(len(calls), len(case["steps"])) - 1]
        if step == "silent":
            now += timeout_ms / 1000
            raise PaneDaemonClientError("no answer", "ERR_RUNPANE_DAEMON_TIMEOUT")
        if step == "gone":
            raise PaneDaemonClientError("refused", "ERR_RUNPANE_DAEMON_CONNECT_FAILED")
        if step == "closed":
            raise PaneDaemonClientError("no such tab", "ERR_RUNPANE_PANEL_NOT_FOUND")
        now += 1
        return step
    run.invoke_daemon = invoke
    parsed = types.SimpleNamespace(exec_command=["x"], pane_id="pane-1", title=None, focus=False, source=None, pane_dir=None, wait_for_result=True, wait_timeout_ms=case.get("timeout"), limit=None, json=True)
    printed = io.StringIO()
    with contextlib.redirect_stdout(printed):
        code = run.run_command_in_tab(parsed)
    result = json.loads(printed.getvalue())
    results.append([code, result["outcome"], result.get("output"), round(now * 1000)])
print(json.dumps(results))`;
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-wait-exits-'));
  try {
    for (const [runtime, printed] of [
      ['npm', childProcess.execFileSync(process.execPath, ['-e', npmLoop, input], { encoding: 'utf8' })],
      ['pip', await runControlProcess('pip', ['-c', pipLoop, input], paneDir)],
    ]) {
      const results = JSON.parse(printed);
      assert.strictEqual(results.length, cases.length);
      for (const [index, { name, want: [code, outcome, output, endsAt] }] of cases.entries()) {
        const [gotCode, gotOutcome, gotOutput, gotEnd] = results[index];
        assert.deepStrictEqual([gotCode, gotOutcome, gotOutput ?? undefined], [code, outcome, output], `${runtime}: ${name}`);
        // A quarter second of retry pause, and the last call's own rounding.
        if (endsAt !== undefined) assert.ok(gotEnd >= endsAt && gotEnd <= endsAt + 250, `${runtime}: ${name} ended at ${gotEnd} ms, not ${endsAt}`);
      }
    }
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
}

async function checkPanelsConversation() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const localControl = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const Ajv = require(require.resolve('ajv', { paths: [rootDir] }));
  const ajv = new Ajv({ allErrors: true });
  ajv.addSchema({ jsonSchemas: contract.jsonSchemas }, 'contract');
  const validResult = ajv.compile({ $ref: 'contract#/jsonSchemas/panelConversationResult' });
  const validRequest = ajv.compile({ $ref: 'contract#/jsonSchemas/panelConversationRequest' });
  const result = { ok: true, paneId: 'session-1', panelId: 'panel-1', conversationId: 'c0ffee00-1111-4222-8333-444455556666', source: 'resume', sure: true };
  assert.ok(validResult(result), ajv.errorsText(validResult.errors));
  assert.ok(validResult({ ...result, source: undefined, sure: false, generation: 7 }), ajv.errorsText(validResult.errors));
  assert.ok(!validResult({ ...result, source: 'user' }), 'the result names only the hook sources');
  assert.ok(!validResult({ ...result, sure: undefined }), 'the result says whether Pane is sure');
  assert.ok(validRequest({ panelId: 'panel-1', paneId: 'session-1', conversationId: result.conversationId, source: 'clear' }), ajv.errorsText(validRequest.errors));
  assert.ok(!validRequest({ panelId: 'panel-1', conversationId: 'c', source: 'agent' }), 'the request names only the hook sources');

  // Parsing: the shared --source takes the hook's sources here and keeps user|agent elsewhere.
  const parsed = parseRunpaneArgs(['panels', 'conversation', '--conversation', result.conversationId, '--source', 'clear', '--panel', 'panel-1', '--json']);
  assert.strictEqual(parsed.conversationId, result.conversationId);
  assert.strictEqual(parsed.conversationSource, 'clear');
  assert.strictEqual(parsed.source, undefined);
  assert.strictEqual(parseRunpaneArgs(['panels', 'conversation', '--hook']).hook, true);
  assert.strictEqual(parseRunpaneArgs(['panels', 'create', '--pane', 'p', '--agent', 'claude', '--source', 'agent', '--yes']).source, 'agent');
  const parseErrors = [
    [['panels', 'conversation'], /needs --conversation <id>, or --hook/],
    [['panels', 'conversation', '--conversation', 'abc', '--source', 'user'], /--source must be one of: startup, resume, clear, compact/],
    [['panels', 'conversation', '--conversation', 'has space'], /--conversation must be/],
    [['panels', 'conversation', '--conversation', ''], /--conversation requires a value/],
    [['panels', 'conversation', '--hook', '--conversation', 'abc'], /--hook reads the conversation from the hook's stdin/],
    [['panels', 'conversation', '--hook', '--panel', 'panel-1'], /--hook reads the conversation from the hook's stdin/],
    [['panels', 'submit', '--panel', 'p', '--text', 'x', '--hook', '--yes'], /--hook is only valid with runpane panels conversation/],
    [['panels', 'submit', '--panel', 'p', '--text', 'x', '--conversation', 'abc', '--yes'], /--conversation is only valid with runpane panels conversation/],
  ];
  for (const [args, pattern] of parseErrors) {
    assert.throws(() => parseRunpaneArgs(args), pattern, args.join(' '));
  }
  const pythonErrors = JSON.parse(runPythonSnippet(`
import json
import sys
from runpane.cli import parse_args

errors = []
for args in json.loads(sys.stdin.read()):
    try:
        parse_args(args)
        errors.append(None)
    except Exception as error:
        errors.append(str(error))
print(json.dumps(errors))
`, JSON.stringify(parseErrors.map(([args]) => args))));
  parseErrors.forEach(([args, pattern], index) => {
    assert.ok(pythonErrors[index] && pattern.test(pythonErrors[index]), `python ${args.join(' ')}: ${pythonErrors[index]}`);
  });
  const nodeError = (() => { try { parseRunpaneArgs(parseErrors[0][0]); } catch (error) { return error.message; } return null; })();
  assert.strictEqual(pythonErrors[0], nodeError, 'both CLIs word the missing --conversation error the same');

  // Identity: the same rule as runpane report.
  const identity = async (args, env) => {
    const originalInvoke = daemonClient.invokeDaemon;
    const originalLog = console.log;
    let request;
    daemonClient.invokeDaemon = async (_channel, callArgs) => {
      request = callArgs[0];
      return result;
    };
    console.log = () => {};
    try {
      await localControl.runPanelsConversation(parseRunpaneArgs(['panels', 'conversation', '--conversation', 'abc', ...args]), env);
    } finally {
      daemonClient.invokeDaemon = originalInvoke;
      console.log = originalLog;
    }
    return JSON.parse(JSON.stringify({ paneId: request.paneId, panelId: request.panelId }));
  };
  assert.deepStrictEqual(await identity([], { PANE_SESSION_ID: 'session-1', PANE_PANEL_ID: 'panel-1' }), { paneId: 'session-1', panelId: 'panel-1' });
  assert.deepStrictEqual(await identity(['--panel', 'panel-9'], { PANE_SESSION_ID: 'session-1', PANE_PANEL_ID: 'panel-1' }), { panelId: 'panel-9' });
  assert.deepStrictEqual(await identity(['--pane', 'session-2', '--panel', 'panel-9'], {}), { paneId: 'session-2', panelId: 'panel-9' });
  await assert.rejects(identity([], {}), /cannot tell which panel/);
  await assert.rejects(identity(['--pane', 'session-2'], { PANE_PANEL_ID: 'panel-1' }), /--pane also needs --panel/);
  const pythonIdentity = JSON.parse(runPythonSnippet(`
import json
from runpane.cli import parse_args
from runpane.local_control import resolve_conversation_identity

def identity(args, env):
    try:
        return resolve_conversation_identity(parse_args(["panels", "conversation", "--conversation", "abc", *args]), env)
    except Exception as error:
        return {"error": str(error)}

print(json.dumps([
    identity([], {"PANE_SESSION_ID": "session-1", "PANE_PANEL_ID": "panel-1"}),
    identity(["--panel", "panel-9"], {"PANE_SESSION_ID": "session-1", "PANE_PANEL_ID": "panel-1"}),
    identity(["--pane", "session-2", "--panel", "panel-9"], {}),
    identity([], {}),
    identity(["--pane", "session-2"], {"PANE_PANEL_ID": "panel-1"}),
]))
`));
  assert.deepStrictEqual(pythonIdentity.slice(0, 3), [
    { paneId: 'session-1', panelId: 'panel-1' },
    { panelId: 'panel-9' },
    { paneId: 'session-2', panelId: 'panel-9' },
  ]);
  assert.match(pythonIdentity[3].error, /cannot tell which panel/);
  assert.match(pythonIdentity[4].error, /--pane also needs --panel/);

  const hookInput = (fields) => JSON.stringify({ hook_event_name: 'SessionStart', cwd: '/repo', transcript_path: '/t.jsonl', ...fields });
  const paneEnv = { PANE_SESSION_ID: 'session-1', PANE_PANEL_ID: 'panel-1' };
  for (const runtime of ['npm', 'pip']) {
    const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), `runpane-conversation-${runtime}-`));
    try {
      // Explicit report: the request, the human line, and --json.
      let requests = [];
      const answer = (response) => (frame) => { requests.push({ channel: frame.channel, request: frame.args[0] }); return response; };
      let run = await withFakeDaemon(paneDir, answer({ result }),
        () => runCliOnce(runtime, ['panels', 'conversation', '--conversation', result.conversationId, '--source', 'resume', '--pane', 'session-1', '--panel', 'panel-1'], paneDir));
      assert.strictEqual(run.code, 0, `${runtime} explicit report exits 0. stderr=${run.stderr}`);
      assert.strictEqual(lf(run.stdout), `Recorded conversation ${result.conversationId} for panel panel-1.\n`, `${runtime} human line`);
      assert.deepStrictEqual(requests, [{ channel: 'runpane:panels:conversation', request: { panelId: 'panel-1', paneId: 'session-1', conversationId: result.conversationId, source: 'resume' } }]);
      run = await withFakeDaemon(paneDir, answer({ result: { ...result, generation: 9 } }),
        () => runCliOnce(runtime, ['panels', 'conversation', '--conversation', result.conversationId, '--json'], paneDir, 20_000, paneEnv));
      assert.strictEqual(run.code, 0, `${runtime} --json exits 0. stderr=${run.stderr}`);
      assert.deepStrictEqual(JSON.parse(run.stdout), { ...result, generation: 9 }, `${runtime} --json prints the daemon result`);
      assert.deepStrictEqual(requests[1].request, { panelId: 'panel-1', paneId: 'session-1', conversationId: result.conversationId });
      run = await withFakeDaemon(paneDir, () => ({ error: { code: 'ERR_UNKNOWN_CHANNEL', message: 'Unknown channel runpane:panels:conversation' } }),
        () => runCliOnce(runtime, ['panels', 'conversation', '--conversation', 'abc', '--panel', 'panel-1'], paneDir));
      assert.strictEqual(run.code, 1, `${runtime} explicit report fails loudly on an older daemon`);
      assert.match(run.stderr, /Unknown channel/);

      // --hook: silent and exit 0 whatever happens.
      const hook = async (label, { env = paneEnv, input, respond = () => ({ result }), daemon = true, argv = ['panels', 'conversation', '--hook'] }) => {
        requests = [];
        const call = () => runCliOnce(runtime, argv, paneDir, 20_000, env, input);
        const hookRun = daemon ? await withFakeDaemon(paneDir, (frame) => { requests.push({ channel: frame.channel, request: frame.args[0] }); return respond(frame); }, call) : await call();
        assert.strictEqual(hookRun.code, 0, `${runtime} --hook ${label} exits 0`);
        assert.strictEqual(hookRun.stdout, '', `${runtime} --hook ${label} prints nothing on stdout`);
        assert.strictEqual(hookRun.stderr, '', `${runtime} --hook ${label} prints nothing on stderr`);
        return requests.map((item) => item.request);
      };
      assert.deepStrictEqual(await hook('reports', { input: hookInput({ session_id: result.conversationId, source: 'resume' }) }),
        [{ panelId: 'panel-1', paneId: 'session-1', conversationId: result.conversationId, source: 'resume' }]);
      // Agent Farm's host-neutral hook (D-403): `"$AGENT_FARM_SESSION_HOOK" session-start`, with the same stdin.
      assert.deepStrictEqual(await hook('as session-start', { argv: ['session-start'], input: hookInput({ session_id: result.conversationId, source: 'clear' }) }),
        [{ panelId: 'panel-1', paneId: 'session-1', conversationId: result.conversationId, source: 'clear' }]);
      // The WSL Session bridge appends the instance flag to every call (sessionWSLBridge.ts).
      assert.deepStrictEqual(await hook('as session-start from the WSL bridge', { argv: ['session-start', '--pane-dir', paneDir], input: hookInput({ session_id: result.conversationId, source: 'resume' }) }),
        [{ panelId: 'panel-1', paneId: 'session-1', conversationId: result.conversationId, source: 'resume' }]);
      assert.deepStrictEqual(await hook('as the old hook from the WSL bridge', { argv: ['panels', 'conversation', '--hook', '--pane-dir', paneDir], input: hookInput({ session_id: result.conversationId, source: 'resume' }) }),
        [{ panelId: 'panel-1', paneId: 'session-1', conversationId: result.conversationId, source: 'resume' }]);
      assert.deepStrictEqual(await hook('as session-start with an unknown flag', { argv: ['session-start', '--bogus'], input: hookInput({ session_id: 'abc' }) }), []);
      assert.deepStrictEqual(await hook('as session-start outside Pane', { argv: ['session-start'], env: {}, input: hookInput({ session_id: 'abc' }) }), []);
      assert.deepStrictEqual(await hook('drops an unknown source', { env: { PANE_PANEL_ID: 'panel-1' }, input: hookInput({ session_id: 'abc', source: 'later' }) }),
        [{ panelId: 'panel-1', conversationId: 'abc' }]);
      assert.deepStrictEqual(await hook('outside Pane', { env: {}, input: hookInput({ session_id: 'abc', source: 'startup' }) }), []);
      assert.deepStrictEqual(await hook('bad JSON', { input: '{not json' }), []);
      assert.deepStrictEqual(await hook('no session_id', { input: hookInput({ source: 'startup' }) }), []);
      assert.deepStrictEqual(await hook('a bad session_id', { input: hookInput({ session_id: 'a b\n' }) }), []);
      assert.deepStrictEqual(await hook('another event', { input: hookInput({ hook_event_name: 'Stop', session_id: 'abc' }) }), []);
      assert.deepStrictEqual(await hook('empty stdin', { input: '' }), []);
      assert.deepStrictEqual(await hook('stdin over 64 KiB', { input: hookInput({ session_id: 'abc', padding: 'x'.repeat(70 * 1024) }) }), []);
      assert.deepStrictEqual((await hook('an older daemon', {
        input: hookInput({ session_id: 'abc' }),
        respond: () => ({ error: { code: 'ERR_UNKNOWN_CHANNEL', message: 'Unknown channel runpane:panels:conversation' } }),
      })).length, 1);
      assert.deepStrictEqual((await hook('a daemon that hangs up', { input: hookInput({ session_id: 'abc' }), respond: () => ({ destroy: true }) })).length, 1);
      assert.deepStrictEqual((await hook('an unreadable result', { input: hookInput({ session_id: 'abc' }), respond: () => ({ result: { nope: true } }) })).length, 1);
      await hook('Pane not running', { input: hookInput({ session_id: 'abc' }), daemon: false });
      const extra = await runCliOnce(runtime, ['panels', 'conversation', '--hook', '--bogus'], paneDir, 20_000, paneEnv, hookInput({ session_id: 'abc' }));
      assert.deepStrictEqual([extra.code, extra.stdout, extra.stderr], [0, '', ''], `${runtime} --hook with an unknown flag stays silent`);

      // Bounded: stdin that never closes, and a daemon that never answers, both end well inside the hook's 5 s.
      const held = await runCliHoldingStdin(runtime, ['panels', 'conversation', '--hook'], paneDir, paneEnv, 8_000);
      assert.deepStrictEqual([held.code, held.stdout, held.stderr], [0, '', ''], `${runtime} --hook with open stdin stays silent`);
      assert.ok(held.elapsedMs < 4_500, `${runtime} --hook stops reading stdin after 2 s (took ${held.elapsedMs} ms)`);
      const started = Date.now();
      const slow = await hook('a daemon that never answers', { input: hookInput({ session_id: 'abc' }), respond: () => ({ result, delayMs: 30_000 }) });
      assert.strictEqual(slow.length, 1);
      assert.ok(Date.now() - started < 4_800, `${runtime} --hook gives up on a slow daemon (took ${Date.now() - started} ms)`);
    } finally {
      fs.rmSync(paneDir, { recursive: true, force: true });
    }
  }
}

function spawnWatchCli(runtime, args, paneDir) {
  return runtime === 'npm'
    ? childProcess.spawnSync(process.execPath, [npmCli, ...args, '--pane-dir', paneDir], { encoding: 'utf8', timeout: 5000, env: { ...process.env, PANE_DIR: paneDir, RUNPANE_TELEMETRY_DISABLED: '1' } })
    : childProcess.spawnSync(findPython(), ['-m', 'runpane', ...args, '--pane-dir', paneDir], {
      encoding: 'utf8',
      timeout: 5000,
      cwd: rootDir,
      env: { ...process.env, PANE_DIR: paneDir, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: pythonSource, RUNPANE_TELEMETRY_DISABLED: '1' },
    });
}

// Python materializes optional defaults while TypeScript leaves them absent.
// Only these known false/empty defaults may differ in representation. Null and
// undefined both mean an unset optional value; all populated fields are compared.
const PARSER_DEFAULT_DIFFERENCES = {
  waitReady: false, noFocus: false, focus: false, pinned: false, noPinned: false,
  force: false, follow: false, untilEvent: false, agentsOnly: false, ackNow: false,
  includeHeldInput: false, idleBackoff: false, allManaged: false, allStopped: false,
  includeShells: false, noHeldInput: false, selfTest: false, report: false,
  watchKinds: [], watchPaneIds: [], watchExcludePaneIds: [], attachments: [],
  asFilePointer: false, interrupt: false, noAssociate: false, removeWorktree: false, merged: false, closed: false,
  quiet: false, readOnly: false, launch: false, chat: false, fullAccess: false, launchArgs: {},
  all: false, inboxIds: [], waitForResult: false, paused: false, stackTabs: [], stackNext: false,
  todoArgs: [], messageArgs: [], awaitReply: false, forPerson: false, noStart: false, escalate: false, remindMe: false,
  answerApprove: false, answerDeny: false, hook: false, web: false, yaml: false, newConversation: false,
};

function normalizeParsedArgs(value) {
  if (Array.isArray(value)) return value.map(normalizeParsedArgs);
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Test-only serialization of parser snapshots from both languages, including nested JSON values.
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([, item]) => item !== null && item !== undefined)
    .map(([key, item]) => [key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()), normalizeParsedArgs(item)]));
}

function compareParserParity() {
  require('./test-runpane-watch-defaults.js');
  const doctor = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'doctor.js'));
  const defaults = doctor.watchDefaults();
  assert.deepStrictEqual(Object.keys(defaults).sort(), ['follow', 'untilEvent']);
  const pythonDefaults = JSON.parse(runPythonSnippet(`
import json
from runpane.doctor import watch_defaults, format_watch_defaults
print(json.dumps({"defaults": watch_defaults(), "text": format_watch_defaults(watch_defaults())}))
`));
  assert.deepStrictEqual(pythonDefaults.defaults, defaults);
  assert.strictEqual(pythonDefaults.text, doctor.formatWatchDefaults(defaults));
  assert.deepStrictEqual(contract.jsonSchemas.doctorResult.properties.watchDefaults.required, ['follow', 'untilEvent']);
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const nodeOutput = parserSamples.map((args) => normalizeParsedArgs({
    ...PARSER_DEFAULT_DIFFERENCES,
    ...parseRunpaneArgs(args),
  }));
  const pythonOutput = JSON.parse(runPythonSnippet(`
from dataclasses import asdict
import json
import sys
from runpane.cli import parse_args

print(json.dumps([asdict(parse_args(args)) for args in json.loads(sys.stdin.read())]))
`, JSON.stringify(parserSamples))).map(parsed => ({
    ...PARSER_DEFAULT_DIFFERENCES,
    ...normalizeParsedArgs(parsed),
  }));

  parserSamples.forEach((args, index) => {
    assert.deepStrictEqual(pythonOutput[index], nodeOutput[index], `Parser parity: ${args.join(' ')}`);
  });
  const invalidWatchArgs = [
    ['watch', '--present'],
    ['watch', '--until-event', '--present'],
    ['watch', '--profile', 'present'],
    ['watch', '--until-event', '--profile', 'unattended'],
    ['watch', '--follow', '--profile', 'invalid'],
    ...['--present', '--present=true', '--profile', '--profile=present', '--profile=unattended'].flatMap(flag =>
      [[], ['--follow'], ['--until-event']].map(mode => ['watch', ...mode, flag])),
    ['watch', '--epoch', 'e'],
    ['watch', '--as', 'c', '--since', '0', '--epoch', 'e'],
    ['watch', '--since', '0', '--epoch', ''],
  ];
  const invalidPythonErrors = JSON.parse(runPythonSnippet(`
import json
import sys
from runpane.cli import parse_args
errors = []
for args in json.loads(sys.stdin.read()):
    try:
        parse_args(args)
        errors.append(None)
    except ValueError as error:
        errors.append(str(error))
print(json.dumps(errors))
`, JSON.stringify(invalidWatchArgs)));
  invalidWatchArgs.forEach((args, index) => {
    assert.throws(() => parseRunpaneArgs(args), error => {
      assert.equal(error.message, invalidPythonErrors[index]);
      return true;
    });
  });
  const removedFlags = ['--settle', '--format', '--quiet', '--no-control-lines', '--agents-only', '--all-managed', '--idle-backoff', '--present', '--profile'];
  const pythonErrors = JSON.parse(runPythonSnippet(`
import json
import sys
from runpane.cli import parse_args
errors = []
for flag in json.loads(sys.stdin.read()):
    try:
        parse_args(["watch", "--follow", flag])
    except ValueError as error:
        errors.append(str(error))
print(json.dumps(errors))
`, JSON.stringify(removedFlags)));
  removedFlags.forEach((flag, index) => {
    assert.throws(() => parseRunpaneArgs(['watch', '--follow', flag]), error => {
      assert.match(error.message, /was removed.*Use /);
      assert.equal(error.message, pythonErrors[index]);
      return true;
    });
  });
}

function compareLegacyRemoteDaemonHealthParity() {
  const fixture = path.join(rootDir, 'main', 'src', 'daemon', '__fixtures__', 'remote-daemon-start-v2.4.30.sh');
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-doctor-'));
  const installedPath = path.join(temporaryDirectory, 'pane');
  fs.writeFileSync(installedPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  try {
    const doctor = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'doctor.js'));
    const nodeHealth = doctor.inspectLegacyRemoteDaemonHealth(temporaryDirectory, true, {
      platform: 'linux',
      launcherPath: fixture,
      installedCandidates: [installedPath],
      runtimePath: '/opt/Pane/Pane (deleted)',
      checkedAt: '2026-08-17T00:00:00.000Z'
    });
    const pythonHealth = JSON.parse(runPythonSnippet(`
import json
import sys
from runpane.doctor import inspect_legacy_remote_daemon_health

request = json.loads(sys.stdin.read())
print(json.dumps(inspect_legacy_remote_daemon_health(
    request["paneDir"],
    True,
    platform_name="linux",
    launcher_path=request["launcherPath"],
    installed_candidates=[request["installedPath"]],
    runtime_path_marker="/opt/Pane/Pane (deleted)",
    checked_at="2026-08-17T00:00:00.000Z",
)))
`, JSON.stringify({ paneDir: temporaryDirectory, launcherPath: fixture, installedPath })));
    assert.deepStrictEqual(pythonHealth, nodeHealth);
    assert.strictEqual(nodeHealth.processImage.status, 'deleted');
    assert.strictEqual(nodeHealth.restart.status, 'broken');
    assert.strictEqual(nodeHealth.diagnosticCode, 'PANE_REMOTE_DAEMON_EXECUTABLE_DELETED');

    const lockedHealth = {
      ...nodeHealth,
      processImage: {
        ...nodeHealth.processImage,
        runtimePath: '/opt/Pane/Pane',
        installedPath: '/opt/Pane/pane'
      },
      recoveryCommand: 'runpane daemon repair --pane-dir ~/.pane_remote'
    };
    const diagnostic = doctor.createRemoteDaemonHealthDiagnostic({
      paneDir: path.join(os.homedir(), '.pane_remote'),
      managed: true,
      reachable: true,
      endpoint: { transport: 'unix', path: '/tmp/daemon.sock' },
      executableHealth: lockedHealth
    });
    assert.strictEqual(
      `${diagnostic.code}: ${diagnostic.message}`,
      'PANE_REMOTE_DAEMON_EXECUTABLE_DELETED: Remote daemon is reachable but unsafe to restart. It is running /opt/Pane/Pane from a deleted inode; Pane is now installed at /opt/Pane/pane, and the saved launcher still references the old path. The daemon will not return after reboot or service restart. Run runpane daemon repair --pane-dir ~/.pane_remote before restarting, then rerun doctor.'
    );
    const pythonDiagnostic = JSON.parse(runPythonSnippet(`
import json
import sys
from runpane.doctor import add_remote_daemon_health_diagnostic

service = json.loads(sys.stdin.read())
setup = {"ready": True, "diagnostics": []}
add_remote_daemon_health_diagnostic(setup, service)
print(json.dumps(setup["diagnostics"][0]))
`, JSON.stringify({
      paneDir: path.join(os.homedir(), '.pane_remote'),
      managed: true,
      reachable: true,
      endpoint: { transport: 'unix', path: '/tmp/daemon.sock' },
      executableHealth: lockedHealth
    })));
    assert.deepStrictEqual(pythonDiagnostic, diagnostic);
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function compareDaemonRepairJsonParity() {
  // This fixture relies on a POSIX shebang. Windows exercises the same JSON
  // contract through parser/schema checks; production repair launches Pane.exe.
  if (process.platform === 'win32') return;
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-repair-'));
  const fakePane = path.join(temporaryDirectory, 'pane');
  const paneDir = path.join(temporaryDirectory, '.pane_remote');
  const result = {
    ok: true,
    changed: true,
    paneDir,
    strategy: 'systemd-user',
    launcherPath: path.join(paneDir, 'remote-daemon', 'start.sh'),
    before: { launcherCurrent: false },
    after: { launcherCurrent: true },
    message: 'Repaired and restarted the user systemd service.'
  };
  fs.writeFileSync(fakePane, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(result)}'\n`, { mode: 0o755 });
  const args = ['daemon', 'repair', '--pane-path', fakePane, '--pane-dir', paneDir, '--yes', '--json'];
  const pythonEnv = {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONPATH: pythonSource
  };
  try {
    const nodeOutput = childProcess.execFileSync(process.execPath, [npmCli, ...args], { encoding: 'utf8' });
    const pythonOutput = childProcess.execFileSync(findPython(), ['-m', 'runpane', ...args], {
      encoding: 'utf8',
      env: pythonEnv,
      cwd: rootDir
    });
    assert.deepStrictEqual(JSON.parse(nodeOutput), result);
    assert.deepStrictEqual(JSON.parse(pythonOutput), result);

    for (const command of [
      [process.execPath, [npmCli, ...args.filter((arg) => arg !== '--yes')], process.env],
      [findPython(), ['-m', 'runpane', ...args.filter((arg) => arg !== '--yes')], pythonEnv]
    ]) {
      const refused = childProcess.spawnSync(command[0], command[1], { encoding: 'utf8', env: command[2], cwd: rootDir });
      assert.notStrictEqual(refused.status, 0);
      assertIncludes(`${refused.stdout}${refused.stderr}`, 'Rerun with --yes to confirm');
    }
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

async function checkLinuxPackageCompatibilityAlias() {
  // macOS's default case-insensitive filesystem cannot represent pane and Pane
  // as distinct entries. Linux CI exercises this package invariant.
  if (process.platform !== 'linux') return;
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-linux-package-'));
  const appDirectory = path.join(temporaryDirectory, 'linux-unpacked');
  fs.mkdirSync(appDirectory, { recursive: true });
  fs.writeFileSync(path.join(appDirectory, 'pane'), 'binary', { mode: 0o755 });
  try {
    // The alias step, not the whole afterPack hook: the hook also verifies the
    // packaged icons, which this fixture deliberately does not have.
    const { createLinuxCompatibilityAlias } = require(path.join(rootDir, 'scripts', 'after-pack.js'));
    createLinuxCompatibilityAlias(appDirectory);
    createLinuxCompatibilityAlias(appDirectory);
    childProcess.execFileSync(process.execPath, [
      path.join(rootDir, 'scripts', 'verify-linux-package-executables.js'),
      temporaryDirectory
    ]);
    assert.strictEqual(fs.readlinkSync(path.join(appDirectory, 'Pane')), 'pane');
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function comparePlatformParity() {
  const { archAliases, defaultFormat, platformParam } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'platform.js'));
  const nodeOutput = platformCases.map(({ platform, target }) => ({
    platform,
    target,
    defaultFormat: defaultFormat(platform, target),
    platformParam: platformParam(platform),
    archAliases: archAliases(platform)
  }));

  const pythonOutput = runPythonSnippet(`
import json
import sys
from runpane.platforms import PanePlatform, arch_aliases, default_format, platform_param

cases = json.loads(sys.stdin.read())
normalized = []
for case in cases:
    platform = PanePlatform(**case["platform"])
    normalized.append({
        "platform": case["platform"],
        "target": case["target"],
        "defaultFormat": default_format(platform, case["target"]),
        "platformParam": platform_param(platform),
        "archAliases": arch_aliases(platform),
    })
print(json.dumps(normalized))
`, JSON.stringify(platformCases));

  assert.deepStrictEqual(JSON.parse(pythonOutput), nodeOutput);
}

function compareDaemonEndpointParity() {
  const { getPaneDaemonEndpoint } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const nodeOutput = daemonEndpointCases.map(({ appDirectory, platform }) =>
    getPaneDaemonEndpoint(appDirectory, platform)
  );

  const pythonOutput = runPythonSnippet(`
import json
import sys
from runpane.daemon_client import get_pane_daemon_endpoint

cases = json.loads(sys.stdin.read())
normalized = []
for case in cases:
    normalized.append(get_pane_daemon_endpoint(case["appDirectory"], case["platform"]))
print(json.dumps(normalized))
`, JSON.stringify(daemonEndpointCases));

  assert.deepStrictEqual(JSON.parse(pythonOutput), nodeOutput);
}

function checkPythonUnixEndpointSeparatorsAreHostIndependent() {
  const pythonOutput = runPythonSnippet(`
import json
import ntpath
import runpane.daemon_client as daemon_client

original_os_path = daemon_client.os.path
daemon_client.os.path = ntpath
try:
    endpoint = daemon_client.get_pane_daemon_endpoint("/Users/parsa/.pane", "linux")
finally:
    daemon_client.os.path = original_os_path

print(json.dumps(endpoint))
`);
  const endpoint = JSON.parse(pythonOutput);
  assert.strictEqual(endpoint.transport, 'unix');
  assert.ok(endpoint.path.startsWith('/tmp/'), `Expected Unix socket path to start with /tmp/: ${endpoint.path}`);
  assert.ok(endpoint.path.endsWith('/daemon.sock'), `Expected Unix socket path to end with /daemon.sock: ${endpoint.path}`);
  assert.strictEqual(endpoint.path.includes('\\'), false, `Expected Unix socket path to use forward slashes: ${endpoint.path}`);
}

function compareArtifactSelectionParity() {
  const { findArtifact } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'releases.js'));
  const nodeOutput = artifactCases.map(({ platform, format }) => ({
    platform,
    format,
    artifact: findArtifact(artifactRelease, platform, format).name
  }));

  const pythonOutput = runPythonSnippet(`
import json
import sys
from runpane.platforms import PanePlatform
from runpane.releases import find_artifact

payload = json.loads(sys.stdin.read())
release = payload["release"]
cases = payload["cases"]
normalized = []
for case in cases:
    platform = PanePlatform(**case["platform"])
    normalized.append({
        "platform": case["platform"],
        "format": case["format"],
        "artifact": find_artifact(release, platform, case["format"])["name"],
    })
print(json.dumps(normalized))
`, JSON.stringify({ release: artifactRelease, cases: artifactCases }));

  assert.deepStrictEqual(JSON.parse(pythonOutput), nodeOutput);
}

/** With Pane not running, update installs the release instead; --cli-only and --status never reach that path. */
async function checkUpdateInstallsWhenPaneIsNotRunning() {
  const { main } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'cli.js'));
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-update-fallback-'));
  const originalFetch = global.fetch;
  const originalLog = console.log;
  const originalTelemetry = process.env.RUNPANE_TELEMETRY_DISABLED;
  const lines = [];
  let fetches = 0;
  global.fetch = async () => {
    fetches += 1;
    return { ok: true, json: async () => artifactRelease };
  };
  console.log = (...args) => lines.push(args.join(' '));
  process.env.RUNPANE_TELEMETRY_DISABLED = '1';
  const fellBack = () => lines.some((line) => line.includes('Pane is not running on this machine'));
  try {
    assert.strictEqual(await main(['update', '--pane-only', '--dry-run', '--pane-dir', paneDir]), 0);
    assert.ok(fellBack(), lines.join('\n'));
    assert.ok(lines.some((line) => line.includes('Artifact: Pane-2.2.8-')), lines.join('\n'));

    lines.length = 0;
    fetches = 0;
    await assert.rejects(main(['update', '--status', 'no-such-operation', '--pane-dir', paneDir]));
    await main(['update', '--cli-only', '--dry-run', '--pane-dir', paneDir]).catch(() => 1);
    assert.ok(!fellBack(), lines.join('\n'));
    assert.strictEqual(fetches, 0);
  } finally {
    global.fetch = originalFetch;
    console.log = originalLog;
    if (originalTelemetry === undefined) delete process.env.RUNPANE_TELEMETRY_DISABLED;
    else process.env.RUNPANE_TELEMETRY_DISABLED = originalTelemetry;
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
}

async function checkPreferredDownloadUrls() {
  const releases = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'releases.js'));
  const originalFetch = global.fetch;

  global.fetch = async () => ({
    ok: true,
    json: async () => artifactRelease
  });

  let nodeUrl;
  try {
    const resolved = await releases.resolveRelease({
      version: 'latest',
      channel: 'stable',
      source: 'npm',
      platform: { os: 'linux', arch: 'x64' },
      format: 'appimage',
      target: 'client'
    });
    nodeUrl = resolved.preferredDownloadUrl;
  } finally {
    global.fetch = originalFetch;
  }

  const parsedNodeUrl = new URL(nodeUrl);
  assert.strictEqual(`${parsedNodeUrl.origin}${parsedNodeUrl.pathname}`, 'https://runpane.com/api/download');
  assert.strictEqual(parsedNodeUrl.searchParams.get('platform'), 'linux');
  assert.strictEqual(parsedNodeUrl.searchParams.get('arch'), 'x64');
  assert.strictEqual(parsedNodeUrl.searchParams.get('format'), 'appimage');
  assert.strictEqual(parsedNodeUrl.searchParams.get('version'), 'v2.2.8');
  assert.strictEqual(parsedNodeUrl.searchParams.get('file'), null);
  assert.strictEqual(parsedNodeUrl.searchParams.get('channel'), 'stable');
  assert.strictEqual(parsedNodeUrl.searchParams.get('source'), 'npm');

  const pythonUrl = runPythonSnippet(`
import json
import sys
import runpane.releases as releases
from runpane.platforms import PanePlatform

release = json.loads(sys.stdin.read())
releases.fetch_release = lambda version, **kwargs: release
resolved = releases.resolve_release(
    version="latest",
    channel="stable",
    source="pip",
    platform=PanePlatform(os="linux", arch="x64"),
    format_name="appimage",
    target="client",
)
print(resolved.preferred_download_url)
`, JSON.stringify(artifactRelease));

  const parsedPythonUrl = new URL(pythonUrl);
  assert.strictEqual(`${parsedPythonUrl.origin}${parsedPythonUrl.pathname}`, 'https://runpane.com/api/download');
  assert.strictEqual(parsedPythonUrl.searchParams.get('platform'), 'linux');
  assert.strictEqual(parsedPythonUrl.searchParams.get('arch'), 'x64');
  assert.strictEqual(parsedPythonUrl.searchParams.get('format'), 'appimage');
  assert.strictEqual(parsedPythonUrl.searchParams.get('version'), 'v2.2.8');
  assert.strictEqual(parsedPythonUrl.searchParams.get('file'), null);
  assert.strictEqual(parsedPythonUrl.searchParams.get('channel'), 'stable');
  assert.strictEqual(parsedPythonUrl.searchParams.get('source'), 'pip');
}

async function checkNodeReleaseTimeout() {
  const releases = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'releases.js'));
  const originalFetch = global.fetch;

  global.fetch = async (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      const error = new Error('Aborted');
      error.name = 'AbortError';
      reject(error);
    });
  });

  try {
    await assert.rejects(
      () => releases.fetchRelease('latest', 1),
      /Timed out fetching Pane release latest after 1ms/
    );
  } finally {
    global.fetch = originalFetch;
  }
}

function assertNoSensitiveTelemetryValues(properties) {
  for (const [key, value] of Object.entries(properties)) {
    if (Object.prototype.toString.call(value) !== '[object String]') {
      continue;
    }
    assert.strictEqual(value.includes('/Users/'), false, `Telemetry property ${key} leaked a POSIX path`);
    assert.strictEqual(value.includes('C:\\'), false, `Telemetry property ${key} leaked a Windows path`);
    assert.strictEqual(value.includes('secret'), false, `Telemetry property ${key} leaked a secret marker`);
    assert.strictEqual(value.includes('token'), false, `Telemetry property ${key} leaked a token marker`);
  }
}

function compareWrapperTelemetrySanitizers() {
  const telemetry = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'telemetry.js'));
  const installId = 'install_11111111-1111-4111-8111-111111111111';
  const wrapperVersion = '2.3.2';
  const failureCases = [
    'Checksum mismatch for Pane.AppImage',
    'Request timed out',
    'Pane.exe not found',
    'EACCES permission denied',
    'Unsupported OS',
    'Invalid --format value',
    'socket hang up',
    'plain failure'
  ];
  const nodeContext = {
    command: 'install',
    resolvedCommand: 'install',
    target: 'daemon',
    paneVersion: 'latest',
    channel: 'stable',
    format: 'auto',
    platform: { os: 'linux', arch: 'x64' },
    resolvedFormat: 'appimage',
    dryRun: false,
    installKind: 'installed',
    usedFallback: true,
    failureStage: 'download',
    failureCategory: telemetry.categorizeFailure(new Error(failureCases[0])),
    exitCode: 1
  };
  const nodeProps = telemetry.buildWrapperTelemetryProperties({
    installId,
    wrapperVersion,
    invocation: 'npx',
    context: nodeContext
  });
  const unsafeNodeProps = telemetry.buildWrapperTelemetryProperties({
    installId,
    wrapperVersion,
    invocation: 'npx',
    context: {
      ...nodeContext,
      paneVersion: '/Users/parsa/secret-token/v2.3.2',
      exitCode: 999
    }
  });
  const nodeCategories = failureCases.map((message) => telemetry.categorizeFailure(new Error(message)));

  const pythonOutput = runPythonSnippet(`
import json
import sys
from runpane.telemetry import build_wrapper_telemetry_properties, categorize_failure

payload = json.loads(sys.stdin.read())

class Platform:
    os = "linux"
    arch = "x64"

context = {
    "command": "install",
    "resolved_command": "install",
    "target": "daemon",
    "pane_version": "latest",
    "channel": "stable",
    "format": "auto",
    "platform": Platform(),
    "resolved_format": "appimage",
    "dry_run": False,
    "install_kind": "installed",
    "used_fallback": True,
    "failure_stage": "download",
    "failure_category": categorize_failure(payload["failureCases"][0]),
    "exit_code": 1,
}
unsafe_context = dict(context)
unsafe_context["pane_version"] = "/Users/parsa/secret-token/v2.3.2"
unsafe_context["exit_code"] = 999

print(json.dumps({
    "props": build_wrapper_telemetry_properties(
        install_id=payload["installId"],
        invocation="pipx",
        context=context,
        version=payload["wrapperVersion"],
    ),
    "unsafeProps": build_wrapper_telemetry_properties(
        install_id=payload["installId"],
        invocation="pipx",
        context=unsafe_context,
        version=payload["wrapperVersion"],
    ),
    "categories": [categorize_failure(message) for message in payload["failureCases"]],
}))
`, JSON.stringify({ installId, wrapperVersion, failureCases }));
  const python = JSON.parse(pythonOutput);

  const normalize = ({ wrapper, invocation, download_source: downloadSource, ...properties }) => properties;
  assert.deepStrictEqual(normalize(python.props), normalize(nodeProps));
  assert.strictEqual(nodeProps.wrapper, 'npm');
  assert.strictEqual(nodeProps.download_source, 'npm');
  assert.strictEqual(python.props.wrapper, 'pip');
  assert.strictEqual(python.props.download_source, 'pip');
  assert.strictEqual(Object.hasOwn(unsafeNodeProps, 'pane_version'), false);
  assert.strictEqual(Object.hasOwn(unsafeNodeProps, 'exit_code'), false);
  assert.strictEqual(Object.hasOwn(python.unsafeProps, 'pane_version'), false);
  assert.strictEqual(Object.hasOwn(python.unsafeProps, 'exit_code'), false);
  assert.deepStrictEqual(python.categories, nodeCategories);
  assertNoSensitiveTelemetryValues(nodeProps);
  assertNoSensitiveTelemetryValues(unsafeNodeProps);
  assertNoSensitiveTelemetryValues(python.props);
  assertNoSensitiveTelemetryValues(python.unsafeProps);
}

function compareExistingReusePolicy() {
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { shouldReuseExistingPane } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'installers.js'));
  const nodeOutput = existingReuseCases.map(({ args }) => {
    const parsed = parseRunpaneArgs(args);
    const target = parsed.command === 'update' ? 'client' : parsed.target;
    return shouldReuseExistingPane(parsed, target);
  });

  const pythonOutput = runPythonSnippet(`
import json
import sys
from runpane.cli import parse_args
from runpane.installers import should_reuse_existing_pane

cases = json.loads(sys.stdin.read())
normalized = []
for case in cases:
    parsed = parse_args(case["args"])
    target = "client" if parsed.command == "update" else parsed.target
    normalized.append(should_reuse_existing_pane(parsed, target))
print(json.dumps(normalized))
`, JSON.stringify(existingReuseCases));

  const expected = existingReuseCases.map((testCase) => testCase.expected);
  assert.deepStrictEqual(nodeOutput, expected);
  assert.deepStrictEqual(JSON.parse(pythonOutput), expected);
}

function compareDaemonLaunchEnvironmentParity() {
  const { buildPaneDaemonEnvironment } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'installers.js'));
  const baseEnvironment = { PATH: '/test/bin', DISPLAY: '' };

  assert.deepStrictEqual(buildPaneDaemonEnvironment('linux', baseEnvironment), {
    ...baseEnvironment,
    ELECTRON_OZONE_PLATFORM_HINT: 'headless'
  });
  assert.deepStrictEqual(buildPaneDaemonEnvironment('darwin', baseEnvironment), baseEnvironment);

  const pythonOutput = runPythonSnippet(`
import json
from runpane.installers import build_pane_daemon_environment

base = {"PATH": "/test/bin", "DISPLAY": ""}
print(json.dumps({
    "linux": build_pane_daemon_environment("Linux", base),
    "darwin": build_pane_daemon_environment("Darwin", base),
}))
`);
  const pythonJson = JSON.parse(pythonOutput.split(/\r?\n/).filter(Boolean).pop());
  assert.deepStrictEqual(pythonJson.linux, buildPaneDaemonEnvironment('linux', baseEnvironment));
  assert.deepStrictEqual(pythonJson.darwin, baseEnvironment);
}

function compareDaemonLaunchArgsParity() {
  const { buildPaneDaemonArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'installers.js'));
  const baseArgs = ['--remote-setup', '--label', 'VM'];

  // Ozone reads its platform from argv before the app boots, so the headless
  // flags must lead the argument list on Linux and be absent elsewhere.
  assert.deepStrictEqual(buildPaneDaemonArgs(baseArgs, 'linux'), [
    '--ozone-platform=headless',
    '--disable-gpu',
    ...baseArgs
  ]);
  assert.deepStrictEqual(buildPaneDaemonArgs(baseArgs, 'darwin'), baseArgs);

  const pythonOutput = runPythonSnippet(`
import json
from runpane.installers import build_pane_daemon_args

base = ["--remote-setup", "--label", "VM"]
print(json.dumps({
    "linux": build_pane_daemon_args(base, "Linux"),
    "darwin": build_pane_daemon_args(base, "Darwin"),
}))
`);
  const pythonJson = JSON.parse(pythonOutput.split(/\r?\n/).filter(Boolean).pop());
  assert.deepStrictEqual(pythonJson.linux, buildPaneDaemonArgs(baseArgs, 'linux'));
  assert.deepStrictEqual(pythonJson.darwin, buildPaneDaemonArgs(baseArgs, 'darwin'));
}

function compareRemoteSetupDiagnosticParity() {
  const { collectRemoteSetupCheck } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'doctor.js'));
  const probes = {
    displayAvailable: false,
    hasFuseRuntime: false,
    isRoot: false,
    unprivilegedUserNamespaceDisabled: true,
    hasSystemctl: false
  };
  const nodeResult = collectRemoteSetupCheck({ os: 'linux', arch: 'x64' }, 'appimage', probes);
  assert.strictEqual(nodeResult.ready, false);
  assert.strictEqual(nodeResult.displayAvailable, false);
  assert.strictEqual(nodeResult.headlessEnvironmentApplied, true);
  assert.deepStrictEqual(nodeResult.diagnostics.map((item) => item.code), [
    'PANE_APPIMAGE_FUSE_MISSING',
    'PANE_ELECTRON_SANDBOX_UNAVAILABLE',
    'PANE_USER_SERVICE_UNAVAILABLE'
  ]);

  const pythonOutput = runPythonSnippet(`
import json
from runpane.doctor import collect_remote_setup_check
from runpane.platforms import PanePlatform

probes = {
    "displayAvailable": False,
    "hasFuseRuntime": False,
    "isRoot": False,
    "unprivilegedUserNamespaceDisabled": True,
    "hasSystemctl": False,
}
print(json.dumps(collect_remote_setup_check(PanePlatform(os="linux", arch="x64"), "appimage", probes)))
`);
  assert.deepStrictEqual(JSON.parse(pythonOutput.split(/\r?\n/).filter(Boolean).pop()), nodeResult);
}

function checkPlatformMatchingEdgeCases() {
  const { findArtifact } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'releases.js'));
  const nodeArtifact = findArtifact(platformEdgeRelease, { os: 'win32', arch: 'x64' }, 'zip').name;

  const pythonArtifact = runPythonSnippet(`
import json
import sys
from runpane.platforms import PanePlatform
from runpane.releases import find_artifact

release = json.loads(sys.stdin.read())
artifact = find_artifact(release, PanePlatform(os="win32", arch="x64"), "zip")
print(artifact["name"])
`, JSON.stringify(platformEdgeRelease));

  assert.strictEqual(nodeArtifact, 'Pane-2.2.8-Windows-x64.zip');
  assert.strictEqual(pythonArtifact, 'Pane-2.2.8-Windows-x64.zip');
}

async function checkGuidedRemoteSetup() {
  const promptsPath = path.join(rootDir, 'packages/runpane/dist/setupPrompts.js');
  const originalPrompts = require(promptsPath);
  const installers = require(path.join(rootDir, 'packages/runpane/dist/installers.js'));
  const originalResolve = installers.resolveExistingPanePath;
  const originalSpawn = installers.spawnPane;
  const originalCI = process.env.CI;
  const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  try {
    delete process.env.CI;
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    for (const argv of [[], ['setup']]) {
      for (const cancelAt of [null, 'action', 'name']) {
        let finished = false;
        let spawned = false;
        let cancelled = false;
        let success = false;
        let failure = false;
        const exitCode = argv.length ? 0 : 7;
        const hostName = argv.length ? '' : 'My Server';
        const cancellation = Symbol('cancel');
        require.cache[require.resolve(promptsPath)].exports = {
          intro() {},
          select: async () => cancelAt === 'action' ? cancellation : 'daemon',
          text: async options => {
            assert.ok(options.validate('   '));
            assert.strictEqual(options.validate(''), undefined);
            return cancelAt === 'name' ? cancellation : hostName;
          },
          isCancel: value => value === cancellation,
          cancel: () => { cancelled = true; },
          outro: () => { finished = true; },
          log: { info() {}, success: () => { success = true; }, error: () => { failure = true; } }
        };
        installers.resolveExistingPanePath = () => '/test/pane';
        installers.spawnPane = async (_executable, args) => {
          assert.ok(finished, 'Prompts must finish before interactive setup');
          assert.deepStrictEqual(args, [
            '--remote-setup', '--label', hostName || os.hostname() || 'Remote Host', '--prefer-tunnel', 'tailscale',
            '--interactive-tailscale-setup', '--auto-listen-port'
          ]);
          spawned = true;
          return exitCode;
        };
        delete require.cache[require.resolve(npmCli)];
        const { main } = require(npmCli);
        assert.strictEqual(await main(argv), cancelAt ? 0 : exitCode);
        assert.strictEqual(success, !cancelAt && exitCode === 0);
        assert.strictEqual(failure, !cancelAt && exitCode !== 0);
        assert.strictEqual(spawned, !cancelAt);
        assert.strictEqual(cancelled, Boolean(cancelAt));
      }
    }
  } finally {
    require.cache[require.resolve(promptsPath)].exports = originalPrompts;
    delete require.cache[require.resolve(npmCli)];
    installers.resolveExistingPanePath = originalResolve;
    installers.spawnPane = originalSpawn;
    if (originalCI === undefined) delete process.env.CI;
    else process.env.CI = originalCI;
    if (stdinTTY) Object.defineProperty(process.stdin, 'isTTY', stdinTTY);
    else delete process.stdin.isTTY;
    if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY);
    else delete process.stdout.isTTY;
  }
  runPythonSnippet(`
from unittest.mock import patch
from runpane.cli import run_interactive_wizard
from runpane.telemetry import create_initial_telemetry_context

with patch("builtins.input", side_effect=["2", "My Server"]), patch("runpane.cli.install_or_update") as install:
    install.return_value = 7
    assert run_interactive_wizard(create_initial_telemetry_context([])) == 7
    parsed = install.call_args.args[0]
    assert parsed.target == "daemon"
    assert parsed.remote_setup_args == [
        "--label", "My Server", "--prefer-tunnel", "tailscale",
        "--interactive-tailscale-setup", "--auto-listen-port"
    ]
`);
}

async function checkExistingDaemonShortCircuit() {
  const existingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-existing-'));
  const existingPath = path.join(existingDir, process.platform === 'win32' ? 'Pane.exe' : 'pane');
  fs.writeFileSync(existingPath, '');

  const releasesPath = path.join(rootDir, 'packages', 'runpane', 'dist', 'releases.js');
  const downloadPath = path.join(rootDir, 'packages', 'runpane', 'dist', 'download.js');
  const installersPath = path.join(rootDir, 'packages', 'runpane', 'dist', 'installers.js');
  const cliPath = path.join(rootDir, 'packages', 'runpane', 'dist', 'cli.js');
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const releases = require(releasesPath);
  const download = require(downloadPath);
  const installers = require(installersPath);
  const originalResolveRelease = releases.resolveRelease;
  const originalDownloadArtifact = download.downloadArtifact;
  const originalSpawnPane = installers.spawnPane;
  let spawned = null;

  releases.resolveRelease = async () => {
    throw new Error('resolveRelease should not be called for existing daemon reuse');
  };
  download.downloadArtifact = async () => {
    throw new Error('downloadArtifact should not be called for existing daemon reuse');
  };
  installers.spawnPane = async (executablePath, args) => {
    spawned = { executablePath, args };
    return 0;
  };

  try {
    delete require.cache[require.resolve(cliPath)];
    const { installOrUpdate } = require(cliPath);
    const parsed = parseRunpaneArgs(['install', 'daemon', '--pane-path', existingPath, '--label', 'Existing', '--print-only']);
    const code = await installOrUpdate(parsed);
    assert.strictEqual(code, 0);
    assert.deepStrictEqual(spawned, {
      executablePath: existingPath,
      args: ['--remote-setup', '--label', 'Existing', '--print-only']
    });
  } finally {
    releases.resolveRelease = originalResolveRelease;
    download.downloadArtifact = originalDownloadArtifact;
    installers.spawnPane = originalSpawnPane;
    delete require.cache[require.resolve(cliPath)];
    fs.rmSync(existingDir, { recursive: true, force: true });
  }

  const pythonOutput = runPythonSnippet(`
import json
import os
import tempfile
import runpane.cli as cli
from runpane.cli import install_or_update, parse_args

handle = tempfile.NamedTemporaryFile(delete=False)
handle.close()
captured = {}

def fail_resolve(*args, **kwargs):
    raise AssertionError("resolve_release should not be called for existing daemon reuse")

def fail_download(*args, **kwargs):
    raise AssertionError("download_artifact should not be called for existing daemon reuse")

def fake_spawn(executable_path, args):
    captured["matchesExisting"] = executable_path == handle.name
    captured["args"] = args
    return 0

cli.resolve_release = fail_resolve
cli.download_artifact = fail_download
cli.spawn_pane = fake_spawn

try:
    parsed = parse_args(["install", "daemon", "--pane-path", handle.name, "--label", "Existing", "--print-only"])
    code = install_or_update(parsed)
    print(json.dumps({"code": code, "captured": captured}))
finally:
    os.unlink(handle.name)
`);
  const pythonJson = pythonOutput.split(/\r?\n/).filter(Boolean).pop();
  assert.deepStrictEqual(JSON.parse(pythonJson), {
    code: 0,
    captured: {
      matchesExisting: true,
      args: ['--remote-setup', '--label', 'Existing', '--print-only']
    }
  });
}

function checkWindowsPaneVersionDoesNotLaunchExecutable() {
  if (process.platform === 'win32') {
    const versionModule = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'version.js'));
    const originalSpawnSync = childProcess.spawnSync;
    const paneExe = 'C:\\Program Files\\Pane\\Pane.exe';
    const calls = [];

    try {
      childProcess.spawnSync = (command, args, options) => {
        calls.push({ command, args, options });
        assert.notStrictEqual(command, paneExe);
        assert.strictEqual(command, 'powershell.exe');
        assert.strictEqual(options.env.RUNPANE_PANE_VERSION_PATH, paneExe);
        return { stdout: '2.3.19\r\n', stderr: '', status: 0 };
      };

      assert.strictEqual(versionModule.getPaneVersion(paneExe), '2.3.19');
      assert.strictEqual(calls.length, 1);

      childProcess.spawnSync = (command) => {
        assert.notStrictEqual(command, paneExe);
        return { error: new Error('metadata unavailable'), stdout: '', stderr: '' };
      };
      assert.strictEqual(versionModule.getPaneVersion(paneExe), undefined);
    } finally {
      childProcess.spawnSync = originalSpawnSync;
    }
  }

  const pythonOutput = runPythonSnippet(`
import json
import runpane.version as version

original_platform = version.sys.platform
original_run = version.subprocess.run
pane_exe = r"C:\\Program Files\\Pane\\Pane.exe"
calls = []

class Result:
    def __init__(self, stdout):
        self.stdout = stdout
        self.stderr = ""

def fake_run(args, **kwargs):
    calls.append(args)
    assert args[0] == "powershell.exe"
    assert kwargs["env"]["RUNPANE_PANE_VERSION_PATH"] == pane_exe
    return Result("2.3.19\\n")

try:
    version.sys.platform = "win32"
    version.subprocess.run = fake_run
    first = version.pane_version(pane_exe)

    def missing_metadata(args, **kwargs):
        assert args[0] == "powershell.exe"
        return Result("")

    version.subprocess.run = missing_metadata
    second = version.pane_version(pane_exe)
finally:
    version.sys.platform = original_platform
    version.subprocess.run = original_run

print(json.dumps({"first": first, "second": second, "calls": len(calls)}))
`);

  assert.deepStrictEqual(JSON.parse(pythonOutput), {
    first: '2.3.19',
    second: null,
    calls: 1
  });
}

async function checkFromJsonAcceptsBom() {
  const payloadPath = path.join(os.tmpdir(), `runpane-from-json-bom-${process.pid}.json`);
  const payload = {
    repo: 'active',
    panes: [{
      name: 'bom-test',
      pinned: true,
      tool: {
        command: 'echo hello'
      }
    }]
  };
  fs.writeFileSync(payloadPath, `\uFEFF\uFEFF${JSON.stringify(payload)}`, 'utf8');

  const daemonClientPath = path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js');
  const localControlPath = path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js');
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const daemonClient = require(daemonClientPath);
  const { runPanesCreate } = require(localControlPath);
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  let capturedNodeRequest;

  daemonClient.invokeDaemon = async (_channel, args) => {
    capturedNodeRequest = args[0];
    return { ok: true, dryRun: true, preview: { panes: [] }, items: [] };
  };
  console.log = () => {};

  try {
    const parsed = parseRunpaneArgs(['panes', 'create', '--from-json', payloadPath, '--dry-run', '--yes', '--json']);
    const code = await runPanesCreate(parsed);
    assert.strictEqual(code, 0);
    assert.strictEqual(capturedNodeRequest.repo, 'active');
    assert.strictEqual(capturedNodeRequest.panes[0].name, 'bom-test');
    assert.strictEqual(capturedNodeRequest.panes[0].pinned, true);
    assert.strictEqual(capturedNodeRequest.dryRun, true);
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
    fs.rmSync(payloadPath, { force: true });
  }

  const pythonOutput = runPythonSnippet(`
import json
import os
import tempfile
import runpane.local_control as local_control
from runpane.cli import parse_args

payload = {
    "repo": "active",
    "panes": [{
        "name": "bom-test",
        "pinned": True,
        "tool": {"command": "echo hello"},
    }],
}
handle = tempfile.NamedTemporaryFile(delete=False, mode="w", encoding="utf-8")
handle.write("\\ufeff\\ufeff")
json.dump(payload, handle)
handle.close()
captured = {}

def fake_invoke(channel, args, **kwargs):
    captured["request"] = args[0]
    return {"ok": True, "dryRun": True, "preview": {"panes": []}, "items": []}

local_control.invoke_daemon = fake_invoke
try:
    parsed = parse_args(["panes", "create", "--from-json", handle.name, "--dry-run", "--yes", "--json"])
    code = local_control.run_panes_create(parsed)
    print(json.dumps({"code": code, "request": captured["request"]}))
finally:
    os.unlink(handle.name)
`);
  const pythonJson = pythonOutput.split(/\r?\n/).filter(Boolean).pop();
  assert.deepStrictEqual(JSON.parse(pythonJson), {
    code: 0,
    request: {
      repo: 'active',
      panes: [{
        name: 'bom-test',
        pinned: true,
        tool: {
          command: 'echo hello'
        }
      }],
      dryRun: true
    }
  });
}

async function checkCreateAssociationSource() {
  const payloadPath = path.join(os.tmpdir(), `runpane-association-${process.pid}.json`);
  const previousSession = process.env.PANE_ORCHESTRATION_SESSION_ID;
  fs.writeFileSync(payloadPath, JSON.stringify({
    repo: 'active',
    panes: [{ name: 'child', tool: { command: 'echo ready' } }],
    associateSession: 'explicit-session',
  }));
  try {
    const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
    const { buildPaneCreateRequest } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
    const request = async (...flags) => buildPaneCreateRequest(parseRunpaneArgs(['panes', 'create', '--from-json', payloadPath, ...flags]));
    delete process.env.PANE_ORCHESTRATION_SESSION_ID;
    assert.strictEqual((await request()).associateSession, 'explicit-session');
    process.env.PANE_ORCHESTRATION_SESSION_ID = 'current-session';
    assert.strictEqual((await request()).associateSession, 'current-session');
    const optedOut = await request('--no-associate');
    assert.strictEqual(optedOut.associateSession, undefined);
    assert.strictEqual(optedOut.noAssociate, true, '--no-associate also stops the app joining the caller\'s Session');
  } finally {
    if (previousSession === undefined) delete process.env.PANE_ORCHESTRATION_SESSION_ID;
    else process.env.PANE_ORCHESTRATION_SESSION_ID = previousSession;
    fs.rmSync(payloadPath, { force: true });
  }

  runPythonSnippet(`
import json
import os
import tempfile
from runpane.cli import parse_args
from runpane.local_control import build_pane_adopt_request, build_pane_create_request

with tempfile.NamedTemporaryFile(delete=False, mode="w", encoding="utf-8") as handle:
    json.dump({"repo": "active", "panes": [{"name": "child", "tool": {"command": "echo ready"}}], "associateSession": "explicit-session"}, handle)
try:
    args = ["panes", "create", "--from-json", handle.name]
    os.environ.pop("PANE_ORCHESTRATION_SESSION_ID", None)
    assert build_pane_create_request(parse_args(args))["associateSession"] == "explicit-session"
    os.environ["PANE_ORCHESTRATION_SESSION_ID"] = "current-session"
    assert build_pane_create_request(parse_args(args))["associateSession"] == "current-session"
    opted_out = build_pane_create_request(parse_args(args + ["--no-associate"]))
    assert "associateSession" not in opted_out and opted_out["noAssociate"] is True
    adopted = build_pane_adopt_request(parse_args(["panes", "adopt", "--from-json", handle.name, "--no-associate"]))
    assert "associateSession" not in adopted and adopted["noAssociate"] is True
    assert build_pane_adopt_request(parse_args(["panes", "adopt", "--from-json", handle.name]))["associateSession"] == "current-session"
finally:
    os.unlink(handle.name)
`);
}

async function checkPaneCreateBlockedReadiness() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runPanesCreate } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const stdout = [];
  daemonClient.invokeDaemon = async () => ({
    ok: false,
    repo: { id: 1, name: 'repo', path: '/repo', active: true, environment: 'macos', sessionCount: 1 },
    items: [{
      ok: false,
      index: 0,
      name: 'trust',
      pinned: true,
      sessionId: 'session-1',
      panelId: 'panel-1',
      readiness: {
        ok: false,
        condition: 'ready',
        matched: false,
        timedOut: false,
        elapsedMs: 5,
        state: { initialized: true, isCliPanel: true, isCliReady: true, agentType: 'claude' },
        blocked: { kind: 'agent-prompt', message: 'The terminal is waiting at an interactive prompt.' },
      },
    }],
  });
  console.log = (line) => stdout.push(String(line));
  try {
    await runPanesCreate(parseRunpaneArgs([
      'panes', 'create', '--repo', 'active', '--name', 'trust', '--agent', 'claude', '--wait-ready', '--yes'
    ]));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }
  assert.ok(stdout.some(line => line.includes('Ready: blocked')), stdout.join('\n'));
}

async function checkPanelResumeCommandExitedReadiness() {
  const exitedReadiness = {
    ok: false,
    condition: 'ready',
    matched: false,
    timedOut: false,
    elapsedMs: 40,
    state: { initialized: true, isCliPanel: true, running: false, agentType: 'claude' },
    reason: { code: 'command-exited', message: 'The command exited with code 127 before it became ready: claude: command not found' },
  };
  const single = {
    ok: false,
    panelId: 'panel-1',
    paneId: 'session-1',
    action: 'resumed',
    message: 'Relaunched claude.',
    panel: { id: 'panel-1', panelId: 'panel-1', paneId: 'session-1', type: 'terminal', title: 'Claude', active: true },
    readiness: exitedReadiness,
    nextCommand: 'runpane panels screen --panel panel-1',
  };
  const many = {
    ok: false,
    scope: { kind: 'all-stopped' },
    resumed: 1,
    alreadyRunning: 0,
    failed: 0,
    notReady: 1,
    concurrency: 4,
    items: [{ ok: false, panelId: 'panel-1', paneId: 'session-1', paneName: 'worker', action: 'resumed', readiness: exitedReadiness }],
  };
  const expectedSingle = ['Ready: command exited after 40ms', `Why: ${exitedReadiness.reason.message}`];
  const expectedMany = `FAIL worker panel panel-1: command exited: ${exitedReadiness.reason.message}`;

  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runPanelsResume } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const stdout = [];
  daemonClient.invokeDaemon = async (channel) => channel === 'runpane:panels:resume-many' ? many : single;
  console.log = (line) => stdout.push(String(line));
  try {
    await runPanelsResume(parseRunpaneArgs(['panels', 'resume', '--panel', 'panel-1', '--wait-ready', '--yes']));
    await runPanelsResume(parseRunpaneArgs(['panels', 'resume', '--all-stopped', '--wait-ready', '--yes']));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  const pythonStdout = runPythonSnippet(`
import contextlib
import io
import json
import sys
import runpane.local_control as local_control
from runpane.cli import parse_args

results = json.load(sys.stdin)
local_control.invoke_daemon = lambda channel, args, **kwargs: results[channel]
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    local_control.run_panels_resume(parse_args(["panels", "resume", "--panel", "panel-1", "--wait-ready", "--yes"]))
    local_control.run_panels_resume(parse_args(["panels", "resume", "--all-stopped", "--wait-ready", "--yes"]))
print(json.dumps(stdout.getvalue().splitlines()))
`, JSON.stringify({ 'runpane:panels:resume': single, 'runpane:panels:resume-many': many }));

  for (const [runtime, lines] of [['npm', stdout], ['pip', JSON.parse(pythonStdout)]]) {
    const text = lines.join('\n');
    for (const line of expectedSingle) {
      assert.ok(lines.includes(line), `${runtime} resume output is missing "${line}":\n${text}`);
    }
    assert.ok(!lines.some(line => line.startsWith('Ready: blocked')), `${runtime} resume calls an exited command blocked:\n${text}`);
    assert.ok(lines.includes(expectedMany), `${runtime} bulk resume output is missing "${expectedMany}":\n${text}`);
  }
}

/** D-209: --force reaches the daemon from both CLIs, and both say the close was forced. */
async function checkPanelCloseForceParity() {
  const result = { ok: true, generation: 41, paneId: 'session-1', panelId: 'panel-1', type: 'terminal', title: 'Claude Code', closed: true, forced: true };
  assertMatchesJsonSchema(result, contract.jsonSchemas.panelCloseResult, 'panels close result');
  const expected = 'Closed panel panel-1 (Claude Code) with --force.';

  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runPanelsClose } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const calls = [];
  const stdout = [];
  daemonClient.invokeDaemon = async (channel, args) => { calls.push({ channel, request: args[0] }); return result; };
  console.log = (line) => stdout.push(String(line));
  try {
    await runPanelsClose(parseRunpaneArgs(['panels', 'close', '--panel', 'panel-1', '--force', '--yes']));
    await runPanelsClose(parseRunpaneArgs(['panels', 'close', '--panel', 'panel-1', '--force', '--yes', '--json']));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }
  assert.deepStrictEqual(calls, [
    { channel: 'runpane:panels:close', request: { panelId: 'panel-1', force: true } },
    { channel: 'runpane:panels:close', request: { panelId: 'panel-1', force: true } },
  ]);
  assert.deepStrictEqual(stdout[0], expected);
  assert.deepStrictEqual(JSON.parse(stdout[1]), result);

  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import sys
import runpane.local_control as local_control
from runpane.cli import parse_args

result = json.load(sys.stdin)
calls = []
def invoke(channel, args, **kwargs):
    calls.append({"channel": channel, "request": args[0]})
    return result
local_control.invoke_daemon = invoke
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    local_control.run_panels_close(parse_args(["panels", "close", "--panel", "panel-1", "--force", "--yes"]))
print(json.dumps({"calls": calls, "stdout": stdout.getvalue().splitlines()}))
`, JSON.stringify(result)));
  assert.deepStrictEqual(python.calls, [calls[0]]);
  assert.deepStrictEqual(python.stdout, [expected]);
}

async function checkPanePinParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runPanesCreate, runPanesPin } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const calls = [];
  const stdout = [];

  daemonClient.invokeDaemon = async (channel, args) => {
    calls.push({ channel, request: args[0] });
    if (channel === 'runpane:panes:create') {
      return { ok: true, repo: {}, items: [] };
    }
    return { ok: true, paneId: args[0].paneId, pinned: args[0].pinned };
  };
  console.log = (line) => stdout.push(String(line));

  try {
    await runPanesPin(parseRunpaneArgs(['panes', 'pin', '--pane', 'session-1', '--yes', '--json']), true);
    await runPanesPin(parseRunpaneArgs(['panes', 'unpin', '--pane', 'session-1', '--yes', '--json']), false);
    await runPanesPin(parseRunpaneArgs(['panes', 'pin', '--pane', 'session-1', '--dry-run', '--json']), true);
    await runPanesPin(parseRunpaneArgs(['panes', 'unpin', '--pane', 'session-1', '--dry-run', '--json']), false);
    await assert.rejects(
      runPanesPin(parseRunpaneArgs(['panes', 'pin', '--pane', 'session-1']), true),
      /Rerun with --yes in non-interactive shells/,
    );
    await runPanesCreate(parseRunpaneArgs([
      'panes', 'create', '--repo', 'active', '--name', 'pinned-pane', '--agent', 'codex',
      '--pinned', '--dry-run', '--yes', '--json'
    ]));
    await runPanesCreate(parseRunpaneArgs([
      'panes', 'create', '--repo', 'active', '--name', 'default-pane', '--agent', 'codex',
      '--dry-run', '--yes', '--json'
    ]));
    await runPanesCreate(parseRunpaneArgs([
      'panes', 'create', '--repo', 'active', '--name', 'unpinned-pane', '--agent', 'codex',
      '--no-pinned', '--dry-run', '--yes', '--json'
    ]));
    await assert.rejects(
      runPanesCreate(parseRunpaneArgs([
        'panes', 'create', '--repo', 'active', '--name', 'conflicted-pane', '--agent', 'codex',
        '--pinned', '--no-pinned', '--dry-run', '--yes', '--json'
      ])),
      /Use either --pinned or --no-pinned, not both/,
    );
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  assert.deepStrictEqual(calls.slice(0, 2), [{
    channel: 'runpane:panes:pin',
    request: { paneId: 'session-1', pinned: true }
  }, {
    channel: 'runpane:panes:pin',
    request: { paneId: 'session-1', pinned: false }
  }]);
  assert.deepStrictEqual(calls.slice(2, 4), [{
    channel: 'runpane:panes:pin',
    request: { paneId: 'session-1', pinned: true, dryRun: true }
  }, {
    channel: 'runpane:panes:pin',
    request: { paneId: 'session-1', pinned: false, dryRun: true }
  }]);
  assert.strictEqual(calls[4].channel, 'runpane:panes:create');
  assert.strictEqual(calls[4].request.panes[0].pinned, true);
  assert.strictEqual(calls[5].request.panes[0].pinned, true);
  assert.strictEqual(calls[6].request.panes[0].pinned, false);
  assert.deepStrictEqual(stdout.slice(0, 4).map(line => JSON.parse(line)), [{
    ok: true,
    paneId: 'session-1',
    pinned: true
  }, {
    ok: true,
    paneId: 'session-1',
    pinned: false
  }, {
    ok: true,
    paneId: 'session-1',
    pinned: true
  }, {
    ok: true,
    paneId: 'session-1',
    pinned: false
  }]);

  const pythonOutput = runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

calls = []
def fake_invoke(channel, args, **kwargs):
    calls.append({"channel": channel, "request": args[0]})
    if channel == "runpane:panes:create":
        return {"ok": True, "repo": {}, "items": []}
    return {"ok": True, "paneId": args[0]["paneId"], "pinned": args[0]["pinned"]}

local_control.invoke_daemon = fake_invoke
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    local_control.run_panes_pin(parse_args(["panes", "pin", "--pane", "session-1", "--yes", "--json"]), True)
    local_control.run_panes_pin(parse_args(["panes", "unpin", "--pane", "session-1", "--yes", "--json"]), False)
    local_control.run_panes_pin(parse_args(["panes", "pin", "--pane", "session-1", "--dry-run", "--json"]), True)
    local_control.run_panes_pin(parse_args(["panes", "unpin", "--pane", "session-1", "--dry-run", "--json"]), False)
    local_control.run_panes_create(parse_args([
        "panes", "create", "--repo", "active", "--name", "pinned-pane", "--agent", "codex",
        "--pinned", "--dry-run", "--yes", "--json"
    ]))
    local_control.run_panes_create(parse_args([
        "panes", "create", "--repo", "active", "--name", "default-pane", "--agent", "codex",
        "--dry-run", "--yes", "--json"
    ]))
    local_control.run_panes_create(parse_args([
        "panes", "create", "--repo", "active", "--name", "unpinned-pane", "--agent", "codex",
        "--no-pinned", "--dry-run", "--yes", "--json"
    ]))

pin_conflict_refused = False
try:
    local_control.run_panes_create(parse_args([
        "panes", "create", "--repo", "active", "--name", "conflicted-pane", "--agent", "codex",
        "--pinned", "--no-pinned", "--dry-run", "--yes", "--json"
    ]))
except ValueError as error:
    pin_conflict_refused = "Use either --pinned or --no-pinned, not both." in str(error)

refused = False
try:
    local_control.run_panes_pin(parse_args(["panes", "pin", "--pane", "session-1"]), True)
except ValueError as error:
    refused = "Rerun with --yes in non-interactive shells" in str(error)

print(json.dumps({"calls": calls, "stdout": stdout.getvalue().splitlines(), "refused": refused, "pinConflictRefused": pin_conflict_refused}))
`);
  const python = JSON.parse(pythonOutput);
  assert.deepStrictEqual(python.calls, JSON.parse(JSON.stringify(calls)));
  const pythonJsonResults = JSON.parse(`[${python.stdout.join('\n').replace(/}\n{/g, '},{')}]`);
  assert.deepStrictEqual(
    pythonJsonResults.slice(0, 4),
    stdout.slice(0, 4).map(line => JSON.parse(line)),
  );
  assert.strictEqual(python.refused, true);
  assert.strictEqual(python.pinConflictRefused, true);
}

async function checkWrapperAgentParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runPanesCreate, runPanelsCreate, runPanelsList, runPanesAdopt } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const calls = [];
  const stdout = [];
  const panelList = {
    ok: true,
    paneId: 'session-1',
    panels: [{
      id: 'panel-1', panelId: 'panel-1', paneId: 'session-1', type: 'terminal', title: 'Claude Code', active: true,
      initialized: true, agentType: 'claude', agentDetection: 'process', launchCommand: 'agent-farm run free-range', isCliPanel: true,
      resumeId: 'farm-launch-1', resumeSource: 'agent-farm',
    }],
  };
  daemonClient.invokeDaemon = async (channel, args) => {
    calls.push({ channel, request: args[0] });
    if (channel === 'runpane:panels:list') return panelList;
    if (channel === 'runpane:panels:create') return { ok: true, paneId: 'session-1', panelId: 'panel-2', title: 'Claude Code', active: false, focused: false };
    return { ok: true, repo: { id: 1, name: 'repo', path: '/repo', active: true, sessionCount: 1 }, items: [] };
  };
  console.log = (line) => stdout.push(String(line));
  try {
    await runPanesCreate(parseRunpaneArgs([
      'panes', 'create', '--repo', 'active', '--name', 'farm', '--tool-command', 'agent-farm run free-range',
      '--agent', 'claude', '--dry-run', '--yes', '--json'
    ]));
    await runPanelsCreate(parseRunpaneArgs([
      'panels', 'create', '--pane', 'session-1', '--tool-command', 'agent-farm run free-range', '--agent', 'claude', '--yes', '--json'
    ]));
    await runPanelsList(parseRunpaneArgs(['panels', 'list', '--pane', 'session-1', '--json']));
    await runPanelsList(parseRunpaneArgs(['panels', 'list', '--pane', 'session-1']));
    await runPanesAdopt(parseRunpaneArgs([
      'panes', 'adopt', '--repo', 'active', '--path', '/repo/wt', '--name', 'farm', '--tool-command', 'agent-farm run free-range',
      '--agent', 'claude', '--launch', '--dry-run', '--yes', '--json'
    ]));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  const wrappedTool = { command: 'agent-farm run free-range', agentType: 'claude' };
  const wireCalls = JSON.parse(JSON.stringify(calls));
  assert.deepStrictEqual(wireCalls[0].request.panes[0].tool, wrappedTool);
  assert.deepStrictEqual(wireCalls[1].request.tool, wrappedTool);
  assert.deepStrictEqual(JSON.parse(stdout[2]).panels[0], panelList.panels[0]);
  assert.ok(stdout.includes('* panel-1\tterminal\tClaude Code initialized claude (process) resume farm-launch-1'), stdout.join('\n'));
  assert.deepStrictEqual(wireCalls[4].request.panes[0].tool, wrappedTool);

  const pythonOutput = runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

panel_list = json.loads(${JSON.stringify(JSON.stringify(panelList))})
calls = []
def fake_invoke(channel, args, **kwargs):
    calls.append({"channel": channel, "request": args[0]})
    if channel == "runpane:panels:list":
        return panel_list
    if channel == "runpane:panels:create":
        return {"ok": True, "paneId": "session-1", "panelId": "panel-2", "title": "Claude Code", "active": False, "focused": False}
    return {"ok": True, "repo": {"id": 1, "name": "repo", "path": "/repo", "active": True, "sessionCount": 1}, "items": []}

local_control.invoke_daemon = fake_invoke
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    local_control.run_panes_create(parse_args([
        "panes", "create", "--repo", "active", "--name", "farm", "--tool-command", "agent-farm run free-range",
        "--agent", "claude", "--dry-run", "--yes", "--json"
    ]))
    local_control.run_panels_create(parse_args([
        "panels", "create", "--pane", "session-1", "--tool-command", "agent-farm run free-range", "--agent", "claude", "--yes", "--json"
    ]))
    local_control.run_panels_list(parse_args(["panels", "list", "--pane", "session-1"]))

print(json.dumps({"calls": calls, "stdout": stdout.getvalue().splitlines()}))
`);
  const python = JSON.parse(pythonOutput);
  assert.deepStrictEqual(python.calls[0].request.panes[0].tool, wrappedTool);
  assert.deepStrictEqual(python.calls[1].request.tool, wrappedTool);
  assert.ok(python.stdout.includes('* panel-1\tterminal\tClaude Code initialized claude (process) resume farm-launch-1'), python.stdout.join('\n'));
}

async function checkFilePointerParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { buildPanelInputRequest, runPanesAdopt, runPanesCreate, runPanelsSubmit } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const { runAgentsSend } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'agentTasks.js'));
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const adoptPromptFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-adopt-prompt-')), 'brief.md');
  fs.writeFileSync(adoptPromptFile, 'Step one\nStep two\n');
  const promptFile = '/home/me/.pane/prompts/session-1/2026-09-27T18-00-00-000Z-abc123.md';
  const warnings = [{ code: 'leading-bang-runs-shell', message: 'The text starts with `!`.' }];
  const submitResult = {
    ok: true, panelId: 'panel-1', paneId: 'session-1', inputBytes: 90, enter: 'cr', sequenceName: 'enter-cr',
    verifiedSubmitted: true, verification: 'observed', sentAt: '2026-09-27T18:00:00.000Z', promptFile, warnings,
  };
  const createResult = {
    ok: true,
    repo: { id: 1, name: 'repo', path: '/repo', active: true, sessionCount: 1 },
    items: [{ ok: true, index: 0, name: 'long', pinned: true, sessionId: 'session-1', panelId: 'panel-1', promptFile, warnings }],
  };
  const screenResult = {
    ok: true, panelId: 'panel-1', paneId: 'session-1', source: 'scrollback', limit: 1, returnedLineCount: 0, hasMore: false,
    text: '', state: { initialized: true }, composer: { isPresent: true, hasUndeliveredText: false },
  };
  const calls = [];
  const stdout = [];
  daemonClient.invokeDaemon = async (channel, args) => {
    calls.push({ channel, request: args[0] });
    if (channel === 'runpane:panels:submit') return submitResult;
    if (channel === 'runpane:panels:screen') return screenResult;
    return createResult;
  };
  console.log = (line) => stdout.push(String(line));
  try {
    await runPanelsSubmit(parseRunpaneArgs([
      'panels', 'submit', '--panel', 'panel-1', '--text', 'Line one\nLine two', '--as-file-pointer', '--yes', '--json',
    ]));
    await runPanesCreate(parseRunpaneArgs([
      'panes', 'create', '--repo', 'active', '--name', 'long', '--agent', 'claude', '--prompt', 'Line one\nLine two',
      '--as-file-pointer', '--dry-run', '--yes', '--json',
    ]));
    await runAgentsSend(parseRunpaneArgs([
      'agents', 'send', '--panel', 'panel-1', '--text', 'Line one', '--as-file-pointer', '--yes', '--json',
    ]));
    await runPanelsSubmit(parseRunpaneArgs([
      'panels', 'submit', '--panel', 'panel-1', '--text', '!ls', '--yes',
    ]));
    // A wrapped adopt takes the same prompt flags as create (the Python wrapper has no panes adopt).
    await runPanesAdopt(parseRunpaneArgs([
      'panes', 'adopt', '--repo', 'active', '--path', '/tmp/farm-worktree', '--name', 'farm',
      '--tool-command', 'agent-farm run free-range', '--agent', 'claude', '--launch', '--prompt-file', adoptPromptFile,
      '--as-file-pointer', '--wait-ready', '--yes', '--json',
    ]));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  const wireCalls = JSON.parse(JSON.stringify(calls));
  const adoptCall = wireCalls.find(call => call.channel === 'runpane:panes:adopt');
  assert.deepStrictEqual(adoptCall.request.panes[0].tool, {
    command: 'agent-farm run free-range',
    agentType: 'claude',
    initialInput: 'Step one\nStep two\n',
    initialInputAsFilePointer: true,
  });
  assert.strictEqual(adoptCall.request.panes[0].launch, true);
  assert.strictEqual(adoptCall.request.waitReady, true);
  const submitCalls = wireCalls.filter(call => call.channel === 'runpane:panels:submit');
  assert.match(submitCalls[0].request.operationId, /^[0-9a-f-]{36}$/);
  assert.notStrictEqual(submitCalls[0].request.operationId, submitCalls[1].request.operationId);
  const { operationId: _npmOperationId, ...npmSubmit } = submitCalls[0].request;
  assert.deepStrictEqual(npmSubmit, { panelId: 'panel-1', input: 'Line one\nLine two', asFilePointer: true });
  assert.strictEqual(submitCalls[2].request.asFilePointer, undefined);
  const createCall = wireCalls.find(call => call.channel === 'runpane:panes:create');
  assert.deepStrictEqual(createCall.request.panes[0].tool, { agent: 'claude', initialInput: 'Line one\nLine two', initialInputAsFilePointer: true });
  const printed = stdout.filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.strictEqual(printed[0].promptFile, promptFile);
  assert.deepStrictEqual(printed[0].warnings, warnings);
  assert.strictEqual(printed[1].items[0].promptFile, promptFile);
  assert.deepStrictEqual(printed[1].items[0].warnings, warnings);
  assert.strictEqual(printed[2].promptFile, promptFile);
  assert.ok(stdout.includes(`Prompt file: ${promptFile}`), stdout.join('\n'));
  assert.ok(stdout.includes('Warning (leading-bang-runs-shell): The text starts with `!`.'), stdout.join('\n'));
  assert.throws(
    () => buildPanelInputRequest(parseRunpaneArgs(['panels', 'input', '--panel', 'panel-1', '--text', 'x', '--as-file-pointer', '--yes']), 'input'),
    /--as-file-pointer is for panels submit/,
  );

  const pythonOutput = runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

submit_result = json.loads(${JSON.stringify(JSON.stringify(submitResult))})
create_result = json.loads(${JSON.stringify(JSON.stringify(createResult))})
calls = []
def fake_invoke(channel, args, **kwargs):
    calls.append({"channel": channel, "request": args[0]})
    return submit_result if channel == "runpane:panels:submit" else create_result

local_control.invoke_daemon = fake_invoke
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    local_control.run_panels_submit(parse_args([
        "panels", "submit", "--panel", "panel-1", "--text", "Line one\\nLine two", "--as-file-pointer", "--yes"
    ]))
    local_control.run_panes_create(parse_args([
        "panes", "create", "--repo", "active", "--name", "long", "--agent", "claude", "--prompt", "Line one\\nLine two",
        "--as-file-pointer", "--dry-run", "--yes", "--json"
    ]))
refused = False
try:
    local_control.build_tool_spec(parse_args(["panes", "create", "--repo", "active", "--name", "x", "--agent", "claude", "--as-file-pointer"]))
except ValueError as error:
    refused = "--as-file-pointer needs a prompt" in str(error)

print(json.dumps({"calls": calls, "stdout": stdout.getvalue().splitlines(), "refused": refused}))
`);
  const python = JSON.parse(pythonOutput);
  assert.match(python.calls[0].request.operationId, /^[0-9a-f-]{36}$/);
  const { operationId: _pythonOperationId, ...pythonSubmit } = python.calls[0].request;
  assert.deepStrictEqual(pythonSubmit, { panelId: 'panel-1', input: 'Line one\nLine two', asFilePointer: true });
  assert.deepStrictEqual(python.calls[1].request.panes[0].tool, { agent: 'claude', initialInput: 'Line one\nLine two', initialInputAsFilePointer: true });
  assert.ok(python.stdout.includes(`Prompt file: ${promptFile}`), python.stdout.join('\n'));
  assert.ok(python.stdout.includes('Warning (leading-bang-runs-shell): The text starts with `!`.'), python.stdout.join('\n'));
  assert.strictEqual(python.refused, true);
}

/** T-104: --for-person rides on the submit request in both CLIs; --await-reply stays in the CLI (it waits after the submit) and adds nothing to the request. */
function checkAwaitReplyRequestParity() {
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { buildPanelInputRequest } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const samples = [
    ['panels', 'submit', '--panel', 'panel-1', '--text', 'Ship Friday?', '--await-reply', '--timeout', '30m', '--yes'],
    ['panels', 'submit', '--panel', 'panel-1', '--text', '[From the person, via Autopilot] Ship it', '--source', 'agent', '--for-person', '--yes'],
    ['panels', 'submit', '--panel', 'panel-1', '--text', 'Plain', '--yes'],
  ];
  const node = samples.map((args) => JSON.parse(JSON.stringify(buildPanelInputRequest(parseRunpaneArgs(args), 'submit'))));
  assert.ok(!('awaitReply' in node[0]));
  assert.strictEqual(node[1].personWords, true);
  assert.ok(!('awaitReply' in node[2]) && !('personWords' in node[2]));
  const python = JSON.parse(runPythonSnippet(`
import json
import runpane.local_control as local_control
from runpane.cli import parse_args
print(json.dumps([local_control.build_panel_input_request(parse_args(args), "submit") for args in ${JSON.stringify(samples)}]))
`));
  assert.deepStrictEqual(python, node);
}

function checkAttachParity() {
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { buildPanelInputRequest, buildPanelCreateRequest } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-attach-')));
  const mockup = path.join(directory, 'mockup.png');
  const plan = path.join(directory, 'plan.html');
  fs.writeFileSync(mockup, 'png');
  fs.writeFileSync(plan, '<p>plan</p>');
  const submitArgs = ['panels', 'submit', '--panel', 'panel-1', '--text', 'Build it', '--as-file-pointer', '--attach', 'mockup.png', '--attach', plan, '--yes'];
  const originalCwd = process.cwd();
  process.chdir(directory);
  try {
    assert.deepStrictEqual(JSON.parse(JSON.stringify(buildPanelInputRequest(parseRunpaneArgs(submitArgs), 'submit'))), {
      panelId: 'panel-1', input: 'Build it', asFilePointer: true, attachments: [mockup, plan],
    });
    assert.throws(
      () => buildPanelInputRequest(parseRunpaneArgs(['panels', 'submit', '--panel', 'panel-1', '--text', 'x', '--attach', plan, '--yes']), 'submit'),
      /--attach needs --as-file-pointer/,
    );
    assert.throws(
      () => buildPanelInputRequest(parseRunpaneArgs(['panels', 'submit', '--panel', 'panel-1', '--text', 'x', '--as-file-pointer', '--attach', 'missing.png', '--yes']), 'submit'),
      /--attach missing\.png: no such file/,
    );
  } finally {
    process.chdir(originalCwd);
  }
  return buildPanelCreateRequest(parseRunpaneArgs([
    'panels', 'create', '--pane', 'pane-1', '--agent', 'claude', '--prompt', 'Build it', '--as-file-pointer', '--attach', mockup, '--yes',
  ])).then((request) => {
    assert.deepStrictEqual(JSON.parse(JSON.stringify(request.tool)), { agent: 'claude', initialInput: 'Build it', initialInputAsFilePointer: true, initialInputAttachments: [mockup] });
    const python = JSON.parse(runPythonSnippet(`
import json, os
import runpane.local_control as local_control
from runpane.cli import parse_args

os.chdir(${JSON.stringify(directory)})
submit = local_control.build_panel_input_request(parse_args(${JSON.stringify(submitArgs)}), "submit")
tool = local_control.build_tool_spec(parse_args([
    "panels", "create", "--pane", "pane-1", "--agent", "claude", "--prompt", "Build it", "--as-file-pointer", "--attach", ${JSON.stringify(mockup)}, "--yes"
]), "panels create")
refused = []
for args in (["panels", "submit", "--panel", "panel-1", "--text", "x", "--attach", "plan.html", "--yes"],
             ["panels", "submit", "--panel", "panel-1", "--text", "x", "--as-file-pointer", "--attach", "missing.png", "--yes"]):
    try:
        local_control.build_panel_input_request(parse_args(args), "submit")
    except ValueError as error:
        refused.append(str(error))
print(json.dumps({"submit": submit, "tool": tool, "refused": refused}))
`));
    assert.deepStrictEqual(python.submit, { panelId: 'panel-1', input: 'Build it', asFilePointer: true, attachments: [mockup, plan] });
    assert.deepStrictEqual(python.tool, JSON.parse(JSON.stringify(request.tool)));
    assert.match(python.refused[0], /--attach needs --as-file-pointer/);
    assert.match(python.refused[1], /--attach missing\.png: no such file/);
  });
}

/** `panels create --chat` and `--agent-farm`: npm and Python send the same chat tab request and refuse the same mistakes. */
async function checkChatTabCreateParity() {
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { buildPanelCreateRequest } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const cases = [
    ['panels', 'create', '--pane', 'pane-1', '--chat', '--agent', 'codex', '--initial-input', 'Fix it', '--yes'],
    ['panels', 'create', '--pane', 'pane-1', '--agent-farm', 'greenfield/implementer:opus', '--arg', 'docs=grain', '--arg', 'task=a=b', '--title', 'Implementer', '--source', 'agent', '--yes'],
    ['panels', 'create', '--pane', 'pane-1', '--agent', 'opencode', '--chat', '--yes'],
    // T-83 P3: a linked agent, with its parent's token.
    ['panels', 'create', '--pane', 'pane-1', '--agent-farm', 'greenfield/planner', '--parent', 'greenfield/orchestrator:claude@af-1', '--yes'],
    // #1828: the composer's settings, set before the first prompt.
    ['panels', 'create', '--pane', 'pane-1', '--chat', '--agent', 'goose', '--full-access', '--initial-input', 'Fix it', '--yes'],
    ['panels', 'create', '--pane', 'pane-1', '--chat', '--agent', 'claude', '--mode', 'plan', '--model', 'Opus 5.5', '--effort', 'high', '--yes'],
  ];
  const npm = [];
  for (const args of cases) npm.push(JSON.parse(JSON.stringify(await buildPanelCreateRequest(parseRunpaneArgs(args)))));
  assert.deepStrictEqual(npm[0], { paneId: 'pane-1', type: 'chat', chat: { agent: 'codex', initialInput: 'Fix it' } });
  assert.deepStrictEqual(npm[1], { paneId: 'pane-1', type: 'chat', chat: { profile: 'greenfield/implementer:opus', args: { docs: 'grain', task: 'a=b' }, title: 'Implementer' }, noFocus: true, source: 'agent' });
  // With --chat any agent id goes to the host, which refuses one it cannot run; without --chat --agent names a terminal agent.
  assert.deepStrictEqual(npm[2], { paneId: 'pane-1', type: 'chat', chat: { agent: 'opencode' } });
  assert.deepStrictEqual(npm[3], { paneId: 'pane-1', type: 'chat', chat: { profile: 'greenfield/planner', parent: 'greenfield/orchestrator:claude@af-1' } });
  assert.deepStrictEqual(npm[4], { paneId: 'pane-1', type: 'chat', chat: { agent: 'goose', initialInput: 'Fix it', fullAccess: true } });
  assert.deepStrictEqual(npm[5], { paneId: 'pane-1', type: 'chat', chat: { agent: 'claude', mode: 'plan', model: 'Opus 5.5', effort: 'high' } });
  // A terminal tab would drop them, so they are refused without --chat.
  await assert.rejects(buildPanelCreateRequest(parseRunpaneArgs(['panels', 'create', '--pane', 'p', '--agent', 'claude', '--full-access', '--yes'])), (error) => error.code === 'ERR_RUNPANE_CHAT_SETTINGS_NEED_CHAT' && /--full-access sets a chat tab's composer setting, so it needs --chat/.test(error.message));
  await assert.rejects(buildPanelCreateRequest(parseRunpaneArgs(['panels', 'create', '--pane', 'p', '--agent', 'claude', '--mode', 'plan', '--model', 'opus', '--yes'])), /--mode, --model set a chat tab's composer settings, so they need --chat/);
  await assert.rejects(buildPanelCreateRequest(parseRunpaneArgs(['panels', 'create', '--pane', 'p', '--agent', 'claude', '--parent', 'x/y@1', '--yes'])), /--parent is the Agent Farm parent token/);
  assert.throws(() => parseRunpaneArgs(['panels', 'create', '--pane', 'p', '--agent', 'goose', '--yes']), /Invalid --agent "goose"/);
  assert.throws(() => parseRunpaneArgs(['panels', 'create', '--pane', 'p', '--chat', '--agent', 'Not An Id', '--yes']), /Invalid --agent "Not An Id"/);
  await assert.rejects(buildPanelCreateRequest(parseRunpaneArgs(['panels', 'create', '--pane', 'p', '--chat', '--yes'])), /--chat needs --agent <id> or --agent-farm <profile>/);
  await assert.rejects(buildPanelCreateRequest(parseRunpaneArgs(['panels', 'create', '--pane', 'p', '--agent', 'claude', '--arg', 'a=b', '--yes'])), /--arg is a launch argument for --agent-farm/);
  const python = JSON.parse(runPythonSnippet(`
import json
import runpane.local_control as local_control
from runpane.cli import parse_args
built = [local_control.build_panel_create_request(parse_args(args)) for args in ${JSON.stringify(cases)}]
refused = []
for args in (["panels", "create", "--pane", "p", "--chat", "--yes"], ["panels", "create", "--pane", "p", "--agent", "claude", "--arg", "a=b", "--yes"], ["panels", "create", "--pane", "p", "--agent", "goose", "--yes"], ["panels", "create", "--pane", "p", "--agent", "claude", "--full-access", "--yes"], ["panels", "create", "--pane", "p", "--agent", "claude", "--mode", "plan", "--model", "opus", "--yes"]):
    try:
        local_control.build_panel_create_request(parse_args(args))
    except (ValueError, local_control.RunpaneError) as error:
        refused.append(str(error))
# A Pane from before the flags lists no chat-settings feature: refused before the create is sent.
called = []
def old_host(channel, *args, **kwargs):
    called.append(channel)
    return {"ok": True, "app": {"version": "2.9.0"}, "daemon": {"channels": ["runpane:panels:create"], "features": ["resume-on-create"]}}
local_control.invoke_daemon = old_host
try:
    local_control.run_panels_create(parse_args(${JSON.stringify(cases[4])}))
    old = None
except local_control.RunpaneError as error:
    old = {"code": error.code, "message": str(error), "next": error.next, "called": called}
# A new Pane opens a terminal agent, so panes create refuses the flags before anything is created.
panes = []
for args in (["panes", "create", "--repo", "active", "--name", "w", "--agent", "claude", "--full-access", "--yes"], ["panes", "create", "--repo", "active", "--name", "w", "--agent", "claude", "--mode", "plan", "--effort", "high", "--yes"]):
    try:
        local_control.build_pane_create_request(parse_args(args))
    except local_control.RunpaneError as error:
        panes.append({"code": error.code, "message": str(error), "next": error.next})
print(json.dumps({"built": built, "refused": refused, "old": old, "panes": panes}))
`));
  assert.match(python.refused[3], /--full-access sets a chat tab's composer setting, so it needs --chat/);
  assert.match(python.refused[4], /--mode, --model set a chat tab's composer settings, so they need --chat/);

  // The result says what was applied; a Pane from before the flags is refused before the create, never a silent default.
  const result = { ok: true, paneId: 'pane-1', panelId: 'panel-9', title: 'Goose', active: false, focused: false, tool: { title: 'Goose', command: 'goose (chat)' } };
  const applied = { requested: true, applied: true };
  assertMatchesJsonSchema({ ...result, fullAccess: applied, chat: { fullAccess: applied, mode: 'default', model: 'fast' } }, contract.jsonSchemas.panelCreateResult, 'chat create result with full access');
  assertMatchesJsonSchema({ ...result, ok: false, fullAccess: { requested: true, applied: false }, chat: { fullAccess: { requested: true, applied: false }, reason: 'The chat tab stopped while starting.' } }, contract.jsonSchemas.panelCreateResult, 'chat create result with full access not applied');
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { runPanelsCreate } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const printed = [];
  console.log = (line) => printed.push(line);
  try {
    const { runAgentsStart } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'agentTasks.js'));
    const { buildPaneCreateRequest } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
    const doctor = (features) => ({ ok: true, app: { version: '2.9.0' }, daemon: { channels: ['runpane:panels:create'], features } });
    let called = [];
    let sent;
    const host = (features, created) => async (channel, args) => {
      called.push(channel);
      if (channel === 'runpane:doctor') return doctor(features);
      sent = args[0];
      return created;
    };
    // S1: an older Pane (no chat-settings feature, or no feature list at all) never receives the create.
    const oldHost = { code: 'ERR_RUNPANE_CHAT_SETTINGS_UNSUPPORTED', message: /Pane 2\.9\.0 is older than --full-access.*and send it the first prompt\. No tab was created and nothing was sent\./, next: /runpane update/ };
    const refusedByOldHost = (error) => error.code === oldHost.code && oldHost.message.test(error.message) && oldHost.next.test(error.next);
    for (const features of [['resume-on-create'], undefined]) {
      called = [];
      daemonClient.invokeDaemon = host(features, result);
      await assert.rejects(runPanelsCreate(parseRunpaneArgs([...cases[4], '--json'])), refusedByOldHost);
      assert.deepStrictEqual(called, ['runpane:doctor']);
    }
    assert.strictEqual(python.old.code, oldHost.code);
    assert.match(python.old.message, oldHost.message);
    assert.match(python.old.next, oldHost.next);
    assert.deepStrictEqual(python.old.called, ['runpane:doctor']);
    // No settings asked: the host is not checked, so a create without the flags costs no extra call.
    called = [];
    daemonClient.invokeDaemon = host(undefined, result);
    assert.strictEqual(await runPanelsCreate(parseRunpaneArgs([...cases[0], '--json'])), 0);
    assert.deepStrictEqual(called, ['runpane:panels:create']);
    printed.length = 0;

    // S3: agents start --pane --chat sends all four settings, after the same check.
    const agentsStartChat = ['agents', 'start', '--pane', 'pane-1', '--chat', '--agent', 'claude', '--prompt', 'Fix it', '--full-access', '--model', 'Opus 5.5', '--effort', 'high', '--yes', '--json'];
    called = [];
    daemonClient.invokeDaemon = host(['resume-on-create'], result);
    await assert.rejects(runAgentsStart(parseRunpaneArgs(agentsStartChat)), refusedByOldHost);
    assert.deepStrictEqual(called, ['runpane:doctor']);
    called = [];
    daemonClient.invokeDaemon = host(['chat-settings'], { ...result, readiness: { ok: true }, fullAccess: applied, chat: { fullAccess: applied, model: 'opus', effort: 'high' } });
    await runAgentsStart(parseRunpaneArgs(agentsStartChat));
    assert.deepStrictEqual(called, ['runpane:doctor', 'runpane:panels:create']);
    assert.deepStrictEqual(sent.chat, { agent: 'claude', initialInput: 'Fix it', fullAccess: true, model: 'Opus 5.5', effort: 'high' });
    daemonClient.invokeDaemon = host(['chat-settings'], result);
    await runAgentsStart(parseRunpaneArgs(['agents', 'start', '--pane', 'pane-1', '--chat', '--agent', 'claude', '--prompt', 'Fix it', '--mode', 'plan', '--yes', '--json']));
    assert.deepStrictEqual(sent.chat, { agent: 'claude', initialInput: 'Fix it', mode: 'plan' });
    printed.length = 0;

    // S2: a command that opens a terminal agent refuses the flags before anything is created.
    called = [];
    const needChat = (flags, nothing) => (error) => error.code === 'ERR_RUNPANE_CHAT_SETTINGS_NEED_CHAT' && error.message.includes(flags) && error.message.includes(nothing) && Boolean(error.next);
    await assert.rejects(buildPaneCreateRequest(parseRunpaneArgs(['panes', 'create', '--repo', 'active', '--name', 'w', '--agent', 'claude', '--full-access', '--yes'])), needChat('--full-access sets a chat tab\'s composer setting, and a new Pane opens a terminal agent', 'No Pane was created.'));
    await assert.rejects(buildPaneCreateRequest(parseRunpaneArgs(['panes', 'create', '--repo', 'active', '--name', 'w', '--agent', 'claude', '--mode', 'plan', '--effort', 'high', '--yes'])), needChat('--mode, --effort set a chat tab\'s composer settings', 'No Pane was created.'));
    await assert.rejects(runAgentsStart(parseRunpaneArgs(['agents', 'start', '--repo', 'active', '--name', 'w', '--agent', 'claude', '--prompt', 'Fix it', '--full-access', '--mode', 'plan', '--yes', '--json'])), needChat('--full-access, --mode set', 'No Pane was created.'));
    await assert.rejects(runAgentsStart(parseRunpaneArgs(['agents', 'start', '--pane', 'pane-1', '--agent', 'claude', '--prompt', 'Fix it', '--model', 'opus', '--yes', '--json'])), needChat('--model sets a chat tab\'s composer setting, so it needs --chat', 'No tab was created.'));
    assert.deepStrictEqual(called, []);
    assert.strictEqual(python.panes[0].code, 'ERR_RUNPANE_CHAT_SETTINGS_NEED_CHAT');
    assert.match(python.panes[0].message, /--full-access sets a chat tab's composer setting, and a new Pane opens a terminal agent\. No Pane was created\./);
    assert.match(python.panes[1].message, /--mode, --effort set a chat tab's composer settings/);
    assert.ok(python.panes[1].next);
    // A handoff's --model and --effort name its receiver, so its own Pane request still builds.
    assert.ok(await buildPaneCreateRequest({ ...parseRunpaneArgs(['panes', 'create', '--repo', 'active', '--name', 'w', '--agent', 'claude', '--yes']), command: 'handoff', handoffModel: 'opus', handoffEffort: 'high' }));

    daemonClient.invokeDaemon = host(['chat-settings'], { ...result, fullAccess: applied, chat: { fullAccess: applied } });
    assert.strictEqual(await runPanelsCreate(parseRunpaneArgs([...cases[4], '--json'])), 0);
    assert.deepStrictEqual(JSON.parse(printed.join('\n')).fullAccess, applied);
    daemonClient.invokeDaemon = host(['chat-settings'], { ...result, fullAccess: { requested: true, applied: false }, ok: false, chat: { fullAccess: { requested: true, applied: false }, reason: 'stopped' } });
    assert.strictEqual(await runPanelsCreate(parseRunpaneArgs([...cases[4], '--json'])), 1);
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }
  assert.deepStrictEqual(python.built, npm);
  assert.match(python.refused[0], /--chat needs --agent <id> or --agent-farm <profile>/);
  assert.match(python.refused[1], /--arg is a launch argument for --agent-farm/);
  assert.match(python.refused[2], /Invalid --agent goose/);
}

async function checkDeliveryParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const localControl = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const { runAgentsSend } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'agentTasks.js'));
  const output = process.stdout;
  const schemas = contract.jsonSchemas;
  const queued = { state: 'queued', evidence: 'transcript' };
  const submitResult = {
    ok: true, panelId: 'panel-1', paneId: 'session-1', inputBytes: 18, enter: 'cr', sequenceName: 'enter-cr',
    verifiedSubmitted: true, verification: 'observed', delivery: queued, sentAt: '2026-09-27T18:00:00.000Z',
  };
  const composerResult = {
    ok: false, panelId: 'panel-1', paneId: 'session-1', inputBytes: 2, strategy: 'enter', sequenceName: 'enter-cr',
    verifiedSubmitted: false, delivery: { state: 'in-composer', evidence: 'screen' }, sentAt: '2026-09-27T18:00:00.000Z',
    blocked: { kind: 'agent-prompt', message: 'Still in the composer.' },
  };
  const screenText = `${'─'.repeat(20)}\n❯ merge it\n${'─'.repeat(20)}\n  ? for shortcuts`;
  const screenResult = {
    ok: true, panelId: 'panel-1', paneId: 'session-1', source: 'alternateScreen', limit: 80, returnedLineCount: 4, hasMore: false,
    text: screenText, state: { initialized: true, agentType: 'claude' },
    composer: { isPresent: true, hasUndeliveredText: false, ghostText: 'merge it' },
  };
  const createResult = {
    ok: true,
    repo: { id: 1, name: 'repo', path: '/repo', active: true, sessionCount: 1 },
    items: [{
      ok: true, index: 0, name: 'task', pinned: true, sessionId: 'session-1', panelId: 'panel-1',
      initialInput: {
        delivered: true, submitted: true, inputBytes: 12, strategy: 'argument', sequenceName: 'argument',
        verifiedSubmitted: true, delivery: { state: 'taken', evidence: 'argv' },
      },
    }],
  };
  assertMatchesJsonSchema(submitResult, schemas.panelSubmitResult, 'panel submit result with delivery');
  assertMatchesJsonSchema(composerResult, schemas.panelSubmitComposerResult, 'submit-composer result with delivery');
  assertMatchesJsonSchema(screenResult, schemas.panelScreenResult, 'panel screen result with ghostText');
  assert.strictEqual(matchesJsonSchema({ ...submitResult, delivery: { ...queued, file: '/t.jsonl' } }, schemas.panelSubmitResult), false);
  assert.strictEqual(matchesJsonSchema({ ...screenResult, composer: { ...screenResult.composer, ghostText: 3 } }, schemas.panelScreenResult), false);

  const calls = [];
  const stdout = [];
  const written = [];
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const originalWrite = output.write;
  daemonClient.invokeDaemon = async (channel, args) => {
    calls.push({ channel, request: args[0] });
    if (channel === 'runpane:panels:submit') return submitResult;
    if (channel === 'runpane:panels:submit-composer') return composerResult;
    if (channel === 'runpane:panels:screen') return screenResult;
    return createResult;
  };
  console.log = (line) => stdout.push(String(line));
  output.write = (chunk) => { written.push(String(chunk)); return true; };
  try {
    await localControl.runPanelsSubmit(parseRunpaneArgs(['panels', 'submit', '--panel', 'panel-1', '--text', 'Also run the linter', '--yes', '--json']));
    await localControl.runPanelsSubmit(parseRunpaneArgs(['panels', 'submit', '--panel', 'panel-1', '--text', 'Also run the linter', '--yes']));
    await localControl.runPanelsSubmitComposer(parseRunpaneArgs(['panels', 'submit-composer', '--panel', 'panel-1', '--yes', '--json']));
    await localControl.runPanelsScreen(parseRunpaneArgs(['panels', 'screen', '--panel', 'panel-1', '--json']));
    await localControl.runPanelsScreen(parseRunpaneArgs(['panels', 'screen', '--panel', 'panel-1']));
    await runAgentsSend(parseRunpaneArgs(['agents', 'send', '--panel', 'panel-1', '--text', 'Also run the linter', '--yes', '--json']));
    await runAgentsSend(parseRunpaneArgs(['agents', 'send', '--panel', 'panel-1', '--text', 'Also run the linter', '--yes']));
    await localControl.runPanesCreate(parseRunpaneArgs(['panes', 'create', '--repo', 'active', '--name', 'task', '--agent', 'claude', '--prompt', 'Start task', '--yes']));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
    output.write = originalWrite;
  }

  const printed = stdout.filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  // Boundary decoders drop undeclared keys, so these prove the decoders declare them.
  assert.deepStrictEqual(printed[0].delivery, queued);
  assert.deepStrictEqual(printed[1].delivery, composerResult.delivery);
  assert.strictEqual(printed[2].composer.ghostText, 'merge it');
  assert.deepStrictEqual(printed[3].delivery, queued);
  assert.strictEqual(printed[3].delivered, true);
  assert.ok(stdout.includes('Delivery: queued (transcript) — The agent sees this only after its current turn ends. Do not resend.'), stdout.join('\n'));
  assert.ok(stdout.includes('Delivered to panel-1 (queued, from the transcript).'), stdout.join('\n'));
  assert.ok(stdout.includes('  Delivery: taken (argv)'), stdout.join('\n'));
  const screenOut = written.join('');
  assert.ok(screenOut.includes('❯ merge it  ⟨suggestion⟩\n'), screenOut);

  const pythonOutput = runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

results = {
    "runpane:panels:submit": json.loads(${JSON.stringify(JSON.stringify(submitResult))}),
    "runpane:panels:submit-composer": json.loads(${JSON.stringify(JSON.stringify(composerResult))}),
    "runpane:panels:screen": json.loads(${JSON.stringify(JSON.stringify(screenResult))}),
    "runpane:panes:create": json.loads(${JSON.stringify(JSON.stringify(createResult))}),
}
local_control.invoke_daemon = lambda channel, args, **kwargs: results[channel]
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    local_control.run_panels_submit(parse_args(["panels", "submit", "--panel", "panel-1", "--text", "Also run the linter", "--yes"]))
    local_control.run_panels_submit_composer(parse_args(["panels", "submit-composer", "--panel", "panel-1", "--yes"]))
    local_control.run_panels_screen(parse_args(["panels", "screen", "--panel", "panel-1"]))
    local_control.run_panes_create(parse_args(["panes", "create", "--repo", "active", "--name", "task", "--agent", "claude", "--prompt", "Start task", "--yes"]))
print(json.dumps({"stdout": stdout.getvalue().splitlines()}))
`);
  const python = JSON.parse(pythonOutput);
  assert.ok(python.stdout.includes('Delivery: queued (transcript) — The agent sees this only after its current turn ends. Do not resend.'), python.stdout.join('\n'));
  assert.ok(python.stdout.includes('Delivery: in-composer (screen)'), python.stdout.join('\n'));
  assert.ok(python.stdout.includes('❯ merge it  ⟨suggestion⟩'), python.stdout.join('\n'));
  assert.ok(python.stdout.includes('  Delivery: taken (argv)'), python.stdout.join('\n'));
}

async function checkReportParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const localControl = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const { runAgentsStatus } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'agentTasks.js'));
  const { decodeBoundary } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'boundaryDecoder.js'));
  const schemas = contract.jsonSchemas;
  const report = {
    state: 'ready', pr: 747, head: 'fc5dce9', summary: 'Tests pass.', summaryPath: '/tmp/report.md', reportedAt: '2026-09-27T18:00:00.000Z',
  };
  const reportResult = { ok: true, generation: 41, paneId: 'session-1', panelId: 'panel-1', report, sessionIds: ['session-a'], extra: 'dropped' };
  const lastMessage = {
    ok: true, panelId: 'panel-1', paneId: 'session-1', agentType: 'claude', text: 'Opened PR #747.', length: 15, limit: 20000, truncated: false,
  };
  const unavailable = {
    ok: false, panelId: 'panel-2', paneId: 'session-1', reason: 'transcript-unavailable', message: 'No claude transcript reply found.',
  };
  const panelList = {
    ok: true, paneId: 'session-1',
    panels: [{ id: 'panel-1', panelId: 'panel-1', paneId: 'session-1', type: 'terminal', title: 'Claude', active: true, report }],
  };
  const stateResult = {
    ok: true, epoch: 'e', generation: 3,
    entries: [{ gen: 3, at: 'T', kind: 'agent.ready', paneId: 'session-1', paneName: 'fix-login', panelId: 'panel-1', source: 'agent', baseline: true }],
  };
  const screenResult = {
    ok: true, panelId: 'panel-1', paneId: 'session-1', source: 'alternateScreen', limit: 40, returnedLineCount: 1, hasMore: false,
    text: 'done', state: { initialized: true }, composer: { isPresent: false, hasUndeliveredText: false },
  };
  assertMatchesJsonSchema({ ...reportResult, extra: undefined, report }, { ...schemas.reportResult, additionalProperties: true }, 'report result');
  assertMatchesJsonSchema(report, schemas.agentReport, 'agent report');
  assertMatchesJsonSchema(lastMessage, schemas.panelLastMessageResult, 'last-message result');
  assertMatchesJsonSchema(unavailable, schemas.panelLastMessageResult, 'last-message unavailable result');
  assert.strictEqual(matchesJsonSchema({ ...unavailable, reason: 'screen' }, schemas.panelLastMessageResult), false);
  assert.strictEqual(matchesJsonSchema({ ...lastMessage, fromScreen: true }, schemas.panelLastMessageResult), false);
  assert.ok(schemas.workspaceEntry.properties.kind.enum.includes('agent.report'));

  // Identity: explicit flags win, then the Pane terminal's environment, else a clear error.
  const identity = async (args, env) => {
    const originalInvoke = daemonClient.invokeDaemon;
    const originalLog = console.log;
    let request;
    daemonClient.invokeDaemon = async (_channel, callArgs) => {
      request = callArgs[0];
      return reportResult;
    };
    console.log = () => {};
    try {
      await localControl.runReport(parseRunpaneArgs(['report', '--state', 'done', ...args]), env);
    } finally {
      daemonClient.invokeDaemon = originalInvoke;
      console.log = originalLog;
    }
    return JSON.parse(JSON.stringify({ paneId: request.paneId, panelId: request.panelId }));
  };
  assert.deepStrictEqual(await identity([], { PANE_SESSION_ID: 'session-1', PANE_PANEL_ID: 'panel-1' }), { paneId: 'session-1', panelId: 'panel-1' });
  assert.deepStrictEqual(await identity(['--panel', 'panel-9'], { PANE_SESSION_ID: 'session-1', PANE_PANEL_ID: 'panel-1' }), { panelId: 'panel-9' });
  assert.deepStrictEqual(await identity(['--pane', 'session-2', '--panel', 'panel-9'], {}), { paneId: 'session-2', panelId: 'panel-9' });
  await assert.rejects(identity([], {}), /cannot tell which panel is reporting/);
  await assert.rejects(identity(['--pane', 'session-2'], { PANE_PANEL_ID: 'panel-1' }), /--pane also needs --panel/);
  const pythonIdentity = JSON.parse(runPythonSnippet(`
import json
from runpane.cli import parse_args
from runpane.local_control import resolve_report_identity

def identity(args, env):
    try:
        return resolve_report_identity(parse_args(["report", "--state", "done", *args]), env)
    except ValueError as error:
        return {"error": str(error)}

print(json.dumps([
    identity([], {"PANE_SESSION_ID": "session-1", "PANE_PANEL_ID": "panel-1"}),
    identity(["--panel", "panel-9"], {"PANE_SESSION_ID": "session-1", "PANE_PANEL_ID": "panel-1"}),
    identity(["--pane", "session-2", "--panel", "panel-9"], {}),
    identity([], {}),
    identity(["--pane", "session-2"], {"PANE_PANEL_ID": "panel-1"}),
]))
`));
  assert.deepStrictEqual(pythonIdentity.slice(0, 3), [
    { paneId: 'session-1', panelId: 'panel-1' },
    { panelId: 'panel-9' },
    { paneId: 'session-2', panelId: 'panel-9' },
  ]);
  assert.match(pythonIdentity[3].error, /cannot tell which panel is reporting/);
  assert.match(pythonIdentity[4].error, /--pane also needs --panel/);

  // Argument errors match across wrappers.
  const parseErrors = [
    [['report'], /requires --state/],
    [['report', '--state', 'waiting'], /--state must be one of: ready, blocked, failed, done/],
    [['report', '--state', 'blocked'], /--state blocked requires --question/],
    [['report', '--state', 'ready', '--pr', '0'], /--pr must be a positive integer/],
    [['report', '--state', 'ready', '--pr', '12a'], /--pr must be a positive integer/],
    [['report', '--state', 'ready', '--head', 'abc'], /--head must be a commit SHA of 7 to 40 hex characters/],
    [['report', '--state', 'ready', '--head', 'zzzzzzz'], /--head must be a commit SHA/],
    [['report', '--state', 'ready', '--summary', 'a', '--summary-file', '/tmp/x'], /either --summary or --summary-file/],
    [['report', '--state', 'ready', '--headline', 'Pick a key'], /runpane report takes --headline and --subhead only with --state blocked: they are the small text of its question card\.$/],
    [['report', '--state', 'ready', '--act-in', 'panel-2'], /runpane report takes --act-in only with --state blocked: it is the tab the person must act in to answer its question\.$/],
    [['report', '--state', 'done', '--subhead', 'Why'], /runpane report takes --headline and --subhead only with --state blocked: they are the small text of its question card\.$/],
  ];
  for (const [args, pattern] of parseErrors) {
    assert.throws(() => parseRunpaneArgs(args), pattern, args.join(' '));
  }
  const pythonErrors = JSON.parse(runPythonSnippet(`
import json
import sys
from runpane.cli import parse_args

errors = []
for args in json.loads(sys.stdin.read()):
    try:
        parse_args(args)
        errors.append(None)
    except ValueError as error:
        errors.append(str(error))
print(json.dumps(errors))
`, JSON.stringify(parseErrors.map(([args]) => args))));
  parseErrors.forEach(([args, pattern], index) => {
    assert.ok(pythonErrors[index] && pattern.test(pythonErrors[index]), `python ${args.join(' ')}: ${pythonErrors[index]}`);
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-report-'));
  const summaryFile = path.join(tempDir, 'report.md');
  fs.writeFileSync(summaryFile, `\uFEFF${'s'.repeat(20_000)}`);
  const calls = [];
  const stdout = [];
  const stderr = [];
  const written = [];
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const originalConsoleError = console.error;
  const originalWrite = process.stdout.write;
  const respond = (channel, request) => {
    if (channel === 'runpane:report') return reportResult;
    if (channel === 'runpane:panels:last-message') return request.panelId === 'panel-2' ? unavailable : lastMessage;
    if (channel === 'runpane:panels:list') return panelList;
    if (channel === 'runpane:workspace:state') return stateResult;
    if (channel === 'runpane:panels:screen') return screenResult;
    throw new Error(`unexpected channel ${channel}`);
  };
  // Decode with the caller's boundary schema, as the real client does, so dropped keys show.
  daemonClient.invokeDaemon = async (channel, args, schema) => {
    calls.push({ channel, request: args[0] });
    return decodeBoundary(respond(channel, args[0]), schema);
  };
  console.log = (line) => stdout.push(String(line));
  console.error = (line) => stderr.push(String(line));
  process.stdout.write = (chunk) => { written.push(String(chunk)); return true; };
  const exitCodes = [];
  try {
    exitCodes.push(await localControl.runReport(parseRunpaneArgs([
      'report', '--state', 'ready', '--pr', '747', '--head', 'FC5DCE9', '--summary-file', summaryFile, '--json',
    ]), { PANE_SESSION_ID: 'session-1', PANE_PANEL_ID: 'panel-1' }));
    exitCodes.push(await localControl.runReport(parseRunpaneArgs([
      'report', '--state', 'blocked', '--question', 'Which API version?', '--panel', 'panel-1',
    ]), {}));
    exitCodes.push(await localControl.runPanelsLastMessage(parseRunpaneArgs(['panels', 'last-message', '--panel', 'panel-1', '--json'])));
    exitCodes.push(await localControl.runPanelsLastMessage(parseRunpaneArgs(['panels', 'last-message', '--panel', 'panel-1'])));
    exitCodes.push(await localControl.runPanelsLastMessage(parseRunpaneArgs(['panels', 'last-message', '--panel', 'panel-2', '--limit', '500'])));
    exitCodes.push(await runAgentsStatus(parseRunpaneArgs(['agents', 'status', '--panel', 'panel-1', '--json'])));
    exitCodes.push(await runAgentsStatus(parseRunpaneArgs(['agents', 'status', '--panel', 'panel-1'])));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
    console.error = originalConsoleError;
    process.stdout.write = originalWrite;
  }

  assert.deepStrictEqual(exitCodes, [0, 0, 0, 0, 1, 0, 0]);
  // Requests travel as JSON, which drops undefined fields.
  const reportRequests = calls.filter((call) => call.channel === 'runpane:report').map((call) => JSON.parse(JSON.stringify(call.request)));
  assert.strictEqual(reportRequests[0].paneId, 'session-1');
  assert.strictEqual(reportRequests[0].panelId, 'panel-1');
  assert.strictEqual(reportRequests[0].head, 'fc5dce9');
  assert.strictEqual(reportRequests[0].pr, 747);
  assert.strictEqual(reportRequests[0].summaryPath, summaryFile);
  assert.strictEqual(reportRequests[0].summary.length, 16_001, 'the CLI bounds the summary one past the daemon limit');
  assert.ok(!reportRequests[0].summary.startsWith('\uFEFF'));
  assert.deepStrictEqual(reportRequests[1], { panelId: 'panel-1', state: 'blocked', question: 'Which API version?' });
  assert.deepStrictEqual(calls.find((call) => call.channel === 'runpane:panels:last-message').request, { panelId: 'panel-1', limit: undefined });
  assert.strictEqual(calls.filter((call) => call.channel === 'runpane:panels:last-message')[2].request.limit, 500);

  const printed = stdout.filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));
  // Boundary decoders drop undeclared keys, so these prove the decoders declare them.
  assert.deepStrictEqual(printed[0].report, report);
  assert.deepStrictEqual(printed[0].sessionIds, ['session-a']);
  assert.strictEqual(printed[0].extra, undefined);
  assert.deepStrictEqual(printed[1], lastMessage);
  assert.deepStrictEqual(printed[2].report, report, 'agents status includes the panel report');
  assert.ok(stdout.includes('Reported ready pr#747 fc5dce9 for panel panel-1. Recorded on Session session-a.'), stdout.join('\n'));
  assert.ok(stdout.some((line) => line.includes('Report: ready pr#747 fc5dce9 (2026-09-27T18:00:00.000Z)')), stdout.join('\n'));
  assert.ok(written.join('').includes('Opened PR #747.\n'), written.join(''));
  assert.ok(stderr.includes('transcript-unavailable: No claude transcript reply found.'), stderr.join('\n'));

  const pythonOutput = runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

calls = []
results = {
    "runpane:report": json.loads(${JSON.stringify(JSON.stringify(reportResult))}),
    "runpane:panels:last-message": json.loads(${JSON.stringify(JSON.stringify(lastMessage))}),
}
unavailable = json.loads(${JSON.stringify(JSON.stringify(unavailable))})

def invoke(channel, args, **kwargs):
    calls.append({"channel": channel, "request": args[0]})
    if channel == "runpane:panels:last-message" and args[0]["panelId"] == "panel-2":
        return unavailable
    return results[channel]

local_control.invoke_daemon = invoke
stdout = io.StringIO()
stderr = io.StringIO()
codes = []
with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
    codes.append(local_control.run_report(parse_args(["report", "--state", "ready", "--pr", "747", "--head", "FC5DCE9", "--summary-file", ${JSON.stringify(summaryFile)}]), {"PANE_SESSION_ID": "session-1", "PANE_PANEL_ID": "panel-1"}))
    codes.append(local_control.run_report(parse_args(["report", "--state", "blocked", "--question", "Which API version?", "--panel", "panel-1"]), {}))
    codes.append(local_control.run_panels_last_message(parse_args(["panels", "last-message", "--panel", "panel-1"])))
    codes.append(local_control.run_panels_last_message(parse_args(["panels", "last-message", "--panel", "panel-2"])))
print(json.dumps({"codes": codes, "calls": calls, "stdout": stdout.getvalue().splitlines(), "stderr": stderr.getvalue().splitlines()}))
`);
  fs.rmSync(tempDir, { recursive: true, force: true });
  const python = JSON.parse(pythonOutput);
  assert.deepStrictEqual(python.codes, [0, 0, 0, 1]);
  const pythonReports = python.calls.filter((call) => call.channel === 'runpane:report').map((call) => call.request);
  assert.deepStrictEqual(
    { ...pythonReports[0], summary: pythonReports[0].summary.length },
    { ...reportRequests[0], summary: reportRequests[0].summary.length },
    'Python sends the same report request as npm',
  );
  assert.deepStrictEqual(pythonReports[1], reportRequests[1]);
  assert.ok(python.stdout.includes('Reported ready pr#747 fc5dce9 for panel panel-1. Recorded on Session session-a.'), python.stdout.join('\n'));
  assert.ok(python.stdout.includes('Opened PR #747.'), python.stdout.join('\n'));
  assert.ok(python.stderr.includes('transcript-unavailable: No claude transcript reply found.'), python.stderr.join('\n'));
}

/**
 * T-51 (D-4): a report with --todo comes back with the reference and the sending machine's install id, and,
 * when the Pane is in no Session on this machine, a warning. Both CLIs print them with --json, and the reply
 * matches the published schema; an older daemon's reply (none of them) prints and validates as before.
 */
async function checkReportTodoParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const localControl = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const { decodeBoundary } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'boundaryDecoder.js'));
  const Ajv = require(require.resolve('ajv', { paths: [rootDir] }));
  const ajv = new Ajv({ allErrors: true });
  ajv.addSchema({ jsonSchemas: contract.jsonSchemas }, 'contract');
  const validResult = ajv.compile({ $ref: 'contract#/jsonSchemas/reportResult' });
  const warning = 'T-28 was not checked on this machine: this tab\'s Pane is in no Session here, so the machine whose Session it is in reads T-28 as its own to-do. Nothing was recorded on this machine\'s to-dos.';
  const withTodo = {
    ok: true, generation: 3, paneId: 'session-1', panelId: 'panel-1', sessionIds: [], liveWatchers: 0,
    report: { state: 'blocked', question: 'Q-84: Which sign-up flow?', todo: 'T-28', installId: 'install-b', reportedAt: '2026-11-24T17:00:00.000Z' },
    warnings: [warning],
  };
  const older = { ok: true, paneId: 'session-1', panelId: 'panel-1', sessionIds: [], report: { state: 'ready', reportedAt: '2026-11-24T17:00:00.000Z' } };
  for (const [label, reply] of [['with --todo', withTodo], ['older daemon', older]]) {
    assert.ok(validResult(reply), `${label}: ${ajv.errorsText(validResult.errors)}`);
  }

  const cases = [
    { reply: withTodo, args: ['report', '--state', 'blocked', '--question', 'Q-84: Which sign-up flow?', '--todo', 'T-28', '--panel', 'panel-1', '--json'] },
    { reply: older, args: ['report', '--state', 'ready', '--panel', 'panel-1', '--json'] },
    { reply: withTodo, args: ['report', '--state', 'blocked', '--question', 'Q-84: Which sign-up flow?', '--todo', 'T-28', '--panel', 'panel-1'] },
  ];
  const npmOut = [];
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  try {
    for (const { reply, args } of cases) {
      const lines = [];
      // Decode with the caller's boundary schema, as the real client does, so dropped keys show.
      daemonClient.invokeDaemon = async (_channel, _args, schema) => decodeBoundary(JSON.parse(JSON.stringify(reply)), schema);
      console.log = (line) => lines.push(String(line));
      assert.strictEqual(await localControl.runReport(parseRunpaneArgs(args), {}), 0);
      npmOut.push(lines);
    }
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }
  assert.deepStrictEqual(JSON.parse(npmOut[0].join('\n')), withTodo, 'npm prints the report\'s todo, installId and the warning');
  assert.deepStrictEqual(JSON.parse(npmOut[1].join('\n')), older, 'npm prints an older reply unchanged');
  assert.ok(npmOut[2].includes(`Warning: ${warning}`), npmOut[2].join('\n'));

  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

cases = json.loads(${JSON.stringify(JSON.stringify(cases))})
outputs = []
for case in cases:
    local_control.invoke_daemon = lambda channel, args, reply=case["reply"], **kwargs: reply
    stdout = io.StringIO()
    with contextlib.redirect_stdout(stdout):
        local_control.run_report(parse_args(case["args"]), {})
    outputs.append(stdout.getvalue().splitlines())
print(json.dumps(outputs))
`));
  assert.deepStrictEqual(JSON.parse(python[0].join('\n')), withTodo, 'Python prints the report\'s todo, installId and the warning');
  assert.deepStrictEqual(JSON.parse(python[1].join('\n')), older, 'Python prints an older reply unchanged');
  assert.ok(python[2].includes(`Warning: ${warning}`), python[2].join('\n'));
}

async function checkOlderOutputNote() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const localControl = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const { decodeBoundary } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'boundaryDecoder.js'));
  const output = {
    ok: true, panelId: 'panel-1', paneId: 'session-1', limit: 2, returnedCount: 1, hasMore: true,
    outputs: [{ type: 'stdout', data: 'line 9\nline 10', timestamp: '2026-09-27T18:00:00.000Z' }], text: 'line 9\nline 10',
  };
  const screen = {
    ok: true, panelId: 'panel-1', paneId: 'session-1', source: 'scrollback', limit: 2, returnedLineCount: 2, hasMore: true,
    text: 'line 9\nline 10', state: { initialized: true }, composer: { isPresent: false, hasUndeliveredText: false },
  };
  const complete = { ...screen, hasMore: false };
  const note = '(older output not shown; raise --limit above 2 to see more)';
  const respond = (channel, request) => channel === 'runpane:panels:output' ? output : request.panelId === 'panel-2' ? complete : screen;
  const written = [];
  const stderr = [];
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleError = console.error;
  const originalWrite = process.stdout.write;
  daemonClient.invokeDaemon = async (channel, args, schema) => decodeBoundary(respond(channel, args[0]), schema);
  console.error = (line) => stderr.push(String(line));
  process.stdout.write = (chunk) => { written.push(String(chunk)); return true; };
  try {
    await localControl.runPanelsOutput(parseRunpaneArgs(['panels', 'output', '--panel', 'panel-1', '--limit', '2']));
    await localControl.runPanelsScreen(parseRunpaneArgs(['panels', 'screen', '--panel', 'panel-1', '--limit', '2']));
    await localControl.runPanelsScreen(parseRunpaneArgs(['panels', 'screen', '--panel', 'panel-2', '--limit', '2']));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.error = originalConsoleError;
    process.stdout.write = originalWrite;
  }
  assert.strictEqual(written.join(''), 'line 9\nline 10\n'.repeat(3), 'stdout carries only the panel text');
  assert.deepStrictEqual(stderr, [note, note], 'output and screen note dropped lines; a complete screen adds nothing');

  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

output = json.loads(${JSON.stringify(JSON.stringify(output))})
screen = json.loads(${JSON.stringify(JSON.stringify(screen))})
complete = json.loads(${JSON.stringify(JSON.stringify(complete))})
local_control.invoke_daemon = lambda channel, args, **kwargs: output if channel == "runpane:panels:output" else complete if args[0]["panelId"] == "panel-2" else screen
stdout = io.StringIO()
stderr = io.StringIO()
with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
    local_control.run_panels_output(parse_args(["panels", "output", "--panel", "panel-1", "--limit", "2"]))
    local_control.run_panels_screen(parse_args(["panels", "screen", "--panel", "panel-1", "--limit", "2"]))
    local_control.run_panels_screen(parse_args(["panels", "screen", "--panel", "panel-2", "--limit", "2"]))
print(json.dumps({"stdout": stdout.getvalue(), "stderr": stderr.getvalue().splitlines()}))
`));
  assert.strictEqual(python.stdout, 'line 9\nline 10\n'.repeat(3));
  assert.deepStrictEqual(python.stderr, [note, note]);
}

async function checkPanelsCloseParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runPanelsClose } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const { decodeBoundary } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'boundaryDecoder.js'));
  const schemas = contract.jsonSchemas;
  const refused = {
    code: 'agent-busy',
    message: 'The agent in panel panel-3 is in the middle of a turn, so it was not closed.',
    next: 'Wait until it is idle (`runpane panels wait --panel panel-3 --for idle --json`), then close it again.',
  };
  const results = {
    'panel-1': { ok: true, generation: 12, paneId: 'session-1', panelId: 'panel-1', title: 'Plan', closed: true },
    'panel-2': { ok: true, paneId: 'session-1', panelId: 'panel-2', title: 'Review', closed: false, dryRun: true, wouldClose: true },
    'panel-3': { ok: false, paneId: 'session-1', panelId: 'panel-3', title: 'Claude', closed: false, refused },
    'panel-4': { ok: false, paneId: 'session-1', panelId: 'panel-4', title: 'Notes', closed: false, dryRun: true, wouldClose: false, refused: { ...refused, code: 'opened-by-user' } },
    gone: { ok: true, panelId: 'gone', closed: false, alreadyClosed: true },
  };
  for (const [id, result] of Object.entries(results)) {
    assertMatchesJsonSchema(result, schemas.panelCloseResult, `panels close result ${id}`);
  }
  assert.strictEqual(matchesJsonSchema({ ...results['panel-3'], refused: { code: refused.code, message: refused.message } }, schemas.panelCloseResult), false);
  assert.deepStrictEqual(schemas.panelCloseResult.properties.refused.properties.code.enum, ['opened-by-user', 'permanent', 'agent-busy', 'unsent-input', 'input-unknown']);
  assertMatchesJsonSchema({ panelId: 'panel-1', dryRun: true, source: 'agent' }, schemas.panelCloseRequest, 'panels close request');
  assert.ok(contract.commands.some((command) => command.name === 'panels close' && command.toolsets.includes('core')));

  const runs = [
    ['panels', 'close', '--panel', 'panel-1', '--source', 'agent', '--yes', '--json'],
    ['panels', 'close', '--panel', 'panel-2', '--dry-run', '--json'],
    ['panels', 'close', '--panel', 'panel-3', '--yes'],
    ['panels', 'close', '--panel', 'panel-4', '--dry-run'],
    ['panels', 'close', '--panel', 'gone', '--yes'],
    ['panels', 'close', '--panel', 'panel-1', '--yes'],
  ];
  const calls = [];
  const stdout = [];
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  daemonClient.invokeDaemon = async (channel, args, schema) => {
    calls.push({ channel, request: args[0] });
    return decodeBoundary(results[args[0].panelId], schema);
  };
  console.log = (line) => stdout.push(String(line));
  const codes = [];
  try {
    for (const args of runs) codes.push(await runPanelsClose(parseRunpaneArgs(args)));
    await assert.rejects(runPanelsClose(parseRunpaneArgs(['panels', 'close', '--yes'])), (error) => error.code === 'ERR_RUNPANE_INVALID_ARGUMENT' && /requires --panel/.test(error.message));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  // Refused closes, including a refused dry run, exit 1; an already-closed tab is not an error.
  assert.deepStrictEqual(codes, [0, 0, 1, 1, 0, 0]);
  assert.ok(calls.every((call) => call.channel === 'runpane:panels:close'));
  const requests = calls.map((call) => JSON.parse(JSON.stringify(call.request)));
  assert.deepStrictEqual(requests, [
    { panelId: 'panel-1', source: 'agent' },
    { panelId: 'panel-2', dryRun: true },
    { panelId: 'panel-3' },
    { panelId: 'panel-4', dryRun: true },
    { panelId: 'gone' },
    { panelId: 'panel-1' },
  ]);
  // The boundary decoder keeps every declared field.
  assert.deepStrictEqual(JSON.parse(stdout[0]), results['panel-1']);
  assert.deepStrictEqual(JSON.parse(stdout[1]), results['panel-2']);
  const humanLines = [
    `Refused to close panel panel-3 (Claude): ${refused.message} Next: ${refused.next}`,
    `Would refuse to close panel panel-4 (Notes): ${refused.message} Next: ${refused.next}`,
    'Panel gone is already closed.',
    'Closed panel panel-1 (Plan).',
  ];
  assert.deepStrictEqual(stdout.slice(2), humanLines);

  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

results = json.loads(${JSON.stringify(JSON.stringify(results))})
calls = []
def invoke(channel, args, **kwargs):
    calls.append({"channel": channel, "request": args[0]})
    return results[args[0]["panelId"]]

local_control.invoke_daemon = invoke
stdout = io.StringIO()
codes = []
with contextlib.redirect_stdout(stdout):
    for args in json.loads(${JSON.stringify(JSON.stringify(runs))}):
        codes.append(local_control.run_panels_close(parse_args(args)))
try:
    local_control.run_panels_close(parse_args(["panels", "close", "--yes"]))
    missing = None
except Exception as error:
    missing = {"code": getattr(error, "code", None), "message": str(error), "next": getattr(error, "next", None)}
print(json.dumps({"codes": codes, "calls": calls, "stdout": stdout.getvalue().splitlines(), "missing": missing}))
`));
  assert.deepStrictEqual(python.codes, codes);
  assert.deepStrictEqual(python.calls, JSON.parse(JSON.stringify(calls)));
  assert.deepStrictEqual(python.stdout.slice(-humanLines.length), humanLines);
  assert.strictEqual(python.missing.code, 'ERR_RUNPANE_INVALID_ARGUMENT');
  assert.match(python.missing.message, /requires --panel/);
  assert.ok(python.missing.next);
}

// `devices open --focus|--no-focus` reaches the daemon as focus/noFocus, the pair is refused before any
// call, and device_open offers both over MCP (#1432).
async function checkDevicesOpenFocus() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const devices = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'devices.js'));
  const { buildMcpTools } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'mcpTools.js'));

  const parsed = parseRunpaneArgs(['devices', 'open', '--platform', 'ios', '--no-focus', '--json']);
  assert.strictEqual(parsed.command, 'devices open');
  assert.strictEqual(parsed.devicePlatform, 'ios');
  assert.strictEqual(parsed.noFocus, true);
  assert.ok(!parsed.focus);
  assert.strictEqual(parseRunpaneArgs(['devices', 'open', '--platform', 'android', '--focus']).focus, true);

  const requests = [];
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  daemonClient.invokeDaemon = async (channel, args) => {
    requests.push({ channel, request: JSON.parse(JSON.stringify(args[0])) });
    return { ok: true, device: { name: 'Pane iPhone', platform: 'ios', os: '18.0', machine: 'This Mac', state: 'booted' } };
  };
  console.log = () => undefined;
  let conflict;
  try {
    await devices.runDevicesOpen(parseRunpaneArgs(['devices', 'open', '--platform', 'ios', '--json']));
    await devices.runDevicesOpen(parseRunpaneArgs(['devices', 'open', '--platform', 'ios', '--device', 'My iPhone', '--no-focus', '--json']));
    await devices.runDevicesOpen(parseRunpaneArgs(['devices', 'open', '--platform', 'android', '--focus', '--json']));
    conflict = await devices.runDevicesOpen(parseRunpaneArgs(['devices', 'open', '--platform', 'ios', '--focus', '--no-focus', '--json'])).then(() => undefined, (error) => error);
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }
  assert.deepStrictEqual(requests, [
    { channel: 'runpane:devices:open', request: { platform: 'ios' } },
    { channel: 'runpane:devices:open', request: { platform: 'ios', device: 'My iPhone', noFocus: true } },
    { channel: 'runpane:devices:open', request: { platform: 'android', focus: true } },
  ]);
  assert.strictEqual(conflict?.code, 'ERR_DEVICE_INVALID_REQUEST', 'devices open refuses --focus with --no-focus');
  assert.ok(conflict.next, 'the --focus/--no-focus refusal says what to run next');

  const tool = buildMcpTools().find((candidate) => candidate.name === 'device_open');
  assert.ok(tool, 'device_open is an MCP tool');
  assert.strictEqual(tool.inputSchema.properties.noFocus?.type, 'boolean', 'device_open takes noFocus');
  assert.strictEqual(tool.inputSchema.properties.focus?.type, 'boolean', 'device_open takes focus');
}

async function checkArchiveClosedAndCallerPanel() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const localControl = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const { runAgentsStart } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'agentTasks.js'));
  const { decodeBoundary } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'boundaryDecoder.js'));
  const schemas = contract.jsonSchemas;
  const busySafety = {
    performed: true,
    hasUncommittedChanges: false,
    busyAgents: [{ panelId: 'panel-9', title: 'Codex', state: 'working' }],
  };
  const bulk = {
    ok: true,
    sessionId: 'session-a',
    merged: true,
    closed: true,
    dryRun: true,
    removeWorktree: false,
    archived: 1,
    skipped: 2,
    failed: 0,
    items: [
      { paneId: 'pane-1', name: 'abandoned', outcome: 'would-archive', pr: { state: 'closed', number: 12 }, safetyCheck: { performed: true } },
      {
        paneId: 'pane-3',
        outcome: 'skipped',
        skipped: { code: 'unsent-input', message: 'Codex (panel panel-8) has text typed but not sent.' },
        pr: { state: 'merged', number: 14 },
        safetyCheck: { performed: true, unsentInput: [{ panelId: 'panel-8', title: 'Codex', kind: 'composer' }, { panelId: 'panel-7', title: 'notes.md', kind: 'editor' }] },
      },
      {
        paneId: 'pane-2',
        outcome: 'skipped',
        skipped: { code: 'agent-busy', message: 'Codex (panel panel-9) is mid-turn.' },
        pr: { state: 'merged', number: 13 },
        safetyCheck: busySafety,
      },
    ],
  };
  const blocked = {
    ok: false,
    paneId: 'pane-2',
    blocked: { code: 'agent-busy', message: 'Codex (panel panel-9) is mid-turn. Archiving would stop it.', safetyCheck: busySafety },
    nextCommand: 'runpane panes archive --pane pane-2 --force --yes',
  };
  const panelList = {
    ok: true,
    paneId: 'pane-1',
    panels: [
      { id: 'panel-1', panelId: 'panel-1', paneId: 'pane-1', type: 'browser', title: 'Plan', active: true, openedBy: { source: 'agent', panelId: 'panel-0' } },
      { id: 'panel-2', panelId: 'panel-2', paneId: 'pane-1', type: 'terminal', title: 'Claude', active: false },
    ],
  };
  assertMatchesJsonSchema(bulk, schemas.paneArchiveBulkResult, 'bulk archive with --closed');
  assertMatchesJsonSchema(blocked, schemas.paneArchiveResult, 'agent-busy archive refusal');
  assertMatchesJsonSchema(panelList, schemas.panelListResult, 'panels list with openedBy');
  assertMatchesJsonSchema({ sessionId: 'session-a', merged: true, closed: true }, schemas.paneArchiveBulkRequest, 'bulk archive request');

  const responses = {
    'runpane:panes:archive': (request) => (request.sessionId ? bulk : blocked),
    'runpane:panels:list': () => panelList,
  };
  const calls = [];
  const stdout = [];
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const originalConsoleError = console.error;
  daemonClient.invokeDaemon = async (channel, args, schema) => {
    calls.push({ channel, request: args[0] });
    const respond = responses[channel];
    if (!respond) throw new Error(`stop after ${channel}`);
    return decodeBoundary(respond(args[0]), schema);
  };
  console.log = (line) => stdout.push(String(line));
  console.error = (line) => stdout.push(String(line));
  const codes = [];
  try {
    codes.push(await localControl.runPanesArchive(parseRunpaneArgs(['panes', 'archive', '--session', 'session-a', '--merged', '--closed', '--dry-run', '--json'])));
    codes.push(await localControl.runPanesArchive(parseRunpaneArgs(['panes', 'archive', '--pane', 'pane-2', '--yes', '--json'])));
    codes.push(await localControl.runPanesArchive(parseRunpaneArgs(['panes', 'archive', '--pane', 'pane-2', '--yes'])));
    codes.push(await localControl.runPanelsList(parseRunpaneArgs(['panels', 'list', '--pane', 'pane-1', '--json'])));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
    console.error = originalConsoleError;
  }
  assert.deepStrictEqual(codes, [0, 1, 1, 0]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(calls[0].request)), { sessionId: 'session-a', merged: true, closed: true, dryRun: true });
  // The decoders declare closed, agent-busy, unsent-input, busyAgents, unsentInput and openedBy, so nothing is dropped.
  assert.deepStrictEqual(JSON.parse(stdout[0]), bulk);
  assert.deepStrictEqual(JSON.parse(stdout[1]), blocked);
  assertIncludes(stdout.join('\n'), 'Busy: Codex (panel panel-9) is mid-turn');
  assert.deepStrictEqual(schemas.paneArchiveResult.oneOf[2].properties.blocked.properties.code.enum.slice(-2), ['agent-busy', 'unsent-input']);
  assert.deepStrictEqual(JSON.parse(stdout[stdout.length - 1]), panelList);

  // --closed belongs to the Session sweep.
  const closedWithoutSession = ['panes', 'archive', '--pane', 'pane-1', '--closed', '--yes'];
  assert.throws(() => parseRunpaneArgs(closedWithoutSession), (error) => error.code === 'ERR_RUNPANE_INVALID_ARGUMENT' && /--closed requires --session/.test(error.message) && Boolean(error.next));

  // Every request that opens a tab names the calling tab from PANE_PANEL_ID, trimmed, and omits it outside Pane.
  const openRequests = async () => {
    const seen = {};
    daemonClient.invokeDaemon = async (channel, args) => {
      seen[channel] = seen[channel] ?? JSON.parse(JSON.stringify(args[0]));
      throw new Error(`stop after ${channel}`);
    };
    const attempt = async (promise) => { await promise.catch(() => undefined); };
    try {
      await attempt(localControl.runPanelsOpen(parseRunpaneArgs(['panels', 'open', '--pane', 'pane-1', '--url', 'http://localhost:3000', '--source', 'agent', '--yes', '--json'])));
      seen.panelCreate = await localControl.buildPanelCreateRequest(parseRunpaneArgs(['panels', 'create', '--pane', 'pane-1', '--agent', 'claude', '--source', 'agent', '--yes']));
      seen.chatCreate = await localControl.buildPanelCreateRequest(parseRunpaneArgs(['panels', 'create', '--pane', 'pane-1', '--chat', '--agent', 'claude', '--source', 'agent', '--yes']));
      seen.paneCreate = await localControl.buildPaneCreateRequest(parseRunpaneArgs(['panes', 'create', '--repo', 'active', '--name', 'w1', '--agent', 'claude', '--source', 'agent', '--yes']));
      await attempt(runAgentsStart(parseRunpaneArgs(['agents', 'start', '--pane', 'pane-1', '--agent', 'codex', '--prompt', 'Review it', '--yes', '--json'])));
      seen.agentsStartPane = seen['runpane:panels:create'];
      delete seen['runpane:panels:create'];
      await attempt(runAgentsStart(parseRunpaneArgs(['agents', 'start', '--repo', 'active', '--name', 'w2', '--agent', 'codex', '--prompt', 'Fix it', '--yes', '--json'])));
    } finally {
      daemonClient.invokeDaemon = originalInvokeDaemon;
    }
    return {
      panelsOpen: seen['runpane:panels:open'].callerPanelId,
      panelsCreate: seen.panelCreate.callerPanelId,
      chatCreate: seen.chatCreate.callerPanelId,
      panesCreate: seen.paneCreate.callerPanelId,
      agentsStartPane: seen.agentsStartPane.callerPanelId,
      agentsStartRepo: seen['runpane:panes:create'].callerPanelId,
    };
  };
  process.env.PANE_PANEL_ID = '  panel-caller  ';
  let withCaller;
  try {
    withCaller = await openRequests();
  } finally {
    delete process.env.PANE_PANEL_ID;
  }
  assert.deepStrictEqual(withCaller, {
    panelsOpen: 'panel-caller', panelsCreate: 'panel-caller', chatCreate: 'panel-caller', panesCreate: 'panel-caller', agentsStartPane: 'panel-caller', agentsStartRepo: 'panel-caller',
  });
  assert.deepStrictEqual(await openRequests(), {
    panelsOpen: undefined, panelsCreate: undefined, chatCreate: undefined, panesCreate: undefined, agentsStartPane: undefined, agentsStartRepo: undefined,
  });
  for (const name of ['panelOpenRequest', 'panelCreateRequest', 'paneCreateRequest']) {
    assert.deepStrictEqual(schemas[name].properties.callerPanelId.type, 'string', `${name} declares callerPanelId`);
  }

  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import os
import runpane.local_control as local_control
from runpane.cli import parse_args

bulk = json.loads(${JSON.stringify(JSON.stringify(bulk))})
calls = []
def invoke(channel, args, **kwargs):
    calls.append({"channel": channel, "request": args[0]})
    return bulk if channel == "runpane:panes:archive" else {"ok": True, "paneId": "pane-1", "panelId": "panel-1", "type": "browser", "title": "x", "placement": "split", "active": True, "reused": False}

local_control.invoke_daemon = invoke
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    code = local_control.run_panes_archive(parse_args(["panes", "archive", "--session", "session-a", "--merged", "--closed", "--dry-run", "--json"]))
try:
    parse_args(${JSON.stringify(closedWithoutSession)})
    closed_error = None
except Exception as error:
    closed_error = {"code": getattr(error, "code", None), "message": str(error), "next": getattr(error, "next", None)}

def caller_ids():
    with contextlib.redirect_stdout(io.StringIO()):
        local_control.run_panels_open(parse_args(["panels", "open", "--pane", "pane-1", "--url", "http://localhost:3000", "--source", "agent", "--yes", "--json"]))
    return {
        "panelsOpen": calls[-1]["request"].get("callerPanelId"),
        "panelsCreate": local_control.build_panel_create_request(parse_args(["panels", "create", "--pane", "pane-1", "--agent", "claude", "--source", "agent", "--yes"])).get("callerPanelId"),
        "chatCreate": local_control.build_panel_create_request(parse_args(["panels", "create", "--pane", "pane-1", "--chat", "--agent", "claude", "--source", "agent", "--yes"])).get("callerPanelId"),
        "panesCreate": local_control.build_pane_create_request(parse_args(["panes", "create", "--repo", "active", "--name", "w1", "--agent", "claude", "--source", "agent", "--yes"])).get("callerPanelId"),
    }

os.environ["PANE_PANEL_ID"] = "  panel-caller  "
with_caller = caller_ids()
del os.environ["PANE_PANEL_ID"]
without_caller = caller_ids()
print(json.dumps({"code": code, "archiveRequest": calls[0]["request"], "closedError": closed_error, "withCaller": with_caller, "withoutCaller": without_caller}))
`));
  assert.strictEqual(python.code, 0);
  assert.deepStrictEqual(python.archiveRequest, JSON.parse(JSON.stringify(calls[0].request)));
  assert.strictEqual(python.closedError.code, 'ERR_RUNPANE_INVALID_ARGUMENT');
  assert.match(python.closedError.message, /--closed requires --session/);
  assert.ok(python.closedError.next);
  assert.deepStrictEqual(python.withCaller, { panelsOpen: 'panel-caller', panelsCreate: 'panel-caller', chatCreate: 'panel-caller', panesCreate: 'panel-caller' });
  assert.deepStrictEqual(python.withoutCaller, { panelsOpen: null, panelsCreate: null, chatCreate: null, panesCreate: null });
}

async function checkPanesCostParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runPanesCost } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const totals = {
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 50,
    cacheCreationTokens: 0,
    totalTokens: 170,
    messageCount: 1,
    estimatedCostUsd: 0.004,
    costIncomplete: false,
    cacheSavingsUsd: 0.0001,
  };
  const model = { ...totals, model: 'claude-sonnet-5', provider: 'claude' };
  const payload = {
    ok: true,
    fromMs: 1,
    toMs: 2,
    pricingAsOf: 'test',
    panes: [{
      ...totals,
      paneId: 'p1',
      paneName: 'Pane one',
      worktreePath: '/tmp/p1',
      repoId: 1,
      archived: false,
      createdAtMs: 1,
      uncachedCostUsd: 0.003,
      uncachedInputTokens: 100,
      cacheHitRate: 0.25,
      byModel: [model],
    }],
    unattributed: {
      ...totals,
      uncachedCostUsd: 0.003,
      uncachedInputTokens: 100,
      cacheHitRate: 0.25,
      byModel: [model],
    },
    totals,
  };
  const incompleteModel = { ...model, estimatedCostUsd: 0, costIncomplete: true };
  const incompletePayload = {
    ...payload,
    panes: payload.panes.map((pane) => ({
      ...pane,
      estimatedCostUsd: 0,
      costIncomplete: true,
      byModel: [incompleteModel],
    })),
    unattributed: {
      ...payload.unattributed,
      estimatedCostUsd: 0,
      costIncomplete: true,
      byModel: [incompleteModel],
    },
    totals: { ...totals, estimatedCostUsd: 0, costIncomplete: true },
  };
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const calls = [];
  const jsonOutputs = [];
  const textOutput = [];
  const incompleteTextOutput = [];
  daemonClient.invokeDaemon = async (channel, args) => {
    calls.push({ channel, request: args[0] });
    return calls.length === 5 ? incompletePayload : payload;
  };
  try {
    for (const args of [
      ['panes', 'cost', '--json'],
      ['panes', 'cost', '--pane', 'p1', '--json'],
      ['panes', 'cost', '--repo', 'active', '--json'],
    ]) {
      console.log = line => jsonOutputs.push(String(line));
      await runPanesCost(parseRunpaneArgs(args));
    }
    console.log = line => textOutput.push(String(line));
    await runPanesCost(parseRunpaneArgs(['panes', 'cost']));
    console.log = line => incompleteTextOutput.push(String(line));
    await runPanesCost(parseRunpaneArgs(['panes', 'cost']));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

payload = json.loads(${JSON.stringify(JSON.stringify(payload))})
incomplete_payload = json.loads(${JSON.stringify(JSON.stringify(incompletePayload))})
calls = []
def fake_invoke(channel, args, **kwargs):
    calls.append({"channel": channel, "request": args[0]})
    return incomplete_payload if len(calls) == 5 else payload

local_control.invoke_daemon = fake_invoke
json_outputs = []
for args in [
    ["panes", "cost", "--json"],
    ["panes", "cost", "--pane", "p1", "--json"],
    ["panes", "cost", "--repo", "active", "--json"],
]:
    stdout = io.StringIO()
    with contextlib.redirect_stdout(stdout):
        local_control.run_panes_cost(parse_args(args))
    json_outputs.append(stdout.getvalue().rstrip("\\n"))

stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    local_control.run_panes_cost(parse_args(["panes", "cost"]))
incomplete_stdout = io.StringIO()
with contextlib.redirect_stdout(incomplete_stdout):
    local_control.run_panes_cost(parse_args(["panes", "cost"]))
print(json.dumps({"calls": calls, "jsonOutputs": json_outputs, "textOutput": stdout.getvalue().splitlines(), "incompleteTextOutput": incomplete_stdout.getvalue().splitlines()}))
`));

  assert.strictEqual(calls.length, 5);
  assert.ok(calls.every(call => call.channel === 'runpane:panes:cost'));
  const nodeCalls = JSON.parse(JSON.stringify(calls));
  assert.deepStrictEqual(nodeCalls.slice(0, 3), [
    { channel: 'runpane:panes:cost', request: {} },
    { channel: 'runpane:panes:cost', request: { paneId: 'p1' } },
    { channel: 'runpane:panes:cost', request: { repo: 'active' } },
  ]);
  assert.deepStrictEqual(python.calls, nodeCalls);
  const paneCostRequestSchema = contract.jsonSchemas.paneCostRequest;
  for (const [index, call] of [...nodeCalls, ...python.calls].entries()) {
    assertMatchesJsonSchema(call.request, paneCostRequestSchema, `panes cost request ${index + 1}`);
  }
  assertMatchesJsonSchema({ repo: { active: true } }, paneCostRequestSchema, 'object repo selector');
  assert.strictEqual(matchesJsonSchema({ repo: 1 }, paneCostRequestSchema), false);
  assert.deepStrictEqual(python.jsonOutputs, jsonOutputs);
  assert.ok(textOutput.some(line => line.includes('p1\tPane one')));
  assert.ok(textOutput.some(line => line.includes('  claude-sonnet-5')));
  assert.deepStrictEqual(python.textOutput, textOutput);
  assert.ok(incompleteTextOutput.some(line => line.includes('p1\tPane one\tn/a uncached\tn/a total')));
  assert.ok(incompleteTextOutput.some(line => line.includes('Unattributed\tn/a uncached\tn/a total')));
  assert.ok(incompleteTextOutput.some(line => line.includes('Total\tn/a\t')));
  assert.deepStrictEqual(python.incompleteTextOutput, incompleteTextOutput);
}

function checkComposerStrategyRequests() {
  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

requests = []
def fake_invoke(channel, args, **kwargs):
    assert channel == "runpane:panels:submit-composer"
    requests.append(args[0])
    return {"ok": True}

local_control.invoke_daemon = fake_invoke
with contextlib.redirect_stdout(io.StringIO()):
    for flags in [[], ["--strategy", "enter"], ["--strategy", "auto"], ["--strategy", "codex-ctrl-enter"]]:
        result = local_control.run_panels_submit_composer(parse_args([
            "panels", "submit-composer", "--panel", "panel-1", "--yes", "--json", *flags
        ]))
        assert result == 0
print(json.dumps(requests))
`));
  assert.deepStrictEqual(python, [
    { panelId: 'panel-1' },
    { panelId: 'panel-1', strategy: 'enter' },
    { panelId: 'panel-1', strategy: 'auto' },
    { panelId: 'panel-1', strategy: 'codex-ctrl-enter' },
  ], 'omitting --strategy must leave selection to the daemon, while explicit strategies are preserved');
}

async function checkPaneAdoptOverrides() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runPanesAdopt } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-adopt-'));
  const inputPath = path.join(directory, 'adopt.json');
  const payload = {
    repo: 'active', dryRun: false, noFocus: true, focus: false, source: 'agent',
    panes: [
      { name: 'Existing work', path: '/work/tree', pinned: true, launch: false, tool: { agent: 'codex' } },
      { name: 'Other work', path: '/work/other', pinned: true, launch: false, tool: { command: 'echo ready' } },
    ],
  };
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const requests = [];
  daemonClient.invokeDaemon = async (channel, args) => {
    assert.strictEqual(channel, 'runpane:panes:adopt');
    requests.push(JSON.parse(JSON.stringify(args[0])));
    return { ok: true, repo: {}, items: [] };
  };
  console.log = () => {};
  try {
    fs.writeFileSync(inputPath, JSON.stringify(payload));
    // No --yes: dry-run must be forwarded when it bypasses confirmation.
    await runPanesAdopt(parseRunpaneArgs([
      'panes', 'adopt', '--from-json', inputPath, '--dry-run', '--focus', '--source', 'user',
      '--no-pinned', '--launch', '--json',
    ]));
    assert.deepStrictEqual(requests.pop(), {
      repo: 'active', dryRun: true, noFocus: false, focus: true, source: 'user',
      panes: [
        { name: 'Existing work', path: '/work/tree', pinned: false, launch: true, tool: { agent: 'codex' } },
        { name: 'Other work', path: '/work/other', pinned: false, launch: true, tool: { command: 'echo ready' } },
      ],
    });
    await runPanesAdopt(parseRunpaneArgs(['panes', 'adopt', '--from-json', inputPath, '--yes', '--json']));
    assert.deepStrictEqual(requests.pop(), payload, 'absent flags preserve the JSON request');
    await runPanesAdopt(parseRunpaneArgs(['panes', 'adopt', '--from-json', inputPath, '--no-associate', '--yes', '--json']));
    assert.strictEqual(requests.pop().noAssociate, true, '--no-associate also stops the app joining the caller\'s Session');

    fs.writeFileSync(inputPath, JSON.stringify({
      ...payload, noFocus: false, focus: true, source: 'user',
      panes: payload.panes.map(pane => ({ ...pane, pinned: false })),
    }));
    await runPanesAdopt(parseRunpaneArgs([
      'panes', 'adopt', '--from-json', inputPath, '--dry-run', '--no-focus', '--source', 'agent',
      '--pinned', '--json',
    ]));
    assert.deepStrictEqual(requests.pop(), { ...payload, dryRun: true });
    await assert.rejects(runPanesAdopt(parseRunpaneArgs([
      'panes', 'adopt', '--from-json', inputPath, '--dry-run', '--focus', '--no-focus',
    ])), /Use either --focus or --no-focus/);
    await assert.rejects(runPanesAdopt(parseRunpaneArgs([
      'panes', 'adopt', '--from-json', inputPath, '--dry-run', '--pinned', '--no-pinned',
    ])), /Use either --pinned or --no-pinned/);
    assert.strictEqual(requests.length, 0, 'conflicting overrides must not reach the daemon');
    await runPanesAdopt(parseRunpaneArgs([
      'panes', 'adopt', '--repo', 'active', '--path', '/work/tree', '--name', 'Existing work',
      '--agent', 'codex', '--dry-run', '--no-pinned', '--no-focus', '--source', 'agent', '--launch', '--json',
    ]));
    assert.deepStrictEqual(requests.pop(), {
      repo: 'active', dryRun: true, noFocus: true, focus: false, source: 'agent',
      panes: [{ name: 'Existing work', path: '/work/tree', pinned: false, launch: true, tool: { agent: 'codex' } }],
    });
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function checkPaneArchiveDryRunParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runPanesArchive } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const result = {
    ok: true,
    paneId: 'session-1',
    dryRun: true,
    wouldArchive: false,
    forced: false,
    safetyCheck: {
      performed: true,
      hasUpstream: true,
      upstream: 'origin/main',
      upstreamRefreshed: true,
      unpushedCommits: 1,
      unpushedCommitDetails: [{ sha: 'abc123', subject: 'local change' }],
    },
    blocked: {
      code: 'unpushed-commits',
      message: 'Pane has 1 commit not pushed to any remote.',
      safetyCheck: {
        performed: true,
        hasUpstream: true,
        upstream: 'origin/main',
        upstreamRefreshed: true,
        unpushedCommits: 1,
        unpushedCommitDetails: [{ sha: 'abc123', subject: 'local change' }],
      },
    },
  };
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const calls = [];
  const stdout = [];
  daemonClient.invokeDaemon = async (channel, args) => {
    calls.push({ channel, request: args[0] });
    return result;
  };
  console.log = line => stdout.push(String(line));

  try {
    await runPanesArchive(parseRunpaneArgs(['panes', 'archive', '--pane', 'session-1', '--dry-run', '--json']));
    await runPanesArchive(parseRunpaneArgs(['panes', 'archive', '--pane', 'session-1', '--dry-run']));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  assert.deepStrictEqual(calls, [{
    channel: 'runpane:panes:archive',
    request: { paneId: 'session-1', dryRun: true },
  }, {
    channel: 'runpane:panes:archive',
    request: { paneId: 'session-1', dryRun: true },
  }]);
  assert.deepStrictEqual(JSON.parse(stdout[0]), result);
  assertIncludes(stdout.slice(1).join('\n'), 'Would refuse to archive pane session-1.');
  assertIncludes(stdout.slice(1).join('\n'), 'Upstream: origin/main (refreshed)');
  assertIncludes(stdout.slice(1).join('\n'), 'Unpushed: abc123 local change');

  const pythonOutput = runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

result = json.loads(${JSON.stringify(JSON.stringify(result))})
calls = []
def fake_invoke(channel, args, **kwargs):
    calls.append({"channel": channel, "request": args[0]})
    return result

local_control.invoke_daemon = fake_invoke
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    local_control.run_panes_archive(parse_args(["panes", "archive", "--pane", "session-1", "--dry-run", "--json"]))
    local_control.run_panes_archive(parse_args(["panes", "archive", "--pane", "session-1", "--dry-run"]))
print(json.dumps({"calls": calls, "stdout": stdout.getvalue().splitlines()}))
`);
  const python = JSON.parse(pythonOutput);
  assert.deepStrictEqual(python.calls, JSON.parse(JSON.stringify(calls)));
  const humanOutputIndex = python.stdout.indexOf('Would refuse to archive pane session-1.');
  assert.ok(humanOutputIndex > 0);
  assert.deepStrictEqual(JSON.parse(python.stdout.slice(0, humanOutputIndex).join('\n')), result);
  const pythonHumanOutput = python.stdout.slice(humanOutputIndex).join('\n');
  assertIncludes(pythonHumanOutput, 'Would refuse to archive pane session-1.');
  assertIncludes(pythonHumanOutput, 'Upstream: origin/main (refreshed)');
  assertIncludes(pythonHumanOutput, 'Unpushed: abc123 local change');

  // An archive that leaves an adopted worktree says why, in JSON and in text.
  const external = {
    ok: true,
    paneId: 'session-2',
    archived: true,
    forced: false,
    worktreeCleanup: 'not-applicable',
    worktreePath: '/tmp/adopted',
    safetyCheck: { performed: false, reason: 'external-worktree', worktreeWillRemain: true },
  };
  const externalStdout = [];
  daemonClient.invokeDaemon = async () => external;
  console.log = line => externalStdout.push(String(line));
  try {
    await runPanesArchive(parseRunpaneArgs(['panes', 'archive', '--pane', 'session-2', '--yes', '--json']));
    await runPanesArchive(parseRunpaneArgs(['panes', 'archive', '--pane', 'session-2', '--yes']));
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }
  assert.deepStrictEqual(JSON.parse(externalStdout[0]), external);
  const skipLine = 'Safety check skipped: external-worktree; the worktree stays on disk.';
  assertIncludes(externalStdout.slice(1).join('\n'), skipLine);
  const pythonExternal = runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

result = json.loads(${JSON.stringify(JSON.stringify(external))})
local_control.invoke_daemon = lambda channel, args, **kwargs: result
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    local_control.run_panes_archive(parse_args(["panes", "archive", "--pane", "session-2", "--yes"]))
print(stdout.getvalue())
`);
  assertIncludes(pythonExternal, skipLine);

  // A cleanup that left the folder behind never reads as success: stdout stays empty, stderr says what is left and why.
  const leftBehind = {
    ok: false,
    paneId: 'session-3',
    archived: true,
    forced: false,
    worktreeCleanup: 'failed',
    cleanupError: 'Something still has a file open in /repo/worktrees/held, so the folder is still on disk (EPERM).',
    remainingPath: '/repo/worktrees/held',
    worktreePath: '/repo/worktrees/held',
    safetyCheck: { performed: true },
  };
  const failedLines = [
    'Archived pane session-3, but its worktree folder was not removed: /repo/worktrees/held is still on disk.',
    leftBehind.cleanupError,
    "Next: open the archive icon at the bottom of Pane's sidebar and choose Retry cleanup on the Pane's row.",
  ];
  // The worktree is gone and a later step failed: no folder is named.
  const afterRemoval = { ...leftBehind, paneId: 'session-4', cleanupError: 'EPERM: operation not permitted, unlink', remainingPath: undefined };
  const afterRemovalLine = 'Archived pane session-4, but its cleanup did not finish.';
  for (const [failed, expected] of [[leftBehind, failedLines], [afterRemoval, [afterRemovalLine, afterRemoval.cleanupError, failedLines[2]]]]) {
    const wire = JSON.parse(JSON.stringify(failed));
    const out = [];
    const err = [];
    const originalConsoleError = console.error;
    const originalExitCode = process.exitCode;
    daemonClient.invokeDaemon = async () => wire;
    console.log = line => out.push(String(line));
    console.error = line => err.push(String(line));
    try {
      await runPanesArchive(parseRunpaneArgs(['panes', 'archive', '--pane', failed.paneId, '--yes'])).catch(() => undefined);
    } finally {
      daemonClient.invokeDaemon = originalInvokeDaemon;
      console.log = originalConsoleLog;
      console.error = originalConsoleError;
      process.exitCode = originalExitCode;
    }
    assert.deepStrictEqual(out, []);
    assert.deepStrictEqual(err.slice(0, 3), expected);
    const pythonFailed = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

result = json.loads(${JSON.stringify(JSON.stringify(wire))})
local_control.invoke_daemon = lambda channel, args, **kwargs: result
stdout = io.StringIO()
stderr = io.StringIO()
with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
    try:
        local_control.run_panes_archive(parse_args(["panes", "archive", "--pane", ${JSON.stringify(failed.paneId)}, "--yes"]))
    except SystemExit:
        pass
print(json.dumps({"stdout": stdout.getvalue(), "stderr": stderr.getvalue().splitlines()}))
`));
    assert.strictEqual(pythonFailed.stdout, '');
    assert.deepStrictEqual(pythonFailed.stderr.slice(0, 3), expected);
  }
}

async function checkPaneRenameParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runPanesRename } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const calls = [];
  const stdout = [];

  daemonClient.invokeDaemon = async (channel, args) => {
    calls.push({ channel, request: args[0] });
    return {
      ok: true,
      dryRun: args[0].dryRun ? true : undefined,
      pane: { paneId: args[0].paneId, name: args[0].name },
    };
  };
  console.log = (line) => stdout.push(String(line));

  try {
    await runPanesRename(parseRunpaneArgs(['panes', 'rename', '--pane', 'session-1', '--name', '  renamed pane  ', '--yes', '--json']));
    await runPanesRename(parseRunpaneArgs(['panes', 'rename', '--pane', 'session-1', '--name', 'preview', '--dry-run', '--json']));
    await assert.rejects(
      runPanesRename(parseRunpaneArgs(['panes', 'rename', '--pane', 'session-1', '--name', 'renamed pane'])),
      /Rerun with --yes in non-interactive shells/,
    );
    await assert.rejects(
      runPanesRename(parseRunpaneArgs(['panes', 'rename', '--pane', 'session-1', '--name', '   ', '--yes'])),
      /non-empty --name/,
    );
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  assert.deepStrictEqual(calls, [{
    channel: 'runpane:panes:rename',
    request: { paneId: 'session-1', name: 'renamed pane' }
  }, {
    channel: 'runpane:panes:rename',
    request: { paneId: 'session-1', name: 'preview', dryRun: true }
  }]);

  const pythonOutput = runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

calls = []
def fake_invoke(channel, args, **kwargs):
    calls.append({"channel": channel, "request": args[0]})
    return {"ok": True, **({"dryRun": True} if args[0].get("dryRun") else {}), "pane": {"paneId": args[0]["paneId"], "name": args[0]["name"]}}

local_control.invoke_daemon = fake_invoke
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    local_control.run_panes_rename(parse_args(["panes", "rename", "--pane", "session-1", "--name", "  renamed pane  ", "--yes", "--json"]))
    local_control.run_panes_rename(parse_args(["panes", "rename", "--pane", "session-1", "--name", "preview", "--dry-run", "--json"]))

refused = False
try:
    local_control.run_panes_rename(parse_args(["panes", "rename", "--pane", "session-1", "--name", "renamed pane"]))
except ValueError as error:
    refused = "Rerun with --yes in non-interactive shells" in str(error)

empty_rejected = False
try:
    local_control.run_panes_rename(parse_args(["panes", "rename", "--pane", "session-1", "--name", "   ", "--yes"]))
except ValueError as error:
    empty_rejected = "non-empty --name" in str(error)

print(json.dumps({"calls": calls, "stdout": stdout.getvalue().splitlines(), "refused": refused, "emptyRejected": empty_rejected}))
`);
  const python = JSON.parse(pythonOutput);
  assert.deepStrictEqual(python.calls, calls);
  const parseJsonObjects = (lines) => JSON.parse(`[${lines.join('\n').replace(/}\n{/g, '},{')}]`);
  assert.deepStrictEqual(parseJsonObjects(python.stdout), parseJsonObjects(stdout));
  assert.strictEqual(python.refused, true);
  assert.strictEqual(python.emptyRejected, true);
}

async function checkRepoSettingsParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runReposGet, runReposUpdate } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const settingsFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-repo-settings-')), 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify({ runScript: 'from file', worktreeFolder: '../wt', systemPrompt: null, envVars: { set: [{ key: 'FROM_FILE', source: 'plain', value: '1' }], remove: ['OLD'] } }));
  const script = (command, source) => ({ command, source });
  const settings = {
    name: 'Cura',
    path: '/repo/cura',
    currentBranch: 'main',
    worktreeFolder: null,
    openIdeCommand: 'cursor .',
    systemPrompt: null,
    configFile: 'conductor.json',
    buildScript: { value: 'pnpm install', fallback: script('conductor setup', 'conductor.json'), effective: script('pnpm install', 'Project Settings') },
    runScript: { value: null, fallback: script('pnpm dev\npnpm worker', 'conductor.json'), effective: script('pnpm dev\npnpm worker', 'conductor.json') },
    archiveScript: { value: null, fallback: null, effective: null },
    envVars: [
      { key: 'API_URL', source: 'plain', value: 'https://api.test' },
      { key: 'GH_TOKEN', source: 'keychain', service: 'gh', account: 'me' },
      { key: 'STRIPE_KEY', source: 'secret', project: 'stripe', name: 'STRIPE_SECRET_KEY' },
    ],
  };
  const stripeVar = { key: 'STRIPE_KEY', source: 'secret', project: 'stripe', name: 'STRIPE_SECRET_KEY' };
  const repo = { id: 7, name: 'Cura', path: '/repo/cura', active: false, sessionCount: 0 };
  const respond = (channel, request) => {
    if (channel === 'runpane:repos:get') return { ok: true, repo, settings };
    const result = { ok: true, changed: Object.keys(request.settings), repo, settings };
    if (request.dryRun) result.dryRun = true;
    return result;
  };
  const runs = [
    ['repos', 'get', '--repo', 'Cura', '--json'],
    ['repos', 'get'],
    ['repos', 'update', '--repo', 'Cura', '--build-script', 'pnpm install', '--run-script', 'pnpm dev\npnpm worker', '--clear', 'archive-script,system-prompt', '--yes', '--json'],
    ['repos', 'update', '--repo', '7', '--from-json', settingsFile, '--run-script', 'from flag', '--name', '  Cura Monorepo ', '--dry-run'],
    // A value may start with "-" (a Markdown bullet), and an empty value clears.
    ['repos', 'update', '--repo', 'Cura', '--system-prompt', '- Use pnpm', '--run-script', '', '--dry-run', '--json'],
    // --env replaces --from-json's set and keeps its remove; repeated --env arrays join.
    ['repos', 'update', '--repo', 'Cura', '--from-json', settingsFile, '--env', JSON.stringify([stripeVar]), '--env', '[]', '--dry-run', '--json'],
    ['repos', 'update', '--repo', 'Cura', '--env-remove', 'OLD,STALE', '--yes', '--json'],
  ];
  const failures = [
    [['repos', 'update', '--repo', 'Cura', '--run-script', 'pnpm dev'], /needs confirmation/],
    [['repos', 'update', '--repo', 'Cura', '--yes'], /at least one setting/],
    [['repos', 'update', '--build-script', 'pnpm install', '--yes'], /requires --repo/],
    [['repos', 'update', '--repo', 'Cura', '--clear', 'bogus', '--yes'], /Unknown setting "bogus" for --clear/],
    [['repos', 'update', '--repo', 'Cura', '--env', '{"key":"A"}', '--yes'], /--env must be a JSON array of variables/],
    [['repos', 'update', '--repo', 'Cura', '--run-script', 'pnpm dev', '--clear', 'run-script', '--yes'], /both sets and clears run-script/],
    [['repos', 'update', '--repo', 'Cura', '--run-script', '--json', '--yes'], /--run-script requires a value/],
  ];

  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const calls = [];
  const stdout = [];
  const errors = [];
  daemonClient.invokeDaemon = async (channel, args) => {
    calls.push({ channel, request: args[0] });
    return respond(channel, args[0]);
  };
  console.log = (line) => stdout.push(String(line));
  try {
    for (const argv of runs) {
      const parsed = parseRunpaneArgs(argv);
      await (parsed.command === 'repos get' ? runReposGet(parsed) : runReposUpdate(parsed));
    }
    for (const [argv] of failures) {
      try {
        await runReposUpdate(parseRunpaneArgs(argv));
        errors.push('');
      } catch (error) {
        errors.push(error.message);
      }
    }
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  assert.deepStrictEqual(calls, [
    { channel: 'runpane:repos:get', request: { repo: 'Cura' } },
    { channel: 'runpane:repos:get', request: {} },
    {
      channel: 'runpane:repos:update',
      request: { repo: 'Cura', settings: { buildScript: 'pnpm install', runScript: 'pnpm dev\npnpm worker', archiveScript: null, systemPrompt: null } },
    },
    {
      channel: 'runpane:repos:update',
      request: {
        repo: '7',
        settings: { runScript: 'from flag', worktreeFolder: '../wt', systemPrompt: null, envVars: { set: [{ key: 'FROM_FILE', source: 'plain', value: '1' }], remove: ['OLD'] }, name: 'Cura Monorepo' },
        dryRun: true,
      },
    },
    {
      channel: 'runpane:repos:update',
      request: { repo: 'Cura', settings: { runScript: '', systemPrompt: '- Use pnpm' }, dryRun: true },
    },
    {
      channel: 'runpane:repos:update',
      request: { repo: 'Cura', settings: { runScript: 'from file', worktreeFolder: '../wt', systemPrompt: null, envVars: { set: [stripeVar], remove: ['OLD'] } }, dryRun: true },
    },
    {
      channel: 'runpane:repos:update',
      request: { repo: 'Cura', settings: { envVars: { remove: ['OLD', 'STALE'] } } },
    },
  ]);
  failures.forEach(([argv, pattern], index) => assert.match(errors[index], pattern, argv.join(' ')));
  const human = stdout.slice(stdout.findIndex((line) => line.startsWith('7\tCura')));
  assertIncludes(human.join('\n'), 'Build script (Project Settings, overrides conductor.json): pnpm install');
  assertIncludes(human.join('\n'), 'Run script (from conductor.json):\n    pnpm dev\n    pnpm worker');
  assertIncludes(human.join('\n'), 'Archive script: not set');
  assertIncludes(human.join('\n'), 'Environment variables:\n  API_URL=https://api.test\n  GH_TOKEN from keychain item gh / me\n  STRIPE_KEY from Pane secret stripe/STRIPE_SECRET_KEY');
  assertIncludes(stdout.join('\n'), 'Would update Cura: runScript, worktreeFolder, systemPrompt, envVars, name');

  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import runpane.local_control as local_control
from runpane.cli import parse_args

settings = json.loads(${JSON.stringify(JSON.stringify(settings))})
repo = json.loads(${JSON.stringify(JSON.stringify(repo))})
runs = json.loads(${JSON.stringify(JSON.stringify(runs))})
failures = json.loads(${JSON.stringify(JSON.stringify(failures.map(([argv]) => argv)))})
calls = []
def fake_invoke(channel, args, **kwargs):
    request = args[0]
    calls.append({"channel": channel, "request": request})
    if channel == "runpane:repos:get":
        return {"ok": True, "repo": repo, "settings": settings}
    result = {"ok": True, "changed": list(request["settings"].keys()), "repo": repo, "settings": settings}
    if request.get("dryRun"):
        result["dryRun"] = True
    return result

local_control.invoke_daemon = fake_invoke
stdout = io.StringIO()
errors = []
with contextlib.redirect_stdout(stdout):
    for argv in runs:
        parsed = parse_args(argv)
        (local_control.run_repos_get if parsed.command == "repos get" else local_control.run_repos_update)(parsed)
    for argv in failures:
        try:
            local_control.run_repos_update(parse_args(argv))
            errors.append("")
        except Exception as error:
            errors.append(str(error))
print(json.dumps({"calls": calls, "stdout": stdout.getvalue(), "errors": errors}))
`));
  assert.deepStrictEqual(python.calls, calls);
  assert.strictEqual(python.stdout, `${stdout.join('\n')}\n`);
  failures.forEach(([argv, pattern], index) => assert.match(python.errors[index], pattern, `python ${argv.join(' ')}`));
}

async function checkSecretsParity() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-secrets-'));
  const secret = { project: 'stripe', name: 'STRIPE_SECRET_KEY', updatedAt: '2026-11-04T10:00:00.000Z', machine: 'studio' };
  const references = [
    { project: 'stripe', name: 'STRIPE_LIVE_KEY', reference: 'op://Dev/Stripe/live key', updatedAt: '2026-11-04T11:00:00.000Z', machine: 'studio' },
    { project: 'stripe', name: 'STRIPE_RESTRICTED_KEY', reference: 'op://Dev/Stripe/restricted', updatedAt: '2026-11-04T11:00:00.000Z', machine: 'studio' },
  ];
  const lease = (id, expiresAt) => ({
    id, project: 'stripe', names: ['STRIPE_LIVE_KEY'], grantedAt: '2026-11-04T12:00:00.000Z', expiresAt, requestedBy: 'panel-1', grantedOn: 'studio', memoryOnly: false,
  });
  const listResult = {
    ok: true, secrets: [secret], references, leases: [lease('lease-b', '2026-11-05T15:00:00.000Z'), lease('lease-a', '2026-11-05T12:00:00.000Z')], storage: { kind: 'file', encrypted: false },
  };
  const values = { STRIPE_SECRET_KEY: 'sk_test_canary', WEBHOOK_SECRET: 'whsec_canary' };
  const respond = (frame) => {
    const [request] = frame.args;
    if (frame.channel === 'runpane:secrets:list') return listResult;
    if (frame.channel === 'runpane:secrets:set') return { ok: true, replaced: true, secret: request.sites ? { ...secret, project: request.project, name: request.name, startSites: request.sites } : secret };
    if (frame.channel === 'runpane:secrets:delete') return { ok: true, deleted: { project: request.project, name: request.name } };
    if (frame.channel === 'runpane:secrets:resolve') {
      const names = request.names ?? Object.keys(values);
      return { ok: true, values: Object.fromEntries(names.filter((name) => name in values).map((name) => [name, values[name]])) };
    }
    if (frame.channel === 'runpane:secrets:lease:end') return { ok: true, ended: request.leaseId === 'lease-a' };
    if (request.lease) {
      if (request.lease.names.includes('DECLINED')) return { approved: false };
      return { status: 'leased', project: request.lease.project, names: request.lease.names, leaseId: 'lease-a', expiresAt: '2026-11-05T12:00:00.000Z', machines: ['studio', 'devbox'] };
    }
    return request.secret.name === 'DECLINED' ? { status: 'declined' } : { status: 'saved', project: request.secret.project, name: request.secret.name };
  };
  // A Pane from before leases has no lease:end channel.
  const reply = (frame) => (frame.channel === 'runpane:secrets:lease:end' && frame.args[0].leaseId === 'old-pane'
    ? { error: { code: 'ERR_UNKNOWN_CHANNEL', message: 'Unknown channel runpane:secrets:lease:end' } }
    : { result: respond(frame) });
  // The child reports what it got: the injected variables, each --file's contents and mode, and its own path.
  const probe = [
    'const fs = require("fs");',
    'const file = process.env.WEBHOOK_SECRET;',
    'const mode = process.platform === "win32" ? "n/a" : (fs.statSync(file).mode & 0o777).toString(8);',
    'process.stdout.write(JSON.stringify({ key: process.env.STRIPE_API_KEY, own: process.env.STRIPE_SECRET_KEY ?? null, file: fs.readFileSync(file, "utf8"), mode, path: file }));',
    'process.exit(7);',
  ].join(' ');
  const runs = [
    { args: ['secrets', 'list'] },
    { args: ['secrets', 'list', '--project', 'stripe', '--json'] },
    // One trailing CRLF is dropped; the value travels only in the request.
    { args: ['secrets', 'set', '--project', 'stripe', '--name', 'STRIPE_SECRET_KEY', '--yes'], input: 'sk_test_canary\r\n' },
    { args: ['secrets', 'set', '--project', 'stripe', '--name', 'STRIPE_SECRET_KEY', '--yes', '--json'], input: 'two\nlines\n' },
    { args: ['secrets', 'delete', '--project', 'stripe', '--name', 'STRIPE_SECRET_KEY', '--yes'] },
    { args: ['secrets', 'exec', '--project', 'stripe', '--env', 'STRIPE_API_KEY=STRIPE_SECRET_KEY', '--file', 'WEBHOOK_SECRET', '--', process.execPath, '-e', probe] },
    { args: ['secrets', 'exec', '--project', 'stripe', '--', process.execPath, '-e', 'process.stdout.write(`${process.env.STRIPE_SECRET_KEY} ${process.env.WEBHOOK_SECRET}`)'] },
    { args: ['secrets', 'request', '--project', 'stripe', '--name', 'STRIPE_SECRET_KEY', '--title', 'Stripe test secret key', '--reason', 'Run the webhook tests.'] },
    { args: ['secrets', 'request', '--project', 'stripe', '--name', 'DECLINED', '--title', 'Stripe test secret key', '--reason', 'Run the webhook tests.', '--json'] },
    // Names go before, between or after the options; a repeated name is asked for once.
    { args: ['secrets', 'lease', 'STRIPE_LIVE_KEY', '--project', 'stripe', '--reason', '- the webhook tests', 'STRIPE_RESTRICTED_KEY', 'STRIPE_LIVE_KEY'] },
    { args: ['secrets', 'lease', '--project', 'stripe', 'DECLINED'] },
    { args: ['secrets', 'lease', 'end', '--id', 'lease-a', '--yes'] },
    { args: ['secrets', 'lease', 'end', '--id', 'lease-gone', '--yes', '--json'] },
    { args: ['secrets', 'lease', 'end', '--id', 'old-pane', '--yes', '--json'] },
    // Nothing on stdin: only the website changes.
    { args: ['secrets', 'set', '--project', 'shop', '--name', 'PASSWORD', '--site', 'https://shop.example,https://admin.shop.example', '--yes'], input: '' },
    // An empty website clears the saved one, also next to a new value.
    { args: ['secrets', 'set', '--project', 'shop', '--name', 'PASSWORD', '--site', '', '--yes'], input: 'new_canary' },
  ];
  const outputs = { npm: [], pip: [] };
  const frames = { npm: [], pip: [] };
  try {
    for (const runtime of ['npm', 'pip']) {
      for (const { args, input } of runs) {
        const run = await withFakeDaemon(paneDir, (frame) => {
          frames[runtime].push({ channel: frame.channel, args: frame.args });
          return reply(frame);
        }, () => runCliOnce(runtime, args, paneDir, 20_000, { PANE_SESSION_ID: 'session-1', PANE_PANEL_ID: 'panel-1' }, input));
        outputs[runtime].push({ code: run.code, stdout: lf(run.stdout) });
      }
    }
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
  // --file paths are random; each wrapper must have removed its file once the command exited.
  const EXEC_RUN = 5;
  for (const runtime of ['npm', 'pip']) {
    const report = JSON.parse(outputs[runtime][EXEC_RUN].stdout);
    assert.ok(!fs.existsSync(report.path), `${runtime} secrets exec left its --file file behind`);
    outputs[runtime][EXEC_RUN].stdout = JSON.stringify({ ...report, path: undefined });
  }
  assert.deepStrictEqual(outputs.pip, outputs.npm, 'Python and Node secrets commands printed different output');
  assert.deepStrictEqual(frames.pip, frames.npm, 'Python and Node secrets commands sent different requests');
  const [list, listJson, set, setJson, deleted, exec, execAll, saved, declined, leased, leaseDeclined, ended, notEnded, oldPane, siteOnly] = outputs.npm;
  assert.strictEqual(list.stdout, [
    'stripe/STRIPE_SECRET_KEY  set 2026-11-04T10:00:00.000Z on studio',
    'stripe/STRIPE_LIVE_KEY  from 1Password (op://Dev/Stripe/live key)  leased until 2026-11-05T15:00:00.000Z',
    'stripe/STRIPE_RESTRICTED_KEY  from 1Password (op://Dev/Stripe/restricted)  no lease',
    'This machine has no OS keyring, so its secret values are stored unencrypted in a file only you can read.',
    '',
  ].join('\n'));
  assert.deepStrictEqual(JSON.parse(listJson.stdout), listResult);
  assert.strictEqual(set.stdout, 'Replaced stripe/STRIPE_SECRET_KEY\n');
  assert.deepStrictEqual(JSON.parse(setJson.stdout), { ok: true, replaced: true, secret });
  assert.strictEqual(deleted.stdout, 'Deleted stripe/STRIPE_SECRET_KEY\n');
  assert.strictEqual(exec.code, 7, 'secrets exec returns the child\'s exit code');
  assert.deepStrictEqual(JSON.parse(exec.stdout), {
    key: 'sk_test_canary', own: null, file: 'whsec_canary', mode: process.platform === 'win32' ? 'n/a' : '600',
  });
  assert.deepStrictEqual(execAll, { code: 0, stdout: 'sk_test_canary whsec_canary' });
  assert.deepStrictEqual(saved, { code: 0, stdout: 'Saved as stripe/STRIPE_SECRET_KEY\n' });
  assert.deepStrictEqual(JSON.parse(declined.stdout), { status: 'declined' });
  assert.deepStrictEqual(leased, {
    code: 0,
    stdout: 'Leased stripe/STRIPE_LIVE_KEY, STRIPE_RESTRICTED_KEY until 2026-11-05T12:00:00.000Z on studio, devbox. Lease lease-a. Use them with `runpane secrets exec --project stripe -- <command>`, or on a website with `runpane browser fill`.\n',
  });
  assert.deepStrictEqual(siteOnly, { code: 0, stdout: 'Kept the value of shop/PASSWORD  starts at https://shop.example, https://admin.shop.example\n' });
  assert.deepStrictEqual(leaseDeclined, { code: 0, stdout: 'The person declined the lease.\n' });
  assert.deepStrictEqual(ended, { code: 0, stdout: 'Ended lease lease-a.\n' });
  assert.deepStrictEqual(JSON.parse(notEnded.stdout), { ok: true, ended: false });
  assert.strictEqual(oldPane.code, 1);
  assert.deepStrictEqual(JSON.parse(oldPane.stdout).error, { code: 'SECRET_LEASE_UNSUPPORTED', message: 'This Pane doesn\'t support leases yet. Nothing was ended.', next: 'Update Pane.' });
  assert.deepStrictEqual(frames.npm.map(({ channel, args }) => ({ channel, args })), [
    { channel: 'runpane:secrets:list', args: [{}] },
    { channel: 'runpane:secrets:list', args: [{ project: 'stripe' }] },
    { channel: 'runpane:secrets:set', args: [{ project: 'stripe', name: 'STRIPE_SECRET_KEY', value: 'sk_test_canary' }] },
    { channel: 'runpane:secrets:set', args: [{ project: 'stripe', name: 'STRIPE_SECRET_KEY', value: 'two\nlines' }] },
    { channel: 'runpane:secrets:delete', args: [{ project: 'stripe', name: 'STRIPE_SECRET_KEY' }] },
    { channel: 'runpane:secrets:resolve', args: [{ project: 'stripe', names: ['STRIPE_SECRET_KEY', 'WEBHOOK_SECRET'] }] },
    { channel: 'runpane:secrets:resolve', args: [{ project: 'stripe' }] },
    {
      channel: 'runpane:notify',
      args: [{
        ui: 'secret', title: 'Stripe test secret key', context: 'Run the webhook tests.', secret: { project: 'stripe', name: 'STRIPE_SECRET_KEY' },
        caller: { paneId: 'session-1', panelId: 'panel-1', cwd: rootDir },
      }],
    },
    {
      channel: 'runpane:notify',
      args: [{
        ui: 'secret', title: 'Stripe test secret key', context: 'Run the webhook tests.', secret: { project: 'stripe', name: 'DECLINED' },
        caller: { paneId: 'session-1', panelId: 'panel-1', cwd: rootDir },
      }],
    },
    {
      channel: 'runpane:notify',
      args: [{
        ui: 'approve', title: 'Lease 2 secrets', context: '- the webhook tests', lease: { project: 'stripe', names: ['STRIPE_LIVE_KEY', 'STRIPE_RESTRICTED_KEY'] },
        caller: { paneId: 'session-1', panelId: 'panel-1', cwd: rootDir },
      }],
    },
    {
      channel: 'runpane:notify',
      args: [{ ui: 'approve', title: 'Lease 1 secret', lease: { project: 'stripe', names: ['DECLINED'] }, caller: { paneId: 'session-1', panelId: 'panel-1', cwd: rootDir } }],
    },
    { channel: 'runpane:secrets:lease:end', args: [{ leaseId: 'lease-a' }] },
    { channel: 'runpane:secrets:lease:end', args: [{ leaseId: 'lease-gone' }] },
    { channel: 'runpane:secrets:lease:end', args: [{ leaseId: 'old-pane' }] },
    { channel: 'runpane:secrets:set', args: [{ project: 'shop', name: 'PASSWORD', sites: ['https://shop.example', 'https://admin.shop.example'] }] },
    { channel: 'runpane:secrets:set', args: [{ project: 'shop', name: 'PASSWORD', value: 'new_canary', sites: ['*'] }] },
  ]);
  for (const { stdout } of [...outputs.npm.slice(0, 5), ...outputs.npm.slice(7)]) {
    assert.ok(!stdout.includes('canary'), `runpane printed a secret value: ${stdout}`);
  }

  if (process.platform === 'win32') {
    // npm, pnpm and npx are .cmd shims on Windows: exec finds one on PATH by its bare name and passes arguments literally.
    const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-secrets-shim-'));
    try {
      fs.writeFileSync(path.join(shimDir, 'probe.js'), 'process.stdout.write(JSON.stringify({ args: process.argv.slice(2), key: process.env.STRIPE_SECRET_KEY }));');
      fs.writeFileSync(path.join(shimDir, 'shim-probe.cmd'), `@"${process.execPath}" "%~dp0probe.js" %*\r\n`);
      const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
      const args = ['secrets', 'exec', '--project', 'stripe', '--only', 'STRIPE_SECRET_KEY', '--', 'shim-probe', 'plain', 'a b', 'x&y'];
      for (const runtime of ['npm', 'pip']) {
        const run = await withFakeDaemon(shimDir, (frame) => ({ result: respond(frame) }), () => runCliOnce(runtime, args, shimDir, 20_000, { [pathKey]: `${shimDir};${process.env[pathKey]}` }));
        assert.deepStrictEqual({ code: run.code, stdout: run.stdout }, { code: 0, stdout: '{"args":["plain","a b","x&y"],"key":"sk_test_canary"}' }, `${runtime} secrets exec runs a .cmd shim: ${run.stderr}`);
      }
    } finally {
      fs.rmSync(shimDir, { recursive: true, force: true });
    }
  }

  // Refusals happen before Pane is asked for anything, with the same code, message and next step in both wrappers.
  const refusals = [
    [['secrets', 'exec', '--project', 'stripe', '--env', 'PATH=STRIPE_SECRET_KEY', '--', 'true'], 'SECRET_RESERVED_NAME', undefined, /^PATH is set by Pane itself/],
    [['secrets', 'exec', '--project', 'stripe', '--only', 'PANE_TOKEN', '--', 'true'], 'SECRET_RESERVED_NAME', undefined, /^PANE_TOKEN is set by Pane itself/],
    // Every case is reserved on every platform, since secrets sync to Windows, where Path is PATH.
    [['secrets', 'exec', '--project', 'stripe', '--only', 'path', '--', 'true'], 'SECRET_RESERVED_NAME', undefined, /^path is set by Pane itself/],
    [['secrets', 'exec', '--project', 'stripe', '--only', 'Worktree_Path', '--', 'true'], 'SECRET_RESERVED_NAME', undefined, /^Worktree_Path is set by Pane itself/],
    [['secrets', 'exec', '--project', 'stripe', '--env', 'pane_token=K', '--', 'true'], 'SECRET_RESERVED_NAME', undefined, /^pane_token is set by Pane itself/],
    [['secrets', 'exec', '--project', 'stripe', '--env', 'STRIPE_SECRET_KEY', '--', 'true'], 'SECRET_INVALID', undefined, /^--env must be VAR=NAME/],
    [['secrets', 'exec', '--project', 'stripe', '--only', 'A', '--env', 'A=B', '--', 'true'], 'SECRET_INVALID', undefined, /^A is set twice/],
    [['secrets', 'exec', '--project', 'stripe'], 'SECRET_INVALID', undefined, /needs a command after --/],
    [['secrets', 'exec', '--', 'true'], 'SECRET_INVALID', undefined, /requires --project/],
    [['secrets', 'set', '--project', 'stripe', '--name', 'K', '--yes'], 'SECRET_INVALID', '\n', /^The value on stdin is empty/],
    [['secrets', 'set', '--project', 'stripe', '--name', 'K'], 'ERR_RUNPANE_CONFIRMATION_REQUIRED', 'value', /needs confirmation/],
    [['secrets', 'request', '--project', 'stripe', '--name', 'K', '--title', 'Key'], 'SECRET_INVALID', undefined, /requires --reason\. Nothing was shown to the person\./],
    [['secrets', 'set', '--project', 'stripe', '--name', 'K', '--value', 'x', '--yes'], 'ERR_RUNPANE_FAILED', '', /Unknown option for secrets set: --value/],
    [['secrets', 'lease', '--project', 'stripe'], 'SECRET_INVALID', undefined, /^runpane secrets lease needs the names of the secrets to lease\. Nothing was shown to the person\./],
    [['secrets', 'lease', '--project', 'stripe', 'GOOD', '9BAD'], 'SECRET_INVALID', undefined, /^"9BAD" is not a valid secret name/],
  ];
  const refusalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-secrets-refusals-'));
  try {
    for (const [args, code, input, pattern] of refusals) {
      const [node, python] = await Promise.all(['npm', 'pip'].map((runtime) => runCliOnce(runtime, [...args.slice(0, 2), '--json', ...args.slice(2)], refusalDir, 20_000, {}, input)));
      assert.strictEqual(node.code, 1, `${args.join(' ')} should fail: ${node.stdout}${node.stderr}`);
      const failure = JSON.parse(node.stdout).error;
      assert.strictEqual(failure.code, code, args.join(' '));
      assert.match(failure.message, pattern);
      assert.deepStrictEqual(JSON.parse(python.stdout).error, failure, `Python and Node refuse ${args.join(' ')} differently`);
    }
  } finally {
    fs.rmSync(refusalDir, { recursive: true, force: true });
  }

  // A teammate's `workspace exec` carries PANE_TEAMMATE_LOGIN; every secrets command refuses it without asking Pane.
  const teammateRefusals = [
    [['secrets', 'list'], 'list them'],
    [['secrets', 'set', '--project', 'stripe', '--name', 'K', '--yes'], 'save one', 'value'],
    [['secrets', 'delete', '--project', 'stripe', '--name', 'K', '--yes'], 'delete one'],
    [['secrets', 'exec', '--project', 'stripe', '--', 'true'], 'run secrets exec'],
    [['secrets', 'request', '--project', 'stripe', '--name', 'K', '--title', 'Key', '--reason', 'Tests.'], 'ask for one'],
    [['secrets', 'lease', '--project', 'stripe', 'K'], 'ask for a lease'],
  ];
  const teammateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-secrets-teammate-'));
  try {
    for (const [args, action, input] of teammateRefusals) {
      for (const runtime of ['npm', 'pip']) {
        const asked = [];
        const run = await withFakeDaemon(teammateDir, (frame) => { asked.push(frame.channel); return reply(frame); },
          () => runCliOnce(runtime, [...args.slice(0, 2), '--json', ...args.slice(2)], teammateDir, 20_000, { PANE_TEAMMATE_LOGIN: 'ana@github' }, input));
        assert.strictEqual(run.code, 1, `${runtime} ${args.join(' ')} should refuse a teammate`);
        assert.deepStrictEqual(JSON.parse(run.stdout).error, {
          code: 'SECRET_OWNER_REQUIRED',
          message: `Only this computer's owner can use its Pane secrets, so ana@github cannot ${action}. Nothing was read or changed.`,
          next: 'Ask the owner to do it on their own devices.',
        }, `${runtime} ${args.join(' ')}`);
        assert.deepStrictEqual(asked, [], `${runtime} ${args.join(' ')} asked Pane before refusing a teammate`);
      }
    }
  } finally {
    fs.rmSync(teammateDir, { recursive: true, force: true });
  }

  const { main } = require(npmCli);
  await assert.rejects(main(['workspace', 'studio', 'secrets', 'exec', '--project', 'stripe', '--', 'true']), {
    message: 'runpane secrets exec runs on this machine only. On studio, use: runpane workspace studio exec -- runpane secrets exec --project stripe -- true',
  });
}

async function checkLockParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runLockAcquire, runLockRelease, runLockList } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const originalEnv = { PANE_SESSION_ID: process.env.PANE_SESSION_ID, PANE_PANEL_ID: process.env.PANE_PANEL_ID };
  const lock = {
    name: 'testing-account',
    scope: 'session',
    sessionId: 'orch-1',
    owner: { kind: 'pane', paneId: 'pane-a', panelId: 'panel-a' },
    acquiredAt: '2026-09-27T12:00:00.000Z',
    expiresAt: '2026-09-27T12:30:00.000Z',
    ttlMs: 1_800_000,
  };
  const contended = (timedOut) => ({ ok: false, acquired: false, timedOut, waitedMs: 0, heldBy: lock.owner, expiresAt: lock.expiresAt, lock });
  const scripted = [
    contended(true),
    { ok: true, acquired: true, renewed: false, waitedMs: 0, lock },
    contended(false),
    { ok: true, released: true, forced: true, lock },
    { ok: true, locks: [lock] },
  ];
  const calls = [];
  const codes = [];
  daemonClient.invokeDaemon = async (channel, args) => {
    calls.push({ channel, request: args[0] });
    return scripted[calls.length - 1];
  };
  console.log = () => {};
  const setEnv = (paneId, panelId) => {
    if (paneId) process.env.PANE_SESSION_ID = paneId; else delete process.env.PANE_SESSION_ID;
    if (panelId) process.env.PANE_PANEL_ID = panelId; else delete process.env.PANE_PANEL_ID;
  };

  try {
    setEnv('pane-b', 'panel-b');
    codes.push(await runLockAcquire(parseRunpaneArgs(['lock', 'acquire', '--name', 'testing-account', '--ttl', '30m', '--wait', '250000', '--note', 'call QA', '--json'])));
    setEnv();
    codes.push(await runLockAcquire(parseRunpaneArgs(['lock', 'acquire', '--name', 'testing-account', '--ttl', '90s', '--note', 'nightly QA', '--json'])));
    codes.push(await runLockRelease(parseRunpaneArgs(['lock', 'release', '--name', 'testing-account', '--force', '--session', 'Release QA', '--json'])));
    codes.push(await runLockList(parseRunpaneArgs(['lock', 'list', '--session', 'Release QA', '--json'])));
    await assert.rejects(
      runLockAcquire(parseRunpaneArgs(['lock', 'acquire', '--name', 'testing-account', '--ttl', '30m'])),
      /pass --note/,
    );
    assert.throws(() => parseRunpaneArgs(['lock', 'acquire', '--name', 'x', '--ttl', '30']), /between 1s and 24h/);
    assert.throws(() => parseRunpaneArgs(['lock', 'acquire', '--name', 'x', '--ttl', '30 minutes']), /duration such as/);
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
    setEnv(originalEnv.PANE_SESSION_ID, originalEnv.PANE_PANEL_ID);
  }

  assert.deepStrictEqual(codes, [0, 1, 0, 0]);
  const acquireRequest = { name: 'testing-account', ttlMs: 1_800_000, note: 'call QA', owner: { paneId: 'pane-b', panelId: 'panel-b' } };
  assert.deepStrictEqual(calls.map((call) => call.channel), [
    'runpane:locks:acquire',
    'runpane:locks:acquire',
    'runpane:locks:acquire',
    'runpane:locks:release',
    'runpane:locks:list',
  ]);
  assert.deepStrictEqual(calls[0].request, { ...acquireRequest, waitMs: 120_000 });
  assert.deepStrictEqual(calls[1].request, { ...acquireRequest, waitMs: 120_000 });
  assert.deepStrictEqual(calls[2].request, { name: 'testing-account', ttlMs: 90_000, note: 'nightly QA', owner: { label: 'nightly QA' }, waitMs: 0 });
  assert.deepStrictEqual(calls[3].request, { name: 'testing-account', force: true, sessionId: 'Release QA', owner: {} });
  assert.deepStrictEqual(calls[4].request, { sessionId: 'Release QA' });

  const pythonOutput = runPythonSnippet(`
import contextlib
import io
import json
import os
import sys
import runpane.local_control as local_control
from runpane.cli import parse_args

scripted = json.loads(sys.stdin.read())
calls = []
def fake_invoke(channel, args, **kwargs):
    calls.append({"channel": channel, "request": args[0]})
    return scripted[len(calls) - 1]

def set_env(pane_id=None, panel_id=None):
    for key, value in (("PANE_SESSION_ID", pane_id), ("PANE_PANEL_ID", panel_id)):
        if value:
            os.environ[key] = value
        else:
            os.environ.pop(key, None)

local_control.invoke_daemon = fake_invoke
codes = []
with contextlib.redirect_stdout(io.StringIO()):
    set_env("pane-b", "panel-b")
    codes.append(local_control.run_lock_acquire(parse_args(["lock", "acquire", "--name", "testing-account", "--ttl", "30m", "--wait", "250000", "--note", "call QA", "--json"])))
    set_env()
    codes.append(local_control.run_lock_acquire(parse_args(["lock", "acquire", "--name", "testing-account", "--ttl", "90s", "--note", "nightly QA", "--json"])))
    codes.append(local_control.run_lock_release(parse_args(["lock", "release", "--name", "testing-account", "--force", "--session", "Release QA", "--json"])))
    codes.append(local_control.run_lock_list(parse_args(["lock", "list", "--session", "Release QA", "--json"])))

errors = []
try:
    local_control.run_lock_acquire(parse_args(["lock", "acquire", "--name", "testing-account", "--ttl", "30m"]))
except ValueError as error:
    errors.append("pass --note" in str(error))
for ttl, expected in (("30", "between 1s and 24h"), ("30 minutes", "duration such as")):
    try:
        parse_args(["lock", "acquire", "--name", "x", "--ttl", ttl])
    except ValueError as error:
        errors.append(expected in str(error))

print(json.dumps({"calls": calls, "codes": codes, "errors": errors}))
`, JSON.stringify(scripted));
  const python = JSON.parse(pythonOutput);
  assert.deepStrictEqual(python.calls, calls);
  assert.deepStrictEqual(python.codes, codes);
  assert.deepStrictEqual(python.errors, [true, true, true]);
}

/** Both wrappers send the same loops requests: --repo resolves through the daemon, --session passes through, update merges onto the saved loop. */
async function checkLoopsParity() {
  const { decodeBoundary } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'boundaryDecoder.js'));
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const localControl = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const loop = {
    id: 'loop-1', name: 'nightly', projectId: 7, cron: '0 3 * * *', agent: 'claude', initialInput: 'Sweep',
    enabled: true, createdAtMs: 1, nextRunAtMs: 2, scheduleText: 'Daily at 3:00 AM', runs: [],
  };
  const failedRun = { id: 'run-1', loopId: 'loop-1', slotAtMs: 3, trigger: 'manual', status: 'failed', error: 'boom', sessionId: null };
  const warnedRun = { ...failedRun, id: 'run-2', status: 'started', error: 'Stopped at the trust prompt.', sessionId: 'pane-2' };
  const repoList = { ok: true, repo: { id: 7, name: 'Pane', path: '/repo', active: true, sessionCount: 0 }, panes: [] };
  const sessionLoop = {
    id: 'loop-2', name: 'triage', orchestrationSessionId: '__orchestration_session_a', cron: '0 9 * * *', agent: 'claude', initialInput: 'Triage',
    enabled: true, createdAtMs: 1, nextRunAtMs: 2, scheduleText: 'Daily at 9:00 AM', runs: [],
  };
  const sessionRun = { ...failedRun, id: 'run-3', loopId: 'loop-2', status: 'started', error: null };
  const sessionList = {
    ok: true,
    sessions: [{
      id: '__orchestration_session_a', name: 'Inbox', agent: 'claude', internalSessionId: 'owner',
      panelIds: { claude: 'claude-panel', codex: 'codex-panel', cursor: 'cursor-panel' },
      goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [], associations: [],
      activity: [], revision: 1, createdAt: '2026-10-06T03:00:00Z', updatedAt: '2026-10-06T03:00:00Z',
    }],
  };
  const scripted = [
    repoList, { ok: true, loop },
    { ok: true, loops: [loop] }, { ok: true, loop: { ...loop, cron: '0 4 * * *' } },
    repoList, { ok: true, scheduleText: 'Daily at 3:00 AM', nextRunAtMs: 2 },
    { ok: true, loop: { ...loop, runs: [failedRun] } },
    { ok: true, loop: { ...loop, enabled: false, nextRunAtMs: null } },
    { ok: true, loop },
    { ok: true, deleted: 'loop-1' },
    { ok: true, loops: [{ ...loop, runs: [warnedRun] }] }, { ok: true, repos: [repoList.repo] },
    { ok: true, loop: { ...loop, runs: [warnedRun] } },
    { ok: true, loop: sessionLoop },
    { ok: true, loops: [loop] }, { ok: true, loop: sessionLoop },
    { ok: true, loops: [sessionLoop] },
    { ok: true, loops: [sessionLoop] }, sessionList,
    { ok: true, loop: { ...sessionLoop, runs: [sessionRun] } }, sessionList,
    { throws: 'No loop has id loop-9. Nothing was changed.' },
  ];
  const argvs = [
    ['loops', 'create', '--repo', 'active', '--name', 'nightly', '--cron', '0 3 * * *', '--agent', 'claude', '--prompt', 'Sweep', '--yes', '--json'],
    ['loops', 'update', '--loop', 'loop-1', '--cron', '0 4 * * *', '--tool-command', 'agent-farm run sweep', '--yes', '--json'],
    ['loops', 'create', '--repo', 'active', '--name', 'nightly', '--cron', '0 3 * * *', '--agent', 'codex', '--paused', '--dry-run', '--json'],
    ['loops', 'run', '--loop', 'loop-1', '--yes', '--json'],
    ['loops', 'pause', '--loop', 'loop-1', '--yes', '--json'],
    ['loops', 'resume', '--loop', 'loop-1', '--yes', '--json'],
    ['loops', 'delete', '--loop', 'loop-1', '--yes', '--json'],
    // Plain text: a run started with a warning needs attention.
    ['loops', 'list'],
    ['loops', 'run', '--loop', 'loop-1', '--yes'],
    // Session loops: --session passes through, and replaces the repo on update.
    ['loops', 'create', '--session', 'new', '--name', 'triage', '--cron', '0 9 * * *', '--agent', 'claude', '--prompt', 'Triage', '--yes', '--json'],
    ['loops', 'update', '--loop', 'loop-1', '--session', 'Inbox', '--yes', '--json'],
    ['loops', 'list', '--json'],
    ['loops', 'list'],
    ['loops', 'run', '--loop', 'loop-2', '--yes'],
  ];
  const handlers = {
    'loops create': localControl.runLoopsSave,
    'loops update': localControl.runLoopsSave,
    'loops run': localControl.runLoopsRun,
    'loops pause': (parsed) => localControl.runLoopsSetEnabled(parsed, false),
    'loops resume': (parsed) => localControl.runLoopsSetEnabled(parsed, true),
    'loops delete': localControl.runLoopsDelete,
    'loops list': localControl.runLoopsList,
  };
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const calls = [];
  const codes = [];
  daemonClient.invokeDaemon = async (channel, args, schema) => {
    calls.push({ channel, args });
    const response = scripted[calls.length - 1];
    if (response.throws) throw new Error(response.throws);
    return decodeBoundary(response, schema);
  };
  const lines = [];
  console.log = (line) => { lines.push(line); };
  try {
    for (const argv of argvs) {
      const parsed = parseRunpaneArgs(argv);
      codes.push(await handlers[parsed.command](parsed));
    }
    await assert.rejects(localControl.runLoopsRun(parseRunpaneArgs(['loops', 'run', '--loop', 'loop-9', '--yes'])), /No loop has id loop-9/);
    await assert.rejects(localControl.runLoopsSave(parseRunpaneArgs(['loops', 'create', '--repo', 'active', '--name', 'x', '--cron', '0 3 * * *', '--agent', 'claude', '--tool-command', 'x'])), /takes either --agent or --tool-command, not both/);
    await assert.rejects(localControl.runLoopsSave(parseRunpaneArgs(['loops', 'create', '--repo', 'active', '--name', 'x', '--cron', '0 3 * * *', '--agent', 'opencode'])), /Loops run claude, codex, cursor/);
    await assert.rejects(localControl.runLoopsSave(parseRunpaneArgs(['loops', 'create', '--repo', 'active', '--session', 'new', '--name', 'x', '--cron', '0 3 * * *', '--agent', 'claude'])), /takes either --repo or --session, not both/);
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  assert.deepStrictEqual(codes, [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepStrictEqual(calls, [
    { channel: 'runpane:panes:list', args: [{ repo: 'active' }] },
    { channel: 'runpane:loops:save', args: [{ name: 'nightly', projectId: 7, cron: '0 3 * * *', agent: 'claude', initialInput: 'Sweep', enabled: true }] },
    { channel: 'runpane:loops:list', args: [] },
    { channel: 'runpane:loops:save', args: [{ id: 'loop-1', name: 'nightly', projectId: 7, cron: '0 4 * * *', toolCommand: 'agent-farm run sweep', initialInput: 'Sweep', enabled: true }] },
    { channel: 'runpane:panes:list', args: [{ repo: 'active' }] },
    { channel: 'runpane:loops:preview', args: [{ cron: '0 3 * * *' }] },
    { channel: 'runpane:loops:run-now', args: [{ loopId: 'loop-1' }] },
    { channel: 'runpane:loops:set-enabled', args: [{ loopId: 'loop-1', enabled: false }] },
    { channel: 'runpane:loops:set-enabled', args: [{ loopId: 'loop-1', enabled: true }] },
    { channel: 'runpane:loops:delete', args: [{ loopId: 'loop-1' }] },
    { channel: 'runpane:loops:list', args: [] },
    { channel: 'runpane:repos:list', args: [] },
    { channel: 'runpane:loops:run-now', args: [{ loopId: 'loop-1' }] },
    { channel: 'runpane:loops:save', args: [{ name: 'triage', orchestrationSessionId: 'new', cron: '0 9 * * *', agent: 'claude', initialInput: 'Triage', enabled: true }] },
    { channel: 'runpane:loops:list', args: [] },
    { channel: 'runpane:loops:save', args: [{ id: 'loop-1', name: 'nightly', orchestrationSessionId: 'Inbox', cron: '0 3 * * *', agent: 'claude', initialInput: 'Sweep', enabled: true }] },
    { channel: 'runpane:loops:list', args: [] },
    { channel: 'runpane:loops:list', args: [] },
    { channel: 'runpane:sessions:list', args: [] },
    { channel: 'runpane:loops:run-now', args: [{ loopId: 'loop-2' }] },
    { channel: 'runpane:sessions:list', args: [] },
    { channel: 'runpane:loops:run-now', args: [{ loopId: 'loop-9' }] },
  ]);

  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import sys
import runpane.local_control as local_control
from runpane.cli import COMMAND_HANDLERS, parse_args

data = json.loads(sys.stdin.read())
scripted = data["scripted"]
calls = []
def fake_invoke(channel, args=None, **kwargs):
    calls.append({"channel": channel, "args": args or []})
    response = scripted[len(calls) - 1]
    if "throws" in response:
        raise local_control.PaneDaemonClientError(response["throws"], "ERR_LOOP_NOT_FOUND", "")
    return response

local_control.invoke_daemon = fake_invoke
codes = []
errors = []
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    for argv in data["argvs"]:
        parsed = parse_args(argv)
        codes.append(COMMAND_HANDLERS[parsed.command](parsed, {}))
    for argv in (
        ["loops", "run", "--loop", "loop-9", "--yes"],
        ["loops", "create", "--repo", "active", "--name", "x", "--cron", "0 3 * * *", "--agent", "claude", "--tool-command", "x"],
        ["loops", "create", "--repo", "active", "--name", "x", "--cron", "0 3 * * *", "--agent", "opencode"],
        ["loops", "create", "--repo", "active", "--session", "new", "--name", "x", "--cron", "0 3 * * *", "--agent", "claude"],
    ):
        try:
            parsed = parse_args(argv)
            COMMAND_HANDLERS[parsed.command](parsed, {})
        except Exception as error:
            errors.append(str(error))
print(json.dumps({"calls": calls, "codes": codes, "errors": errors, "stdout": stdout.getvalue()}))
`, JSON.stringify({ scripted, argvs })));
  assert.deepStrictEqual(python.calls, calls);
  assert.deepStrictEqual(python.codes, codes);
  // Both wrappers print the same --json bytes.
  assert.strictEqual(python.stdout, lines.map((line) => `${line}\n`).join(''));
  assert.match(python.errors[0], /No loop has id loop-9/);
  assert.match(lines[7], /^nightly \(loop-1\) · Pane · Daily at 3:00 AM · next run .+ · last needs attention /);
  assert.strictEqual(lines[8], 'Started a run of nightly in Pane pane-2; it needs attention: Stopped at the trust prompt.');
  // A Session loop's JSON carries orchestrationSessionId and no projectId, after the required fields.
  assert.strictEqual(lines[11], '{\n  "ok": true,\n  "loops": [\n    {\n      "id": "loop-2",\n      "name": "triage",\n      "cron": "0 9 * * *",\n      "enabled": true,\n      "createdAtMs": 1,\n      "nextRunAtMs": 2,\n      "scheduleText": "Daily at 9:00 AM",\n      "runs": [],\n      "orchestrationSessionId": "__orchestration_session_a",\n      "agent": "claude",\n      "initialInput": "Triage"\n    }\n  ]\n}');
  assert.match(lines[12], /^triage \(loop-2\) · Session Inbox · Daily at 9:00 AM · next run /);
  assert.strictEqual(lines[13], 'Sent a run of triage to Session Inbox.');
  assert.match(python.errors[1], /takes either --agent or --tool-command, not both/);
  assert.match(python.errors[2], /Loops run claude, codex, cursor/);
  assert.match(python.errors[3], /takes either --repo or --session, not both/);
}

/** `runpane reply` and `runpane messages` (T-104): both CLIs send the same daemon requests, print the same bytes, and refuse the same mistakes. */
async function checkMessagesParity() {
  const { decodeBoundary } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'boundaryDecoder.js'));
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runMessages } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'messages.js'));
  const party = (panelId, name, orchestrator) => ({ panelId, paneId: `pane-${panelId}`, sessionId: `session-${panelId}`, name, orchestrator });
  const sender = party('panel-a', 'the "Omni Chat" Session orchestrator', true);
  const receiver = party('panel-caller', 'the "Billing" Session orchestrator', true);
  const original = {
    ref: 'M-12', number: 12, kind: 'message', replyTo: null, sender, receiver, text: 'Is the API frozen?\nAsk Tyler if unsure.', state: 'answered',
    deliveredVia: 'tab', undeliveredReason: null, replies: ['M-13'], createdAt: '2026-11-25T10:00:00.000Z', deliveredAt: '2026-11-25T10:00:01.000Z', answeredAt: '2026-11-25T10:05:00.000Z',
  };
  const reply = { ...original, ref: 'M-13', number: 13, kind: 'reply', replyTo: 'M-12', sender: receiver, receiver: sender, text: 'Yes, until Friday.', state: 'delivered', replies: [], answeredAt: null };
  const queued = { ...reply, state: 'queued', deliveredVia: null, deliveredAt: null };
  const scripted = [
    { ok: true, reply, delivery: 'delivered' },
    { ok: true, reply: queued, delivery: 'queued', next: 'Pane types it at its next prompt.' },
    { ok: true, messages: [reply, original] },
    { ok: true, messages: [] },
    { ok: true, message: original, replies: [reply] },
    { ok: true, message: 'M-12', outcome: 'reply', reply },
    { ok: false, message: 'M-12', outcome: 'timeout', next: 'Wait again.' },
    { ok: true, reply, delivery: 'delivered' },
  ];
  const argvs = [
    ['reply', 'M-12', 'Yes,', 'until', 'Friday.'],
    ['reply', 'm12', 'Yes, until Friday.'],
    ['messages', 'list'],
    ['messages', 'list', '--all', '--limit', '5'],
    ['messages', 'show', '12'],
    ['messages', 'wait', 'M-12', '--timeout', '30m'],
    ['messages', 'wait', 'M-12', '--timeout', '0'],
    ['reply', 'M-12', 'Yes, until Friday.', '--json'],
  ];
  const invalidArgvs = [
    ['reply'],
    ['reply', 'M-12'],
    ['reply', 'twelve', 'hi'],
    ['messages', 'show', 'M-12', 'extra'],
  ];
  const parseErrors = [
    ['messages', 'show', 'M-12', '--await-reply'],
    ['panels', 'submit', '--panel', 'p', '--text', 'x', '--wait', '--await-reply', '--yes'],
    ['messages', 'list', '--timeout', '5m'],
  ];
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const originalPanel = process.env.PANE_PANEL_ID;
  const calls = [];
  const codes = [];
  const errors = [];
  const lines = [];
  process.env.PANE_PANEL_ID = 'panel-caller';
  daemonClient.invokeDaemon = async (channel, args, schema) => {
    calls.push({ channel, args });
    return decodeBoundary(scripted[calls.length - 1], schema);
  };
  console.log = (line) => { lines.push(line); };
  try {
    for (const argv of argvs) codes.push(await runMessages(parseRunpaneArgs(argv)));
    for (const argv of invalidArgvs) {
      try {
        await runMessages(parseRunpaneArgs(argv));
        errors.push(null);
      } catch (error) {
        errors.push(error.message);
      }
    }
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }
  const nodeParseErrors = parseErrors.map((argv) => {
    try {
      parseRunpaneArgs(argv);
      return null;
    } catch (error) {
      return error.message;
    }
  });
  assert.deepStrictEqual(codes, [0, 0, 0, 0, 0, 0, 124, 0]);
  assert.deepStrictEqual(calls.slice(0, 7), [
    { channel: 'runpane:reply', args: [{ message: 'M-12', text: 'Yes, until Friday.', callerPanelId: 'panel-caller' }] },
    { channel: 'runpane:reply', args: [{ message: 'M-12', text: 'Yes, until Friday.', callerPanelId: 'panel-caller' }] },
    { channel: 'runpane:messages:list', args: [{ callerPanelId: 'panel-caller' }] },
    { channel: 'runpane:messages:list', args: [{ callerPanelId: 'panel-caller', all: true, limit: 5 }] },
    { channel: 'runpane:messages:show', args: [{ message: 'M-12' }] },
    { channel: 'runpane:messages:wait', args: [{ message: 'M-12', timeoutMs: 1_800_000 }] },
    { channel: 'runpane:messages:wait', args: [{ message: 'M-12', timeoutMs: 0 }] },
  ]);
  assert.strictEqual(calls.length, argvs.length, 'every mistake is refused before any call');
  assert.ok(errors.every((message) => message?.endsWith('Nothing was sent.')), errors.join('\n'));
  assert.ok(lines.includes('Delivered M-13, the reply to M-12, to the "Omni Chat" Session orchestrator.'), lines.join('\n'));
  assert.ok(lines.includes('reply: M-12 → "Yes, until Friday." (from the "Billing" Session orchestrator) [M-13]'), lines.join('\n'));
  assert.ok(lines.includes('No messages.'));
  assert.match(nodeParseErrors[0], /--await-reply/);
  assert.match(nodeParseErrors[1], /either --wait .* or --await-reply/);
  assert.match(nodeParseErrors[2], /--timeout only applies/);

  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import sys
import runpane.messages as messages
from runpane.cli import COMMAND_HANDLERS, parse_args

data = json.loads(sys.stdin.buffer.read().decode("utf-8"))
scripted = data["scripted"]
calls = []
def fake_invoke(channel, args=None, **kwargs):
    calls.append({"channel": channel, "args": args or []})
    return scripted[len(calls) - 1]

messages.invoke_daemon = fake_invoke
codes = []
errors = []
parse_errors = []
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    for argv in data["argvs"]:
        parsed = parse_args(argv)
        codes.append(COMMAND_HANDLERS[parsed.command](parsed, {}))
    for argv in data["invalidArgvs"]:
        try:
            parsed = parse_args(argv)
            COMMAND_HANDLERS[parsed.command](parsed, {})
            errors.append(None)
        except Exception as error:
            errors.append(str(error))
for argv in data["parseErrors"]:
    try:
        parse_args(argv)
        parse_errors.append(None)
    except Exception as error:
        parse_errors.append(str(error))
sys.stdout.buffer.write(json.dumps({"calls": calls, "codes": codes, "errors": errors, "parseErrors": parse_errors, "stdout": stdout.getvalue()}).encode("utf-8"))
`, JSON.stringify({ scripted, argvs, invalidArgvs, parseErrors })));
  if (originalPanel === undefined) delete process.env.PANE_PANEL_ID;
  else process.env.PANE_PANEL_ID = originalPanel;
  assert.deepStrictEqual(python.calls, calls);
  assert.deepStrictEqual(python.codes, codes);
  assert.deepStrictEqual(python.errors, errors);
  assert.deepStrictEqual(python.parseErrors.map((message) => message !== null), nodeParseErrors.map((message) => message !== null));
  assert.strictEqual(python.stdout, lines.map((line) => `${line}\n`).join(''));
}

/** `runpane todos`: both CLIs send the same daemon requests, print the same bytes, and refuse the same mistakes. */
async function checkTodosParity() {
  const { decodeBoundary } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'boundaryDecoder.js'));
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runTodos } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'todos.js'));
  const { runAgentsStart } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'agentTasks.js'));
  // The daemon may send fields in any order; both CLIs print them in the contract's order.
  const todo = {
    updatedAt: '2026-11-16T10:00:00.000Z', ref: 'T-12', number: 12, title: 'Keyboard sheet — approvals', state: 'in_progress', status: 'working', reason: '',
    parent: null, sessionId: 'session-12', requester: 'you', assignee: null, summary: 'Every shortcut\non one sheet',
    doneWhen: [{ met: true, text: 'Sheet opens with ?' }, { text: 'Approvals answer', met: false }], attachmentCount: 1,
  };
  const queued = { ...todo, status: 'queued', reason: 'devbox is busy · starts when load comes down' };
  const sub = { ...todo, ref: 'T-13', number: 13, title: 'Focus ring', parent: 'T-12', status: 'idle', reason: 'not started', doneWhen: [] };
  const attachment = { id: 3, kind: 'plan', label: 'Plan', target: '/repo/plan.html', machine: 'mac', note: 'Read section 2', addedBy: 'you', source: 'attached', from: null, addedAt: '2026-11-16T09:00:00.000Z' };
  const inherited = { ...attachment, id: 4, kind: 'link', target: 'https://example.com/x', machine: null, note: null, from: 'T-11' };
  const activity = { id: 1, kind: 'message', author: 'claude', body: 'Sheet   done.\nApprovals next.', at: '2026-11-16T09:30:00.000Z' };
  // Snooze times are read in the CLI machine's zone: both CLIs run in Los Angeles here. Two days out at 9:00 AM
  // is always in the future; the daemon's answers carry a past time so "(due now)" prints the same in both.
  const originalTz = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  const laDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(Date.now() + 2 * 24 * 60 * 60 * 1000);
  const snoozeAt = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'todoTimes.js')).readSnoozeTime(`${laDate}T09:00`, Date.now(), 'America/Los_Angeles');
  const snooze = { by: 'Orchestrator', until: '2026-01-01T09:00:00.000-08:00', zone: 'America/Los_Angeles', note: 'Check Sentry\nfor new errors', action: 'agents' };
  const snoozed = { ...todo, state: 'stopped', status: 'snoozed', reason: 'until Thu 9:00 AM · Check Sentry', snooze };
  const scripted = [
    { ok: true, todo },
    { ok: true, todo },
    { ok: true, todo: 'T-12', attachment },
    { ok: true, todo: 'T-12', detached: 3 },
    { ok: true, todo, attachments: [], subTodos: [], activity: [] },
    { ok: true, todo, attachments: [attachment, inherited], subTodos: [sub], activity: [activity] },
    { ok: true, todos: [todo, queued, sub] },
    { ok: true, todos: [] },
    { ok: true, todo: { ...todo, assignee: 'Codex 2' } },
    { ok: true, todo: 'T-12', routedTo: 'person', approvalId: 'Q-7' },
    { ok: true, todo: 'T-12', activityId: 9 },
    { ok: true, todo: { ...todo, state: 'in_review', status: 'waiting' }, approvalId: 'Q-8' },
    { ok: true, todo: { ...todo, state: 'done', status: 'done' } },
    { ok: true, todo: { ...todo, state: 'dropped', status: 'dropped' } },
    { ok: true, todo: 'T-12', archived: ['keyboard-sheet'], kept: [{ name: 'focus-ring', reason: 'unpushed commits' }], sessionArchived: false },
    { ok: true, todo: queued, queued: true },
    { ok: true, todo: { ...todo, state: 'stopped', status: 'idle', reason: 'stopped' } },
    { ok: true, todo: { ...todo, title: 'Renamed' } },
    { ok: true, todo: 'T-12', routedTo: 'requester', approvalId: null },
    { ok: true, todo: snoozed },
    { ok: true, todo: { ...snoozed, snooze: { ...snooze, action: 'remind', zone: 'Europe/London', note: '' } } },
    { ok: true, todo: { ...todo, state: 'in_progress', status: 'working' } },
    { ok: true, todos: [snoozed] },
    { ok: true, todos: [] },
    { ok: true, todo: snoozed, attachments: [], subTodos: [], activity: [] },
    { throws: 'No to-do T-99. Nothing was changed.' },
  ];
  const argvs = [
    ['todos', 'create', 'Keyboard', 'sheet', '--summary', 'Every shortcut', '--done-when', 'Sheet opens', '--done-when=["Approvals","Chat"]', '--parent', 't11', '--repo', 'pane', '--agent', 'claude', '--attach', 'docs/plan.html', '--attach', 'https://example.com/x', '--no-start', '--json'],
    ['todos', 'update', '12', '--check', '1,2', '--uncheck', '3', '--done-when', 'One', '--json'],
    ['todos', 'attach', 'T-12', 'docs/plan.html', '--kind', 'plan', '--label', 'Plan', '--note', 'Read section 2', '--json'],
    ['todos', 'detach', 'T-12', '#3', '--json'],
    ['todos', 'show', 'T-12', '--json'],
    ['todos', 'show', 'T-12'],
    ['todos', 'list'],
    ['todos', 'list', '--all'],
    ['todos', 'assign', 'T-12', '--panel', 'panel-2'],
    ['todos', 'ask', 'T-12', 'Should', 'it', 'list', 'chat?', '--json'],
    ['todos', 'comment', 'T-12', 'Sheet done.', '--escalate'],
    ['todos', 'review', 'T-12', '--no-attachments', 'A config change only', '--json'],
    ['todos', 'done', 'T-12', '--person-said', 'ship it'],
    ['todos', 'drop', 'T-12', '--reason', 'Covered by T-11'],
    ['todos', 'archive', 'T-12'],
    ['todos', 'start', 'T-12'],
    ['todos', 'stop', 'T-12', '--json'],
    ['todos', 'update', 'T-12', '--title', 'Renamed'],
    ['todos', 'ask', 'T-12', 'Which?'],
    ['todos', 'snooze', 'T-12', '--until', `${laDate}T09:00`, '--note', 'Check Sentry', '--json'],
    ['todos', 'snooze', 'T12', '--until', `${laDate} 09:00`, '--remind-me'],
    ['todos', 'wake', 'T-12'],
    ['todos', 'list', '--status', 'snoozed'],
    ['todos', 'list', '--status', 'waiting'],
    ['todos', 'show', 'T-12'],
  ];
  const invalidArgvs = [
    ['todos', 'start', 'T-99'],
    ['todos', 'create', '--summary', 'No title'],
    ['todos', 'show', 'twelve'],
    ['todos', 'show', 'T-12', 'extra'],
    ['todos', 'update', 'T-12'],
    ['todos', 'attach', 'T-12', 'a.html', '--kind', 'poster'],
    ['todos', 'detach', 'T-12', 'x'],
    ['todos', 'ask', 'T-12'],
    ['todos', 'list', 'T-12'],
    ['todos', 'snooze', 'T-12', '--note', 'No time'],
    ['todos', 'snooze', 'T-12', '--until', 'next blue moon'],
    ['todos', 'snooze', 'T-12', '--until', '2020-01-01'],
    ['todos', 'snooze', 'T-12', '--until', '400d'],
    ['todos', 'list', '--status', 'sleepy'],
  ];
  const parseErrors = [
    ['todos', 'update', 'T-12', '--check', '0'],
    ['todos', 'show', 'T-12', '--reason', 'x'],
    ['report', '--state', 'ready', '--parent', 'T-1'],
    ['todos', 'show', 'T-12', '--until', '2h'],
    ['todos', 'wake', 'T-12', '--remind-me'],
    ['todos', 'show', 'T-12', '--status', 'snoozed'],
  ];
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const originalCwd = process.cwd();
  const originalPanel = process.env.PANE_PANEL_ID;
  const calls = [];
  const codes = [];
  const errors = [];
  const lines = [];
  process.env.PANE_PANEL_ID = 'panel-caller';
  process.chdir(rootDir);
  daemonClient.invokeDaemon = async (channel, args, schema) => {
    calls.push({ channel, args });
    const response = scripted[calls.length - 1];
    if (response.throws) throw new Error(response.throws);
    return decodeBoundary(response, schema);
  };
  console.log = (line) => { lines.push(line); };
  try {
    for (const argv of argvs) codes.push(await runTodos(parseRunpaneArgs(argv)));
    for (const argv of invalidArgvs) {
      try {
        await runTodos(parseRunpaneArgs(argv));
        errors.push(null);
      } catch (error) {
        errors.push(error.message);
      }
    }
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }
  const nodeParseErrors = parseErrors.map((argv) => {
    try {
      parseRunpaneArgs(argv);
      return null;
    } catch (error) {
      return error.message;
    }
  });

  assert.deepStrictEqual(codes, argvs.map(() => 0));
  assert.deepStrictEqual(calls.slice(0, 4), [
    { channel: 'runpane:todos:create', args: [{
      title: 'Keyboard sheet', summary: 'Every shortcut', doneWhen: ['Sheet opens', 'Approvals', 'Chat'], parent: 'T-11', project: 'pane', agent: 'claude',
      attach: [path.join(rootDir, 'docs', 'plan.html'), 'https://example.com/x'], start: false, callerPanelId: 'panel-caller',
    }] },
    { channel: 'runpane:todos:update', args: [{ todo: 'T-12', doneWhen: ['One'], check: [1, 2], uncheck: [3], callerPanelId: 'panel-caller' }] },
    { channel: 'runpane:todos:attach', args: [{ todo: 'T-12', target: path.join(rootDir, 'docs', 'plan.html'), kind: 'plan', label: 'Plan', note: 'Read section 2', callerPanelId: 'panel-caller' }] },
    { channel: 'runpane:todos:detach', args: [{ todo: 'T-12', attachment: 3, callerPanelId: 'panel-caller' }] },
  ]);
  assert.deepStrictEqual(calls[6], { channel: 'runpane:todos:list', args: [{}] });
  assert.deepStrictEqual(calls[7], { channel: 'runpane:todos:list', args: [{ all: true }] });
  assert.deepStrictEqual(calls[9].args, [{ todo: 'T-12', question: 'Should it list chat?', callerPanelId: 'panel-caller' }]);
  assert.deepStrictEqual(calls[10].args, [{ todo: 'T-12', body: 'Sheet done.', escalate: true, callerPanelId: 'panel-caller' }]);
  assert.deepStrictEqual(calls.map((entry) => entry.channel).slice(11, 17), ['review', 'done', 'drop', 'archive', 'start', 'stop'].map((verb) => `runpane:todos:${verb}`));
  // Only the daemon's own refusal reached it; every other mistake is refused before any call.
  assert.strictEqual(calls.length, argvs.length + 1);
  assert.strictEqual(errors[0], 'No to-do T-99. Nothing was changed.');
  assert.ok(errors.slice(1).every((message) => message.endsWith('Nothing was changed.')), errors.join('\n'));

  const showText = lines.slice(5, 21).join('\n');
  assert.strictEqual(lines[5], 'Attachments:');
  const showLines = showText.split('\n');
  assert.ok(showLines.includes('  #3  plan  Plan  /repo/plan.html on mac'), showText);
  assert.ok(showLines.includes('  #4  link  Plan  https://example.com/x  (from T-11)'), showText);
  assert.ok(showText.indexOf('Attachments:') < showText.indexOf('T-12  Working  Keyboard sheet — approvals'), 'attachments come first');
  assert.ok(showLines.includes('    [x] 1. Sheet opens with ?'), showText);
  assert.ok(showLines.includes('  T-13  Idle  Focus ring · not started'), showText);
  assert.match(showText, /claude: Sheet done\. Approvals next\.$/m);
  assert.ok(lines.includes('T-12  Queued  Keyboard sheet — approvals · devbox is busy · starts when load comes down'));
  assert.ok(lines.includes('No to-dos. Create one with `runpane todos create "<title>"`.'));
  assert.ok(lines.includes('Asked the requester about T-12.'));
  assert.ok(lines.includes('Kept focus-ring: unpushed commits'));
  // runpane todos snooze, wake and list --status (round 9, T-17).
  const snoozeCalls = calls.slice(19, 25);
  assert.deepStrictEqual(snoozeCalls[0], { channel: 'runpane:todos:snooze', args: [{ todo: 'T-12', until: snoozeAt, zone: 'America/Los_Angeles', note: 'Check Sentry', callerPanelId: 'panel-caller' }] });
  assert.deepStrictEqual(snoozeCalls[1], { channel: 'runpane:todos:snooze', args: [{ todo: 'T-12', until: snoozeAt, zone: 'America/Los_Angeles', remindMe: true, callerPanelId: 'panel-caller' }] });
  assert.deepStrictEqual(snoozeCalls[2], { channel: 'runpane:todos:wake', args: [{ todo: 'T-12', callerPanelId: 'panel-caller' }] });
  assert.deepStrictEqual(snoozeCalls[3], { channel: 'runpane:todos:list', args: [{ status: 'snoozed' }] });
  assert.deepStrictEqual(snoozeCalls[5].channel, 'runpane:todos:show');
  const snoozeJson = JSON.parse(lines.find((line) => line.includes('"snooze"')));
  assert.deepStrictEqual(Object.keys(snoozeJson.todo.snooze), ['until', 'zone', 'note', 'action', 'by']);
  assert.ok(lines.includes('Snoozed T-12 until Thu 1 Jan 2026, 9:00 AM PST (due now, set in Europe/London). Pane raises a reminder card for you then.'), lines.join('\n'));
  assert.ok(lines.includes('Woke T-12  Working  Keyboard sheet — approvals'));
  assert.ok(lines.includes('T-12  Snoozed  Keyboard sheet — approvals · until Thu 9:00 AM · Check Sentry'));
  assert.ok(lines.includes('No to-dos are Waiting on you. Create one with `runpane todos create "<title>"`.'));
  assert.ok(lines.includes('  Snoozed until Thu 1 Jan 2026, 9:00 AM PST (due now) · wakes its agents · set by Orchestrator'));
  assert.ok(lines.includes('  Wake-up note: Check Sentry for new errors'));
  const snoozeErrors = errors.slice(-5);
  assert.match(snoozeErrors[0], /needs --until/);
  assert.match(snoozeErrors[1], /is not a time runpane reads\. It reads an ISO 8601 time/);
  assert.match(snoozeErrors[2], /has already passed/);
  assert.match(snoozeErrors[3], /more than a year away/);
  assert.match(snoozeErrors[4], /--status must be one of: waiting, working, queued, snoozed, idle, done, dropped/);

  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import os
import sys
import runpane.todos as todos
from runpane.cli import COMMAND_HANDLERS, parse_args
from runpane.daemon_client import PaneDaemonClientError

data = json.loads(sys.stdin.buffer.read().decode("utf-8"))
scripted = data["scripted"]
calls = []
def fake_invoke(channel, args=None, **kwargs):
    calls.append({"channel": channel, "args": args or []})
    response = scripted[len(calls) - 1]
    if "throws" in response:
        raise PaneDaemonClientError(response["throws"], "ERR_TODO_NOT_FOUND", "")
    return response

todos.invoke_daemon = fake_invoke
codes = []
errors = []
parse_errors = []
stdout = io.StringIO()
with contextlib.redirect_stdout(stdout):
    for argv in data["argvs"]:
        parsed = parse_args(argv)
        codes.append(COMMAND_HANDLERS[parsed.command](parsed, {}))
    for argv in data["invalidArgvs"]:
        try:
            parsed = parse_args(argv)
            COMMAND_HANDLERS[parsed.command](parsed, {})
            errors.append(None)
        except Exception as error:
            errors.append(str(error))
for argv in data["parseErrors"]:
    try:
        parse_args(argv)
        parse_errors.append(None)
    except Exception as error:
        parse_errors.append(str(error))
sys.stdout.buffer.write(json.dumps({"calls": calls, "codes": codes, "errors": errors, "parseErrors": parse_errors, "stdout": stdout.getvalue()}).encode("utf-8"))
`, JSON.stringify({ scripted, argvs, invalidArgvs, parseErrors })));
  process.chdir(originalCwd);
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
  if (originalPanel === undefined) delete process.env.PANE_PANEL_ID;
  else process.env.PANE_PANEL_ID = originalPanel;

  // Python with no tz database (3.8, or Windows without tzdata) reads and prints snooze times in the
  // machine's local time instead of $TZ. Then only what doesn't depend on the zone is compared.
  const pythonZones = runPythonSnippet('from runpane import todo_times\nprint(todo_times._zone_info("America/Los_Angeles") is not None)') === 'True';
  const clockFree = (text) => (pythonZones || text === null ? text : text.replace(/[^\n]*\d:\d\d [AP]M[^\n]*/g, '<time>'));
  if (!pythonZones) {
    console.log('runpane todos parity: Python has no tz database here; snooze times are compared without their zone');
    for (const call of python.calls.filter((entry) => entry.channel === 'runpane:todos:snooze')) {
      assert.ok(['localtime', 'America/Los_Angeles'].includes(call.args[0].zone), call.args[0].zone);
      assert.ok(Number.isFinite(call.args[0].until), String(call.args[0].until));
      call.args[0].zone = 'America/Los_Angeles';
      call.args[0].until = snoozeAt;
    }
  }
  assert.deepStrictEqual(python.calls, calls);
  assert.deepStrictEqual(python.codes, codes);
  assert.deepStrictEqual(python.errors.map(clockFree), errors.map(clockFree));
  assert.deepStrictEqual(python.parseErrors, nodeParseErrors);
  assert.ok(nodeParseErrors.every((message) => message !== null), nodeParseErrors.join('\n'));
  // Both wrappers print the same bytes, --json included.
  assert.strictEqual(clockFree(python.stdout), clockFree(lines.map((line) => `${line}\n`).join('')));
  assert.strictEqual(JSON.parse(lines[0]).todo.doneWhen[0].text, 'Sheet opens with ?');
  assert.deepStrictEqual(Object.keys(JSON.parse(lines[0]).todo), ['ref', 'number', 'title', 'state', 'status', 'reason', 'parent', 'sessionId', 'requester', 'assignee', 'summary', 'doneWhen', 'attachmentCount', 'updatedAt']);

  // agents start --todo (npm only): the to-do rides in the panels:create request, then goes to the ready tab.
  const startCalls = [];
  const stderr = [];
  const originalConsoleError = console.error;
  const created = {
    ok: true, paneId: 'pane-1', panelId: 'panel-new', title: 'Codex', active: false, focused: false, tool: { title: 'Codex', command: 'codex' },
    readiness: { ok: true }, initialInput: { submitted: true, verifiedSubmitted: true },
  };
  delete process.env.PANE_PANEL_ID;
  for (const assign of [{ ok: true, todo: { ...todo, assignee: 'Codex' } }, { throws: 'No to-do T-12.' }]) {
    const responses = [created, assign];
    daemonClient.invokeDaemon = async (channel, args, schema) => {
      startCalls.push({ channel, args });
      const response = responses.shift();
      if (response.throws) throw new Error(response.throws);
      return channel === 'runpane:panels:create' ? response : decodeBoundary(response, schema);
    };
    console.log = () => {};
    console.error = (line) => { stderr.push(line); };
    try {
      const code = await runAgentsStart(parseRunpaneArgs(['agents', 'start', '--pane', 'pane-1', '--agent', 'codex', '--prompt', 'Review it', '--todo', 'T-12', '--yes', '--json']));
      assert.strictEqual(code, 0, 'a failed assign leaves the start itself a success');
    } finally {
      daemonClient.invokeDaemon = originalInvokeDaemon;
      console.log = originalConsoleLog;
      console.error = originalConsoleError;
    }
  }
  if (originalPanel !== undefined) process.env.PANE_PANEL_ID = originalPanel;
  assert.deepStrictEqual(startCalls.map((entry) => entry.channel), ['runpane:panels:create', 'runpane:todos:assign', 'runpane:panels:create', 'runpane:todos:assign']);
  assert.strictEqual(startCalls[0].args[0].todo, 'T-12');
  assert.deepStrictEqual(startCalls[1].args, [{ todo: 'T-12', panel: 'panel-new' }]);
  assert.strictEqual(stderr.length, 1);
  assert.match(stderr[0], /^Warning: the agent started, but T-12 was not assigned to its tab: No to-do T-12\. Assign it with `runpane todos assign T-12 --panel panel-new`\.$/);
}

/** T-147: todos ask and todos comment --escalate take notify's card flags, checked by notify's parser, in both CLIs alike. */
async function checkTodoCardFlagsParity() {
  const { decodeBoundary } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'boundaryDecoder.js'));
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runTodos } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'todos.js'));
  const choices = '[{"label":"Accept","detail":"Clear error","recommended":true},{"label":"Bundle both","detail":"Two copies"}]';
  const questions = '[{"title":"Profiles off","choices":[{"label":"Error","recommended":true},{"label":"Fallback"}]},{"title":"Release notes","choices":[{"label":"Say so"},{"label":"Skip"}]}]';
  const scripted = [
    { ok: true, todo: 'T-12', routedTo: 'requester', approvalId: null, warnings: ['The question goes to Billing as text in its tab, not as an approval, so --title, --context, --choices and --questions were ignored.'] },
    { ok: true, todo: 'T-12', activityId: 9 },
    { ok: true, todo: 'T-12', routedTo: 'person', approvalId: 'Q-7' },
  ];
  const argvs = [
    ['todos', 'ask', 'T-12', 'Ship 0.3.0 to everyone?', '--title', 'Ship Agent Farm 0.3.0 to everyone?', '--choices', choices, '--json'],
    ['todos', 'comment', 'T-12', 'It bends D-474.', '--escalate', '--title', 'Retire the old profile names?', '--context', 'Old names fail with Profiles off.', '--questions', questions],
    ['todos', 'ask', 'T-12', 'Which?'],
  ];
  const invalidArgvs = [
    ['todos', 'ask', 'T-12', 'Which?', '--choices', '{"label":"not an array"}'],
    ['todos', 'ask', 'T-12', 'Which?', '--choices', choices, '--questions', questions],
    ['todos', 'comment', 'T-12', 'No.', '--escalate', '--title', '  '],
    ['todos', 'comment', 'T-12', 'No.', '--escalate', '--questions', '[{"title":"Only one","choices":[{"label":"A"}]}]'],
  ];
  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const originalStderrWrite = process.stderr.write;
  const originalPanel = process.env.PANE_PANEL_ID;
  const calls = [];
  const codes = [];
  const errors = [];
  const lines = [];
  const stderr = [];
  process.env.PANE_PANEL_ID = 'panel-caller';
  daemonClient.invokeDaemon = async (channel, args, schema) => {
    calls.push({ channel, args });
    return decodeBoundary(scripted[calls.length - 1], schema);
  };
  console.log = (line) => { lines.push(line); };
  process.stderr.write = (chunk) => { stderr.push(String(chunk)); return true; };
  try {
    for (const argv of argvs) codes.push(await runTodos(parseRunpaneArgs(argv)));
    for (const argv of invalidArgvs) {
      try {
        await runTodos(parseRunpaneArgs(argv));
        errors.push(null);
      } catch (error) {
        errors.push(`${error.code}: ${error.message}`);
      }
    }
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
    process.stderr.write = originalStderrWrite;
  }

  assert.deepStrictEqual(codes, [0, 0, 0]);
  assert.deepStrictEqual(calls, [
    { channel: 'runpane:todos:ask', args: [{ todo: 'T-12', question: 'Ship 0.3.0 to everyone?', title: 'Ship Agent Farm 0.3.0 to everyone?', choices: JSON.parse(choices), callerPanelId: 'panel-caller' }] },
    { channel: 'runpane:todos:comment', args: [{ todo: 'T-12', body: 'It bends D-474.', title: 'Retire the old profile names?', context: 'Old names fail with Profiles off.', questions: JSON.parse(questions), escalate: true, callerPanelId: 'panel-caller' }] },
    { channel: 'runpane:todos:ask', args: [{ todo: 'T-12', question: 'Which?', callerPanelId: 'panel-caller' }] },
  ]);
  // Every bad flag is refused before anything reaches Pane, with notify's own code.
  assert.ok(errors.every((message) => message?.startsWith('ERR_NOTIFY_INVALID: ')), errors.join('\n'));
  const ignored = 'The question goes to Billing as text in its tab, not as an approval, so --title, --context, --choices and --questions were ignored.';
  assert.deepStrictEqual(stderr, [`Warning: ${ignored}\n`]);
  assert.deepStrictEqual(JSON.parse(lines[0]).warnings, [ignored]);

  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import os
import sys
import runpane.todos as todos
from runpane.cli import COMMAND_HANDLERS, parse_args

data = json.loads(sys.stdin.buffer.read().decode("utf-8"))
os.environ["PANE_PANEL_ID"] = "panel-caller"
scripted = data["scripted"]
calls = []
def fake_invoke(channel, args=None, **kwargs):
    calls.append({"channel": channel, "args": args or []})
    return scripted[len(calls) - 1]

todos.invoke_daemon = fake_invoke
codes = []
errors = []
stdout = io.StringIO()
stderr = io.StringIO()
with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
    for argv in data["argvs"]:
        parsed = parse_args(argv)
        codes.append(COMMAND_HANDLERS[parsed.command](parsed, {}))
    for argv in data["invalidArgvs"]:
        try:
            parsed = parse_args(argv)
            COMMAND_HANDLERS[parsed.command](parsed, {})
            errors.append(None)
        except Exception as error:
            errors.append(f"{getattr(error, 'code', '')}: {error}")
sys.stdout.buffer.write(json.dumps({"calls": calls, "codes": codes, "errors": errors, "stdout": stdout.getvalue(), "stderr": stderr.getvalue()}).encode("utf-8"))
`, JSON.stringify({ scripted, argvs, invalidArgvs })));
  if (originalPanel === undefined) delete process.env.PANE_PANEL_ID;
  else process.env.PANE_PANEL_ID = originalPanel;
  assert.deepStrictEqual(python.calls, calls);
  assert.deepStrictEqual(python.codes, codes);
  assert.deepStrictEqual(python.errors, errors);
  assert.strictEqual(python.stderr, stderr.join(''));
  assert.strictEqual(python.stdout, `${lines.join('\n')}\n`);
}

/** `sessions overview` carries both a Pane's worker report (#839) and the Session's named locks (#834). */
async function checkOverviewReportsAndLocks() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runSessionsOverview } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const at = '2026-09-27T12:00:00.000Z';
  const report = { state: 'ready', pr: 747, head: 'fc5dce9', summary: 'Tests pass.', reportedAt: at, panelId: 'panel-a' };
  const lock = {
    name: 'testing-account',
    scope: 'session',
    sessionId: 'orch-1',
    owner: { kind: 'pane', paneId: 'pane-a', panelId: 'panel-a' },
    note: 'call QA',
    acquiredAt: at,
    expiresAt: '2026-09-27T12:30:00.000Z',
    ttlMs: 1_800_000,
  };
  const overview = {
    ok: true,
    session: {
      id: 'orch-1',
      name: 'Release QA',
      agent: 'claude',
      internalSessionId: '__orchestration_session_release__',
      panelIds: { claude: 'orch-claude', codex: 'orch-codex', cursor: 'orch-cursor' },
      goal: '',
      context: '',
      decisions: [],
      blockers: [],
      nextAction: '',
      evidence: [],
      outputs: [],
      associations: [{ paneId: 'pane-a', panelIds: [], attachedAt: at }],
      activity: [],
      revision: 1,
      createdAt: at,
      updatedAt: at,
    },
    status: 'idle',
    panes: [{
      paneId: 'pane-a',
      name: 'Worker A',
      archived: false,
      missing: false,
      panels: [{ panelId: 'panel-a', title: 'Claude Code', agentType: 'claude', state: 'idle', initialized: true }],
      report,
    }],
    activity: [],
    refreshedAt: at,
    locks: [lock],
  };
  assert.ok(matchesJsonSchema(overview, contract.jsonSchemas.sessionOverviewResult), 'overview fixture matches the contract schema');

  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const printed = [];
  daemonClient.invokeDaemon = async () => overview;
  console.log = (line) => printed.push(String(line));
  try {
    assert.strictEqual(await runSessionsOverview(parseRunpaneArgs(['sessions', 'overview', '--session', 'Release QA', '--json'])), 0);
    const decoded = JSON.parse(printed.join('\n'));
    assert.deepStrictEqual(decoded.panes[0].report, report);
    assert.deepStrictEqual(decoded.locks, [lock]);
    printed.length = 0;
    assert.strictEqual(await runSessionsOverview(parseRunpaneArgs(['sessions', 'overview', '--session', 'Release QA'])), 0);
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }
  const text = printed.join('\n');
  assertIncludes(text, 'report ready pr#747 fc5dce9 (panel panel-a');
  assertIncludes(text, 'lock testing-account');

  // An OpenCode Session reads like any other; older Pane versions send no opencode panel id.
  const opencodeOverview = structuredClone(overview);
  opencodeOverview.session.agent = 'opencode';
  opencodeOverview.session.panelIds.opencode = 'orch-opencode';
  const { decodeBoundary } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'boundaryDecoder.js'));
  daemonClient.invokeDaemon = async (_channel, _args, schema) => decodeBoundary(opencodeOverview, schema);
  console.log = (line) => printed.push(String(line));
  printed.length = 0;
  try {
    assert.strictEqual(await runSessionsOverview(parseRunpaneArgs(['sessions', 'overview', '--session', 'Release QA', '--json'])), 0);
    assert.deepStrictEqual(JSON.parse(printed.join('\n')).session.panelIds.opencode, 'orch-opencode');
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  const pythonText = runPythonSnippet(`
import json
import sys
import runpane.local_control as local_control
from runpane.cli import parse_args

overview = json.loads(sys.stdin.read())
local_control.invoke_daemon = lambda channel, args, **kwargs: overview
local_control.run_sessions_overview(parse_args(["sessions", "overview", "--session", "Release QA"]))
`, JSON.stringify(overview));
  assertIncludes(pythonText, 'report ready pr#747 fc5dce9 (panel panel-a');
  assertIncludes(pythonText, 'lock testing-account');

  // Each panel carries its own report; a JSON object summary also comes back as `data`, as given.
  const status = { profile: 'implementer', state: 'running', checks: { pass: ['S-1'] } };
  const panelReport = { state: 'ready', pr: 747, head: 'fc5dce9', summary: JSON.stringify(status), reportedAt: at, data: status };
  const withPanelReports = structuredClone(overview);
  withPanelReports.panes[0].panels = [
    { ...overview.panes[0].panels[0], report: panelReport },
    { panelId: 'panel-b', title: 'Reviewer', agentType: 'codex', state: 'working', initialized: true, lastActivityAt: at },
  ];
  assert.ok(matchesJsonSchema(panelReport, contract.jsonSchemas.panelReport), 'panel report fixture matches the contract schema');
  daemonClient.invokeDaemon = async () => withPanelReports;
  console.log = (line) => printed.push(String(line));
  printed.length = 0;
  try {
    assert.strictEqual(await runSessionsOverview(parseRunpaneArgs(['sessions', 'overview', '--session', 'Release QA', '--json'])), 0);
    const decoded = JSON.parse(printed.join('\n'));
    assert.deepStrictEqual(decoded.panes[0].panels[0].report, panelReport);
    assert.deepStrictEqual(decoded.panes[0].report, report);
    printed.length = 0;
    // F-2: JSON keys named __proto__, top level and nested, survive the CLI's decoder and printing.
    const protoSummary = '{"__proto__":{"state":"changed","__proto__":{"deep":true}},"ok":true}';
    withPanelReports.panes[0].panels[0].report = { ...panelReport, summary: protoSummary, data: JSON.parse(protoSummary) };
    assert.strictEqual(await runSessionsOverview(parseRunpaneArgs(['sessions', 'overview', '--session', 'Release QA', '--json'])), 0);
    const protoData = JSON.parse(printed.join('\n')).panes[0].panels[0].report.data;
    assert.ok(Object.hasOwn(protoData, '__proto__'), 'report.data keeps a __proto__ key');
    assert.strictEqual(JSON.stringify(protoData), protoSummary);
    withPanelReports.panes[0].panels[0].report = panelReport;
    printed.length = 0;
    assert.strictEqual(await runSessionsOverview(parseRunpaneArgs(['sessions', 'overview', '--session', 'Release QA'])), 0);
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }
  const panelText = printed.join('\n');
  const pythonPanelText = runPythonSnippet(`
import json
import sys
import runpane.local_control as local_control
from runpane.cli import parse_args

overview = json.loads(sys.stdin.read())
local_control.invoke_daemon = lambda channel, args, **kwargs: overview
local_control.run_sessions_overview(parse_args(["sessions", "overview", "--session", "Release QA"]))
`, JSON.stringify(withPanelReports));
  for (const output of [panelText, pythonPanelText]) {
    assertIncludes(output, `Claude Code (panel panel-a): idle, report ready pr#747 fc5dce9 at ${at}`);
    assertIncludes(output, 'Reviewer (panel panel-b): working');
    assert.ok(!output.includes('Reviewer (panel panel-b): working, report'), 'a panel without a report shows only its state');
  }
  assert.strictEqual(pythonPanelText.replace(/\r\n/g, '\n').trim(), panelText.trim());
}

async function checkMachineParity() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runMachineHealth, runMachineCleanup } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'machine.js'));
  const { decodeBoundary } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'boundaryDecoder.js'));
  const GB = 1024 ** 3;
  const replaced = { kind: 'update-snapshot', tier: 1, modifiedAt: 1, sessionId: null, reason: 'A replaced update snapshot.' };
  const foreignPath = '/pd/sessions.db.before-repair';
  const howToFree = `Delete ${foreignPath} once you no longer need it.`;
  const inventory = {
    scannedAt: 1_763_200_000_000,
    durationMs: 40,
    items: [
      { ...replaced, id: 'update-snapshot:/pd/updates/old', path: '/pd/updates/old', sizeBytes: 1.5 * GB },
      { ...replaced, id: 'update-snapshot:/pd/updates/older', path: '/pd/updates/older', sizeBytes: 524_288 },
      { id: 'agent-temp:/t/a', kind: 'agent-temp', tier: 2, path: '/t/a', sizeBytes: 2048, modifiedAt: 1, sessionId: 's1', reason: 'Agent temp folder of an archived Pane.' },
      { id: `foreign-pane-data:${foreignPath}`, kind: 'foreign-pane-data', tier: 3, path: foreignPath, sizeBytes: 3 * 1024 * 1024, modifiedAt: 1, sessionId: null, reason: 'A database copy in Pane\'s data folder that Pane did not write.', howToFree },
    ],
    panes: [],
    buckets: { paneWorktrees: 0, dependencies: 0, qaAndScratch: 0, agentTemp: 2048, paneData: 0 },
  };
  const snapshot = {
    sampledAt: 1_763_200_000_000,
    platform: 'darwin',
    hostname: 'studio',
    disk: { level: 'warning', volumes: [{ path: '/pd', roles: ['pane-data', 'worktrees'], totalBytes: 500 * GB, freeBytes: 12.25 * GB, level: 'warning' }] },
    memory: { level: 'ok', source: 'macos-pressure', detail: 'normal', totalBytes: 32 * GB, freeBytes: 8 * GB, swapUsedBytes: null },
    cpuPercent: 12,
    app: { rssMB: 400, cpuPercent: 3 },
    panes: [
      { sessionId: 's1', name: 'small', rssMB: 100, cpuPercent: 0, processes: [] },
      { sessionId: 's2', name: 'big', rssMB: 2048, cpuPercent: 12.25, processes: [{ pid: 7 }] },
    ],
    leaks: [{ pid: 7, started: 'x', name: 'node', sessionId: 's2', panelId: null, memoryMB: 1536, growthMB: 512, windowMs: 1_800_000, series: [1024, 1536] }],
  };
  const run = {
    at: 2,
    source: 'cli',
    removed: [{ id: 'update-snapshot:/pd/updates/old', kind: 'update-snapshot', path: '/pd/updates/old', sizeBytes: 1.5 * GB }],
    skipped: [{ id: 'update-snapshot:/pd/updates/older', kind: 'update-snapshot', path: '/pd/updates/older', sizeBytes: 524_288, reason: 'Recently used.' }],
    freedBytes: 1.5 * GB,
  };
  // A newer Pane may send fields this CLI does not know; both CLIs leave them out of cleanup's JSON.
  const replies = {
    'resource-monitor:machine-health': snapshot,
    'resource-monitor:machine-inventory': { ...inventory, items: inventory.items.map(item => ({ ...item, addedLater: true })) },
    'resource-monitor:machine-cleanup': { ...run, addedLater: true, removed: run.removed.map(entry => ({ ...entry, addedLater: true })) },
  };
  const scenarios = [
    ['machine', 'health'],
    ['machine', 'health', '--json'],
    ['machine', 'cleanup', '--kind', 'update-snapshot'],
    ['machine', 'cleanup', '--kind', 'update-snapshot', '--json'],
    ['machine', 'cleanup', '--kind', 'update-snapshot', '--yes'],
    ['machine', 'cleanup', '--kind', 'update-snapshot', '--yes', '--json'],
    ['machine', 'cleanup', '--kind', 'foreign-pane-data'],
    ['machine', 'cleanup', '--kind', 'foreign-pane-data', '--yes', '--json'],
    ['machine', 'cleanup', '--kind', 'bogus', '--yes'],
  ];

  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const node = [];
  try {
    for (const args of scenarios) {
      const result = { calls: [], stdout: [], error: null };
      // Decodes with the caller's schema, as the real client does.
      daemonClient.invokeDaemon = async (channel, callArgs, schema) => {
        result.calls.push({ channel, args: callArgs });
        return decodeBoundary(replies[channel], schema);
      };
      console.log = (line) => result.stdout.push(...String(line).split('\n'));
      const parsed = parseRunpaneArgs(args);
      try {
        await (parsed.command === 'machine health' ? runMachineHealth : runMachineCleanup)(parsed);
      } catch (error) {
        result.error = { code: error.code, message: error.message, next: error.next };
      }
      node.push(result);
    }
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  const python = JSON.parse(runPythonSnippet(`
import contextlib
import io
import json
import sys
import runpane.machine as machine
from runpane.cli import parse_args

fixture = json.loads(sys.stdin.read())
results = []
for args in fixture["scenarios"]:
    result = {"calls": [], "stdout": [], "error": None}
    def fake_invoke(channel, call_args, **kwargs):
        result["calls"].append({"channel": channel, "args": call_args})
        return fixture["replies"][channel]
    machine.invoke_daemon = fake_invoke
    parsed = parse_args(args)
    stdout = io.StringIO()
    try:
        with contextlib.redirect_stdout(stdout):
            (machine.run_machine_health if parsed.command == "machine health" else machine.run_machine_cleanup)(parsed)
    except machine.RunpaneError as error:
        result["error"] = {"code": error.code, "message": str(error), "next": error.next}
    result["stdout"] = stdout.getvalue().splitlines()
    results.append(result)
print(json.dumps(results))
`, JSON.stringify({ scenarios, replies })));

  // Text and errors match line for line; JSON output matches once parsed.
  const comparable = (results) => results.map((result, index) => ({
    ...result,
    stdout: scenarios[index].includes('--json') && result.stdout.length > 0 ? JSON.parse(result.stdout.join('\n')) : result.stdout,
  }));
  assert.deepStrictEqual(comparable(python), comparable(node));
  const [health, healthJson, dryRun, dryRunJson, cleanup, cleanupJson, refused, refusedYes, unknown] = comparable(node);

  assert.deepStrictEqual(health.calls, [
    { channel: 'resource-monitor:machine-health', args: [] },
    { channel: 'resource-monitor:machine-inventory', args: [{ refresh: false }] },
  ]);
  for (const line of [
    'Machine health for studio, sampled 2025-11-15T09:46:40.000Z',
    '  /pd (pane-data, worktrees): 12.3 GB free of 500.0 GB, warning',
    '  big: 2.0 GB, 12.3% CPU, 1 process',
    '  node (pid 7) in big: 1.5 GB, grew 512.0 MB in 30 min',
    'Tier 1, Pane removes these by itself (1.5 GB):',
    `  foreign-pane-data  3.0 MB  ${foreignPath}: A database copy in Pane's data folder that Pane did not write.`,
    `    Free it: ${howToFree}`,
  ]) assert.ok(health.stdout.includes(line), `machine health prints: ${line}\n${health.stdout.join('\n')}`);
  assert.ok(health.stdout.indexOf('  big: 2.0 GB, 12.3% CPU, 1 process') < health.stdout.indexOf('  small: 100.0 MB, 0.0% CPU, 0 processes'));
  assert.deepStrictEqual(healthJson.stdout, { ok: true, snapshot, inventory: replies['resource-monitor:machine-inventory'] });

  assert.deepStrictEqual(dryRun.calls, [{ channel: 'resource-monitor:machine-inventory', args: [{ refresh: false }] }]);
  assert.deepStrictEqual(dryRun.stdout, [
    '2 update-snapshot items, 1.5 GB:',
    '  1.5 GB  /pd/updates/old: A replaced update snapshot.',
    '  512.0 KB  /pd/updates/older: A replaced update snapshot.',
    'Dry run: nothing was deleted. With --yes, Pane checks each item again and deletes those not in use or protected.',
  ]);
  assert.deepStrictEqual(dryRunJson.stdout, { ok: true, dryRun: true, kind: 'update-snapshot', items: inventory.items.slice(0, 2), totalBytes: 1.5 * GB + 524_288 });

  assert.deepStrictEqual(cleanup.calls, [{ channel: 'resource-monitor:machine-cleanup', args: [{ kinds: ['update-snapshot'], source: 'cli' }] }]);
  assert.deepStrictEqual(cleanup.stdout, [
    'Removed 1 update-snapshot item, freed 1.5 GB.',
    '  1.5 GB  /pd/updates/old',
    'Skipped 1 item:',
    '  512.0 KB  /pd/updates/older: Recently used.',
  ]);
  assert.deepStrictEqual(cleanupJson.stdout, { ok: true, dryRun: false, kind: 'update-snapshot', run });

  for (const result of [refused, refusedYes]) {
    assert.ok(result.calls.every((call) => call.channel !== 'resource-monitor:machine-cleanup'), 'a tier 3 kind never reaches cleanup');
    assert.deepStrictEqual(result.stdout, []);
    assert.strictEqual(result.error.code, 'ERR_MACHINE_CLEANUP_NOT_PANES');
    assert.match(result.error.message, /did not write\. Nothing was deleted\.$/);
    assert.strictEqual(result.error.next, `Free it with the tool that owns it: ${howToFree}`);
  }
  assert.deepStrictEqual(unknown.calls, []);
  assert.strictEqual(unknown.error.code, 'ERR_RUNPANE_INVALID_ARGUMENT');
  assert.match(unknown.error.message, /^Unknown --kind "bogus"\. Valid kinds: update-snapshot, .*other-tool-data\./);
}

function checkHelpOutput() {
  const python = findPython();
  const pythonEnv = {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONPATH: pythonSource
  };
  const nodeHelp = childProcess.execFileSync(process.execPath, [npmCli, '--help'], { encoding: 'utf8' });
  const nodeInstallHelp = childProcess.execFileSync(process.execPath, [npmCli, 'help', 'install'], { encoding: 'utf8' });
  const nodePanesHelp = childProcess.execFileSync(process.execPath, [npmCli, 'panes', '--help'], { encoding: 'utf8' });
  const nodePanelsHelp = childProcess.execFileSync(process.execPath, [npmCli, 'panels', '--help'], { encoding: 'utf8' });
  const pyHelp = childProcess.execFileSync(python, ['-m', 'runpane', '--help'], { encoding: 'utf8', env: pythonEnv, cwd: rootDir });
  const pyInstallHelp = childProcess.execFileSync(python, ['-m', 'runpane', 'help', 'install'], {
    encoding: 'utf8',
    env: pythonEnv,
    cwd: rootDir
  });
  const pyPanesHelp = childProcess.execFileSync(python, ['-m', 'runpane', 'panes', '--help'], {
    encoding: 'utf8',
    env: pythonEnv,
    cwd: rootDir
  });
  const pyPanelsHelp = childProcess.execFileSync(python, ['-m', 'runpane', 'panels', '--help'], {
    encoding: 'utf8',
    env: pythonEnv,
    cwd: rootDir
  });

  for (const output of [nodeHelp, pyHelp]) {
    for (const text of contractFixture.help.topLevelIncludes) {
      assertIncludes(output, text);
    }
  }

  for (const text of contractFixture.help.npmIncludes) {
    assertIncludes(nodeHelp, text);
  }
  for (const text of contractFixture.help.pipIncludes) {
    assertIncludes(pyHelp, text);
  }

  for (const output of [nodeInstallHelp, pyInstallHelp]) {
    for (const text of contractFixture.help.installIncludes) {
      assertIncludes(output, text);
    }
  }

  for (const output of [nodePanesHelp, pyPanesHelp]) {
    assertIncludes(output, 'Pane session commands.');
    assertIncludes(output, 'runpane panes list');
    assertIncludes(output, 'runpane panes cost');
    assertIncludes(output, 'runpane panes create');
    assertIncludes(output, 'runpane panes pin');
    assertIncludes(output, 'runpane panes unpin');
    assertIncludes(output, 'runpane panes rename');
  }

  for (const output of [nodePanelsHelp, pyPanelsHelp]) {
    assertIncludes(output, 'Terminal-backed panel commands.');
    assertIncludes(output, 'runpane panels create');
    assertIncludes(output, 'runpane panels submit-composer');
    assertIncludes(output, 'runpane panels wait');
  }
}

/** Both wrappers' workspaces block, on a tailnet with my machine and a teammate's, matches the contract. */
function checkWorkspacesSummarySchema() {
  if (process.platform === 'win32') return; // The fake tailscale is a shell script.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-summary-'));
  const peer = (name, UserID) => ({ DNSName: `${name}.tail.invalid.`, OS: 'linux', Online: true, UserID, TailscaleIPs: ['100.64.0.9'] });
  const status = {
    BackendState: 'Running',
    Self: { ...peer('this-box', 1), OS: 'macOS' },
    Peer: { a: peer('my-devbox', 1), b: peer('teammate-box', 2) },
    User: { 1: { LoginName: 'me@example.com' }, 2: { LoginName: 'teammate@example.com' } },
  };
  fs.writeFileSync(path.join(bin, 'tailscale'), `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(status)}\nEOF\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, PANE_DIR: bin, RUNPANE_TELEMETRY_DISABLED: '1', PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: pythonSource };
  const schema = contract.jsonSchemas.workspacesSummary;
  for (const [label, command, args] of [
    ['node', process.execPath, [npmCli, 'agent-context', '--json']],
    ['python', findPython(), ['-m', 'runpane', 'agent-context', '--json']],
  ]) {
    const { workspaces } = JSON.parse(childProcess.execFileSync(command, args, { encoding: 'utf8', env, cwd: rootDir }));
    assertMatchesJsonSchema(workspaces, schema, `${label} workspaces summary`);
    assert.deepStrictEqual(workspaces.otherMachines.map((machine) => [machine.name, machine.owner, machine.mine]), [
      ['my-devbox', 'me@example.com', true],
      ['teammate-box', 'teammate@example.com', false],
    ], `${label} lists my machine and the teammate's`);
    for (const machine of workspaces.otherMachines) {
      assertMatchesJsonSchema(machine, schema.properties.otherMachines.items, `${label} workspaces machine row`);
    }
  }
  fs.rmSync(bin, { recursive: true, force: true });
}

function compareAgentContextParity() {
  const python = findPython();
  const pythonEnv = {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONPATH: pythonSource
  };
  const runNode = (args) => childProcess.execFileSync(process.execPath, [npmCli, ...args], { encoding: 'utf8' }).trim();
  const runPython = (args) => childProcess.execFileSync(python, ['-m', 'runpane', ...args], {
    encoding: 'utf8',
    env: pythonEnv,
    cwd: rootDir
  }).trim();

  // Agents that only run the CLI learn how to write a card from `notify --help`, as MCP agents do from the tool description.
  const nodeNotifyHelp = runNode(['notify', '--help']);
  assert.match(nodeNotifyHelp, /\nNotes:\n {2}Ask only what you can't find out yourself/);
  assert.match(nodeNotifyHelp, /In plain words, say what the work is for/);
  // A Windows pipe's code page (cp1252) can't encode the notes' "→"; pip's help must still print them.
  const pyNotifyHelp = childProcess.execFileSync(python, ['-m', 'runpane', 'notify', '--help'], {
    encoding: 'utf8',
    env: { ...pythonEnv, PYTHONIOENCODING: 'cp1252' },
    cwd: rootDir
  }).trim();
  assert.strictEqual(lf(pyNotifyHelp), nodeNotifyHelp);

  // The workspaces block reports live Tailscale and Pane state, which can change between the two runs.
  const { workspaces: nodeWorkspaces, ...nodeBrief } = JSON.parse(runNode(['agent-context', '--json']));
  const { workspaces: pyWorkspaces, ...pyBrief } = JSON.parse(runPython(['agent-context', '--json']));
  assert.deepStrictEqual(pyBrief, nodeBrief);
  for (const workspaces of [nodeWorkspaces, pyWorkspaces]) assert.match(workspaces.lines[0], /^Workspaces: (on|off)/);
  assert.strictEqual(nodeBrief.mode, 'brief');
  assert.ok(nodeBrief.rules.some((rule) => rule.includes('runpane doctor --json')));
  assert.ok(nodeBrief.summary.includes('Pane-managed git worktree'));
  assert.ok(nodeBrief.rules.some((rule) => rule.includes('Happy path for any user request to use Pane/RunPane')));
  assert.ok(nodeBrief.rules.some((rule) => rule.includes('read `runpane agent-context --json`')));
  assert.ok(nodeBrief.rules.some((rule) => rule.includes('runpane panes create --repo <repo> --name <name> --agent <agent> --prompt')));
  assert.ok(nodeBrief.rules.some((rule) => rule.includes('`--tool-command <command>` instead of `--agent <agent>`')));
  assert.ok(!nodeBrief.rules.some((rule) => rule.includes('with `panes create --source agent --no-focus --wait-ready --yes --json`')));
  assert.ok(nodeBrief.rules.some((rule) => rule.includes("user's visible cockpit")));
  assert.ok(nodeBrief.rules.some((rule) => rule.includes('do not register a pre-created worktree')));
  assert.ok(nodeBrief.rules.some((rule) => rule.includes('normal subagent/worktree mechanism')));
  assert.ok(nodeBrief.rules.some((rule) => rule.includes('<PANE_DIR>/skills/pane-chat/skills/')));
  assert.ok(nodeBrief.rules.some((rule) => rule.includes('<PANE_DIR>/skills/pane-chat/pane-orchestrator/SKILL.md')));
  assert.ok(!nodeBrief.rules.some((rule) => rule.includes('runpane-orchestrator.md')));
  assert.ok(nodeBrief.rules.some((rule) => rule.includes('creates Panes or panels')));
  assert.ok(nodeBrief.tools.some((tool) => tool.name === 'doctor'));
  assert.ok(nodeBrief.tools.some((tool) => tool.name === 'panes create'));
  assert.ok(nodeBrief.tools.some((tool) => tool.name === 'panes pin'));
  assert.ok(nodeBrief.tools.some((tool) => tool.name === 'panes unpin'));
  assert.ok(nodeBrief.tools.some((tool) => tool.name === 'panes rename'));
  assert.ok(nodeBrief.rules.some((rule) => rule.includes("pins the new Pane into the UI's favorite/pin set by default")));
  assert.ok(nodeBrief.rules.some((rule) => rule.includes('`--no-pinned`')));
  assert.ok(!nodeBrief.rules.some((rule) => rule.includes('add `--pinned` when')));

  const nodeDetail = JSON.parse(runNode(['agent-context', '--command', 'panes create', '--json']));
  const pyDetail = JSON.parse(runPython(['agent-context', '--command', 'panes create', '--json']));
  assert.deepStrictEqual(pyDetail, nodeDetail);
  assert.strictEqual(nodeDetail.mode, 'command');
  assert.strictEqual(nodeDetail.command.name, 'panes create');
  assert.ok(nodeDetail.command.summary.includes("only when the work's branch has no Pane yet"));
  assert.ok(nodeDetail.command.details.includes('do not pre-create a git worktree'));
  assert.ok(nodeDetail.command.notes.some((note) => note.includes("not the agent's default private delegation mechanism")));
  assert.ok(nodeDetail.command.notes.some((note) => note.includes('panels create')));
  assert.ok(nodeDetail.command.arguments.some((argument) => argument.name === '--pinned'));
  assert.ok(nodeDetail.command.arguments.some((argument) => argument.name === '--no-pinned'));
  assert.ok(nodeDetail.command.notes.some((note) => note.includes('pins the new Pane by default')));

  const nodePinDetail = JSON.parse(runNode(['agent-context', '--command', 'panes pin', '--json']));
  const pyPinDetail = JSON.parse(runPython(['agent-context', '--command', 'panes pin', '--json']));
  assert.deepStrictEqual(pyPinDetail, nodePinDetail);
  assert.strictEqual(nodePinDetail.command.name, 'panes pin');
  assert.ok(nodePinDetail.command.details.includes('idempotent'));
  assert.ok(nodePinDetail.command.arguments.some((argument) => argument.name === '--dry-run'));

  const nodeUnpinDetail = JSON.parse(runNode(['agent-context', '--command', 'panes unpin', '--json']));
  const pyUnpinDetail = JSON.parse(runPython(['agent-context', '--command', 'panes unpin', '--json']));
  assert.deepStrictEqual(pyUnpinDetail, nodeUnpinDetail);
  assert.strictEqual(nodeUnpinDetail.command.name, 'panes unpin');
  assert.ok(nodeUnpinDetail.command.arguments.some((argument) => argument.name === '--dry-run'));

  const nodeRenameDetail = JSON.parse(runNode(['agent-context', '--command', 'panes rename', '--json']));
  const pyRenameDetail = JSON.parse(runPython(['agent-context', '--command', 'panes rename', '--json']));
  assert.deepStrictEqual(pyRenameDetail, nodeRenameDetail);
  assert.strictEqual(nodeRenameDetail.command.name, 'panes rename');
  assert.ok(nodeRenameDetail.command.arguments.some((argument) => argument.name === '--name'));
  assert.ok(nodeRenameDetail.command.jsonSchemas.includes('paneRenameResult'));

  const nodePanelsDetail = JSON.parse(runNode(['agent-context', '--command', 'panels create', '--json']));
  const pyPanelsDetail = JSON.parse(runPython(['agent-context', '--command', 'panels create', '--json']));
  assert.deepStrictEqual(pyPanelsDetail, nodePanelsDetail);
  assert.strictEqual(nodePanelsDetail.command.name, 'panels create');
  assert.ok(nodePanelsDetail.command.details.includes("shares the Pane's worktree"));
  assert.ok(nodePanelsDetail.command.notes.some((note) => note.includes("share the existing Pane's worktree")));

  const nodeOpenDetail = JSON.parse(runNode(['agent-context', '--command', 'panels open', '--json']));
  const pyOpenDetail = JSON.parse(runPython(['agent-context', '--command', 'panels open', '--json']));
  assert.deepStrictEqual(pyOpenDetail, nodeOpenDetail);
  assert.strictEqual(nodeOpenDetail.command.name, 'panels open');
  assert.ok(nodeOpenDetail.command.details.includes('split view'));
  assert.ok(nodeOpenDetail.command.jsonSchemas.includes('panelOpenResult'));

  const managedBlock = nodeBrief.source === 'runpane-contract'
    ? require(path.join(rootDir, 'packages', 'runpane', 'dist', 'generated', 'contract.js')).RUNPANE_CONTRACT.agentContext.managedBlock.join('\n')
    : '';
  assert.ok(managedBlock.includes('npm i -g runpane'));
  assert.ok(managedBlock.includes('npx --yes runpane@latest'));
  assert.ok(managedBlock.includes('runpane doctor --json'));
  assert.ok(managedBlock.includes('runpane agent-context --json'));
  assert.ok(managedBlock.includes('claude mcp add --scope user pane -- npx --yes runpane@latest mcp'));
  assert.ok(managedBlock.includes('[mcp_servers.pane]'));
  assert.ok(managedBlock.includes('command = "npx"'));
  assert.ok(managedBlock.includes('runpane@latest'));
  assert.ok(managedBlock.includes('claude mcp list'));
  assert.ok(managedBlock.includes('codex mcp list'));
  assert.ok(managedBlock.includes('agent mcp list'));
  assert.ok(managedBlock.includes('agent mcp enable pane'));
  assert.ok(!managedBlock.includes('Typical workflow: register the saved base repository once'));
  assert.ok(!managedBlock.includes('Skill routing reference:'));
  assert.ok(!managedBlock.includes('main/src/services/skillCacheManager.ts'));

  const nodeDottedDetail = JSON.parse(runNode(['agent-context', '--command', 'panes.create', '--json']));
  const pyDottedDetail = JSON.parse(runPython(['agent-context', '--command', 'panes.create', '--json']));
  assert.deepStrictEqual(nodeDottedDetail, nodeDetail);
  assert.deepStrictEqual(pyDottedDetail, nodeDetail);

  const nodePrefixedDetail = JSON.parse(runNode(['agent-context', '--command', 'runpane panels submit-composer', '--json']));
  const pyPrefixedDetail = JSON.parse(runPython(['agent-context', '--command', 'runpane panels submit-composer', '--json']));
  assert.deepStrictEqual(pyPrefixedDetail, nodePrefixedDetail);
  assert.strictEqual(nodePrefixedDetail.command.name, 'panels submit-composer');

  assertIncludes(runNode(['agent-context']), 'Detailed definitions: runpane agent-context --command <command> [--json]');
  assertIncludes(runPython(['agent-context', '--command', 'panes create']), 'runpane panes create');

  // --pane-dir only picks which Pane the workspaces block asks; the rest of the brief is offline.
  const withoutWorkspaces = ({ workspaces, ...brief }) => brief;
  assert.deepStrictEqual(withoutWorkspaces(JSON.parse(runNode(['agent-context', '--json', '--pane-dir', '/tmp/pane']))), nodeBrief);
  assert.deepStrictEqual(withoutWorkspaces(JSON.parse(runPython(['agent-context', '--json', '--pane-dir', '/tmp/pane']))), nodeBrief);
  assertIncludes(runNode(['version', '--pane-dir', '/tmp/pane']), 'runpane');
  assertIncludes(runPython(['version', '--pane-dir', '/tmp/pane']), 'runpane');

  // An unknown command is a structured error with ranked candidates, exit 2.
  const spawnContext = (runtime, args) => (runtime === 'npm'
    ? childProcess.spawnSync(process.execPath, [npmCli, ...args], { encoding: 'utf8', env: { ...process.env, RUNPANE_TELEMETRY_DISABLED: '1' } })
    : childProcess.spawnSync(python, ['-m', 'runpane', ...args], { encoding: 'utf8', env: { ...pythonEnv, RUNPANE_TELEMETRY_DISABLED: '1' }, cwd: rootDir }));
  const unknownResults = ['npm', 'pip'].map((runtime) => spawnContext(runtime, ['agent-context', '--command', 'panes creat', '--json']));
  for (const unknown of unknownResults) {
    assert.strictEqual(unknown.status, 2, unknown.stderr);
    const parsed = JSON.parse(unknown.stdout);
    assertMatchesJsonSchema(parsed, contract.jsonSchemas.agentContextUnknownCommandError, 'agent-context unknown command');
    assert.strictEqual(parsed.code, 'unknown_command');
    assert.strictEqual(parsed.candidates[0], 'panes create');
  }
  assert.deepStrictEqual(JSON.parse(unknownResults[1].stdout), JSON.parse(unknownResults[0].stdout));
  for (const runtime of ['npm', 'pip']) {
    const text = spawnContext(runtime, ['agent-context', '--command', 'sesions lst']);
    assert.strictEqual(text.status, 2);
    assert.strictEqual(text.stdout, '');
    assertIncludes(text.stderr, 'Unknown runpane command: sesions lst.');
    assertIncludes(text.stderr, 'Closest commands: sessions list');
  }
}

function checkNoArgsAndSetupFallback() {
  const python = findPython();
  const pythonEnv = {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONPATH: pythonSource
  };

  const outputs = [
    childProcess.execFileSync(process.execPath, [npmCli], { encoding: 'utf8' }),
    childProcess.execFileSync(process.execPath, [npmCli, 'setup'], { encoding: 'utf8' }),
    childProcess.execFileSync(python, ['-m', 'runpane'], { encoding: 'utf8', env: pythonEnv, cwd: rootDir }),
    childProcess.execFileSync(python, ['-m', 'runpane', 'setup'], { encoding: 'utf8', env: pythonEnv, cwd: rootDir })
  ];

  for (const output of outputs) {
    assertIncludes(output, 'Usage:');
    assertIncludes(output, 'runpane setup');
    assertIncludes(output, 'runpane help');
    assertIncludes(output, 'runpane install');
    assertIncludes(output, 'runpane doctor --json');
    assertIncludes(output, 'runpane agent-context --json');
    assertIncludes(output, 'Agent discovery:');
    assertIncludes(output, 'Quick start:');
  }
}

function checkDoctorReportSafety() {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-report-test-'));
  const evidencePath = path.join(temporaryDirectory, 'evidence.txt');
  const ghLog = path.join(temporaryDirectory, 'gh.log');
  const binDirectory = path.join(temporaryDirectory, 'bin');
  fs.mkdirSync(binDirectory);
  const evidence = [
    'command: runpane watch --follow',
    'exit: 2',
    `path: ${os.homedir()}/.pane`,
    'Authorization: Bearer do-not-leak',
    'api_key=also-secret',
    'OPENAI_API_KEY=sk-prefixed-secret',
    'GH_TOKEN="two word secret"',
    'Authorization=Bearer assignment-secret',
    'authToken=camel-secret',
    'url=https://example.test/path?token=secret&next=value',
    '```',
    '![untrusted](https://example.test/tracker.png)',
  ].join('\n');
  fs.writeFileSync(evidencePath, evidence);
  const fakeDoctor = {
    ok: false,
    source: 'npm',
    wrapper: {
      runtime: 'node',
      version: '2.4.80',
      paneDir: `${os.homedir()}/.pane`,
      endpoint: { transport: 'unix', path: `${os.homedir()}/.pane/daemon.sock` },
    },
    platform: { os: 'linux', arch: 'x64' },
    release: { ok: false, error: 'offline' },
    installedPane: { found: false },
    daemon: {
      reachable: false,
      endpoint: { transport: 'unix', path: `${os.homedir()}/.pane/daemon.sock` },
      error: 'daemon unreachable',
    },
    remoteDaemonService: {
      paneDir: `${os.homedir()}/.pane`,
      managed: false,
      reachable: false,
      endpoint: { transport: 'unix', path: `${os.homedir()}/.pane/daemon.sock` },
    },
    remoteSetup: { ready: true, displayAvailable: true, headlessEnvironmentApplied: false, diagnostics: [] },
    nextCommands: [],
  };
  const doctor = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'doctor.js'));
  const requestedTitle = 'watch failed GITHUB_TOKEN=title-secret';
  const parsed = { bodyFile: evidencePath, title: requestedTitle };
  const first = doctor.prepareDoctorFailureReport(parsed, fakeDoctor);
  const second = doctor.prepareDoctorFailureReport(parsed, fakeDoctor);
  const safeTitle = doctor.prepareDoctorFailureReport({ bodyFile: evidencePath, title: 'watch failed' }, fakeDoctor);
  let pythonReportPath;

  try {
    assert.strictEqual(first.sha256, second.sha256, 'doctor report hash must be deterministic');
    assert.strictEqual(first.filed, false);
    if (process.platform !== 'win32') {
      assert.strictEqual(fs.statSync(first.path).mode & 0o777, 0o600);
    }
    const contents = fs.readFileSync(first.path, 'utf8');
    assert.ok(contents.includes('daemon unreachable'));
    assert.ok(contents.includes('~/.pane'));
    assert.ok(!contents.includes(os.homedir()));
    assert.ok(!contents.includes('do-not-leak'));
    assert.ok(!contents.includes('also-secret'));
    assert.ok(!contents.includes('sk-prefixed-secret'));
    assert.ok(!contents.includes('two word secret'));
    assert.ok(!contents.includes('assignment-secret'));
    assert.ok(!contents.includes('camel-secret'));
    assert.ok(!contents.includes('title-secret'));
    assert.ok(!contents.includes('token=secret'));
    assert.match(contents, /```\n!\[untrusted\]\([^\n]+\)\n`{4,}\n/u);
    assert.strictEqual(first.redactionCount, safeTitle.redactionCount + 1, 'title secret must count exactly once');
    assert.ok(!first.title.includes('title-secret'));
    assert.ok(!first.proposedCommand.includes('title-secret'));
    assert.ok(!fs.existsSync(ghLog), 'report preparation must not invoke gh');

    const pythonPrepared = JSON.parse(runPythonSnippet(`
import json
import sys
from types import SimpleNamespace
from runpane.doctor import prepare_doctor_failure_report

request = json.loads(sys.stdin.read())
parsed = SimpleNamespace(body_file=request["bodyFile"], title=request["title"])
print(json.dumps(prepare_doctor_failure_report(parsed, request["doctor"])))
`, JSON.stringify({ bodyFile: evidencePath, title: requestedTitle, doctor: fakeDoctor })));
    if (process.platform !== 'win32') {
      assert.strictEqual(fs.statSync(pythonPrepared.path).mode & 0o777, 0o600);
    }
    pythonReportPath = pythonPrepared.path;
    assert.strictEqual(pythonPrepared.sha256, first.sha256, 'npm and pip report bodies must match');
    assert.strictEqual(pythonPrepared.redactionCount, first.redactionCount);

    let restoreSpawnSync = () => {};
    if (process.platform === 'win32') {
      const originalSpawnSync = childProcess.spawnSync;
      childProcess.spawnSync = (command, args) => {
        assert.strictEqual(command, 'gh');
        const commandArgs = Array.isArray(args) ? args : [];
        fs.appendFileSync(ghLog, `${commandArgs.join('\n')}\n--call--\n`);
        return {
          status: 0,
          stdout: commandArgs[0] === 'auth' ? '' : 'https://github.com/greenfield-inc/Pane/issues/999\n',
          stderr: '',
        };
      };
      restoreSpawnSync = () => {
        childProcess.spawnSync = originalSpawnSync;
      };
    } else {
      const stubPath = path.join(binDirectory, 'gh');
      fs.writeFileSync(stubPath, [
        '#!/bin/sh',
        'printf "%s\\n" "$@" >> "$RUNPANE_GH_LOG"',
        'printf "%s\\n" "--call--" >> "$RUNPANE_GH_LOG"',
        '[ "$1" = "auth" ] && exit 0',
        'printf "%s\\n" "https://github.com/greenfield-inc/Pane/issues/999"',
      ].join('\n'), { mode: 0o755 });
    }

    const originalPath = process.env.PATH;
    process.env.PATH = `${binDirectory}${path.delimiter}${originalPath || ''}`;
    process.env.RUNPANE_GH_LOG = ghLog;
    try {
      doctor.fileDoctorFailureReport(first);
      assert.strictEqual(first.filed, true);
      assert.strictEqual(first.issueUrl, 'https://github.com/greenfield-inc/Pane/issues/999');
      const log = fs.readFileSync(ghLog, 'utf8');
      const calls = log.split(/--call--\r?\n/u).map(call => call.trim().split(/\r?\n/u)).filter(call => call[0]);
      assert.deepStrictEqual(calls[0], ['auth', 'status']);
      assert.strictEqual(calls.length, 2, 'confirmed filing must authenticate once and create once');
      assert.ok(log.includes('--body-file'));
      assert.ok(log.includes(first.path));
      assert.ok(!log.includes('do-not-leak'));
      assert.ok(!log.includes('also-secret'));
      assert.ok(!log.includes('title-secret'));
      assert.strictEqual((log.match(/^issue$/gm) || []).length, 1, 'confirmed filing must create one issue');

      fs.writeFileSync(ghLog, '');
      const pythonWindowsSpawnStub = process.platform === 'win32' ? `
import os
import runpane.doctor as doctor_module
from types import SimpleNamespace

def fake_run(args, **_kwargs):
    with open(os.environ["RUNPANE_GH_LOG"], "a", encoding="utf-8") as log:
        log.write("\\n".join(args[1:]) + "\\n--call--\\n")
    return SimpleNamespace(
        returncode=0,
        stdout="" if args[1] == "auth" else "https://github.com/greenfield-inc/Pane/issues/999\\n",
        stderr="",
    )

doctor_module.subprocess.run = fake_run
` : '';
      const pythonFiled = JSON.parse(runPythonSnippet(`
import json
import sys
from runpane.doctor import file_doctor_failure_report
${pythonWindowsSpawnStub}

prepared = json.loads(sys.stdin.read())
file_doctor_failure_report(prepared)
print(json.dumps(prepared))
`, JSON.stringify(pythonPrepared)));
      assert.strictEqual(pythonFiled.filed, true);
      assert.strictEqual(pythonFiled.issueUrl, 'https://github.com/greenfield-inc/Pane/issues/999');
      const pythonLog = fs.readFileSync(ghLog, 'utf8');
      const pythonCalls = pythonLog.split(/--call--\r?\n/u).map(call => call.trim().split(/\r?\n/u)).filter(call => call[0]);
      assert.deepStrictEqual(pythonCalls[0], ['auth', 'status']);
      assert.strictEqual(pythonCalls.length, 2, 'Python filing must authenticate once and create once');
      assert.ok(pythonLog.includes('--body-file'));
      assert.ok(pythonLog.includes(pythonPrepared.path));
      assert.ok(!pythonLog.includes('title-secret'));
      assert.strictEqual((pythonLog.match(/^issue$/gm) || []).length, 1, 'Python filing must create one issue');
    } finally {
      restoreSpawnSync();
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      delete process.env.RUNPANE_GH_LOG;
    }
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    fs.rmSync(path.dirname(first.path), { recursive: true, force: true });
    fs.rmSync(path.dirname(second.path), { recursive: true, force: true });
    fs.rmSync(path.dirname(safeTitle.path), { recursive: true, force: true });
    if (pythonReportPath) fs.rmSync(path.dirname(pythonReportPath), { recursive: true, force: true });
  }
}

async function checkAgentTemplateParity() {
  const { RUNPANE_CONTRACT } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'generated', 'contract.js'));
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runPanesCreate } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));

  const agents = [...RUNPANE_CONTRACT.enums.agents].sort();
  assert.deepStrictEqual(agents, ['agy', 'claude', 'codex', 'cursor', 'opencode', 'pi']);
  const { agentTerminalCommand } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'agents.js'));
  for (const agent of RUNPANE_CONTRACT.enums.agents) {
    const entry = RUNPANE_CONTRACT.agents.entries[agent];
    assert.ok(entry, `agents.entries missing entry for ${agent}`);
    assert.ok(entry.title.trim().length > 0, `agents.entries.${agent}.title is empty`);
    assert.ok(entry.description.trim().length > 0, `agents.entries.${agent}.description is empty`);
  }
  assert.strictEqual(agentTerminalCommand('cursor'), 'cursor-agent --force --trust');
  assert.strictEqual(agentTerminalCommand('opencode'), 'opencode --auto');
  assert.strictEqual(agentTerminalCommand('agy'), 'agy --dangerously-skip-permissions');

  const originalInvokeDaemon = daemonClient.invokeDaemon;
  const originalConsoleLog = console.log;
  const calls = [];
  try {
    daemonClient.invokeDaemon = async (channel, args) => {
      calls.push({ channel, request: args[0] });
      return { ok: true, repo: {}, items: [] };
    };
    console.log = () => {};
    for (const agent of RUNPANE_CONTRACT.enums.agents) {
      await runPanesCreate(parseRunpaneArgs([
        'panes', 'create', '--repo', 'active', '--name', `agent-${agent}`, '--agent', agent,
        '--dry-run', '--yes', '--json'
      ]));
    }
  } finally {
    daemonClient.invokeDaemon = originalInvokeDaemon;
    console.log = originalConsoleLog;
  }

  assert.strictEqual(calls.length, RUNPANE_CONTRACT.enums.agents.length);
  RUNPANE_CONTRACT.enums.agents.forEach((agent, index) => {
    assert.strictEqual(calls[index].channel, 'runpane:panes:create');
    assert.strictEqual(calls[index].request.panes[0].tool.agent, agent);
  });
}

async function checkCreatePayloadErrorPaths() {
  const { runPanesCreate } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-invalid-payload-'));
  const inputPath = path.join(directory, 'request.json');
  try {
    for (const [payload, expected] of [
      [{ repo: 'active', panes: [{ name: false, tool: { agent: 'codex' } }] }, /input\.panes\.0\.name: expected string/],
      [{ repo: 'active', panes: [{ name: 'Work', pinned: 'yes', tool: { agent: 'codex' } }] }, /input\.panes\.0\.pinned: expected boolean/],
      [[], /input: expected object/],
    ]) {
      fs.writeFileSync(inputPath, JSON.stringify(payload));
      await assert.rejects(runPanesCreate(parseRunpaneArgs([
        'panes', 'create', '--from-json', inputPath, '--dry-run', '--yes',
      ])), expected);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function checkInstallerFailures() {
  const { installPaneArtifact } = require(path.join(rootDir, 'packages/runpane', 'dist', 'installers.js'));
  const originalSpawn = childProcess.spawnSync;
  const originalExists = fs.existsSync;
  const artifact = { path: '/fixture/installer', fileName: 'fixture', usedFallback: false };
  try {
    // An older Pane executable exists. It must not disguise a failed update.
    fs.existsSync = () => true;
    for (const platform of [{ os: 'linux', arch: 'x64' }, { os: 'win32', arch: 'x64' }]) {
      const options = { parsed: { command: 'update' }, platform, format: platform.os === 'linux' ? 'deb' : 'exe', target: 'client' };
      for (const outcome of [{ status: 7 }, { status: null, signal: 'SIGTERM' }, { status: null, error: new Error('Permission denied') }]) {
        childProcess.spawnSync = command => command === 'sudo' || command === artifact.path ? outcome : { status: 0 };
        await assert.rejects(installPaneArtifact(artifact, options), /installer exited|Permission denied/);
      }
      childProcess.spawnSync = () => ({ status: 0 });
      const result = await installPaneArtifact(artifact, options);
      assert.strictEqual(result.installKind, platform.os === 'linux' ? 'installed' : 'launched-installer');
    }
  } finally {
    childProcess.spawnSync = originalSpawn;
    fs.existsSync = originalExists;
  }
  runPythonSnippet(`
from types import SimpleNamespace
import runpane.installers as installers
from runpane.download import DownloadedArtifact
from runpane.platforms import PanePlatform
installers.os.path.exists = lambda path: True
installers.shutil.which = lambda command: "/fixture/apt"
artifact = DownloadedArtifact(path="/fixture/installer", file_name="fixture", used_fallback=False)
for platform_name in ["linux", "win32"]:
    for status in [7, -15, "error", 0]:
        def call(args, **kwargs):
            if status == "error":
                raise OSError("Permission denied")
            return status
        installers.subprocess.call = call
        try:
            result = installers.install_pane_artifact(artifact, SimpleNamespace(command="update", pane_path=None), PanePlatform(os=platform_name, arch="x64"), "deb" if platform_name == "linux" else "exe", "client")
            assert status == 0, "Failed installer was reported as successful"
            assert result.install_kind == ("installed" if platform_name == "linux" else "launched-installer")
        except (RuntimeError, OSError) as error:
            assert status != 0
            assert "installer exited" in str(error) or "Permission denied" in str(error)
`);
}

// The result of `runpane install` for each artifact kind, in both CLIs: a macOS dmg only opens in
// Finder, so it must fail with ERR_RUNPANE_INSTALL_UNFINISHED instead of reporting Pane installed.
const INSTALL_REPORT_CASES = [
  { name: 'mac client dmg', os: 'darwin', target: 'client', format: 'dmg', fileName: 'Pane.dmg' },
  // install daemon reuses an installed Pane, so it reaches the dmg only on a Mac without one.
  { name: 'mac daemon dmg', os: 'darwin', target: 'daemon', format: 'dmg', fileName: 'Pane.dmg', noPane: true },
  { name: 'mac client zip', os: 'darwin', target: 'client', format: 'zip', fileName: 'Pane-mac.zip' },
  { name: 'linux client appimage', os: 'linux', target: 'client', format: 'appimage', fileName: 'Pane.AppImage' },
  { name: 'linux daemon appimage', os: 'linux', target: 'daemon', format: 'appimage', fileName: 'Pane.AppImage' },
  { name: 'linux client deb', os: 'linux', target: 'client', format: 'deb', fileName: 'Pane.deb' },
];

async function checkInstallReportsUnfinishedDmg() {
  const dist = (name) => path.join(rootDir, 'packages', 'runpane', 'dist', name);
  const releases = require(dist('releases.js'));
  const download = require(dist('download.js'));
  const installers = require(dist('installers.js'));
  const platformModule = require(dist('platform.js'));
  const { parseRunpaneArgs } = require(dist('commands.js'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-install-report-'));
  const original = {
    resolveRelease: releases.resolveRelease,
    downloadArtifact: download.downloadArtifact,
    launchPaneClient: installers.launchPaneClient,
    spawnPane: installers.spawnPane,
    detectPlatform: platformModule.detectPlatform,
    spawnSync: childProcess.spawnSync,
    execFileSync: childProcess.execFileSync,
    existsSync: fs.existsSync,
    log: console.log,
    home: process.env.HOME,
    userProfile: process.env.USERPROFILE,
    localAppData: process.env.LOCALAPPDATA,
    telemetry: process.env.RUNPANE_TELEMETRY_DISABLED,
  };
  const nodeResults = {};
  // The installers place files by the host's own rules (os.homedir(), defaultInstallRoot()), so the
  // expected paths come from the same rules while HOME, USERPROFILE and LOCALAPPDATA point at `home`.
  // That keeps every write inside `home` on macOS, Linux and Windows runners alike. The Python run
  // below inherits these variables.
  process.env.USERPROFILE = home;
  process.env.LOCALAPPDATA = home;
  let expectedZipPath;
  let expectedAppImagePath;
  // An AppImage install copies into the host's own install root. On a Windows host that root is not
  // a Linux one, and the npm and Python CLIs name it differently, so the AppImage cases run only on
  // macOS and Linux hosts.
  const installReportCases = INSTALL_REPORT_CASES.filter((scenario) => !(process.platform === 'win32' && scenario.format === 'appimage'));
  try {
    process.env.HOME = home;
    process.env.RUNPANE_TELEMETRY_DISABLED = '1';
    expectedZipPath = path.join(os.homedir(), 'Applications', 'Pane.app', 'Contents', 'MacOS', 'Pane');
    expectedAppImagePath = path.join(platformModule.defaultInstallRoot(), 'pane');
    delete require.cache[require.resolve(dist('cli.js'))];
    const { installOrUpdate } = require(dist('cli.js'));
    for (const scenario of installReportCases) {
      const artifactPath = path.join(home, scenario.fileName);
      fs.writeFileSync(artifactPath, 'fixture');
      const result = { lines: [], commands: [], launched: false, spawned: false };
      platformModule.detectPlatform = () => ({ os: scenario.os, arch: 'arm64' });
      releases.resolveRelease = async () => ({
        release: { tag_name: 'v2.2.8' },
        artifact: { name: scenario.fileName },
        format: scenario.format,
        preferredDownloadUrl: 'https://runpane.com/api/download',
        fallbackDownloadUrl: 'https://github.com/fixture',
        checksumUrl: 'https://github.com/fixture.sha256',
      });
      download.downloadArtifact = async () => ({ path: artifactPath, fileName: scenario.fileName, usedFallback: false });
      installers.launchPaneClient = () => { result.launched = true; };
      installers.spawnPane = async () => { result.spawned = true; return 0; };
      childProcess.spawnSync = (command) => {
        // `command -v apt` is the npm CLI's lookup; the Python CLI uses shutil.which, stubbed below.
        if (command !== 'command' && command !== 'where') result.commands.push(command);
        return { status: 0 };
      };
      childProcess.execFileSync = (command) => { result.commands.push(command); return Buffer.from(''); };
      // The extracted app, an older /Applications/Pane.app and the deb's /usr/bin/pane all "exist".
      fs.existsSync = (candidate) => scenario.noPane ? false : scenario.format === 'appimage' ? original.existsSync(candidate) : true;
      console.log = (...args) => result.lines.push(args.join(' '));
      try {
        result.code = await installOrUpdate(parseRunpaneArgs(['install', scenario.target, '--format', scenario.format]));
      } catch (error) {
        result.error = { name: error.name, code: error.code, message: error.message, next: error.next };
      } finally {
        console.log = original.log;
        fs.existsSync = original.existsSync;
      }
      result.reported = result.lines.filter((line) => line.startsWith('Pane '));
      delete result.lines;
      nodeResults[scenario.name] = result;
    }
  } finally {
    Object.assign(releases, { resolveRelease: original.resolveRelease });
    download.downloadArtifact = original.downloadArtifact;
    installers.launchPaneClient = original.launchPaneClient;
    installers.spawnPane = original.spawnPane;
    platformModule.detectPlatform = original.detectPlatform;
    childProcess.spawnSync = original.spawnSync;
    childProcess.execFileSync = original.execFileSync;
    fs.existsSync = original.existsSync;
    console.log = original.log;
    if (original.home === undefined) delete process.env.HOME; else process.env.HOME = original.home;
    if (original.telemetry === undefined) delete process.env.RUNPANE_TELEMETRY_DISABLED;
    else process.env.RUNPANE_TELEMETRY_DISABLED = original.telemetry;
    delete require.cache[require.resolve(dist('cli.js'))];
  }

  for (const target of ['client', 'daemon']) {
    const result = nodeResults[`mac ${target} dmg`];
    assert.strictEqual(result.code, undefined, `${target} dmg must not exit as installed`);
    assert.deepStrictEqual(result.error, {
      name: 'RunpaneError',
      code: 'ERR_RUNPANE_INSTALL_UNFINISHED',
      message: 'Pane was not installed (launched-installer): runpane opened Pane.dmg in Finder for someone at this Mac to drag Pane into Applications, and that has not happened, so /Applications/Pane.app is unchanged.',
      next: `Drag Pane into Applications in the window that opened, then start Pane. With no one at this Mac, rerun \`runpane install ${target} --format zip\`, which installs Pane into ~/Applications without help.`,
    });
    assert.deepStrictEqual(result.commands, ['open'], `${target} dmg still opens the disk image for a person`);
    assert.deepStrictEqual(result.reported, []);
    assert.strictEqual(result.launched, false);
    assert.strictEqual(result.spawned, false);
  }
  assert.strictEqual(nodeResults['mac client zip'].code, 0);
  assert.deepStrictEqual(nodeResults['mac client zip'].reported, [`Pane installed: ${expectedZipPath}`]);
  assert.strictEqual(nodeResults['mac client zip'].launched, true);
  if (process.platform !== 'win32') {
    assert.strictEqual(nodeResults['linux client appimage'].code, 0);
    assert.deepStrictEqual(nodeResults['linux client appimage'].reported, [`Pane installed: ${expectedAppImagePath}`]);
    assert.strictEqual(nodeResults['linux client appimage'].launched, true);
    assert.strictEqual(nodeResults['linux daemon appimage'].code, 0);
    assert.strictEqual(nodeResults['linux daemon appimage'].spawned, true);
  }
  assert.strictEqual(nodeResults['linux client deb'].code, 0);
  assert.deepStrictEqual(nodeResults['linux client deb'].commands, ['sudo']);
  assert.match(nodeResults['linux client deb'].reported.join('\n'), /^Pane installed: \S+$/);

  const pythonOutput = runPythonSnippet(`
import json
import os
import sys
import runpane.cli as cli
import runpane.installers as installers
from runpane.cli import install_or_update, parse_args
from runpane.download import DownloadedArtifact
from runpane.platforms import PanePlatform
from runpane.releases import ResolvedRelease

payload = json.loads(sys.stdin.read())
home = payload["home"]
os.environ["HOME"] = home
os.environ["RUNPANE_TELEMETRY_DISABLED"] = "1"
real_exists = os.path.exists
results = {}
for scenario in payload["cases"]:
    artifact_path = os.path.join(home, scenario["fileName"])
    result = {"commands": [], "launched": False, "spawned": False}
    cli.detect_platform = lambda scenario=scenario: PanePlatform(os=scenario["os"], arch="arm64")
    cli.resolve_release = lambda scenario=scenario, **kwargs: ResolvedRelease(
        release={"tag_name": "v2.2.8"},
        artifact={"name": scenario["fileName"]},
        format=scenario["format"],
        preferred_download_url="https://runpane.com/api/download",
        fallback_download_url="https://github.com/fixture",
        checksum_url="https://github.com/fixture.sha256",
    )
    cli.download_artifact = lambda *args, artifact_path=artifact_path, scenario=scenario, **kwargs: DownloadedArtifact(path=artifact_path, file_name=scenario["fileName"], used_fallback=False)
    cli.launch_pane_client = lambda executable, result=result: result.__setitem__("launched", True)
    def spawn(executable, args, result=result):
        result["spawned"] = True
        return 0
    cli.spawn_pane = spawn
    installers.subprocess.call = lambda args, result=result, **kwargs: result["commands"].append(args[0]) or 0
    installers.subprocess.check_call = lambda args, result=result, **kwargs: result["commands"].append(args[0]) or 0
    installers.shutil.which = lambda command: "/fixture/apt"
    installers.os.path.exists = (lambda path: False) if scenario.get("noPane") else real_exists if scenario["format"] == "appimage" else (lambda path: True)
    import io
    import contextlib
    captured = io.StringIO()
    try:
        with contextlib.redirect_stdout(captured):
            result["code"] = install_or_update(parse_args(["install", scenario["target"], "--format", scenario["format"]]))
    except Exception as error:
        result["error"] = {"name": type(error).__name__, "code": getattr(error, "code", None), "message": str(error), "next": getattr(error, "next", None)}
    finally:
        installers.os.path.exists = real_exists
    result["reported"] = [line for line in captured.getvalue().splitlines() if line.startswith("Pane ")]
    results[scenario["name"]] = result
print(json.dumps(results))
`, JSON.stringify({ home, cases: installReportCases }));
  try {
    const pythonResults = JSON.parse(pythonOutput.split(/\r?\n/).filter(Boolean).pop());
    // deb resolves the installed executable by candidate paths; with every path "existing" each CLI
    // picks its own first candidate, so compare the deb result's shape, not its path.
    for (const results of [nodeResults, pythonResults]) {
      results['linux client deb'].reported = results['linux client deb'].reported.map((line) => line.replace(/: .*/, ': <path>'));
    }
    assert.deepStrictEqual(pythonResults, nodeResults);
  } finally {
    for (const [name, value] of [['USERPROFILE', original.userProfile], ['LOCALAPPDATA', original.localAppData]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
}

async function checkDoctorExitStatus() {
  const doctor = require(path.join(rootDir, 'packages/runpane', 'dist', 'doctor.js'));
  const releases = require(path.join(rootDir, 'packages/runpane', 'dist', 'releases.js'));
  const daemon = require(path.join(rootDir, 'packages/runpane', 'dist', 'daemonClient.js'));
  const platform = require(path.join(rootDir, 'packages/runpane', 'dist', 'platform.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages/runpane', 'dist', 'commands.js'));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-doctor-status-'));
  const cases = [
    { reachable: false, releaseAvailable: true, expectedCode: 1 },
    { reachable: true, releaseAvailable: true, expectedCode: 0 },
    // A failed release lookup is a warning on `release`; the daemon decides `ok` (#1128).
    { reachable: true, releaseAvailable: false, expectedCode: 0 },
  ];
  const original = { release: releases.resolveRelease, invoke: daemon.invokeDaemon, platform: platform.detectPlatform, log: console.log };
  try {
    platform.detectPlatform = () => ({ os: 'darwin', arch: 'arm64' });
    for (const scenario of cases) {
      releases.resolveRelease = async () => {
        if (!scenario.releaseAvailable) throw new Error('Release service unavailable');
        return { release: { tag_name: 'v1' }, artifact: { name: 'Pane.dmg' }, format: 'dmg' };
      };
      daemon.invokeDaemon = async () => {
        if (!scenario.reachable) throw new Error('Daemon unavailable');
        return { daemon: {}, repos: { count: 0 } };
      };
      for (const json of [true, false]) {
        const output = [];
        console.log = line => output.push(line);
        const code = await doctor.runDoctor(parseRunpaneArgs([
          'doctor', '--pane-dir', directory, '--pane-path', path.join(directory, 'missing'), ...(json ? ['--json'] : []),
        ]));
        if (json) assert.strictEqual(JSON.parse(output.join('\n')).ok, scenario.expectedCode === 0);
        assert.strictEqual(code, scenario.expectedCode, `doctor ${json ? 'JSON' : 'text'} status must match overall health`);
      }
    }
    runPythonSnippet(`
import contextlib
import io
import json
import sys
from types import SimpleNamespace
import runpane.doctor as doctor
from runpane.cli import parse_args
from runpane.platforms import PanePlatform
payload = json.loads(sys.stdin.read())
doctor.detect_platform = lambda: PanePlatform(os="darwin", arch="arm64")
for scenario in payload["cases"]:
    def release(**kwargs):
        if not scenario["releaseAvailable"]:
            raise RuntimeError("Release service unavailable")
        return SimpleNamespace(release={"tag_name": "v1"}, artifact={"name": "Pane.dmg"}, format="dmg", preferred_download_url=None, fallback_download_url=None)
    def invoke(*args, **kwargs):
        if not scenario["reachable"]:
            raise RuntimeError("Daemon unavailable")
        return {"daemon": {}, "repos": {"count": 0}}
    doctor.resolve_release = release
    doctor.invoke_daemon = invoke
    for json_output in [True, False]:
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = doctor.run_doctor(parse_args(["doctor", "--pane-dir", payload["directory"], "--pane-path", payload["missing"], *(["--json"] if json_output else [])]))
        if json_output:
            assert json.loads(output.getvalue())["ok"] == (scenario["expectedCode"] == 0)
        assert code == scenario["expectedCode"], (scenario, json_output, code)
`, JSON.stringify({ cases, directory, missing: path.join(directory, 'missing') }));
  } finally {
    releases.resolveRelease = original.release;
    daemon.invokeDaemon = original.invoke;
    platform.detectPlatform = original.platform;
    console.log = original.log;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function checkFollowRequiresPositiveTimeout() {
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  for (const args of [['watch', '--follow', '--timeout-ms', '0'], ['watch', '--timeout-ms', '0', '--follow']]) {
    assert.throws(() => parseRunpaneArgs(args), /--timeout-ms must be greater than 0 with --follow/);
  }
  assert.strictEqual(parseRunpaneArgs(['watch', '--timeout-ms', '0']).timeoutMs, 0);
  assert.strictEqual(parseRunpaneArgs(['watch', '--follow', '--timeout-ms', '1']).timeoutMs, 1);
  runPythonSnippet(`
from runpane.cli import parse_args
for args in [["watch", "--follow", "--timeout-ms", "0"], ["watch", "--timeout-ms", "0", "--follow"]]:
    try:
        parse_args(args)
        raise AssertionError("follow accepted zero timeout")
    except ValueError as error:
        assert "--timeout-ms must be greater than 0 with --follow" in str(error)
assert parse_args(["watch", "--timeout-ms", "0"]).timeout_ms == 0
assert parse_args(["watch", "--follow", "--timeout-ms", "1"]).timeout_ms == 1
`);
}

async function checkCliEventSubscriptions() {
  for (const runtime of ['npm', 'pip']) {
    const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-event-filter-'));
    const frames = [];
    try {
      await withFakeDaemon(paneDir, () => ({ result: { ok: true, repos: [] } }),
        () => runWatchCli(runtime, ['repos', 'list', '--json'], paneDir, stdout => stdout.includes('"repos"')),
        frame => frames.push(frame));
      assert.deepStrictEqual(frames, [
        { type: 'request', id: 0, channel: 'daemon:events', args: [{ include: [] }] },
        { type: 'request', id: 1, channel: 'runpane:repos:list', args: [] },
      ], `${runtime} ordinary commands must opt out of unrelated daemon events before invoking`);
    } finally {
      fs.rmSync(paneDir, { recursive: true, force: true });
    }
  }
}

async function checkSessionChildPinDefaults() {
  const { helpText } = require(path.join(rootDir, 'packages/runpane/dist/commands.js'));
  assert.match(helpText('panes create'), /Session.*unpinned/);
  const daemonClient = require(path.join(rootDir, 'packages/runpane/dist/daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages/runpane/dist/commands.js'));
  const { runPanesCreate } = require(path.join(rootDir, 'packages/runpane/dist/localControl.js'));
  const oldInvoke = daemonClient.invokeDaemon;
  const oldLog = console.log;
  const oldSession = process.env.PANE_ORCHESTRATION_SESSION_ID;
  const pins = [];
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-child-pins-'));
  const batch = path.join(directory, 'batch.json');
  fs.writeFileSync(batch, JSON.stringify({ repo: 'active', panes: [{ name: 'child', tool: { agent: 'codex' } }] }));
  try {
    process.env.PANE_ORCHESTRATION_SESSION_ID = 'session-test';
    daemonClient.invokeDaemon = async (_channel, args) => {
      pins.push(args[0].panes[0].pinned);
      return { ok: true, repo: {}, items: [] };
    };
    console.log = () => {};
    for (const extra of [[], ['--pinned'], ['--no-pinned']]) {
      await runPanesCreate(parseRunpaneArgs(['panes', 'create', '--repo', 'active', '--name', 'child', '--agent', 'codex', '--yes', '--json', ...extra]));
    }
    await runPanesCreate(parseRunpaneArgs(['panes', 'create', '--from-json', batch, '--yes', '--json']));
    assert.deepStrictEqual(pins, [false, true, false, false]);
    const pythonPins = runPythonSnippet(`
import json
from runpane.cli import parse_args
from runpane.local_control import build_pane_create_request
base = ["panes", "create", "--repo", "active", "--name", "child", "--agent", "codex"]
print(json.dumps([build_pane_create_request(parse_args(base + extra))["panes"][0]["pinned"] for extra in [[], ["--pinned"], ["--no-pinned"]]]))
`);
    assert.deepStrictEqual(JSON.parse(pythonPins), [false, true, false]);
  } finally {
    daemonClient.invokeDaemon = oldInvoke;
    console.log = oldLog;
    if (oldSession === undefined) delete process.env.PANE_ORCHESTRATION_SESSION_ID;
    else process.env.PANE_ORCHESTRATION_SESSION_ID = oldSession;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function checkSessionPinCommands() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-session-pins-'));
  try {
    for (const runtime of ['npm', 'pip']) {
      for (const action of ['pin', 'pin', 'unpin', 'unpin']) {
        const args = ['sessions', action, '--session', 'coordinator', '--json'];
        const output = await withFakeDaemon(paneDir, frame => {
          assert.strictEqual(frame.channel, 'runpane:sessions:update');
          assert.deepStrictEqual(frame.args, [{ selector: { sessionId: 'coordinator' }, input: { isPinned: action === 'pin' } }]);
          return { result: { ok: true, session: { id: 'coordinator', name: 'Coordinator', isPinned: action === 'pin', agent: 'codex',
            internalSessionId: 'owner', panelIds: { claude: 'claude-panel', codex: 'codex-panel', cursor: 'cursor-panel' },
            goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [], associations: [],
            activity: [], revision: 1, createdAt: '2026-10-06T03:00:00Z', updatedAt: '2026-10-06T03:00:00Z' } } };
        }, () => runControlProcess(runtime, runtime === 'npm' ? args : ['-m', 'runpane', ...args], paneDir));
        assert.strictEqual(JSON.parse(output).session.isPinned, action === 'pin');
      }
    }
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
}

async function checkPauseCommands() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-pause-'));
  const paused = {
    ok: true, action: 'paused', scope: { kind: 'pane', paneId: 'pane-1', paneName: 'worker' },
    panelIds: ['panel-1', 'panel-2'], unchanged: 0, failed: [],
    message: 'Pane worker is paused: 2 tab(s) stopped. Resume keeps their conversations.',
    nextCommand: 'runpane panes resume --pane pane-1 --yes',
  };
  const partlyResumed = {
    ok: false, action: 'resumed', scope: { kind: 'session', sessionId: 'session-1', sessionName: 'Release' },
    panelIds: ['panel-1'], unchanged: 0, failed: [{ panelId: 'panel-2', error: 'codex is not installed' }],
    message: 'Session Release: 1 tab(s) resumed, 1 could not start.',
    nextCommand: 'runpane watch --session session-1 --until-event --json',
  };
  const cases = [
    [['panels', 'pause', '--panel', 'panel-1', '--yes'], 'runpane:panels:pause', { panelId: 'panel-1' }],
    [['panes', 'pause', '--pane', 'pane-1', '--yes'], 'runpane:panes:pause', { paneId: 'pane-1' }],
    [['panes', 'resume', '--pane', 'pane-1', '--yes'], 'runpane:panes:resume', { paneId: 'pane-1' }],
    [['sessions', 'pause', '--session', 'Release'], 'runpane:sessions:pause', { sessionId: 'Release' }],
    [['sessions', 'resume', '--session', 'Release'], 'runpane:sessions:resume', { sessionId: 'Release' }],
  ];
  const run = (runtime, args) => new Promise((resolve) => {
    childProcess.execFile(runtime === 'npm' ? process.execPath : findPython(),
      runtime === 'npm' ? [npmCli, ...args] : ['-m', 'runpane', ...args],
      { cwd: rootDir, encoding: 'utf8', timeout: 10_000, env: { ...process.env, PANE_DIR: paneDir, PYTHONPATH: pythonSource, PYTHONDONTWRITEBYTECODE: '1' } },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout: stdout.trim(), stderr }));
  });
  try {
    for (const runtime of ['npm', 'pip']) {
      for (const [args, channel, request] of cases) {
        const output = await withFakeDaemon(paneDir, (frame) => {
          assert.strictEqual(frame.channel, channel, `${runtime} ${args.join(' ')}`);
          assert.deepStrictEqual(frame.args, [request], `${runtime} ${args.join(' ')}`);
          return { result: paused };
        }, () => run(runtime, [...args, '--json']));
        assert.strictEqual(output.code, 0, `${runtime} ${args.join(' ')}: ${output.stderr}`);
        assert.deepStrictEqual(JSON.parse(output.stdout), paused);
      }

      const text = await withFakeDaemon(paneDir, () => ({ result: partlyResumed }), () => run(runtime, ['sessions', 'resume', '--session', 'Release']));
      assert.strictEqual(text.code, 1, `${runtime} exits 1 when a tab could not resume`);
      assert.deepStrictEqual(text.stdout.split(/\r?\n/), [
        'Session Release: 1 tab(s) resumed, 1 could not start.',
        'FAIL panel panel-2: codex is not installed',
        'Next: runpane watch --session session-1 --until-event --json',
      ], `${runtime} resume text`);

      const requests = [];
      const refused = await withFakeDaemon(paneDir, () => ({ result: paused }), () => run(runtime, ['panes', 'pause', '--pane', 'pane-1', '--json']),
        (frame) => { if (frame.type === 'request') requests.push(frame.channel); });
      assert.notStrictEqual(refused.code, 0, `${runtime} panes pause without --yes must refuse`);
      assert.match(refused.stdout + refused.stderr, /Rerun with --yes/);
      assert.ok(!requests.includes('runpane:panes:pause'), `${runtime} sent a pause it was not allowed to`);
    }
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
}

async function checkSessionRuntime() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runSessionsCreate } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runtime-contract-'));
  const file = path.join(directory, 'session.json');
  const input = { name: 'WSL planning', runtime: 'wsl', wslDistribution: 'Ubuntu-24.04', isPinned: true };
  fs.writeFileSync(file, JSON.stringify(input));
  const originalInvoke = daemonClient.invokeDaemon;
  const originalLog = console.log;
  let received;
  daemonClient.invokeDaemon = async (channel, args) => {
    assert.strictEqual(channel, 'runpane:sessions:create');
    received = args[0];
    return { ok: true, session: { ...input, id: 'session', associations: [] } };
  };
  console.log = () => {};
  try {
    assert.strictEqual(await runSessionsCreate(parseRunpaneArgs(['sessions', 'create', '--from-json', file, '--json'])), 0);
    assert.strictEqual(received.runtime, 'wsl');
    assert.strictEqual(received.wslDistribution, 'Ubuntu-24.04');
    assert.strictEqual(received.isPinned, true);
  } finally {
    daemonClient.invokeDaemon = originalInvoke;
    console.log = originalLog;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** Collecting mode of the CLI decoder copy: every problem at once, "missing" for absent fields. */
function checkBoundaryDecoderCollectsEveryIssue() {
  const { boundary, decodeBoundary, decodeBoundaryAll, BoundaryDecodeIssues } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'boundaryDecoder.js'));
  const schema = boundary.object({
    items: boundary.array(boundary.object({
      label: boundary.nonEmptyString,
      url: boundary.refine(boundary.nonEmptyString, (url) => url.startsWith('https://'), 'expected an https URL'),
    })),
    tags: boundary.optional(boundary.array(boundary.string)),
    choice: boundary.optional(boundary.union(boundary.literal('a'), boundary.object({ label: boundary.string }))),
  });
  assert.throws(() => decodeBoundaryAll({ items: [{}, { label: 'x', url: 'ftp://x' }], tags: [1], choice: {} }, schema), (error) => {
    assert.ok(error instanceof BoundaryDecodeIssues);
    assert.deepStrictEqual(error.issues.map((issue) => `${issue.where}: ${issue.message}`), [
      'items[0].label: missing',
      'items[0].url: missing',
      'items[1].url: expected an https URL',
      'tags[0]: expected string',
      'choice: did not match any allowed shape',
    ]);
    return true;
  });
  assert.throws(() => decodeBoundaryAll('x', schema), /^BoundaryDecodeIssues: input: expected object$/);
  const valid = { items: [{ label: 'x', url: 'https://x' }], tags: ['t'], choice: 'a' };
  assert.deepStrictEqual(decodeBoundaryAll(valid, schema), decodeBoundary(valid, schema));
  assert.throws(() => decodeBoundary({ items: [{}] }, schema), /input\.items\.0\.label: expected string/);
}

/** `sessions update --from-json` names every payload problem in one error before reaching the daemon. */
async function checkSessionPayloadErrors() {
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const { runSessionsUpdate, runSessionsCreate } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'localControl.js'));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-session-payload-'));
  const file = path.join(directory, 'update.json');
  const originalInvoke = daemonClient.invokeDaemon;
  const originalLog = console.log;
  const calls = [];
  daemonClient.invokeDaemon = async (channel, args) => {
    calls.push({ channel, args });
    return { ok: true, session: { id: 'coordinator', name: 'Coordinator', associations: [] } };
  };
  console.log = () => {};
  try {
    fs.writeFileSync(file, JSON.stringify({
      outputs: [{}],
      evidence: [{ label: 'x', url: 'ftp://x', addedAt: 'now' }],
      decisions: [1],
    }));
    await assert.rejects(runSessionsUpdate(parseRunpaneArgs(['sessions', 'update', '--session', 'coordinator', '--from-json', file])), (error) => {
      assert.strictEqual(error.code, 'ERR_SESSION_PAYLOAD_INVALID');
      assert.strictEqual(error.message, 'The Session update payload has 6 problems: decisions[0]: expected string; '
        + 'evidence[0].url: expected a URL starting with https://, http://, file:// or grain://; '
        + 'evidence[0].addedAt: expected an ISO 8601 date such as 2026-10-14T09:30:00Z; '
        + 'outputs[0].label: missing; outputs[0].url: missing; outputs[0].addedAt: missing. Nothing was changed.');
      assertIncludes(error.next, 'outputs and evidence items are {"label": string, "url": https/http/file/grain URL, "addedAt": ISO 8601 date');
      assertIncludes(error.next, 'runpane agent-context --command "sessions update"');
      return true;
    });
    assert.strictEqual(calls.length, 0, 'an invalid payload must not reach the daemon');

    fs.writeFileSync(file, JSON.stringify({ name: 'Bad', outputs: 'x' }));
    await assert.rejects(runSessionsCreate(parseRunpaneArgs(['sessions', 'create', '--from-json', file])), /The Session create payload has 1 problem: outputs: expected array\./);

    const valid = {
      decisions: ['Ship'],
      blockers: [],
      outputs: [{ label: 'PR', url: 'https://github.com/o/r/pull/1', addedAt: '2026-10-14T09:30:00Z', kind: 'pull-request' }],
      evidence: [{ label: 'Log', url: 'file:///tmp/log.txt', addedAt: '2026-10-14', provenance: 'qa' }],
      report: {
        summary: 'Done', status: 'verified', reportedAt: '2026-10-14T09:31:00Z', provenance: 'qa agent',
        evidence: [{ label: 'Page', url: 'grain://page', addedAt: '2026-10-14T09:30:00Z' }],
      },
      expectedRevision: 3,
    };
    fs.writeFileSync(file, JSON.stringify(valid));
    assert.strictEqual(await runSessionsUpdate(parseRunpaneArgs(['sessions', 'update', '--session', 'coordinator', '--from-json', file, '--json'])), 0);
    assert.deepStrictEqual(calls[0].args[0], { selector: { sessionId: 'coordinator' }, input: valid });
  } finally {
    daemonClient.invokeDaemon = originalInvoke;
    console.log = originalLog;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function runControlProcess(runtime, args, paneDir) {
  return new Promise((resolve, reject) => {
    childProcess.execFile(runtime === 'npm' ? process.execPath : findPython(),
      runtime === 'npm' ? [npmCli, ...args] : args,
      {
        cwd: rootDir, encoding: 'utf8', timeout: 10_000,
        env: { ...process.env, PANE_DIR: paneDir, PYTHONPATH: pythonSource, PYTHONDONTWRITEBYTECODE: '1' },
      },
      (error, stdout, stderr) => error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(stdout.trim()));
  });
}

async function checkPythonDaemonTimeouts() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-timeout-'));
  try {
    let requests = 0;
    const output = await withFakeDaemon(paneDir, () => ({
      result: { recovered: true }, delayMs: ++requests === 1 ? 250 : 0,
    }), () => runControlProcess('pip', ['-c', `
import json
from runpane.daemon_client import invoke_daemon
try:
    invoke_daemon("test:timeout", timeout_ms=50)
    code = None
except Exception as error:
    code = getattr(error, "code", type(error).__name__)
result = invoke_daemon("test:recovery", timeout_ms=1000)
print(json.dumps({"code": code, "recovered": result["recovered"]}))
`], paneDir));
    assert.deepStrictEqual(JSON.parse(output), { code: 'ERR_RUNPANE_DAEMON_TIMEOUT', recovered: true });

    requests = 0;
    const follow = await withFakeDaemon(paneDir, () => ({
      result: watchResult(9), delayMs: ++requests === 1 ? 6500 : 0,
    }), () => runWatchCli('pip', ['watch', '--follow', '--timeout-ms', '1', '--heartbeat', '0'], paneDir,
      stdout => stdout.includes('WATCH RECONNECTED gen 9'), 12_000));
    assertIncludes(follow.stdout, 'WATCH ERROR ERR_RUNPANE_DAEMON_TIMEOUT:');
    assertIncludes(follow.stdout, 'WATCH RECONNECTED gen 9');
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
}

function checkLeadingDashTextArguments() {
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const cases = [
    ['--text', 'panelInput', 'panel_input'], ['--prompt', 'initialInput', 'initial_input'],
    ['--initial-input', 'initialInput', 'initial_input'], ['--title', 'title', 'title'],
    ['--name', 'name', 'name'], ['--name-contains', 'nameContains', 'name_contains'],
  ];
  for (const [flag, nodeKey] of cases) {
    assert.strictEqual(parseRunpaneArgs(['panels', 'submit', flag, '- fix the tests'])[nodeKey], '- fix the tests');
    assert.strictEqual(parseRunpaneArgs(['panels', 'submit', flag, '--yes'])[nodeKey], '--yes');
    assert.throws(() => parseRunpaneArgs(['panels', 'submit', flag]), /requires a value/);
  }
  assert.throws(() => parseRunpaneArgs(['watch', '--timeout-ms', '--json']), /requires a value/);
  const python = JSON.parse(runPythonSnippet(`
import json
import sys
from runpane.cli import parse_args
results = []
for flag, _node_key, key in json.loads(sys.stdin.read()):
    results.append([getattr(parse_args(["panels", "submit", flag, value]), key) for value in ["- fix the tests", "--yes"]])
    try:
        parse_args(["panels", "submit", flag])
        raise AssertionError("Missing value was accepted")
    except ValueError:
        pass
try:
    parse_args(["watch", "--timeout-ms", "--json"])
    raise AssertionError("Missing timeout was accepted")
except ValueError:
    pass
print(json.dumps(results))
`, JSON.stringify(cases)));
  assert.deepStrictEqual(python, cases.map(() => ['- fix the tests', '--yes']));
}

async function checkDryRunMessages() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-dry-run-messages-'));
  try {
    for (const runtime of ['npm', 'pip']) {
      for (const command of ['pin', 'unpin', 'create', 'adopt']) {
        const args = ['panes', command, '--dry-run'];
        if (command === 'pin' || command === 'unpin') args.push('--pane', 's1');
        else args.push('--repo', 'active', '--name', 'Work', '--agent', 'codex');
        if (command === 'adopt') args.push('--path', '/work/tree');
        const output = await withFakeDaemon(paneDir, () => ({ result: command === 'pin' || command === 'unpin'
          ? { ok: true, dryRun: true, paneId: 's1', pinned: command === 'pin' }
          : { ok: true, repo: { id: 1, name: 'Example', path: '/repo', active: true, sessionCount: 0 },
            items: [{ ok: true, index: 0, name: 'Work', pinned: true }] },
        }), () => runControlProcess(runtime, runtime === 'npm' ? args : ['-m', 'runpane', ...args], paneDir));
        assert.strictEqual(output, `Would ${command} ${command === 'pin' || command === 'unpin' ? 's1' : 'Work'}`);
      }
      const inputPath = path.join(paneDir, 'create.json');
      fs.writeFileSync(inputPath, JSON.stringify({ repo: 'active', dryRun: true,
        panes: [{ name: 'Preview', tool: { agent: 'codex' } }] }));
      const args = ['panes', 'create', '--from-json', inputPath, '--yes'];
      const output = await withFakeDaemon(paneDir, () => ({ result: {
        ok: true, repo: { id: 1, name: 'Example', path: '/repo', active: true, sessionCount: 0 },
        items: [{ ok: true, index: 0, name: 'Preview', pinned: true }],
      } }), () => runControlProcess(runtime, runtime === 'npm' ? args : ['-m', 'runpane', ...args], paneDir));
      assert.strictEqual(output, 'Would create Preview', 'JSON dryRun requests must also print as previews');
    }
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
}

/**
 * Pane's card check before a card waits: its warnings reach stderr before the answer, --check
 * prints the checked card and posts nothing, and a local file given as url is sent as its path.
 */
async function checkNotifyCardCheck() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-notify-check-'));
  const outsidePane = { PANE_SESSION_ID: '', PANE_PANEL_ID: '', RUNPANE_NOTIFY_AGENT: '', RUNPANE_NOTIFY_RETURN_AFTER_MS: '' };
  const warning = 'Attached /tmp/mock/index.html as a link: the card names it but --links didn\'t.';
  const mockUps = path.resolve('/tmp/mock ups/index.html');
  const notes = path.resolve('/tmp/notes.md');
  const links = JSON.stringify([{ label: 'Mock-ups', url: pathToFileURL(mockUps).href }, { label: 'Plan', url: '/tmp/plan.md' }, { label: 'PR #1611', url: 'https://github.com/org/repo/pull/1611' }, { label: 'Notes', url: pathToFileURL(notes).href.replace('file://', 'file://LOCALHOST') }, { label: 'Spec', url: 'C:\\specs\\a.md' }]);
  const card = ['notify', '--ui', 'approve', '--title', 'Ship the mock-ups?', '--links', links];
  const sentLinks = [{ label: 'Mock-ups', path: mockUps }, { label: 'Plan', path: '/tmp/plan.md' }, { label: 'PR #1611', url: 'https://github.com/org/repo/pull/1611' }, { label: 'Notes', path: notes }, { label: 'Spec', path: 'C:\\specs\\a.md' }];
  const sent = { npm: [], pip: [] };
  try {
    for (const runtime of ['npm', 'pip']) {
      const run = await withFakeDaemon(paneDir, (frame) => {
        sent[runtime].push(frame);
        if (frame.channel === 'runpane:notify:check') return { result: { check: true, card: frame.args[0], warnings: [warning] } };
        return { result: { approved: true, warnings: [warning] } };
      }, () => runCliOnce(runtime, [...card, '--json'], paneDir, 20_000, outsidePane));
      assert.strictEqual(run.code, 0, `${runtime} notify: ${run.stderr}`);
      assert.strictEqual(run.stderr.trim(), `Warning: ${warning}`, `${runtime} notify prints the check's warnings on stderr`);
      assert.deepStrictEqual(JSON.parse(run.stdout), { approved: true, warnings: [warning] });
      assert.deepStrictEqual(sent[runtime].map((frame) => frame.channel), ['runpane:notify:check', 'runpane:notify']);
      assert.deepStrictEqual(sent[runtime][0].args[0].links, sentLinks, `${runtime} notify sends a local file url as its path`);

      // --check: the checked card, and nothing posted.
      const checked = await withFakeDaemon(paneDir, (frame) => {
        sent[runtime].push(frame);
        return { result: { check: true, card: { ui: 'approve', title: 'Ship the mock-ups?', links: sentLinks }, warnings: [warning] } };
      }, () => runCliOnce(runtime, [...card, '--check', '--json'], paneDir, 20_000, outsidePane));
      assert.strictEqual(checked.code, 0, `${runtime} notify --check: ${checked.stderr}`);
      assert.deepStrictEqual(JSON.parse(checked.stdout), { check: true, card: { ui: 'approve', title: 'Ship the mock-ups?', links: sentLinks }, warnings: [warning] });
      assert.strictEqual(sent[runtime].at(-1).channel, 'runpane:notify:check');
      assert.strictEqual(sent[runtime].length, 3, `${runtime} notify --check posts nothing`);
      const text = await withFakeDaemon(paneDir, () => ({ result: { check: true, card: { ui: 'approve', title: 'Ship the mock-ups?', links: sentLinks }, warnings: [] } }),
        () => runCliOnce(runtime, [...card, '--check'], paneDir, 20_000, outsidePane));
      assert.strictEqual(text.stdout.replace(/\r\n/g, '\n').trim(), [
        'Checked, not posted: Ship the mock-ups?',
        'Links:',
        `  Mock-ups: ${mockUps}`,
        '  Plan: /tmp/plan.md',
        '  PR #1611: https://github.com/org/repo/pull/1611',
        `  Notes: ${notes}`,
        '  Spec: C:\\specs\\a.md',
        'No warnings.',
      ].join('\n'), `${runtime} notify --check text`);

      // A refusal from the check ends the call before the card is posted.
      const refusedFrames = [];
      const refused = await withFakeDaemon(paneDir, (frame) => {
        refusedFrames.push(frame.channel);
        return { error: { message: 'The card names a file that isn\'t on this computer.', code: 'ERR_NOTIFY_UNLINKED_PATH', next: 'Pass it in --links.' } };
      }, () => runCliOnce(runtime, ['notify', '--ui', 'approve', '--title', 'Ship /tmp/nope/x.md?', '--json'], paneDir, 20_000, outsidePane));
      assert.notStrictEqual(refused.code, 0, `${runtime} notify refused by its check`);
      assert.match(refused.stderr, /ERR_NOTIFY_UNLINKED_PATH|isn't on this computer/u);
      assert.deepStrictEqual(refusedFrames, ['runpane:notify:check'], `${runtime} notify posts nothing its check refused`);

      // No Pane: --check is unavailable, and says so.
      const offline = await runCliOnce(runtime, [...card, '--check', '--json'], paneDir, 20_000, outsidePane);
      assert.notStrictEqual(offline.code, 0);
      assert.match(offline.stderr, /can't check a card without posting it/u, `${runtime} notify --check without Pane: ${offline.stderr}`);
    }
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
}

/**
 * --headline, --subhead and a choice's "short": both CLIs send them as Pane takes them (compact on
 * notify, --update and report --state blocked), print the checked small text, and warn when an older
 * Pane drops them.
 */
async function checkNotifyCompact() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-notify-compact-'));
  const outsidePane = { PANE_SESSION_ID: '', PANE_PANEL_ID: '', RUNPANE_NOTIFY_AGENT: '', RUNPANE_NOTIFY_RETURN_AFTER_MS: '' };
  const older = 'This Pane is older than this runpane and does not keep --headline, --subhead or "short": the card is posted without them, and phones show its title and labels. Update Pane (runpane update) to use them.';
  const choices = [{ label: 'Ship it', recommended: true, short: 'Ship' }, { label: 'Wait a day' }];
  const card = ['notify', '--ui', 'options', '--title', 'Ship 2.5 to the stable channel today?', '--context', 'Intel builds are green.',
    '--headline', 'Ship 2.5 today?', '--subhead', 'Intel builds are green', '--choices', JSON.stringify(choices)];
  const sentCard = {
    ui: 'options', title: 'Ship 2.5 to the stable channel today?', context: 'Intel builds are green.', choices,
    compact: { headline: 'Ship 2.5 today?', subhead: 'Intel builds are green' }, caller: { cwd: rootDir },
  };
  const small = {
    headline: { text: 'Ship 2.5 today?', from: 'agent' },
    subhead: { text: 'Intel builds are green', from: 'agent' },
    words: [{ text: 'Ship', from: 'agent' }, { text: 'Wait a…', from: 'cut' }],
    open: 'Open on the computer',
  };
  const reportResult = { ok: true, paneId: 'pane-1', panelId: 'panel-1', report: { state: 'blocked', question: 'Q-3: Id or number?', reportedAt: '2026-11-15T00:00:00.000Z' }, sessionIds: [], liveWatchers: 0 };
  const sent = { npm: [], pip: [] };
  // Drops what an older Pane does not know, as it would.
  const withoutCompact = ({ compact: _compact, choices: given, ...rest }) => ({ ...rest, choices: given.map(({ short: _short, ...choice }) => choice) });
  try {
    for (const runtime of ['npm', 'pip']) {
      // The card waits: compact and short reach the check and the card, and a Pane that keeps them warns of nothing.
      const run = await withFakeDaemon(paneDir, (frame) => {
        sent[runtime].push(frame);
        if (frame.channel === 'runpane:notify:check') return { result: { check: true, card: frame.args[0], warnings: [], small } };
        return { result: { answer: 'Ship it' } };
      }, () => runCliOnce(runtime, [...card, '--json'], paneDir, 20_000, outsidePane));
      assert.strictEqual(run.code, 0, `${runtime} notify --headline: ${run.stderr}`);
      assert.strictEqual(run.stderr.trim(), '', `${runtime} notify warns of nothing when Pane keeps the small text`);
      assert.deepStrictEqual(sent[runtime].map((frame) => frame.channel), ['runpane:notify:check', 'runpane:notify']);
      assert.deepStrictEqual(sent[runtime][0].args[0], sentCard, `${runtime} notify checks compact and short`);
      assert.deepStrictEqual(sent[runtime][1].args[0], sentCard, `${runtime} notify sends compact and short`);

      // --update takes them too, sent as compact.
      const updated = await withFakeDaemon(paneDir, (frame) => {
        sent[runtime].push(frame);
        if (frame.channel === 'runpane:notify:check') return { result: { check: true, card: frame.args[0], warnings: [] } };
        return { result: { answer: 'Ship it' } };
      }, () => runCliOnce(runtime, ['notify', '--update', 'Q-20', '--what-changed', 'Shorter headline', '--headline', 'Ship today?', '--json'], paneDir, 20_000, outsidePane));
      assert.strictEqual(updated.code, 0, `${runtime} notify --update --headline: ${updated.stderr}`);
      assert.deepStrictEqual(sent[runtime].at(-1).args[0], { update: 'Q-20', whatChanged: 'Shorter headline', compact: { headline: 'Ship today?' }, caller: { cwd: rootDir } });

      // --check prints the small text, each part marked as the agent's or cut down.
      const text = await withFakeDaemon(paneDir, () => ({ result: { check: true, card: sentCard, warnings: [], small } }),
        () => runCliOnce(runtime, [...card, '--check'], paneDir, 20_000, outsidePane));
      assert.strictEqual(text.code, 0, `${runtime} notify --check: ${text.stderr}`);
      assert.strictEqual(text.stdout.replace(/\r\n/g, '\n').trim(), [
        'Checked, not posted: Ship 2.5 to the stable channel today?',
        'Context: Intel builds are green.',
        'Small text (phones, widgets, the Watch):',
        "  Headline: Ship 2.5 today?  (agent's)",
        "  Subhead:  Intel builds are green  (agent's)",
        "  Buttons:  Ship  (agent's) · Wait a…  (cut down)",
        "  Open:     Open on the computer (where the buttons don't fit)",
        'No warnings.',
      ].join('\n'), `${runtime} notify --check small text`);
      const bare = await withFakeDaemon(paneDir, () => ({ result: { check: true, card: { ui: 'approve', title: 'Drop it?' }, warnings: [],
        small: { headline: { text: 'Drop it?', from: 'cut' }, words: [], open: null } } }),
      () => runCliOnce(runtime, ['notify', '--ui', 'approve', '--title', 'Drop it?', '--check'], paneDir, 20_000, outsidePane));
      assert.strictEqual(bare.stdout.replace(/\r\n/g, '\n').trim(), [
        'Checked, not posted: Drop it?',
        'Small text (phones, widgets, the Watch):',
        '  Headline: Drop it?  (cut down)',
        '  Subhead:  (none: the card has no context)',
        'No warnings.',
      ].join('\n'), `${runtime} notify --check small text without a subhead, buttons or open`);

      // An older Pane drops compact and short without a word: --check and the waiting card say so.
      const olderCheck = await withFakeDaemon(paneDir, (frame) => ({ result: { check: true, card: withoutCompact(frame.args[0]), warnings: [] } }),
        () => runCliOnce(runtime, [...card, '--check', '--json'], paneDir, 20_000, outsidePane));
      assert.deepStrictEqual(JSON.parse(olderCheck.stdout).warnings, [older], `${runtime} notify --check --json on an older Pane`);
      const olderText = await withFakeDaemon(paneDir, (frame) => ({ result: { check: true, card: withoutCompact(frame.args[0]), warnings: [] } }),
        () => runCliOnce(runtime, [...card, '--check'], paneDir, 20_000, outsidePane));
      assert.ok(olderText.stdout.replace(/\r\n/g, '\n').trim().endsWith(`\nWarning: ${older}`), `${runtime} notify --check on an older Pane: ${olderText.stdout}`);
      const olderWait = await withFakeDaemon(paneDir, (frame) => (frame.channel === 'runpane:notify:check'
        ? { result: { check: true, card: withoutCompact(frame.args[0]), warnings: ['Pane changed the title.'] } }
        : { result: { answer: 'Ship it' } }),
      () => runCliOnce(runtime, [...card, '--json'], paneDir, 20_000, outsidePane));
      assert.strictEqual(olderWait.stderr.replace(/\r\n/g, '\n').trim(), `Warning: Pane changed the title.\nWarning: ${older}`, `${runtime} notify warns before it waits on an older Pane`);
      // Only "short" sent: the warning still names what was dropped.
      const shortOnly = await withFakeDaemon(paneDir, (frame) => ({ result: { check: true, card: withoutCompact({ ...frame.args[0], compact: undefined }), warnings: [] } }),
        () => runCliOnce(runtime, ['notify', '--ui', 'options', '--title', 'T', '--choices', JSON.stringify(choices), '--check', '--json'], paneDir, 20_000, outsidePane));
      assert.deepStrictEqual(JSON.parse(shortOnly.stdout).warnings, [older], `${runtime} warns when only short was dropped`);
      // Nothing small sent: no warning, whatever the Pane.
      const plain = await withFakeDaemon(paneDir, (frame) => ({ result: { check: true, card: frame.args[0], warnings: [] } }),
        () => runCliOnce(runtime, ['notify', '--ui', 'approve', '--title', 'Drop it?', '--check', '--json'], paneDir, 20_000, outsidePane));
      assert.deepStrictEqual(JSON.parse(plain.stdout).warnings, [], `${runtime} no older-Pane warning without small text`);

      // report --state blocked sends compact, with or without --choices.
      for (const extra of [[], ['--choices', JSON.stringify(choices)]]) {
        const frames = [];
        const reported = await withFakeDaemon(paneDir, (frame) => { frames.push(frame); return { result: reportResult }; },
          () => runCliOnce(runtime, ['report', '--state', 'blocked', '--question', 'Q-3: Id or number?', '--headline', 'Id or number?', '--subhead', 'Names the files', ...extra, '--panel', 'panel-1', '--json'], paneDir));
        assert.strictEqual(reported.code, 0, `${runtime} report --headline ${extra.join(' ')}: ${reported.stderr}`);
        assert.strictEqual(frames[0].channel, 'runpane:report');
        assert.deepStrictEqual(frames[0].args[0].compact, { headline: 'Id or number?', subhead: 'Names the files' }, `${runtime} report sends compact`);
        assert.deepStrictEqual(frames[0].args[0].choices, extra.length ? choices : undefined, `${runtime} report keeps short on its choices`);
      }

      // #1975: report --act-in names the tab to act in; --links takes a tab; panels open takes a tab's pane:// link with no --pane.
      const actFrames = [];
      const acted = await withFakeDaemon(paneDir, (frame) => { actFrames.push(frame); return { result: reportResult }; },
        () => runCliOnce(runtime, ['report', '--state', 'blocked', '--question', 'Q-4: Sign in to Stripe?', '--act-in', 'panel-2', '--panel', 'panel-1', '--json'], paneDir));
      assert.strictEqual(acted.code, 0, `${runtime} report --act-in: ${acted.stderr}`);
      assert.strictEqual(actFrames[0].args[0].actIn, 'panel-2', `${runtime} report sends actIn`);

      const tabCard = await withFakeDaemon(paneDir, (frame) => ({ result: { check: true, card: frame.args[0], warnings: [] } }),
        () => runCliOnce(runtime, ['notify', '--ui', 'approve', '--title', 'Sign in?', '--links', '[{"label":"Sign-in tab","panel":"panel-2"},{"label":"Logs","panel":"panel-3","pane":"pane-9"}]', '--check', '--json'], paneDir, 20_000, outsidePane));
      assert.strictEqual(tabCard.code, 0, `${runtime} notify --links with a tab: ${tabCard.stderr}`);
      assert.deepStrictEqual(JSON.parse(tabCard.stdout).card.links, [{ label: 'Sign-in tab', panel: 'panel-2' }, { label: 'Logs', panel: 'panel-3', pane: 'pane-9' }], `${runtime} sends tab links`);

      const openFrames = [];
      const openedTab = await withFakeDaemon(paneDir, (frame) => { openFrames.push(frame); return { result: { ok: true, paneId: 'pane-9', panelId: 'panel-3', type: 'terminal', title: 'Logs', placement: 'split', active: true, reused: true } }; },
        () => runCliOnce(runtime, ['panels', 'open', '--url', 'pane://open?pane=pane-9&panel=panel-3', '--yes', '--json'], paneDir, 20_000, outsidePane));
      assert.strictEqual(openedTab.code, 0, `${runtime} panels open pane:// link: ${openedTab.stderr}`);
      assert.deepStrictEqual([openFrames[0].channel, openFrames[0].args[0].paneId, openFrames[0].args[0].url], ['runpane:panels:open', 'pane-9', 'pane://open?pane=pane-9&panel=panel-3'], `${runtime} panels open names the link's Pane`);
      assert.strictEqual(JSON.parse(openedTab.stdout).type, 'terminal', `${runtime} panels open reports the tab's own type`);
    }
    assert.deepStrictEqual(sent.pip.map((frame) => [frame.channel, frame.args]), sent.npm.map((frame) => [frame.channel, frame.args]), 'Python and Node send the small text alike');
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
}

async function checkNotifyParity() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-notify-'));
  const insidePane = {
    PANE_SESSION_ID: 'session-1', PANE_PANEL_ID: 'panel-1', RUNPANE_NOTIFY_AGENT: 'Cursor', RUNPANE_NOTIFY_RETURN_AFTER_MS: '50000',
  };
  const outsidePane = { PANE_SESSION_ID: '', PANE_PANEL_ID: '', RUNPANE_NOTIFY_AGENT: '', RUNPANE_NOTIFY_RETURN_AFTER_MS: '' };
  const ask = [
    'notify', '--ui', 'options', '--title', 'Which database?', '--context', 'For the cache.',
    '--choices=[{"label":"Redis","recommended":true},{"label":"SQLite","detail":"No server"}]',
  ];
  // Each daemon result and the one line a person sees for it.
  const results = [
    [{ answer: 'Redis', note: 'Keep it small.' }, 'Answer: Redis. Note: Keep it small.'],
    [{ approved: false }, 'Denied'],
    [{ delivered: 'inbox' }, 'Added to the Notify inbox.'],
    // `notify --resume` on a secret card returns what `secrets request` would.
    [{ status: 'saved', project: 'stripe', name: 'STRIPE_SECRET_KEY' }, 'Saved as stripe/STRIPE_SECRET_KEY'],
    [{ status: 'declined' }, 'Declined'],
    [{ waiting: true, id: 'n-1', next: 'Call `runpane notify --resume n-1` now.' }, 'Still waiting (id n-1). Call `runpane notify --resume n-1` now.'],
    // A typed reply may be an answer or a question; the reader says which with --took.
    [{ reply: 'Only if it can be undone', picks: ['Yes', 'One train'], id: 'n-1', replyId: 'r-1', next: 'Run `runpane notify --took r-1 answer` if this answers it.' },
      'Reply r-1 on n-1: "Only if it can be undone" (picked: Yes · One train). Run `runpane notify --took r-1 answer` if this answers it.'],
    // A partial pick keeps its question's place (D-294 replies carry their own id).
    [{ reply: 'Only the train', picks: ['', 'One train'], id: 'n-1', replyId: 'r-2', next: 'Run `runpane notify --took r-2 answer` if this answers it.' },
      'Reply r-2 on n-1: "Only the train" (picked: — · One train). Run `runpane notify --took r-2 answer` if this answers it.'],
    [{ answer: 'Yes · One train', answers: ['Yes', 'One train'] }, 'Answer: Yes · One train'],
    [{ took: 'question', id: 'n-1' }, 'Taken as a question (id n-1).'],
    [{ closed: true, id: 'n-1' }, 'Closed n-1. Nothing was sent.'],
  ];
  const links = [{ label: 'Notes', path: 'docs/RELEASE.md' }, { label: 'PR #812', url: 'https://github.com/org/repo/pull/812' }];
  const notifyLinks = JSON.stringify(links);
  const questions = [
    { title: 'Release notes', choices: [{ label: 'Ship', recommended: true }, { label: 'Hold' }] },
    { title: 'Intel build', choices: [{ label: 'Include' }, { label: 'Skip', detail: 'Ships a day sooner' }] },
  ];
  const notifyQuestions = JSON.stringify(questions);
  const frames = { npm: [], pip: [] };
  const checks = { npm: [], pip: [] };
  // Every card runs Pane's check before it waits; its frames are kept apart from the notify ones.
  const notifyReply = (runtime, result, warnings = []) => (frame) => {
    if (frame.channel === 'runpane:notify:check') {
      checks[runtime].push(frame);
      return { result: { check: true, card: frame.args[0], warnings } };
    }
    frames[runtime].push(frame);
    return { result };
  };
  try {
    for (const runtime of ['npm', 'pip']) {
      for (const [result, line] of results) {
        for (const json of [true, false]) {
          const run = await withFakeDaemon(paneDir, notifyReply(runtime, result), () => runCliOnce(runtime, json ? [...ask, '--json'] : ask, paneDir, 20_000, insidePane));
          assert.strictEqual(run.code, 0, `${runtime} notify exited ${run.code}. stdout=${run.stdout} stderr=${run.stderr}`);
          if (json) assert.deepStrictEqual(JSON.parse(run.stdout), result, `${runtime} notify --json printed the wrong result`);
          else assert.strictEqual(run.stdout.trim(), line, `${runtime} notify printed the wrong line`);
        }
      }
      // links go with any ui, and reach Pane as given.
      const linked = await withFakeDaemon(paneDir, notifyReply(runtime, { delivered: 'screen' }), () => runCliOnce(runtime, ['notify', '--ui', 'info', '--title', 'Notes are ready', '--links', notifyLinks, '--json'], paneDir, 20_000, outsidePane));
      assert.deepStrictEqual(JSON.parse(linked.stdout), { delivered: 'screen' }, `${runtime} notify --links: ${linked.stderr}`);
      const approval = await withFakeDaemon(paneDir, notifyReply(runtime, { approved: true }), () => runCliOnce(runtime, [
        'notify', '--ui', 'approve', '--title', 'Drop the table?', '--detail', 'DROP TABLE t;', '--detail-label', 'Show the SQL', '--json',
      ], paneDir, 20_000, outsidePane));
      assert.deepStrictEqual(JSON.parse(approval.stdout), { approved: true });
      const resumed = await withFakeDaemon(paneDir, notifyReply(runtime, { approved: true }), () => runCliOnce(runtime, ['notify', '--resume', 'n-1', '--json'], paneDir, 20_000, outsidePane));
      assert.deepStrictEqual(JSON.parse(resumed.stdout), { approved: true });
      // --took takes its id and then answer or question; --update needs whatChanged, and asked when it answers a typed question.
      const took = await withFakeDaemon(paneDir, notifyReply(runtime, { took: 'answer', id: 'n-1' }), () => runCliOnce(runtime, ['notify', '--took', 'Q-20', 'answer'], paneDir, 20_000, outsidePane));
      assert.strictEqual(took.stdout.trim(), 'Taken as the answer (id n-1).', `${runtime} notify --took: ${took.stderr}`);
      await withFakeDaemon(paneDir, notifyReply(runtime, { took: 'question', id: 'n-1' }), () => runCliOnce(runtime, ['notify', '--took=Q-20', 'question', '--status', 'Checking the logs', '--json'], paneDir, 20_000, outsidePane));
      const updated = await withFakeDaemon(paneDir, notifyReply(runtime, { answer: 'Turn it on' }), () => runCliOnce(runtime, [
        'notify', '--update', 'Q-20', '--asked', 'Can it be undone?', '--what-changed', 'Added: Settings turns it off',
        '--context', 'It can be undone.', '--choices', '[{"label":"Turn it on","was":"Yes"},{"label":"Wait"}]', '--links', '[{"label":"Q-19","approval":"Q-19"}]', '--json',
      ], paneDir, 20_000, insidePane));
      assert.deepStrictEqual(JSON.parse(updated.stdout), { answer: 'Turn it on' }, `${runtime} notify --update: ${updated.stderr}`);
      await withFakeDaemon(paneDir, notifyReply(runtime, { answer: 'Ship · Skip', answers: ['Ship', 'Skip'] }), () => runCliOnce(runtime, ['notify', '--ui', 'options', '--title', 'Ship 2.5?', '--questions', notifyQuestions, '--json'], paneDir, 20_000, outsidePane));
      // --close withdraws the caller's own card and sends nothing else.
      const closed = await withFakeDaemon(paneDir, notifyReply(runtime, { closed: true, id: 'n-1' }), () => runCliOnce(runtime, ['notify', '--close', 'Q-20', '--json'], paneDir, 20_000, outsidePane));
      assert.deepStrictEqual(JSON.parse(closed.stdout), { closed: true, id: 'n-1' }, `${runtime} notify --close: ${closed.stderr}`);

      // No Pane is listening: an unavailable result, not an error, so the agent asks in its terminal.
      const offline = await runCliOnce(runtime, [...ask, '--json'], paneDir, 20_000, insidePane);
      assert.strictEqual(offline.code, 0, `${runtime} notify without Pane exited ${offline.code}. stderr=${offline.stderr}`);
      assert.deepStrictEqual(JSON.parse(offline.stdout), { unavailable: 'Pane is not running.', next: 'Ask in the terminal instead.' });
    }
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
  const question = {
    ui: 'options', title: 'Which database?', context: 'For the cache.',
    choices: [{ label: 'Redis', recommended: true }, { label: 'SQLite', detail: 'No server' }],
    returnAfterMs: 50000,
    caller: { paneId: 'session-1', panelId: 'panel-1', cwd: rootDir, agent: 'Cursor' },
  };
  assert.deepStrictEqual(frames.npm.map((frame) => frame.channel), Array(results.length * 2 + 8).fill('runpane:notify'));
  assert.deepStrictEqual(frames.npm[0].args, [question]);
  assert.deepStrictEqual(frames.npm.at(-8).args, [{ ui: 'info', title: 'Notes are ready', links, caller: { cwd: rootDir } }]);
  assert.deepStrictEqual(frames.npm.at(-7).args, [{
    ui: 'approve', title: 'Drop the table?', detail: 'DROP TABLE t;', detailLabel: 'Show the SQL', caller: { cwd: rootDir },
  }]);
  assert.deepStrictEqual(frames.npm.at(-6).args, [{ resume: 'n-1', caller: { cwd: rootDir } }]);
  assert.deepStrictEqual(frames.npm.at(-5).args, [{ took: 'Q-20', tookAs: 'answer', caller: { cwd: rootDir } }]);
  assert.deepStrictEqual(frames.npm.at(-4).args, [{ took: 'Q-20', tookAs: 'question', status: 'Checking the logs', caller: { cwd: rootDir } }]);
  assert.deepStrictEqual(frames.npm.at(-3).args, [{
    update: 'Q-20', asked: 'Can it be undone?', whatChanged: 'Added: Settings turns it off', context: 'It can be undone.',
    choices: [{ label: 'Turn it on', was: 'Yes' }, { label: 'Wait' }], links: [{ label: 'Q-19', approval: 'Q-19' }],
    returnAfterMs: 50000, caller: { paneId: 'session-1', panelId: 'panel-1', cwd: rootDir, agent: 'Cursor' },
  }]);
  assert.deepStrictEqual(frames.npm.at(-2).args, [{ ui: 'options', title: 'Ship 2.5?', questions, caller: { cwd: rootDir } }]);
  assert.deepStrictEqual(frames.npm.at(-1).args, [{ close: 'Q-20', caller: { cwd: rootDir } }]);
  const Ajv = require(require.resolve('ajv', { paths: [rootDir] }));
  const ajv = new Ajv({ allErrors: true });
  const { $schema: _metaSchema, ...contractDocument } = contract;
  ajv.addSchema(contractDocument, 'contract');
  for (const frame of frames.npm) {
    const valid = ajv.compile({ $ref: 'contract#/jsonSchemas/notifyRequest' });
    assert.ok(valid(frame.args[0]), `notify sends what notifyRequest promises: ${ajv.errorsText(valid.errors)}`);
  }
  for (const [result] of results) {
    const valid = ajv.compile({ $ref: 'contract#/jsonSchemas/notifyResult' });
    assert.ok(valid(result), `notifyResult covers ${JSON.stringify(result)}: ${ajv.errorsText(valid.errors)}`);
  }
  assert.deepStrictEqual(frames.pip.map((frame) => frame.args), frames.npm.map((frame) => frame.args), 'Python and Node notify sent different requests');
  // Each card was checked first with the request it then sent; --resume, --took and --close ask nothing new.
  const asked = frames.npm.filter((frame) => frame.args[0].resume === undefined && frame.args[0].took === undefined && frame.args[0].close === undefined);
  assert.deepStrictEqual(checks.npm.map((frame) => frame.args), asked.map((frame) => frame.args), 'notify checks each card with the request it sends');
  assert.deepStrictEqual(checks.pip.map((frame) => frame.args), checks.npm.map((frame) => frame.args), 'Python and Node checked different cards');
  await checkNotifyCardCheck();
  await checkNotifyCompact();

  // Invalid input fails before any request, naming the field, the same way in both wrappers.
  const sevenLinks = JSON.stringify(Array.from({ length: 7 }, (_, index) => ({ label: `l${index}`, path: `f${index}.md` })));
  const tenChoices = JSON.stringify(Array.from({ length: 10 }, (_, index) => ({ label: `c${index}` })));
  const twoQuestions = '[{"title":"A","choices":[{"label":"a"}]},{"title":"B","choices":[{"label":"b"}]}]';
  const invalid = [
    ['ui', ['--title', 'x'], 'ui is required: options, approve, ask, or info.'],
    ['ui', ['--ui', 'poll', '--title', 'x'], 'ui must be options, approve, ask, or info; got "poll".'],
    ['title', ['--ui', 'ask'], 'title is required: one line saying what you need.'],
    ['choices', ['--ui', 'ask', '--title', 'x', '--choices', '[{"label":"a"}]'], 'choices is only for ui options; this call is ui ask.'],
    ['detail', ['--ui', 'info', '--title', 'x', '--detail', 'DROP TABLE t;'], 'detail is only for ui approve; this call is ui info.'],
    ['detailLabel', ['--ui', 'ask', '--title', 'x', '--detail-label', 'Show the SQL'], 'detailLabel is only for ui approve; this call is ui ask.'],
    ['detailLabel', ['--ui', 'approve', '--title', 'x', '--detail-label', 'Show the SQL'], 'detailLabel names the disclosure that reveals detail, so it needs detail too.'],
    ['detailLabel', ['--ui', 'approve', '--title', 'x', '--detail', 'DROP TABLE t;', '--detail-label', 'x'.repeat(41)], 'detailLabel takes up to 40 characters; got 41.'],
    ['choices', ['--ui', 'options', '--title', 'x'], undefined],
    ['choices', ['--ui', 'options', '--title', 'x', '--choices', tenChoices], 'choices takes 1 to 9 choices; got 10.'],
    ['choices', ['--ui', 'options', '--title', 'x', '--choices', '{"label":"a"}'], undefined],
    ['choices', ['--ui', 'options', '--title', 'x', '--choices', 'Redis, SQLite'], undefined],
    ['choices', ['--ui', 'options', '--title', 'x', '--choices', '[{"label":""}]'], undefined],
    ['choices', ['--ui', 'options', '--title', 'x', '--choices', '[{"label":"a","recommended":"yes"}]'], undefined],
    ['choices', ['--ui', 'options', '--title', 'x', '--choices', '[{"label":"a","detail":null}]'], undefined],
    ['choices', ['--ui', 'options', '--title', 'x', '--choices', '[{"label":"a"},{"label":"a"}]'], 'choices[1] repeats the label "a"; each choice needs its own label.'],
    ['suggestions', ['--ui', 'ask', '--title', 'x', '--suggestions', '["main",""]'], 'suggestions[1] must be non-empty text.'],
    ['action', ['--ui', 'info', '--title', 'x', '--action', '{"label":"Open"}'], undefined],
    ['resume', ['--resume', 'n-1', '--ui', 'ask'], 'resume keeps waiting on an earlier question, so it takes no other fields; remove ui.'],
    ['resume', ['--resume', 'n-1', '--links', '[{"label":"Notes","path":"a.md"}]'], 'resume keeps waiting on an earlier question, so it takes no other fields; remove links.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '{"label":"Notes","path":"a.md"}'], undefined],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', sevenLinks], 'links takes up to 6 links; got 7.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"Notes","path":"a.md","url":"https://example.com"}]'], 'links[0] has more than one of "path", "url", "approval" and "panel"; give one.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"Notes","approval":"Q-1","url":"https://example.com"}]'], 'links[0] has more than one of "path", "url", "approval" and "panel"; give one.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"Notes"}]'], 'links[0] needs one of "path" (a file), "url" (a web page), "approval" (another approval\'s id or Q-n) or "panel" (a Pane tab\'s panel id).'],
    // #1975: a Pane tab is its own kind; a pane:// URL names it.
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"Tab","panel":"p-1","url":"https://example.com"}]'], 'links[0] has more than one of "path", "url", "approval" and "panel"; give one.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"Tab","panel":" "}]'], 'links[0] panel must be a tab\'s panel id, from runpane panels list.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"Notes","path":"a.md","pane":"p"}]'], 'links[0] pane only goes with panel; link a Pane tab as {"label":…,"panel":"<panel-id>"}.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"Tab","url":"pane://open?pane=p&panel=t"}]'], 'links[0] url is a pane:// link, and url is only for http(s) pages; link a Pane tab as {"label":…,"panel":"<panel-id>"}, with the panel id from the link\'s panel=.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"Q-1","approval":" "}]'], 'links[0] approval must be another approval\'s id or Q-n.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"Notes","path":" "}]'], 'links[0] path must be non-empty text.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"PR","url":"https://example.com"},{"label":"Files","url":"ftp://files.example/a.md"}]'], 'links[1] url must start with http:// or https://; for a local file use {"label":…,"path":"/abs/path"}; url is only for http(s) pages.'],
    // On Windows another host's file:// URL is a UNC path, which both wrappers take as the path.
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"Share","url":"file://server/share/a.md"}]'], 'links[0] url is a file:// URL that names no file on this computer (it needs file:///abs/path or file://localhost/abs/path); for a local file use {"label":…,"path":"/abs/path"}.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"Docs","url":"file:docs/a.md"}]'], 'links[0] url is a file:// URL that names no file on this computer (it needs file:///abs/path or file://localhost/abs/path); for a local file use {"label":…,"path":"/abs/path"}.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"Bad","url":"file:///tmp/a%ZZ.md"}]'], 'links[0] url is a file:// URL that names no file on this computer (it needs file:///abs/path or file://localhost/abs/path); for a local file use {"label":…,"path":"/abs/path"}.'],
    ['check', ['--check', '--resume', 'n-1'], 'check shows a new card or an --update without posting it, so it does not go with --resume, --took or --close.'],
    ['check', ['--check', '--close', 'Q-20'], 'check shows a new card or an --update without posting it, so it does not go with --resume, --took or --close.'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', '[{"label":"","url":"https://example.com"}]'], 'links[0] must be an object with a non-empty "label" and one of "path", "url", "approval" or "panel".'],
    ['links', ['--ui', 'ask', '--title', 'x', '--links', `[{"label":"${'x'.repeat(81)}","path":"a.md"}]`], 'links[0] label takes up to 80 characters; got 81.'],
    ['questions', ['--ui', 'ask', '--title', 'x', '--questions', twoQuestions], 'questions is only for ui options; this call is ui ask.'],
    ['questions', ['--ui', 'options', '--title', 'x', '--choices', '[{"label":"a"}]', '--questions', twoQuestions], 'questions asks several questions in place of choices; give choices or questions, not both.'],
    ['questions', ['--ui', 'options', '--title', 'x', '--questions', '[{"title":"A","choices":[{"label":"a"}]}]'], 'questions takes 2 to 4 questions; got 1. For one question, use choices.'],
    ['questions', ['--ui', 'options', '--title', 'x', '--questions', JSON.stringify(Array(5).fill({ title: 'A', choices: [{ label: 'a' }] }))], 'questions takes 2 to 4 questions; got 5. For one question, use choices.'],
    ['questions', ['--ui', 'options', '--title', 'x', '--questions', '{"title":"A"}'], undefined],
    ['questions', ['--ui', 'options', '--title', 'x', '--questions', '[{"title":"A","choices":[{"label":"a"}]},{"title":""}]'], 'questions[1] must be an object with a non-empty "title" and "choices", a JSON array of 1 to 9 choices.'],
    ['questions', ['--ui', 'options', '--title', 'x', '--questions', '[{"title":"A","choices":[{"label":"a"}]},{"title":"B","choices":[]}]'], 'questions[1].choices takes 1 to 9 choices; got 0.'],
    ['questions', ['--ui', 'options', '--title', 'x', '--questions', `[{"title":"A","choices":[{"label":"a"}]},{"title":"B","choices":${tenChoices}}]`], 'questions[1].choices takes 1 to 9 choices; got 10.'],
    ['questions', ['--ui', 'options', '--title', 'x', '--questions', '[{"title":"A","choices":[{"label":"a"}]},{"title":"B","choices":[{"label":"b"},{"label":"b"}]}]'], 'questions[1].choices[1] repeats the label "b"; each choice needs its own label.'],
    ['choices', ['--ui', 'options', '--title', 'x', '--choices', '[{"label":"a","was":"b"}]'], 'choices[0] has "was", the old label of a reworded choice, which only --update takes.'],
    ['took', ['--took', 'Q-20'], 'took needs answer or question after the id: question if the reply asks something (it reopens the approval), answer to confirm the recorded answer.'],
    ['took', ['--took', 'Q-20', 'maybe'], 'took takes answer or question after the id; got "maybe".'],
    ['took', ['--took', ' ', 'answer'], "took must be the approval's id or Q-n, such as --took Q-20 question."],
    ['took', ['--took', 'Q-20', 'answer', '--ui', 'ask', '--title', 'x'], 'took records how a reply was taken, so it takes no other fields; remove ui, title.'],
    ['took', ['--took', 'Q-20', 'answer', '--update', 'Q-20'], 'took records how a reply was taken, so it takes no other fields; remove update.'],
    ['tookAs', ['--took-as', 'answer'], 'tookAs goes with took: --took <id|Q-n> answer|question.'],
    ['close', ['--close', ' '], "close must be the approval's id or Q-n, such as --close Q-20."],
    ['close', ['--close', 'Q-20', '--ui', 'ask', '--title', 'x'], 'close withdraws a card you asked, so it takes no other fields; remove ui, title.'],
    ['status', ['--took', 'Q-20', 'answer', '--status', 'Checking'], 'status says what you are doing about a question, so it goes with --took <id> question.'],
    ['status', ['--took', 'Q-20', 'question', '--status', ' '], 'status must be non-empty text, such as "Checking the logs".'],
    ['status', ['--ui', 'ask', '--title', 'x', '--status', 'Checking'], 'status goes with --took <id|Q-n> question.'],
    ['update', ['--update', 'Q-20', '--ui', 'ask', '--asked', 'Why?', '--what-changed', 'x'], "update changes only title, context, choices, questions, links, headline and subhead, and keeps the approval's ui; remove ui."],
    ['update', ['--update', 'Q-20', '--detail', 'x', '--relays', 'in-1', '--asked', 'Why?', '--what-changed', 'x'], "update changes only title, context, choices, questions, links, headline and subhead, and keeps the approval's ui; remove detail, relays."],
    ['headline', ['--ui', 'info', '--title', 'x', '--headline', 'Notes ready'], 'headline and subhead are for a card that waits (ui options, approve or ask), not ui info.'],
    ['headline', ['--ui', 'info', '--title', 'x', '--subhead', 'For the release'], 'headline and subhead are for a card that waits (ui options, approve or ask), not ui info.'],
    ['update', ['--update', 'Q-20', '--headline', 'x', '--detail', 'y', '--asked', 'Why?', '--what-changed', 'x'], "update changes only title, context, choices, questions, links, headline and subhead, and keeps the approval's ui; remove detail."],
    ['update', ['--update', ' ', '--asked', 'Why?', '--what-changed', 'x'], "update must be the approval's id or Q-n, such as --update Q-20."],
    ['whatChanged', ['--update', 'Q-20', '--asked', 'Why?'], 'whatChanged is required with update: one line per change, such as "Added: it can be undone from Settings".'],
    ['asked', ['--ui', 'ask', '--title', 'x', '--asked', 'Why?'], 'asked goes with --update <id|Q-n>, which saves a new version of an approval.'],
    ['title', ['--update', 'Q-20', '--asked', 'Why?', '--what-changed', 'x', '--title', ' '], 'title must be non-empty text; leave it out to keep the current one.'],
    ['questions', ['--update', 'Q-20', '--asked', 'Why?', '--what-changed', 'x', '--choices', '[{"label":"a"}]', '--questions', twoQuestions], 'questions asks several questions in place of choices; give choices or questions, not both.'],
    ['resume', ['--resume', 'n-1', '--took', 'Q-20', 'answer'], 'resume keeps waiting on an earlier question, so it takes no other fields; remove took, tookAs.'],
  ];
  const { main } = require(npmCli);
  const nodeFailures = [];
  for (const [, args] of invalid) {
    await assert.rejects(main(['notify', ...args]), (error) => {
      nodeFailures.push([error.code, error.message, error.next]);
      return true;
    });
  }
  const pythonFailures = JSON.parse(runPythonSnippet(`
import json, sys
from runpane.cli import parse_args
from runpane.notify import RunpaneError, build_notify_request
failures = []
for args in json.load(sys.stdin):
    try:
        build_notify_request(parse_args(["notify", *args]), {}, "/")
        failures.append(None)
    except RunpaneError as error:
        failures.append([error.code, str(error), error.next])
print(json.dumps(failures))
`, JSON.stringify(invalid.map(([, args]) => args))));
  assert.deepStrictEqual(pythonFailures, nodeFailures, 'Python and Node reject notify input differently');
  invalid.forEach(([field, args, problem], index) => {
    const [code, message, next] = nodeFailures[index];
    assert.strictEqual(code, 'ERR_NOTIFY_INVALID', args.join(' '));
    assert.ok(message.startsWith(field), `notify ${args.join(' ')} must name ${field}: ${message}`);
    assert.ok(message.endsWith('Nothing was shown to the person.'), message);
    if (problem) assert.strictEqual(message, `${problem} Nothing was shown to the person.`);
    assert.strictEqual(next, args[0] === '--resume' ? 'Call notify again with only resume.' : `Fix ${field} and call notify again.`);
  });

  // A Pane without the notify channel (older, or the headless daemon) is unavailable too.
  const daemonClient = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const { runNotify } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'notify.js'));
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const originalInvoke = daemonClient.invokeDaemon;
  const originalLog = console.log;
  const printed = [];
  daemonClient.invokeDaemon = async () => {
    throw new daemonClient.PaneDaemonClientError('No Pane daemon command registered', 'ERR_UNKNOWN_CHANNEL');
  };
  console.log = (line) => printed.push(line);
  try {
    assert.strictEqual(await runNotify(parseRunpaneArgs(['notify', '--ui', 'info', '--title', 'Done', '--json']), {}), 0);
  } finally {
    daemonClient.invokeDaemon = originalInvoke;
    console.log = originalLog;
  }
  const pythonUnknownChannel = runPythonSnippet(`
import runpane.notify as notify
from runpane.cli import parse_args
from runpane.daemon_client import PaneDaemonClientError
def fake_invoke(*args, **kwargs):
    raise PaneDaemonClientError("No Pane daemon command registered", "ERR_UNKNOWN_CHANNEL")
notify.invoke_daemon = fake_invoke
assert notify.run_notify(parse_args(["notify", "--ui", "info", "--title", "Done", "--json"]), {}) == 0
`);
  const unsupported = { unavailable: 'This Pane doesn\'t support notify yet.', next: 'Ask in the terminal instead.' };
  assert.deepStrictEqual(JSON.parse(printed.join('\n')), unsupported);
  assert.deepStrictEqual(JSON.parse(pythonUnknownChannel), unsupported);
}

async function checkPaneCreateResultFields() {
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-result-fields-'));
  const result = {
    ok: true, repo: { id: 1, name: 'Example', path: '/repo', active: true, sessionCount: 1 },
    items: [{ ok: true, index: 0, name: 'Work', pinned: false, sessionId: 's1', paneId: 's1', panelId: 'p1',
      tool: { title: 'Codex', command: 'codex --yolo', agent: 'codex' }, active: false, focused: true }],
  };
  try {
    for (const command of ['create', 'adopt']) {
      const args = ['panes', command, '--repo', 'active', '--name', 'Work', '--agent', 'codex', '--yes', '--json'];
      if (command === 'adopt') args.push('--path', '/work/tree');
      const output = await withFakeDaemon(paneDir, () => ({ result }), () => runControlProcess('npm', args, paneDir));
      assert.deepStrictEqual(JSON.parse(output), result, `${command} JSON must preserve documented result fields`);
    }
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
}

/** `runpane autopilot status|waiting|stack|stack push` and Autopilot's watch: npm and pip send and print the same. */
async function checkAutopilotParity() {
  const entry = {
    id: 'e-1', ref: { kind: 'item', notifyId: 'n-1' }, title: 'Ship it?', sessionId: 's-1', sessionName: 'Release',
    tabs: [{ kind: 'item', label: 'Approval', notifyId: 'n-1' }], note: 'Needs a go', addedAt: 1,
  };
  const done = { id: 'e-2', ref: { kind: 'file', path: '/tmp/plan.html' }, title: 'Plan', tabs: [{ kind: 'file', label: 'Plan', path: '/tmp/plan.html' }], addedAt: 2, doneAt: 3 };
  const stack = { entries: [entry, done], shownId: 'e-1' };
  const snapshot = {
    ok: true, enabled: true, chatTabsEnabled: true, entitlement: { entitled: true },
    run: { id: 'run-1', folder: '/pane/autopilot/run-1', docsFolder: '/pane/autopilot/run-1/docs', createdAt: '2026-11-03T00:00:00.000Z' },
    panelId: '__autopilot_panel_run-1', ownerPaneId: '__autopilot_owner_run-1', state: 'running', sentinel: true, sentinelSince: 1_700_000_000_000, stack,
    walk: { sessionId: 's-1', sessions: [{ id: 's-1', name: 'Release', waiting: 2 }, { id: 's-2', name: 'Docs', waiting: 0 }] },
  };
  // The status fixture is a whole manager snapshot (Sentinel included) and the published, closed schema accepts it.
  const Ajv = require(require.resolve('ajv', { paths: [rootDir] }));
  const ajv = new Ajv({ allErrors: true });
  const { $schema: _metaSchema, ...contractDocument } = contract;
  ajv.addSchema(contractDocument, 'contract');
  const validStatus = ajv.compile({ $ref: 'contract#/jsonSchemas/autopilotStatusResult' });
  const { sentinelSince: _since, ...sentinelOff } = { ...snapshot, sentinel: false };
  for (const status of [snapshot, sentinelOff]) assert.ok(validStatus(status), `autopilot status fixture matches the contract schema: ${ajv.errorsText(validStatus.errors)}`);
  assert.ok(!validStatus({ ...snapshot, extra: true }), 'the status schema stays closed');
  const waitingItem = (id, extra) => ({
    id, title: `Question ${id}`, kind: 'approval', agent: 'Claude', pane: 'Worker', links: [], createdAt: 1, ageMs: 125_000,
    machine: 'This Mac', machineId: 'local', onStack: false, ...extra,
  });
  const waiting = { ok: true, items: [
    waitingItem('n-1', { sessionId: 's-1', sessionName: 'Release', onStack: true, links: [{ label: 'PR', url: 'https://github.com/o/r/pull/1' }] }),
    waitingItem('n-2', { sessionId: 's-1', sessionName: 'Release', kind: 'question', ageMs: 4_000, choices: ['Yes', 'No'] }),
    waitingItem('n-3', { kind: 'permission', ageMs: 3 * 3_600_000 }),
  ] };
  const pushArgs = ['autopilot', 'stack', 'push', '--file', 'docs/plan.html', '--title', 'Plan', '--note', 'Why', '--tab', 'https://localhost:5173', '--tab=notes.md', '--next'];
  const cases = [
    { args: ['autopilot', 'status'], channel: 'runpane:autopilot:status', requestArgs: [], result: snapshot, lines: [
      'Autopilot is on and running.',
      'Sentinel is on: Autopilot keeps your Sessions moving while you are away.',
      'Run run-1: /pane/autopilot/run-1',
      'Chat tab: panel __autopilot_panel_run-1 in pane __autopilot_owner_run-1',
      'Stack: 2 entries; showing "Ship it?".',
      'Waiting: 2 items in 1 Session; the walk is on Release.',
    ] },
    { args: ['autopilot', 'status'], channel: 'runpane:autopilot:status', requestArgs: [],
      result: { ...sentinelOff, enabled: false, state: 'stopped', entitlement: { entitled: false, reason: 'Autopilot is for Pane Pro.', next: 'Upgrade in Settings.' }, run: null, panelId: null, ownerPaneId: null, stack: { entries: [], shownId: null }, walk: { sessions: [] } },
      lines: [
        'Autopilot is off. Turn it on in Settings > Advanced > Experimental > Autopilot.',
        'Not available: Autopilot is for Pane Pro. Next: Upgrade in Settings.',
        'Stack: 0 entries.',
        'Waiting: 0 items in 0 Sessions.',
      ] },
    { args: ['autopilot', 'waiting'], channel: 'runpane:autopilot:waiting', requestArgs: [], result: waiting, lines: [
      'Release (s-1)',
      '  n-1  approval  Question n-1  Claude - Worker  2m  on the stack',
      '  n-2  question  Question n-2  Claude - Worker  4s',
      'Not in a Session',
      '  n-3  permission  Question n-3  Claude - Worker  3h',
    ] },
    { args: ['autopilot', 'waiting'], channel: 'runpane:autopilot:waiting', requestArgs: [], result: { ok: true, items: [] }, lines: ['Nothing is waiting on the person.'] },
    { args: ['autopilot', 'waiting'], channel: 'runpane:autopilot:waiting', requestArgs: [], result: {
      ok: true,
      items: [
        waitingItem('n-4', { kind: 'question', ageMs: 4 * 86_400_000, stale: true, connected: { kind: 'session', id: 's-1', name: 'Release', paneId: 'p-1' }, sessionId: 's-1', sessionName: 'Release' }),
        waitingItem('n-5', { kind: 'question', ageMs: 60_000, quiet: true, machine: 'Mac mini', machineId: 'mini', connected: { kind: 'pane', id: 'p-2', name: 'Worker' } }),
      ],
      offline: ['Studio'],
      cantSee: ['tylers-macbook-pro'],
    }, lines: [
      'Release (s-1)',
      '  n-4  question  Question n-4  Claude - Worker  4d  stale',
      'Not in a Session',
      '  n-5  question  Question n-5  Claude - Worker  1m  on Mac mini  quiet',
      'Studio offline',
      "Can't see: tylers-macbook-pro",
    ] },
    { args: ['autopilot', 'waiting'], channel: 'runpane:autopilot:waiting', requestArgs: [], result: { ok: true, items: [], offline: ['Studio'], cantSee: [] }, lines: ['Nothing is waiting on the person.', 'Studio offline'] },
    { args: ['autopilot', 'answer', 'n-1', '--choice', 'Yes', '--note', 'Go', '--because', 'D-22'], channel: 'runpane:autopilot:answer',
      requestArgs: [{ id: 'n-1', answer: { choice: 'Yes', note: 'Go' }, because: 'D-22' }], result: { ok: true, id: 'n-1', machine: 'Mac mini' },
      lines: ['Answered n-1 on Mac mini, recorded by Autopilot because D-22. The person can Override it.'] },
    { args: ['autopilot', 'answer', 'n-1', '--approve', '--because=The person said so'], channel: 'runpane:autopilot:answer',
      requestArgs: [{ id: 'n-1', answer: { approved: true }, because: 'The person said so' }], result: { ok: true, id: 'n-1' },
      lines: ['Answered n-1, recorded by Autopilot because The person said so. The person can Override it.'] },
    { args: ['autopilot', 'answer', 'n-1', '--deny', '--note', 'Not yet', '--because', 'D-23'], channel: 'runpane:autopilot:answer',
      requestArgs: [{ id: 'n-1', answer: { approved: false, note: 'Not yet' }, because: 'D-23' }], result: { ok: true, id: 'n-1' },
      lines: ['Answered n-1, recorded by Autopilot because D-23. The person can Override it.'] },
    { args: ['autopilot', 'answer', 'n-1', '--text', 'main', '--because', 'D-24'], channel: 'runpane:autopilot:answer',
      requestArgs: [{ id: 'n-1', answer: { text: 'main' }, because: 'D-24' }], result: { ok: true, id: 'n-1' },
      lines: ['Answered n-1, recorded by Autopilot because D-24. The person can Override it.'] },
    { args: ['autopilot', 'close', 'n-1', '--reason', 'The PR merged'], channel: 'runpane:autopilot:close',
      requestArgs: [{ id: 'n-1', reason: 'The PR merged' }], result: { ok: true, id: 'n-1' },
      lines: ['Closed n-1: The PR merged. The person can reopen it.'] },
    { args: ['autopilot', 'rewrite', 'n-1', '--ui', 'options', '--title', 'Q-3: Which?', '--context', 'Why', '--choices=[{"label":"A","recommended":true},{"label":"B"}]',
      '--links=[{"label":"Notes","path":"docs/plan.html"},{"label":"PR","url":"https://example.com/pr/1"}]'], channel: 'runpane:autopilot:rewrite',
      requestArgs: [{ id: 'n-1', ui: 'options', title: 'Q-3: Which?', context: 'Why', choices: [{ label: 'A', recommended: true }, { label: 'B' }],
        links: [{ label: 'Notes', path: path.join(rootDir, 'docs', 'plan.html') }, { label: 'PR', url: 'https://example.com/pr/1' }] }],
      result: { ok: true, id: 'n-9' }, lines: ['Rewrote n-1 as n-9. Its answer goes to the original asker.'] },
    { args: ['autopilot', 'rewrite', 'n-1', '--ui', 'ask', '--title', 'Which?', '--suggestions=["main"]'], channel: 'runpane:autopilot:rewrite',
      requestArgs: [{ id: 'n-1', ui: 'ask', title: 'Which?', suggestions: ['main'] }], result: { ok: true, id: 'n-9', machine: 'Mac mini' },
      lines: ['Rewrote n-1 as n-9 on Mac mini. Its answer goes to the original asker.'] },
    { args: ['autopilot', 'stack'], channel: 'runpane:autopilot:stack', requestArgs: [], result: { ok: true, ...stack }, lines: [
      'Stack: 2 entries.',
      '> 1. e-1 item: Ship it? - Release (shown)',
      '  2. e-2 file: Plan (done)',
    ] },
    { args: pushArgs, channel: 'runpane:autopilot:stack-push',
      requestArgs: [{ file: path.join(rootDir, 'docs', 'plan.html'), title: 'Plan', note: 'Why', tabs: [{ url: 'https://localhost:5173' }, { path: path.join(rootDir, 'notes.md') }], next: true }],
      result: { ok: true, entry, shown: false, position: 2, total: 3 },
      lines: ['On the stack: "Ship it?" (2 of 3); it comes up when the person is done with the one on screen.'] },
    { args: ['autopilot', 'stack', 'push', '--item', 'n-1'], channel: 'runpane:autopilot:stack-push', requestArgs: [{ item: 'n-1' }],
      result: { ok: true, entry, shown: true, position: 1, total: 1 }, lines: ['On the stack and on screen: "Ship it?" (1 of 1).'] },
  ];
  const autopilotEnv = { PANE_SESSION_ID: '__autopilot_owner_run-1', PANE_PANEL_ID: '__autopilot_panel_run-1' };
  for (const runtime of ['npm', 'pip']) {
    const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), `runpane-autopilot-${runtime}-`));
    try {
      for (const testCase of cases) {
        for (const json of [false, true]) {
          const frames = [];
          const args = json ? [...testCase.args, '--json'] : testCase.args;
          const run = await withFakeDaemon(paneDir, () => ({ result: testCase.result }),
            () => runCliOnce(runtime, args, paneDir, 20_000, json ? autopilotEnv : { PANE_SESSION_ID: '', PANE_PANEL_ID: '' }),
            (frame) => { if (frame.type === 'request' && frame.id === 1) frames.push(frame); });
          assert.strictEqual(run.code, 0, `${runtime} ${args.join(' ')} exits 0. stderr=${run.stderr}`);
          assert.strictEqual(frames.length, 1);
          assert.strictEqual(frames[0].channel, testCase.channel);
          assert.deepStrictEqual(frames[0].args, testCase.requestArgs, `${runtime} ${args.join(' ')} sends the request`);
          // daemonCaller()/daemon_caller(): the frame names the Pane and tab from PANE_SESSION_ID / PANE_PANEL_ID, else none.
          assert.deepStrictEqual(frames[0].caller, json ? { paneId: autopilotEnv.PANE_SESSION_ID, panelId: autopilotEnv.PANE_PANEL_ID } : undefined, `${runtime} request caller`);
          if (json) assert.deepStrictEqual(JSON.parse(run.stdout), testCase.result, `${runtime} ${args.join(' ')} prints the result`);
          else assert.strictEqual(lf(run.stdout), `${testCase.lines.join('\n')}\n`, `${runtime} ${args.join(' ')} prints its lines`);
        }
      }

      // An older Pane still calls a worker's question "stuck": it reads as a question, in both forms.
      const olderWaiting = { ok: true, items: [waitingItem('n-6', { kind: 'stuck', ageMs: 60_000 })] };
      const olderText = await withFakeDaemon(paneDir, () => ({ result: olderWaiting }), () => runCliOnce(runtime, ['autopilot', 'waiting'], paneDir));
      assert.strictEqual(lf(olderText.stdout), 'Not in a Session\n  n-6  question  Question n-6  Claude - Worker  1m\n');
      const olderJson = await withFakeDaemon(paneDir, () => ({ result: olderWaiting }), () => runCliOnce(runtime, ['autopilot', 'waiting', '--json'], paneDir));
      assert.ok(!olderJson.stdout.includes('stuck'), `${runtime} never prints the old kind`);
      assert.strictEqual(JSON.parse(olderJson.stdout).items[0].kind, 'question');

      // An older Pane has no action channels: the error says so, and what to do.
      const older = await withFakeDaemon(paneDir, () => ({ error: { code: 'ERR_UNKNOWN_CHANNEL', message: 'Unknown channel' } }),
        () => runCliOnce(runtime, ['autopilot', 'close', 'n-1', '--reason', 'Old', '--json'], paneDir));
      assert.strictEqual(older.code, 1);
      assert.deepStrictEqual(JSON.parse(older.stdout), { ok: false, error: { code: 'ERR_AUTOPILOT_PANE_TOO_OLD', message: "This Pane can't run runpane autopilot close yet. Nothing was changed.", next: 'Update Pane, or bring the item to the person.' } });

      // The owner's refusals pass through with their code and next step.
      const answered = { message: 'Already answered by you on Mac mini. Nothing was changed.', code: 'ERR_APPROVALS_ALREADY_ENDED', next: 'Leave it.' };
      const late = await withFakeDaemon(paneDir, () => ({ error: answered }), () => runCliOnce(runtime, ['autopilot', 'answer', 'n-1', '--approve', '--because', 'D-1', '--json'], paneDir));
      assert.deepStrictEqual(JSON.parse(late.stdout), { ok: false, error: answered });

      // Autopilot's actions are refused before any request, with a code and the next step.
      const refused = [
        [['autopilot', 'answer', '--approve', '--because', 'D-1'], "runpane autopilot answer needs a waiting item's id. Nothing was changed."],
        [['autopilot', 'answer', 'n-1', '--because', 'D-1'], 'runpane autopilot answer needs exactly one of --choice <label>, --approve, --deny, or --text <text>. Nothing was changed.'],
        [['autopilot', 'answer', 'n-1', '--approve', '--deny', '--because', 'D-1'], 'runpane autopilot answer needs exactly one of --choice <label>, --approve, --deny, or --text <text>. Nothing was changed.'],
        [['autopilot', 'answer', 'n-1', '--approve'], "runpane autopilot answer needs --because <why>: a D-n, a document or the person's words, recorded on the item. Nothing was changed."],
        [['autopilot', 'answer', 'n-1', '--approve', '--because', ' '], "runpane autopilot answer needs --because <why>: a D-n, a document or the person's words, recorded on the item. Nothing was changed."],
        [['autopilot', 'answer', 'n-1', '--text', 'main', '--note', 'x', '--because', 'D-1'], '--note goes with --choice, --approve or --deny. Nothing was changed.'],
        [['autopilot', 'close', 'n-1'], 'runpane autopilot close needs --reason <why>, recorded on the item and told to its asker. Nothing was changed.'],
        [['autopilot', 'close', '--reason', 'Old'], "runpane autopilot close needs a waiting item's id. Nothing was changed."],
        [['autopilot', 'rewrite', 'n-1', '--ui', 'info', '--title', 'Hi'], "A rewrite must take an answer, so --ui info doesn't fit. Nothing was changed."],
        [['autopilot', 'rewrite', 'n-1', '--ui', 'approve', '--title', 'Hi', '--detail', 'x'], 'runpane autopilot rewrite takes --context, --choices, --suggestions and --links, not --detail, --detail-label or --action. Nothing was changed.'],
        [['autopilot', 'rewrite', 'n-1', '--ui', 'options', '--title', 'Hi'], 'choices is required with ui options: 1 to 9 choices, such as [{"label":"Ship it"},{"label":"Wait"}]. Nothing was shown to the person.'],
      ];
      for (const [args, message] of refused) {
        const frames = [];
        const run = await withFakeDaemon(paneDir, () => ({ result: { ok: true, id: 'n-1' } }), () => runCliOnce(runtime, [...args, '--json'], paneDir),
          (frame) => { if (frame.type === 'request' && frame.id === 1) frames.push(frame); });
        assert.strictEqual(run.code, 1, `${runtime} ${args.join(' ')} exits 1`);
        const { error } = JSON.parse(run.stdout);
        assert.strictEqual(error.code, 'ERR_AUTOPILOT_INVALID', `${runtime} ${args.join(' ')}`);
        assert.strictEqual(error.message, message, `${runtime} ${args.join(' ')}`);
        assert.ok(error.next, `${runtime} ${args.join(' ')} says what to do next`);
        assert.strictEqual(frames.length, 0, `${runtime} ${args.join(' ')} sends nothing`);
      }

      // A worker's answers: the inbox names those with no D-n, and ack records one.
      const answers = [
        { id: 'n-7', title: 'Q-39: Run the script?', answer: 'Yes', by: 'autopilot', because: 'D-22', worker: 'Worker', panelId: 'panel-1', answeredAt: '2026-11-03T00:00:00.000Z', delivered: 'tab' },
        { id: 'n-8', title: 'Q-40: Which?', answer: 'main', by: 'you', worker: 'Worker', answeredAt: '2026-11-03T00:00:00.000Z', decision: 'D-147' },
      ];
      const inboxResult = { ok: true, session: { id: 's-1', name: 'Release' }, items: [], answers };
      const inboxText = await withFakeDaemon(paneDir, () => ({ result: inboxResult }), () => runCliOnce(runtime, ['inbox', '--session', 's-1'], paneDir));
      assert.strictEqual(lf(inboxText.stdout), [
        'Inbox for Release: nothing unacknowledged.',
        'n-7 ANSWERED Worker: Q-39: Run the script? -> Yes (by Autopilot) needs a D-n',
        'Record each with: runpane inbox ack <id> --decision <D-n>',
        '',
      ].join('\n'), `${runtime} inbox prints what still needs a D-n`);
      const inboxJson = await withFakeDaemon(paneDir, () => ({ result: inboxResult }), () => runCliOnce(runtime, ['inbox', '--session', 's-1', '--json'], paneDir));
      assert.deepStrictEqual(JSON.parse(inboxJson.stdout), inboxResult);
      const inboxOlder = await withFakeDaemon(paneDir, () => ({ result: { ...inboxResult, answers: undefined } }), () => runCliOnce(runtime, ['inbox', '--session', 's-1'], paneDir));
      assert.strictEqual(lf(inboxOlder.stdout), 'Inbox for Release: nothing unacknowledged.\n', `${runtime} an older Pane has no answers`);
      const ackFrames = [];
      const acked = await withFakeDaemon(paneDir, () => ({ result: { ok: true, acknowledged: ['n-7'], unknown: [] } }),
        () => runCliOnce(runtime, ['inbox', 'ack', 'n-7', '--decision', 'D-147'], paneDir),
        (frame) => { if (frame.type === 'request' && frame.id === 1) ackFrames.push(frame); });
      assert.deepStrictEqual(ackFrames[0].args, [{ ids: ['n-7'], decision: 'D-147' }], `${runtime} ack sends the decision`);
      assert.strictEqual(lf(acked.stdout), 'Acknowledged 1 inbox item, recorded as D-147.\n');
      for (const [args, message] of [
        [['inbox', 'ack', 'n-7', '--decision', 'soon'], '--decision must look like D-147; got "soon". Nothing was acknowledged.'],
        [['inbox', 'ack', '--all', '--session', 's-1', '--decision', 'D-1'], "runpane inbox ack --decision records on the items you name, so it can't go with --all. Nothing was acknowledged."],
      ]) {
        const run = await withFakeDaemon(paneDir, () => ({ result: { ok: true, acknowledged: [], unknown: [] } }), () => runCliOnce(runtime, [...args, '--json'], paneDir));
        const { error } = JSON.parse(run.stdout);
        assert.strictEqual(error.code, 'ERR_INBOX_INVALID', `${runtime} ${args.join(' ')}`);
        assert.strictEqual(error.message, message, `${runtime} ${args.join(' ')}`);
        assert.ok(error.next);
      }

      // Relays: the same card, the question fields required, not with resume.
      const notifyFrames = [];
      await withFakeDaemon(paneDir, () => ({ result: { answer: 'Yes' } }),
        () => runCliOnce(runtime, ['notify', '--relays', 'in-1', '--about-session', 'Release', '--ui', 'ask', '--title', 'Q-39: Run it?', '--json'], paneDir),
        (frame) => { if (frame.type === 'request' && frame.id === 1) notifyFrames.push(frame); });
      assert.strictEqual(notifyFrames[0].args[0].relays, 'in-1', `${runtime} notify sends relays`);
      assert.strictEqual(notifyFrames[0].args[0].aboutSession, 'Release', `${runtime} notify sends aboutSession`);
      assert.strictEqual(notifyFrames[0].args[0].ui, 'ask');
      for (const [args, message] of [
        [['notify', '--relays', 'in-1'], 'ui is required: options, approve, ask, or info. Nothing was shown to the person.'],
        [['notify', '--relays', ' ', '--ui', 'ask', '--title', 'Hi'], 'relays must be the id of a waiting item from runpane inbox. Nothing was shown to the person.'],
        [['notify', '--resume', 'n-1', '--relays', 'in-1'], 'resume keeps waiting on an earlier question, so it takes no other fields; remove relays. Nothing was shown to the person.'],
      ]) {
        const run = await withFakeDaemon(paneDir, () => ({ result: { answer: 'Yes' } }), () => runCliOnce(runtime, [...args, '--json'], paneDir));
        const { error } = JSON.parse(run.stdout);
        assert.strictEqual(error.code, 'ERR_NOTIFY_INVALID', `${runtime} ${args.join(' ')}`);
        assert.strictEqual(error.message, message, `${runtime} ${args.join(' ')}`);
      }

      // A daemon error prints its code and next step, like every other command.
      const failure = { message: 'The person paused Autopilot, so nothing new goes on the stack. Nothing was added.', code: 'AUTOPILOT_PAUSED', next: 'Wait for [Pane - Go on].' };
      const failed = await withFakeDaemon(paneDir, () => ({ error: failure }), () => runCliOnce(runtime, ['autopilot', 'stack', 'push', '--item', 'n-1', '--json'], paneDir));
      assert.strictEqual(failed.code, 1, `${runtime} a refused push exits 1`);
      assert.deepStrictEqual(JSON.parse(failed.stdout), { ok: false, error: failure });
      assertIncludes(lf(failed.stderr), `${failure.message}\nNext: ${failure.next}`);

      // Autopilot's wait: its kinds are accepted, sent as given, and the first event prints at once.
      const kinds = ['item.created', 'item.answered', 'session.created', 'session.archived', 'orchestrator.turn_ended'];
      const created = { gen: 6, at: '2026-11-03T00:00:00.000Z', kind: 'item.created', paneId: 'pane-1', paneName: 'Worker', panelId: 'panel-1', source: 'agent', reason: 'Ship it?', itemId: 'n-1', sessionId: 's-1', sessionName: 'Release' };
      for (const json of [true, false]) {
        const requests = [];
        const watchArgs = ['watch', '--as', 'autopilot', '--kinds', kinds.join(','), '--until-event', ...(json ? ['--json'] : [])];
        const run = await withFakeDaemon(paneDir, scriptedWatch([{ result: { ...watchResult(6), timedOut: false, entries: [created] } }], requests),
          () => runCliOnce(runtime, watchArgs, paneDir));
        assert.strictEqual(run.code, 0, `${runtime} Autopilot's watch exits 0 on its event. stderr=${run.stderr}`);
        assert.strictEqual(requests.length, 1);
        assert.strictEqual(requests[0].as, 'autopilot');
        assert.deepStrictEqual(requests[0].kinds, kinds);
        for (const field of ['settleMs', 'blockedSettleMs', 'minIntervalMs']) assert.strictEqual(requests[0][field], undefined, `${runtime} --until-event sends no cadence`);
        if (json) assert.deepStrictEqual(lf(run.stdout).trim().split('\n').map(line => JSON.parse(line)), [{ ...created, epoch: watchResult(6).epoch }]);
        else assert.strictEqual(lf(run.stdout), 'ITEM Worker pane pane-1 panel panel-1 n-1: Ship it?\n');
      }
    } finally {
      fs.rmSync(paneDir, { recursive: true, force: true });
    }
  }

  // Both parsers refuse the same malformed pushes before any daemon request.
  const invalid = [
    ['autopilot', 'stack', 'push'],
    ['autopilot', 'stack', 'push', '--item', 'n-1', '--url', 'https://example.com'],
    ['autopilot', 'stack', 'push', '--item', 'n-1', '--tab'],
    ['autopilot', 'stack', 'push', '--item', 'n-1', '--tab='],
    ['autopilot', 'stack', '--next'],
    ['panels', 'create', '--pane', 'p', '--agent', 'codex', '--next'],
    ['panes', 'list', '--relays', 'in-1'],
    ['autopilot', 'close', 'n-1', '--about-session', 'Release'],
    ['inbox', '--decision', 'D-1'],
    ['autopilot', 'close', 'n-1', '--because', 'D-1'],
    ['autopilot', 'answer', 'n-1', '--reason', 'Old'],
    ['notify', '--approve'],
    ['panes', 'list', '--took', 'Q-20', 'answer'],
    ['inbox', '--update', 'Q-20'],
    ['notify', '--took', 'Q-20', 'answer', '--took-as', 'question'],
  ];
  const { parseRunpaneArgs } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'commands.js'));
  const nodeErrors = invalid.map((args) => { try { parseRunpaneArgs(args); return 'accepted'; } catch (error) { return error.message; } });
  const pythonErrors = JSON.parse(runPythonSnippet(`
import json
import sys
from runpane.cli import parse_args
errors = []
for args in json.loads(sys.stdin.read()):
    try:
        parse_args(args)
        errors.append("accepted")
    except ValueError as error:
        errors.append(str(error))
print(json.dumps(errors))
`, JSON.stringify(invalid)));
  assert.deepStrictEqual(pythonErrors, nodeErrors, 'Python and Node refuse autopilot stack push input alike');
  assert.deepStrictEqual(nodeErrors, [
    'runpane autopilot stack push needs exactly one of --item <id>, --file <path>, --url <url>, or --session <id|name>.',
    'runpane autopilot stack push needs exactly one of --item <id>, --file <path>, --url <url>, or --session <id|name>.',
    '--tab requires a value.',
    '--tab requires a value.',
    '--next is only valid with runpane autopilot stack push.',
    '--next is only valid with runpane autopilot stack push.',
    '--relays is only valid with runpane notify.',
    '--about-session is only valid with runpane notify.',
    '--decision is only valid with runpane inbox ack.',
    '--because is only valid with runpane autopilot answer.',
    '--reason is only valid with runpane secrets request or runpane secrets lease or runpane autopilot close or runpane todos drop.',
    '--approve is only valid with runpane autopilot answer.',
    '--took is only valid with runpane notify.',
    '--update is only valid with runpane notify.',
    'Say answer or question once: after --took <id|Q-n>, or as --took-as.',
  ]);
  // Every fixture above is what the published, closed schemas promise.
  for (const [name, value] of [
    ['autopilotAnswerResult', { ok: true, id: 'n-1', machine: 'Mac mini' }],
    ['autopilotCloseResult', { ok: true, id: 'n-1' }],
    ['autopilotRewriteResult', { ok: true, id: 'n-9' }],
    ['autopilotAnswerRequest', { id: 'n-1', answer: { choice: 'Yes', note: 'Go' }, because: 'D-22' }],
    ['autopilotAnswerRequest', { id: 'n-1', answer: { approved: false }, because: 'D-22' }],
    ['autopilotAnswerRequest', { id: 'n-1', answer: { text: 'main' }, because: 'D-22' }],
    ['autopilotCloseRequest', { id: 'n-1', reason: 'Old' }],
    ['autopilotRewriteRequest', { id: 'n-1', ui: 'ask', title: 'Which?', suggestions: ['main'] }],
    ['notifyRequest', { relays: 'in-1', aboutSession: 'Release', ui: 'ask', title: 'Which?', caller: {} }],
    ['notifyRequest', { took: 'Q-20', tookAs: 'question', status: 'Checking', caller: {} }],
    ['notifyRequest', { update: 'Q-20', asked: 'Why?', whatChanged: 'Added a choice', choices: [{ label: 'Wait', was: 'Hold' }], caller: {} }],
    ['notifyResult', { took: 'answer', id: 'n-1', next: 'Done.' }],
    ['notifyResult', { reply: 'Why?', id: 'n-1', replyId: 'r-1', next: 'Run --took.' }],
    ['inboxListResult', { ok: true, session: { id: 's-1', name: 'Release' }, items: [], answers: [{ id: 'n-7', title: 'Q', answer: 'Yes', by: 'you', worker: 'W', answeredAt: 'now', delivered: 'tab', decision: 'D-1' }] }],
    ['autopilotWaitingResult', { ok: true, items: [{ ...waitingItem('n-1', { quiet: true, stale: true, connected: { kind: 'session', id: 's-1', name: 'Release', paneId: 'p-1' } }) }], offline: ['A'], cantSee: ['B'] }],
  ]) {
    const valid = ajv.compile({ $ref: `contract#/jsonSchemas/${name}` });
    assert.ok(valid(value), `${name} fixture matches the contract schema: ${ajv.errorsText(valid.errors)}`);
  }
  const validWaiting = ajv.compile({ $ref: 'contract#/jsonSchemas/autopilotWaitingResult' });
  assert.ok(!validWaiting({ ok: true, items: [waitingItem('n-1', { kind: 'stuck' })] }), 'the old kind is gone from the published schema');
  const validAnswer = ajv.compile({ $ref: 'contract#/jsonSchemas/autopilotAnswerRequest' });
  assert.ok(!validAnswer({ id: 'n-1', answer: { text: 'main', note: 'x' }, because: 'D-1' }), 'a typed answer takes no note');
}

function runSetupPtyCheck() {
  runPythonSnippet('import runpy; runpy.run_path("scripts/test-runpane-setup-pty.py", run_name="__main__")');
}

function runNodeTestFile(name) {
  childProcess.execFileSync(process.execPath, ['--test', path.join(__dirname, name)], {
    cwd: rootDir,
    env: { ...process.env, PYTHON: findPython() },
    stdio: 'inherit',
  });
}

function runDispatchTests() {
  runNodeTestFile('test-runpane-dispatch.js');
}

function runPythonParityTests() {
  runNodeTestFile('test-runpane-python-parity.js');
}

// Each runs in one RUNPANE_TEST_SHARD part (scripts/runpane-test-shard.js),
// dealt out back and forth, so the list runs slowest first (Windows CI times)
// to give each part a fair share of the slow checks. The two prerequisites above the
// list run in every part.
const checks = [
  checkWatchStreamParity,
  checkAutopilotParity,
  checkPanelsConversation,
  checkRunCommand,
  checkRunWaitExits,
  checkWatchUntilEvent,
  checkNotifyParity,
  checkDispatchWait,
  checkSecretsParity,
  compareAgentContextParity,
  checkPythonDaemonTimeouts,
  checkReportStructuredOptions,
  runPythonParityTests,
  checkPauseCommands,
  checkDryRunMessages,
  checkReportDeliveryLine,
  runDispatchTests,
  compareParserParity,
  checkSessionPinCommands,
  checkHelpOutput,
  checkPanesCreateBaseNotice,
  checkSwitchProfileGuidance,
  checkStartLinkParity,
  checkReportParity,
  checkReportTodoParity,
  checkCliEventSubscriptions,
  checkPaneArchiveDryRunParity,
  compareRemoteSetupDiagnosticParity,
  checkNoArgsAndSetupFallback,
  checkDoctorExitStatus,
  checkOverviewReportsAndLocks,
  checkDoctorReportSafety,
  compareLegacyRemoteDaemonHealthParity,
  checkGuidedRemoteSetup,
  checkFollowRequiresPositiveTimeout,
  checkExistingDaemonShortCircuit,
  checkComposerStrategyRequests,
  checkLockParity,
  checkLeadingDashTextArguments,
  checkWatchFormatterGoldens,
  checkPythonWatchReaderClosedErrnos,
  compareWrapperTelemetrySanitizers,
  checkFromJsonAcceptsBom,
  checkWrapperAgentParity,
  checkAttachParity,
  checkDeliveryParity,
  checkOlderOutputNote,
  checkArchiveClosedAndCallerPanel,
  checkDevicesOpenFocus,
  checkPanesCostParity,
  checkPanesAdoptCliParity,
  checkPaneCreateResultFields,
  compareExistingReusePolicy,
  checkCreateAssociationSource,
  checkPanePinParity,
  checkFilePointerParity,
  checkChatTabCreateParity,
  checkPanelsCloseParity,
  checkPanelResumeCommandExitedReadiness,
  checkPanelCloseForceParity,
  checkSessionChildPinDefaults,
  checkPaneRenameParity,
  checkRepoSettingsParity,
  checkMachineParity,
  checkLoopsParity,
  checkTodosParity,
  checkTodoCardFlagsParity,
  checkMessagesParity,
  checkAwaitReplyRequestParity,
  function checkTodoSnoozeTimes() { require('./test-runpane-todo-times.js').checkTodoSnoozeTimes(); },
  checkInstallerFailures,
  checkInstallReportsUnfinishedDmg,
  compareArtifactSelectionParity,
  checkPreferredDownloadUrls,
  compareDaemonLaunchEnvironmentParity,
  checkPythonUnixEndpointSeparatorsAreHostIndependent,
  compareDaemonLaunchArgsParity,
  checkPlatformMatchingEdgeCases,
  checkWindowsPaneVersionDoesNotLaunchExecutable,
  checkCreatePayloadErrorPaths,
  comparePlatformParity,
  compareDaemonEndpointParity,
  runSetupPtyCheck,
  compareDaemonRepairJsonParity,
  checkLinuxPackageCompatibilityAlias,
  checkUpdateInstallsWhenPaneIsNotRunning,
  checkPaneAdoptOverrides,
  checkPaneCreateBlockedReadiness,
  checkSessionRuntime,
  checkBoundaryDecoderCollectsEveryIssue,
  checkSessionPayloadErrors,
  checkContractDocListsEveryCommand,
  checkAgentTemplateParity,
  checkWorkspacesSummarySchema,
  checkNodeReleaseTimeout,
  checkUnixSocketEndpointSafety,
  checkWindowsSecretsExecIgnoresCwd,
];

async function checkUnixSocketEndpointSafety() {
  if (process.platform === 'win32') return;
  const { assertSafeUnixSocketEndpoint } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-sock-sec-'));
  try {
    const realTarget = path.join(tmpRoot, 'target');
    fs.mkdirSync(realTarget, { mode: 0o700 });
    const symlinkDir = path.join(tmpRoot, 'symlink-dir');
    fs.symlinkSync(realTarget, symlinkDir);
    assert.throws(
      () => assertSafeUnixSocketEndpoint(path.join(symlinkDir, 'daemon.sock')),
      (error) => error && error.code === 'ERR_RUNPANE_DAEMON_UNSAFE_SOCKET',
    );

    const openDir = path.join(tmpRoot, 'open-dir');
    fs.mkdirSync(openDir, { mode: 0o755 });
    fs.chmodSync(openDir, 0o755);
    assert.throws(
      () => assertSafeUnixSocketEndpoint(path.join(openDir, 'daemon.sock')),
      (error) => error && error.code === 'ERR_RUNPANE_DAEMON_UNSAFE_SOCKET',
    );

    const privateDir = path.join(tmpRoot, 'private-dir');
    fs.mkdirSync(privateDir, { mode: 0o700 });
    fs.chmodSync(privateDir, 0o700);
    const symlinkSock = path.join(privateDir, 'daemon.sock');
    fs.symlinkSync(path.join(realTarget, 'other.sock'), symlinkSock);
    assert.throws(
      () => assertSafeUnixSocketEndpoint(symlinkSock),
      (error) => error && error.code === 'ERR_RUNPANE_DAEMON_UNSAFE_SOCKET',
    );

    const pyResult = JSON.parse(runPythonSnippet(`
import json, sys
from runpane.daemon_client import assert_safe_unix_socket_endpoint, PaneDaemonClientError
cases = json.loads(sys.stdin.read())
out = []
for sock_path in cases:
    try:
        assert_safe_unix_socket_endpoint(sock_path, "next")
        out.append("allowed")
    except PaneDaemonClientError as err:
        out.append(err.code)
print(json.dumps(out))
`, JSON.stringify([
      path.join(symlinkDir, 'daemon.sock'),
      path.join(openDir, 'daemon.sock'),
      symlinkSock,
    ])));
    assert.deepStrictEqual(pyResult, [
      'ERR_RUNPANE_DAEMON_UNSAFE_SOCKET',
      'ERR_RUNPANE_DAEMON_UNSAFE_SOCKET',
      'ERR_RUNPANE_DAEMON_UNSAFE_SOCKET',
    ]);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function checkWindowsSecretsExecIgnoresCwd() {
  const { prepareWindowsChildEnv, windowsBatchCommand } = require(path.join(rootDir, 'packages', 'runpane', 'dist', 'secrets.js'));
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-win-secrets-'));
  try {
    const cwdDir = path.join(tmpRoot, 'repo');
    const pathBinDir = path.join(tmpRoot, 'bin');
    fs.mkdirSync(cwdDir, { recursive: true });
    fs.mkdirSync(pathBinDir, { recursive: true });
    fs.writeFileSync(path.join(cwdDir, 'tool.cmd'), '@echo decoy\r\n');
    const realTool = path.join(pathBinDir, 'tool.cmd');
    fs.writeFileSync(realTool, '@echo real\r\n');
    fs.writeFileSync(path.join(cwdDir, 'runner.exe'), 'decoy');
    const realRunner = path.join(pathBinDir, 'runner.exe');
    fs.writeFileSync(realRunner, 'real');

    const env = {
      PATH: `.;${cwdDir};${pathBinDir}`,
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
      SystemRoot: 'C:\\Windows',
    };
    const childEnv = prepareWindowsChildEnv(env, 'win32');
    assert.strictEqual(childEnv.NoDefaultCurrentDirectoryInExePath, '1');

    const batch = windowsBatchCommand(['tool', 'arg1'], childEnv, { cwd: cwdDir, platform: 'win32' });
    assert.ok(batch, 'expected batch command tuple');
    assert.strictEqual(batch[0], 'C:\\Windows\\System32\\cmd.exe');
    assert.ok(batch[1][3].includes(`"${path.resolve(realTool)}"`), `expected PATH tool.cmd, got ${batch[1][3]}`);
    assert.ok(!batch[1][3].includes(path.resolve(cwdDir)), 'must not resolve decoy tool.cmd from CWD');
    assert.strictEqual(batch[2], true);

    const exe = windowsBatchCommand(['runner', '--flag'], childEnv, { cwd: cwdDir, platform: 'win32' });
    assert.deepStrictEqual(exe, [path.resolve(realRunner), ['--flag'], false]);

    const pyCheck = JSON.parse(runPythonSnippet(`
import json, sys
from runpane.secrets import prepare_windows_child_env, windows_batch_command
payload = json.loads(sys.stdin.read())
child_env = prepare_windows_child_env(payload["env"], is_windows=True)
batch = windows_batch_command(["tool", "arg1"], child_env, cwd=payload["cwd"], is_windows=True)
exe = windows_batch_command(["runner", "--flag"], child_env, cwd=payload["cwd"], is_windows=True)
print(json.dumps({
    "noDefault": child_env.get("NoDefaultCurrentDirectoryInExePath"),
    "batch": batch,
    "exe": exe,
}))
`, JSON.stringify({ env, cwd: cwdDir })));

    assert.strictEqual(pyCheck.noDefault, '1');
    assert.ok(pyCheck.batch.startsWith('"C:\\Windows\\System32\\cmd.exe" /d /s /c '), `unexpected Python cmd shell: ${pyCheck.batch}`);
    assert.ok(pyCheck.batch.includes(`"${path.resolve(realTool)}"`), `expected PATH tool.cmd in Python: ${pyCheck.batch}`);
    assert.ok(!pyCheck.batch.includes(path.resolve(cwdDir)), 'Python must not resolve decoy tool.cmd from CWD');
    assert.deepStrictEqual(pyCheck.exe, [path.resolve(realRunner), '--flag']);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function runChecks() {
  checkGeneratedContractFresh();
  ensureBuiltCli();
  for (const [position, check] of checks.entries()) {
    if (!inShard(position)) continue;
    const started = Date.now();
    await check();
    console.log(`contract check ${check.name} passed (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  }
  console.log('runpane CLI contract checks passed');
}

runChecks().catch((error) => {
  console.error(error);
  process.exit(1);
});
