import { spawn, type ChildProcess } from 'child_process';
import { buildSync } from 'esbuild';
import { once } from 'events';
import fs from 'fs/promises';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configuredAgent } from '../../../shared/agents';
import { readProcessTable } from '../utils/processTree';
import { createListeningPortMonitor } from './listeningPorts';
import { parsePortRanges, type PortProbeSettings } from '../../../shared/types/portProbes';

const HTTP_SERVER = `require('http').createServer((_, res) => res.end('ok')).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`;
// Accepts connections and never answers, like a database waiting for its own protocol.
const SILENT_TCP_SERVER = `require('net').createServer(() => {}).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`;
// Accepts one connection and stops listening, like `nc -l`.
const ONE_SHOT_SERVER = `const server = require('net').createServer(socket => { socket.destroy(); server.close(); }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`;
// Starts an HTTP answer and sends one more header byte every 100 ms without finishing it.
const TRICKLING_SERVER = `require('net').createServer(socket => { socket.write('HTTP/1.1 200 OK\\r\\nX-Slow: '); setInterval(() => socket.write('a'), 100).unref(); socket.on('error', () => {}); }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`;
const NOT_PANE = 2_147_483_000;

const children: ChildProcess[] = [];
const servers: net.Server[] = [];
const grandchildren: number[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))));
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const pid of grandchildren.splice(0)) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
});

async function startListener(source: string, stdin: 'ignore' | 'pipe' = 'ignore', executable = process.execPath, argv0?: string): Promise<{ child: ChildProcess; port: number }> {
  const child = spawn(executable, ['-e', source], { stdio: [stdin, 'pipe', 'inherit'], argv0 });
  children.push(child);
  const port = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.stdout?.once('data', (chunk: Buffer) => resolve(Number.parseInt(chunk.toString(), 10)));
  });
  return { child, port };
}

/**
 * `nc -l`, or on Windows, which ships no nc, node copied to ncat.exe: there
 * netstat names no program and the process table supplies the name.
 */
async function startOneShotListener(): Promise<{ child: ChildProcess; port: number; name: string }> {
  if (process.platform === 'win32') {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-ports-'));
    const ncat = path.join(dir, 'ncat.exe');
    await fs.copyFile(process.execPath, ncat);
    const listener = await startListener(ONE_SHOT_SERVER, 'ignore', ncat);
    listener.child.once('exit', () => void fs.rm(dir, { recursive: true, force: true }));
    return { ...listener, name: 'ncat' };
  }
  const port = await freePort();
  const child = spawn('nc', ['-l', String(port)], { stdio: 'ignore' });
  children.push(child);
  return { child, port, name: 'nc' };
}

/**
 * Another Pane process on this machine whose remote desktop tunnels `hostPort`. Resolves to the
 * port its tunnel listens on, and `stop`, which lets it exit and remove its registry file.
 */
