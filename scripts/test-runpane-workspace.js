// runpane workspace machine selection and path routing, driven through the CLI with a fake
// `tailscale` whose status lists the owner's machines and a teammate's. Their MagicDNS names do
// not resolve, so every remote call fails fast and the error text shows where runpane routed it;
// the teammate's two machines answer through a stubbed fetch, as their own Pane would.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('./runpane-test-shard');

const cli = path.join(__dirname, '..', 'packages', 'runpane', 'dist', 'cli.js');
const owner = 31;
const teammate = 99;
const peer = (name, OS, Online, ip, UserID = owner, Tags = null) => ({
  DNSName: `${name}.tail.invalid.`, OS, Online, UserID, Tags, TailscaleIPs: [ip],
});
const status = {
  BackendState: 'Running',
  CertDomains: ['parsas-macbook-pro.tail.invalid'],
  Self: peer('parsas-macbook-pro', 'macOS', true, '100.64.0.1'),
  Peer: {
    a: peer('parsa-devbox', 'windows', true, '100.64.0.2'),
    b: peer('parsa-devbox-old', 'windows', false, '100.64.0.3'),
    c: peer('build-server', 'linux', true, '100.64.0.4'),
    d: peer('tylers-mac-mini', 'macOS', true, '100.64.0.5', teammate),
    e: peer('ci-runner', 'linux', true, '100.64.0.6', owner, ['tag:ci']),
    f: peer('iphone', 'iOS', true, '100.64.0.7'),
    g: peer('tylers-pc', 'windows', true, '100.64.0.8', teammate),
    // A device shared in from another tailnet.
    h: { ...peer('guest-mac', 'macOS', true, '100.64.0.9', 77), DNSName: 'guest-mac.other.invalid.', ShareeNode: true },
  },
  User: {
    [owner]: { LoginName: 'parsa@github' },
    [teammate]: { LoginName: 'tbrownio@github' },
    77: { LoginName: 'guest@github' },
  },
};

const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-workspace-'));
fs.writeFileSync(path.join(bin, 'tailscale'), `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(status)}\nEOF\n`, { mode: 0o755 });

// tylers-mac-mini is shared with everyone on the tailnet; tylers-pc is set to "Only me". Their Panes
// answer in-process: runpane's https.request to them gets a reply without a network.
const answers = path.join(bin, 'teammate-machines.js');
fs.writeFileSync(answers, `
const https = require('node:https');
const { PassThrough, Writable } = require('node:stream');
const realRequest = https.request;
function answer(hostname, { channel }) {
  if (hostname === 'tylers-pc.tail.invalid') {
    return [403, { ok: false, error: {
      code: 'ERR_WORKSPACE_IDENTITY_REFUSED',
      message: "This machine accepts only its owner's Tailscale login; parsa@github is refused.",
    } }];
  }
  if (channel === 'runpane:machine:info') {
    return [200, { ok: true, result: { hostname: 'tylers-mac-mini', os: 'macOS', isWsl: false, shell: '/bin/zsh', homeDir: '/Users/tyler', wslDistros: [] } }];
  }
  if (channel === 'runpane:sessions:list') return [200, { ok: true, result: { ok: true, sessions: [] } }];
  return [404, { ok: false, error: { code: 'ERR_UNKNOWN_CHANNEL', message: 'unknown channel' } }];
}
https.request = (url, options, callback) => {
  const { hostname } = new URL(String(url));
  if (!hostname.startsWith('tylers-')) return realRequest(url, options, callback);
  let body = '';
  return new Writable({
    write(chunk, encoding, done) { body += chunk; done(); },
    final(done) {
      const [status, payload] = answer(hostname, JSON.parse(body));
      const response = new PassThrough();
      response.statusCode = status;
      callback(response);
      response.end(JSON.stringify(payload));
      done();
    },
  });
};
`);

function runpane(...args) {
  const result = spawnSync(process.execPath, ['--require', answers, cli, ...args], {
    cwd: bin,
    input: 'brief\n',
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, PANE_DIR: bin, RUNPANE_TELEMETRY_DISABLED: '1' },
  });
  return { status: result.status, stdout: result.stdout, output: `${result.stdout}${result.stderr}` };
}

const posixOnly = { skip: process.platform === 'win32' && 'the fake tailscale is a shell script' };

test('a machine resolves by full name, MagicDNS name, or Tailscale IP, and never by the start of its name', posixOnly, () => {
  for (const name of ['parsa-devbox', 'PARSA-DEVBOX', 'parsa-devbox.tail.invalid', '100.64.0.2']) {
    assert.match(runpane('workspace', name, 'read', 'C:\\x').output, /Could not reach Pane on parsa-devbox \(/, name);
  }
  const start = runpane('workspace', 'build', 'read', '/x');
  assert.equal(start.status, 1);
  assert.match(start.output, /called "build".*Nothing was sent\.\nNext: Use the full name: build-server\./);
});

test('an unknown name lists the tailnet\'s machines, other people\'s with their owner', posixOnly, () => {
  const unknown = runpane('workspace', 'nope', 'read', '/x');
  assert.equal(unknown.status, 1);
  assert.match(unknown.output, /No machine on your tailnet or saved in Pane is called "nope"/);
  assert.match(unknown.output, new RegExp([
    'Machines: build-server \\(Linux, online\\), parsa-devbox \\(Windows, online\\), parsa-devbox-old \\(Windows, offline\\), ',
    "tylers-mac-mini \\(macOS, online, owner tbrownio@github\\), tylers-pc \\(Windows, online, owner tbrownio@github\\)\\.",
  ].join('')));
  assert.doesNotMatch(unknown.output, /ci-runner|iphone|guest-mac/);
});

test('list shows a teammate\'s machines after mine, labeled with their owner', posixOnly, () => {
  const list = runpane('workspace', 'list');
  assert.equal(list.status, 0, list.output);
  const lines = list.output.split('\n');
  const index = (name) => lines.findIndex((line) => line.startsWith(`${name} (`));
  assert.ok(index('parsa-devbox') < index('tylers-mac-mini'), list.output);
  assert.equal(lines[index('tylers-mac-mini')], "tylers-mac-mini (macOS, online, owner tbrownio@github): joined, shell /bin/zsh");
  assert.match(lines[index('tylers-pc')], /^tylers-pc \(Windows, online, owner tbrownio@github\): not reachable: tylers-pc: This machine accepts only its owner's Tailscale login/);
  assert.doesNotMatch(list.output, /guest-mac|ci-runner/);
});

test('with HTTPS Certificates off, list names the tailnet setting for machines that do not answer', posixOnly, () => {
  const certificatesOff = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-certs-off-'));
  fs.writeFileSync(path.join(certificatesOff, 'tailscale'), `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify({ ...status, CertDomains: null })}\nEOF\n`, { mode: 0o755 });
  const result = spawnSync(process.execPath, ['--require', answers, cli, 'workspace', 'list'], {
    cwd: certificatesOff,
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, PATH: `${certificatesOff}${path.delimiter}${process.env.PATH}`, PANE_DIR: certificatesOff, RUNPANE_TELEMETRY_DISABLED: '1' },
  });
  assert.match(result.stdout, /^parsa-devbox \(Windows, online\): not reachable: this tailnet has HTTPS certificates turned off\. Fix: Turn on HTTPS Certificates at https:\/\/login\.tailscale\.com\/admin\/dns\.$/m, result.stdout + result.stderr);
  // A machine that answers keeps its own reason.
  assert.match(result.stdout, /^tylers-pc \(Windows, online, owner tbrownio@github\): not reachable: tylers-pc: This machine accepts only/m);
});

test('list probes online machines first, so offline ones never use up the probe limit', posixOnly, () => {
  const crowded = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-crowded-'));
  const offline = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`o${index}`, peer(`old-box-${index}`, 'linux', false, `100.64.1.${index}`)]));
  const crowdedStatus = { ...status, Peer: { ...offline, d: status.Peer.d } };
  fs.writeFileSync(path.join(crowded, 'tailscale'), `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(crowdedStatus)}\nEOF\n`, { mode: 0o755 });
  const result = spawnSync(process.execPath, ['--require', answers, cli, 'workspace', 'list'], {
    cwd: crowded,
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, PATH: `${crowded}${path.delimiter}${process.env.PATH}`, PANE_DIR: crowded, RUNPANE_TELEMETRY_DISABLED: '1' },
  });
  assert.match(result.stdout, /^tylers-mac-mini \(macOS, online, owner tbrownio@github\): joined, shell \/bin\/zsh$/m, result.stdout + result.stderr);
});

test('a teammate\'s machine shared with the tailnet answers commands by name', posixOnly, () => {
  const sessions = runpane('workspace', 'tylers-mac-mini', 'sessions', 'list', '--json');
  assert.equal(sessions.status, 0, sessions.output);
  assert.deepEqual(JSON.parse(sessions.output), { ok: true, sessions: [] });
});

