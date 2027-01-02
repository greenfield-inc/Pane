import { NativeModule, requireOptionalNativeModule } from 'expo';

/** What `connect` needs to reach a computer over a direct path. */
export interface DirectConnectConfig {
  /** The computer's iroh node id (`pane-direct serve`'s `ready.nodeId`). */
  nodeId: string;
  relayUrls: string[];
  /** `ip:port` addresses to try directly; same-network ones work without internet or DNS. */
  directAddrs: string[];
  /** The computer's own name, `<id>.<domain>`: TLS is opened to it (SNI). */
  serverName: string;
  /** base64url SHA-256 of the computer's SubjectPublicKeyInfo; any other key is refused. */
  fingerprint: string;
}

/** What `connect` needs to reach a computer at its own address, through the relay or on the same network. */
export type AddressConnectConfig = {
  /** `host:port`. */
  address: string;
  /** The name TLS is opened to (SNI): the address's host. */
  serverName: string;
} & ComputerKey;

/** The key a computer must show: its fingerprint, or before pairing the id its code names, which is made from the key. */
export type ComputerKey = { fingerprint: string } | { computerId: string };

export interface DirectConnection {
  id: number;
  /** Plain HTTP to `127.0.0.1:<port>` reaches the computer over TLS. */
  port: number;
}

export interface ConnectionCheck {
  /** The port is still this connection's. iOS can close it while the app sleeps, and another app can then take it. */
  open: boolean;
  /** The last attempt to reach the address found a server with another key, which was sent nothing. */
  wrongKey: boolean;
  /** A request, stream or WebSocket still uses a connection to an address. A direct path always says false. */
  carrying: boolean;
}

/** `path`: the QUIC connection is up, on a direct or relayed path. `error`: it is down or redialing. */
export type DirectEvent =
  | { t: 'ready'; port: number }
  | { t: 'path'; path: 'direct' | 'relay'; rttMs: number }
  | { t: 'error'; message: string }
  | { t: 'closed' };

declare class PaneDirectNativeModule extends NativeModule<{ onEvent: (payload: { id: number; event: string }) => void }> {
  available: boolean;
  connect(config: string): Promise<DirectConnection>;
  check(id: number): string;
  loopbackProxied(): boolean;
  close(id: number): void;
}

const native = requireOptionalNativeModule<PaneDirectNativeModule>('PaneDirect');

/** False in builds without the native library (Expo Go, an Android build without Rust). */
export const directAvailable = native?.available ?? false;

export function connect(config: DirectConnectConfig | AddressConnectConfig): Promise<DirectConnection> {
  if (!native) return Promise.reject(new Error('This build of Pane can’t check a computer’s key, so it doesn’t connect.'));
  return native.connect(JSON.stringify(config));
}

/** Call right before each request to a connection's port, and after one failed to learn why. */
export function check(id: number): ConnectionCheck {
  if (!native) return { open: false, wrongKey: false, carrying: false };
  // SAFETY: the native side forwards the library's own JSON (direct/src/ffi.rs).
  return JSON.parse(native.check(id)) as ConnectionCheck;
}

/** The phone's web proxy would receive even requests to this phone, token included: send none to a connection's port. */
export function loopbackProxied(): boolean {
  return native?.loopbackProxied() ?? false;
}

export function close(id: number): void {
  native?.close(id);
}

/** Calls `listener` with each event of connection `id` until it is removed. */
export function addEventListener(id: number, listener: (event: DirectEvent) => void): { remove(): void } {
  if (!native) return { remove: () => undefined };
  return native.addListener('onEvent', payload => {
    // SAFETY: the native side forwards the library's own JSON events (direct/src/ffi.rs).
    if (payload.id === id) listener(JSON.parse(payload.event) as DirectEvent);
  });
}
