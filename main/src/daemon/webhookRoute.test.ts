import fs from 'fs';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionTrigger } from '../../../shared/types/sessionTrigger';
import type { SessionWebhook } from '../../../shared/types/sessionWebhook';
import { createDefaultRemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import { KeychainItemMissing } from '../services/keychain';
import type { SecretValueBackend } from '../services/paneSecrets';
import { SessionWebhooks } from '../services/webhooks/sessionWebhooks';
import { NOW, REPOSITORY, bytes, githubHeaders, githubRun, standardHeaders } from '../services/webhooks/webhookFixtures';
import { withWebhookCall } from '../services/webhooks/webhookRuns';
import { PaneCommandRegistry } from './commandRegistry';
import { PaneRemoteHttpApiServer } from './httpApiServer';
import { WebhookRoute } from './webhookRoute';

const GITHUB: SessionWebhook = { from: 'github', repository: REPOSITORY, result: 'failure' };
const NOT_FOUND = { status: 404, text: '{"ok":false,"result":"Not found"}' };

let folder: string;
const servers: PaneRemoteHttpApiServer[] = [];
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-webhooks-')); });
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
  fs.rmSync(folder, { recursive: true, force: true });
});

function memorySecrets(): SecretValueBackend & { saved: Map<string, string> } {
  const saved = new Map<string, string>();
  return {
    saved,
    storage: () => ({ kind: 'file', encrypted: true }),
    read: async key => { const value = saved.get(key); if (value === undefined) throw new Error('missing'); return value; },
    write: async (key, value) => { saved.set(key, value); },
    remove: async key => { saved.delete(key); },
  };
}

/** The real listener and the real webhook service, with one Session kept in memory. */
async function setup({ webhook = GITHUB, bodyTimeoutMs }: { webhook?: SessionWebhook; bodyTimeoutMs?: number } = {}) {
  let now = NOW;
  const trigger: SessionTrigger = { id: 't1', name: 'CI broke on main', prompt: 'Find the cause.', webhook, enabled: true, countedTo: new Date(NOW).toISOString(), runs: [] };
  const session = { id: 's1', name: 'App', agent: 'claude', triggers: [trigger] };
  const state = { sessions: [session], complete: true };
  const secrets = memorySecrets();
  const logged: string[] = [];
  const log = (message: string, error?: Error) => { logged.push(`${message} ${error?.stack ?? ''}`); };
  const service = () => new SessionWebhooks({
    sessions: {
      webhookTrigger: id => {
        const found = state.sessions.flatMap(item => item.triggers.filter(one => one.id === id).map(one => ({ sessionId: item.id, trigger: one })));
        return found[0] ?? null;
      },
      knowsEverySession: () => state.complete,
      webhookTriggerIds: () => new Set(state.sessions.flatMap(item => item.triggers.filter(one => one.webhook).map(one => one.id))),
      addWebhookCall: async (_sessionId, id, _checked, call) => {
        const target = state.sessions.find(item => item.triggers.some(one => one.id === id && one.enabled));
        if (!target) return false;
        target.triggers = target.triggers.map(one => one.id === id ? withWebhookCall(one, call, now) : one);
        return true;
      },
    },
    values: secrets, file: path.join(folder, 'webhook-calls.json'), origin: () => ({ address: 'https://example-computer.pane.example' }), now: () => now, log,
  });
  let webhooks = service();
  const link = await webhooks.renew('t1', webhook);
  const pathOf = (address: string | null) => new URL(address ?? '').pathname;
  const receiver = { has: (address: string) => webhooks.has(address), receive: (...args: Parameters<SessionWebhooks['receive']>) => webhooks.receive(...args), refuse: (...args: Parameters<SessionWebhooks['refuse']>) => webhooks.refuse(...args) };
  const config = createDefaultRemoteDaemonConfig();
  config.host.config = { ...config.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0 };
  const invoked = vi.fn(async () => []);
  const registry = new PaneCommandRegistry();
  registry.register('sessions:get-all', invoked);
  const server = new PaneRemoteHttpApiServer(registry, { getConfig: () => ({ remoteDaemon: config }) }, { webhooks: new WebhookRoute(receiver, log, bodyTimeoutMs) });
  servers.push(server);
  await server.start();
  const port = server.getAddress()!.port;

  const send = (options: { path?: string; method?: string; headers?: http.OutgoingHttpHeaders; body?: Buffer }) => new Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: options.path ?? pathOf(link.address), method: options.method ?? 'POST', headers: options.headers }, response => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString(), headers: response.headers }));
    });
    request.on('error', reject);
    request.end(options.body);
  });
  const secret = link.secret ?? '';
  const call = (event = githubRun(), more: { secret?: string; path?: string; headers?: http.OutgoingHttpHeaders } = {}) => {
    const body = bytes(event);
    return send({ path: more.path, body, headers: { ...githubHeaders(body, more.secret ?? secret), ...more.headers } });
  };
  return {
    link, secret, secrets, state, logged, port, send, call, invoked, path: pathOf(link.address),
    trigger: () => state.sessions[0].triggers[0],
    change: (fields: Partial<SessionTrigger>) => { session.triggers = session.triggers.map(item => ({ ...item, ...fields })); },
    status: () => webhooks.status('t1', webhook),
    renew: () => webhooks.renew('t1', webhook),
    restart: () => { webhooks = service(); },
    forgetGone: () => webhooks.forgetGone(),
    later: (ms: number) => { now += ms; },
  };
}