test('a machine set to "Only me" refuses other logins and says how its owner can let them in', posixOnly, () => {
  const refused = runpane('workspace', 'tylers-pc', 'sessions', 'list', '--json');
  assert.equal(refused.status, 1);
  assert.match(refused.output, /tylers-pc: This machine accepts only its owner's Tailscale login; parsa@github is refused\./);
  assert.match(refused.output, /Its owner can let you in from Pane on that machine: Settings → Remote Access → Access → Who can connect → Everyone on tailnet\./);
});

test('a path that cannot exist on this machine routes to the online machines whose OS fits it', posixOnly, () => {
  const windowsOnly = runpane('workspace', 'read', 'C:\\Users\\khaza\\.pane\\plans\\a\\index.html');
  assert.match(windowsOnly.output, /is not on this machine\. It fits parsa-devbox, but Pane is not answering there/);
  // /mnt/c is a real path shape on Linux, so it routes only from a Mac.
  if (process.platform === 'darwin') {
    const windowsOrLinux = runpane('workspace', 'read', '/mnt/c/Users/khaza/notes.md');
    assert.match(windowsOrLinux.output, /could be on build-server, parsa-devbox\. Name one: runpane workspace <machine> read/);
  }
});

test('writing a Windows path from a Mac or Linux routes it instead of writing a local file', posixOnly, () => {
  const result = runpane('workspace', 'write', 'C:\\Users\\khaza\\brief.md');
  assert.match(result.output, /It fits parsa-devbox, but Pane is not answering there/);
  assert.deepEqual(fs.readdirSync(bin).filter((name) => name.includes('brief')), []);
});

test('a missing file shaped like another machine\'s path names that machine and the command', posixOnly, () => {
  const hinted = runpane('panes', 'create', '--from-json', 'C:\\Users\\khaza\\plan.json', '--yes');
  assert.match(hinted.output, /It looks like it is on parsa-devbox \(Windows, online\), parsa-devbox-old \(Windows, offline\)\. Read it with: runpane workspace parsa-devbox\.tail\.invalid read 'C:\\Users\\khaza\\plan\.json'/);
  assert.notEqual(hinted.status, 0);
});

test('a remote browser action leads to a Pane on that computer', () => {
  const { error } = JSON.parse(runpane('workspace', 'parsa-devbox', 'browser', 'tabs', '--json').stdout);
  assert.equal(error.code, 'ERR_BROWSER_LOCAL_ONLY');
  assert.ok(error.message.includes(os.hostname()));
  assert.match(error.message, /parsa-devbox/);
  assert.match(error.next, /View live.*Take over/);
  assert.match(error.next, /runpane workspace parsa-devbox panes list --json/);
  assert.match(error.next, /runpane workspace parsa-devbox panels create --pane/);
  assert.match(error.next, /agents start --pane/);
  assert.doesNotMatch(error.next, /exec -- runpane browser/);
});

test('another machine answers daemon commands, including workspace state; local-only commands stay here', posixOnly, () => {
  assert.match(runpane('workspace', 'parsa-devbox', 'workspace', 'state', '--json').output, /Could not reach Pane on parsa-devbox/);
  assert.match(runpane('workspace', 'parsa-devbox', 'sessions', 'list', '--json').output, /Could not reach Pane on parsa-devbox/);
  assert.match(runpane('workspace', 'parsa-devbox', 'workspace', 'list').output, /runs on this machine only/);
  assert.match(runpane('workspace', 'parsa-devbox', 'doctor').output, /use: runpane workspace parsa-devbox exec -- runpane doctor/);
});

/** Runs runpane while a fake local Pane answers machine commands; returns the output and what Pane was asked. */
async function runpaneWithLocalPane(input, ...args) {
  const pane = await fakeLocalPane(bin, (channel) => (channel === 'runpane:machine:read'
    ? { path: '/resolved', encoding: 'utf8', content: 'from this Pane\n', bytes: 15 }
    : { path: '/resolved', bytes: 6 }));
  try {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: bin,
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, PANE_DIR: bin, RUNPANE_TELEMETRY_DISABLED: '1' },
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.stdin.end(input);
    const status = await new Promise((resolve) => child.on('close', resolve));
    return { status, output, requests: pane.requests };
  } finally {
    await pane.close();
  }
}

test('without a machine name, local reads and writes go through this machine\'s Pane', posixOnly, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-local-'));
  const read = await runpaneWithLocalPane('', 'workspace', 'read', directory);
  assert.equal(read.output, 'from this Pane\n');
  assert.deepEqual(read.requests, [{ channel: 'runpane:machine:read', args: [{ path: directory }] }]);

  const home = await runpaneWithLocalPane('', 'workspace', 'read', '~/notes.md');
  assert.deepEqual(home.requests, [{ channel: 'runpane:machine:read', args: [{ path: '~/notes.md' }] }]);

  const nested = path.join(directory, 'new', 'parent', 'file.txt');
  const write = await runpaneWithLocalPane('hello\n', 'workspace', 'write', nested);
  assert.equal(write.status, 0, write.output);
  assert.deepEqual(write.requests, [{ channel: 'runpane:machine:write', args: [{ path: nested, content: 'hello\n', encoding: 'utf8' }] }]);
});

/** A fake local Pane on `paneDir`'s socket: `answer(channel, args)` returns a result or `{ error }`. */
async function fakeLocalPane(paneDir, answer) {
  const { getPaneDaemonEndpoint } = require(path.join(__dirname, '..', 'packages', 'runpane', 'dist', 'daemonClient.js'));
  const endpoint = getPaneDaemonEndpoint(paneDir);
  fs.mkdirSync(path.dirname(endpoint.path), { recursive: true });
  fs.rmSync(endpoint.path, { force: true });
  const requests = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (let index = buffer.indexOf('\n'); index !== -1; index = buffer.indexOf('\n')) {
        const frame = JSON.parse(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        if (frame.id !== 1) continue;
        requests.push({ channel: frame.channel, args: frame.args });
        const outcome = answer(frame.channel, frame.args);
        const response = outcome && outcome.error
          ? { type: 'response', id: 1, ok: false, error: outcome.error }
          : { type: 'response', id: 1, ok: true, result: outcome };
        socket.end(`${JSON.stringify(response)}\n`);
      }
    });
  });
  await new Promise((resolve) => server.listen(endpoint.path, resolve));
  return { requests, close: () => new Promise((resolve) => server.close(resolve)) };
}

const UNKNOWN_CHANNEL = { error: { code: 'ERR_UNKNOWN_CHANNEL', message: 'No Pane daemon command registered for channel "computers:list".' } };

/** What a computer answers a device paired Read only; it refuses every other command with 409. */
const READ_ONLY_RESULTS = {
  'remote:pwa-affordances': { os: 'macOS' },
  'runpane:sessions:list': { ok: true, sessions: [] },
  'runpane:panels:screen': { ok: true, panelId: 'panel-1', paneId: 'pane-1', source: 'scrollback', limit: 40, returnedLineCount: 1, hasMore: false, text: 'Compiling', nextCommand: 'runpane panels output --panel panel-1 --json', state: { running: true, initialized: true }, composer: { isPresent: true, hasUndeliveredText: false } },
  'runpane:panels:last-message': { ok: false, panelId: 'panel-1', paneId: 'pane-1', reason: 'transcript-unavailable', message: 'No reply yet. Use `runpane panels screen --panel panel-1`.' },
  'runpane:panels:list': { ok: true, paneId: 'pane-1', panels: [] },
  'runpane:workspace:state': { ok: true, epoch: 'e1', generation: 4, entries: [{ gen: 4, at: '2026-11-25T10:00:00.000Z', kind: 'agent.busy', paneId: 'pane-1', paneName: 'fix-auth', panelId: 'panel-1', source: 'agent', baseline: true }] },
};

/**
 * Another computer with Tailscale signed out on this one: a real TLS server on localhost (trusted
 * through NODE_EXTRA_CA_CERTS, as a CA-issued certificate would be), a route that accepts TCP and
 * never answers (Tailscale signed out on the computer), and this machine's Pane listing what
 * `computers(addresses)` returns. `tailnet` is a `tailscale status` to report, or none; `relay` is
 * this machine's phone access (`relay:status`), or none. `peers` are the tailnet machines whose Pane
 * answers, by MagicDNS name (with a port for a second Pane there), each with its install id, or null for
 * a Pane too old to give one; the others do not resolve. `closed` leaves this machine's Pane closed, with the computers in its config file, where a
 * Pane older than computers has its `profiles` too. `tailscale` replaces the fake command's script.
 * `here` and `there` answer more channels on this machine's Pane and on the computer's.
 */
