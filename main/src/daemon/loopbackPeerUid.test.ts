import { describe, expect, it } from 'vitest';
import { isTrustedLoopbackPeer } from './loopbackPeerUid';

const PROC_TCP_HEADER = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';

function procRow(slot: number, localHex: string, remHex: string, uid: number, state = '01'): string {
  return `   ${slot}: ${localHex} ${remHex} ${state} 00000000:00000000 00:00000000 00000000 ${String(uid).padStart(5, ' ')}        0 12345 1 0000000000000000`;
}

describe('isTrustedLoopbackPeer', () => {
  it('allows UID 0 (tailscaled) and the current user UID on Linux IPv4 loopback', () => {
    // Peer 127.0.0.1:49152 (0100007F:C000) -> Server 127.0.0.1:8080 (0100007F:1F90)
    const tableFor = (peerUid: number) => [
      PROC_TCP_HEADER,
      procRow(0, '0100007F:1F90', '00000000:0000', 1000, '0A'),
      procRow(1, '0100007F:1F90', '0100007F:C000', 1000),
      procRow(2, '0100007F:C000', '0100007F:1F90', peerUid),
    ].join('\n');

    const endpoints = {
      remoteAddress: '127.0.0.1',
      remotePort: 49152,
      localAddress: '127.0.0.1',
      localPort: 8080,
    };

    expect(isTrustedLoopbackPeer(endpoints, {
      platform: 'linux',
      endianness: 'LE',
      currentUid: 1000,
      readProcFile: (file) => (file === '/proc/net/tcp' ? tableFor(0) : null),
    })).toBe(true);

    expect(isTrustedLoopbackPeer(endpoints, {
      platform: 'linux',
      endianness: 'LE',
      currentUid: 1000,
      readProcFile: (file) => (file === '/proc/net/tcp' ? tableFor(1000) : null),
    })).toBe(true);

    expect(isTrustedLoopbackPeer(endpoints, {
      platform: 'linux',
      endianness: 'LE',
      currentUid: 1000,
      readProcFile: (file) => (file === '/proc/net/tcp' ? tableFor(1001) : null),
    })).toBe(false);
  });

  it('parses IPv6 (::1) and IPv4-mapped IPv6 (::ffff:127.0.0.1) entries in /proc/net/tcp6', () => {
    // ::1 in LE 32-bit words: 00000000000000000000000001000000
    const ipv6Table = (peerUid: number) => [
      PROC_TCP_HEADER,
      procRow(0, '00000000000000000000000001000000:C001', '00000000000000000000000001000000:1F90', peerUid),
    ].join('\n');

    const v6Endpoints = {
      remoteAddress: '::1',
      remotePort: 49153,
      localAddress: '::1',
      localPort: 8080,
    };

    expect(isTrustedLoopbackPeer(v6Endpoints, {
      platform: 'linux',
      endianness: 'LE',
      currentUid: 1000,
      readProcFile: (file) => (file === '/proc/net/tcp6' ? ipv6Table(0) : null),
    })).toBe(true);

    expect(isTrustedLoopbackPeer(v6Endpoints, {
      platform: 'linux',
      endianness: 'LE',
      currentUid: 1000,
      readProcFile: (file) => (file === '/proc/net/tcp6' ? ipv6Table(2000) : null),
    })).toBe(false);

    // ::ffff:127.0.0.1 in LE 32-bit words: 0000000000000000FFFF00000100007F
    const mappedTable = [
      PROC_TCP_HEADER,
      procRow(0, '0000000000000000FFFF00000100007F:C002', '0000000000000000FFFF00000100007F:1F90', 1002),
    ].join('\n');

    expect(isTrustedLoopbackPeer({
      remoteAddress: '::ffff:127.0.0.1',
      remotePort: 49154,
      localAddress: '::ffff:127.0.0.1',
      localPort: 8080,
    }, {
      platform: 'linux',
      endianness: 'LE',
      currentUid: 1000,
      readProcFile: (file) => (file === '/proc/net/tcp6' ? mappedTable : PROC_TCP_HEADER),
    })).toBe(false);
  });

  it('rejects non-loopback or missing peer entries when /proc/net/tcp is readable on Linux', () => {
    expect(isTrustedLoopbackPeer({
      remoteAddress: '10.0.0.5',
      remotePort: 49152,
      localAddress: '127.0.0.1',
      localPort: 8080,
    }, {
      platform: 'linux',
      endianness: 'LE',
      currentUid: 1000,
      readProcFile: () => PROC_TCP_HEADER,
    })).toBe(false);

    expect(isTrustedLoopbackPeer({
      remoteAddress: '127.0.0.1',
      remotePort: 49152,
      localAddress: '127.0.0.1',
      localPort: 8080,
    }, {
      platform: 'linux',
      endianness: 'LE',
      currentUid: 1000,
      readProcFile: () => PROC_TCP_HEADER,
    })).toBe(false);
  });

  it('falls back gracefully on non-Linux platforms where /proc/net/tcp does not exist', () => {
    expect(isTrustedLoopbackPeer({
      remoteAddress: '127.0.0.1',
      remotePort: 49152,
      localAddress: '127.0.0.1',
      localPort: 8080,
    }, {
      platform: 'darwin',
      currentUid: 501,
      readProcFile: () => { throw new Error('should not be called on darwin'); },
    })).toBe(true);
  });
});
