import fs from 'fs/promises';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { createDefaultRemoteDaemonConfig } from '../../../../shared/types/remoteDaemon';
import { hashRemoteDaemonToken } from '../auth';
import { PaneCommandRegistry } from '../commandRegistry';
import { PaneRemoteHttpApiServer } from '../httpApiServer';
import { decodeListeningPortsSnapshot, MAX_LISTENING_PORTS } from '../../../../shared/types/listeningPorts';
import { createPortTunnel, MAX_TUNNELLED_PORTS, type PortTunnel } from './portTunnel';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function track(tunnel: PortTunnel): PortTunnel {
  cleanups.push(() => tunnel.close());
  return tunnel;
}

/** Stands in for the host: every stream echoes its bytes back and records which port it asked for. */
async function startEchoHost(): Promise<{ openStream(port: number): WebSocket; requestedPorts: number[] }> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>(resolve => wss.once('listening', () => resolve()));
  wss.on('connection', socket => socket.on('message', data => socket.send(data)));
  cleanups.push(() => new Promise<void>(resolve => {
    for (const client of wss.clients) client.terminate();
    wss.close(() => resolve());
  }));
  // SAFETY: a server listening on a host and port reports an AddressInfo.
  const { port } = wss.address() as net.AddressInfo;
  const requestedPorts: number[] = [];
  return {
    requestedPorts,
    openStream(hostPort) {
      requestedPorts.push(hostPort);
      return new WebSocket(`ws://127.0.0.1:${port}/ports/${hostPort}`);
    },
  };
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  // SAFETY: a server listening on a host and port reports an AddressInfo.
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

async function listen(server: net.Server, host: string, port = 0): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  // SAFETY: a server listening on a host and port reports an AddressInfo.
  return (server.address() as net.AddressInfo).port;
}

function echoThrough(host: string, port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let received = '';
    socket.on('data', chunk => {
      received += chunk.toString('utf8');
      if (received.length >= text.length) {
        socket.destroy();
        resolve(received);
      }
    });
    socket.on('error', reject);
    socket.write(text);
  });
}

function refuses(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => { socket.destroy(); resolve(false); });
    socket.once('error', () => resolve(true));
  });
}