async function withComputer({ computers, tailnet = null, relay = null, peers = {}, closed = false, tailscale, here = () => undefined, there = () => undefined }, check) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-computer-'));
  const peerAnswers = path.join(home, 'peers.js');
  fs.writeFileSync(peerAnswers, `
const https = require('node:https');
const { PassThrough, Writable } = require('node:stream');
const realRequest = https.request;
const peers = ${JSON.stringify(peers)};
https.request = (url, options, callback) => {
  const { hostname, host } = new URL(String(url));
  const peer = host in peers ? host : hostname;
  if (!(peer in peers)) return realRequest(url, options, callback);
  let body = '';
  return new Writable({
    write(chunk, encoding, done) { body += chunk; done(); },
    final(done) {
      const { channel } = JSON.parse(body);
      const result = channel === 'runpane:workspaces:describe' ? { machineName: hostname, visibility: 'owner', passwordProtected: false, machineId: peers[peer] ?? undefined }
        : { os: 'Linux', shell: 'bash', cwd: '/', exitCode: 0, signal: null, timedOut: false, stdout: 'ran on the tailnet machine\\n', stderr: '' };
      const response = new PassThrough();
      response.statusCode = 200;
      callback(response);
      response.end(JSON.stringify({ ok: true, result }));
      done();
    },
  });
};
`);
  // Signed out unless `tailnet` is given; this fake comes first, so a real Tailscale app is never asked.
  const status = tailnet ?? { BackendState: 'NeedsLogin' };
  fs.writeFileSync(path.join(home, 'tailscale'), tailscale ?? `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(status)}\nEOF\n`, { mode: 0o755 });
  const certificate = (name) => {
    const key = path.join(home, `${name}-key.pem`);
    const cert = path.join(home, `${name}-cert.pem`);
    const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    // base64url SHA-256 of the SubjectPublicKeyInfo, as the openssl pipeline in docs/QR_PAIRING.md would print it.
    const spki = spawnSync('sh', ['-c', `openssl x509 -in "${cert}" -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`], { encoding: 'utf8' });
    assert.equal(spki.status, 0, spki.stderr);
    return { key, cert, fingerprint: spki.stdout.trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') };
  };
  const laptop = certificate('laptop');
  const other = certificate('other');
  const requests = [];
  const https = require('node:https');
  const linked = https.createServer({ key: fs.readFileSync(laptop.key), cert: fs.readFileSync(laptop.cert) }, (request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      requests.push({ authorization: request.headers.authorization, channel: JSON.parse(body).channel });
      const reply = (status, payload) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(payload)); };
      if (request.headers.authorization === 'Bearer pane_read_token') {
        const { channel } = JSON.parse(body);
        const result = READ_ONLY_RESULTS[channel];
        return result ? reply(200, { ok: true, result }) : reply(409, { ok: false, error: {
          code: 'ERR_READ_ONLY_ACCESS', message: `This device is paired Read only with this computer, so it can't use ${channel}. Nothing was run or changed.`, next: 'Ask the computer\'s owner for full access.',
        } });
      }
      if (!['Bearer link-token', 'Bearer tailscale-password'].includes(request.headers.authorization)) {
        return reply(401, { ok: false, error: { code: 'ERR_REMOTE_DAEMON_AUTH_INVALID', message: 'bad token' } });
      }
      const { channel } = JSON.parse(body);
      if (channel === 'runpane:browser:signed-in' && JSON.parse(body).args[0].site === 'instagram.com') {
        return reply(200, { ok: true, result: { hasCookie: true, newestCookieAgeSeconds: 17, tabIds: ['remote-tab'], extra: 'private' } });
      }
      if (channel === 'runpane:machine:info') {
        return reply(200, { ok: true, result: { hostname: 'travel-laptop', os: 'Linux', isWsl: false, shell: '/bin/bash', homeDir: '/home/ana', wslDistros: [] } });
      }
      if (channel === 'runpane:workspaces:describe') return reply(200, { ok: true, result: { machineName: 'travel-laptop', visibility: 'owner', passwordProtected: false, machineId: 'install-7f3a2c' } });
      if (channel === 'runpane:machine:exec' && JSON.parse(body).args[0].command === 'runpane browser tabs --json') {
        const error = { code: 'ERR_BROWSER_NO_PANE', message: 'Outside a Pane.', next: 'Choose from laptop-pane.' };
        return reply(200, { ok: true, result: { os: 'Linux', shell: 'bash', cwd: '/', exitCode: 1, signal: null, timedOut: false, stdout: JSON.stringify({ ok: false, error }), stderr: error.message } });
      }
      if (channel === 'runpane:machine:exec') return reply(200, { ok: true, result: { os: 'Linux', shell: 'bash', cwd: '/', exitCode: 0, signal: null, timedOut: false, stdout: 'ran on the laptop\n', stderr: '' } });
      if (channel === 'runpane:machine:read') return reply(200, { ok: true, result: { path: '/home/ana/notes.md', encoding: 'utf8', content: 'from the laptop\n', bytes: 16 } });
      const result = there(channel, JSON.parse(body).args);
      if (result) return reply(200, { ok: true, result });
      return reply(404, { ok: false, error: { code: 'ERR_UNKNOWN_CHANNEL', message: 'unknown channel' } });
    });
  });
  await new Promise((resolve) => linked.listen(0, '127.0.0.1', resolve));
  const held = [];
  const silent = net.createServer((socket) => { held.push(socket); });
  await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
  const addresses = {
    laptop: `https://localhost:${linked.address().port}`,
    silent: `https://localhost:${silent.address().port}`,
    keys: { laptop: laptop.fingerprint, other: other.fingerprint },
  };
  const listed = computers(addresses);
  // With the byte order mark Windows PowerShell writes.
  if (closed || listed.profiles) fs.writeFileSync(path.join(home, 'config.json'), `\uFEFF${JSON.stringify({ remoteDaemon: { client: listed } })}`);
  const pane = closed ? { close: async () => {} } : await fakeLocalPane(home, (channel, args) => {
    if (channel === 'runpane:browser:signed-in' && listed.failureHere) return listed.failureHere;
    if (channel === 'runpane:browser:signed-in') return { hasCookie: false, newestCookieAgeSeconds: null, tabIds: [] };
    if (channel === 'computers:list') return listed.computers ?? listed.failure ?? UNKNOWN_CHANNEL;
    if (channel === 'relay:linked-computers') return listed.linkedComputers ?? UNKNOWN_CHANNEL;
    if (channel === 'relay:status') return relay ?? UNKNOWN_CHANNEL;
    return here(channel, args) ?? { enabled: false, state: 'off', reason: 'Tailscale is signed out' };
  });
  // `caller` is the environment of a tab inside Pane.
  const run = (...args) => runFrom({}, ...args);
  const runFrom = (caller, ...args) => new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, ['--require', peerAnswers, cli, ...args], {
      cwd: home,
      env: {
        ...process.env, PATH: `${home}${path.delimiter}/usr/bin${path.delimiter}/bin`, PANE_DIR: home, RUNPANE_TELEMETRY_DISABLED: '1',
        // Windows skips the shell stub and can find a real tailscale.exe in Program Files.
        PANE_DISABLE_TAILSCALE: process.platform === 'win32' ? '1' : process.env.PANE_DISABLE_TAILSCALE,
        NODE_EXTRA_CA_CERTS: laptop.cert, WSL_DISTRO_NAME: '', PANE_SESSION_ID: '', PANE_PANEL_ID: '', PANE_ORCHESTRATION_SESSION_ID: '', ...caller,
      },
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('close', (status) => resolve({ status, output, ms: Date.now() - started }));
  });
  try {
    await check(run, requests, { held, runFrom });
  } finally {
    for (const socket of held) socket.destroy();
    await pane.close();
    await new Promise((resolve) => silent.close(resolve));
    await new Promise((resolve) => linked.close(resolve));
  }
}

const relayRoute = (baseUrl, fingerprint) => ({
  id: `relay:${baseUrl}`, kind: 'relay', source: 'link', baseUrl, token: 'link-token', relay: { computerId: 'k3x9linked0000aa', fingerprint },
});
/** Travel Laptop as Pane saves it (shared/types/remoteComputers.ts), reached only through the relay. */
const travelLaptop = (routes) => ({ id: 'relay-k3x9linked0000aa', label: 'Travel Laptop', machineId: 'install-7f3a2c', os: 'Linux', routes });

test('checks each browser on its own machine and returns only sign-in hints', async () => {
  await withComputer({ computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.laptop)])] }) }, async (run) => {
    const result = await run('browser', 'signed-in', '--site', 'instagram.com', '--all-machines', '--json');
    assert.equal(result.status, 0, result.output);
    const { machines, note, next } = JSON.parse(result.output);
    assert.equal(machines.length, 2);
    const { machine, ...local } = machines[0];
    assert.ok(machine);
    assert.deepEqual(local, { hasCookie: false, newestCookieAgeSeconds: null, tabIds: [] });
    assert.deepEqual(machines[1], { machine: 'travel-laptop', hasCookie: true, newestCookieAgeSeconds: 17, tabIds: ['remote-tab'] });
    assert.match(note, /hint.*proof/);
    assert.match(next, /runpane workspace travel-laptop panes list/);
    assert.doesNotMatch(result.output, /private/);

    const throughShell = await run('workspace', 'travel-laptop', 'exec', '--json', '--', 'runpane', 'browser', 'tabs', '--json');
    const failure = JSON.parse(JSON.parse(throughShell.output).stdout).error;
    assert.ok(failure.next.includes(os.hostname()));
    assert.match(failure.next, /runpane workspace travel-laptop panes list.*laptop-pane/);
  });
});

test('keeps the site off excluded computers and reports a partial or failed check', async () => {
  const computers = ({ laptop, keys }) => {
    const route = relayRoute(laptop, keys.laptop);
    return {
      computers: [
        travelLaptop([route]),
        { ...travelLaptop([route]), id: 'other', label: 'Other', mineOverride: false },
        { ...travelLaptop([{ ...route, token: 'pane_read_token' }]), id: 'watch', label: 'Watch' },
        { ...travelLaptop([route, { ...route, token: 'pane_read_token' }]), id: 'mixed', label: 'Mixed' },
      ],
      failureHere: { error: { code: 'ERR_BROWSER_TOOLS_OFF', message: 'Disabled' } },
    };
  };
  await withComputer({ computers }, async (run, requests) => {
    const partial = await run('browser', 'signed-in', '--site', 'instagram.com', '--all-machines', '--json');
    const { machines } = JSON.parse(partial.output);
    assert.match(machines[0].error, /ERR_BROWSER_TOOLS_OFF/);
    assert.equal(machines[1].hasCookie, true);
    assert.equal(requests.filter(request => request.channel === 'runpane:browser:signed-in').length, 1);
    const failed = await run('browser', 'signed-in', '--site', 'example.com', '--all-machines', '--json');
    assert.equal(failed.status, 1);
    assert.match(failed.output, /ERR_BROWSER_CHECK_FAILED/);
    assert.doesNotMatch(failed.output, /View live/);
  });
});

test('a teammate refusal stops discovery before a peer receives the site', async () => {
  const computers = ({ laptop, keys }) => ({
    computers: [travelLaptop([relayRoute(laptop, keys.laptop)])],
    failureHere: { error: { code: 'ERR_BROWSER_OWNER_REQUIRED', message: 'Owner only' } },
  });
  await withComputer({ computers }, async (run, requests) => {
    const denied = await run('browser', 'signed-in', '--site', 'instagram.com', '--all-machines', '--json');
    assert.equal(denied.status, 1);
    assert.match(denied.output, /ERR_BROWSER_OWNER_REQUIRED/);
    assert.deepEqual(requests, []);
  });
});

test('a computer saved in Pane answers by name with its route\'s token when Tailscale is off', posixOnly, async () => {
  await withComputer({ computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.laptop)])] }) }, async (run, requests) => {
    const read = await run('workspace', 'travel-laptop', 'read', '~/notes.md');
    assert.equal(read.output, 'from the laptop\n');
    assert.equal(read.status, 0);
    assert.deepEqual(requests, [{ authorization: 'Bearer link-token', channel: 'runpane:machine:read' }]);
  });
});

