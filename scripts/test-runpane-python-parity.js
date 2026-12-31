const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const root = path.resolve(__dirname, '..');
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
function runPython(source, input) {
  const result = spawnSync(python, ['-c', source], {
    cwd: root, encoding: 'utf8', input: JSON.stringify(input), timeout: 10000,
    env: { ...process.env, PYTHONPATH: path.join(root, 'packages/runpane-py/src'), PYTHONDONTWRITEBYTECODE: '1', RUNPANE_TELEMETRY_DISABLED: '1' },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test('reply and report help show how to answer a pending message after reporting', () => {
  const { helpText } = require('../packages/runpane/dist/commands');
  const topics = ['reply', 'report'];
  const pythonHelp = JSON.parse(runPython(`
import json, sys
from runpane.cli import help_text
print(json.dumps([help_text(topic) for topic in json.load(sys.stdin)]))
`, topics));
  for (const help of [...pythonHelp, ...topics.map(topic => helpText(topic))]) {
    assert.match(help, /runpane report.*pending message.*one line/);
    assert.ok(help.includes('runpane reply M-12 "Done; see my report."'));
  }
});

test('Python rejects empty and non-finite flag values before daemon requests', () => {
  const cases = [
    ['panels', 'submit', '--text', ''],
    ['panels', 'wait', '--timeout-ms', 'nan'],
    ['panels', 'wait', '--timeout-ms', 'inf'],
    ['panels', 'wait', '--ready-timeout-ms', 'NaN'],
    ['panels', 'wait', '--ready-timeout-ms', 'Infinity'],
    ['panels', 'wait', '--interval-ms', 'nan'],
    ['panels', 'wait', '--interval-ms', 'inf'],
  ];
  const output = JSON.parse(runPython(`
import json, sys
from runpane.cli import parse_args
results = []
for args in json.load(sys.stdin):
    try:
        parse_args(args)
        results.append('accepted')
    except ValueError as error:
        results.append(str(error))
print(json.dumps(results))
`, cases));
  const { parseRunpaneArgs } = require(path.join(root, 'packages/runpane/dist/commands'));
  const nodeOutput = cases.map(args => {
    try {
      parseRunpaneArgs(args);
      return 'accepted';
    } catch (error) {
      return error.message;
    }
  });
  assert.deepEqual(output, nodeOutput);
  assert.deepEqual(output, [
    '--text requires a value.',
    '--timeout-ms must be a positive number (watch also accepts 0).',
    '--timeout-ms must be a positive number (watch also accepts 0).',
    '--ready-timeout-ms must be a positive number.',
    '--ready-timeout-ms must be a positive number.',
    '--interval-ms must be a positive number.',
    '--interval-ms must be a positive number.',
  ]);
});

test('--pane-dir is accepted before, after, and between command flags', () => {
  const cases = [
    ['--pane-dir', '/tmp/pane-x', 'doctor', '--json'],
    ['--pane-dir=/tmp/pane-x', 'repos', 'list', '--json'],
    ['--pane-dir', '/tmp/pane-x', 'install', 'daemon', '--print-only'],
    ['doctor', '--pane-dir', '/tmp/pane-x', '--json'],
    ['repos', 'list', '--json', '--pane-dir=/tmp/pane-x'],
    ['--pane-dir', '/tmp/pane-x', 'version'],
  ];
  const output = JSON.parse(runPython(`
import json, sys
from runpane.cli import parse_args
results = []
for args in json.load(sys.stdin):
    parsed = parse_args(args)
    results.append([parsed.command, parsed.pane_dir, parsed.remote_setup_args])
print(json.dumps(results))
`, cases));
  const { parseRunpaneArgs } = require(path.join(root, 'packages/runpane/dist/commands'));
  const nodeOutput = cases.map(args => {
    const parsed = parseRunpaneArgs(args);
    return [parsed.command, parsed.paneDir ?? null, parsed.remoteSetupArgs ?? []];
  });
  assert.deepEqual(output, nodeOutput);
  assert.deepEqual(output, [
    ['doctor', '/tmp/pane-x', []],
    ['repos list', '/tmp/pane-x', []],
    // install daemon forwards --pane-dir to the remote setup it launches.
    ['install', null, ['--pane-dir', '/tmp/pane-x', '--print-only']],
    ['doctor', '/tmp/pane-x', []],
    ['repos list', '/tmp/pane-x', []],
    ['version', '/tmp/pane-x', []],
  ]);
});

test('Python reports every Session create payload problem in one ERR_SESSION_PAYLOAD_INVALID, like Node', () => {
  // A create payload missing its name and two link fields: Node names all three at once.
  const payload = { outputs: [{ label: 'result' }] };
  // PANE_DIR points nowhere, so the Node CLI fails before any daemon request if it does not reject locally.
  const nodeResult = spawnSync(process.execPath, [path.join(root, 'packages/runpane/dist/cli.js'), 'sessions', 'create', '--from-json', '-', '--json'], {
    cwd: root, encoding: 'utf8', input: JSON.stringify(payload), timeout: 10000,
    env: { ...process.env, PANE_DIR: path.join(root, 'tmp', 'runpane-parity-no-daemon'), RUNPANE_TELEMETRY_DISABLED: '1' },
  });
  assert.equal(nodeResult.status, 1, nodeResult.stderr);
  const nodeFailure = JSON.parse(nodeResult.stdout).error;
  assert.equal(nodeFailure.code, 'ERR_SESSION_PAYLOAD_INVALID');
  assert.equal(nodeFailure.message, 'The Session create payload has 3 problems: name: missing; '
    + 'outputs[0].url: missing; outputs[0].addedAt: missing. Nothing was changed.');

  // Python leaves validation to the daemon, whose decoder keeps the same rules and wording
  // (main/src/ipc/runpane.test.ts); the fake answers the way that decoder does.
  const output = JSON.parse(runPython(`
import contextlib, io, json, sys
import runpane.local_control as local
from runpane.cli import main
from runpane.daemon_client import PaneDaemonClientError
fixture = json.load(sys.stdin)
requests = []
def fake_invoke(channel, args, **kwargs):
    requests.append([channel, args[0]])
    failure = fixture["daemonFailure"]
    raise PaneDaemonClientError(failure["message"], failure["code"], failure["next"])
local.invoke_daemon = fake_invoke
sys.stdin = io.StringIO(json.dumps(fixture["payload"]))
stdout, stderr = io.StringIO(), io.StringIO()
with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
    code = main(["sessions", "create", "--from-json", "-", "--json"])
print(json.dumps({"code": code, "requests": requests, "failure": json.loads(stdout.getvalue())["error"]}))
`, { payload, daemonFailure: nodeFailure }));
  assert.equal(output.code, 1);
  assert.deepEqual(output.failure, nodeFailure);
  assert.deepEqual(output.requests, [['runpane:sessions:create', payload]]);
});

test('a missing local socket reads the same from Python and Node, and names the re-create window', { skip: process.platform === 'win32' && 'Windows uses a named pipe, which a cleanup cannot delete' }, () => {
  // Pane has run here (its data folder exists) but no socket answers: not running, or deleted by a /tmp cleanup (#1057).
  const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-parity-missing-socket-'));
  try {
    const env = { ...process.env, RUNPANE_TELEMETRY_DISABLED: '1', PYTHONPATH: path.join(root, 'packages/runpane-py/src'), PYTHONDONTWRITEBYTECODE: '1' };
    const args = ['repos', 'list', '--pane-dir', paneDir, '--json'];
    const node = spawnSync(process.execPath, [path.join(root, 'packages/runpane/dist/cli.js'), ...args], { cwd: root, encoding: 'utf8', timeout: 10000, env });
    const py = spawnSync(python, ['-m', 'runpane', ...args], { cwd: root, encoding: 'utf8', timeout: 10000, env });
    assert.equal(node.status, 1, node.stderr);
    assert.equal(py.status, 1, py.stderr);
    assert.deepEqual(JSON.parse(py.stdout), JSON.parse(node.stdout));
    const { error } = JSON.parse(node.stdout);
    assert.equal(error.code, 'ENOENT');
    assert.match(error.message, /^No Pane daemon socket at \/tmp\/pane-daemon-[^ ]+\/daemon\.sock \(ENOENT\)\. Pane is not running for .+, or its socket was deleted while it ran; a running Pane re-creates it within 5 s\. Nothing was changed\.$/);
    assert.equal(error.next, `Open Pane on this machine. If it is already open, wait 5 s and try again; if it still fails, quit and reopen Pane. Then check the connection with \`runpane doctor --pane-dir ${paneDir}\`.`);
  } finally {
    fs.rmSync(paneDir, { recursive: true, force: true });
  }
});

test('Python daemon diagnostics distinguish stale Unix sockets from unopened Pane', () => {
  const output = JSON.parse(runPython(`
import json, os, tempfile
import runpane.doctor as doctor

def fail(*args, **kwargs):
    raise RuntimeError('daemon unavailable')
doctor.invoke_daemon = fail
with tempfile.TemporaryDirectory() as directory:
    endpoint_path = os.path.join(directory, 'stale.sock')
    open(endpoint_path, 'w').close()
    existing = doctor.collect_daemon_health(directory, {'transport': 'unix', 'path': endpoint_path})
    os.remove(endpoint_path)
    missing = doctor.collect_daemon_health(directory, {'transport': 'unix', 'path': endpoint_path})
    windows = doctor.collect_daemon_health(directory, {'transport': 'pipe', 'path': endpoint_path})
    def refused(*args, **kwargs):
        raise ConnectionRefusedError('Connection refused')
    doctor.invoke_daemon = refused
    refused_result = doctor.collect_daemon_health(directory, {'transport': 'unix', 'path': endpoint_path})
    print(json.dumps([entry['nextCommand'] for entry in [existing, missing, windows, refused_result]]))
`));
  assert.deepEqual(output, [
    'Quit Pane completely, reopen Pane, then rerun runpane doctor --json',
    'Open Pane. If it is already open, wait 5 s for it to re-create its socket, or quit and reopen Pane. Then rerun runpane doctor --json',
    'Open Pane, then rerun runpane doctor --json',
    'Quit Pane completely, reopen Pane, then rerun runpane doctor --json',
  ]);
  // Node gives the same hint for the same four cases.
  const { resolveDaemonRecoveryCommand } = require(path.join(root, 'packages/runpane/dist/doctor.js'));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-parity-doctor-'));
  try {
    const endpointPath = path.join(directory, 'stale.sock');
    fs.writeFileSync(endpointPath, '');
    const existing = resolveDaemonRecoveryCommand({ transport: 'unix', path: endpointPath }, 'daemon unavailable');
    fs.rmSync(endpointPath);
    assert.deepEqual([
      existing,
      resolveDaemonRecoveryCommand({ transport: 'unix', path: endpointPath }, 'daemon unavailable'),
      resolveDaemonRecoveryCommand({ transport: 'pipe', path: endpointPath }, 'daemon unavailable'),
      resolveDaemonRecoveryCommand({ transport: 'unix', path: endpointPath }, 'connect ECONNREFUSED'),
    ], output);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

for (const kind of ['panes', 'panels']) {
  test(`Python ${kind} create explains initial-input delivery in text output`, () => {
    const deliveries = [
      { inputBytes: 3, submitted: false, delivered: false, attempts: 0, staged: false, blocked: { kind: 'unknown', message: 'Terminal not ready' }, error: { message: 'Input rejected' } },
      { inputBytes: 3, submitted: false, delivered: true, sequenceName: 'enter-cr', attempts: 1, staged: true },
      { inputBytes: 3, submitted: true, delivered: true, attempts: 2 },
    ];
    for (const [index, delivery] of deliveries.entries()) delivery.delivery = { state: ['unknown', 'in-composer', 'taken'][index], evidence: ['screen', 'screen', 'transcript'][index] };
    const output = runPython(`
import json, sys
import runpane.local_control as local
from runpane.cli import main
for delivery in json.load(sys.stdin):
    item = {'ok': True, 'index': 0, 'name': 'Example', 'sessionId': 'p1', 'paneId': 'p1', 'panelId': 't1', 'title': 'Agent', 'active': False, 'initialInput': delivery, 'association': {'ok': True, 'sessionId': 'orchestration-1'}, 'promptFile': '/tmp/prompt.md', 'warnings': [{'code': 'terminal-not-ready', 'message': 'Fixture warning'}]}
    result = {'ok': True, 'items': [item]} if '${kind}' == 'panes' else item
    local.invoke_daemon = lambda *args, **kwargs: result
    args = ['panes', 'create', '--repo', 'repo', '--name', 'Example', '--agent', 'codex', '--yes'] if '${kind}' == 'panes' else ['panels', 'create', '--pane', 'p1', '--agent', 'codex', '--yes']
    assert main(args) == 0
`, deliveries);
    const nodeResult = spawnSync(process.execPath, ['-e', `
      const daemon = require('./packages/runpane/dist/daemonClient');
      const { main } = require('./packages/runpane/dist/cli');
      (async () => {
        for (const delivery of ${JSON.stringify(deliveries)}) {
          const item = { ok: true, index: 0, name: 'Example', sessionId: 'p1', paneId: 'p1', panelId: 't1', title: 'Agent', active: false, focused: false, pinned: false, tool: {title: 'Agent', command: 'codex'}, initialInput: delivery, association: {ok: true, sessionId: 'orchestration-1'}, promptFile: '/tmp/prompt.md', warnings: [{code: 'terminal-not-ready', message: 'Fixture warning'}] };
          daemon.invokeDaemon = async () => '${kind}' === 'panes'
            ? {ok: true, repo: {id: 1, name: 'Repo', path: '/repo', active: true, sessionCount: 0}, items: [item]}
            : item;
          const args = '${kind}' === 'panes'
            ? ['panes', 'create', '--repo', 'repo', '--name', 'Example', '--agent', 'codex', '--yes']
            : ['panels', 'create', '--pane', 'p1', '--agent', 'codex', '--yes'];
          if (await main(args) !== 0) throw new Error('Create failed');
        }
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `], { cwd: root, encoding: 'utf8', timeout: 10000, env: {...process.env, RUNPANE_TELEMETRY_DISABLED: '1'} });
    assert.equal(nodeResult.status, 0, nodeResult.stderr);
    assert.equal(output.replace(/\r\n/g, '\n'), nodeResult.stdout.trim().replace(/\r\n/g, '\n'));
    const lines = output.split('\n').filter(line => line.includes('Initial input')).map(line => line.trim());
    assert.deepEqual(lines, [
      'Initial input: not delivered after 0 attempts; staged: no',
      'Initial input blocked: Terminal not ready',
      'Initial input error: Input rejected',
      'Initial input: delivered but not verified submitted via enter-cr after 1 attempt; staged: yes',
      'Initial input: submitted after 2 attempts',
    ]);
  });
}

test('Python and Node print the same panels open warning for files outside the page folder', () => {
  const result = { ok: true, paneId: 'p1', panelId: 't1', type: 'browser', title: 'index.html', url: 'file:///work/page/index.html', placement: 'split', active: true, reused: false, warnings: [{ code: 'OUTSIDE_PAGE_FOLDER', files: ['/work/shared/a.png', '/work/shared/app.js'], fix: "copy them into the page's folder or inline them" }] };
  const args = ['panels', 'open', '--pane', 'p1', '--url', 'file:///work/page/index.html', '--yes'];
  const warning = "Warning: the page references 2 files outside its folder, which won't load on a connected desktop: /work/shared/a.png, /work/shared/app.js. Fix: copy them into the page's folder or inline them.";
  const env = { ...process.env, PYTHONPATH: path.join(root, 'packages/runpane-py/src'), PYTHONDONTWRITEBYTECODE: '1', RUNPANE_TELEMETRY_DISABLED: '1' };
  const options = { cwd: root, encoding: 'utf8', timeout: 10000, env };
  for (const json of [false, true]) {
    const argv = json ? [...args, '--json'] : args;
    const py = spawnSync(python, ['-c', `
import json, sys
import runpane.local_control as local
from runpane.cli import main
result = json.load(sys.stdin)
local.invoke_daemon = lambda *args, **kwargs: result
sys.exit(main(${JSON.stringify(argv)}))
`], { ...options, input: JSON.stringify(result) });
    const node = spawnSync(process.execPath, ['-e', `
      const daemon = require('./packages/runpane/dist/daemonClient');
      const { main } = require('./packages/runpane/dist/cli');
      const { decodeBoundary } = require('./packages/runpane/dist/boundaryDecoder');
      daemon.invokeDaemon = async (_channel, _args, schema) => decodeBoundary(${JSON.stringify(result)}, schema);
      main(${JSON.stringify(argv)}).then(code => { process.exitCode = code; });
    `], options);
    for (const cli of [py, node]) {
      assert.equal(cli.status, 0, cli.stderr);
      assert.equal(cli.stderr.trim(), warning);
      if (json) assert.deepEqual(JSON.parse(cli.stdout), result);
      else assert.equal(cli.stdout.trim(), "Opened browser panel t1 in pane p1 (split, selected; Pane can't tell whether it is on screen): file:///work/page/index.html");
    }
  }
});

test('Python forwards update installer options so the shared preflight can reject unsupported choices', () => {
  const argv = JSON.parse(runPython(`
import json
from unittest.mock import patch
from runpane.cli import parse_args
from runpane.update import run_update
parsed = parse_args(['update', '--pane-only', '--format', 'dmg', '--download-dir', 'custom cache'])
host = {'active': 2, 'blocked': 0, 'asksToStopAgents': True}
with patch('runpane.update.Path.is_file', return_value=True), patch('runpane.update.shutil.which', return_value='node'), patch('runpane.update.invoke_daemon', return_value=host), patch('runpane.update.subprocess.call', return_value=0) as call:
    run_update(parsed)
    print(json.dumps(call.call_args[0][0]))
`, null));
  assert.equal(argv[argv.indexOf('--format') + 1], 'dmg');
  assert.equal(argv[argv.indexOf('--download-dir') + 1], 'custom cache');
  assert.ok(argv.includes('--pane-only'));
});

test('Python update without the engine refuses installer options before handing off, like the npm CLI', () => {
  const cases = [['update', '--download-dir', 'downloads'], ['update', '--format', 'dmg']];
  const output = JSON.parse(runPython(`
import json, sys, tempfile
from runpane import update
from runpane.cli import parse_args
calls = []
update.invoke_daemon = lambda channel, *args, **kwargs: calls.append(channel)
results = []
for args in json.load(sys.stdin):
    parsed = parse_args(args + ['--pane-dir', tempfile.mkdtemp()])
    try:
        update.run_update(parsed)
        results.append('handed off')
    except update.PaneDaemonClientError as error:
        results.append([error.code, str(error)])
print(json.dumps({'results': results, 'calls': calls}))
`, cases));
  const { parseRunpaneArgs } = require(path.join(root, 'packages/runpane/dist/commands'));
  const { assertUpdateOptions } = require(path.join(root, 'packages/runpane/dist/updatePreflight'));
  const nodeOutput = cases.map(args => {
    try {
      assertUpdateOptions(parseRunpaneArgs(args));
      return 'accepted';
    } catch (error) {
      return [error.code, error.message];
    }
  });
  assert.deepEqual(output, { results: nodeOutput, calls: [] });
});

test('Python update asks for a Pane too old to ask before it stops agents, with the npm CLI\'s words', () => {
  // [the host's answer, extra arguments, the update engine and Node are installed]
  const old = { active: 1, blocked: 2 };
  const cases = [
    [old, [], true], [old, [], false], [old, ['--yes'], true], [old, ['--yes'], false], [old, ['--cli-only'], true],
    [{ active: 0, blocked: 0 }, [], false], [{ ...old, asksToStopAgents: true }, [], true], [{ ...old, asksToStopAgents: true }, [], false],
  ];
  const output = JSON.parse(runPython(`
import contextlib, io, json, sys, tempfile
from unittest.mock import patch
from runpane import update
from runpane.cli import parse_args
results = []
for host, args, engine in json.load(sys.stdin):
    done = []
    def fake(channel, request, **kwargs):
        if channel == 'runpane:update:host':
            return host
        done.append(request)
        return {'state': 'installing', 'fromVersion': '2.4.201', 'version': '2.4.202'}
    def start(command, env):
        done.append('engine')
        return 0
    with patch('runpane.update.Path.is_file', return_value=engine), patch('runpane.update.shutil.which', return_value='node'), patch('runpane.update.invoke_daemon', fake), patch('runpane.update.subprocess.call', start), contextlib.redirect_stdout(io.StringIO()):
        try:
            update.run_update(parse_args(['update', '--json', '--pane-dir', tempfile.gettempdir()] + args))
        except update.PaneDaemonClientError as error:
            done.append({'code': error.code, 'message': str(error), 'next': error.next})
    results.append(done)
print(json.dumps(results))
`, cases));
  const { updateStopsAgents } = require(path.join(root, 'packages/runpane/dist/updateOperation'));
  assert.deepEqual(output, [
    [updateStopsAgents(3)], [updateStopsAgents(3)], ['engine'], [[{ yes: true }]], ['engine'],
    [[{ yes: false }]], ['engine'], [[{ yes: false }]],
  ]);
});

test('Python update without the engine waits for the relaunched Pane with --wait', () => {
  const stdout = runPython(`
import json, tempfile
from runpane import update
from runpane.cli import parse_args
versions = iter(['2.4.201', '2.4.201', '2.4.202'])
def fake(channel, *args, **kwargs):
    if channel == 'runpane:update:in-app':
        return {'state': 'installing', 'fromVersion': '2.4.201', 'version': '2.4.202'}
    return {'version': next(versions)}
update.invoke_daemon = fake
update.time.sleep = lambda seconds: None
update.run_update(parse_args(['update', '--wait', '--yes', '--json', '--pane-dir', tempfile.mkdtemp()]))
print(json.dumps(next(versions, 'all versions read')))
`, {});
  assert.match(stdout, /"phase": "complete"/);
  assert.equal(JSON.parse(stdout.split('\n').slice(-1)[0]), 'all versions read');
});

test('Python update without the engine reports a Pane older than runpane update like the npm CLI', async () => {
  const output = JSON.parse(runPython(`
import json, sys, tempfile
from runpane import update
from runpane.cli import parse_args
results = []
for channels in json.load(sys.stdin):
    calls = []
    def fake(channel, *args, **kwargs):
        calls.append(channel)
        if channel not in channels:
            raise update.PaneDaemonClientError('No Pane daemon command registered for channel "%s".' % channel, code='ERR_UNKNOWN_CHANNEL', next='Update Pane with \`runpane update\`, then restart it.')
        return {'version': '2.4.201', 'active': 0, 'blocked': 0}
    update.invoke_daemon = fake
    try:
        update.run_update(parse_args(['update', '--json', '--pane-dir', tempfile.mkdtemp()]))
        results.append('updated')
    except update.PaneDaemonClientError as error:
        results.append({'code': error.code, 'message': str(error), 'next': error.next, 'calls': calls})
print(json.dumps(results))
`, [[], ['runpane:update:host']]));
  // The npm CLI's own answer, from the daemon's unknown-channel error.
  const daemonClient = require(path.join(root, 'packages/runpane/dist/daemonClient'));
  const { readUpdateHost } = require(path.join(root, 'packages/runpane/dist/updatePreflight'));
  const invokeDaemon = daemonClient.invokeDaemon;
  daemonClient.invokeDaemon = async channel => { throw new daemonClient.PaneDaemonClientError(`No Pane daemon command registered for channel "${channel}".`, 'ERR_UNKNOWN_CHANNEL'); };
  const expected = await readUpdateHost(root, 1000).then(() => assert.fail('readUpdateHost resolved'), error => error).finally(() => { daemonClient.invokeDaemon = invokeDaemon; });
  assert.deepEqual(output[0], { code: expected.code, message: expected.message, next: expected.next, calls: ['runpane:update:host', 'runpane:update:in-app', 'runpane:update:host'] });
  assert.doesNotMatch(output[0].next, /Update Pane with `runpane update`/);
  // A Pane with the host but not the handoff keeps its Settings advice.
  assert.equal(output[1].code, 'ERR_UPDATE_IN_APP_UNAVAILABLE');
});

test('only the commands that document --dry-run take it, and every other refuses it', () => {
  const contract = require(path.join(root, 'contracts/runpane/contract.json'));
  // From the help and the agent guide, not from the parser's own list.
  const documented = name => (contract.help.npm[name] ?? []).some(line => line.includes('--dry-run'))
    || (contract.agentContext.commands[name]?.arguments ?? []).some(argument => argument.name === '--dry-run');
  // Help changes nothing, and the relay reads its own flags.
  const names = contract.commands.map(command => command.name).filter(name => name !== 'help' && name !== 'relay');
  const argv = names.map(name => [...name.split(' '), '--dry-run', '--yes']);
  const pythonRefused = JSON.parse(runPython(`
import json, sys
from runpane.cli import parse_args
refused = []
for args in json.load(sys.stdin):
    try:
        parse_args(args)
    except Exception as error:
        if getattr(error, 'code', None) == 'ERR_RUNPANE_NO_DRY_RUN':
            refused.append(' '.join(args[:-2]))
print(json.dumps(refused))
`, argv));
  const { parseRunpaneArgs } = require(path.join(root, 'packages/runpane/dist/commands'));
  const refused = argv.filter(args => {
    try { parseRunpaneArgs(args); return false; } catch (error) { return error.code === 'ERR_RUNPANE_NO_DRY_RUN'; }
  }).map(args => args.slice(0, -2).join(' '));
  const expected = names.filter(name => !documented(name));
  assert.deepEqual(refused, expected);
  // Python leaves these to the npm CLI, and says so when they run.
  assert.deepEqual(pythonRefused, expected.filter(name => !/^((browser|devices) |(start|send|next)$)/.test(name)));
  for (const name of ['panes push', 'groups delete', 'sessions pause', 'secrets delete', 'run']) assert.ok(expected.includes(name), name);
});

test('--machine and --dry-run=<value> never reach a command that would then run here for real', () => {
  const refused = [
    ['run', '--machine', 'studio', '--', 'ls'],
    ['panes', 'create', '--machine', 'studio', '--name', 'x'],
    ['agents', 'start', '--machine', 'studio'],
    ['workspace', 'exec', '--machine', 'studio', '--', 'ls'],
    // Setup on a new host passes on flags it doesn't know.
    ['install', 'daemon', '--machine', 'studio'],
    ['install', 'daemon', '--dry-run=true'],
  ];
  const { parseRunpaneArgs } = require(path.join(root, 'packages/runpane/dist/commands'));
  const node = refused.map(args => {
    try { parseRunpaneArgs(args); return null; } catch (error) { return { message: error.message, next: error.next ?? null }; }
  });
  assert.deepEqual(JSON.parse(runPython(`
import json, sys
from runpane.cli import parse_args
results = []
for args in json.load(sys.stdin):
    try:
        parse_args(args)
        results.append(None)
    except Exception as error:
        results.append({"message": str(error), "next": getattr(error, 'next', None)})
print(json.dumps(results))
`, refused)), node);
  // The plain form also works on a computer that is shared read-only; exec is for what runs only on its own computer.
  assert.match(node[1].next, /: runpane workspace <machine> panes create\. .* runpane workspace <machine> exec -- runpane panes create\.$/);
  assert.match(node[3].next, /runpane workspace <machine> exec\.$/);
  assert.match(node[4].message, /install does not take --machine/);
  assert.match(node[5].message, /--dry-run takes no value/);
  assert.equal(parseRunpaneArgs(['ask', '--machine', 'studio', '--agent', 'claude', '--prompt', 'hi']).handoffMachine, 'studio');
});
