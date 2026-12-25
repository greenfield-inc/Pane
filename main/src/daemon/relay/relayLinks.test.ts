import { afterEach, describe, expect, it } from 'vitest';
import { createHash, generateKeyPairSync, sign, X509Certificate, type KeyObject } from 'crypto';
import { readFileSync } from 'fs';
import https from 'https';
import type { AddressInfo } from 'net';
import { join } from 'path';
import { createDefaultRemoteDaemonConfig } from '../../../../shared/types/remoteDaemon';
import type { RelayComputer } from '../../../../shared/types/relay';
import type { AppConfig } from '../../types/config';
import { ComputerLinking } from './computerLinking';
import { createComputerCaller, createComputerPoster, RelayLinks } from './relayLinks';

const fixture = (name: string) => readFileSync(join(__dirname, '__fixtures__', name));
const COMPUTER_ID = '75rnqtlvttepjja3';
const DOMAIN = 'relay.test';
const COMPUTER = `${COMPUTER_ID}.${DOMAIN}`;

const servers: https.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  for (let n = length; n > 0; n >>= 8) bytes.unshift(n & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInteger(bytes: Buffer): Buffer {
  const padded = (bytes[0] & 0x80) !== 0 ? Buffer.concat([Buffer.from([0x00]), bytes]) : bytes;
  return derTag(0x02, padded);
}

function derBitString(bytes: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), bytes]));
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number);
  const encoded: number[] = [parts[0] * 40 + parts[1]];
  for (const part of parts.slice(2)) {
    const chunk = [part & 0x7f];
    for (let n = part >>> 7; n > 0; n >>>= 7) chunk.unshift((n & 0x7f) | 0x80);
    encoded.push(...chunk);
  }
  return derTag(0x06, Buffer.from(encoded));
}

function derName(commonName: string): Buffer {
  return derSeq(derSet(derSeq(derOid('2.5.4.3'), derTag(0x0c, Buffer.from(commonName, 'utf8')))));
}

function derUtcTime(iso: string): Buffer {
  return derTag(0x17, Buffer.from(iso, 'ascii'));
}

function signX509(opts: {
  serial: number;
  issuerCn: string;
  subjectCn: string;
  subjectPublicKey: KeyObject;
  signerPrivateKey: KeyObject;
  isCa?: boolean;
  sanDns?: string[];
}): string {
  const ecdsaSha256 = derSeq(derOid('1.2.840.10045.4.3.2'));
  const spki = opts.subjectPublicKey.export({ format: 'der', type: 'spki' });
  const extensions: Buffer[] = [];
  if (opts.isCa) {
    extensions.push(derSeq(
      derOid('2.5.29.19'),
      Buffer.from([0x01, 0x01, 0xff]), // critical = TRUE
      derTag(0x04, derSeq(Buffer.from([0x01, 0x01, 0xff]))), // cA = TRUE
    ));
  }
  if (opts.sanDns?.length) {
    const names = opts.sanDns.map((dns) => derTag(0x82, Buffer.from(dns, 'ascii')));
    extensions.push(derSeq(derOid('2.5.29.17'), derTag(0x04, derSeq(...names))));
  }
  const tbs = derSeq(
    derTag(0xa0, derInteger(Buffer.from([0x02]))), // v3
    derInteger(Buffer.from([opts.serial])),
    ecdsaSha256,
    derName(opts.issuerCn),
    derSeq(derUtcTime('240101000000Z'), derUtcTime('390101000000Z')),
    derName(opts.subjectCn),
    spki,
    ...(extensions.length ? [derTag(0xa3, derSeq(...extensions))] : []),
  );
  const signature = sign('sha256', tbs, opts.signerPrivateKey);
  const certDer = derSeq(tbs, ecdsaSha256, derBitString(signature));
  const b64 = certDer.toString('base64').replace(/.{1,64}/gu, '$&\n');
  return `-----BEGIN CERTIFICATE-----\n${b64}-----END CERTIFICATE-----\n`;
}

/** Creates an ephemeral test CA and a valid CA-signed leaf cert for `hostname` with a fresh EC keypair. */
function makeRogueCaAndLeaf(hostname: string) {
  const ca = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const leaf = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const caPem = signX509({
    serial: 1,
    issuerCn: 'Rogue Test CA',
    subjectCn: 'Rogue Test CA',
    subjectPublicKey: ca.publicKey,
    signerPrivateKey: ca.privateKey,
    isCa: true,
  });
  const leafPem = signX509({
    serial: 2,
    issuerCn: 'Rogue Test CA',
    subjectCn: hostname,
    subjectPublicKey: leaf.publicKey,
    signerPrivateKey: ca.privateKey,
    sanDns: [hostname],
  });
  const leafKeyPem = leaf.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  return { caPem, leafPem, leafKeyPem };
}

