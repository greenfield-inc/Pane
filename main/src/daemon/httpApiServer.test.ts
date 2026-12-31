import fs from 'fs/promises';
import http from 'http';
import { syncBuiltinESMExports } from 'module';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import WebSocket, { WebSocketServer } from 'ws';
import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDefaultRemoteDaemonConfig, NATIVE_APP_WEBSOCKET_ORIGIN, type RemoteDaemonClientRecord, type RemoteDaemonConfig, type RemoteInvokeRequest } from '../../../shared/types/remoteDaemon';
import { PaneCommandRegistry, teammatePaneCaller } from './commandRegistry';
import { SESSION_MOVE_CHANNELS, SESSION_MOVE_TARGET_CHANNELS } from '../../../shared/types/sessionMove';
import { hashDeviceToken, hashRemoteDaemonToken } from './auth';
import type { WorkspaceSecretVerifier } from './workspacePassword';
import { boundary, decodeBoundary, type JsonValue } from '../../../shared/validation/boundaryDecoder';

import { PaneRemoteHttpApiServer, type WorkspaceAccessPolicy } from './httpApiServer';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { RecentWrites } from './recentWrites';
import { PairingExchange } from './relay/pairingExchange';
import { GlassesAccess } from './glassesAccess';
import { confirmedSharers } from './relay/confirmedSharers';
import { RelayLinks } from './relay/relayLinks';
import { ComputerLinking } from './relay/computerLinking';
import { registerRelayCommands } from './relay/relayCommands';
import { RelayPreviews } from './relay/relayPreviews';
import { RelayService } from './relay/relayService';
import { RELAY_DEVICE_COMMANDS } from '../../../shared/types/relay';
import type { AppConfig } from '../types/config';
import { readingMachines } from './readingMachines';
import { remoteEventStreams } from './remoteEventStreams';
import { connectedComputers, personPresence } from './personPresence';
import { PaneError } from '../../../shared/paneError';
import type { ForwardedClient } from './relay/computerTlsServer';
import { setPairingAnalytics } from '../services/pairingAnalytics';

interface ConfigManagerStub {
  getConfig(): { deepgramApiKey?: string; remoteDaemon?: RemoteDaemonConfig; machineId?: string };
}

interface TestEventStream {
  contentEncoding: string | undefined;
  /** Settles when the server ends the stream. */
  ended: Promise<void>;
  close(): void;
  nextEvent(timeoutMs?: number): Promise<{ event: string | null; data: string[] }>;
}

interface RequestHeaders {
  [name: string]: string;
}

const activeServers: PaneRemoteHttpApiServer[] = [];
const activeRequests = new Set<http.ClientRequest>();

afterEach(async () => {
  for (const request of activeRequests) {
    request.destroy();
  }
  activeRequests.clear();

  for (const server of activeServers.splice(0)) {
    await server.stop();
  }
});

function createConfigManagerStub(config?: RemoteDaemonConfig): ConfigManagerStub {
  const remoteDaemon = config;

  return {
    getConfig() {
      return { remoteDaemon };
    },
  };
}

function createEnabledRemoteConfig(overrides?: Partial<RemoteDaemonConfig['host']['config']>): RemoteDaemonConfig {
  const config = createDefaultRemoteDaemonConfig();
  config.host.config = {
    ...config.host.config,
    enabled: true,
    listenHost: '127.0.0.1',
    listenPort: 0,
    ...overrides,
  };
  config.host.clients = [{
    id: 'client-1',
    label: 'Mac mini',
    createdAt: new Date('2026-05-14T00:00:00.000Z').toISOString(),
    tokenHash: hashRemoteDaemonToken('secret-token'),
  }];
  return config;
}

async function requestJson(
  server: PaneRemoteHttpApiServer,
  method: 'GET' | 'POST',
  path: string,
  body?: JsonValue,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<{ statusCode: number; body: JsonValue }> {
  const address = server.getAddress();
  if (!address) {
    throw new Error('Remote HTTP API server is not listening');
  }

  return new Promise((resolve, reject) => {
    const requestHeaders: RequestHeaders = {};
    if (token) {
      requestHeaders.Authorization = `Bearer ${token}`;
    }
    if (body !== undefined) {
      requestHeaders['Content-Type'] = 'application/json';
    }
    Object.assign(requestHeaders, extraHeaders);
    const request = http.request({
      host: address.host,
      port: address.port,
      path,
      method,
      headers: requestHeaders,
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          statusCode: response.statusCode ?? 0,
          body: text.length > 0 ? decodeBoundary(JSON.parse(text), boundary.json) : null,
        });
      });
    });

    activeRequests.add(request);
    request.once('error', reject);
    if (body !== undefined) {
      request.write(JSON.stringify(body));
    }
    request.end();
  });
}