const answerOf = ({ status, text }: { status: number; text: string }) => ({ status, text });

describe('an address that leaked', () => {
  it('starts nothing without the secret, and looks exactly like one that never existed', async () => {
    const at = await setup();
    const unknown = `/hooks/${'A'.repeat(43)}`;
    const body = bytes(githubRun());
    const answers = [
      await at.send({ body }),
      await at.call(githubRun(), { secret: 'd'.repeat(64) }),
      await at.call(githubRun(), { path: unknown }),
      await at.send({ path: unknown, body }),
      await at.send({ path: '/hooks/', body }),
      await at.send({ path: '/hooks/%2e%2e%2finvoke', body }),
      await at.send({ path: `${at.path}/`, body, headers: githubHeaders(body, at.secret) }),
      ...await Promise.all(['GET', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'].map(method => at.send({ method }))),
      await at.send({ path: unknown, method: 'GET' }),
    ];
    for (const answer of answers) expect(answerOf(answer)).toEqual(NOT_FOUND);
    // The same headers too: nothing tells a real address from a made-up one.
    const headerNames = ({ headers }: { headers: http.IncomingHttpHeaders }) => Object.keys(headers).sort();
    expect(headerNames(answers[1])).toEqual(headerNames(answers[2]));
    expect(answers[1].headers['access-control-allow-origin']).toBeUndefined();
    expect(at.trigger().waiting).toBeUndefined();
  });

  it('opens nothing else on this computer, whatever the call carries', async () => {
    const at = await setup();
    const body = bytes({ channel: 'sessions:get-all', args: [] });
    expect((await at.send({ path: '/invoke', body, headers: githubHeaders(body, at.secret) })).status).toBe(401);
    expect(answerOf(await at.send({ body, headers: { authorization: `Bearer ${at.secret}` } }))).toEqual(NOT_FOUND);
    expect((await at.call({ channel: 'sessions:get-all', args: [] })).status).toBe(202);
    expect(at.invoked).not.toHaveBeenCalled();
    expect(at.trigger().waiting).toBeUndefined();
  });
});

describe('a signed call', () => {
  it('waits with its trigger before the sender hears that it was accepted', async () => {
    const at = await setup();
    const answer = await at.call();
    expect(answerOf(answer)).toEqual({ status: 202, text: '{"ok":true,"result":"accepted"}' });
    expect(at.trigger().waiting?.calls).toHaveLength(1);
    expect((await at.status()).calls).toMatchObject([{ outcome: 'accepted', detail: 'Tests failure, run 9000000001' }]);
  });

  it('counts once: sent again, with another delivery id, at the same moment, or after a restart', async () => {
    const at = await setup();
    const together = await Promise.all(Array.from({ length: 6 }, () => at.call()));
    expect(together.filter(answer => answer.text.includes('accepted'))).toHaveLength(1);
    expect((await at.call(githubRun(), { headers: { 'x-github-delivery': 'a-new-one' } })).text).toContain('repeated');
    at.restart();
    expect((await at.call()).text).toContain('repeated');
    // The day after, a copy is too old; it is never forgotten while it could still pass.
    at.later(23 * 3_600_000);
    expect((await at.call()).text).toContain('repeated');
    at.later(2 * 3_600_000);
    expect((await at.call()).status).toBe(400);
    expect(at.trigger().waiting?.calls).toHaveLength(1);
  });

  it('is refused past 60 in an hour, and a filtered or repeated flood pushes no real call out of the list', async () => {
    const at = await setup();
    for (let id = 1; id <= 60; id++) expect((await at.call(githubRun({ id }))).status).toBe(202);
    expect((await at.call(githubRun({ id: 61 }))).status).toBe(429);
    for (let id = 100; id < 160; id++) await at.call(githubRun({ id, conclusion: 'success' }));
    const { calls } = await at.status();
    expect(calls.filter(call => call.outcome === 'accepted')).toHaveLength(20);
    expect(calls.filter(call => call.outcome !== 'accepted')).toMatchObject([
      { outcome: 'refused', detail: 'More than 60 calls in an hour' }, { outcome: 'filtered', detail: 'Ended as success', count: 60 },
    ]);
    // One run, however many calls.
    expect(at.trigger().waiting).toMatchObject({ moreCalls: 55 });
    expect(at.trigger().waiting?.calls).toHaveLength(5);
    at.later(61 * 60_000);
    expect((await at.call(githubRun({ id: 62, updated_at: '2026-12-24T19:00:00Z' }))).status).toBe(202);
  });

  it('works for another app that signs the standard way, and never says what is in the secret’s place', async () => {
    const at = await setup({ webhook: { from: 'signed', fields: ['type'] } });
    expect(at.secret).toMatch(/^whsec_/);
    const body = bytes({ type: 'deploy.failed', password: 'hunter2' });
    expect((await at.send({ body, headers: standardHeaders(body, at.secret) })).status).toBe(202);
    expect((await at.send({ body, headers: standardHeaders(body, at.secret) })).text).toContain('repeated');
    expect(answerOf(await at.send({ body, headers: { ...standardHeaders(body, at.secret), 'webhook-id': 'msg_2' } }))).toEqual(NOT_FOUND);
    expect(at.trigger().waiting?.calls?.[0].values).toEqual([{ name: 'type', value: 'deploy.failed' }]);
  });
});

describe('a trigger that is paused, deleted or given a new secret', () => {
  it('stops at once, with the answer of an address that never existed', async () => {
    const at = await setup();
    at.change({ enabled: false });
    expect(answerOf(await at.call())).toEqual(NOT_FOUND);
    at.change({ enabled: true, webhook: { from: 'signed', fields: [] } });
    expect(answerOf(await at.call())).toEqual(NOT_FOUND);
    at.change({ webhook: GITHUB });
    expect((await at.call()).status).toBe(202);
    // Archived, moving or deleted: the Session's triggers are not there.
    at.state.sessions = [];
    expect(answerOf(await at.call(githubRun({ id: 2 })))).toEqual(NOT_FOUND);
    // After a damaged Session file the trigger only seems gone, and the file's saved copy may bring it back.
    at.state.complete = false;
    await at.forgetGone();
    expect(at.secrets.saved.size).toBe(1);
    at.state.complete = true;
    await at.forgetGone();
    expect(at.secrets.saved.size).toBe(0);
    expect(fs.readFileSync(path.join(folder, 'webhook-calls.json'), 'utf8')).toBe('{"version":1,"triggers":{}}\n');
  });

  it('a new address and secret end the old ones', async () => {
    const at = await setup();
    const next = await at.renew();
    expect(next.address).not.toBe(at.link.address);
    expect(next.secret).not.toBe(at.secret);
    expect(answerOf(await at.call())).toEqual(NOT_FOUND);
    expect(answerOf(await at.call(githubRun(), { path: new URL(next.address ?? '').pathname }))).toEqual(NOT_FOUND);
    expect((await at.call(githubRun(), { path: new URL(next.address ?? '').pathname, secret: next.secret })).status).toBe(202);
  });
});

describe('a flood', () => {
  it('of a body over 1 MB is cut off, without its rest being read', async () => {
    const at = await setup();
    const socket = net.connect(at.port, '127.0.0.1');
    const closed = new Promise<string>(resolve => {
      let text = '';
      socket.on('data', chunk => { text += chunk.toString(); });
      socket.on('close', () => resolve(text));
      socket.on('error', () => undefined);
    });
    socket.write(`POST ${at.path} HTTP/1.1\r\nHost: x\r\nContent-Length: 50000000\r\n\r\n`);
    socket.write(Buffer.alloc(1024 * 1024 + 1, 0x20));
    expect(await closed).toContain('404 Not Found');
    expect((await at.status()).calls).toMatchObject([{ outcome: 'refused', detail: 'Larger than 1 MB' }]);
  });

  it('of callers that never finish keeps no real call out, and shows nobody that the address is real', async () => {
    const at = await setup();
    const idle = (path: string) => {
      const socket = net.connect(at.port, '127.0.0.1');
      const state = { socket, ended: false, closed: new Promise<void>(resolve => { socket.on('close', () => { state.ended = true; resolve(); }); }) };
      socket.on('error', () => undefined);
      socket.resume();
      socket.write(`POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{`);
      return state;
    };
    const paths = [at.path, `/hooks/${'A'.repeat(43)}`];
    for (const path of paths) {
      const held: Array<ReturnType<typeof idle>> = [];
      for (let count = 0; count < 9; count++) {
        held.push(idle(path));
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      // The ninth takes the place of the first, at a real address and at a made-up one.
      await held[0].closed;
      expect(held.map(item => item.ended)).toEqual([true, ...Array.from({ length: 8 }, () => false)]);
      if (path === at.path) expect((await at.call()).text).toContain('accepted');
      for (const { socket } of held) socket.destroy();
    }
    expect((await at.status()).calls).toContainEqual(expect.objectContaining({ outcome: 'refused', detail: 'Too many calls at once', count: 2 }));
  });

  it('that has ended does not lift the limit for the ones after it when it closes', async () => {
    const refused: string[] = [];
    const route = new WebhookRoute({ has: async () => true, receive: () => new Promise(() => undefined), refuse: (_address, detail) => { refused.push(detail); } });
    const open = async () => {
      const request = new http.IncomingMessage(new net.Socket());
      request.method = 'POST';
      void route.handle(request, new http.ServerResponse(request), `/hooks/${'A'.repeat(43)}`);
      await new Promise(resolve => setImmediate(resolve));
      return request;
    };
    const first = await open();
    first.push(null);
    await new Promise(resolve => setImmediate(resolve));
    const open9 = [await open()];
    first.destroy();
    await new Promise(resolve => setImmediate(resolve));
    for (let count = 0; count < 8; count++) open9.push(await open());
    expect(refused).toEqual(['Too many calls at once']);
    for (const request of open9) request.destroy();
  });

  it('of tiny pieces is put together as it was sent, also when it is long', async () => {
    const at = await setup();
    const body = bytes({ ...githubRun(), padding: 'é'.repeat(150_000) });
    const { status } = await new Promise<{ status: number }>((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port: at.port, path: at.path, method: 'POST', headers: githubHeaders(body, at.secret) }, response => { response.resume(); resolve({ status: response.statusCode ?? 0 }); });
      request.on('error', reject);
      for (let start = 0; start < 5_000; start++) request.write(body.subarray(start, start + 1));
      for (let start = 5_000; start < body.length; start += 7_001) request.write(body.subarray(start, start + 7_001));
      request.end();
    });
    expect(status).toBe(202);
    expect(at.trigger().waiting?.calls).toHaveLength(1);
  });

  it('of a body in more pieces than a network makes is cut off', async () => {
    const at = await setup();
    const socket = net.connect(at.port, '127.0.0.1');
    socket.on('error', () => undefined);
    const closed = new Promise<string>(resolve => { let text = ''; socket.on('data', chunk => { text += chunk.toString(); }); socket.on('close', () => resolve(text)); });
    socket.write(`POST ${at.path} HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n${'1\r\na\r\n'.repeat(10_001)}`);
    expect(await closed).toContain('404 Not Found');
    expect((await at.status()).calls).toMatchObject([{ outcome: 'refused', detail: 'In too many pieces' }]);
  });

  it('of slow callers is cut off, takes at most 8 places of its own address, and leaves another address working', async () => {
    const at = await setup({ bodyTimeoutMs: 300 });
    const slow = Array.from({ length: 12 }, () => {
      const socket = net.connect(at.port, '127.0.0.1');
      socket.on('error', () => undefined);
      socket.write(`POST ${at.path} HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{`);
      return new Promise<void>(resolve => { socket.on('close', () => resolve()); socket.resume(); });
    });
    await Promise.all(slow);
    const details = Object.fromEntries((await at.status()).calls.map(call => [call.detail, call.count ?? 1]));
    expect(details).toEqual({ 'Too many calls at once': 4, 'It took too long to arrive': 8 });
    expect((await at.call()).status).toBe(202);
  });
});

describe('the secret', () => {
  it('is only in the secret store: not in the call record, a log, a status, an answer or the Session', async () => {
    const at = await setup();
    await at.call();
    await at.call(githubRun(), { secret: 'd'.repeat(64) });
    at.restart();
    const kept = [fs.readFileSync(path.join(folder, 'webhook-calls.json'), 'utf8'), at.logged.join('\n'), JSON.stringify(await at.status()), JSON.stringify(at.state.sessions)].join('\n');
    expect(kept).not.toContain(at.secret);
    expect(kept.replace(at.link.address ?? '', '')).not.toContain(at.path.slice('/hooks/'.length));
    expect([...at.secrets.saved.keys()]).toEqual(['webhook:t1']);
  });

  it('that can’t be read refuses every call and says so, and a broken call record starts again without losing the address', async () => {
    const at = await setup();
    const saved = at.secrets.saved.get('webhook:t1') ?? '';
    at.secrets.saved.set('webhook:t1', 'not what Pane wrote');
    at.restart();
    expect(answerOf(await at.call())).toEqual(NOT_FOUND);
    expect(await at.status()).toMatchObject({ ready: true, address: null, unreachable: expect.stringContaining('can’t read') });
    at.secrets.saved.set('webhook:t1', saved);
    expect(answerOf(await at.call())).toEqual(NOT_FOUND);
    at.later(61_000);
    expect((await at.call()).status).toBe(202);

    fs.writeFileSync(path.join(folder, 'webhook-calls.json'), '{"version":1,"triggers":{"t1":');
    at.restart();
    expect((await at.call(githubRun({ id: 5 }))).status).toBe(202);
    expect(fs.existsSync(path.join(folder, 'webhook-calls.json.unreadable'))).toBe(true);

    // With no secret at all, as for a proposal nobody turned on, there is nothing to unlock: turning it on makes one.
    at.secrets.read = async () => { throw new KeychainItemMissing('No value is stored for it on this host'); };
    at.restart();
    expect(await at.status()).toMatchObject({ ready: false, address: null });
  });

  it('typed by the person must be long enough, and is not shown back', async () => {
    const webhooks = new SessionWebhooks({ sessions: { webhookTrigger: () => null, webhookTriggerIds: () => new Set(), knowsEverySession: () => true, addWebhookCall: async () => false }, values: memorySecrets(), file: path.join(folder, 'own.json'), origin: () => ({ address: null, unreachable: 'Off' }) });
    await expect(webhooks.renew('t9', GITHUB, 'short')).rejects.toMatchObject({ code: 'ERR_WEBHOOK_SECRET', message: expect.not.stringContaining('short.') });
    expect(await webhooks.renew('t9', GITHUB, 'a-long-enough-secret')).toEqual({ address: null, unreachable: 'Off' });
    // Dots shown in place of a secret would be saved as a key that anyone can guess, or as none at all.
    const signed: SessionWebhook = { from: 'signed', fields: [] };
    for (const hidden of ['•'.repeat(20), '*'.repeat(32), `whsec_${'•'.repeat(20)}`, `whsec_${'x'.repeat(32)}`, `v1,whsec_${'0'.repeat(32)}`, `sk_live_${'*'.repeat(24)}`, 'whsec_MfKQ************', 'whsec_c2hvcnQ=', 'whsec_not base64 at all!!']) {
      await expect(webhooks.renew('t9', signed, hidden)).rejects.toMatchObject({ code: 'ERR_WEBHOOK_SECRET', message: expect.not.stringContaining(hidden) });
    }
    expect(await webhooks.renew('t9', signed, 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw')).toEqual({ address: null, unreachable: 'Off' });
  });
});