test('a saved computer answers by its display label, as a Session mention names it (#1860 review F-3)', posixOnly, async () => {
  await withComputer({ computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.laptop)])] }) }, async (run) => {
    const read = await run('workspace', 'Travel Laptop', 'read', '~/notes.md');
    assert.equal(read.output, 'from the laptop\n');
    assert.equal(read.status, 0);
  });
});

test('a computer whose key is not the one it linked with never receives the token', posixOnly, async () => {
  await withComputer({ computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.other)])] }) }, async (run, requests) => {
    const read = await run('workspace', 'travel-laptop', 'read', '~/notes.md');
    assert.notEqual(read.status, 0, read.output);
    assert.match(read.output, /presented a key it did not link with/, read.output);
    assert.deepEqual(requests, []);
  });
});

test('a Pane older than computers still lists the computers it linked through the relay', posixOnly, async () => {
  const linkedComputers = ({ laptop, keys }) => ({
    linkedComputers: [{ id: 'k3x9linked0000aa', name: 'Travel Laptop', address: laptop, token: 'link-token', fingerprint: keys.laptop }],
  });
  await withComputer({ computers: linkedComputers }, async (run) => {
    const read = await run('workspace', 'travel-laptop', 'read', '~/notes.md');
    assert.equal(read.output, 'from the laptop\n');
  });
});

test('two saved computers with one name are told apart by relay id, and an unknown OS says so', posixOnly, async () => {
  // Nothing listens on port 1, so neither computer can say which OS it runs.
  const studio = (relayId) => ({ id: `relay-${relayId}`, label: 'Studio Mac', routes: [{
    id: `relay:https://localhost:1/${relayId}`, kind: 'relay', source: 'link', baseUrl: `https://localhost:1/${relayId}`, token: 'link-token',
    relay: { computerId: relayId, fingerprint: 'unused' },
  }] });
  await withComputer({ computers: () => ({ computers: [studio('k7xq2m4n8p3r5t6v'), studio('m2r9w4c6t8b1n3q5')] }) }, async (run) => {
    const read = await run('workspace', 'studio-mac', 'read', '~/notes.md');
    assert.notEqual(read.status, 0);
    assert.match(read.output, /matches several machines: relay-k7xq2m4n8p3r5t6v \(called studio-mac, OS unknown, offline\), relay-m2r9w4c6t8b1n3q5 \(called studio-mac, .*Next: Use the full name of the one you mean: relay-k7xq2m4n8p3r5t6v or relay-m2r9w4c6t8b1n3q5\./s);
    const unknown = await run('workspace', 'nope', 'read', '~/notes.md');
    assert.match(unknown.output, /relay-k7xq2m4n8p3r5t6v \(called studio-mac, OS unknown, offline\)/);
  });
});

test('list says why a saved computer cannot be reached instead of only "offline"', posixOnly, async () => {
  // Nothing listens on port 1: the relay route is refused, as when the computer has no certificate yet.
  const studio = { id: 'relay-k7xq2m4n8p3r5t6v', label: 'Studio Mac', routes: [{
    id: 'relay:https://localhost:1/k7xq', kind: 'relay', source: 'link', baseUrl: 'https://localhost:1/k7xq', token: 'link-token',
    relay: { computerId: 'k7xq2m4n8p3r5t6v', fingerprint: 'unused' },
  }] };
  await withComputer({ computers: () => ({ computers: [studio] }) }, async (run) => {
    const list = await run('workspace', 'list');
    assert.equal(list.status, 0, list.output);
    const line = list.output.split('\n').find((text) => text.startsWith('studio-mac'));
    assert.match(line, /: not reachable: Could not reach Pane on studio-mac \(https:\/\/localhost:1\/k7xq\): .*ECONNREFUSED/);
    assert.doesNotMatch(line, /workspaces on/);
    const json = await run('workspace', 'list', '--json');
    const [listed] = JSON.parse(json.output).machines;
    assert.match(listed.error, /ECONNREFUSED/);
    assert.equal(listed.unreachable, undefined);
  });
});

test('this machine says other computers reach it through Pane relay while Tailscale is signed out', posixOnly, async () => {
  const relay = { enabled: true, phase: 'ready', address: 'https://k3x9linked0000aa.runpane.net', lastError: null };
  await withComputer({ relay, computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.laptop)])] }) }, async (run) => {
    const list = await run('workspace', 'list');
    assert.equal(list.status, 0, list.output);
    assert.match(list.output.split('\n')[0], /\(this machine, \w+\): reachable through Pane relay \(https:\/\/k3x9linked0000aa\.runpane\.net\)\. Tailscale: off \(Tailscale is signed out\)/);
  });
});

test('this machine says new pairings through Pane relay are paused while both certificate services refuse, and points to Tailscale', posixOnly, async () => {
  const relay = { enabled: true, phase: 'error', address: null, lastError: 'refused', certificateLimit: { until: '2026-11-20T22:16:39Z' } };
  await withComputer({ relay, computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.laptop)])] }) }, async (run) => {
    const list = await run('workspace', 'list');
    assert.equal(list.status, 0, list.output);
    assert.match(list.output.split('\n')[0], /\(this machine, \w+\): not accepting new phone pairings through Pane relay until .+: both certificate services are turning away new computers\. Connect with Tailscale instead\. Tailscale: off \(Tailscale is signed out\)/);
    const json = await run('workspace', 'list', '--json');
    assert.deepEqual(JSON.parse(json.output).self.relay.certificateLimit, { until: '2026-11-20T22:16:39Z' });
  });
});

test('when a route does not answer, the next one does, within 10 seconds', posixOnly, async () => {
  const computers = ({ laptop, silent, keys }) => ({
    computers: [travelLaptop([
      { id: `tailscale:${silent}`, kind: 'tailscale', source: 'found', baseUrl: silent, token: '', tailnetMachine: 'travel-laptop', tailnetDomain: 'tail.invalid' },
      relayRoute(laptop, keys.laptop),
    ])],
  });
  await withComputer({ computers }, async (run, requests, { held }) => {
    const read = await run('workspace', 'travel-laptop', 'read', '~/notes.md');
    assert.equal(read.output, 'from the laptop\n');
    assert.ok(read.ms < 10_000, `took ${read.ms} ms`);
    assert.equal(held.length, 1, 'the Tailscale route was tried first');
    assert.deepEqual(requests, [{ authorization: 'Bearer link-token', channel: 'runpane:machine:read' }]);
  });
});

test('a Tailscale route sends its password', posixOnly, async () => {
  const computers = ({ laptop }) => ({
    computers: [travelLaptop([{ id: `tailscale:${laptop}`, kind: 'tailscale', source: 'manual', baseUrl: laptop, token: 'tailscale-password' }])],
  });
  await withComputer({ computers }, async (run, requests) => {
    assert.equal((await run('workspace', 'travel-laptop', 'read', '~/notes.md')).output, 'from the laptop\n');
    assert.deepEqual(requests, [{ authorization: 'Bearer tailscale-password', channel: 'runpane:machine:read' }]);
  });
});

/** This tailnet with one other machine of the owner's, called like the saved Travel Laptop. */
const namesakeTailnet = (OS) => ({
  BackendState: 'Running',
  CertDomains: ['parsas-macbook-pro.tail.invalid'],
  Self: peer('parsas-macbook-pro', 'macOS', true, '100.64.0.1'),
  Peer: { a: peer('travel-laptop', OS, true, '100.64.0.2') },
  User: { [owner]: { LoginName: 'parsa@github' } },
});
const ranOnLaptop = /^ran on the laptop\n\[(relay-k3x9linked0000aa|ssh-travel): Linux, bash, exit 0\]\n$/;
const ranOnTailnet = /^ran on the tailnet machine\n\[(travel-laptop \(travel-laptop\.tail\.invalid\)|travel-laptop\.tail\.invalid): Linux, bash, exit 0\]\n$/;
const sshTravel = (baseUrl, changes) => ({ id: 'ssh-travel', label: 'travel-laptop', routes: [{ id: 'ssh', kind: 'ssh', source: 'manual', baseUrl, token: 'link-token' }], ...changes });

test('a saved computer with the install id of its namesake on the tailnet is one entry, found by any of its names', posixOnly, async () => {
  const setup = { tailnet: namesakeTailnet('linux'), peers: { 'travel-laptop.tail.invalid': 'install-7f3a2c' }, computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.laptop)])] }) };
  await withComputer(setup, async (run) => {
    for (const name of ['travel-laptop', 'k3x9linked0000aa', 'install-7f3a2c', 'travel-laptop.tail.invalid', '100.64.0.2']) {
      assert.match((await run('workspace', name, 'exec', '--', 'make')).output, ranOnTailnet, name);
    }
    const machines = JSON.parse((await run('workspace', 'list', '--json')).output).machines;
    assert.deepEqual(machines.map((machine) => machine.routes.map(({ kind }) => kind)), [['tailscale', 'relay']]);
  });
});

test('a saved computer whose namesake on the tailnet does not answer may be another one, so only its id is certain', posixOnly, async () => {
  // MagicDNS names under .invalid never resolve, as when Tailscale is signed out on the laptop.
  await withComputer({ tailnet: namesakeTailnet('linux'), computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.laptop)])] }) }, async (run) => {
    // As people type the name, with spaces or .local too.
    for (const name of ['travel-laptop', 'Travel Laptop', 'travel-laptop.local']) assert.match((await run('workspace', name, 'exec', '--', 'make')).output, /matches several machines: .*Nothing was sent/, name);
    for (const name of ['relay-k3x9linked0000aa', 'k3x9linked0000aa', 'install-7f3a2c']) assert.match((await run('workspace', name, 'exec', '--', 'make')).output, ranOnLaptop, name);
    const machines = JSON.parse((await run('workspace', 'list', '--json')).output).machines;
    assert.deepEqual(machines.map((machine) => machine.name).sort(), ['relay-k3x9linked0000aa', 'travel-laptop.tail.invalid']);
  });
});

