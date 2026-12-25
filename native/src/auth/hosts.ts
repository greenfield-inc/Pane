import { withNewProfiles } from '@shared/remoteClient';
import { isRemotePaneConnectionProfile, type RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { isDemoProfile } from '@/features/demo/demoHost';

import { isReadOnlyProfile } from './access';
import { hostIdHash } from './hostIdHash';

/** The Pane hosts (daemons) this phone is paired with. */
export interface SavedHosts {
  profiles: RemotePaneConnectionProfile[];
  activeId: string | null;
  /** Relay computers this phone signed out of, by computer id. Another computer never brings one back: only its own code does. */
  signedOut: readonly string[];
}

export const EMPTY_HOSTS: SavedHosts = { profiles: [], activeId: null, signedOut: [] };

/** The demo lives in memory only: a code or list entry naming its address never becomes a saved host. */
export function assertSavableHost(profile: RemotePaneConnectionProfile): void {
  if (isDemoProfile(profile)) throw new Error('This address belongs to the in-app demo. Pair with Pane on your own computer.');
}

/**
 * Adds a paired host and makes it active. Pairing a host again replaces its old token, except that a
 * read-only pairing never takes the place of full access to the same computer.
 */
export function addHost(hosts: SavedHosts, profile: RemotePaneConnectionProfile): SavedHosts {
  assertSavableHost(profile);
  const full = isReadOnlyProfile(profile) ? hosts.profiles.find(p => (p.baseUrl === profile.baseUrl || p.id === profile.id) && !isReadOnlyProfile(p)) : undefined;
  if (full) return { ...hosts, activeId: full.id };
  const others = hosts.profiles.filter(p => p.baseUrl !== profile.baseUrl && p.id !== profile.id);
  return { profiles: [...others, profile], activeId: profile.id, signedOut: hosts.signedOut.filter(id => id !== profile.relay?.computerId) };
}

/**
 * Saves the computers a relay pairing or "Your computers" brought along, adding only ones the
 * phone has not saved and is not signed out of. `paired`, the scanned computer, replaces its old entry and becomes active.
 */
export function addHosts(hosts: SavedHosts, added: readonly RemotePaneConnectionProfile[], paired?: RemotePaneConnectionProfile): SavedHosts {
  added.forEach(assertSavableHost);
  const base = paired ? addHost(hosts, paired) : hosts;
  const wanted = added.filter(profile => !profile.relay || !base.signedOut.includes(profile.relay.computerId));
  return { ...base, profiles: withNewProfiles(base.profiles, wanted) };
}

export function removeHost(hosts: SavedHosts, id: string): SavedHosts {
  const profiles = hosts.profiles.filter(p => p.id !== id);
  const activeId = hosts.activeId !== id && profiles.some(p => p.id === hosts.activeId)
    ? hosts.activeId
    : profiles[0]?.id ?? null;
  const computerId = hosts.profiles.find(p => p.id === id)?.relay?.computerId;
  return { profiles, activeId, signedOut: computerId === undefined ? hosts.signedOut : [...new Set([...hosts.signedOut, computerId])] };
}

/** Async key-value store; expo-secure-store in the app. */
export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
}

const INDEX_KEY = 'pane.hosts.index';


// Each profile lives under its own key: iOS Keychain items over ~2 KB can fail,
// and a profile with a tunnel note is already ~0.5 KB.
function profileKey(id: string): string {
  return `pane.host.${hostIdHash(id)}`;
}

export async function loadHosts(store: KeyValueStore): Promise<SavedHosts> {
  const index = parseIndex(await store.getItem(INDEX_KEY));
  const stored = await Promise.all(index.ids.map(id => store.getItem(profileKey(id))));
  const profiles = stored.flatMap(value => {
    const profile = parseJson(value);
    return isRemotePaneConnectionProfile(profile) ? [profile] : [];
  });
  const activeId = profiles.some(p => p.id === index.activeId) ? index.activeId : profiles[0]?.id ?? null;
  return { profiles, activeId, signedOut: index.signedOut };
}

/** Writes `next` and deletes the tokens of hosts that were in `previous` but not in `next`. */
export async function saveHosts(store: KeyValueStore, next: SavedHosts, previous: Pick<SavedHosts, 'profiles'>): Promise<void> {
  await Promise.all(next.profiles.map(p => store.setItem(profileKey(p.id), JSON.stringify(p))));
  await store.setItem(INDEX_KEY, JSON.stringify({ ids: next.profiles.map(p => p.id), activeId: next.activeId, signedOut: next.signedOut }));
  const kept = new Set(next.profiles.map(p => profileKey(p.id)));
  await Promise.all(previous.profiles
    .map(p => profileKey(p.id))
    .filter(key => !kept.has(key))
    .map(key => store.deleteItem(key)));
}

function parseIndex(value: string | null): { ids: string[] } & Pick<SavedHosts, 'activeId' | 'signedOut'> {
  const parsed = parseJson(value);
  if (typeof parsed !== 'object' || parsed === null || !('ids' in parsed) || !Array.isArray(parsed.ids)) {
    return { ids: [], activeId: null, signedOut: [] };
  }
  const ids = parsed.ids.filter((id): id is string => typeof id === 'string');
  const activeId = 'activeId' in parsed && typeof parsed.activeId === 'string' ? parsed.activeId : null;
  // Missing in what an older version saved.
  const signedOut = 'signedOut' in parsed && Array.isArray(parsed.signedOut) ? parsed.signedOut.filter((id): id is string => typeof id === 'string') : [];
  return { ids, activeId, signedOut };
}

function parseJson(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
