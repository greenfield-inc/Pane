import http from 'http';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { normalizeRemoteDaemonConfig } from '../../../../shared/types/remoteDaemon';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import type { AppConfig } from '../../types/config';
import type { ConfigManager } from '../configManager';
import { settleAfterFreeze, TargetAnswerError, type FreezeWait } from './afterFreeze';
import { linkedMoveComputers, resolvePeer } from './peer';

/** A linked computer's Pane: an HTTP server that answers `/invoke` as a host does, or drops the connection. */
let server: http.Server;
let url: string;
let calls: Array<{ authorization?: string; channel: string }>;
let answer: () => { status: number; body: object } | 'drop';

beforeEach(async () => {
  calls = [];
  answer = () => ({ status: 200, body: { ok: true, result: { stage: 'built' } } });
  server = http.createServer((request, response) => {
    let text = '';
    request.on('data', chunk => { text += chunk; });
    request.on('end', () => {
      calls.push({ authorization: request.headers.authorization, channel: decodeBoundary(JSON.parse(text), boundary.object({ channel: boundary.string })).channel });
      const reply = answer();
      if (reply === 'drop') { request.socket.destroy(); return; }
      response.writeHead(reply.status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  // SAFETY: a TCP server that is listening reports an AddressInfo.
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => new Promise<void>(resolve => { server.close(() => resolve()); }));

const relay = (baseUrl: string, token = 'link-token') => ({ id: `relay:${baseUrl}`, kind: 'relay', source: 'link', baseUrl, token, relay: { computerId: 'studiorelayid', fingerprint: 'key' } });
function configWith(...computers: object[]): Pick<ConfigManager, 'getConfig'> {
  const remoteDaemon = normalizeRemoteDaemonConfig(JSON.parse(JSON.stringify({ client: { mode: 'local', computers } })));
  // SAFETY: peers read only `remoteDaemon` from the config.
  return { getConfig: () => ({ remoteDaemon }) as AppConfig };
}
const studio = (...routes: object[]) => ({ id: 'studio', label: 'Studio', routes });
const status = boundary.object({ stage: boundary.string });

describe('a linked computer as a move target', () => {
  it('is called over the next saved route when the first does not connect, then over that one first', async () => {
    const peer = resolvePeer('Studio', configWith(studio({ id: 'public:x', kind: 'public', source: 'link', baseUrl: 'http://127.0.0.1:9', token: 'link-token' }, relay(url))), 'studio');
    await expect(peer.invoke('runpane:move:status', [{ moveId: 'm1' }], status, 5_000)).resolves.toEqual({ stage: 'built' });
    expect(calls).toEqual([{ authorization: 'Bearer link-token', channel: 'runpane:move:status' }]);
  });

  it.each([
    ['a Pane without move calls', 404, 'ERR_UNKNOWN_CHANNEL', 'ERR_MOVE_TARGET_OUTDATED'],
    ['a link that is not for a computer', 403, 'ERR_WORKSPACE_ONLY_COMMAND', 'ERR_MOVE_NOT_LINKED'],
    ['a link it revoked', 401, 'ERR_REMOTE_DAEMON_AUTH_INVALID', 'ERR_MOVE_NOT_LINKED'],
    ['its own reason', 500, 'ERR_MOVE_DISK', 'ERR_MOVE_DISK'],
  ])('says plainly when the other side refuses: %s', async (_case, httpStatus, code, expected) => {
    answer = () => ({ status: httpStatus, body: { ok: false, error: { message: 'No.', code } } });
    const peer = resolvePeer('Studio', configWith(studio(relay(url))), 'studio');
    await expect(peer.invoke('runpane:move:status', [{}], status, 5_000)).rejects.toMatchObject({ code: expected });
  });

  it('sends nothing to a computer no longer saved, unlinked, or only watched', async () => {
    for (const config of [configWith(), configWith(studio(relay(url, ''))), configWith(studio(relay(url, 'pane_read_x')))]) {
      await expect(resolvePeer('Studio', config, 'studio').invoke('runpane:move:status', [{}], status, 5_000)).rejects.toMatchObject({ code: 'ERR_MOVE_NOT_LINKED' });
    }
    expect(calls).toEqual([]);
  });

  it('keeps a frozen Session frozen through a dropped connection and a revoked link, until the target says it started', async () => {
    const peer = resolvePeer('Studio', configWith(studio(relay(url))), 'studio');
    const replies: Array<ReturnType<typeof answer>> = [
      'drop',
      { status: 401, body: { ok: false, error: { message: 'No.', code: 'ERR_REMOTE_DAEMON_AUTH_INVALID' } } },
      { status: 200, body: { ok: true, result: { stage: 'started' } } },
    ];
    answer = () => replies.shift() ?? 'drop';
    const ask = async () => {
      const { stage } = await peer.invoke('runpane:move:status', [{ moveId: 'm1' }], boundary.object({ stage: boundary.literal('started') }), 5_000);
      return { moveId: 'm1', stage, panesDone: 1, panesTotal: 1 };
    };
    const waits: FreezeWait['kind'][] = [];
    const outcome = await settleAfterFreeze({ status: ask, start: ask, rollBack: ask }, { onWait: wait => waits.push(wait.kind), stopped: () => false, sleep: async () => undefined });
    expect(waits).toEqual(['unreachable', 'answeredError']);
    expect(outcome?.kind).toBe('committed');
  });

  it('a lost connection is never taken for the target\'s own answer', async () => {
    answer = () => 'drop';
    const error = await resolvePeer('Studio', configWith(studio(relay(url))), 'studio').invoke('runpane:move:status', [{}], status, 5_000).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: 'ERR_MOVE_UNREACHABLE', message: "Pane on Studio didn't answer." });
    expect(error).not.toBeInstanceOf(TargetAnswerError);
  });
});

describe('linkedMoveComputers', () => {
  it('lists linked computers without their addresses or tokens, and leaves out ones that are not linked', () => {
    const listed = linkedMoveComputers(configWith(
      studio(relay(url)),
      { id: 'watched', label: 'Sam\'s Mac', routes: [relay('https://w.example', 'pane_read_x')] },
      { id: 'code', label: 'By code', routes: [{ id: 'public:c', kind: 'public', source: 'manual', baseUrl: 'https://c.example', token: 'code' }] },
      { id: 'gone', label: 'Unlinked', routes: [relay('https://g.example', '')] },
    ));
    expect(listed).toEqual([{ id: 'studio', name: 'Studio' }, { id: 'watched', name: 'Sam\'s Mac', readOnly: true }]);
  });
});