for (const [who, OS, saved] of [
  ['Pane in WSL and its Windows computer', 'windows', ({ laptop, keys }) => travelLaptop([relayRoute(laptop, keys.laptop)])],
  ['an SSH nickname and another computer', 'linux', ({ laptop }) => sshTravel(laptop)],
]) {
  test(`${who} with one name are never mixed up`, posixOnly, async () => {
    await withComputer({ tailnet: namesakeTailnet(OS), peers: { 'travel-laptop.tail.invalid': 'install-other' }, computers: (addresses) => ({ computers: [saved(addresses)] }) }, async (run, requests) => {
      const { id } = saved({ laptop: '', keys: {} });
      const byName = await run('workspace', 'travel-laptop', 'exec', '--', 'rm', '-rf', 'build');
      assert.equal(byName.status, 1, byName.output);
      assert.match(byName.output, new RegExp(`matches several machines: .*${id} \\(called travel-laptop, `));
      assert.match(byName.output, /travel-laptop\.tail\.invalid \(called travel-laptop, .*Nothing was sent/);
      assert.ok(!requests.some(({ channel }) => channel === 'runpane:machine:exec'));
      assert.match((await run('workspace', id, 'exec', '--', 'make')).output, ranOnLaptop);
      assert.match((await run('workspace', 'travel-laptop.tail.invalid', 'exec', '--', 'make')).output, ranOnTailnet);
    });
  });
}

test('ids that differ only in case, dashes or .local each run on their own computer', posixOnly, async () => {
  for (const [first, second] of [['ssh-Travel', 'ssh-travel'], ['ssh-my_box', 'ssh-my-box'], ['ssh-studio', 'ssh-studio.local']]) {
    const computers = ({ laptop, silent }) => ({ computers: [sshTravel(silent, { id: first, label: 'first', os: 'Linux' }), sshTravel(laptop, { id: second, label: 'second', os: 'Linux' })] });
    await withComputer({ computers }, async (run, requests) => {
      assert.equal((await run('workspace', second, 'exec', '--', 'make')).output, `ran on the laptop\n[second (${second}): Linux, bash, exit 0]\n`);
      requests.length = 0;
      assert.match((await run('workspace', second.toUpperCase(), 'exec', '--', 'make')).output, /matches several machines: .*Nothing was sent/);
      assert.deepEqual(requests, []);
    });
  }
});

test('a saved computer that is turned off, or that this runpane reads only in part, still has its name', posixOnly, async () => {
  const setup = { tailnet: namesakeTailnet('linux'), peers: { 'travel-laptop.tail.invalid': 'install-other' } };
  const run = async (saved, check) => withComputer({ ...setup, computers: ({ laptop }) => ({ computers: [saved(laptop)] }) }, async (runpane) => {
    assert.match((await runpane('workspace', 'travel-laptop', 'exec', '--', 'make')).output, /matches several machines: .*Nothing was sent/);
    await check(runpane);
  });
  await run((laptop) => sshTravel(laptop, { routes: [] }), async (runpane) => {
    assert.match((await runpane('workspace', 'ssh-travel', 'exec', '--', 'make')).output, /ssh-travel has no saved route/);
    assert.match((await runpane('workspace', 'list')).output, /^ssh-travel \(called travel-laptop, OS unknown, offline\).*: not reachable: Pane on this computer has no working route saved for it$/m);
  });
  // A system and a kind of route this runpane does not know.
  await run((laptop) => { const { routes } = sshTravel(laptop); return sshTravel(laptop, { os: 'Plan9', routes: [{ kind: 'carrier-pigeon' }, ...routes] }); }, async (runpane) => {
    assert.match((await runpane('workspace', 'ssh-travel', 'exec', '--', 'make')).output, ranOnLaptop);
  });
  // Without a name to compare, no bare name is certain, nor is a saved label.
  await withComputer({ ...setup, computers: ({ laptop }) => ({ computers: [{ id: 'new-kind' }, sshTravel(laptop, { id: 'ssh-studio', label: 'studio.lab', os: 'Linux' })] }) }, async (runpane, requests) => {
    for (const name of ['travel-laptop', 'studio.lab']) assert.match((await runpane('workspace', name, 'exec', '--', 'make')).output, /\(this runpane cannot read one of them\).*Nothing was sent/, name);
    assert.deepEqual(requests, []);
    assert.equal((await runpane('workspace', 'ssh-studio', 'exec', '--', 'make')).output, 'ran on the laptop\n[studio-lab (ssh-studio): Linux, bash, exit 0]\n');
  });
});

test('a saved computer never reaches another one that took its Tailscale name', posixOnly, async () => {
  const setup = { tailnet: namesakeTailnet('linux') };
  const computers = ({ laptop, keys }) => ({ computers: [travelLaptop([
    { id: 'tailscale', kind: 'tailscale', source: 'found', baseUrl: 'https://travel-laptop.tail.invalid:8443', token: '', tailnetMachine: 'travel-laptop', tailnetDomain: 'tail.invalid' },
    relayRoute(laptop, keys.laptop),
  ])] });
  // The other one gives its own install id, or none because its Pane is older than those.
  for (const id of ['install-new', null]) await withComputer({ ...setup, peers: { 'travel-laptop.tail.invalid': id }, computers }, async (run) => {
    for (const saved of ['relay-k3x9linked0000aa', 'install-7f3a2c']) assert.match((await run('workspace', saved, 'exec', '--', 'make')).output, ranOnLaptop, `${saved}, ${id}`);
    assert.match((await run('workspace', 'travel-laptop.tail.invalid', 'exec', '--', 'make')).output, ranOnTailnet);
    assert.match((await run('workspace', 'travel-laptop', 'exec', '--', 'make')).output, /matches several machines: .*Nothing was sent/);
  });
  // The computer that was saved: still one entry, reached over Tailscale first.
  await withComputer({ ...setup, peers: { 'travel-laptop.tail.invalid': 'install-7f3a2c' }, computers }, async (run) => {
    assert.match((await run('workspace', 'travel-laptop', 'exec', '--', 'make')).output, ranOnTailnet);
  });
  // A second Pane on that machine, on its own port, beside one with another id.
  const second = (addresses) => { const [saved] = computers(addresses).computers; saved.routes[0].baseUrl = 'https://travel-laptop.tail.invalid:8543'; return { computers: [saved] }; };
  await withComputer({ ...setup, peers: { 'travel-laptop.tail.invalid': 'install-new', 'travel-laptop.tail.invalid:8543': 'install-7f3a2c' }, computers: second }, async (run) => {
    assert.match((await run('workspace', 'install-7f3a2c', 'exec', '--', 'make')).output, ranOnTailnet);
  });
});

test('while Tailscale does not answer, only a name no other computer can have is used', posixOnly, async () => {
  const ranOnNamedLaptop = /^ran on the laptop\n\[travel-laptop \(relay-k3x9linked0000aa\): Linux, bash, exit 0\]\n$/;
  const computers = ({ laptop, keys }) => ({ computers: [travelLaptop([
    { id: 'tailscale', kind: 'tailscale', source: 'found', baseUrl: 'https://travel-laptop.tail.invalid:8443', token: '', tailnetMachine: 'travel-laptop', tailnetDomain: 'tail.invalid' },
    relayRoute(laptop, keys.laptop),
  ])] });
  for (const [tailscale, why] of [['#!/bin/sh\nsleep 5\n', /Tailscale did not answer within 3 seconds/], ['#!/bin/sh\necho starting\n', /Tailscale status could not be read/]]) {
    // Another computer has the saved one's Tailscale name now.
    await withComputer({ tailscale, peers: { 'travel-laptop.tail.invalid': 'install-new' }, computers }, async (run, requests) => {
      for (const args of [['travel-laptop', 'exec', '--', 'make'], ['other.tail.invalid', 'exec', '--', 'make'], ['read', 'C:\\notes.md']]) {
        const { status, output } = await run('workspace', ...args);
        assert.equal(status, 1, output);
        assert.match(output, why);
        assert.match(output, /Nothing was sent/);
      }
      assert.deepEqual(requests, []);
      for (const id of ['relay-k3x9linked0000aa', 'install-7f3a2c', 'k3x9linked0000aa']) assert.match((await run('workspace', id, 'exec', '--', 'make')).output, ranOnNamedLaptop, id);
      assert.match((await run('workspace', 'list')).output, /Computers on your tailnet are missing here: /);
    });
  }
  // A command that only fails, as without Tailscale's service, reaches no tailnet: the bare name works.
  await withComputer({ tailscale: '#!/bin/sh\nexit 1\n', computers }, async (run) => {
    assert.match((await run('workspace', 'travel-laptop', 'exec', '--', 'make')).output, ranOnNamedLaptop);
  });
});

test('a Pane older than computers keeps names working, unless it saved a computer it cannot list', posixOnly, async () => {
  const relayProfile = { id: 'relay', label: 'studio', relay: { computerId: 'studio', fingerprint: 'key' } };
  const sshProfile = { id: 'ssh', label: 'travel-laptop', baseUrl: 'http://127.0.0.1:1' };
  for (const [saved, expected] of [
    [{}, ranOnTailnet],
    [{ profiles: [relayProfile], linkedComputers: [] }, ranOnTailnet],
    [{ profiles: [sshProfile] }, /\(it is too old to say; update Pane here\).*Nothing was sent/],
    [{ profiles: [relayProfile, sshProfile], linkedComputers: [] }, /\(it is too old to say; update Pane here\).*Nothing was sent/],
  ]) {
    await withComputer({ tailnet: namesakeTailnet('linux'), peers: { 'travel-laptop.tail.invalid': 'install-other' }, computers: () => saved }, async (run) => {
      assert.match((await run('workspace', 'travel-laptop', 'exec', '--', 'make')).output, expected, JSON.stringify(saved));
      assert.match((await run('workspace', 'travel-laptop.tail.invalid', 'exec', '--', 'make')).output, ranOnTailnet, JSON.stringify(saved));
    });
  }
});

test('without Tailscale, a name this computer shares points only to the computer runpane can reach', () => {
  const { resolveMachine } = require(path.join(__dirname, '..', 'packages', 'runpane', 'dist', 'workspace.js'));
  const machine = (changes) => ({ dnsName: '', os: 'Linux', online: true, ips: [], self: false, owner: 'you', mine: true, ...changes });
  const machines = [machine({ name: 'box', id: 'this computer', self: true }), machine({ name: 'ssh-box', sharedName: 'box', id: 'ssh-box' })];
  assert.throws(() => resolveMachine('box', machines), { code: 'ERR_WORKSPACE_MACHINE_AMBIGUOUS', next: 'Use the full name of the one you mean: ssh-box.' });
});

test('with Pane closed here, the computers in its config file still count', posixOnly, async () => {
  const setup = { closed: true, tailnet: namesakeTailnet('linux'), peers: { 'travel-laptop.tail.invalid': 'install-other' } };
  await withComputer({ ...setup, computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.laptop)])] }) }, async (run) => {
    assert.match((await run('workspace', 'travel-laptop', 'exec', '--', 'make')).output, /matches several machines: .*Nothing was sent/);
    assert.match((await run('workspace', 'relay-k3x9linked0000aa', 'exec', '--', 'make')).output, ranOnLaptop);
  });
  // Turned off in Pane: listed, and nothing goes there.
  await withComputer({ ...setup, computers: ({ laptop, keys }) => ({ computers: [travelLaptop([{ ...relayRoute(laptop, keys.laptop), token: '' }])] }) }, async (run, requests) => {
    assert.match((await run('workspace', 'relay-k3x9linked0000aa', 'exec', '--', 'make')).output, /relay-k3x9linked0000aa has no saved route/);
    assert.deepEqual(requests, []);
  });
  // Pane keeps the SSH tunnel, so its port may be another program's now: nothing, and no token, goes there.
  await withComputer({ ...setup, computers: ({ laptop }) => ({ computers: [sshTravel(laptop)] }) }, async (run, requests) => {
    assert.match((await run('workspace', 'travel-laptop', 'exec', '--', 'make')).output, /matches several machines: .*Nothing was sent/);
    assert.match((await run('workspace', 'ssh-travel', 'exec', '--', 'make')).output, /keeps the SSH connection to ssh-travel, and it is closed\. Nothing was changed\.\nNext: Open Pane on this computer/);
    assert.deepEqual(requests, []);
  });
  await withComputer({ ...setup, computers: () => ({ profiles: [{ id: 'old', label: 'travel-laptop' }] }) }, async (run) => {
    assert.match((await run('workspace', 'travel-laptop', 'exec', '--', 'make')).output, /did not say which computers are saved in it \(it is closed\).*Nothing was sent/);
  });
});

