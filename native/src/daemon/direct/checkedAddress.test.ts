import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { connectionNotice, parseRelayPairingLink, type RelayConnectionProfile } from '@shared/remoteClient';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

/**
 * A network where a server answers at each address with a key, and the phone below pane-direct:
 * its connections reach a server only when the key matches (direct/tests/direct.rs proves that of
 * the real one). `received` is every request a server got, `unchecked` those sent without the check.
 */
const phone = vi.hoisted(() => ({
  servers: new Map<string, { fingerprint: string; computerId: string }>(),
  received: [] as string[],
  unchecked: [] as string[],
  ports: new Map<number, { address: string; key: { fingerprint?: string; computerId?: string }; open: boolean; wrongKey: boolean; carrying: boolean }>(),
  available: true,
  proxied: false,
  appState: [] as ((state: string) => void)[],
}));
const FINGERPRINT = '8J58cPYzLPfxq98gpeqRTxP3zkp1kARV_p2rKUkdeTM';
const ID = '6cphy4hwgmwpp4nl';
const HOST = `${ID}.runpane.net`;
const real = { fingerprint: FINGERPRINT, computerId: ID };
const impostor = { fingerprint: 'another-key', computerId: 'aaaaaaaaaaaaaaaa' };

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: (_event: string, listener: (state: string) => void) => { phone.appState.push(listener); return { remove: () => undefined }; } },
  Platform: { OS: 'ios' },
}));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('@/auth/secureStore', () => ({ secureStore: { getItem: async () => null, setItem: async () => undefined } }));
vi.mock('@/features/demo/demoHost', () => ({ isDemoProfile: () => false }));
vi.mock('@/features/perf/perfFetch', () => ({}));
vi.mock('@/features/perf/perfMarks', () => ({ PERF_BUILD: false }));
vi.mock('../DaemonProvider', () => ({ useDaemon: () => ({}) }));
vi.mock('../../../modules/pane-direct', () => ({
  get directAvailable() { return phone.available; },
  loopbackProxied: () => phone.proxied,
  connect: async ({ address, ...config }: { address: string; fingerprint?: string; computerId?: string }) => {
    if (!phone.available) throw new Error('This build of Pane can’t check a computer’s key, so it doesn’t connect.');
    const port = 50_000 + phone.ports.size;
    phone.ports.set(port, { address, key: config, open: true, wrongKey: false, carrying: false });
    return { id: port, port };
  },
  check: (id: number) => ({ open: phone.ports.get(id)?.open ?? false, wrongKey: phone.ports.get(id)?.wrongKey ?? false, carrying: phone.ports.get(id)?.carrying ?? false }),
  close: (id: number) => { const port = phone.ports.get(id); if (port) port.open = false; },
}));
vi.mock('expo/fetch', () => ({
  fetch: async (url: string, init?: { body?: string }) => {
    const { hostname, port, pathname, protocol } = new URL(url);
    if (hostname !== '127.0.0.1') {
      phone.unchecked.push(url);
      return answer(pathname);
    }
    const connection = phone.ports.get(Number(port));
    if (protocol !== 'http:' || !connection?.open) throw new TypeError('Could not connect to the server.');
    const server = phone.servers.get(connection.address);
    const { fingerprint, computerId } = connection.key;
    connection.wrongKey = server !== undefined && server.fingerprint !== fingerprint && server.computerId !== computerId;
    if (!server || connection.wrongKey) throw new TypeError('The network connection was lost.');
    phone.received.push(`${connection.address}${pathname} ${init?.body ?? ''}`);
    return answer(pathname);
  },
}));
function answer(pathname: string): Response {
  if (pathname === '/pair/exchange') {
    return Response.json({ ok: true, token: 'phone-token', clientId: 'c', linked: [], computer: { id: ID, name: 'Studio Mac', domain: 'runpane.net', address: `https://${HOST}`, local: [], fingerprint: FINGERPRINT } });
  }
  if (pathname === '/pair/preview') return Response.json({ group: [{ id: ID, name: 'Studio Mac' }] });
  return Response.json({ ok: true, result: { success: true, data: 'done' } });
}

