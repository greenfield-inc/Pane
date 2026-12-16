import { readFileSync } from 'fs';
import https from 'https';
import type { AddressInfo } from 'net';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { X509Certificate } from 'crypto';
import { choosePath, DirectPath, type PathChoice, type PathProbe } from './directPath';

function run(probes: PathProbe[], start: PathChoice = { path: 'relay', streak: 0 }): PathChoice['path'][] {
  const paths: PathChoice['path'][] = [];
  let choice = start;
  for (const probe of probes) {
    choice = choosePath(choice, probe);
    paths.push(choice.path);
  }
  return paths;
}

describe('choosePath', () => {
  it('moves to the direct path after it is clearly faster for three probes in a row', () => {
    const lan = { relay: 80, direct: 3 };
    expect(run([lan, lan, lan, lan])).toEqual(['relay', 'relay', 'direct', 'direct']);
  });

  it('starts counting again when one probe in the run is not clearly faster', () => {
    const lan = { relay: 80, direct: 3 };
    expect(run([lan, lan, { relay: 80, direct: 78 }, lan, lan, lan])).toEqual(['relay', 'relay', 'relay', 'relay', 'relay', 'direct']);
  });

  it('stays put when the other path is only a little faster', () => {
    // 10% quicker, and 2 ms quicker: neither is "clearly".
    const slightly = [{ relay: 100, direct: 90 }, { relay: 10, direct: 8 }];
    expect(run([...slightly, ...slightly, ...slightly])).toEqual(['relay', 'relay', 'relay', 'relay', 'relay', 'relay']);
  });

  it('falls back to the relay at once when the direct path fails a probe', () => {
    expect(run([{ relay: 80, direct: null }], { path: 'direct', streak: 0 })).toEqual(['relay']);
  });

  it('moves back to the relay only after the relay is clearly faster for three probes', () => {
    const relayWins = { relay: 20, direct: 200 };
    expect(run([relayWins, relayWins, relayWins], { path: 'direct', streak: 0 })).toEqual(['direct', 'direct', 'relay']);
  });

  it('keeps the current path when the other one fails, or both do', () => {
    expect(run([{ relay: 80, direct: null }, { relay: null, direct: null }])).toEqual(['relay', 'relay']);
  });
});

interface DirectPathInternal {
  port: number | null;
  probing: boolean;
  relayAgent: https.Agent;
  directAgent: https.Agent;
  probe(): Promise<void>;
}

function asDirectPathInternal(value: DirectPath): DirectPathInternal {
  // SAFETY: DirectPath exposes these fields at runtime; this test exercises probe() recovery after mid-body socket close.
  return value as DirectPathInternal;
}

describe('DirectPath roundTrip resilience', () => {
  const cleanups: Array<() => void | Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.();
  });

  it('does not wedge probing when a server destroys the socket mid-body', async () => {
    const caPem = readFileSync(join(__dirname, '__fixtures__', 'ca.pem'));
    const keyPem = readFileSync(join(__dirname, '__fixtures__', 'computer.key'));
    const certPem = readFileSync(join(__dirname, '__fixtures__', 'computer.pem'));
    const fingerprint = new X509Certificate(certPem).fingerprint256;
    let requests = 0;
    const server = https.createServer({ key: keyPem, cert: certPem }, (_req, res) => {
      requests += 1;
      if (requests === 1) {
        // Send headers promising a body, then abruptly destroy the socket mid-body
        res.writeHead(200, { 'content-length': '100' });
        res.write('partial');
        res.socket?.destroy();
        return;
      }
      res.writeHead(200, { 'content-length': '2' });
      res.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    // SAFETY: bound to 127.0.0.1 so address() returns AddressInfo.
    const port = (server.address() as AddressInfo).port;

    const directPath = new DirectPath({
      bin: '/nonexistent/pane-direct',
      baseUrl: new URL(`https://75rnqtlvttepjja3.relay.test:${port}/`),
      fingerprint,
      label: 'test-computer',
    });
    cleanups.push(() => directPath.close());

    const loopbackLookup: NonNullable<https.AgentOptions['lookup']> = (_host, options, callback) => {
      if (options.all) {
        callback(null, [{ address: '127.0.0.1', family: 4 }]);
        return;
      }
      callback(null, '127.0.0.1', 4);
    };
    const internal = asDirectPathInternal(directPath);
    const testRelayAgent = new https.Agent({ keepAlive: true, maxSockets: 16, ca: caPem, lookup: loopbackLookup });
    const testDirectAgent = new https.Agent({ keepAlive: true, maxSockets: 16, ca: caPem, lookup: loopbackLookup });
    cleanups.push(() => { testRelayAgent.destroy(); testDirectAgent.destroy(); });
    internal.relayAgent = testRelayAgent;
    internal.directAgent = testDirectAgent;
    internal.port = port;
    await internal.probe();
    expect(internal.probing).toBe(false);
    expect(requests).toBeGreaterThanOrEqual(2);

    // Subsequent probe must execute (proving probing is not wedged).
    const before = requests;
    await internal.probe();
    expect(internal.probing).toBe(false);
    expect(requests).toBeGreaterThan(before);
  });
});