test('a saved name with dots is one name, and a tunnel\'s address on this computer is none', posixOnly, async () => {
  for (const label of ['travel.example.com', 'me@10.0.0.5']) {
    await withComputer({ computers: ({ laptop }) => ({ computers: [sshTravel(laptop, { label })] }) }, async (run) => {
      assert.match((await run('workspace', label, 'exec', '--', 'make')).output, /^ran on the laptop\n/, label);
      for (const other of [label.split('.')[0], 'localhost']) assert.match((await run('workspace', other, 'exec', '--', 'make')).output, /is called .*Nothing was sent/, other);
    });
  }
});

test('two saved computers on one tailnet machine each answer to their own id, and follow-ups use it', posixOnly, async () => {
  const onTailnet = (id, baseUrl) => ({ ...sshTravel(baseUrl, { id, os: 'Linux' }), routes: [{
    id: 'tailscale', kind: 'tailscale', source: 'manual', baseUrl, token: 'link-token', tailnetMachine: 'travel-laptop', tailnetDomain: 'tail.invalid',
  }] });
  await withComputer({ tailnet: namesakeTailnet('linux'), computers: ({ laptop, silent }) => ({ computers: [onTailnet('first', laptop), onTailnet('second', silent)] }) }, async (run) => {
    assert.match((await run('workspace', 'travel-laptop', 'exec', '--', 'make')).output, /matches several machines: first \(called travel-laptop, .*second \(called travel-laptop, /);
    assert.equal((await run('workspace', 'first', 'exec', '--', 'make')).output, 'ran on the laptop\n[first: Linux, bash, exit 0]\n');
  });
});

test('naming one computer asks no other who it is', posixOnly, async () => {
  const setup = { tailnet: namesakeTailnet('linux'), peers: { 'parsas-macbook-pro.tail.invalid': 'install-here', 'travel-laptop.tail.invalid': 'install-other' } };
  await withComputer({ ...setup, computers: ({ laptop }) => ({ computers: [sshTravel(laptop, { os: 'Linux' })] }) }, async (run, requests) => {
    assert.match((await run('workspace', 'parsas-macbook-pro', 'exec', '--', 'make')).output, /^ran on the tailnet machine\n/);
    assert.deepEqual(requests, []);
  });
});

test('from WSL, Tailscale\'s own machine is the Windows computer, which is another one', { skip: process.platform === 'win32' && 'WSL runs Linux' }, () => {
  const { runsHere } = require(path.join(__dirname, '..', 'packages', 'runpane', 'dist', 'workspace.js'));
  assert.equal(runsHere({ self: true, os: 'Windows' }), false);
  assert.equal(runsHere({ self: true, os: process.platform === 'darwin' ? 'macOS' : 'Linux' }), true);
});

test('when Pane does not say which computers are saved, only a full Tailscale name is certain', posixOnly, async () => {
  const failure = { error: { code: 'ERR_DATABASE', message: 'the database is busy' } };
  await withComputer({ tailnet: namesakeTailnet('linux'), peers: { 'travel-laptop.tail.invalid': 'install-other' }, computers: () => ({ failure }) }, async (run) => {
    const byName = await run('workspace', 'travel-laptop', 'exec', '--', 'make');
    assert.equal(byName.status, 1, byName.output);
    assert.match(byName.output, /did not say which computers are saved in it \(the database is busy\).*Nothing was sent/);
    assert.match((await run('workspace', 'travel-laptop.tail.invalid', 'exec', '--', 'make')).output, ranOnTailnet);
    // A path from another system could be on a saved computer too.
    assert.match((await run('workspace', 'read', 'C:\\notes.md')).output, /did not say which computers are saved in it .*Nothing was sent/);
    assert.match((await run('workspace', 'list')).output, /Computers saved in Pane are missing here/);
  });
});

test('a saved computer gets no route to a teammate\'s machine of the same name', posixOnly, async () => {
  const tailnet = {
    BackendState: 'Running',
    CertDomains: ['parsas-macbook-pro.tail.invalid'],
    Self: peer('parsas-macbook-pro', 'macOS', true, '100.64.0.1'),
    Peer: { a: peer('travel-laptop', 'linux', true, '100.64.0.2', teammate) },
    User: { [owner]: { LoginName: 'parsa@github' }, [teammate]: { LoginName: 'tbrownio@github' } },
  };
  await withComputer({ tailnet, computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.laptop)])] }) }, async (run) => {
    const list = await run('workspace', 'list', '--json');
    assert.equal(list.status, 0, list.output);
    const linked = JSON.parse(list.output).machines.find((machine) => machine.mine);
    assert.deepEqual(linked.routes.map(({ kind }) => kind), ['relay']);
    const read = await run('workspace', 'relay-k3x9linked0000aa', 'read', '~/notes.md');
    assert.equal(read.output, 'from the laptop\n');
    // The name alone fits both, so it goes to neither.
    const byName = await run('workspace', 'travel-laptop', 'read', '~/notes.md');
    assert.equal(byName.status, 1);
    assert.match(byName.output, /"travel-laptop" matches several machines/);
  });
});

test('workspace list shows a saved computer without its route tokens', posixOnly, async () => {
  await withComputer({ computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.laptop)])] }) }, async (run) => {
    for (const args of [['workspace', 'list', '--json'], ['workspace', 'list']]) {
      const list = await run(...args);
      assert.equal(list.status, 0, list.output);
      assert.match(list.output, /travel-laptop/, list.output);
      assert.doesNotMatch(list.output, /link-token/, list.output);
    }
    assert.match((await run('workspace', 'list')).output, /^travel-laptop \(Linux, online\) \[Pane relay\]: joined through Pane relay, shell \/bin\/bash$/m);
  });
});

// ---------------------------------------------------------------- a read-only computer

const readRoute = (baseUrl, fingerprint) => ({ ...relayRoute(baseUrl, fingerprint), token: 'pane_read_token' });

test('list marks a computer whose every saved route is read-only, and learns its OS', posixOnly, async () => {
  await withComputer({ computers: ({ laptop, keys }) => ({ computers: [{ ...travelLaptop([readRoute(laptop, keys.laptop)]), os: undefined }] }) }, async (run) => {
    const list = await run('workspace', 'list');
    assert.match(list.output, /^travel-laptop \(macOS, online, read only\) \[Pane relay\]: joined through Pane relay$/m);
    const [machine] = JSON.parse((await run('workspace', 'list', '--json')).output).machines;
    assert.equal(machine.access, 'read');
    assert.equal(machine.joined, true);
    assert.equal(machine.info, undefined);
    assert.equal(machine.error, undefined);
    assert.deepEqual(machine.routes.map(({ kind, access, answered }) => ({ kind, access, answered })), [{ kind: 'relay', access: 'read', answered: true }]);
  });
  // As `relay:linked-computers` lists it.
  const linkedComputers = ({ laptop, keys }) => ({
    linkedComputers: [{ id: 'k3x9linked0000aa', name: 'Travel Laptop', address: laptop, token: 'pane_read_token', fingerprint: keys.laptop, access: 'read' }],
  });
  await withComputer({ computers: linkedComputers }, async (run) => {
    assert.match((await run('workspace', 'list')).output, /^travel-laptop \(macOS, online, read only\)/m);
  });
});