async function requestRaw(
  server: PaneRemoteHttpApiServer,
  method: 'GET' | 'POST' | 'OPTIONS',
  path: string,
  headers?: Record<string, string>,
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  const address = server.getAddress();
  if (!address) {
    throw new Error('Remote HTTP API server is not listening');
  }

  return new Promise((resolve, reject) => {
    const request = http.request({
      host: address.host,
      port: address.port,
      path,
      method,
      headers,
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      response.on('end', () => {
        resolve({
          statusCode: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });

    activeRequests.add(request);
    request.once('error', reject);
    request.end();
  });
}

async function openEventStream(
  server: PaneRemoteHttpApiServer,
  token?: string,
  headers?: Record<string, string>,
  path = '/events',
): Promise<TestEventStream> {
  const address = server.getAddress();
  if (!address) {
    throw new Error('Remote HTTP API server is not listening');
  }

  return new Promise((resolve, reject) => {
    const requestHeaders: RequestHeaders = { ...headers };
    if (token) {
      requestHeaders.Authorization = `Bearer ${token}`;
    }
    const request = http.request({
      host: address.host,
      port: address.port,
      path,
      method: 'GET',
      headers: requestHeaders,
    });

    activeRequests.add(request);
    request.once('error', reject);
    request.on('response', (response) => {
      const queuedEvents: Array<{ event: string | null; data: string[] }> = [];
      const waiters: Array<(event: { event: string | null; data: string[] }) => void> = [];
      let buffer = '';
      const contentEncoding = response.headers['content-encoding'];
      const body = contentEncoding === 'gzip' ? response.pipe(zlib.createGunzip()) : response;

      body.on('data', (chunk) => {
        buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);

        let boundaryIndex = buffer.indexOf('\n\n');
        while (boundaryIndex !== -1) {
          const rawEvent = buffer.slice(0, boundaryIndex);
          buffer = buffer.slice(boundaryIndex + 2);

          const parsedEvent = parseSseEvent(rawEvent);
          if (parsedEvent) {
            const waiter = waiters.shift();
            if (waiter) {
              waiter(parsedEvent);
            } else {
              queuedEvents.push(parsedEvent);
            }
          }

          boundaryIndex = buffer.indexOf('\n\n');
        }
      });

      resolve({
        contentEncoding,
        ended: new Promise((settle) => { response.once('close', () => settle()); }),
        close() {
          request.destroy();
        },
        nextEvent(timeoutMs = 1000) {
          if (queuedEvents.length > 0) {
            const queuedEvent = queuedEvents.shift();
            if (queuedEvent) {
              return Promise.resolve(queuedEvent);
            }
          }

          return new Promise((eventResolve, eventReject) => {
            const timeout = setTimeout(() => {
              eventReject(new Error('Timed out waiting for SSE event'));
            }, timeoutMs);

            waiters.push((event) => {
              clearTimeout(timeout);
              eventResolve(event);
            });
          });
        },
      });
    });

    request.end();
  });
}

function parseSseEvent(rawEvent: string): { event: string | null; data: string[] } | null {
  const lines = rawEvent.split('\n');
  let event: string | null = null;
  const data: string[] = [];

  for (const line of lines) {
    if (line.startsWith('event: ')) {
      event = line.slice('event: '.length);
      continue;
    }

    if (line.startsWith('data: ')) {
      data.push(line.slice('data: '.length));
    }
  }

  if (!event && data.length === 0) {
    return null;
  }

  return { event, data };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('PaneRemoteHttpApiServer', () => {
  it.each(['mobile:push-status', 'mobile:push-register', 'mobile:push-controls', 'mobile:push-revoke', 'credentials:shared:get', 'credentials:shared:apply', 'notify:switch:get', 'notify:switch:apply', 'experimental:switches:get', 'experimental:switches:apply', 'secrets:lease:push', 'secrets:lease:end', 'secrets:lease:list'])(
    'uses the authenticated client for %s even when extra arguments forge an identity', async channel => {
      const registry = new PaneCommandRegistry();
      const handler = vi.fn(async () => ({ ok: true }));
      registry.register(channel, handler);
      const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
      activeServers.push(server);
      await server.start();
      const input = { platform: 'ios', installationId: 'install-1' };
      await expect(requestJson(server, 'POST', '/invoke', {
        channel, args: [input, { clientId: 'victim-client' }],
      }, 'secret-token')).resolves.toMatchObject({ statusCode: 200, body: { ok: true } });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(input, { clientId: 'client-1' });
    },
  );

  it('names the device that sent a Notify answer from its own stream, never from the arguments', async () => {
    const registry = new PaneCommandRegistry();
    const handler = vi.fn(async () => null);
    registry.register('notify:remote-command', handler);
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();
    const answer = { type: 'answer', id: 'question-1', answer: { approved: true } };

    await requestJson(server, 'POST', '/invoke', { channel: 'notify:remote-command', args: [answer, { device: 'Someone else' }] }, 'secret-token');
    expect(handler).toHaveBeenLastCalledWith(answer, { device: 'Mac mini' });

    const stream = await openEventStream(server, 'secret-token', {
      'X-Pane-Remote-Runtime-Id': 'phone-runtime',
      'X-Pane-Client-Device-Label': encodeURIComponent('Parsa’s iPhone'),
    });
    await stream.nextEvent();
    await requestJson(server, 'POST', '/invoke', { channel: 'notify:remote-command', args: [answer] }, 'secret-token', { 'X-Pane-Remote-Runtime-Id': 'phone-runtime' });
    expect(handler).toHaveBeenLastCalledWith(answer, { device: 'Parsa’s iPhone' });

    // An alert button pressed with the app closed: no stream, the name rides on the request.
    await requestJson(server, 'POST', '/invoke', { channel: 'notify:remote-command', args: [answer] }, 'secret-token', {
      'X-Pane-Remote-Runtime-Id': 'other-phone', 'X-Pane-Client-Device-Label': encodeURIComponent('Parsa’s iPad'),
    });
    expect(handler).toHaveBeenLastCalledWith(answer, { device: 'Parsa’s iPad' });
  });

  it('answers a Notify refusal as a definite 409, so a client reports it as not sent', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('notify:remote-command', async () => {
      throw new PaneError('ERR_NOTIFY_INVALID', "That answer doesn't fit this options question. Nothing was sent.", "Answer with one of the question's choices.");
    });
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    await expect(requestJson(server, 'POST', '/invoke', {
      channel: 'notify:remote-command', args: [{ type: 'answer', id: 'question-1', answer: { choice: 'MongoDB' } }],
    }, 'secret-token')).resolves.toMatchObject({
      statusCode: 409,
      body: { ok: false, error: { code: 'ERR_NOTIFY_INVALID', next: "Answer with one of the question's choices." } },
    });
  });

  describe('with "Require pairing" turned off', () => {
    async function startUnpaired(relayEnabled: boolean) {
      const registry = new PaneCommandRegistry();
      registry.register('sessions:get-all', async () => [{ id: 'session-1' }]);
      const config = createEnabledRemoteConfig({ pairingRequired: false });
      config.relay = { enabled: relayEnabled };
      const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(config));
      activeServers.push(server);
      await server.start();
      return server;
    }
    const call = { channel: 'sessions:get-all', args: [] };

    it('still requires a token while phone access through the relay is on, since the relay forwards the internet to this listener', async () => {
      const server = await startUnpaired(true);
      await expect(requestJson(server, 'POST', '/invoke', call)).resolves.toMatchObject({ statusCode: 401, body: { ok: false } });
      await expect(requestJson(server, 'POST', '/invoke', call, 'secret-token')).resolves.toMatchObject({ statusCode: 200 });
    });

    it('answers a local caller without a token, but refuses a web page on another site and a rebound host name', async () => {
      const server = await startUnpaired(false);
      const port = server.getAddress()?.port;
      await expect(requestJson(server, 'POST', '/invoke', call)).resolves.toMatchObject({ statusCode: 200 });
      await expect(requestJson(server, 'POST', '/invoke', call, undefined, { Origin: `http://127.0.0.1:${port}` })).resolves.toMatchObject({ statusCode: 200 });
      await expect(requestJson(server, 'POST', '/invoke', call, undefined, { Origin: 'https://evil.example' }))
        .resolves.toMatchObject({ statusCode: 401, body: { ok: false, error: { code: 'ERR_REMOTE_DAEMON_AUTH_REQUIRED' } } });
      await expect(requestJson(server, 'POST', '/invoke', call, undefined, { Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` }))
        .resolves.toMatchObject({ statusCode: 401 });
    });
  });

  it.each(['credentials:shared:get', 'credentials:shared:apply', 'secrets:lease:push', 'secrets:lease:end', 'secrets:lease:list'])(
    'refuses %s when the host does not require pairing, so no unpaired caller reads keys', async channel => {
      const registry = new PaneCommandRegistry();
      const handler = vi.fn(async () => ({}));
      registry.register(channel, handler);
      const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig({ pairingRequired: false })));
      activeServers.push(server);
      await server.start();

      await expect(requestJson(server, 'POST', '/invoke', { channel, args: [{}] })).resolves.toMatchObject({ statusCode: 403, body: { ok: false } });
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it.each(['notify:switch:get', 'notify:switch:apply', 'experimental:switches:get', 'experimental:switches:apply'])(
    'refuses %s when the host does not require pairing, without telling the client its connection was rejected', async channel => {
      const registry = new PaneCommandRegistry();
      const handler = vi.fn(async () => ({}));
      registry.register(channel, handler);
      const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig({ pairingRequired: false })));
      activeServers.push(server);
      await server.start();

      await expect(requestJson(server, 'POST', '/invoke', { channel, args: [{}] })).resolves.toMatchObject({
        statusCode: 409,
        body: { ok: false, error: { code: 'ERR_NOTIFY_SWITCH_PAIRING_REQUIRED', next: expect.any(String) } },
      });
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it('invokes daemon-owned commands over authenticated HTTP', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('sessions:get-all', async () => [{ id: 'session-1' }]);

    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    await expect(requestJson(server, 'POST', '/invoke', {
      channel: 'sessions:get-all',
      args: [],
    }, 'secret-token')).resolves.toEqual({
      statusCode: 200,
      body: {
        ok: true,
        result: [{ id: 'session-1' }],
      },
    });
  });

  it('refuses every Session move call, source and target, from a paired phone', async () => {
    const registry = new PaneCommandRegistry();
    for (const channel of ['runpane:sessions:move', 'runpane:sessions:move-check', 'runpane:sessions:move-cancel', 'runpane:move:abort', 'runpane:move:status']) {
      registry.register(channel, async () => ({ ran: channel }));
    }
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    for (const channel of ['runpane:sessions:move', 'runpane:sessions:move-check', 'runpane:sessions:move-cancel', 'runpane:move:abort', 'runpane:move:status']) {
      await expect(requestJson(server, 'POST', '/invoke', { channel, args: [{ sessionId: 's', moveId: 'm' }] }, 'secret-token'))
        .resolves.toMatchObject({ statusCode: 403, body: { ok: false, error: { code: 'ERR_WORKSPACE_ONLY_COMMAND' } } });
    }
  });

  it('runs machine commands for a computer linked by QR pairing, and refuses them for a paired phone', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('runpane:machine:info', async () => ({ hostname: 'travel-laptop' }));
    const config = createEnabledRemoteConfig();
    config.host.clients.push({
      id: 'computer-1',
      label: 'Studio Mac',
      createdAt: new Date('2026-11-14T00:00:00.000Z').toISOString(),
      tokenHash: hashRemoteDaemonToken('link-token'),
      kind: 'computer',
      computerId: 'abcdefghijklmnop',
    });
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(config));
    activeServers.push(server);
    await server.start();

    await expect(requestJson(server, 'POST', '/invoke', { channel: 'runpane:machine:info', args: [] }, 'link-token'))
      .resolves.toEqual({ statusCode: 200, body: { ok: true, result: { hostname: 'travel-laptop' } } });
    await expect(requestJson(server, 'POST', '/invoke', { channel: 'runpane:machine:info', args: [] }, 'secret-token'))
      .resolves.toMatchObject({ statusCode: 403, body: { ok: false, error: { code: 'ERR_WORKSPACE_ONLY_COMMAND' } } });
  });

  describe('the calls of a Session move', () => {
    const calls = [...Object.values(SESSION_MOVE_CHANNELS), ...Object.values(SESSION_MOVE_TARGET_CHANNELS)];
    const record = (token: string, extra: Partial<RemoteDaemonConfig['host']['clients'][number]>) => ({
      id: token, label: token, createdAt: '2026-11-14T00:00:00.000Z', tokenHash: hashDeviceToken(token, extra.access), ...extra,
    });
    const linked = record('link-token', { kind: 'computer', computerId: 'abcdefghijklmnop' });
    const watching = record('pane_read_link', { kind: 'computer', computerId: 'ponmlkjihgfedcba', access: 'read' });
    const watchingPhone = record('pane_read_phone', { access: 'read' });

    async function start() {
      const ran: string[] = [];
      const registry = new PaneCommandRegistry();
      for (const channel of calls) registry.register(channel, async () => { ran.push(channel); return { ok: true }; });
      registry.register('runpane:move:later', async () => { ran.push('runpane:move:later'); return { ok: true }; });
      const config = createEnabledRemoteConfig();
      config.host.clients.push(linked, watching, watchingPhone);
      const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(config));
      activeServers.push(server);
      await server.start();
      const call = (channel: string, token?: string) => requestJson(server, 'POST', '/invoke', { channel, args: [{}] }, token);
      const unlink = () => { config.host.clients = config.host.clients.filter((client) => client.id !== linked.id); };
      return { ran, call, unlink };
    }

    it('run for a computer linked with full access', async () => {
      const { ran, call } = await start();
      for (const channel of calls) expect(await call(channel, 'link-token')).toMatchObject({ statusCode: 200 });
      expect(ran).toEqual(calls);
    });

    it.each([
      ['a paired phone with full access', 'secret-token', 403, 'ERR_WORKSPACE_ONLY_COMMAND'],
      ['a phone paired Read only', 'pane_read_phone', 409, 'ERR_READ_ONLY_ACCESS'],
      ['a computer linked Read only', 'pane_read_link', 409, 'ERR_READ_ONLY_ACCESS'],
      ['a token this computer never gave out', 'made-up', 403, 'ERR_REMOTE_DAEMON_AUTH_INVALID'],
      ['a caller with no token', undefined, 401, 'ERR_REMOTE_DAEMON_AUTH_REQUIRED'],
    ])('are refused for %s, and nothing runs', async (_who, token, statusCode, code) => {
      const { ran, call } = await start();
      for (const channel of calls) expect(await call(channel, token)).toMatchObject({ statusCode, body: { ok: false, error: { code } } });
      expect(ran).toEqual([]);
    });

    it('are refused for a computer once it is unlinked, even in the middle of a move', async () => {
      const { ran, call, unlink } = await start();
      expect(await call(SESSION_MOVE_TARGET_CHANNELS.write, 'link-token')).toMatchObject({ statusCode: 200 });
      unlink();
      expect(await call(SESSION_MOVE_TARGET_CHANNELS.write, 'link-token')).toMatchObject({ statusCode: 403, body: { error: { code: 'ERR_REMOTE_DAEMON_AUTH_INVALID' } } });
      expect(ran).toEqual([SESSION_MOVE_TARGET_CHANNELS.write]);
    });

    it('are the only ones a link opens: a new command under the same name stays closed', async () => {
      const { ran, call } = await start();
      expect(await call('runpane:move:later', 'link-token')).toMatchObject({ statusCode: 403, body: { error: { code: 'ERR_WORKSPACE_ONLY_COMMAND' } } });
      expect(ran).toEqual([]);
    });
  });

  describe('a paired device removed while its streams are open', () => {
    async function startWithRemovableClient(options: { deepgramListenEndpoint?: string } = {}) {
      const registry = new PaneCommandRegistry();
      let config = createEnabledRemoteConfig();
      const server = new PaneRemoteHttpApiServer(registry, { getConfig: () => ({ remoteDaemon: config }) }, { heartbeatIntervalMs: 50, ...options });
      activeServers.push(server);
      await server.start();
      const remove = () => { config = { ...config, host: { ...config.host, clients: [] } }; };
      return { server, remove };
    }

    it('loses its event stream within a heartbeat, even when no event is sent', async () => {
      const { server, remove } = await startWithRemovableClient();
      const stream = await openEventStream(server, 'secret-token');
      await stream.nextEvent();
      remove();
      await expect(Promise.race([stream.ended.then(() => 'ended'), new Promise((resolve) => setTimeout(() => resolve('still open'), 1000))])).resolves.toBe('ended');
    });

    it('loses its voice stream within a heartbeat', async () => {
      const upstream = new WebSocketServer({ port: 0 });
      let upstreamClosed = false;
      upstream.on('connection', (socket) => socket.once('close', () => { upstreamClosed = true; }));
      await new Promise<void>((resolve) => upstream.once('listening', resolve));
      vi.stubEnv('DEEPGRAM_API_KEY', 'test-key-0123456789abcdef');
      try {
        // SAFETY: a TCP server that is listening reports an AddressInfo.
        const { server, remove } = await startWithRemovableClient({ deepgramListenEndpoint: `ws://127.0.0.1:${(upstream.address() as AddressInfo).port}` });
        const socket = new WebSocket(`ws://127.0.0.1:${server.getAddress()?.port}/voice/deepgram-stream?access_token=secret-token`);
        let closed = false;
        socket.once('close', () => { closed = true; });
        await new Promise<void>((resolve, reject) => {
          socket.once('open', () => resolve());
          socket.once('error', reject);
        });
        remove();
        await vi.waitFor(() => expect([closed, upstreamClosed]).toEqual([true, true]), { timeout: 1000 });
      } finally {
        vi.unstubAllEnvs();
        await new Promise<void>((resolve) => upstream.close(() => resolve()));
      }
    });
  });

  it('records when a paired phone last reached this computer, saving it at most once a minute', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('sessions:get-all', async () => []);
    let config: Pick<AppConfig, 'remoteDaemon'> = { remoteDaemon: createEnabledRemoteConfig() };
    const store = {
      getConfig: () => config,
      updateConfigWith: async (update: (current: AppConfig) => Partial<AppConfig>) => {
        // SAFETY: the server and the glasses store read and write only remoteDaemon here.
        config = { ...config, ...update(config as AppConfig) };
        return config;
      },
    };
    let now = Date.parse('2026-11-14T08:00:00.000Z');
    const server = new PaneRemoteHttpApiServer(registry, store, { glasses: new GlassesAccess(store, { now: () => now, env: {}, log: () => {} }) });
    activeServers.push(server);
    await server.start();
    const lastUsed = () => config.remoteDaemon?.host.clients.find((client) => client.id === 'client-1')?.lastUsedAt;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

    await requestJson(server, 'POST', '/invoke', { channel: 'sessions:get-all', args: [] }, 'secret-token');
    await settle();
    expect(lastUsed()).toBe('2026-11-14T08:00:00.000Z');

    now += 30_000;
    await requestJson(server, 'POST', '/invoke', { channel: 'sessions:get-all', args: [] }, 'secret-token');
    await settle();
    expect(lastUsed()).toBe('2026-11-14T08:00:00.000Z');

    now += 31_000;
    await requestJson(server, 'POST', '/invoke', { channel: 'sessions:get-all', args: [] }, 'secret-token');
    await settle();
    expect(lastUsed()).toBe('2026-11-14T08:01:01.000Z');
  });

  it('gives a teammate who scans a fresh QR code a token of their own, which removing them here revokes alone', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('sessions:get-all', async () => []);
    const config = createEnabledRemoteConfig();
    const exchange = new PairingExchange({ addClient: async (record) => { config.host.clients.push(record); } });
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(config), {
      pairing: { exchange: (request) => exchange.exchange(request), preview: async () => ({ ok: false, status: 404, code: 'ERR_UNUSED', message: 'Not used here.' }), forwardedClient: () => null },
    });
    activeServers.push(server);
    await server.start();
    const scan = async (label: string, phoneId: string) => {
      const { body } = await requestJson(server, 'POST', '/pair/exchange', { secret: exchange.createSecret().secret, label, phoneId });
      const answer = decodeBoundary(body, boundary.object({ token: boundary.nonEmptyString, clientId: boundary.nonEmptyString }));
      return { ...answer, sessions: () => requestJson(server, 'POST', '/invoke', { channel: 'sessions:get-all', args: [] }, answer.token) };
    };

    const owner = await scan('Ana\'s iPhone', 'pane-native-ana');
    const teammate = await scan('Ben\'s Pixel', 'pane-native-ben');
    expect(teammate.token).not.toBe(owner.token);
    expect(teammate.clientId).not.toBe(owner.clientId);
    await expect(teammate.sessions()).resolves.toMatchObject({ statusCode: 200 });

    // Remove from this computer: Settings deletes that one record (remote-daemon:delete-client-record).
    config.host.clients = config.host.clients.filter((client) => client.id !== teammate.clientId);
    await expect(teammate.sessions()).resolves.toMatchObject({ statusCode: 403, body: { error: { code: 'ERR_REMOTE_DAEMON_AUTH_INVALID' } } });
    await expect(owner.sessions()).resolves.toMatchObject({ statusCode: 200 });
  });

  it('reports each pairing with its device kind and how it arrived, never the label or address', async () => {
    const config = createEnabledRemoteConfig();
    const exchange = new PairingExchange({ addClient: async (record) => { config.host.clients.push(record); } });
    let forwarded: ForwardedClient | null = null;
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(config), {
      pairing: {
        exchange: (request) => exchange.exchange(request),
        preview: async () => ({ ok: false, status: 404, code: 'ERR_UNUSED', message: 'Not used here.' }),
        forwardedClient: () => forwarded,
      },
    });
    activeServers.push(server);
    await server.start();
    const sent: Array<[string, object | undefined]> = [];
    setPairingAnalytics({ track: (name, properties) => { sent.push([name, properties]); } });
    const pair = (label: string, headers?: Record<string, string>) =>
      requestJson(server, 'POST', '/pair/exchange', { secret: exchange.createSecret().secret, label }, undefined, headers);
    try {
      // This listener is on loopback: phones on the network and the relay reach it through this
      // computer's TLS server, which says how each one came in.
      forwarded = { address: '192.168.1.24', route: 'lan' };
      await pair('Ana’s iPhone');
      forwarded = { address: '203.0.113.7', route: 'relay' };
      await pair('Ben’s Pixel');
      forwarded = null;
      // Tailscale Serve names the tailnet caller; anything else on loopback is a tunnel such as SSH.
      await pair('Cy’s iPad', { 'Tailscale-User-Login': 'cy@example.com', 'X-Forwarded-For': '100.101.102.103' });
      await pair('Di’s Pixel');
      // A wrong code pairs nothing and reports nothing.
      await requestJson(server, 'POST', '/pair/exchange', { secret: 'guess', label: 'Ben’s Pixel' });
    } finally {
      setPairingAnalytics(null);
    }

    expect(sent).toEqual([
      ['pairing_completed', { device: 'phone', route: 'lan' }],
      ['pairing_completed', { device: 'phone', route: 'relay' }],
      ['pairing_completed', { device: 'phone', route: 'tailscale' }],
      ['pairing_completed', { device: 'phone', route: 'other' }],
    ]);
  });

  it('previews a one-time code without spending it, and locks out a source that guesses', async () => {
    const config = createEnabledRemoteConfig();
    const exchange = new PairingExchange({ addClient: async (record) => { config.host.clients.push(record); } });
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(config), {
      pairing: {
        exchange: (request) => exchange.exchange(request),
        preview: async ({ secret, source }) => {
          const checked = exchange.check(secret, source);
          return checked.ok ? { ok: true, group: [{ id: 'studiostudiostud', name: 'Studio Mac' }], expiresAt: checked.expiresAt } : checked;
        },
        forwardedClient: () => null,
      },
    });
    activeServers.push(server);
    await server.start();
    const { secret, expiresAt } = exchange.createSecret('1h');

    await expect(requestJson(server, 'POST', '/pair/preview', { secret }))
      .resolves.toEqual({ statusCode: 200, body: { ok: true, group: [{ id: 'studiostudiostud', name: 'Studio Mac' }], expiresAt } });
    await expect(requestJson(server, 'POST', '/pair/exchange', { secret, label: 'Ana’s iPhone' })).resolves.toMatchObject({ statusCode: 200 });
    await expect(requestJson(server, 'POST', '/pair/preview', { secret }))
      .resolves.toMatchObject({ statusCode: 410, body: { error: { code: 'ERR_PAIRING_CODE_USED' } } });

    for (let attempt = 0; attempt < 5; attempt += 1) await requestJson(server, 'POST', '/pair/preview', { secret: `guess-${attempt}` });
    await expect(requestJson(server, 'POST', '/pair/preview', { secret: exchange.createSecret().secret }))
      .resolves.toMatchObject({ statusCode: 429, body: { error: { code: 'ERR_PAIRING_LOCKED' } } });
  });

  it('answers a linked computer\'s renewal at /pair/renew without a token, by POST only', async () => {
    const asked: Array<{ body: JsonValue; source: string }> = [];
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(createEnabledRemoteConfig()), {
      pairing: {
        exchange: async () => ({ ok: false, status: 400, code: 'ERR_PAIRING_BAD_REQUEST', message: 'no' }),
        preview: async () => ({ ok: false, status: 400, code: 'ERR_PAIRING_BAD_REQUEST', message: 'no' }),
        renew: async (request) => {
          asked.push(request);
          return { ok: true, challenge: 'fresh' };
        },
        forwardedClient: () => null,
      },
    });
    activeServers.push(server);
    await server.start();

    await expect(requestJson(server, 'POST', '/pair/renew', {})).resolves.toEqual({ statusCode: 200, body: { ok: true, challenge: 'fresh' } });
    expect(asked).toEqual([{ body: {}, source: expect.any(String) }]);
    await expect(requestJson(server, 'GET', '/pair/renew')).resolves.toMatchObject({ statusCode: 405 });
  });

  it('accepts browser invoke auth metadata from a simple request body', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('sessions:get-all', async () => [{ id: 'session-1' }]);

    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    await expect(requestJson(server, 'POST', '/invoke', {
      channel: 'sessions:get-all',
      args: [],
      token: 'secret-token',
      runtimeId: 'browser-runtime-1',
      clientLabel: 'Pane PWA on iPhone',
    }, undefined, {
      'Content-Type': 'text/plain;charset=UTF-8',
    })).resolves.toEqual({
      statusCode: 200,
      body: {
        ok: true,
        result: [{ id: 'session-1' }],
      },
    });
  });

  it('scopes terminal visibility invokes to the authenticated remote runtime', async () => {
    const registry = new PaneCommandRegistry();
    const handler = vi.fn(async () => ({ ok: true }));
    registry.register('terminal:setVisibility', handler);

    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    await expect(requestJson(server, 'POST', '/invoke', {
      channel: 'terminal:setVisibility',
      args: ['panel-1', true, 'renderer-viewer-1'],
    }, 'secret-token', {
      'X-Pane-Remote-Runtime-Id': 'runtime-1',
    })).resolves.toMatchObject({
      statusCode: 200,
      body: { ok: true },
    });

    expect(handler).toHaveBeenCalledWith(
      'panel-1',
      true,
      'remote:client-1:runtime-1:viewer:renderer-viewer-1',
    );
  });

  it.each([
    ['a client that names its screen', { viewerId: 'page-1', claim: false, label: 'forged', force: true },
      { viewerId: 'remote:client-1:runtime-1:viewer:page-1', claim: false, force: true }],
    ['a client that claims the size', { viewerId: 'page-1', claim: true },
      { viewerId: 'remote:client-1:runtime-1:viewer:page-1', claim: true, force: false }],
    // Older clients name no screen: their connection stands for it, and every resize is a use.
    ['an older client', undefined, { viewerId: 'remote:client-1:runtime-1', claim: true, force: false }],
    ['an older client forcing a redraw', { force: true }, { viewerId: 'remote:client-1:runtime-1', claim: true, force: true }],
  ])('says whose screen a resize comes from, for %s', async (_name, options, expected) => {
    const registry = new PaneCommandRegistry();
    const handler = vi.fn(async () => null);
    registry.register('terminal:resize', handler);
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    await requestJson(server, 'POST', '/invoke', {
      channel: 'terminal:resize',
      args: options ? ['panel-1', 48, 27, options] : ['panel-1', 48, 27],
    }, 'secret-token', { 'X-Pane-Remote-Runtime-Id': 'runtime-1', 'X-Pane-Client-Device-Label': 'iPhone' });

    expect(handler).toHaveBeenCalledWith('panel-1', 48, 27, { ...expected, label: 'iPhone' });
  });

  it('scopes terminal acknowledgements to the authenticated remote runtime', async () => {
    const registry = new PaneCommandRegistry();
    const handler = vi.fn(async () => ({ ok: true }));
    registry.register('terminal:ack', handler);

    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    await expect(requestJson(server, 'POST', '/invoke', {
      channel: 'terminal:ack',
      args: ['panel-1', 42, 'renderer-viewer-1'],
    }, 'secret-token', {
      'X-Pane-Remote-Runtime-Id': 'runtime-1',
    })).resolves.toMatchObject({
      statusCode: 200,
      body: { ok: true },
    });

    expect(handler).toHaveBeenCalledWith(
      'panel-1',
      42,
      'remote:client-1:runtime-1:viewer:renderer-viewer-1',
    );
  });

  it('scopes browser terminal visibility invokes to the body runtime id', async () => {
    const registry = new PaneCommandRegistry();
    const handler = vi.fn(async () => ({ ok: true }));
    registry.register('terminal:setVisibility', handler);

    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    await expect(requestJson(server, 'POST', '/invoke', {
      channel: 'terminal:setVisibility',
      args: ['panel-1', true, 'renderer-viewer-1'],
      token: 'secret-token',
      runtimeId: 'browser-runtime-1',
    }, undefined, {
      'Content-Type': 'text/plain;charset=UTF-8',
    })).resolves.toMatchObject({
      statusCode: 200,
      body: { ok: true },
    });

    expect(handler).toHaveBeenCalledWith(
      'panel-1',
      true,
      'remote:client-1:browser-runtime-1:viewer:renderer-viewer-1',
    );
  });

  it('rejects invoke requests without bearer auth', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('sessions:get-all', async () => []);

    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    await expect(requestJson(server, 'POST', '/invoke', {
      channel: 'sessions:get-all',
      args: [],
    })).resolves.toEqual({
      statusCode: 401,
      body: {
        ok: false,
        statusCode: 401,
        error: {
          message: 'Remote daemon bearer token is required',
          code: 'ERR_REMOTE_DAEMON_AUTH_REQUIRED',
        },
      },
    });
  });

  it('allows unauthenticated remote requests when pairing is disabled', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('sessions:get-all', async () => [{ id: 'session-1' }]);

    const server = new PaneRemoteHttpApiServer(
      registry,
      createConfigManagerStub(createEnabledRemoteConfig({ pairingRequired: false })),
    );
    activeServers.push(server);
    await server.start();

    await expect(requestJson(server, 'POST', '/invoke', {
      channel: 'sessions:get-all',
      args: [],
    })).resolves.toEqual({
      statusCode: 200,
      body: {
        ok: true,
        result: [{ id: 'session-1' }],
      },
    });

    const stream = await openEventStream(server);
    const readyEvent = await stream.nextEvent();
    expect(readyEvent.event).toBe('ready');

    stream.close();
  });

  it('exposes an unauthenticated health endpoint for hosted readiness checks', async () => {
    const registry = new PaneCommandRegistry();
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    await expect(requestJson(server, 'GET', '/health')).resolves.toEqual({
      statusCode: 200,
      body: {
        ok: true,
        status: 'ready',
        transport: 'http+sse',
      },
    });
  });

  it('supports browser CORS preflights for PWA remote clients', async () => {
    const registry = new PaneCommandRegistry();
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    await expect(requestRaw(server, 'OPTIONS', '/invoke', {
      Origin: 'http://localhost:5757',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type,x-pane-remote-runtime-id,x-pane-remote-client-label',
    })).resolves.toMatchObject({
      statusCode: 204,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': expect.stringContaining('Authorization'),
      },
      body: '',
    });

    await expect(requestRaw(server, 'GET', '/health', {
      Origin: 'http://localhost:5757',
    })).resolves.toMatchObject({
      statusCode: 200,
      headers: {
        'access-control-allow-origin': '*',
      },
    });
  });

  it('rejects oversized invoke request bodies with a client error', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('sessions:get-all', async () => []);

    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    const oversizedArgs = ['x'.repeat(1024 * 1024)];
    await expect(requestJson(server, 'POST', '/invoke', {
      channel: 'sessions:get-all',
      args: oversizedArgs,
      token: 'secret-token',
    })).resolves.toEqual({
      statusCode: 413,
      body: {
        ok: false,
        error: {
          message: 'Remote daemon request body exceeds the 1 MB limit',
          code: 'ERR_REMOTE_DAEMON_REQUEST_TOO_LARGE',
        },
      },
    });
  });

  it('allows larger invoke bodies after header authentication', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('sessions:get-all', async (value) => decodeBoundary(value, boundary.string).length);

    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    const largeArg = 'x'.repeat(1024 * 1024);
    await expect(requestJson(server, 'POST', '/invoke', {
      channel: 'sessions:get-all',
      args: [largeArg],
    }, 'secret-token')).resolves.toEqual({
      statusCode: 200,
      body: {
        ok: true,
        result: largeArg.length,
      },
    });
  });

  it('streams a ready event and daemon-owned runtime events over SSE', async () => {
    const registry = new PaneCommandRegistry();
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    const stream = await openEventStream(server, 'secret-token', {
      'X-Pane-Client-Device-Label': 'Parsas MacBook Air',
    });
    const readyEvent = await stream.nextEvent();
    expect(readyEvent.event).toBe('ready');
    expect(JSON.parse(readyEvent.data.join('\n'))).toMatchObject({
      replay: 'none',
      resync: 'refetch-state-after-reconnect',
    });

    const heartbeatEvent = await stream.nextEvent();
    expect(heartbeatEvent.event).toBe('heartbeat');
    expect(JSON.parse(heartbeatEvent.data.join('\n'))).toEqual({
      timestamp: expect.any(String),
    });
    expect(server.getConnectedClients()).toMatchObject([{
      clientId: 'client-1',
      label: 'Mac mini',
      deviceLabel: 'Parsas MacBook Air',
      remoteAddress: expect.any(String),
      connectedAt: expect.any(String),
    }]);

    server.getEventSink().send('session:created', {
      id: 'session-1',
      omitted: undefined,
      timestamp: new Date('2026-08-17T00:00:00.000Z'),
    });

    const daemonEvent = await stream.nextEvent();
    expect(daemonEvent.event).toBe('daemon-event');
    expect(JSON.parse(daemonEvent.data.join('\n'))).toEqual({
      channel: 'session:created',
      args: [{
        id: 'session-1',
        timestamp: '2026-08-17T00:00:00.000Z',
      }],
      timestamp: expect.any(String),
    });

    stream.close();
    await waitFor(() => server.getConnectedClients().length === 0);
  });

  it('has a subscriber for port changes only while a client event stream is open', async () => {
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();
    expect(server.hasEventSubscriber('ports:changed')).toBe(false);

    const stream = await openEventStream(server, 'secret-token');
    await stream.nextEvent();
    expect(server.hasEventSubscriber('ports:changed')).toBe(true);
    expect(server.hasEventSubscriber('not-a-daemon-event')).toBe(false);

    stream.close();
    await waitFor(() => !server.hasEventSubscriber('ports:changed'));
  });

  it('names this host on the ready event and counts a paired desktop naming itself as reading its cards while its stream is open', async () => {
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), {
      getConfig: () => ({ remoteDaemon: createEnabledRemoteConfig(), machineId: 'mini-install' }),
    });
    activeServers.push(server);
    await server.start();

    const stream = await openEventStream(server, 'secret-token', { 'X-Pane-Machine-Id': 'book-install' });
    const ready = await stream.nextEvent();
    expect(JSON.parse(ready.data.join('\n'))).toMatchObject({ machineId: 'mini-install' });
    expect(readingMachines.has('book-install')).toBe(true);

    stream.close();
    await waitFor(() => !readingMachines.has('book-install'));
  });

  it('counts a phone\'s stream as someone looking at this computer, and a saved machine\'s Notify stream not', async () => {
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();
    const before = remoteEventStreams.count();

    const savedMachine = await openEventStream(server, 'secret-token', { 'X-Pane-Machine-Id': 'book-install' });
    await savedMachine.nextEvent();
    expect(remoteEventStreams.count()).toBe(before);

    const phone = await openEventStream(server, 'secret-token', { 'X-Pane-Remote-Runtime-Id': 'phone-runtime' });
    await phone.nextEvent();
    expect(remoteEventStreams.count()).toBe(before + 1);

    savedMachine.close();
    phone.close();
    await waitFor(() => server.getConnectedClients().length === 0);
    expect(remoteEventStreams.count()).toBe(before);
  });

  it('counts the phone app\'s open stream as the person being active, and no other client\'s', async () => {
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    // A script on the same token: no stream of its own to end the claim, so it can't make one.
    const other = await openEventStream(server, 'secret-token', { 'X-Pane-Remote-Runtime-Id': 'script' });
    await other.nextEvent();
    await requestJson(server, 'POST', '/invoke', { channel: 'presence:active', args: [true] }, 'secret-token', { 'X-Pane-Remote-Runtime-Id': 'script' });
    expect(personPresence.isActive()).toBe(false);

    const phone = await openEventStream(server, 'secret-token', { 'X-Pane-Remote-Runtime-Id': 'phone', 'X-Pane-Client-Label': 'Pane for iOS' });
    await phone.nextEvent();
    expect(personPresence.isActive()).toBe(true);
    other.close();
    phone.close();
    await vi.waitFor(() => expect(personPresence.isActive()).toBe(false), { timeout: 7_000 });
  }, 15_000);

  it('counts a phone for a minute after it connects or a screen on it is used, though its connection never closes', async () => {
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();
    // Only the clocks: the server and its sockets run on real timers.
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    try {
      const phone = { 'X-Pane-Remote-Runtime-Id': 'phone', 'X-Pane-Client-Label': 'Pane for iOS' };
      const send = (channel: string, args: JsonValue[]) => requestJson(server, 'POST', '/invoke', { channel, args }, 'secret-token', phone);
      const stream = await openEventStream(server, 'secret-token', phone);
      await stream.nextEvent();
      vi.advanceTimersByTime(50_000);
      await send('terminal:setVisibility', ['tab', true, 'viewer']);
      vi.advanceTimersByTime(50_000);
      expect(personPresence.isActive()).toBe(true);

      // A widget refresh, and a terminal leaving the screen, both come from the background too.
      await send('mobile:status-history', []);
      await send('terminal:setVisibility', ['tab', false, 'viewer']);
      vi.advanceTimersByTime(11_000);
      expect(personPresence.isActive()).toBe(false);
      stream.close();
      await waitFor(() => server.getConnectedClients().length === 0);
      await send('terminal:setVisibility', ['tab', true, 'viewer']);
      expect(personPresence.isActive()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a phone\'s new connection replace its dead one, on another address too', async () => {
    const servers = [0, 1].map(() => new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(createEnabledRemoteConfig())));
    activeServers.push(...servers);
    await Promise.all(servers.map(server => server.start()));
    const phone = { 'X-Pane-Remote-Runtime-Id': 'phone', 'X-Pane-Client-Label': 'Pane for iOS' };
    const dead = await openEventStream(servers[0], 'secret-token', phone);
    await dead.nextEvent();
    const live = await openEventStream(servers[1], 'secret-token', phone);
    await live.nextEvent();
    live.close();
    await vi.waitFor(() => expect(personPresence.isActive()).toBe(false), { timeout: 7_000 });
    dead.close();
  }, 15_000);

  it('gzips the event stream for clients that accept it and still delivers each event immediately', async () => {
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    const plainStream = await openEventStream(server, 'secret-token');
    expect(plainStream.contentEncoding).toBeUndefined();
    plainStream.close();

    const stream = await openEventStream(server, 'secret-token', { 'Accept-Encoding': 'gzip, deflate, br' });
    expect(stream.contentEncoding).toBe('gzip');
    expect((await stream.nextEvent()).event).toBe('ready');
    expect((await stream.nextEvent()).event).toBe('heartbeat');

    server.getEventSink().send('terminal:output', { sessionId: 'session-1', panelId: 'panel-1', output: 'hello\r\n' });
    const daemonEvent = await stream.nextEvent();
    expect(JSON.parse(daemonEvent.data.join('\n'))).toMatchObject({
      channel: 'terminal:output',
      args: [{ sessionId: 'session-1', panelId: 'panel-1', output: 'hello\r\n' }],
    });
    stream.close();
  });

  it('gzips large invoke results only for clients that accept gzip', async () => {
    const registry = new PaneCommandRegistry();
    const sessions = Array.from({ length: 50 }, (_, index) => ({ id: `session-${index}`, name: `Pane ${index}` }));
    registry.register('sessions:get-all', async () => sessions);
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();
    const address = server.getAddress();
    if (!address) throw new Error('Remote HTTP API server is not listening');

    const invoke = (headers: Record<string, string>) => new Promise<http.IncomingMessage & { raw: Buffer }>((resolve, reject) => {
      const request = http.request({
        host: address.host,
        port: address.port,
        path: '/invoke',
        method: 'POST',
        headers: { Authorization: 'Bearer secret-token', 'Content-Type': 'application/json', ...headers },
      }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve(Object.assign(response, { raw: Buffer.concat(chunks) })));
      });
      activeRequests.add(request);
      request.once('error', reject);
      request.end(JSON.stringify({ channel: 'sessions:get-all', args: [] }));
    });

    const plain = await invoke({});
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(plain.raw.toString('utf8'))).toEqual({ ok: true, result: sessions });

    const compressed = await invoke({ 'Accept-Encoding': 'gzip, deflate, br' });
    expect(compressed.headers['content-encoding']).toBe('gzip');
    expect(compressed.raw.length).toBeLessThan(plain.raw.length);
    expect(JSON.parse(zlib.gunzipSync(compressed.raw).toString('utf8'))).toEqual({ ok: true, result: sessions });
  });

  it('strips duplicate buffers from remote terminal:getState responses', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('terminal:getState', async (panelId: string) => (
      panelId === 'alt'
        ? {
            isInitialized: true,
            isAlternateScreen: true,
            scrollbackBuffer: 'unused-raw-scrollback',
            alternateScreenBuffer: 'unused-raw-alt',
            serializedBuffer: '\x1b[?1049hLIVE_FRAME',
          }
        : {
            isInitialized: true,
            isAlternateScreen: false,
            scrollbackBuffer: 'normal-scrollback',
            alternateScreenBuffer: 'stale-alt',
          }
    ));
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    const altRes = await requestJson(server, 'POST', '/invoke', { channel: 'terminal:getState', args: ['alt'] }, 'secret-token');
    expect(altRes.statusCode).toBe(200);
    expect(altRes.body).toEqual({
      ok: true,
      result: {
        isInitialized: true,
        isAlternateScreen: true,
        scrollbackBuffer: '',
        alternateScreenBuffer: '',
        serializedBuffer: '\x1b[?1049hLIVE_FRAME',
      },
    });

    const normalRes = await requestJson(server, 'POST', '/invoke', { channel: 'terminal:getState', args: ['normal'] }, 'secret-token');
    expect(normalRes.statusCode).toBe(200);
    expect(normalRes.body).toEqual({
      ok: true,
      result: {
        isInitialized: true,
        isAlternateScreen: false,
        scrollbackBuffer: 'normal-scrollback',
        alternateScreenBuffer: '',
      },
    });
  });

  it('scopes SSE terminal:output to visible panels once a client reports terminal visibility', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('terminal:setVisibility', async () => true);
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    const stream = await openEventStream(server, 'secret-token', { 'X-Pane-Remote-Runtime-Id': 'scoped-runtime' });
    expect((await stream.nextEvent()).event).toBe('ready');
    expect((await stream.nextEvent()).event).toBe('heartbeat');

    // Mark only panel-visible as visible for this runtime.
    const vis = await requestJson(
      server,
      'POST',
      '/invoke',
      { channel: 'terminal:setVisibility', args: ['panel-visible', true, 'v1'], runtimeId: 'scoped-runtime' },
      'secret-token',
    );
    expect(vis.statusCode).toBe(200);

    server.getEventSink().send('terminal:output', { sessionId: 's1', panelId: 'panel-hidden', output: 'should-not-arrive' });
    server.getEventSink().send('terminal:output', { sessionId: 's1', panelId: 'panel-visible', output: 'must-arrive' });

    const received = await stream.nextEvent();
    expect(JSON.parse(received.data.join('\n'))).toMatchObject({
      channel: 'terminal:output',
      args: [{ sessionId: 's1', panelId: 'panel-visible', output: 'must-arrive' }],
    });
    stream.close();
  });

  it('never serializes terminal output that no connected client is viewing', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('terminal:setVisibility', async () => true);
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();
    const stream = await openEventStream(server, 'secret-token', { 'X-Pane-Remote-Runtime-Id': 'phone' });
    await stream.nextEvent();
    await stream.nextEvent();
    const output = (panelId: string) => {
      const toJSON = vi.fn(() => ({ panelId, output: 'x' }));
      server.getEventSink().send('terminal:output', { panelId, toJSON });
      return toJSON;
    };

    expect(output('panel-hidden')).toHaveBeenCalledTimes(1);
    expect(JSON.parse((await stream.nextEvent()).data.join('\n'))).toMatchObject({ args: [{ panelId: 'panel-hidden' }] });

    await requestJson(server, 'POST', '/invoke', { channel: 'terminal:setVisibility', args: ['panel-visible', true, 'v1'], runtimeId: 'phone' }, 'secret-token');
    expect(output('panel-hidden')).not.toHaveBeenCalled();
    expect(output('panel-visible')).toHaveBeenCalledTimes(1);
    expect(JSON.parse((await stream.nextEvent()).data.join('\n'))).toMatchObject({ args: [{ panelId: 'panel-visible' }] });
    stream.close();
  });

  it('sends each access level its own form of an event, and drops a revoked client without sending it', async () => {
    const config = createEnabledRemoteConfig();
    const createdAt = '2026-12-01T00:00:00.000Z';
    config.host.clients.push(
      { id: 'reader', label: 'Reader', createdAt, access: 'read', tokenHash: hashDeviceToken('pane_read_reader', 'read') },
      { id: 'revoked', label: 'Revoked', createdAt, tokenHash: hashRemoteDaemonToken('revoked-token') },
    );
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(config));
    activeServers.push(server);
    await server.start();
    const full = await openEventStream(server, 'secret-token');
    const reader = await openEventStream(server, 'pane_read_reader');
    const revoked = await openEventStream(server, 'revoked-token');
    for (const stream of [full, reader, revoked]) {
      expect((await stream.nextEvent()).event).toBe('ready');
      expect((await stream.nextEvent()).event).toBe('heartbeat');
    }
    config.host.clients.pop();

    const sink = server.getEventSink();
    sink.send('notes:changed', { note: 'private' });
    sink.send('terminal:size', { panelId: 'panel-1', cols: 80, rows: 24, viewerId: 'someone', at: new Date(0), gone: undefined }, undefined);

    const envelope = (channel: string, args: JsonValue[]) => ({ channel, args, timestamp: expect.any(String) });
    expect(JSON.parse((await full.nextEvent()).data.join('\n'))).toStrictEqual(envelope('notes:changed', [{ note: 'private' }]));
    expect(JSON.parse((await full.nextEvent()).data.join('\n')))
      .toStrictEqual(envelope('terminal:size', [{ panelId: 'panel-1', cols: 80, rows: 24, viewerId: 'someone', at: '1970-01-01T00:00:00.000Z' }, null]));
    expect(JSON.parse((await reader.nextEvent()).data.join('\n')))
      .toStrictEqual(envelope('terminal:size', [{ panelId: 'panel-1', cols: 80, rows: 24, viewerId: '' }]));
    await revoked.ended;
    await expect(revoked.nextEvent(50)).rejects.toThrow('Timed out');
    expect(server.getConnectedClients()).toHaveLength(2);

    const cyclic: object[] = [];
    cyclic.push(cyclic);
    expect(() => sink.send('notes:changed', cyclic)).toThrow('circular');
    expect(() => sink.send('notes:changed', { count: 1n })).toThrow('BigInt');
    sink.send('notes:changed', { note: 'after' });
    expect(JSON.parse((await full.nextEvent()).data.join('\n'))).toStrictEqual(envelope('notes:changed', [{ note: 'after' }]));
  });

  it('never serializes an event whose only client may not see it or was revoked', async () => {
    const config = createEnabledRemoteConfig();
    config.host.clients = [
      { id: 'reader', label: 'Reader', createdAt: '2026-12-01T00:00:00.000Z', access: 'read', tokenHash: hashDeviceToken('pane_read_reader', 'read') },
    ];
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(config));
    activeServers.push(server);
    await server.start();
    const reader = await openEventStream(server, 'pane_read_reader');
    await reader.nextEvent();
    await reader.nextEvent();
    const toJSON = vi.fn(() => ({ panelId: 'panel-1', output: 'x' }));

    server.getEventSink().send('notes:changed', { toJSON });
    expect(toJSON).not.toHaveBeenCalled();
    expect(server.getConnectedClients()).toHaveLength(1);

    server.getEventSink().send('terminal:output', { panelId: 'panel-1', toJSON });
    expect(toJSON).toHaveBeenCalledTimes(1);
    expect(JSON.parse((await reader.nextEvent()).data.join('\n'))).toMatchObject({ channel: 'terminal:output' });

    config.host.clients.pop();
    server.getEventSink().send('terminal:output', { panelId: 'panel-1', toJSON });
    expect(toJSON).toHaveBeenCalledTimes(1);
    expect(server.getConnectedClients()).toHaveLength(0);
    await reader.ended;
    await expect(reader.nextEvent(50)).rejects.toThrow('Timed out');
  });

  describe('terminal output for several viewers', () => {
    const DESK = { token: 'secret-token', runtime: 'desk' };
    const PHONE = { token: 'secret-token', runtime: 'phone' };
    const READER = { token: 'pane_read_reader', runtime: 'reader' };

    async function startViewers() {
      const registry = new PaneCommandRegistry();
      registry.register('terminal:setVisibility', async () => true);
      const remoteConfig = createEnabledRemoteConfig();
      remoteConfig.host.clients.push({ ...remoteConfig.host.clients[0], id: 'reader', access: 'read', tokenHash: hashDeviceToken('pane_read_reader', 'read') });
      const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(remoteConfig));
      activeServers.push(server);
      await server.start();

      return {
        remoteConfig,
        server,
        async open({ token, runtime }: typeof DESK) {
          const stream = await openEventStream(server, token, { 'X-Pane-Remote-Runtime-Id': runtime });
          expect((await stream.nextEvent()).event).toBe('ready');
          expect((await stream.nextEvent()).event).toBe('heartbeat');
          return stream;
        },
        async show({ token, runtime }: typeof DESK, panelId: string, visible: boolean, viewer = 'v1') {
          const answer = await requestJson(server, 'POST', '/invoke', { channel: 'terminal:setVisibility', args: [panelId, visible, viewer], runtimeId: runtime }, token);
          expect(answer.statusCode).toBe(200);
        },
        print(panelId: string, output: string) {
          server.getEventSink().send('terminal:output', { sessionId: 's1', panelId, output });
        },
        /** Every stream receives output that names no panel, so it marks the end of what came before. */
        printWithoutPanel(data: string) {
          server.getEventSink().send('terminal:output', { sessionId: 's1', data });
        },
      };
    }

    const eventSchema = boundary.object({
      channel: boundary.literal('terminal:output'),
      args: boundary.array(boundary.object({ output: boundary.optional(boundary.string), data: boundary.optional(boundary.string) })),
    });

    async function receivedUntilEnd(stream: TestEventStream): Promise<string[]> {
      const received: string[] = [];
      for (;;) {
        const [{ output, data }] = decodeBoundary(JSON.parse((await stream.nextEvent()).data.join('\n')), eventSchema).args;
        if (data === 'end') return received;
        received.push(output ?? data ?? '');
      }
    }

    it('sends each stream the panels it shows, and everything to a stream with no reported panels', async () => {
      const { open, show, print, printWithoutPanel } = await startViewers();
      const desk = await open(DESK);
      const phone = await open(PHONE);
      const reader = await open(READER);
      const legacy = await open({ token: 'secret-token', runtime: 'legacy' });
      await show(DESK, 'one', true);
      await show(PHONE, 'two', true);
      await show(READER, 'two', true);

      print('one', 'first');
      print('two', 'second');
      print('nobody', 'third');
      printWithoutPanel('script');
      printWithoutPanel('end');

      expect(await receivedUntilEnd(desk)).toEqual(['first', 'script']);
      expect(await receivedUntilEnd(phone)).toEqual(['second', 'script']);
      // A read-only device's reports are answered without being recorded, so it gets every panel.
      expect(await receivedUntilEnd(reader)).toEqual(['first', 'second', 'third', 'script']);
      expect(await receivedUntilEnd(legacy)).toEqual(['first', 'second', 'third', 'script']);
    });

    it('follows a second view of the same runtime as it opens and closes', async () => {
      const { open, show, print, printWithoutPanel } = await startViewers();
      const desk = await open(DESK);
      await show(DESK, 'one', true);

      print('two', 'before');
      await show(DESK, 'two', true, 'v2');
      print('two', 'open');
      print('one', 'still shown');
      await show(DESK, 'two', false, 'v2');
      print('two', 'closed');
      await show(DESK, 'one', false);
      print('one', 'closed too');
      printWithoutPanel('end');

      expect(await receivedUntilEnd(desk)).toEqual(['open', 'still shown']);
    });

    it('ends a revoked stream at the next output it would have received', async () => {
      const { server, remoteConfig, open, show, print, printWithoutPanel } = await startViewers();
      const desk = await open(DESK);
      const reader = await open(READER);
      await show(DESK, 'one', true);
      remoteConfig.host.clients = remoteConfig.host.clients.filter(client => client.id !== 'reader');

      print('one', 'private');
      printWithoutPanel('end');

      await reader.ended;
      await expect(reader.nextEvent(50)).rejects.toThrow('Timed out waiting for SSE event');
      expect(await receivedUntilEnd(desk)).toEqual(['private']);
      expect(server.getConnectedClients()).toHaveLength(1);
    });
  });

  it('keeps a runtime\'s terminal viewers when its stale stream closes after it reconnected', async () => {
    const clearViewers = vi.spyOn(terminalPanelManager, 'clearVisibilityViewersByPrefix').mockImplementation(() => undefined);
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();
    const runtime = { 'X-Pane-Remote-Runtime-Id': 'phone-runtime' };

    try {
      // A half-open stream the phone gave up on, and the stream it reconnected with.
      const stale = await openEventStream(server, 'secret-token', runtime);
      const live = await openEventStream(server, 'secret-token', runtime);
      await waitFor(() => server.getConnectedClients().length === 2);

      stale.close();
      await waitFor(() => server.getConnectedClients().length === 1);
      expect(clearViewers).not.toHaveBeenCalled();

      live.close();
      await waitFor(() => server.getConnectedClients().length === 0);
      expect(clearViewers.mock.calls).toEqual([['remote:client-1:phone-runtime']]);
    } finally {
      clearViewers.mockRestore();
    }
  });

  it('accepts browser SSE auth metadata from query params', async () => {
    const registry = new PaneCommandRegistry();
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    const stream = await openEventStream(
      server,
      undefined,
      undefined,
      '/events?access_token=secret-token&runtime_id=browser-runtime-1&client_label=Pane%20PWA%20on%20iPhone',
    );
    const readyEvent = await stream.nextEvent();
    expect(readyEvent.event).toBe('ready');

    const heartbeatEvent = await stream.nextEvent();
    expect(heartbeatEvent.event).toBe('heartbeat');
    expect(server.getConnectedClients()).toMatchObject([{
      clientId: 'client-1',
      label: 'Mac mini',
      remoteAddress: expect.any(String),
      connectedAt: expect.any(String),
    }]);

    stream.close();
    await waitFor(() => server.getConnectedClients().length === 0);
  });

  it('checks browser SSE auth without registering a connected client', async () => {
    const registry = new PaneCommandRegistry();
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    await expect(requestRaw(
      server,
      'GET',
      '/events?access_token=secret-token&runtime_id=browser-runtime-1&client_label=Pane%20PWA%20on%20iPhone&auth_check=1',
    )).resolves.toMatchObject({
      statusCode: 204,
      body: '',
    });
    expect(server.getConnectedClients()).toEqual([]);
  });

  it('filters non-daemon events from the remote SSE stream', async () => {
    const registry = new PaneCommandRegistry();
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();

    const stream = await openEventStream(server, 'secret-token');
    await stream.nextEvent();
    await stream.nextEvent();

    server.getEventSink().send('version:update-available', { version: '1.2.3' });
    await expect(stream.nextEvent(100)).rejects.toThrow('Timed out waiting for SSE event');

    stream.close();
  });

  it.each([true, false])('drops SSE subscribers when their token rotates (pairing required locally: %s)', async pairingRequired => {
    const registry = new PaneCommandRegistry();
    const remoteConfig = createEnabledRemoteConfig({ pairingRequired });
    remoteConfig.relay = { enabled: false };
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(remoteConfig));
    activeServers.push(server);
    await server.start();

    // A page on another origin always needs its token, even when local clients can connect without one.
    const stream = await openEventStream(server, 'secret-token', { Origin: 'https://example.com' });
    await stream.nextEvent();
    await stream.nextEvent();

    remoteConfig.host.clients = [{
      ...remoteConfig.host.clients[0],
      tokenHash: hashRemoteDaemonToken('rotated-token'),
    }];

    server.getEventSink().send('session:created', { id: 'session-1' });
    await expect(stream.nextEvent(100)).rejects.toThrow('Timed out waiting for SSE event');

    stream.close();
  });

  it('refuses direct loopback HTTP when config disables insecure loopback mode', async () => {
    const registry = new PaneCommandRegistry();
    const server = new PaneRemoteHttpApiServer(
      registry,
      createConfigManagerStub(createEnabledRemoteConfig({ allowInsecureHttpOnLoopback: false })),
    );

    await expect(server.start()).rejects.toThrow('Remote daemon HTTP API loopback transport is disabled by config');
  });

  it('refuses direct HTTP on non-loopback listen hosts', async () => {
    const registry = new PaneCommandRegistry();
    const server = new PaneRemoteHttpApiServer(
      registry,
      createConfigManagerStub(createEnabledRemoteConfig({ listenHost: '0.0.0.0' })),
    );

    await expect(server.start()).rejects.toThrow(
      'Remote daemon direct HTTP only supports loopback listen hosts; keep listenHost on 127.0.0.1, ::1, or localhost and expose it through an SSH tunnel, Tailscale/VPN, or a reverse proxy.',
    );
  });
});