const { machineSocketBase } = await import('./checkedAddress');
const { createDaemonClient } = await import('../createClient');
const { sendToMachine } = await import('../machines');
const { exchangeRelayLink } = await import('@/auth/relayPairing');
const { readLinkPreview } = await import('@shared/remoteClient/relayLinkPreview');
const { pairingFetch } = await import('./checkedAddress');

const link = parseRelayPairingLink(`https://runpane.net/pair#s=one-time-code&c=${ID}&n=Studio%20Mac`)!;
const studio = (local: string[] = []): RelayConnectionProfile => ({
  id: `relay:${ID}`, label: 'Studio Mac', baseUrl: `https://${HOST}`, token: 'phone-token', transport: 'http+sse',
  relay: { computerId: ID, fingerprint: FINGERPRINT, domain: 'runpane.net', local },
});
const read = (profile: RemotePaneConnectionProfile) => createDaemonClient(profile).read('sessions:get-all-with-projects', [], { timeoutMs: 1_000 });
/** Everything the app's JavaScript sends a relay computer, by how it is sent. */
const ways: [string, () => Promise<unknown>][] = [
  ['reading a code', () => readLinkPreview(pairingFetch(link), link)],
  ['pairing', () => exchangeRelayLink(link, [], null)],
  ['a command to a computer', () => read(studio())],
  ['a command to another computer, an alert or a Watch answer', () => sendToMachine(studio(), 'notify:remote-command', [], 'lost')],
];

beforeEach(() => {
  phone.appState.forEach(listener => { listener('background'); listener('active'); });
  phone.servers.clear();
  phone.received = [];
  phone.unchecked = [];
  phone.available = true;
  phone.proxied = false;
});

describe('a computer reached through a relay', () => {
  it.each(ways)('%s reaches the computer that holds the paired key', async (_way, send) => {
    phone.servers.set(`${HOST}:443`, real);
    await send();
    expect(phone.received).toHaveLength(1);
    expect(phone.unchecked).toEqual([]);
  });

  it.each(ways)('%s sends nothing to a server with another key', async (_way, send) => {
    phone.servers.set(`${HOST}:443`, impostor);
    await expect(send()).rejects.toThrow();
    expect(phone.received).toEqual([]);
    expect(phone.unchecked).toEqual([]);
  });

  it.each(ways)('%s sends nothing when this build can’t check keys', async (_way, send) => {
    phone.servers.set(`${HOST}:443`, real);
    phone.available = false;
    await send().catch(() => null);
    expect(phone.received).toEqual([]);
    expect(phone.unchecked).toEqual([]);
  });

  it.each(ways)('%s sends nothing when a web proxy would receive it', async (_way, send) => {
    phone.servers.set(`${HOST}:443`, real);
    phone.proxied = true;
    await send().catch(() => null);
    expect(phone.received).toEqual([]);
    expect(phone.unchecked).toEqual([]);
  });

  it('checks the key on the same network too', async () => {
    const lan = `l192-168-1-20.${HOST}`;
    phone.servers.set(`${HOST}:443`, real);
    phone.servers.set(`${lan}:42138`, impostor);
    await read(studio([`https://${lan}:42138`]));
    await read(studio([`https://${lan}:42138`]));
    expect(phone.received.every(request => request.startsWith(`${HOST}:443`))).toBe(true);
    expect(phone.unchecked).toEqual([]);
  });

  it('opens a WebSocket through the checked connection', async () => {
    const base = await machineSocketBase(studio(), `https://${HOST}`);
    expect(phone.ports.get(Number(new URL(base).port))).toMatchObject({ address: `${HOST}:443`, key: { fingerprint: FINGERPRINT } });
  });

  it('never sends to a port that is no longer its own', async () => {
    phone.servers.set(`${HOST}:443`, real);
    await read(studio());
    for (const connection of phone.ports.values()) connection.open = false;
    await read(studio());
    expect(phone.received).toHaveLength(2);
  });

  it('opens a fresh port after the app was in the background', async () => {
    const before = await machineSocketBase(studio(), `https://${HOST}`);
    expect(await machineSocketBase(studio(), `https://${HOST}`)).toBe(before);
    phone.appState.forEach(listener => { listener('background'); listener('active'); });
    expect(await machineSocketBase(studio(), `https://${HOST}`)).not.toBe(before);
  });
});

