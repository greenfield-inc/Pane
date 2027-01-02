import { fetch as expoFetch } from 'expo/fetch';
import { AppState } from 'react-native';

import { isRelayProfile, pairingKeyRefused, pairingProxyRefused, relayKeyRefused, WEB_PROXY_BLOCKS_RELAY, type RelayPairingLink, type RemoteFetch } from '@shared/remoteClient';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import * as paneDirect from '../../../modules/pane-direct';
import type { ComputerKey } from '../../../modules/pane-direct';

/**
 * Every request the app makes to a computer's own address, through the relay or on the same
 * network, goes through pane-direct (modules/pane-direct): it opens the connection and passes
 * requests on only after the computer has shown its pinned key. When the key is wrong or the
 * module can't run, the request fails and nothing is sent. A computer with another kind of
 * address (Tailscale, a public URL, a connection code) keeps the phone's own certificate check.
 */

interface Opened {
  id: number;
  port: number;
}

/** Open connections, by key and address. */
const opened = new Map<string, Promise<Opened>>();

/** How often a replaced connection is asked whether it is idle. */
const RETIRE_CHECK_MS = 60_000;

/** Opens a new connection for the next request. The old one closes once it is idle: a live screen or dictation may still use it. */
function retire(name: string): void {
  const connection = opened.get(name);
  opened.delete(name);
  void connection?.then(({ id }) => {
    const timer = setInterval(() => {
      if (paneDirect.check(id).carrying) return;
      clearInterval(timer);
      paneDirect.close(id);
    }, RETIRE_CHECK_MS);
  }, () => undefined);
}

// iOS can close the app's sockets while it sleeps, and the network may be another one by now: the
// first request after a return opens a fresh connection. This listener is added before any client's.
let wasInBackground = false;
AppState.addEventListener('change', status => {
  if (status === 'background') wasInBackground = true;
  else if (status === 'active' && wasInBackground) {
    wasInBackground = false;
    for (const name of [...opened.keys()]) retire(name);
  }
});

/** The connection to `origin` (`https://host[:port]`) that accepts only `key`. */
async function connectionTo(origin: string, key: ComputerKey): Promise<Opened> {
  if (paneDirect.loopbackProxied()) {
    throw 'computerId' in key ? pairingProxyRefused() : new Error(WEB_PROXY_BLOCKS_RELAY);
  }
  const host = /^https:\/\/([a-z0-9.-]+(?::\d+)?)$/iu.exec(origin)?.[1];
  if (!host) throw new Error(`${origin} is not a computer’s address. Nothing was sent.`);
  const name = `${JSON.stringify(key)} ${host}`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let opening = opened.get(name);
    if (!opening) {
      const fresh = paneDirect.connect({ address: host.includes(':') ? host : `${host}:443`, serverName: host.replace(/:\d+$/u, ''), ...key });
      fresh.catch(() => { if (opened.get(name) === fresh) opened.delete(name); });
      opened.set(name, fresh);
      opening = fresh;
    }
    const connection = await opening;
    if (paneDirect.check(connection.id).open) return connection;
    if (opened.get(name) === opening) retire(name);
  }
  throw new Error('Pane could not open a checked connection on this phone. Nothing was sent.');
}

/** Sends requests to addresses that hold `key`. `refused` is the error when an address holds another. */
function checkedFetch(key: ComputerKey, refused: () => Error): RemoteFetch {
  return async (url, init) => {
    // Already a pane-direct port: the computer's direct path (directRoute.ts), which checks the same key.
    if (isLoopback(url)) return loopbackFetch(url, init);
    const origin = /^https:\/\/[^/?#]*/iu.exec(url)?.[0] ?? '';
    const { id, port } = await connectionTo(origin, key);
    try {
      return await loopbackFetch(`http://127.0.0.1:${port}${url.slice(origin.length)}`, init);
    } catch (error) {
      if (!init?.signal?.aborted && paneDirect.check(id).wrongKey) throw refused();
      throw error;
    }
  };
}

// Every computer's port shares the host 127.0.0.1, and cookies ignore ports: send and keep none.
const loopbackFetch: RemoteFetch = (url, init) => expoFetch(url, { ...init, credentials: 'omit' });

function isLoopback(url: string): boolean {
  return /^http:\/\/127\.0\.0\.1:\d+(?:\/|$)/u.test(url);
}

/** `fetch` for a saved computer: key-checked when it is reached through a relay. */
export function machineFetch(profile: RemotePaneConnectionProfile): RemoteFetch {
  if (!isRelayProfile(profile)) return expoFetch;
  return checkedFetch({ fingerprint: profile.relay.fingerprint }, () => relayKeyRefused(profile.label));
}

/** `fetch` for the computer a pairing code names. Its id is made from its key, so that is what is checked. */
export function pairingFetch(link: Pick<RelayPairingLink, 'computerId' | 'name'>): RemoteFetch {
  return checkedFetch({ computerId: link.computerId }, () => pairingKeyRefused(link.name));
}

/**
 * Where a WebSocket to a saved computer connects, for one of its addresses (`baseUrl`, its
 * same-network address or its direct path). Ask right before opening the socket.
 */
export async function machineSocketBase(profile: RemotePaneConnectionProfile, base: string): Promise<string> {
  if (!isRelayProfile(profile) || isLoopback(base)) return base;
  const { port } = await connectionTo(base.replace(/\/+$/u, ''), { fingerprint: profile.relay.fingerprint });
  return `http://127.0.0.1:${port}`;
}

/** Asks the relay itself a question that carries no token or code (`relayStatus`). */
export const relayStatusFetch: RemoteFetch = expoFetch;