function makeRedeemer(post: ReturnType<typeof createComputerPoster>) {
  let config = createDefaultRemoteDaemonConfig();
  const configManager = {
    getConfig: () => ({ remoteDaemon: config }),
    updateConfigWith: async (update: (current: AppConfig) => Partial<AppConfig>) => {
      // SAFETY: RelayLinks reads and writes only remoteDaemon.
      const current = { remoteDaemon: config } as AppConfig;
      const patch = update(current);
      if (patch.remoteDaemon) config = patch.remoteDaemon;
      return { ...current, remoteDaemon: config };
    },
  };
  const selfDigest = createHash('sha256').update('redeemer-key').digest();
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = '';
  for (const byte of selfDigest.subarray(0, 10)) bits += byte.toString(2).padStart(8, '0');
  let selfId = '';
  for (let at = 0; at < 80; at += 5) selfId += alphabet[Number.parseInt(bits.slice(at, at + 5), 2)];
  const self: RelayComputer = {
    id: selfId,
    name: 'Redeemer Mac',
    domain: DOMAIN,
    address: `https://${selfId}.${DOMAIN}`,
    local: [],
    fingerprint: selfDigest.toString('base64url'),
  };
  const links = new RelayLinks({
    config: configManager,
    self: () => self,
    call: async () => { throw new Error('unexpected call'); },
    sharerConfirmed: () => undefined,
    disconnect: () => undefined,
    connectedClientIds: () => new Set(),
  });
  const linking = new ComputerLinking({
    links,
    self: () => self,
    routesReport: () => undefined,
    post,
    call: async () => { throw new Error('unexpected call'); },
  });
  return { linking, links, config: () => config };
}