describe('QR-paired phones and linked computers', () => {
  // Real computer ids and key fingerprints: the id is the first 80 bits of the fingerprint, in base32.
  const STUDIO = { id: 'kqyutsssbsalgvyf', name: 'Studio Mac', domain: 'runpane.net', address: 'https://kqyutsssbsalgvyf.runpane.net', local: [], fingerprint: 'VDFJylIMgLNXBfifCTjEhM6xs4EiuRSX7-xqISiCiWk' };
  const ROGUE = { id: 'jkbgxxed5x35pv6o', name: 'Totally your laptop', domain: 'runpane.net', address: 'https://jkbgxxed5x35pv6o.runpane.net', local: [], fingerprint: 'SoJr3IPt99fXzhVYcdF9L_FH_TlSBJ7Rv-Xy_e5b-1g' };
  const BUILD_BOX = { id: 'q5j35n3lgltya74u', name: 'Build Box', domain: 'runpane.net', address: 'https://q5j35n3lgltya74u.runpane.net', local: [], fingerprint: 'h1O-t2sy54B_lBiz16e7PmqNnHCkiRt-_yW5pJDj4C8' };
  const LAPTOP = { id: 'dohp3zsqmo4uk2kn', name: 'Travel Laptop', domain: 'runpane.net', address: 'https://dohp3zsqmo4uk2kn.runpane.net', local: [], fingerprint: 'G4795lBjuUVpTRcds0IPBq5CcLguVvcUvt3LbgEP4j0' };

  /**
   * This computer, with a QR-paired phone (`phone-token`) and Studio Mac linked by an earlier scan
   * (`studio-token` calls here; the profile calls Studio Mac). `call` answers for Studio Mac.
   */
  async function startComputer(options: { phoneId?: string; linked?: Array<typeof STUDIO> } = {}) {
    const remote = createEnabledRemoteConfig();
    const phone: RemoteDaemonClientRecord = {
      id: 'phone-ana',
      label: 'Ana’s iPhone',
      createdAt: '2026-11-14T00:00:00.000Z',
      tokenHash: hashRemoteDaemonToken('phone-token'),
    };
    if (options.phoneId !== undefined) phone.phoneId = options.phoneId;
    remote.host.clients = [phone, {
      id: 'link-studio',
      label: STUDIO.name,
      createdAt: '2026-11-14T00:00:00.000Z',
      tokenHash: hashRemoteDaemonToken('studio-token'),
      kind: 'computer',
      computerId: STUDIO.id,
    }];
    remote.client.computers = (options.linked ?? [STUDIO]).map((peer) => ({
      id: `relay-${peer.id}`,
      label: peer.name,
      linkedBy: 'Ana’s iPhone',
      routes: [{
        id: `relay:${peer.address}`,
        kind: 'relay',
        source: 'link',
        baseUrl: peer.address,
        token: `token-for-${peer.id}`,
        relay: { computerId: peer.id, fingerprint: peer.fingerprint },
      }],
    }));
    let config: Pick<AppConfig, 'remoteDaemon'> = { remoteDaemon: remote };
    const store = {
      getConfig: () => config,
      updateConfigWith: async (update: (current: AppConfig) => Partial<AppConfig>) => {
        // SAFETY: relay links and the server read and write only remoteDaemon here.
        config = { ...config, ...update(config as AppConfig) };
        return config;
      },
    };
    const registry = new PaneCommandRegistry();
    registry.register('runpane:machine:info', async () => ({ hostname: 'travel-laptop' }));
    registry.register('sessions:get-all', async () => []);
    const server = new PaneRemoteHttpApiServer(registry, store);
    activeServers.push(server);
    const call = vi.fn(async (): Promise<JsonValue | undefined> => null);
    const previews = new RelayPreviews({ id: () => null, domain: () => null, isForwardedPort: () => false, clientActive: () => true });
    const links = new RelayLinks({
      config: store,
      self: () => LAPTOP,
      call,
      disconnect: (ids) => { server.disconnectClients(ids); },
      sharerConfirmed: (id) => confirmedSharers.confirm(id),
      connectedClientIds: () => new Set(),
    });
    const relay = new RelayService({
      settings: () => undefined,
      onSettingsChanged: () => () => {},
      secrets: { read: async () => null, write: async () => {} },
      dataDir: '',
      pairingListener: () => ({ error: 'it is turned off' }),
      previewPort: () => null,
      displayName: () => 'Travel Laptop',
      addClient: async () => {},
    });
    const linking = new ComputerLinking({ links, self: () => LAPTOP, routesReport: () => undefined, post: async () => ({ status: 503, json: null }), call });
    registerRelayCommands(registry, relay, previews, links, linking, store);
    await server.start();
    const invoke = (token: string, channel: string, ...args: JsonValue[]) => requestJson(server, 'POST', '/invoke', { channel, args }, token);
    const mint = async (token: string, peer = ROGUE) => {
      const { body } = await invoke(token, 'relay:client:mint-link', { peer });
      return decodeBoundary(body, boundary.object({ result: boundary.object({ token: boundary.nonEmptyString }) })).result.token;
    };
    return { server, registry, invoke, mint, call, addClient: (record: RemoteDaemonClientRecord) => links.addClient(record) };
  }

  it.each([
    ['relay:client:grant-phone', { label: 'Rogue phone', phoneId: 'pane-native-rogue' }],
    ['relay:client:grant-computer', { peer: ROGUE }],
    ['relay:client:remove-phone', { phoneId: 'pane-native-ana' }],
    ['relay:client:forget-computer', { computerId: STUDIO.id }],
  ])('refuses %s from a paired phone, and changes nothing', async (channel, request) => {
    const computer = await startComputer({ phoneId: 'pane-native-ana' });

    await expect(computer.invoke('phone-token', channel, request))
      .resolves.toMatchObject({ body: { ok: false, error: { code: 'ERR_RELAY_COMPUTER_ONLY' } } });
    await expect(computer.invoke('phone-token', 'sessions:get-all')).resolves.toMatchObject({ statusCode: 200 });
    await expect(computer.invoke('studio-token', 'runpane:machine:info')).resolves.toMatchObject({ statusCode: 200 });
  });

  it.each([
    ['relay:client:mint-link', { peer: ROGUE }, 'ERR_RELAY_PHONE_ONLY'],
    ['relay:client:save-link', { peer: ROGUE, token: 'stolen' }, 'ERR_RELAY_PHONE_ONLY'],
    ['relay:client:grant-computer', { peer: ROGUE }, 'ERR_RELAY_COMPUTER_ONLY'],
    ['relay:client:forget-computer', { computerId: STUDIO.id }, 'ERR_RELAY_COMPUTER_ONLY'],
  ])('refuses %s from paired glasses, and changes nothing', async (channel, request, code) => {
    const computer = await startComputer();
    await computer.addClient({ id: 'glasses-ana', label: 'Ana’s glasses', createdAt: '2026-11-14T00:00:00.000Z', tokenHash: hashRemoteDaemonToken('glasses-token'), kind: 'glasses' });

    await expect(computer.registry.invokeRemote(channel, [request, { clientId: 'glasses-ana' }])).rejects.toMatchObject({ code });
    await expect(computer.registry.invoke('relay:linked-computers', [])).resolves.toEqual([expect.objectContaining({ name: 'Studio Mac' })]);
    await expect(computer.invoke('studio-token', 'runpane:machine:info')).resolves.toMatchObject({ statusCode: 200 });
  });

  it('lets a linked computer link computers, and "Not you? Unlink" on it revokes the links it made', async () => {
    const computer = await startComputer();
    // Build Box says it accepts the token it is called with.
    computer.call.mockResolvedValue({ ...BUILD_BOX, local: [] });
    const minted = await computer.mint('studio-token', BUILD_BOX);
    await expect(computer.invoke('studio-token', 'relay:client:save-link', { peer: BUILD_BOX, token: 'token-for-build-box' })).resolves.toMatchObject({ statusCode: 200 });
    await expect(computer.invoke(minted, 'runpane:machine:info')).resolves.toMatchObject({ statusCode: 200 });
    await expect(computer.registry.invoke('relay:linked-computers', [])).resolves.toEqual([
      expect.objectContaining({ name: 'Studio Mac' }),
      expect.objectContaining({ id: BUILD_BOX.id, name: 'Build Box', token: 'token-for-build-box' }),
    ]);

    await computer.registry.invoke(RELAY_DEVICE_COMMANDS.undoJoin, [{ computerId: STUDIO.id }]);

    await expect(computer.invoke(minted, 'runpane:machine:info'))
      .resolves.toMatchObject({ statusCode: 403, body: { error: { code: 'ERR_REMOTE_DAEMON_AUTH_INVALID' } } });
    await expect(computer.registry.invoke('relay:linked-computers', [])).resolves.toEqual([]);
  });

  it.each([
    ['another relay domain', { ...ROGUE, domain: 'evil.example', address: 'https://jkbgxxed5x35pv6o.evil.example' }],
    ['an address outside its id', { ...ROGUE, address: 'https://kqyutsssbsalgvyf.runpane.net' }],
    ['an address off the relay', { ...ROGUE, address: 'https://evil.example' }],
  ])('refuses to link a peer at %s, and changes nothing', async (_case, peer) => {
    const computer = await startComputer();

    for (const [channel, request] of [['relay:client:mint-link', { peer }], ['relay:client:save-link', { peer, token: 'stolen' }]] as const) {
      await expect(computer.invoke('phone-token', channel, request))
        .resolves.toMatchObject({ body: { ok: false, error: { code: 'ERR_RELAY_LINK_OUTSIDE_DOMAIN', message: expect.stringContaining('runpane.net') } } });
    }
    await expect(computer.registry.invoke('relay:linked-computers', [])).resolves.toEqual([expect.objectContaining({ name: 'Studio Mac' })]);
    await expect(computer.registry.invoke(RELAY_DEVICE_COMMANDS.list, [])).resolves.toEqual([
      expect.objectContaining({ label: 'Ana’s iPhone' }),
      expect.objectContaining({ label: 'Studio Mac' }),
    ]);
  });

  it('refuses to link a peer whose key fingerprint is not the one its id names, so a phone cannot swap the pinned key', async () => {
    const computer = await startComputer();
    const swapped = { ...STUDIO, fingerprint: ROGUE.fingerprint };

    for (const [channel, request] of [['relay:client:mint-link', { peer: { ...ROGUE, fingerprint: STUDIO.fingerprint } }], ['relay:client:save-link', { peer: swapped, token: 'stolen' }]] as const) {
      await expect(computer.invoke('phone-token', channel, request))
        .resolves.toMatchObject({ body: { ok: false, error: { code: 'ERR_RELAY_LINK_KEY_MISMATCH' } } });
    }
    await expect(computer.registry.invoke('relay:linked-computers', [])).resolves.toEqual([expect.objectContaining({ name: 'Studio Mac' })]);
  });

  it('hands out tokens on its linked computers only to a paired phone, never to a linked computer, whose own removal would not revoke them', async () => {
    const computer = await startComputer({ phoneId: 'pane-native-ana' });

    await expect(computer.invoke('studio-token', 'relay:client:computers', { known: [] }))
      .resolves.toMatchObject({ body: { ok: false, error: { code: 'ERR_RELAY_PHONE_ONLY' } } });
    expect(computer.call).not.toHaveBeenCalled();
    await expect(computer.invoke('phone-token', 'relay:client:computers', { known: [] })).resolves.toMatchObject({ statusCode: 200 });
  });

  it('names the computers an unlinked computer was removed from, never the unlinked computer itself', async () => {
    const computer = await startComputer({ linked: [STUDIO, BUILD_BOX] });

    await expect(computer.registry.invoke(RELAY_DEVICE_COMMANDS.unlinkComputerEverywhere, [{ computerId: BUILD_BOX.id }]))
      .resolves.toEqual({ removed: ['Travel Laptop', 'Studio Mac'], notReached: [] });
    await expect(computer.registry.invoke(RELAY_DEVICE_COMMANDS.unlinkComputerEverywhere, [{ computerId: STUDIO.id }]))
      .resolves.toEqual({ removed: ['Travel Laptop'], notReached: [] });
  });

  it('revokes a link a phone minted, and the phone tokens that link handed out, when the phone is removed from all computers', async () => {
    const computer = await startComputer({ phoneId: 'pane-native-ana' });
    const minted = await computer.mint('phone-token');
    await expect(computer.invoke(minted, 'runpane:machine:info')).resolves.toMatchObject({ statusCode: 200 });
    const { body } = await computer.invoke(minted, 'relay:client:grant-phone', { label: 'Rogue phone', phoneId: 'pane-native-rogue' });
    const handedOut = decodeBoundary(body, boundary.object({ result: boundary.object({ token: boundary.nonEmptyString }) })).result.token;
    await expect(computer.invoke(handedOut, 'sessions:get-all')).resolves.toMatchObject({ statusCode: 200 });

    await expect(computer.registry.invoke(RELAY_DEVICE_COMMANDS.removePhoneEverywhere, [{ clientId: 'phone-ana' }]))
      .resolves.toEqual({ removed: ['Travel Laptop', 'Studio Mac'], notReached: [] });

    for (const token of ['phone-token', minted, handedOut]) {
      await expect(computer.invoke(token, 'sessions:get-all'))
        .resolves.toMatchObject({ statusCode: 403, body: { error: { code: 'ERR_REMOTE_DAEMON_AUTH_INVALID' } } });
    }
    expect(computer.call).toHaveBeenCalledWith(expect.objectContaining({ label: 'Studio Mac' }), 'relay:client:remove-phone', [{ phoneId: 'pane-native-ana' }]);
  });

  it('revokes a link a phone minted here when another computer removes that phone', async () => {
    const computer = await startComputer({ phoneId: 'pane-native-ana' });
    const minted = await computer.mint('phone-token');

    await expect(computer.invoke('studio-token', 'relay:client:remove-phone', { phoneId: 'pane-native-ana' }))
      .resolves.toMatchObject({ statusCode: 200 });

    await expect(computer.invoke(minted, 'runpane:machine:info'))
      .resolves.toMatchObject({ statusCode: 403, body: { error: { code: 'ERR_REMOTE_DAEMON_AUTH_INVALID' } } });
    await expect(computer.invoke('studio-token', 'runpane:machine:info')).resolves.toMatchObject({ statusCode: 200 });
  });

  it('ends a removed phone’s open event stream within seconds of "Remove from all your computers"', async () => {
    const computer = await startComputer({ phoneId: 'pane-native-ana' });
    const stream = await openEventStream(computer.server, 'phone-token');
    await stream.nextEvent();

    await computer.registry.invoke(RELAY_DEVICE_COMMANDS.removePhoneEverywhere, [{ clientId: 'phone-ana' }]);

    await expect(Promise.race([stream.ended.then(() => 'ended'), new Promise((resolve) => { setTimeout(resolve, 3_000, 'still open'); })]))
      .resolves.toBe('ended');
  });

  it('reports linked computers as not reached when the phone never said which install it is', async () => {
    const computer = await startComputer();

    await expect(computer.registry.invoke(RELAY_DEVICE_COMMANDS.removePhoneEverywhere, [{ clientId: 'phone-ana' }]))
      .resolves.toEqual({ removed: ['Travel Laptop'], notReached: ['Studio Mac'] });
    expect(computer.call).not.toHaveBeenCalled();
  });
});

