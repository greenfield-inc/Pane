import { afterEach, describe, expect, it, vi } from 'vitest';
import dns from 'dns';
import { readFileSync } from 'fs';
import net, { type AddressInfo } from 'net';
import { join } from 'path';
import { Duplex } from 'stream';
import tls from 'tls';
import { invokeRemoteDaemon } from '../../../../packages/runpane/src/daemonClient';
import { createDefaultRemoteDaemonConfig } from '../../../../shared/types/remoteDaemon';
import { boundary } from '../../../../shared/validation/boundaryDecoder';
import { hashRemoteDaemonToken } from '../auth';
import { PaneCommandRegistry } from '../commandRegistry';
import { PaneRemoteHttpApiServer } from '../httpApiServer';
import { loadComputerKey } from './computerKey';
import { createComputerTlsServer } from './computerTlsServer';
import { DOMAIN } from './__fixtures__/fakeRelay';

const fixture = (name: string) => readFileSync(join(__dirname, '__fixtures__', name));

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const SEND_BUFFER_BYTES = 128 * 1024;
const PACKET_BYTES = 8 * 1024;

/**
 * `client` as a computer's socket to another machine behaves: a write completes once it fits the send
 * buffer, which empties at the network's pace, and closing still delivers what the buffer holds.
 * Loopback's own buffers grow to several MB, which hides a reply cut short.
 */
function overNetwork(client: net.Socket): Duplex {
  const queued: Buffer[] = [];
  let queuedBytes = 0;
  let closing = false;
  let accepted: (() => void) | null = null;
  const timer = setInterval(() => {
    const chunk = queued.shift();
    if (chunk) {
      client.write(chunk);
      queuedBytes -= chunk.length;
      if (accepted && queuedBytes <= SEND_BUFFER_BYTES) {
        const done = accepted;
        accepted = null;
        done();
      }
    } else if (closing) {
      clearInterval(timer);
      client.end();
    }
  }, 1);
  const stream = new Duplex({
    read: () => { client.resume(); },
    write(chunk: Buffer, _encoding, done) {
      for (let at = 0; at < chunk.length; at += PACKET_BYTES) queued.push(chunk.subarray(at, at + PACKET_BYTES));
      queuedBytes += chunk.length;
      if (queuedBytes <= SEND_BUFFER_BYTES) done();
      else accepted = done;
    },
    destroy(error, done) {
      // What had not fitted the send buffer never left the process.
      while (queuedBytes > SEND_BUFFER_BYTES) queuedBytes -= queued.pop()?.length ?? 0;
      closing = true;
      done(error);
    },
  });
  client.on('data', (chunk) => { if (!stream.push(chunk)) client.pause(); });
  client.on('end', () => { stream.push(null); });
  client.on('error', () => stream.destroy());
  return stream;
}

describe('computer TLS server', () => {
  it('delivers a long reply whole to runpane, though Pane closes its side as soon as it has answered', async () => {
    const registry = new PaneCommandRegistry();
    registry.register('sessions:get-all', async (size: number) => 'x'.repeat(size));
    const remoteDaemon = createDefaultRemoteDaemonConfig();
    remoteDaemon.host.config = { ...remoteDaemon.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0 };
    remoteDaemon.host.clients = [{ id: 'client-1', label: 'Laptop', createdAt: '2026-01-01T00:00:00.000Z', tokenHash: hashRemoteDaemonToken('secret-token') }];
    const pane = new PaneRemoteHttpApiServer(registry, { getConfig: () => ({ remoteDaemon }) });
    await pane.start();
    cleanups.push(() => pane.stop());

    const key = await loadComputerKey({ read: async () => fixture('computer.key').toString(), write: async () => undefined });
    const context = tls.createSecureContext({ key: fixture('computer.key'), cert: fixture('computer.pem') });
    const computer = createComputerTlsServer({
      id: key.id,
      domain: DOMAIN,
      secureContext: () => context,
      target: () => pane.getAddress()?.port ?? null,
    });
    cleanups.push(() => computer.close());
    const front = net.createServer((client) => computer.accept(overNetwork(client), '203.0.113.9'));
    await new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => { front.close(); });

    const defaultCas = tls.getCACertificates('default');
    tls.setDefaultCACertificates([...defaultCas, fixture('ca.pem').toString()]);
    cleanups.push(() => tls.setDefaultCACertificates(defaultCas));
    // The computer's public name does not resolve here.
    // SAFETY: Node calls lookup with an options object and a callback, as this stand-in expects.
    const lookup = vi.spyOn(dns, 'lookup').mockImplementation(((_host: string, options: dns.LookupOptions, done: (...answer: unknown[]) => void) => {
      if (options.all) done(null, [{ address: '127.0.0.1', family: 4 }]);
      else done(null, '127.0.0.1', 4);
    }) as typeof dns.lookup);
    cleanups.push(() => lookup.mockRestore());
    // SAFETY: the server listens on a host and port, so it reports an AddressInfo.
    const { port } = front.address() as AddressInfo;
    const target = { machine: 'Studio Mac', id: 'studio', routes: [{ kind: 'lan', baseUrl: `https://${key.id}.${DOMAIN}:${port}`, token: 'secret-token' }] };

    const lost: string[] = [];
    for (const size of [100_000, 135_000, 200_000, 1_000_000, 5_000_000]) {
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        await invokeRemoteDaemon(target, 'sessions:get-all', [size], boundary.string).then(
          (reply) => { if (reply.length !== size) lost.push(`${size} bytes: got ${reply.length}`); },
          (error: Error) => lost.push(`${size} bytes: ${error.message}`),
        );
      }
    }
    expect(lost).toEqual([]);
  }, 60_000);
});
