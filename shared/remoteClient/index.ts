export {
  RemoteAuthError,
  RemoteDaemonClient,
  RemoteRequestError,
  RemoteUnconfirmedResultError,
  type RemoteDaemonClientEvent,
  type RemoteDaemonClientOptions,
  type RemoteDaemonConnectionState,
  type RemoteDaemonTransport,
  type RemoteFetch,
  type RemoteRequestContext,
  type RemoteWakeTiming,
} from './remoteDaemonClient';
export type { RemoteSchedule, RemoteTimer } from './connectionLifecycle';
export {
  CONNECTION_GRACE_MS,
  connectionNotice,
  connectionPresence,
  WEB_PROXY_BLOCKS_RELAY,
  type ConnectionNotice,
  type ConnectionPresence,
  type RelayNoticeContext,
} from './connectionPresence';
export { createFetchEventStreamTransport } from './fetchEventStreamTransport';
export { decodeRemoteConnectionCode } from './pairing';
export {
  DEFAULT_RELAY_DOMAIN,
  RelayPairingError,
  exchangeRelayPairing,
  fetchNewRelayProfiles,
  isRelayProfile,
  linkRelayComputers,
  linkWithSavedRelayComputers,
  parseRelayPairingLink,
  pairingKeyRefused,
  pairingProxyRefused,
  relayAsleepSince,
  relayKeyRefused,
  relayStatus,
  relayComputerAddress,
  relayComputerOf,
  relayKeyMatchesId,
  relayProfile,
  withNewProfiles,
  type RelayCommandClient,
  type RelayConnectionProfile,
  type RelayLinkPeer,
  type RelayPairingLink,
  type StoredRelayProfile,
} from './relay';
export {
  getOrCreateRuntimeId,
  loadRemoteProfiles,
  saveRemoteProfiles,
  type RemoteKeyValueStorage,
} from './storage';
export { readSettledSnapshot, terminalSnapshotText, type HostTerminalSnapshot } from './terminalSnapshot';