describe('calling a linked computer', () => {
  it('fails when the computer drops the connection partway through its answer', async () => {
    const server = https.createServer({ cert: fixture('computer.pem'), key: fixture('computer.key') }, (request, response) => {
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
      response.write('{"ok":true,');
      setTimeout(() => response.socket?.destroy(), 50);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    // SAFETY: a server listening on a host and port reports an AddressInfo.
    const { port } = server.address() as AddressInfo;
    const call = createComputerCaller({ dial: { host: '127.0.0.1', port }, extraCa: fixture('ca.pem').toString() });

    const answer = call({ id: 'relay-x', label: 'Build Box', baseUrl: `https://${COMPUTER}`, token: 'link-token', transport: 'http+sse' }, 'relay:client:computer', []);
    const settled = await Promise.race([
      answer.then(() => 'resolved', (error: Error) => error.message),
      new Promise((resolve) => { setTimeout(resolve, 3_000, 'still waiting'); }),
    ]);

    expect(settled).toBe('Build Box stopped answering partway through its reply.');
  });
});

describe('pairing SPKI-to-computerId pinning (F-06)', () => {
  const linkUrl = `https://${DOMAIN}/pair#s=secret-123&c=${COMPUTER_ID}&n=Build+Box`;
  const realFingerprint = createHash('sha256')
    .update(new X509Certificate(fixture('computer.pem')).publicKey.export({ format: 'der', type: 'spki' }))
    .digest('base64url');

  it('refuses a valid CA-signed cert whose SPKI does not match computerId before /pair/preview or /pair/exchange is sent and drops minted tokens', async () => {
    const { caPem, leafPem, leafKeyPem } = makeRogueCaAndLeaf(COMPUTER);
    const seenPaths: string[] = [];
    const server = https.createServer({ cert: leafPem, key: leafKeyPem }, (request, response) => {
      seenPaths.push(request.url ?? '');
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    // SAFETY: a server listening on a host and port reports an AddressInfo.
    const { port } = server.address() as AddressInfo;
    const poster = createComputerPoster({ dial: { host: '127.0.0.1', port }, extraCa: caPem });
    const { linking, config } = makeRedeemer(poster);

    await expect(linking.preview(linkUrl)).rejects.toThrow(/key that does not match its computer id/u);
    expect(seenPaths).toEqual([]);

    // Even if preview succeeded (e.g. direct /pair/exchange MITM), exchange must fail before sending the minted token and drop it.
    const exchangePoster: typeof poster = async (address, path, body, label, computerId) => {
      if (path === '/pair/preview') {
        return {
          status: 200,
          json: { ok: true, group: [{ id: COMPUTER_ID, name: 'Build Box' }], expiresAt: '2030-01-01T00:00:00Z' },
        };
      }
      return poster(address, path, body, label, computerId);
    };
    const redeemer = makeRedeemer(exchangePoster);
    await expect(redeemer.linking.redeem(linkUrl, 'full')).rejects.toThrow(/key that does not match its computer id/u);
    expect(seenPaths).toEqual([]);
    expect(config().host.clients).toEqual([]);
    expect(redeemer.config().host.clients).toEqual([]);
  });

  it('accepts a matching SPKI cert for both /pair/preview and /pair/exchange', async () => {
    const server = https.createServer({ cert: fixture('computer.pem'), key: fixture('computer.key') }, (request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      if (request.url === '/pair/preview') {
        response.end(JSON.stringify({
          ok: true,
          group: [{ id: COMPUTER_ID, name: 'Build Box' }],
          expiresAt: '2030-01-01T00:00:00Z',
        }));
        return;
      }
      response.end(JSON.stringify({
        ok: true,
        token: 'maker-token-abc',
        computer: {
          id: COMPUTER_ID,
          name: 'Build Box',
          domain: DOMAIN,
          address: `https://${COMPUTER}`,
          local: [],
          fingerprint: realFingerprint,
        },
        linked: [],
      }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    // SAFETY: a server listening on a host and port reports an AddressInfo.
    const { port } = server.address() as AddressInfo;
    const poster = createComputerPoster({ dial: { host: '127.0.0.1', port }, extraCa: fixture('ca.pem').toString() });
    const { linking, links } = makeRedeemer(poster);

    const preview = await linking.preview(linkUrl);
    expect(preview.maker).toBe('Build Box');

    const redeemed = await linking.redeem(linkUrl, 'full');
    expect(redeemed.linked).toEqual(['Build Box']);
    expect(links.linked()[0]?.relay.fingerprint).toBe(realFingerprint);
  });

  it('rejects /pair/exchange when body computer.fingerprint disagrees with the TLS peer SPKI fingerprint', async () => {
    // Same 80-bit computerId prefix (first 16 base64url chars = 96 bits >= 80 bits), different trailing 256-bit fingerprint.
    const forgedFingerprint = `${realFingerprint.slice(0, 16)}${realFingerprint.slice(16).split('').reverse().join('')}`;
    const server = https.createServer({ cert: fixture('computer.pem'), key: fixture('computer.key') }, (request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      if (request.url === '/pair/preview') {
        response.end(JSON.stringify({
          ok: true,
          group: [{ id: COMPUTER_ID, name: 'Build Box' }],
          expiresAt: '2030-01-01T00:00:00Z',
        }));
        return;
      }
      response.end(JSON.stringify({
        ok: true,
        token: 'maker-token-abc',
        computer: {
          id: COMPUTER_ID,
          name: 'Build Box',
          domain: DOMAIN,
          address: `https://${COMPUTER}`,
          local: [],
          fingerprint: forgedFingerprint,
        },
        linked: [],
      }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    // SAFETY: a server listening on a host and port reports an AddressInfo.
    const { port } = server.address() as AddressInfo;
    const poster = createComputerPoster({ dial: { host: '127.0.0.1', port }, extraCa: fixture('ca.pem').toString() });
    const { linking, config } = makeRedeemer(poster);

    await expect(linking.redeem(linkUrl, 'full')).rejects.toMatchObject({ code: 'ERR_PAIRING_WRONG_COMPUTER' });
    expect(config().host.clients).toEqual([]);
  });

  it('rejects read-only /pair/exchange when body computer.fingerprint disagrees with the TLS peer SPKI fingerprint', async () => {
    const forgedFingerprint = `${realFingerprint.slice(0, 16)}${realFingerprint.slice(16).split('').reverse().join('')}`;
    const server = https.createServer({ cert: fixture('computer.pem'), key: fixture('computer.key') }, (request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      if (request.url === '/pair/preview') {
        response.end(JSON.stringify({
          ok: true,
          group: [{ id: COMPUTER_ID, name: 'Build Box' }],
          expiresAt: '2030-01-01T00:00:00Z',
          access: 'read',
        }));
        return;
      }
      response.end(JSON.stringify({
        ok: true,
        token: 'pane_read_maker-token-abc',
        computer: {
          id: COMPUTER_ID,
          name: 'Build Box',
          domain: DOMAIN,
          address: `https://${COMPUTER}`,
          local: [],
          fingerprint: forgedFingerprint,
        },
        linked: [],
      }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    // SAFETY: a server listening on a host and port reports an AddressInfo.
    const { port } = server.address() as AddressInfo;
    const poster = createComputerPoster({ dial: { host: '127.0.0.1', port }, extraCa: fixture('ca.pem').toString() });
    const { linking, links } = makeRedeemer(poster);

    await expect(linking.redeem(linkUrl, 'read')).rejects.toMatchObject({ code: 'ERR_PAIRING_WRONG_COMPUTER' });
    expect(links.reachable()).toEqual([]);
  });
});