test('a full-access route goes before read-only ones, and the computer is not read only', posixOnly, async () => {
  const computers = ({ laptop, keys }) => ({ computers: [travelLaptop([
    readRoute(laptop, keys.laptop),
    { id: `tailscale:${laptop}`, kind: 'tailscale', source: 'manual', baseUrl: laptop, token: 'tailscale-password' },
  ])] });
  await withComputer({ computers }, async (run, requests) => {
    assert.equal((await run('workspace', 'travel-laptop', 'read', '~/notes.md')).output, 'from the laptop\n');
    assert.deepEqual(requests.map((request) => request.authorization), ['Bearer tailscale-password']);
    assert.doesNotMatch((await run('workspace', 'list')).output, /read only/);
  });
});

test('a read-only computer answers looking, agents status included', posixOnly, async () => {
  await withComputer({ computers: ({ laptop, keys }) => ({ computers: [travelLaptop([readRoute(laptop, keys.laptop)])] }) }, async (run) => {
    const sessions = await run('workspace', 'travel-laptop', 'sessions', 'list', '--json');
    assert.deepEqual(JSON.parse(sessions.output), { ok: true, sessions: [] });
    const status = await run('workspace', 'travel-laptop', 'agents', 'status', '--panel', 'panel-1', '--json');
    assert.equal(status.status, 0, status.output);
    const answer = JSON.parse(status.output);
    assert.equal(answer.status, 'working');
    assert.equal(answer.screen, 'Compiling');
    assert.equal(answer.link, undefined, 'a pane:// link would open on this machine');
  });
});

