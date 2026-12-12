import fs from 'fs';
import os from 'os';

export interface LoopbackSocketEndpoints {
  remoteAddress?: string;
  remotePort?: number;
  localAddress?: string;
  localPort?: number;
}

export interface LoopbackPeerUidOptions {
  platform?: NodeJS.Platform;
  endianness?: 'BE' | 'LE';
  currentUid?: number;
  readProcFile?: (filePath: '/proc/net/tcp' | '/proc/net/tcp6') => string | null;
}

function defaultReadProcFile(filePath: '/proc/net/tcp' | '/proc/net/tcp6'): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function isValidPort(port: number | undefined): port is number {
  return port !== undefined && Number.isInteger(port) && port >= 1 && port <= 65_535;
}

function parseIpv4Bytes(address: string): Uint8Array | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const bytes = new Uint8Array(4);
  for (let i = 0; i < 4; i += 1) {
    if (!/^\d{1,3}$/u.test(parts[i])) return null;
    const value = Number(parts[i]);
    if (value < 0 || value > 255) return null;
    bytes[i] = value;
  }
  return bytes;
}

function parseIpv6Bytes(raw: string): Uint8Array | null {
  const address = raw.split('%')[0].toLowerCase();
  if (!address) return null;
  const halves = address.split('::');
  if (halves.length > 2) return null;

  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4Bytes(token);
        if (!v4) return null;
        groups.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/u.test(token)) return null;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };

  const left = parseGroups(halves[0]);
  const right = halves.length === 2 ? parseGroups(halves[1]) : [];
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;

  const groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    bytes[i * 2] = (groups[i] >>> 8) & 0xff;
    bytes[i * 2 + 1] = groups[i] & 0xff;
  }
  return bytes;
}

function extractMappedIpv4(v6: Uint8Array): Uint8Array | null {
  for (let i = 0; i < 10; i += 1) {
    if (v6[i] !== 0) return null;
  }
  if (v6[10] !== 0xff || v6[11] !== 0xff) return null;
  return v6.subarray(12, 16);
}

function toMappedIpv6(v4: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes[10] = 0xff;
  bytes[11] = 0xff;
  bytes.set(v4, 12);
  return bytes;
}

function isLoopbackV4(v4: Uint8Array): boolean {
  return v4[0] === 127;
}

function isLoopbackV6(v6: Uint8Array): boolean {
  const mapped = extractMappedIpv4(v6);
  if (mapped) return isLoopbackV4(mapped);
  for (let i = 0; i < 15; i += 1) {
    if (v6[i] !== 0) return false;
  }
  return v6[15] === 1;
}

function formatHexWord(bytes: Uint8Array, offset: number, endianness: 'BE' | 'LE'): string {
  const indices = endianness === 'LE'
    ? [offset + 3, offset + 2, offset + 1, offset]
    : [offset, offset + 1, offset + 2, offset + 3];
  return indices.map((i) => bytes[i].toString(16).toUpperCase().padStart(2, '0')).join('');
}

function formatProcEndpoint(bytes: Uint8Array, port: number, endianness: 'BE' | 'LE'): string {
  let addrHex = '';
  for (let offset = 0; offset < bytes.length; offset += 4) {
    addrHex += formatHexWord(bytes, offset, endianness);
  }
  return `${addrHex}:${port.toString(16).toUpperCase().padStart(4, '0')}`;
}

function findPeerUidInProcTable(content: string, peerLocalHex: string, peerRemoteHex: string): number | null {
  const lines = content.split(/\r?\n/u);
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const fields = trimmed.split(/\s+/u);
    // Format: sl local_address rem_address st tx_queue:rx_queue tr:tm->when retrnsmt uid ...
    if (fields.length < 8) continue;
    if (fields[3] === '0A') continue; // LISTEN socket
    if (fields[1].toUpperCase() === peerLocalHex && fields[2].toUpperCase() === peerRemoteHex) {
      if (!/^\d+$/u.test(fields[7])) return null;
      return Number.parseInt(fields[7], 10);
    }
  }
  return null;
}

/**
 * Verifies on Linux that a loopback TCP connection to a Tailscale-Serve-backed listener belongs to
 * UID 0 (`root` / `tailscaled`) or the current OS user (`process.getuid()`), preventing another
 * local non-root user who learned `pathSecret`/`basePath` from spoofing `Tailscale-User-Login`.
 *
 * On macOS and Windows `/proc/net/tcp` does not exist; those platforms fall back gracefully to the
 * path secret and Serve headers without breaking live Tailscale Serve.
 */
export function isTrustedLoopbackPeer(
  endpoints: LoopbackSocketEndpoints,
  options: LoopbackPeerUidOptions = {},
): boolean {
  const platform = options.platform ?? process.platform;
  if (platform !== 'linux') return true;

  const currentUid = options.currentUid ?? process.getuid?.();
  if (currentUid === undefined) return true;

  const { remoteAddress, remotePort, localAddress, localPort } = endpoints;
  if (!remoteAddress || !localAddress || !isValidPort(remotePort) || !isValidPort(localPort)) {
    return false;
  }

  const remoteV4 = parseIpv4Bytes(remoteAddress);
  const localV4 = parseIpv4Bytes(localAddress);
  const remoteV6 = remoteV4 ? null : parseIpv6Bytes(remoteAddress);
  const localV6 = localV4 ? null : parseIpv6Bytes(localAddress);

  const remoteLoopback = remoteV4 ? isLoopbackV4(remoteV4) : remoteV6 ? isLoopbackV6(remoteV6) : false;
  const localLoopback = localV4 ? isLoopbackV4(localV4) : localV6 ? isLoopbackV6(localV6) : false;
  if (!remoteLoopback || !localLoopback) return false;

  const endianness = options.endianness ?? os.endianness();
  const readProcFile = options.readProcFile ?? defaultReadProcFile;

  const v4Remote = remoteV4 ?? (remoteV6 ? extractMappedIpv4(remoteV6) : null);
  const v4Local = localV4 ?? (localV6 ? extractMappedIpv4(localV6) : null);
  const v6Remote = remoteV6 ?? (remoteV4 ? toMappedIpv6(remoteV4) : null);
  const v6Local = localV6 ?? (localV4 ? toMappedIpv6(localV4) : null);

  const lookups: Array<{ file: '/proc/net/tcp' | '/proc/net/tcp6'; peerLocal: string; peerRemote: string }> = [];
  if (v4Remote && v4Local) {
    lookups.push({
      file: '/proc/net/tcp',
      peerLocal: formatProcEndpoint(v4Remote, remotePort, endianness),
      peerRemote: formatProcEndpoint(v4Local, localPort, endianness),
    });
  }
  if (v6Remote && v6Local) {
    lookups.push({
      file: '/proc/net/tcp6',
      peerLocal: formatProcEndpoint(v6Remote, remotePort, endianness),
      peerRemote: formatProcEndpoint(v6Local, localPort, endianness),
    });
  }

  let procReadable = false;
  for (const lookup of lookups) {
    const content = readProcFile(lookup.file);
    if (content === null) continue;
    procReadable = true;
    const uid = findPeerUidInProcTable(content, lookup.peerLocal, lookup.peerRemote);
    if (uid !== null) {
      return uid === 0 || uid === currentUid;
    }
  }

  // If /proc/net/tcp* cannot be read at all (restricted container), degrade like non-Linux platforms.
  return !procReadable;
}