describe('port tunnel', () => {
  it('listens on the host port number when it is free here, on IPv4 and IPv6 loopback', async () => {
    const host = await startEchoHost();
    const port = await freePort();
    const tunnel = track(createPortTunnel(host.openStream));

    expect(await tunnel.sync([port])).toEqual(new Map([[port, port]]));
    expect(await echoThrough('127.0.0.1', port, 'v4 bytes')).toBe('v4 bytes');
    expect(await echoThrough('::1', port, 'v6 bytes')).toBe('v6 bytes');
    expect(host.requestedPorts).toEqual([port, port]);
  });

  it('moves to another port when something here already answers on the host port', async () => {
    const host = await startEchoHost();
    // A wildcard listener, as `python3 -m http.server` makes: macOS would still let 127.0.0.1 bind over it.
    const taken = await listen(net.createServer(socket => {
      socket.on('error', () => {});
      socket.end('local app');
    }), '0.0.0.0');
    const tunnel = track(createPortTunnel(host.openStream));

    const local = (await tunnel.sync([taken])).get(taken);
    expect(local).toBeDefined();
    expect(local).not.toBe(taken);
    expect(await echoThrough('127.0.0.1', local!, 'to the host')).toBe('to the host');
    expect(host.requestedPorts).toEqual([taken]);
  });

  it('falls back to any free port when the host port and the next 19 are all taken here', async () => {
    const host = await startEchoHost();
    // Find 20 consecutive free ports and hold them all.
    let base = 0;
    for (let attempt = 0; attempt < 20 && !base; attempt += 1) {
      const candidate = 20_000 + Math.floor(Math.random() * 30_000);
      const held: net.Server[] = [];
      for (let port = candidate; port < candidate + 20; port += 1) {
        const server = net.createServer();
        const ok = await new Promise<boolean>(resolve => {
          server.once('error', () => resolve(false));
          server.listen(port, '127.0.0.1', () => resolve(true));
        });
        if (!ok) break;
        held.push(server);
      }
      if (held.length === 20) base = candidate;
      for (const server of held) {
        if (base) cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())));
        else server.close();
      }
    }
    expect(base).toBeGreaterThan(0);
    const tunnel = track(createPortTunnel(host.openStream));

    const local = (await tunnel.sync([base])).get(base);
    expect(local).toBeDefined();
    expect(local! < base || local! >= base + 20).toBe(true);
    expect(await echoThrough('127.0.0.1', local!, 'still reachable')).toBe('still reachable');
  });

  it('closes a port\'s listener once the host stops listing it', async () => {
    const host = await startEchoHost();
    const port = await freePort();
    const tunnel = track(createPortTunnel(host.openStream));

    await tunnel.sync([port]);
    expect(await tunnel.sync([])).toEqual(new Map());
    expect(await refuses(port)).toBe(true);
  });

  it('tunnels a host port whose number another host port moved to here', async () => {
    const host = await startEchoHost();
    // The host serves A and A+1; this computer already uses A, so A moves up and A+1 must still get a listener.
    const taken = await listen(net.createServer(), '127.0.0.1');
    const tunnel = track(createPortTunnel(host.openStream));

    const localPorts = await tunnel.sync([taken, taken + 1]);
    expect([...localPorts.keys()].sort()).toEqual([taken, taken + 1]);
    expect(new Set(localPorts.values()).size).toBe(2);
    expect(await echoThrough('127.0.0.1', localPorts.get(taken + 1)!, 'second app')).toBe('second app');
    expect(host.requestedPorts).toEqual([taken + 1]);
  });

  it('does not keep a listener it cannot record for hosts to leave out', async () => {
    // A home whose registry folder is a file.
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-home-'));
    await fs.mkdir(path.join(home, '.cache'));
    await fs.writeFile(path.join(home, '.cache', 'pane-port-tunnels'), 'not a folder');
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    Object.assign(process.env, { HOME: home, USERPROFILE: home });
    cleanups.push(async () => {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await fs.rm(home, { recursive: true, force: true });
    });
    const host = await startEchoHost();
    const port = await freePort();
    const tunnel = track(createPortTunnel(host.openStream));

    await expect(tunnel.sync([port])).rejects.toMatchObject({ code: 'ERR_PORT_TUNNEL_REGISTRY' });
    expect(await refuses(port)).toBe(true);
  });

  it('opens one listener for a port two overlapping syncs both ask for', async () => {
    const host = await startEchoHost();
    const port = await freePort();
    const tunnel = track(createPortTunnel(host.openStream));

    const [first, second] = await Promise.all([tunnel.sync([port]), tunnel.sync([port])]);
    expect(first).toEqual(new Map([[port, port]]));
    expect(second).toEqual(new Map([[port, port]]));
    // A second listener would have moved to the next port, and outlived the host's list.
    await tunnel.sync([]);
    expect(await refuses(port)).toBe(true);
    expect(await refuses(port + 1)).toBe(true);
  });

  it('closes every listener on close', async () => {
    const host = await startEchoHost();
    const port = await freePort();
    const tunnel = createPortTunnel(host.openStream);

    await tunnel.sync([port]);
    await tunnel.close();
    expect(await refuses(port)).toBe(true);
  });

  it('loads a host web server through the host\'s port stream route', async () => {
    const page = http.createServer((_request, response) => response.end('host page'));
    const pagePort = await listen(page, '127.0.0.1');
    const config = createDefaultRemoteDaemonConfig();
    config.host.config = { ...config.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0 };
    config.host.clients = [{
      id: 'client-1',
      label: 'Laptop',
      createdAt: new Date('2026-10-09T00:00:00.000Z').toISOString(),
      tokenHash: hashRemoteDaemonToken('secret-token'),
    }];
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), { getConfig: () => ({ remoteDaemon: config }) }, {
      isForwardedPort: port => port === pagePort,
    });
    await server.start();
    cleanups.push(() => server.stop());
    const tunnel = track(createPortTunnel(port => new WebSocket(`ws://127.0.0.1:${server.getAddress()!.port}/ports/${port}`, {
      headers: { Authorization: 'Bearer secret-token' },
    })));

    // Host and client share this machine, so the page's own port is taken here and the tunnel moves.
    const local = (await tunnel.sync([pagePort])).get(pagePort)!;
    const body = await new Promise<string>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: local, path: '/', agent: false }, response => {
        let text = '';
        response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve(text));
      }).on('error', reject);
    });
    expect(body).toBe('host page');
  });

  it('ignores out-of-range or non-integer ports and caps simultaneously tunnelled ports at MAX_TUNNELLED_PORTS (F-11)', async () => {
    const host = await startEchoHost();
    const tunnel = track(createPortTunnel(host.openStream));

    const invalid = await tunnel.sync([0, -5, 65_536, 3.14, Number.NaN, Number.POSITIVE_INFINITY]);
    expect(invalid.size).toBe(0);

    // Ask for more than MAX_TUNNELLED_PORTS valid ports; PortTunnel must cap at MAX_TUNNELLED_PORTS.
    const manyPorts = Array.from({ length: MAX_TUNNELLED_PORTS + 10 }, (_, index) => 30_000 + index);
    const bound = await tunnel.sync(manyPorts);
    expect(bound.size).toBe(MAX_TUNNELLED_PORTS);
    expect(host.requestedPorts).toEqual([]);

    expect(decodeListeningPortsSnapshot({
      host: 'devbox',
      ports: [{ port: 0, pid: 1, process: 'node', group: 'other', kind: 'tcp' }],
    })).toBeNull();
    expect(decodeListeningPortsSnapshot({
      host: 'devbox',
      ports: [{ port: 65_536, pid: 1, process: 'node', group: 'other', kind: 'tcp' }],
    })).toBeNull();
    expect(decodeListeningPortsSnapshot({
      host: 'devbox',
      ports: [{ port: 8080.5, pid: 1, process: 'node', group: 'other', kind: 'tcp' }],
    })).toBeNull();
    expect(decodeListeningPortsSnapshot({
      host: 'devbox',
      ports: Array.from({ length: MAX_LISTENING_PORTS + 1 }, (_, index) => ({
        port: 1000 + index,
        pid: 1,
        process: 'node',
        group: 'other',
        kind: 'tcp',
      })),
    })).toBeNull();
  });
});