test('follow-ups from another computer name it as it was named', posixOnly, async () => {
  await withComputer({ computers: ({ laptop, keys }) => ({ computers: [travelLaptop([readRoute(laptop, keys.laptop)])] }) }, async (run) => {
    const screen = JSON.parse((await run('workspace', 'k3x9linked0000aa', 'panels', 'screen', '--panel', 'panel-1', '--json')).output);
    assert.equal(screen.nextCommand, 'runpane workspace k3x9linked0000aa panels output --panel panel-1 --json');
    const message = JSON.parse((await run('workspace', 'travel-laptop', 'panels', 'last-message', '--panel', 'panel-1', '--json')).output);
    assert.equal(message.message, 'No reply yet. Use `runpane workspace travel-laptop panels screen --panel panel-1`.');
    const none = await run('workspace', 'travel-laptop', 'agents', 'status', '--pane', 'pane-1');
    assert.match(none.output, /Start an agent in it with `runpane workspace travel-laptop agents start --pane pane-1/);
  });
});

test('a read-only computer\'s refusal keeps its code and next step, and no other route is tried', posixOnly, async () => {
  const computers = ({ laptop, keys }) => ({ computers: [travelLaptop([readRoute(laptop, keys.laptop), { ...readRoute(laptop, keys.laptop), id: 'second' }])] });
  await withComputer({ computers }, async (run, requests) => {
    for (const args of [
      ['workspace', 'travel-laptop', 'exec', '--json', '--', 'ls'],
      ['workspace', 'travel-laptop', 'panes', 'create', '--repo', 'active', '--name', 'fix', '--agent', 'claude', '--yes', '--json'],
      ['ask', '--machine', 'travel-laptop', '--agent', 'claude', '--prompt', 'hi', '--json'],
    ]) {
      requests.length = 0;
      const refused = await run(...args);
      assert.equal(refused.status, 1, refused.output);
      const { error } = JSON.parse(refused.output.slice(0, refused.output.indexOf('\n}\n') + 2));
      assert.equal(error.code, 'ERR_READ_ONLY_ACCESS', refused.output);
      assert.match(error.message, /^travel-laptop: This device is paired Read only/);
      assert.equal(error.next, 'Ask the computer\'s owner for full access.');
      assert.equal(requests.length, 1, args.join(' '));
    }
    const text = await run('workspace', 'travel-laptop', 'exec', '--', 'ls');
    assert.match(text.output, /Next: Ask the computer's owner for full access\./);
  });
});

test('a worker on another computer is started there and named here, then messaged by name alone', posixOnly, async () => {
  const at = { here: [], there: [] };
  const workers = [{ name: 'search-page', state: 'idle', since: null, machine: 'Travel Laptop', paneId: 'pane-9', panelId: 'tab-9' }];
  const here = (channel, [request]) => {
    if (!channel.startsWith('runpane:sessions:')) return undefined;
    at.here.push([channel, request]);
    if (channel === 'runpane:sessions:workers') return { ok: true, session: { id: 's-1', name: 'Shop' }, workers, problems: [] };
    if (channel === 'runpane:sessions:name-worker') return { ok: true, name: request.name, ...(request.panelId ? at.lost : undefined) };
    return { ok: true, machine: { id: 'relay-k3x9linked0000aa', label: 'Travel Laptop' } };
  };
  const there = (channel, [request]) => {
    if (!channel.startsWith('runpane:workers:')) return undefined;
    at.there.push([channel, request]);
    return channel === 'runpane:workers:start'
      ? { ok: true, name: 'search-page', paneId: 'pane-9', panelId: 'tab-9', branch: 'search', warnings: [] }
      : { ok: true, delivered: true, restarted: false };
  };
  await withComputer({ computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.laptop)])] }), here, there }, async (run) => {
    const start = ['workspace', 'travel-laptop', 'start', 'search-page', '--agent', 'claude', '--repo', 'shop', '--branch', 'search', '--brief', cli, '--session', 's-1', '--json'];
    const started = await run(...start);
    assert.equal(started.status, 0, started.output);
    assert.equal(JSON.parse(started.output).machine, 'Travel Laptop');
    assert.equal(at.there[0][1].associateSession, undefined);
    assert.deepEqual(at.here.map(([channel]) => channel), ['runpane:sessions:name-worker', 'runpane:sessions:associate-remote', 'runpane:sessions:name-worker']);
    assert.equal(at.here[1][1].paneId, 'pane-9');
    assert.deepEqual(at.here[2][1], { sessionId: 's-1', name: 'search-page', panelId: 'tab-9' });

    const sent = await run('send', 'search-page', 'Sort by date.', '--session', 's-1', '--json');
    assert.equal(sent.status, 0, sent.output);
    assert.equal(JSON.parse(sent.output).machine, 'Travel Laptop');
    assert.deepEqual(at.there[1], ['runpane:workers:send', { panelId: 'tab-9', input: 'Sort by date.', expectReply: false }]);

    at.lost = { name: 'search-page-2', problem: { code: 'ERR_WORKER_NAME_TAKEN', message: 'It is running as search-page-2.', next: 'Send it work.' } };
    const lost = await run(...start);
    assert.equal(lost.status, 1, lost.output);
    assert.match(lost.output, /"name": "search-page-2"/);
    assert.match(lost.output, /ERR_WORKER_NAME_TAKEN/);
  });
});

test('a tab asks its own Pane which projects its group keeps it to, and sends that with each new Pane or tab on another computer', posixOnly, async () => {
  const limit = { group: 'Client', projects: [{ key: 'github.com/acme/shop', name: 'shop' }], panes: ['pane-1'] };
  const asked = [];
  const sent = [];
  let older = false;
  const here = (channel, [request]) => {
    if (channel === 'runpane:sessions:name-worker') return { ok: true, name: request.name };
    if (channel !== 'runpane:sessions:project-limit') return undefined;
    asked.push(request);
    return older ? UNKNOWN_CHANNEL : { ok: true, limit };
  };
  const there = (channel, [request]) => {
    if (!['runpane:panes:create', 'runpane:panes:adopt', 'runpane:panels:create', 'runpane:workers:start'].includes(channel)) return undefined;
    sent.push([channel, request.projectLimit]);
    return { ok: true, name: 'fix', paneId: 'pane-9', panelId: 'tab-9', branch: 'fix', warnings: [], repo: { id: 7, name: 'shop', path: '/shop' }, items: [] };
  };
  const ways = {
    'runpane:panes:create': ['panes', 'create', '--repo', 'shop', '--name', 'fix', '--agent', 'claude', '--yes', '--json'],
    'runpane:panes:adopt': ['panes', 'adopt', '--repo', 'shop', '--path', '/shop-fix', '--name', 'fix', '--agent', 'claude', '--yes', '--json'],
    'runpane:panels:create': ['panels', 'create', '--pane', 'pane-9', '--agent', 'claude', '--yes', '--json'],
    'runpane:workers:start': ['start', 'fix', '--agent', 'claude', '--repo', 'shop', '--branch', 'fix', '--brief', cli, '--session', 's-1', '--json'],
  };
  const tab = { PANE_SESSION_ID: 'pane-1', PANE_PANEL_ID: 'tab-1', PANE_ORCHESTRATION_SESSION_ID: 's-1' };
  await withComputer({ computers: ({ laptop, keys }) => ({ computers: [travelLaptop([relayRoute(laptop, keys.laptop)])] }), here, there }, async (run, requests, { runFrom }) => {
    for (const [channel, args] of Object.entries(ways)) {
      sent.length = 0;
      const { output } = await runFrom(tab, 'workspace', 'travel-laptop', ...args);
      assert.deepEqual(sent, [[channel, limit]], output);
    }
    assert.deepEqual(asked, Array(4).fill({ sessionId: 's-1' }));

    // A shell outside Pane has no group, and a Pane from before group permissions knows of none.
    sent.length = 0;
    await run('workspace', 'travel-laptop', ...ways['runpane:panes:create']);
    assert.equal(asked.length, 4);
    older = true;
    await runFrom(tab, 'workspace', 'travel-laptop', ...ways['runpane:panes:create']);
    assert.equal(asked.length, 5);
    assert.deepEqual(sent, Array(2).fill(['runpane:panes:create', undefined]));
  });
});

// ---------------------------------------------------------------- runpane link

const LINK = 'https://runpane.net/pair#s=secret&c=k7xq2m4n8p3r5t6v&n=parsa-devbox';

/** This computer's Pane answering a link's preview and redemption. */
async function withLinkPane(preview, check, redeem) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-link-'));
  const pane = await fakeLocalPane(home, (channel) => (channel === 'relay:link-preview'
    ? { expiresAt: '2026-11-15T10:00:00.000Z', ...preview }
    : redeem ?? (preview.access ? { linked: ['parsa-devbox', 'build-box'], access: preview.access } : { linked: ['parsa-devbox', 'build-box'] })));
  const run = (...args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, 'link', ...args, '--pane-dir', home], { env: { ...process.env, RUNPANE_TELEMETRY_DISABLED: '1' } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdin.end();
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  try {
    await check(run, pane.requests, home);
  } finally {
    await pane.close();
  }
}

const joinsGroups = { maker: 'parsa-devbox', makerGroup: ['parsa-devbox', 'build-box'], here: ['studio-mac'], needsConfirm: true };

test('runpane link on a computer with nothing linked asks too, naming who could run agents here', posixOnly, async () => {
  await withLinkPane({ maker: 'parsa-devbox', makerGroup: ['parsa-devbox', 'build-box'], here: [], needsConfirm: true }, async (run, requests) => {
    const refused = await run(LINK, '--json');
    assert.equal(refused.status, 1);
    assert.match(JSON.parse(refused.stdout).error.message, /lets parsa-devbox's computers \(parsa-devbox and build-box\) run agents on this computer/);
    requests.length = 0;
    const linked = await run(LINK, '--yes');
    assert.equal(linked.status, 0, linked.stderr);
    assert.equal(linked.stdout, 'Linked with parsa-devbox and build-box. List them with: runpane workspace list\n');
    assert.deepEqual(requests.map(({ channel }) => channel), ['relay:link-preview', 'relay:redeem-link']);
    assert.deepEqual(requests[1].args, [{ link: LINK, access: 'full' }]);
  });
});

test('runpane link joining two groups needs --yes without a terminal, and spends nothing until then', posixOnly, async () => {
  await withLinkPane(joinsGroups, async (run, requests) => {
    const refused = await run(LINK, '--json');
    assert.equal(refused.status, 1);
    const { error } = JSON.parse(refused.stdout);
    assert.equal(error.code, 'ERR_LINK_NEEDS_CONFIRM');
    assert.match(error.message, /joins your computers \(studio-mac\) with parsa-devbox's \(parsa-devbox and build-box\)/);
    assert.match(error.next, /--yes/);
    assert.deepEqual(requests.map(({ channel }) => channel), ['relay:link-preview']);

    const confirmed = await run(LINK, '--yes', '--json');
    assert.equal(confirmed.status, 0, confirmed.stderr);
    assert.deepEqual(JSON.parse(confirmed.stdout), { ok: true, maker: 'parsa-devbox', linked: ['parsa-devbox', 'build-box'] });
    assert.deepEqual(requests.slice(1).map(({ channel }) => channel), ['relay:link-preview', 'relay:redeem-link']);
  });
});

test('runpane link asks on a terminal, naming both sides, and links only on yes', posixOnly, async () => {
  const { PassThrough } = require('node:stream');
  const { runLink } = require(path.join(__dirname, '..', 'packages', 'runpane', 'dist', 'pairingLink.js'));
  const { parseRunpaneArgs } = require(path.join(__dirname, '..', 'packages', 'runpane', 'dist', 'commands.js'));
  await withLinkPane(joinsGroups, async (run, requests, home) => {
    const terminal = (answer) => {
      const input = Object.assign(new PassThrough(), { isTTY: true });
      const output = Object.assign(new PassThrough(), { isTTY: true });
      let shown = '';
      output.on('data', (chunk) => { shown += chunk; });
      input.end(`${answer}\n`);
      return { input, output, shown: () => shown };
    };
    const no = terminal('n');
    await assert.rejects(runLink(parseRunpaneArgs(['link', LINK, '--pane-dir', home]), no), { code: 'ERR_LINK_CANCELLED' });
    assert.match(no.shown(), /joins your computers \(studio-mac\) with parsa-devbox's \(parsa-devbox and build-box\)[^]*Link with parsa-devbox\? \[y\/N\]/);
    assert.deepEqual(requests.map(({ channel }) => channel), ['relay:link-preview']);

    const yes = terminal('y');
    assert.equal(await runLink(parseRunpaneArgs(['link', LINK, '--pane-dir', home]), yes), 0);
    assert.match(yes.shown(), /Linked with parsa-devbox and build-box\./);
    assert.deepEqual(requests.slice(1).map(({ channel }) => channel), ['relay:link-preview', 'relay:redeem-link']);
  });
});

const readOnlyLink = { maker: 'parsa-devbox', makerGroup: ['parsa-devbox', 'build-box'], here: [], needsConfirm: true, access: 'read' };

test('runpane link says Read only and what it means, before and after a read-only link', posixOnly, async () => {
  const meaning = /Read only: this computer sees the Sessions, agents, transcripts and terminal output of parsa-devbox and build-box, .* They can't reach this computer\./;
  await withLinkPane(readOnlyLink, async (run, requests) => {
    const { error } = JSON.parse((await run(LINK, '--json')).stdout);
    assert.equal(error.code, 'ERR_LINK_NEEDS_CONFIRM');
    assert.match(error.message, meaning);
    assert.doesNotMatch(error.message, /run agents on this computer/);
    assert.match((await run(LINK, '--yes')).stdout, meaning);
    assert.deepEqual(requests[requests.length - 1].args, [{ link: LINK, access: 'read' }]);
    assert.deepEqual(JSON.parse((await run(LINK, '--yes', '--json')).stdout), { ok: true, maker: 'parsa-devbox', linked: ['parsa-devbox', 'build-box'], access: 'read' });
  });
});

test('the Python runpane link refuses and links the same way', posixOnly, async () => {
  const runPython = (home, ...args) => new Promise((resolve) => {
    const child = spawn(process.env.PYTHON || 'python3', ['-m', 'runpane', 'link', LINK, ...args, '--pane-dir', home], {
      env: { ...process.env, PYTHONPATH: path.join(__dirname, '..', 'packages', 'runpane-py', 'src'), PYTHONDONTWRITEBYTECODE: '1', RUNPANE_TELEMETRY_DISABLED: '1' },
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stdin.end();
    child.on('close', (status) => resolve({ status, stdout }));
  });
  const changed = { error: { code: 'ERR_LINK_LEVEL_CHANGED', message: 'parsa-devbox answered with another access level than the link showed, so nothing was linked.', next: 'Ask for a new link.' } };
  for (const [preview, redeem] of [[joinsGroups], [readOnlyLink], [joinsGroups, changed]]) await withLinkPane(preview, async (run, requests, home) => {
    for (const args of [['--json'], ['--yes', '--json']]) {
      const [npm, python] = [await run(LINK, ...args), await runPython(home, ...args)];
      assert.deepEqual({ status: python.status, output: JSON.parse(python.stdout) }, { status: npm.status, output: JSON.parse(npm.stdout) }, args.join(' '));
      if (redeem && args.includes('--yes')) assert.deepEqual(JSON.parse(npm.stdout).error, changed.error);
    }
    assert.equal(requests.at(-1).args[0].access, preview.access ?? 'full');
  }, redeem);
});

// An isolated test Pane (tests/isolatedPane.ts) sets PANE_DISABLE_TAILSCALE=1: neither CLI may run
// Tailscale there, or it would list and reach the person's real machines (D-288).
test('with PANE_DISABLE_TAILSCALE=1 neither CLI runs Tailscale, so no machine is found', posixOnly, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-no-tailscale-'));
  const ran = path.join(home, 'tailscale-ran');
  fs.writeFileSync(path.join(home, 'tailscale'), `#!/bin/sh\ntouch '${ran}'\ncat <<'EOF'\n${JSON.stringify(status)}\nEOF\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${home}${path.delimiter}${process.env.PATH}`, PANE_DIR: home, RUNPANE_TELEMETRY_DISABLED: '1', PANE_DISABLE_TAILSCALE: '1' };

  const npm = spawnSync(process.execPath, [cli, 'workspace', 'parsa-devbox', 'read', '/x'], { cwd: home, encoding: 'utf8', timeout: 20_000, env });
  const npmOutput = `${npm.stdout}${npm.stderr}`;
  // It reached discovery and found no Tailscale, not a spawn failure or a timeout before it (#1767 review F-16).
  assert.equal(npm.error, undefined, `the npm CLI did not run: ${npm.error}`);
  assert.equal(npm.status, 1, npmOutput);
  assert.match(npmOutput, /needs Tailscale or a computer saved in Pane, and this machine has neither: Tailscale is not installed\./, npmOutput);
  assert.doesNotMatch(npmOutput, /Could not reach Pane on parsa-devbox/, npmOutput);
  assert.equal(fs.existsSync(ran), false, `the npm CLI ran tailscale: ${npmOutput}`);

  const python = process.env.PYTHON || 'python3';
  const py = spawnSync(python, ['-c', 'import json\nfrom runpane.workspaces import read_tailnet\nprint(json.dumps(read_tailnet()))'], {
    cwd: home, encoding: 'utf8', timeout: 20_000,
    env: { ...env, PYTHONPATH: path.join(__dirname, '..', 'packages', 'runpane-py', 'src'), PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(py.status, 0, py.stderr);
  assert.deepEqual(JSON.parse(py.stdout), { ok: false, reason: 'Tailscale is not installed', fix: 'Install Tailscale from https://tailscale.com/download and sign in.' });
  assert.equal(fs.existsSync(ran), false, 'the Python CLI ran tailscale');
});