describe('a connection replaced after a return from the background', () => {
  const MINUTE = 60_000;
  const replaced = async () => {
    const before = phone.ports.get(Number(new URL(await machineSocketBase(studio(), `https://${HOST}`)).port))!;
    return { before, leaveAndReturn: () => phone.appState.forEach(listener => { listener('background'); listener('active'); }) };
  };
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('stays open as long as it carries a live screen or dictation', async () => {
    const { before, leaveAndReturn } = await replaced();
    before.carrying = true;
    leaveAndReturn();
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    expect(before.open).toBe(true);

    before.carrying = false;
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(before.open).toBe(false);
  });

  it('closes within three minutes when nothing uses it', async () => {
    const { before, leaveAndReturn } = await replaced();
    leaveAndReturn();
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(before.open).toBe(false);
  });
});

it('says something else answered, and that the code still works', async () => {
  phone.servers.set(`${HOST}:443`, impostor);
  await expect(exchangeRelayLink(link, [], null)).rejects.toMatchObject({
    message: 'Couldn’t confirm this is Studio Mac',
    detail: 'Something else answered, such as a Wi-Fi sign-in page or a network filter. Pane sent nothing, so you can use this code again until it expires. Try another network.',
    scanAgain: false,
  });
  phone.servers.set(`${HOST}:443`, real);
  await expect(exchangeRelayLink(link, [], null)).resolves.toMatchObject([{ token: 'phone-token' }]);
});

it('says in the connection bar that something else answers for a paired computer', async () => {
  phone.servers.set(`${HOST}:443`, impostor);
  const error = await read(studio()).then(() => null, (cause: Error) => cause);
  const notice = connectionNotice({ status: 'reconnecting', lastError: error?.message ?? null }, 10_000, 'Studio Mac', { asleepSince: '9:40' });
  expect(notice).toMatchObject({ message: 'Something else is answering for Studio Mac. Trying again…', canRetry: true });
});

describe('behind a web proxy', () => {
  beforeEach(() => {
    phone.servers.set(`${HOST}:443`, real);
    phone.proxied = true;
  });

  it.each([
    ['reading a code', () => readLinkPreview(pairingFetch(link), link)],
    ['pairing', () => exchangeRelayLink(link, [], null)],
  ])('%s names the proxy and suggests Tailscale', async (_way, pair) => {
    await expect(pair()).rejects.toMatchObject({
      message: 'This phone’s web proxy blocks the relay',
      detail: 'Pane sent nothing, so you can use this code again until it expires. Turn the proxy off for this network, or connect over Tailscale.',
      scanAgain: false,
    });
  });

  it('the connection bar names the proxy and suggests Tailscale', async () => {
    const error = await read(studio()).then(() => null, (cause: Error) => cause);
    const notice = connectionNotice({ status: 'reconnecting', lastError: error?.message ?? null }, 10_000, 'Studio Mac', { asleepSince: '9:40' });
    expect(notice).toMatchObject({ message: 'This phone’s web proxy blocks the relay. Turn the proxy off for this network, or connect over Tailscale.', canRetry: true });
  });
});

it('leaves a computer on Tailscale to the phone’s own certificate check, also when this build can’t check keys', async () => {
  phone.available = false;
  await read({ id: 'ts', label: 'Studio Mac', baseUrl: 'https://studio.tail1.ts.net', token: 't', transport: 'http+sse' });
  expect(phone.unchecked).toEqual(['https://studio.tail1.ts.net/invoke']);
});