async function startTunnellingPane(hostPort: number): Promise<{ tunnelPort: number; stop(): Promise<void> }> {
  const [bundle] = buildSync({
    entryPoints: [path.join(__dirname, '../daemon/client/portTunnel.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  }).outputFiles;
  // Too long for `node -e` on Linux and Windows, so it runs from a file.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-tunnel-'));
  const script = path.join(dir, 'tunnel.js');
  await fs.writeFile(script, `${bundle.text}
module.exports.createPortTunnel(() => { throw new Error('unused'); }).sync([${hostPort}])
  .then(ports => console.log(ports.get(${hostPort})));
process.stdin.once('end', () => process.exit()).resume();`);
  const { child, port } = await startListener(`require(${JSON.stringify(script)})`, 'pipe');
  child.once('exit', () => void fs.rm(dir, { recursive: true, force: true }));
  return {
    tunnelPort: port,
    async stop() {
      child.stdin?.end();
      await exited(child);
    },
  };
}

/**
 * A loopback server in this process on an ephemeral port that counts every connection it
 * accepts, like a one-shot OAuth callback. `web` answers HTTP; otherwise it closes at once.
 */
async function startCountingServer(web: boolean): Promise<{ port: number; connections(): number }> {
  let connections = 0;
  const server = web
    ? http.createServer((_, res) => res.end('ok'))
    : net.createServer(socket => socket.destroy());
  server.on('connection', () => { connections++; });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  // SAFETY: a TCP server listening on a port reports an AddressInfo.
  const { port } = server.address() as net.AddressInfo;
  return { port, connections: () => connections };
}

async function freePort(): Promise<number> {
  const server = net.createServer().listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  // SAFETY: a TCP server listening on a port reports an AddressInfo.
  const { port } = server.address() as net.AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => child.once('exit', resolve));
}

// Each read runs lsof, ss or PowerShell, which takes seconds on a busy CI runner.
describe('listening port monitor', { timeout: 30_000 }, () => {
  it('lists a web server started from a Pane terminal under that Pane, and drops it once it stops', async () => {
    // The terminal's shell starts the server, as a user typing `npm run dev` would.
    const { child: shell, port } = await startListener(`require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(HTTP_SERVER)}], { stdio: 'inherit' });`);
    const monitor = createListeningPortMonitor({
      // Pane is an ancestor too; the nearer terminal decides.
      panePid: process.pid,
      terminalPanes: () => [{ pid: shell.pid ?? -1, sessionId: 'session-1', paneName: 'quick wins' }],
    });

    const listed = (await monitor.refresh()).ports.find(entry => entry.port === port);
    if (listed?.pid) grandchildren.push(listed.pid);
    expect(listed).toMatchObject({
      port,
      process: 'node',
      group: 'pane-terminal',
      kind: 'web',
      sessionId: 'session-1',
      paneName: 'quick wins',
    });
    expect(listed?.pid).not.toBe(shell.pid);

    process.kill(listed?.pid ?? -1, 'SIGKILL');
    await exited(shell);
    expect((await monitor.refresh()).ports.some(entry => entry.port === port)).toBe(false);
  });

  it('relabels a slow server as web once it answers in time', async () => {
    // Holds every answer until told to go, like a dev server compiling its first page.
    const { child, port } = await startListener(`let ready = false; const waiting = []; process.stdin.once('data', () => { ready = true; waiting.splice(0).forEach(res => res.end('ok')); }); require('http').createServer((_, res) => ready ? res.end('ok') : waiting.push(res)).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`, 'pipe');
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });

    expect((await monitor.refresh('all')).ports.find(entry => entry.port === port)?.kind).toBe('tcp');
    child.stdin?.write('go\n');
    expect((await monitor.refresh('all')).ports.find(entry => entry.port === port)?.kind).toBe('web');
  });

  it('shows a renamed Pane under its new name', async () => {
    const { child, port } = await startListener(HTTP_SERVER);
    let paneName = 'quick wins';
    const monitor = createListeningPortMonitor({
      panePid: NOT_PANE,
      terminalPanes: () => [{ pid: child.pid ?? -1, sessionId: 'session-1', paneName }],
    });
    await monitor.refresh();

    paneName = 'docs pass';
    expect((await monitor.refresh()).ports.find(entry => entry.port === port)?.paneName).toBe('docs pass');
  });

  it('labels a port that does not answer HTTP as tcp, under Other apps', async () => {
    const { port } = await startListener(SILENT_TCP_SERVER);
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });

    const listed = (await monitor.refresh('all')).ports.find(entry => entry.port === port);
    expect(listed).toMatchObject({ port, group: 'other', kind: 'tcp', process: 'node' });
  });

  // Node 24 and later rename their main thread MainThread; writing /proc/self/comm does the same on any Node.
  it.runIf(process.platform === 'linux')('on Linux, lists a server whose thread was renamed under the program it started as', async () => {
    const { port } = await startListener(`require('fs').writeFileSync('/proc/self/comm', 'MainThread'); ${HTTP_SERVER}`);
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });

    expect((await monitor.refresh()).ports.find(entry => entry.port === port)?.process).toBe('node');
  });

  it.runIf(process.platform === 'linux')('on Linux, lists a server that set a title containing / under its thread name', async () => {
    // pm2's shape. Linux cuts a thread name to 15 characters.
    const { port } = await startListener(`process.title = 'node /app/server.js'; ${HTTP_SERVER}`);
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });

    expect((await monitor.refresh()).ports.find(entry => entry.port === port)?.process).toBe('node /app/serve');
  });

  it.runIf(process.platform === 'linux')('on Linux, cuts a long program name to 64 characters', async () => {
    const { port } = await startListener(`require('fs').writeFileSync('/proc/self/comm', 'MainThread'); ${HTTP_SERVER}`, 'ignore', process.execPath, 'a'.repeat(1_000));
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });

    expect((await monitor.refresh()).ports.find(entry => entry.port === port)?.process).toBe('a'.repeat(64));
  });

  it('lists a one-shot listener like nc as tcp without connecting to it', async () => {
    const { child, port, name } = await startOneShotListener();
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });

    let listed;
    for (let attempt = 0; attempt < 20 && !listed; attempt++) {
      listed = (await monitor.refresh('all')).ports.find(entry => entry.port === port);
      if (!listed) await new Promise(resolve => setTimeout(resolve, 100));
    }
    expect(listed).toMatchObject({ port, kind: 'tcp', process: name });
    // The listener exits after its first connection, so a probe would end it.
    expect(child.exitCode).toBeNull();
    expect((await monitor.refresh('all')).ports.some(entry => entry.port === port)).toBe(true);
  });

  it('lists a CLI agent process own listeners as tcp without probing them, while still probing web servers it spawns', async () => {
    const agentName = configuredAgent('agy').executables[0];
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-agent-ports-'));
    const agentBin = path.join(dir, process.platform === 'win32' ? `${agentName}.exe` : agentName);
    await fs.copyFile(process.execPath, agentBin);
    if (process.platform !== 'win32') await fs.chmod(agentBin, 0o755);

    const agentScript = `
      const http = require('http');
      const net = require('net');
      const { spawn } = require('child_process');
      let tlsProbed = false;
      const tlsServer = net.createServer(socket => { tlsProbed = true; socket.destroy(); });
      const rpcHttpServer = http.createServer((_, res) => res.end('internal-rpc'));
      const devChild = spawn(${JSON.stringify(process.execPath)}, ['-e', ${JSON.stringify(HTTP_SERVER)}], { stdio: ['ignore', 'pipe', 'inherit'] });
      devChild.stdout.once('data', chunk => {
        const devPort = Number.parseInt(chunk.toString(), 10);
        tlsServer.listen(0, '127.0.0.1', () => {
          rpcHttpServer.listen(0, '127.0.0.1', () => {
            console.log(JSON.stringify({
              tlsPort: tlsServer.address().port,
              rpcHttpPort: rpcHttpServer.address().port,
              devPort,
              devPid: devChild.pid,
            }));
          });
        });
      });
      process.stdin.once('data', () => {
        console.log(JSON.stringify({ tlsProbed }));
      });
    `;

    const child = spawn(agentBin, ['-e', agentScript], { stdio: ['pipe', 'pipe', 'inherit'] });
    children.push(child);
    child.once('exit', () => void fs.rm(dir, { recursive: true, force: true }));

    const started = await new Promise<{ tlsPort: number; rpcHttpPort: number; devPort: number; devPid: number }>((resolve, reject) => {
      child.once('error', reject);
      child.stdout?.once('data', (chunk: Buffer) => resolve(JSON.parse(chunk.toString())));
    });
    grandchildren.push(started.devPid);

    const monitor = createListeningPortMonitor({
      panePid: process.pid,
      terminalPanes: () => [{ pid: child.pid ?? -1, sessionId: 'session-1', paneName: 'agy-pane' }],
    });

    const snapshot = await monitor.refresh();
    const probeReport = await new Promise<{ tlsProbed: boolean }>((resolve, reject) => {
      child.once('error', reject);
      child.stdout?.once('data', (chunk: Buffer) => resolve(JSON.parse(chunk.toString())));
      child.stdin?.write('check\n');
    });

    expect(probeReport.tlsProbed).toBe(false);
    expect(snapshot.ports.find(entry => entry.port === started.tlsPort)).toMatchObject({
      port: started.tlsPort,
      process: agentName,
      group: 'pane-terminal',
      kind: 'tcp',
      sessionId: 'session-1',
      paneName: 'agy-pane',
    });
    expect(snapshot.ports.find(entry => entry.port === started.rpcHttpPort)).toMatchObject({
      port: started.rpcHttpPort,
      process: agentName,
      group: 'pane-terminal',
      kind: 'tcp',
      sessionId: 'session-1',
      paneName: 'agy-pane',
    });
    expect(snapshot.ports.find(entry => entry.port === started.devPort)).toMatchObject({
      port: started.devPort,
      process: 'node',
      group: 'pane-terminal',
      kind: 'web',
      sessionId: 'session-1',
      paneName: 'agy-pane',
    });
  });

  it('labels a port that trickles an unfinished answer as tcp within the probe deadline', async () => {
    const { port } = await startListener(TRICKLING_SERVER);
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });

    expect((await monitor.refresh('all')).ports.find(entry => entry.port === port)?.kind).toBe('tcp');
  });

  it("puts ports opened by Pane's own process tree under Pane", async () => {
    const { port } = await startListener(HTTP_SERVER);
    const monitor = createListeningPortMonitor({ panePid: process.pid, terminalPanes: () => [] });

    const listed = (await monitor.refresh()).ports.find(entry => entry.port === port);
    expect(listed).toMatchObject({ port, group: 'pane', kind: 'web' });
  });

  it("leaves out another Pane process's tunnel listeners, so desktops never mirror each other's mirrors", async () => {
    const { port } = await startListener(HTTP_SERVER);
    const { tunnelPort, stop } = await startTunnellingPane(port);
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });

    const ports = (await monitor.refresh()).ports.map(entry => entry.port);
    await stop();
    expect(ports).toContain(port);
    expect(tunnelPort).not.toBe(port);
    expect(ports).not.toContain(tunnelPort);
  });

  it('tells listeners when a port appears', async () => {
    const seen: number[][] = [];
    const monitor = createListeningPortMonitor({
      panePid: NOT_PANE,
      terminalPanes: () => [],
      onChange: snapshot => seen.push(snapshot.ports.map(entry => entry.port)),
    });
    await monitor.refresh();

    const { port } = await startListener(HTTP_SERVER);
    await monitor.refresh();

    expect(seen.at(-1)).toContain(port);
  });

  it('while every terminal is quiet, finds a new port only once a terminal prints again', async () => {
    // A terminal records when it last printed, as Pane's terminal and agent managers do.
    const terminal = { printedAt: 0, print() { this.printedAt = Date.now(); } };
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [], lastOutputAt: () => terminal.printedAt });
    const listed = (port: number) => monitor.snapshot().ports.some(entry => entry.port === port);
    monitor.start();
    try {
      await monitor.refresh();
      const { port } = await startListener(HTTP_SERVER);
      // Past one 6 s poll, so a poll ran and skipped the read.
      await new Promise(resolve => setTimeout(resolve, 8_000));
      expect(listed(port)).toBe(false);

      terminal.print();
      await vi.waitFor(() => expect(listed(port)).toBe(true), { timeout: 10_000, interval: 200 });
    } finally {
      monitor.stop();
    }
  });

  it('finds a server that binds just after the output window closes, with nobody watching', async () => {
    // A terminal printed its last line a moment before the first read.
    const printedAt = Date.now() - 1_000;
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [], lastOutputAt: () => printedAt, watched: () => false });
    const listed = (port: number) => monitor.snapshot().ports.some(entry => entry.port === port);
    monitor.start();
    try {
      await monitor.refresh();
      // Binds just after the 10 s window: one more poll still reads.
      const early = await startListener(HTTP_SERVER);
      vi.setSystemTime(printedAt + 11_000);
      await vi.waitFor(() => expect(listed(early.port)).toBe(true), { timeout: 10_000, interval: 200 });
    } finally {
      monitor.stop();
      vi.useRealTimers();
    }
  });

  it('reads nothing while paused, though terminals keep printing, and lists a server started meanwhile as soon as it resumes', async () => {
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [], lastOutputAt: () => Date.now() });
    const listed = (port: number) => monitor.snapshot().ports.some(entry => entry.port === port);
    monitor.setPaused(true);
    monitor.start();
    try {
      const { port } = await startListener(HTTP_SERVER);
      // Past one 6 s poll, which would have read had it not been paused.
      await new Promise(resolve => setTimeout(resolve, 8_000));
      expect(listed(port)).toBe(false);

      monitor.setPaused(false);
      // One read at once, not at the next 6 s poll.
      await vi.waitFor(() => expect(listed(port)).toBe(true), { timeout: 4_000, interval: 100 });
    } finally {
      monitor.stop();
    }
  });

  it('still reads when asked while paused, so a port tunnel can admit a server started meanwhile', async () => {
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [], lastOutputAt: () => Date.now() });
    monitor.setPaused(true);
    monitor.start();
    try {
      const { port } = await startListener(HTTP_SERVER);
      expect((await monitor.refresh()).ports.some(entry => entry.port === port)).toBe(true);
      expect(monitor.isPaused()).toBe(true);
    } finally {
      monitor.stop();
    }
  });

  it('while every terminal is quiet, finds a port opened elsewhere a minute after the last read only while watched', async () => {
    let watched = false;
    const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [], lastOutputAt: () => 0, watched: () => watched });
    const listed = (port: number) => monitor.snapshot().ports.some(entry => entry.port === port);
    monitor.start();
    try {
      await monitor.refresh();
      const { port } = await startListener(HTTP_SERVER);
      // Polls still run every 6 s; only the clock jumps past the minute. Wait past one poll.
      vi.setSystemTime(Date.now() + 2 * 60_000);
      await new Promise(resolve => setTimeout(resolve, 8_000));
      expect(listed(port)).toBe(false);

      watched = true;
      await vi.waitFor(() => expect(listed(port)).toBe(true), { timeout: 10_000, interval: 200 });
    } finally {
      monitor.stop();
      vi.useRealTimers();
    }
  });

  describe('programs Pane did not start', () => {
    it('are never connected to until a Ports list asks, and then keep their kind', async () => {
      const server = await startCountingServer(true);
      const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });
      const listed = async (ask?: 'all') => (await monitor.refresh(ask)).ports.find(entry => entry.port === server.port);

      expect(await listed()).toMatchObject({ group: 'other', kind: 'tcp', unasked: true });
      await listed();
      expect(server.connections()).toBe(0);

      expect(await listed('all')).toMatchObject({ group: 'other', kind: 'web' });
      const connections = server.connections();
      expect(connections).toBeGreaterThan(0);
      const later = await listed();
      expect(later).toMatchObject({ kind: 'web' });
      expect(later).not.toHaveProperty('unasked');
      expect(server.connections()).toBe(connections);
    });

    it('are left alone by the reads after one whose process table could not be read', async () => {
      const server = await startCountingServer(true);
      const readProcesses = vi.fn(readProcessTable).mockResolvedValueOnce([]);
      const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [], readProcesses });
      const listed = async () => (await monitor.refresh()).ports.find(entry => entry.port === server.port);

      expect(await listed()).toMatchObject({ kind: 'tcp', unasked: true });
      expect(await listed()).toMatchObject({ group: 'other', kind: 'tcp', unasked: true });
      expect(server.connections()).toBe(0);
    });

    it('are not taken for a terminal\'s when that terminal has the pid of their exited parent', async () => {
      const server = await startCountingServer(true);
      const shell = 4_242_424;
      const read = async (shellBorn: bigint) => {
        const monitor = createListeningPortMonitor({
          panePid: NOT_PANE, terminalPanes: () => [{ pid: shell, sessionId: 'session-1', paneName: 'quick wins' }],
          readProcesses: async () => [
            { pid: process.pid, parentPid: shell, uid: null, executable: process.execPath, born: 200n },
            { pid: shell, parentPid: 1, uid: null, executable: process.execPath, born: shellBorn },
          ],
        });
        return (await monitor.refresh()).ports.find(entry => entry.port === server.port);
      };

      expect(await read(300n)).toMatchObject({ group: 'other', kind: 'tcp', unasked: true });
      expect(server.connections()).toBe(0);
      expect(await read(100n)).toMatchObject({ group: 'pane-terminal', kind: 'web' });
    });

    it('are asked by a Ports list that opens while a background read is under way', async () => {
      const server = await startCountingServer(true);
      const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });

      const [background, list] = await Promise.all([monitor.refresh(), monitor.refresh('all')]);
      expect(background.ports.find(entry => entry.port === server.port)).toMatchObject({ kind: 'tcp', unasked: true });
      expect(list.ports.find(entry => entry.port === server.port)).toMatchObject({ kind: 'web' });
    });

    it('answer a phone even when they take longer than one probe, and never say no web page meanwhile', async () => {
      const { child, port } = await startListener(`let ready = false; process.stdin.once('data', () => { ready = true; }); require('http').createServer((_, res) => { if (ready) res.end('ok'); }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`, 'pipe');
      const shown: string[] = [];
      const monitor = createListeningPortMonitor({
        panePid: NOT_PANE, terminalPanes: () => [],
        onChange: ({ ports }) => {
          const listed = ports.find(entry => entry.port === port);
          shown.push(listed?.unasked ? 'checking' : listed?.kind ?? 'gone');
          if (shown.length === 1) child.stdin?.write('go\n');
        },
      });

      await monitor.open(port);
      // Another program's port can publish the list again in between.
      expect([...new Set(shown)]).toEqual(['checking', 'web']);
    });

    it('stay a page on the phone that opened them when their program starts again under another pid', async () => {
      const port = await freePort();
      const serve = `require('http').createServer((_, res) => res.end('ok')).listen(${port}, '127.0.0.1', function () { console.log(this.address().port); });`;
      const first = await startListener(serve);
      const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });
      await monitor.open(port);
      expect(monitor.snapshot().ports.find(entry => entry.port === port)).toMatchObject({ kind: 'web', pid: first.child.pid });

      const gone = once(first.child, 'exit');
      first.child.kill();
      await gone;
      const second = await startListener(serve);
      expect((await monitor.refresh()).ports.find(entry => entry.port === port)).toMatchObject({ kind: 'web', pid: second.child.pid });
    });

    it('are asked one at a time when a phone opens a port', async () => {
      const opened = await startCountingServer(true);
      const signIn = await startCountingServer(false);
      const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });

      const { ports } = await monitor.refresh(opened.port);
      expect(ports.find(entry => entry.port === opened.port)).toMatchObject({ kind: 'web' });
      expect(ports.find(entry => entry.port === signIn.port)).toMatchObject({ kind: 'tcp', unasked: true });
      expect(signIn.connections()).toBe(0);
    });
  });

  it("leaves a sign-in's port in a Pane terminal alone, and still probes that terminal's other ports", async () => {
    const signIn = await startCountingServer(false);
    const devServer = await startCountingServer(true);
    const monitor = createListeningPortMonitor({
      panePid: NOT_PANE,
      terminalPanes: () => [{ pid: process.pid, sessionId: 'session-1', paneName: 'quick wins' }],
      awaitsSignIn: (sessionId, port) => sessionId === 'session-1' && port === signIn.port,
    });

    const { ports } = await monitor.refresh();
    expect(ports.find(entry => entry.port === signIn.port)).toMatchObject({ group: 'pane-terminal', kind: 'tcp', unasked: true });
    expect(ports.find(entry => entry.port === devServer.port)).toMatchObject({ group: 'pane-terminal', kind: 'web' });
    expect(signIn.connections()).toBe(0);

    const list = (await monitor.refresh('all')).ports;
    expect(list.find(entry => entry.port === signIn.port)).toMatchObject({ kind: 'tcp', unasked: true });
    expect(signIn.connections()).toBe(0);
    // A phone opening the port asks for that one.
    await monitor.refresh(signIn.port);
    expect(signIn.connections()).toBeGreaterThan(0);
  });

  describe('probe settings', () => {
    it('probes a port for HTTP by default once a Ports list asks', async () => {
      const server = await startCountingServer(true);
      const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [] });

      const listed = (await monitor.refresh('all')).ports.find(entry => entry.port === server.port);
      expect(listed).toMatchObject({ port: server.port, kind: 'web' });
      expect(listed).not.toHaveProperty('unprobed');
      expect(server.connections()).toBeGreaterThan(0);
    });

    it('lists a listener without connecting to it while probes are off, and probes it once they are back on', async () => {
      const server = await startCountingServer(true);
      let probes: PortProbeSettings = { enabled: false, excluded: [] };
      const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [], probes: () => probes });

      expect((await monitor.refresh('all')).ports.find(entry => entry.port === server.port)).toMatchObject({ port: server.port, kind: 'tcp', unprobed: true });
      await monitor.refresh('all');
      expect(server.connections()).toBe(0);

      probes = { enabled: true, excluded: [] };
      const listed = (await monitor.refresh('all')).ports.find(entry => entry.port === server.port);
      expect(listed).toMatchObject({ kind: 'web' });
      expect(listed).not.toHaveProperty('unprobed');
      expect(server.connections()).toBeGreaterThan(0);
    });

    it('never connects to an excluded port, and still probes the others', async () => {
      const excluded = await startCountingServer(false);
      const other = await startCountingServer(true);
      // The port sits inside a range; ephemeral ports can be neighbours, so the range stops short of the other.
      const from = other.port === excluded.port - 1 ? excluded.port : excluded.port - 1;
      const to = other.port === excluded.port + 1 ? excluded.port : excluded.port + 1;
      const ranges = parsePortRanges(`${from}-${to}`);
      const monitor = createListeningPortMonitor({ panePid: NOT_PANE, terminalPanes: () => [], probes: () => ({ enabled: true, excluded: ranges }) });

      const ports = (await monitor.refresh('all')).ports;
      await monitor.refresh('all');
      expect(ports.find(entry => entry.port === excluded.port)).toMatchObject({ kind: 'tcp', unprobed: true, group: 'other' });
      expect(excluded.connections()).toBe(0);
      expect(ports.find(entry => entry.port === other.port)).toMatchObject({ kind: 'web' });
      expect(other.connections()).toBeGreaterThan(0);
    });
  });
});