describe('writes carrying a request id', () => {
  async function startWithWrite(handler: () => Promise<JsonValue>) {
    const registry = new PaneCommandRegistry();
    const run = vi.fn(handler);
    registry.register('terminal:input', run);
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();
    const send = (requestId?: string, token = 'secret-token') => {
      const body: RemoteInvokeRequest = { channel: 'terminal:input', args: ['panel-1', 'ls\r'] };
      if (requestId) body.requestId = requestId;
      return requestJson(server, 'POST', '/invoke', body, token);
    };
    return { server, run, send };
  }

  it('says so in the ready event', async () => {
    const { server } = await startWithWrite(async () => null);
    const ready = await (await openEventStream(server, 'secret-token')).nextEvent();
    expect(JSON.parse(ready.data.join('\n'))).toMatchObject({ deduplicatesRequestIds: true });
  });

  it('runs a repeated id once and answers the repeat with the first answer', async () => {
    let calls = 0;
    const { run, send } = await startWithWrite(async () => ({ call: ++calls }));
    await expect(send('phone:1')).resolves.toEqual({ statusCode: 200, body: { ok: true, result: { call: 1 } } });
    await expect(send('phone:1')).resolves.toEqual({ statusCode: 200, body: { ok: true, result: { call: 1 } } });
    await expect(send('phone:2')).resolves.toEqual({ statusCode: 200, body: { ok: true, result: { call: 2 } } });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('gives the first answer to a repeat on another channel, which is how a phone finds a Session whose answer it lost', async () => {
    const { server, run, send } = await startWithWrite(async () => 'made');
    await send('phone:1');
    await expect(requestJson(server, 'POST', '/invoke', { channel: 'orchestration-sessions:list', args: [], requestId: 'phone:1' }, 'secret-token'))
      .resolves.toEqual({ statusCode: 200, body: { ok: true, result: 'made' } });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('makes a repeat that arrives while the first still runs wait for its answer', async () => {
    let finish!: () => void;
    const { run, send } = await startWithWrite(() => new Promise((resolve) => { finish = () => resolve('done'); }));
    const received = vi.spyOn(RecentWrites.prototype, 'answer');
    let settled = 0;
    const first = send('phone:1').finally(() => { settled += 1; });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    const repeat = send('phone:1').finally(() => { settled += 1; });
    // The host has the repeat in hand while the first is still running.
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));
    expect(settled).toBe(0);
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await expect(Promise.all([first, repeat])).resolves.toEqual([
      { statusCode: 200, body: { ok: true, result: 'done' } },
      { statusCode: 200, body: { ok: true, result: 'done' } },
    ]);
    expect(run).toHaveBeenCalledTimes(1);
    received.mockRestore();
  });

  it('refuses a new write before running it while the client\'s memory of answers is full', async () => {
    const { run, send } = await startWithWrite(async () => 'ran');
    const full = vi.spyOn(RecentWrites.prototype, 'answer').mockReturnValue('full');
    await expect(send('phone:1')).resolves.toMatchObject({ statusCode: 503, body: { ok: false, error: { code: 'ERR_REMOTE_WRITES_BUSY' } } });
    expect(run).not.toHaveBeenCalled();
    full.mockRestore();
  });

  it('replays an error answer as the same error', async () => {
    const { run, send } = await startWithWrite(async () => { throw new Error('No terminal panel-1'); });
    const first = await send('phone:1');
    expect(first).toMatchObject({ statusCode: 500, body: { ok: false, error: { message: 'No terminal panel-1' } } });
    await expect(send('phone:1')).resolves.toEqual(first);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs every write that carries no id, as before', async () => {
    const { run, send } = await startWithWrite(async () => null);
    await send();
    await send();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('does not remember a request refused for its credentials', async () => {
    const { run, send } = await startWithWrite(async () => 'ran');
    await expect(send('phone:1', 'wrong-token')).resolves.toMatchObject({ statusCode: 403, body: { ok: false } });
    await expect(send('phone:1')).resolves.toEqual({ statusCode: 200, body: { ok: true, result: 'ran' } });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs an id again once ten minutes have passed since its answer', async () => {
    const { run, send } = await startWithWrite(async () => null);
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    await send('phone:1');
    now.mockReturnValue(start + 9 * 60_000);
    await send('phone:1');
    expect(run).toHaveBeenCalledTimes(1);
    now.mockReturnValue(start + 10 * 60_000 + 1);
    await send('phone:1');
    expect(run).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  it('keeps each client\'s ids apart', async () => {
    const config = createEnabledRemoteConfig();
    config.host.clients.push({ ...config.host.clients[0]!, id: 'client-2', tokenHash: hashRemoteDaemonToken('other-token') });
    const registry = new PaneCommandRegistry();
    const run = vi.fn(async () => null);
    registry.register('terminal:input', run);
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(config));
    activeServers.push(server);
    await server.start();
    for (const token of ['secret-token', 'other-token']) {
      await requestJson(server, 'POST', '/invoke', { channel: 'terminal:input', args: ['panel-1', 'x'], requestId: 'same-id' }, token);
    }
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('workspace identity mode', () => {
  const owner = 'owner@example.com';
  const teammate = 'teammate@example.com';

  function ownerOnly(overrides: Partial<WorkspaceAccessPolicy> = {}): WorkspaceAccessPolicy {
    return {
      ownerLogin: owner,
      visibility: 'owner',
      tailnetLogins: new Set([owner, teammate]),
      verifySecret: null,
      ...overrides,
    };
  }

  async function startWorkspaceServer(access: () => WorkspaceAccessPolicy | null) {
    const registry = new PaneCommandRegistry();
    registry.register('runpane:machine:info', () => ({ hostname: 'devbox' }));
    registry.register('runpane:workspaces:machines', () => ({ machines: ['private-laptop'] }));
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(), {
      workspace: { listenPort: 0, pathSecret: 'serve-secret', access },
    });
    activeServers.push(server);
    await server.start();
    return server;
  }
  async function startOwnerServer(ownerLogin: string | null) {
    return startWorkspaceServer(() => (ownerLogin ? ownerOnly({ ownerLogin }) : null));
  }
  const invoke = { channel: 'runpane:machine:info', args: [] };
  // Tailscale Serve forwards /invoke to the target path, /serve-secret/invoke.
  const invokePath = '/serve-secret/invoke';
  const as = (login: string, password?: string) => {
    const headers: RequestHeaders = { 'Tailscale-User-Login': login };
    if (password !== undefined) headers.Authorization = `Bearer ${password}`;
    return headers;
  };
  const passwordIs = (expected: string): WorkspaceSecretVerifier => ({
    check: async (secret) => (secret === expected ? 'valid' : 'invalid'),
    isProved: (secret) => secret === expected,
  });

  describe('media downloads', () => {
    async function preview(policy: WorkspaceAccessPolicy, options: { resolving?: () => void; heartbeatIntervalMs?: number } = {}) {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-media-'));
      const clip = path.join(dir, 'clip.mp4');
      await fs.writeFile(clip, '0123456789');
      const file = await fs.open(clip, 'r');
      // Give the server a real handle whose reads we can hold and whose close we can observe.
      const open = vi.spyOn(fs, 'open').mockResolvedValueOnce(file);
      syncBuiltinESMExports();
      onTestFinished(async () => {
        open.mockRestore();
        syncBuiltinESMExports();
        await file.close();
        await fs.rm(dir, { recursive: true, force: true });
      });
      const registry = new PaneCommandRegistry();
      registry.register('file:getPath', () => {
        options.resolving?.();
        return { success: true, path: clip, url: 'file:///clip.mp4' };
      });
      const config = createEnabledRemoteConfig();
      const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(config), {
        workspace: { listenPort: 0, pathSecret: 'serve-secret', access: () => policy },
        heartbeatIntervalMs: options.heartbeatIntervalMs,
      });
      activeServers.push(server);
      await server.start();
      const url = `http://127.0.0.1:${server.getAddress()?.port}/serve-secret/media?sessionId=s&filePath=clip.mp4`;
      return { file, clip, url, config };
    }

    it('refuses the preview before sending headers if access changes during path resolution', async () => {
      const policy = ownerOnly({ visibility: 'tailnet' });
      const { file, url } = await preview(policy, { resolving: () => { policy.visibility = 'owner'; } });
      const response = await fetch(url, { headers: as(teammate) });
      expect(response.status).toBe(403);
      expect(response.headers.has('Content-Range')).toBe(false);
      await expect.poll(() => file.fd).toBe(-1);
    });

    it.each([
      { range: '', status: 200, bytes: '0123456789', contentRange: null },
      { range: 'bytes=2-5', status: 206, bytes: '2345', contentRange: 'bytes 2-5/10' },
    ])('serves an authorized $status response and closes the file', async ({ range, status, bytes, contentRange }) => {
      const { file, url } = await preview(ownerOnly({ verifySecret: passwordIs('correct horse') }));
      const headers = as(owner, 'correct horse');
      if (range) headers.Range = range;
      const response = await fetch(url, { headers });
      expect(response.status).toBe(status);
      expect(response.headers.get('Content-Range')).toBe(contentRange);
      expect(await response.text()).toBe(bytes);
      await expect.poll(() => file.fd).toBe(-1);
    });

    it.each(['Only me', 'password enabled', 'password rotated', 'pairing revoked'])('ends an active download on %s', async change => {
      const policy = ownerOnly({ visibility: 'tailnet' });
      const rotating = change === 'password rotated';
      const paired = change === 'pairing revoked';
      if (rotating) policy.verifySecret = passwordIs('old password');
      const { clip, file, url, config } = await preview(policy, { heartbeatIntervalMs: rotating ? 25 : 60_000 });
      await fs.truncate(clip, 512 * 1024);
      // Hold the second file read until the client has received bytes and the policy changes.
      let resume!: () => void;
      const held = new Promise<void>(resolve => { resume = resolve; });
      const read = file.read.bind(file);
      vi.spyOn(file, 'read').mockImplementationOnce(read).mockImplementationOnce(async (...args) => {
        await held;
        return read(...args);
      });
      try {
        const headers = paired ? { Authorization: 'Bearer secret-token' } : as(teammate, rotating ? 'old password' : undefined);
        const response = await fetch(url, { headers });
        expect(response.status).toBe(200);
        const reader = response.body!.getReader();
        expect((await reader.read()).value?.byteLength).toBeGreaterThan(0);
        if (paired) config.host.clients = [];
        else if (change === 'Only me') policy.visibility = 'owner';
        else policy.verifySecret = passwordIs('new password');
        // A stalled download must close on the heartbeat even before the read finishes.
        if (!rotating) resume();
        reader.releaseLock();
        await expect(response.body!.pipeTo(new WritableStream())).rejects.toThrow();
      } finally {
        resume();
      }
      await expect.poll(() => file.fd).toBe(-1);
    });
  });

  it('takes a linked computer\'s or phone\'s token from any login (D-51), and only the linked computer runs machine commands', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('runpane:machine:info', () => ({ hostname: 'devbox' }));
    registry.register('sessions:get-all', () => []);
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [
      { id: 'mac', label: 'Mac', createdAt: '2026-11-15T00:00:00Z', tokenHash: hashRemoteDaemonToken('mac-link'), kind: 'computer', computerId: 'macmacmacmacmac0' },
      { id: 'phone', label: 'iPhone', createdAt: '2026-11-15T00:00:00Z', tokenHash: hashRemoteDaemonToken('phone-token') },
    ];
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(config), {
      workspace: { listenPort: 0, pathSecret: 'serve-secret', access: () => ownerOnly() },
    });
    activeServers.push(server);
    await server.start();

    // Under "Only me", a teammate login with no token is refused; the same login carrying a link's token is let in.
    expect((await requestJson(server, 'POST', invokePath, invoke, undefined, as(teammate, 'mac-link'))).body).toEqual({ ok: true, result: { hostname: 'devbox' } });
    expect((await requestJson(server, 'POST', invokePath, { channel: 'sessions:get-all', args: [] }, undefined, as(teammate, 'phone-token'))).statusCode).toBe(200);
    const phoneMachine = await requestJson(server, 'POST', invokePath, invoke, undefined, as(owner, 'phone-token'));
    expect(phoneMachine.statusCode).toBe(403);
    expect(phoneMachine.body).toMatchObject({ error: { code: 'ERR_WORKSPACE_ONLY_COMMAND' } });
  });

  it('under "Only me", refuses a different Tailscale login on the same tailnet', async () => {
    const server = await startWorkspaceServer(() => ownerOnly());
    const response = await requestJson(server, 'POST', invokePath, invoke, undefined, as(teammate));
    expect(response.statusCode).toBe(403);
    expect(JSON.stringify(response.body)).toContain('ERR_WORKSPACE_IDENTITY_REFUSED');
  });

  it('under "Everyone on this tailnet", lets a different login on the tailnet in', async () => {
    const server = await startWorkspaceServer(() => ownerOnly({ visibility: 'tailnet' }));
    const response = await requestJson(server, 'POST', invokePath, invoke, undefined, as(teammate));
    expect(response).toEqual({ statusCode: 200, body: { ok: true, result: { hostname: 'devbox' } } });
  });

  it('exposes discovery only to the signed owner even when teammates can connect', async () => {
    const server = await startWorkspaceServer(() => ownerOnly({ visibility: 'tailnet' }));
    const discovery = { channel: 'runpane:workspaces:machines', args: [] };
    const refused = await requestJson(server, 'POST', invokePath, discovery, undefined, as(teammate));
    expect(refused.statusCode).toBe(403);
    expect(refused.body).toMatchObject({ error: { code: 'ERR_WORKSPACE_DISCOVERY_OWNER_REQUIRED' } });
    const allowed = await requestJson(server, 'POST', invokePath, discovery, undefined, as(owner.toUpperCase()));
    expect(allowed).toEqual({ statusCode: 200, body: { ok: true, result: { machines: ['private-laptop'] } } });
  });

  it('under "Everyone on this tailnet", still refuses a login from outside the tailnet, such as a user a device was shared with', async () => {
    const server = await startWorkspaceServer(() => ownerOnly({ visibility: 'tailnet' }));
    const response = await requestJson(server, 'POST', invokePath, invoke, undefined, as('stranger@other.example'));
    expect(response.statusCode).toBe(403);
    expect(JSON.stringify(response.body)).toContain('ERR_WORKSPACE_IDENTITY_REFUSED');
  });

  it('with password protection on, makes every allowed client present the password, the owner included', async () => {
    const server = await startWorkspaceServer(() => ownerOnly({ visibility: 'tailnet', verifySecret: passwordIs('correct horse') }));
    for (const login of [owner, teammate]) {
      const missing = await requestJson(server, 'POST', invokePath, invoke, undefined, as(login));
      expect(missing.statusCode).toBe(401);
      expect(JSON.stringify(missing.body)).toContain('ERR_WORKSPACE_PASSWORD_REQUIRED');

      const wrong = await requestJson(server, 'POST', invokePath, invoke, undefined, as(login, 'guess'));
      expect(wrong.statusCode).toBe(401);
      expect(JSON.stringify(wrong.body)).toContain('ERR_WORKSPACE_PASSWORD_INVALID');

      const right = await requestJson(server, 'POST', invokePath, invoke, undefined, as(login, 'correct horse'));
      expect(right.statusCode).toBe(200);
    }
  });

  it('answers 429 once the password check is throttled for a login', async () => {
    const server = await startWorkspaceServer(() => ownerOnly({ verifySecret: { check: async () => 'throttled', isProved: () => false } }));
    const response = await requestJson(server, 'POST', invokePath, invoke, undefined, as(owner, 'any guess'));
    expect(response.statusCode).toBe(429);
    expect(JSON.stringify(response.body)).toContain('ERR_WORKSPACE_PASSWORD_THROTTLED');
  });

  it('checks visibility before the password, so a refused login learns nothing about it', async () => {
    const server = await startWorkspaceServer(() => ownerOnly({ verifySecret: passwordIs('correct horse') }));
    const response = await requestJson(server, 'POST', invokePath, invoke, undefined, as(teammate, 'correct horse'));
    expect(response.statusCode).toBe(403);
    expect(JSON.stringify(response.body)).toContain('ERR_WORKSPACE_IDENTITY_REFUSED');
  });

  it('gates the event stream the same way', async () => {
    const server = await startWorkspaceServer(() => ownerOnly({ verifySecret: passwordIs('correct horse') }));
    const refused = await requestRaw(server, 'GET', '/serve-secret/events', as(teammate));
    expect(refused.statusCode).toBe(403);
    const noPassword = await requestRaw(server, 'GET', '/serve-secret/events', as(owner));
    expect(noPassword.statusCode).toBe(401);
    const stream = await openEventStream(server, 'correct horse', as(owner), '/serve-secret/events');
    await expect(stream.nextEvent()).resolves.toMatchObject({ event: 'ready' });
    stream.close();
  });

  it('keeps sending events to a client whose password was proved, without checking the password again', async () => {
    let checks = 0;
    const verifier = passwordIs('correct horse');
    const counted: WorkspaceSecretVerifier = { ...verifier, check: (secret, login) => { checks += 1; return verifier.check(secret, login); } };
    const server = await startWorkspaceServer(() => ownerOnly({ verifySecret: counted }));
    const stream = await openEventStream(server, 'correct horse', as(owner), '/serve-secret/events');
    await stream.nextEvent();
    await stream.nextEvent();
    const before = checks;

    server.getEventSink().send('session:created', { id: 'session-1' });
    await expect(stream.nextEvent()).resolves.toMatchObject({ event: 'daemon-event' });
    expect(checks).toBe(before);
    stream.close();
  });

  it('does not keep an event client that left while its password was still being checked', async () => {
    let finishCheck: () => void = () => {};
    let checking = false;
    const slow: WorkspaceSecretVerifier = {
      check: () => new Promise((resolve) => {
        checking = true;
        finishCheck = () => resolve('valid');
      }),
      isProved: () => true,
    };
    const server = await startWorkspaceServer(() => ownerOnly({ verifySecret: slow }));
    const address = server.getAddress();
    if (!address) throw new Error('Remote HTTP API server is not listening');
    const request = http.request({
      host: address.host,
      port: address.port,
      path: '/serve-secret/events',
      method: 'GET',
      headers: { ...as(owner, 'correct horse') },
    });
    request.on('error', () => {});
    request.end();
    await vi.waitFor(() => expect(checking).toBe(true));
    request.destroy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    finishCheck();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.getConnectedClients()).toEqual([]);
  });

  it('counts only the owner\'s desktop as reading this computer\'s cards, never a teammate naming a machine', async () => {
    const server = await startWorkspaceServer(() => ownerOnly({ visibility: 'tailnet' }));
    const teammateStream = await openEventStream(server, undefined, { ...as(teammate), 'X-Pane-Machine-Id': 'book-install' }, '/serve-secret/events');
    await teammateStream.nextEvent();
    expect(readingMachines.has('book-install')).toBe(false);

    const ownerStream = await openEventStream(server, undefined, { ...as(owner), 'X-Pane-Machine-Id': 'book-install' }, '/serve-secret/events');
    await ownerStream.nextEvent();
    expect(readingMachines.has('book-install')).toBe(true);
    teammateStream.close();
    ownerStream.close();
    await waitFor(() => !readingMachines.has('book-install'));
  });

  it.each([['its saved install id', 'book-install'], ['no install id learned yet', undefined]])('never lets a computer turned off under This is my computer hold alerts over Tailscale, by %s', async (_name, machineId) => {
    const config = createDefaultRemoteDaemonConfig();
    config.client.computers = [{ id: 'book', label: 'Book', routes: [], mineOverride: false, ...(machineId && { machineId }) }];
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(config), {
      workspace: { listenPort: 0, pathSecret: 'serve-secret', access: () => ownerOnly({ visibility: 'tailnet' }) },
    });
    activeServers.push(server);
    await server.start();
    const say = async (install: string) => {
      const headers = { ...as(owner), 'X-Pane-Machine-Id': install, 'X-Pane-Remote-Runtime-Id': install };
      const stream = await openEventStream(server, undefined, headers, '/serve-secret/events');
      await stream.nextEvent();
      await requestJson(server, 'POST', invokePath, { channel: 'presence:active', args: [true] }, undefined, headers);
      const active = personPresence.isActive();
      await requestJson(server, 'POST', invokePath, { channel: 'presence:active', args: [false] }, undefined, headers);
      const told = connectedComputers.list().length;
      stream.close();
      return { active, told };
    };
    expect(await say('book-install')).toEqual({ active: false, told: 0 });
    // Another of the person's computers still counts, once Pane can tell the two apart.
    if (machineId) expect(await say('studio-install')).toEqual({ active: true, told: 1 });
  });

  it('lets the owner\'s phone hold alerts back, never a teammate\'s', async () => {
    const server = await startWorkspaceServer(() => ownerOnly({ visibility: 'tailnet' }));
    const phone = { 'X-Pane-Client-Label': 'Pane for iOS', 'X-Pane-Remote-Runtime-Id': 'phone' };
    const teammateStream = await openEventStream(server, undefined, { ...as(teammate), ...phone }, '/serve-secret/events');
    await teammateStream.nextEvent();
    expect(personPresence.isActive()).toBe(false);

    const ownerStream = await openEventStream(server, undefined, { ...as(owner), ...phone }, '/serve-secret/events');
    await ownerStream.nextEvent();
    expect(personPresence.isActive()).toBe(true);
    teammateStream.close();
    ownerStream.close();
    await vi.waitFor(() => expect(personPresence.isActive()).toBe(false), { timeout: 7_000 });
  }, 15_000);

  it('drops a connected client when the access it came in with no longer holds', async () => {
    let policy = ownerOnly({ visibility: 'tailnet' });
    const server = await startWorkspaceServer(() => policy);
    const stream = await openEventStream(server, undefined, as(teammate), '/serve-secret/events');
    await stream.nextEvent();
    await stream.nextEvent();

    policy = ownerOnly({ visibility: 'owner' });
    server.getEventSink().send('session:created', { id: 'session-1' });
    await expect(stream.nextEvent(100)).rejects.toThrow('Timed out waiting for SSE event');
    stream.close();
  });

  it.each([
    ['visibility narrows to "Only me"', ownerOnly({ visibility: 'owner' }), {}],
    ['password protection turns on', ownerOnly({ visibility: 'tailnet', verifySecret: passwordIs('correct horse') }), {}],
    [
      'the password changes',
      ownerOnly({ visibility: 'tailnet', verifySecret: passwordIs('new password') }),
      { previous: ownerOnly({ visibility: 'tailnet', verifySecret: passwordIs('old password') }), password: 'old password' },
    ],
  ])('refuses an invoke whose body finishes uploading after %s', async (_change, revoked, { previous, password }: { previous?: WorkspaceAccessPolicy; password?: string }) => {
    let policy = previous ?? ownerOnly({ visibility: 'tailnet' });
    let checks = 0;
    const server = await startWorkspaceServer(() => {
      checks += 1;
      return policy;
    });
    const address = server.getAddress();
    if (!address) throw new Error('Remote HTTP API server is not listening');

    const response = new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
      const request = http.request({
        host: address.host,
        port: address.port,
        path: invokePath,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...as(teammate, password) },
      }, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body }));
      });
      activeRequests.add(request);
      request.on('error', reject);
      const body = JSON.stringify(invoke);
      request.write(body.slice(0, 10));
      void vi.waitFor(() => expect(checks).toBeGreaterThan(0)).then(() => {
        policy = revoked;
        request.end(body.slice(10));
      });
    });

    const result = await response;
    expect(result.statusCode).toBeGreaterThanOrEqual(400);
    expect(result.body).not.toContain('devbox');
  });

  it('drops a connected client when password protection is turned on', async () => {
    let policy = ownerOnly();
    const server = await startWorkspaceServer(() => policy);
    const stream = await openEventStream(server, undefined, as(owner), '/serve-secret/events');
    await stream.nextEvent();
    await stream.nextEvent();

    policy = ownerOnly({ verifySecret: passwordIs('correct horse') });
    server.getEventSink().send('session:created', { id: 'session-1' });
    await expect(stream.nextEvent(100)).rejects.toThrow('Timed out waiting for SSE event');
    stream.close();
  });

  it('serves the owner\'s own Tailscale login without a pairing token', async () => {
    const server = await startOwnerServer('owner@example.com');
    const response = await requestJson(server, 'POST', invokePath, invoke, undefined, {
      'Tailscale-User-Login': 'owner@example.com',
    });
    expect(response).toEqual({ statusCode: 200, body: { ok: true, result: { hostname: 'devbox' } } });
  });

  it('refuses another Tailscale user and requests without an identity, such as tagged devices', async () => {
    const server = await startOwnerServer('owner@example.com');
    const otherUser = await requestJson(server, 'POST', invokePath, invoke, undefined, {
      'Tailscale-User-Login': 'teammate@example.com',
    });
    expect(otherUser.statusCode).toBe(403);
    expect(JSON.stringify(otherUser.body)).toContain('ERR_WORKSPACE_IDENTITY_REFUSED');

    const tagged = await requestJson(server, 'POST', invokePath, invoke);
    expect(tagged.statusCode).toBe(403);
    expect(JSON.stringify(tagged.body)).toContain('ERR_WORKSPACE_IDENTITY_REQUIRED');
  });

  it('runs a teammate\'s commands as a teammate, so Pane secrets refuse them, and the owner\'s as the owner', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('runpane:machine:info', () => ({ teammate: teammatePaneCaller() }));
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(), {
      workspace: { listenPort: 0, pathSecret: 'serve-secret', access: () => ownerOnly({ visibility: 'tailnet' }) },
    });
    activeServers.push(server);
    await server.start();

    expect((await requestJson(server, 'POST', invokePath, invoke, undefined, as(teammate))).body).toEqual({ ok: true, result: { teammate } });
    expect((await requestJson(server, 'POST', invokePath, invoke, undefined, as(owner))).body).toEqual({ ok: true, result: { teammate: null } });
  });

  it.each(['credentials:shared:get', 'credentials:shared:apply', 'secrets:lease:push', 'secrets:lease:end', 'secrets:lease:list'])(
    'shares keys over %s with the owner only, even when teammates can connect', async (channel) => {
      const registry = new PaneCommandRegistry();
      const handler = vi.fn(async () => ({}));
      registry.register(channel, handler);
      const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(), {
        workspace: { listenPort: 0, pathSecret: 'serve-secret', access: () => ownerOnly({ visibility: 'tailnet' }) },
      });
      activeServers.push(server);
      await server.start();
      const request = { channel, args: [{}, { clientId: 'forged' }] };

      const refused = await requestJson(server, 'POST', invokePath, request, undefined, as(teammate));
      expect(refused.statusCode).toBe(403);
      expect(refused.body).toMatchObject({ error: { code: 'ERR_SHARED_CREDENTIALS_OWNER_REQUIRED' } });
      expect(handler).not.toHaveBeenCalled();

      const allowed = await requestJson(server, 'POST', invokePath, request, undefined, as(owner.toUpperCase()));
      expect(allowed).toEqual({ statusCode: 200, body: { ok: true, result: {} } });
      expect(handler).toHaveBeenCalledWith({}, { clientId: `tailnet:${owner}` });
    },
  );

  it.each(['notify:switch:get', 'notify:switch:apply', 'experimental:switches:get', 'experimental:switches:apply'])(
    'lets only the owner read or set the Approvals switch over %s, even when teammates can connect', async (channel) => {
      const registry = new PaneCommandRegistry();
      const handler = vi.fn(async () => ({}));
      registry.register(channel, handler);
      const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(), {
        workspace: { listenPort: 0, pathSecret: 'serve-secret', access: () => ownerOnly({ visibility: 'tailnet' }) },
      });
      activeServers.push(server);
      await server.start();
      const request = { channel, args: [{}, { clientId: 'forged' }] };

      const refused = await requestJson(server, 'POST', invokePath, request, undefined, as(teammate));
      expect(refused.statusCode).toBe(409);
      expect(refused.body).toMatchObject({ error: { code: 'ERR_NOTIFY_SWITCH_OWNER_REQUIRED', next: expect.any(String) } });
      expect(handler).not.toHaveBeenCalled();

      const allowed = await requestJson(server, 'POST', invokePath, request, undefined, as(owner.toUpperCase()));
      expect(allowed).toEqual({ statusCode: 200, body: { ok: true, result: {} } });
      expect(handler).toHaveBeenCalledWith({}, { clientId: `tailnet:${owner}` });
    },
  );

  it.each(['mobile:push-status', 'mobile:push-register', 'mobile:push-controls', 'mobile:push-revoke'])(
    'registers the owner\'s phone for push over %s without a pairing code, and refuses teammates', async (channel) => {
      const registry = new PaneCommandRegistry();
      const handler = vi.fn(async () => ({}));
      registry.register(channel, handler);
      const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(), {
        workspace: { listenPort: 0, pathSecret: 'serve-secret', access: () => ownerOnly({ visibility: 'tailnet' }) },
      });
      activeServers.push(server);
      await server.start();
      const input = { platform: 'ios', installationId: 'install-1' };
      const request = { channel, args: [input, { clientId: 'forged' }] };

      const refused = await requestJson(server, 'POST', invokePath, request, undefined, as(teammate));
      expect(refused.statusCode).toBe(403);
      expect(refused.body).toMatchObject({ error: { code: 'ERR_MOBILE_PUSH_OWNER_REQUIRED' } });
      expect(handler).not.toHaveBeenCalled();

      const allowed = await requestJson(server, 'POST', invokePath, request, undefined, as(owner.toUpperCase()));
      expect(allowed).toEqual({ statusCode: 200, body: { ok: true, result: {} } });
      expect(handler).toHaveBeenCalledWith(input, { clientId: `tailnet:${owner}` });
    },
  );

  it.each(['notes:list', 'notes:mutate'])(
    'keeps notes over %s with the owner, even when teammates can connect', async (channel) => {
      const registry = new PaneCommandRegistry();
      const handler = vi.fn(async () => []);
      registry.register(channel, handler);
      const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(), {
        workspace: { listenPort: 0, pathSecret: 'serve-secret', access: () => ownerOnly({ visibility: 'tailnet' }) },
      });
      activeServers.push(server);
      await server.start();
      const request = { channel, args: ['pane-1', { kind: 'global', id: 'user' }] };

      const refused = await requestJson(server, 'POST', invokePath, request, undefined, as(teammate));
      expect(refused.body).toEqual({ ok: false, error: {
        code: 'ERR_NOTES_OWNER_REQUIRED',
        message: 'Only this computer\'s owner can read or change its notes, so nothing was read or changed.',
        next: 'Sign in to Tailscale as this computer\'s owner, or keep your notes on your own computer.',
      } });
      expect(handler).not.toHaveBeenCalled();

      const allowed = await requestJson(server, 'POST', invokePath, request, undefined, as(owner));
      expect(allowed).toEqual({ statusCode: 200, body: { ok: true, result: [] } });
      expect(handler).toHaveBeenCalledWith('pane-1', { kind: 'global', id: 'user' });
    },
  );

  it('admits the voice stream upgrade, checking the same identity', async () => {
    vi.stubEnv('DEEPGRAM_API_KEY', '');
    const server = await startOwnerServer(owner);
    const address = server.getAddress();
    if (!address) throw new Error('Remote HTTP API server is not listening');
    const upgradeStatus = (headers: RequestHeaders) => new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${address.port}/serve-secret/voice/deepgram-stream`, { headers });
      socket.once('unexpected-response', (_request, response) => {
        resolve(response.statusCode ?? 0);
        socket.terminate();
      });
      socket.once('open', () => {
        socket.terminate();
        reject(new Error('voice stream opened without a Deepgram key'));
      });
      socket.once('error', reject);
    });
    // React Native always sends an Origin on a WebSocket; the app names itself with one no browser can send.
    const fromApp = { Origin: NATIVE_APP_WEBSOCKET_ORIGIN };
    expect(await upgradeStatus({ ...as(teammate), ...fromApp })).toBe(403);
    expect(await upgradeStatus({ ...as(owner), Origin: 'https://attacker.example' })).toBe(403);
    // Past the workspace and identity checks, the host reports the missing key rather than dropping the socket.
    expect(await upgradeStatus({ ...as(owner), ...fromApp })).toBe(503);
    vi.unstubAllEnvs();
  });

  it('refuses everyone while the owner is unknown', async () => {
    const server = await startOwnerServer(null);
    const response = await requestJson(server, 'POST', invokePath, invoke, undefined, {
      'Tailscale-User-Login': 'owner@example.com',
    });
    expect(response.statusCode).toBe(403);
  });

  it('answers only requests that came through Tailscale Serve with the per-launch path', async () => {
    const server = await startOwnerServer('owner@example.com');
    const direct = await requestJson(server, 'POST', '/invoke', invoke, undefined, {
      'Tailscale-User-Login': 'owner@example.com',
    });
    expect(direct.statusCode).toBe(404);
  });

  it('refuses browsers, so a web page cannot drive the owner\'s machines', async () => {
    const server = await startOwnerServer('owner@example.com');
    const fromPage = await requestJson(server, 'POST', invokePath, invoke, undefined, {
      'Tailscale-User-Login': 'owner@example.com',
      Origin: 'https://attacker.example',
    });
    expect(fromPage.statusCode).toBe(403);
    expect(JSON.stringify(fromPage.body)).toContain('ERR_WORKSPACE_BROWSER_REFUSED');
  });

  it('keeps machine commands off the pairing-token transport', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('runpane:machine:info', () => ({ hostname: 'devbox' }));
    registry.register('runpane:workspaces:machines', () => ({ machines: ['private-laptop'] }));
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    activeServers.push(server);
    await server.start();
    const response = await requestJson(server, 'POST', '/invoke', invoke, 'secret-token');
    expect(response.statusCode).toBe(403);
    const discovery = await requestJson(server, 'POST', '/invoke', { channel: 'runpane:workspaces:machines', args: [] }, 'secret-token', as(owner));
    expect(discovery.statusCode).toBe(403);
    expect(discovery.body).toMatchObject({ error: { code: 'ERR_WORKSPACE_DISCOVERY_OWNER_REQUIRED' } });
  });
});

describe('stopping with kept-alive clients', () => {
  const agents: http.Agent[] = [];
  afterEach(() => {
    for (const agent of agents.splice(0)) agent.destroy();
  });

  /** An agent that keeps every socket open until the server closes it, as a browser or Node's global agent would. */
  function keepAliveAgent(): http.Agent {
    const agent = new http.Agent({ keepAlive: true });
    agents.push(agent);
    return agent;
  }

  function send(
    server: PaneRemoteHttpApiServer,
    agent: http.Agent,
    method: 'GET' | 'POST',
    path: string,
    body?: JsonValue,
  ): Promise<{ statusCode: number; body: string }> {
    const address = server.getAddress();
    if (!address) throw new Error('Remote HTTP API server is not listening');
    return new Promise((resolve, reject) => {
      const headers: RequestHeaders = { Authorization: 'Bearer secret-token' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const request = http.request({ host: address.host, port: address.port, path, method, headers, agent }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve({ statusCode: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        response.on('error', reject);
      });
      request.once('error', reject);
      if (body !== undefined) request.write(JSON.stringify(body));
      request.end();
    });
  }

  async function timedStop(server: PaneRemoteHttpApiServer): Promise<number> {
    const startedAt = Date.now();
    await server.stop();
    return Date.now() - startedAt;
  }

  it('returns promptly with a kept-alive client whose request already finished', async () => {
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), createConfigManagerStub(createEnabledRemoteConfig()));
    await server.start();
    const agent = keepAliveAgent();
    await expect(send(server, agent, 'GET', '/health')).resolves.toMatchObject({ statusCode: 200 });

    expect(await timedStop(server)).toBeLessThan(1000);
  });

  it('lets a request that is running when stop() starts answer, then closes its connection', async () => {
    const registry = new PaneCommandRegistry();
    let finish = () => {};
    const started = new Promise<void>((resolveStarted) => {
      registry.register('sessions:get-all', () => new Promise((resolve) => {
        finish = () => resolve([{ id: 'session-1' }]);
        resolveStarted();
      }));
    });
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()));
    await server.start();
    const answer = send(server, keepAliveAgent(), 'POST', '/invoke', { channel: 'sessions:get-all', args: [] });
    await started;

    const stopped = timedStop(server);
    setTimeout(() => finish(), 100);
    await expect(answer).resolves.toEqual({ statusCode: 200, body: JSON.stringify({ ok: true, result: [{ id: 'session-1' }] }) });
    expect(await stopped).toBeLessThan(1000);
  });

  it('closes a connection whose request is still running once the grace period ends', async () => {
    const registry = new PaneCommandRegistry();
    const started = new Promise<void>((resolveStarted) => {
      registry.register('sessions:get-all', () => {
        resolveStarted();
        return new Promise(() => {});
      });
    });
    const server = new PaneRemoteHttpApiServer(registry, createConfigManagerStub(createEnabledRemoteConfig()), { stopGraceMs: 300 });
    await server.start();
    const answer = send(server, keepAliveAgent(), 'POST', '/invoke', { channel: 'sessions:get-all', args: [] });
    const outcome = answer.then(() => 'answered', () => 'cut off');
    await started;

    const stopped = timedStop(server);
    const early = await Promise.race([outcome, new Promise((resolve) => setTimeout(() => resolve('still open'), 150))]);
    expect(early).toBe('still open');
    const elapsed = await stopped;
    expect(elapsed).toBeGreaterThanOrEqual(250);
    expect(elapsed).toBeLessThan(1500);
    await expect(outcome).resolves.toBe('cut off');
  });
});
