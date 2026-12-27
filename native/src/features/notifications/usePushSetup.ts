import * as Notifications from 'expo-notifications';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';
import { boundary, decodeOptionalBoundary } from '@shared/validation/boundaryDecoder';

import { isReadOnlyProfile } from '@/auth/access';
import { useHostsStore } from '@/auth/hostsStore';
import { secureStore } from '@/auth/secureStore';
import { invokeChannel, readChannel } from '@/daemon';
import { createDaemonClient } from '@/daemon/createClient';
import { isDemoProfile } from '@/features/demo/demoHost';

import { devicePush, getInstallationId, isLastToken } from './device';
import { createWriteGate, preferencesFrom, registerEverywhere, type PushHost, type PushPreferences, type PushSetupResult } from './registration';

/** Per phone, not per computer: every computer gets the same switches. */
const PREFERENCES_KEY = 'pane.native.pushPreferences';
const DEFAULT_PREFERENCES: PushPreferences = { needsInputEnabled: true, completedEnabled: true, onlyWhenAway: true };
const REGISTER_DEBOUNCE_MS = 500;

interface PushState {
  preferences: PushPreferences;
  /**
   * `saved`: the phone's own switches, sent to every computer. `absent`: never chosen on this phone,
   * so the first pass adopts what the computers had. `unreadable`: storage failed, so nothing is sent.
   */
  preferencesSource: 'saved' | 'absent' | 'unreadable';
  /** The last result per saved computer, by profile id. Missing means not checked yet. */
  results: Record<string, PushSetupResult>;
  setPreference(key: keyof PushPreferences, value: boolean): void;
}

export const usePushStore = create<PushState>(set => ({
  preferences: DEFAULT_PREFERENCES,
  preferencesSource: 'absent',
  results: {},
  setPreference: (key, value) => {
    set(state => {
      const preferences = { ...state.preferences, [key]: value };
      savePreferences(preferences);
      return { preferences, preferencesSource: 'saved' };
    });
    requestPushRegistration();
  },
}));

// Switches saved before "Only when I'm away" have none: it starts on.
const preferencesSchema = boundary.object({ needsInputEnabled: boundary.boolean, completedEnabled: boundary.boolean, onlyWhenAway: boundary.optional(boundary.boolean) });
// Registration waits for the saved switches, so a default never overwrites one turned off.
const preferencesLoaded = secureStore.getItem(PREFERENCES_KEY).then(saved => {
  if (!saved) return;
  const preferences = decodeOptionalBoundary(JSON.parse(saved), preferencesSchema);
  usePushStore.setState(preferences ? { preferences: { ...preferences, onlyWhenAway: preferences.onlyWhenAway ?? true }, preferencesSource: 'saved' } : { preferencesSource: 'unreadable' });
}).catch(() => usePushStore.setState({ preferencesSource: 'unreadable' }));

function savePreferences(preferences: PushPreferences): void {
  void secureStore.setItem(PREFERENCES_KEY, JSON.stringify(preferences)).catch(() => undefined);
}

/** How long after a return to the app bookkeeping waits, so the screen's reads go first. */
/** A return to the app registers this long after, out of the way of the screen's own reads. */
export const AFTER_RETURN_MS = 3_000;

/** Orders Sign Out after any registration write to that computer. */
const gate = createWriteGate();

let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
let pending = false;

/** Registers this phone with every saved computer, sending the current switches. Debounced. */
export function requestPushRegistration(delayMs = REGISTER_DEBOUNCE_MS): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void run();
  }, delayMs);
}

async function run(): Promise<void> {
  if (running) {
    pending = true;
    return;
  }
  running = true;
  try {
    await preferencesLoaded;
    // A computer this phone is paired Read only with sends it no alerts.
    const profiles = useHostsStore.getState().profiles.filter(profile => !isDemoProfile(profile) && !isReadOnlyProfile(profile));
    const saved = new Set(profiles.map(profile => profile.id));
    usePushStore.setState(state => ({
      results: Object.fromEntries(Object.entries(state.results).filter(([id]) => saved.has(id))),
    }));
    const { preferences, preferencesSource } = usePushStore.getState();
    const results = await registerEverywhere(devicePush, profiles.map(pushHost), preferencesSource === 'saved' ? preferences : null, (id, result) => {
      if (!isSaved(id)) return;
      usePushStore.setState(state => ({ results: { ...state.results, [id]: result } }));
    });
    if (preferencesSource !== 'saved') adoptPreferences(results, preferencesSource);
  } finally {
    running = false;
    if (pending) {
      pending = false;
      requestPushRegistration();
    }
  }
}

/**
 * Shows the switches the computers already had. A phone that never chose them saves that as its
 * own and sends it everywhere, but only once every saved computer has reported its values; until
 * then, and when storage failed, the values are only shown, and each computer keeps its own.
 */
function adoptPreferences(results: Record<string, PushSetupResult>, source: 'absent' | 'unreadable'): void {
  if (!Object.values(results).some(result => result.state === 'registered')) return;
  const { preferences, complete } = preferencesFrom(results);
  if (source === 'unreadable' || !complete) {
    usePushStore.setState({ preferences });
    return;
  }
  savePreferences(preferences);
  usePushStore.setState({ preferences, preferencesSource: 'saved' });
  const differs = Object.values(results).some(result => result.state === 'registered'
    && (result.status.needsInputEnabled !== preferences.needsInputEnabled || result.status.completedEnabled !== preferences.completedEnabled));
  if (differs) requestPushRegistration();
}

function isSaved(profileId: string): boolean {
  return useHostsStore.getState().profiles.some(profile => profile.id === profileId);
}

function pushHost(profile: RemotePaneConnectionProfile): PushHost {
  // Registration needs no workspace stream: each call is one request to that computer.
  const client = createDaemonClient(profile);
  return gate.host(
    profile.id,
    (channel, args) => (channel === 'mobile:push-status' ? readChannel(client, channel, args, 8_000) : invokeChannel(client, channel, args)),
    () => isSaved(profile.id),
  );
}

/**
 * Keeps every saved computer's registration current: when the app opens or
 * returns to the foreground (notifications may have been turned on in
 * Settings), when the saved computers change, and when APNs or FCM rotates
 * this phone's token. Render it once, after saved hosts have loaded.
 */
export function PushRegistrationSync() {
  const profiles = useHostsStore(state => state.profiles);

  useEffect(() => {
    requestPushRegistration();
  }, [profiles]);

  useEffect(() => {
    // After a return, the screen's own reads go first.
    let later: ReturnType<typeof setTimeout> | undefined;
    const appState = AppState.addEventListener('change', status => {
      if (status === 'active') later = setTimeout(requestPushRegistration, AFTER_RETURN_MS);
      else clearTimeout(later);
    });
    // Registering asks the OS for the token, which can fire this listener with the same token: only a new one re-registers.
    const token = Notifications.addPushTokenListener(next => { if (!isLastToken(String(next.data))) requestPushRegistration(); });
    return () => {
      clearTimeout(later);
      appState.remove();
      token.remove();
    };
  }, []);

  return null;
}

/**
 * Signs this phone out of a computer: stops its alerts here, best effort within 3 s, then
 * `remove` forgets the profile. A registration already on its way lands before the revoke.
 */
export function signOutPush(profile: RemotePaneConnectionProfile, remove: () => void): Promise<void> {
  const bounded = async () => {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const revoke = async () => {
      const installationId = await getInstallationId();
      await createDaemonClient(profile).invoke(
        'mobile:push-revoke',
        [{ platform: devicePush.platform, installationId, hostProfileId: profile.id }],
        { timeoutMs: 3_000, signal: controller.signal },
      );
    };
    try {
      await Promise.race([
        revoke(),
        new Promise<void>(resolve => {
          timeout = setTimeout(() => {
            controller.abort();
            resolve();
          }, 3_000);
        }),
      ]);
    } catch {
      // Best-effort revoke before removing the profile.
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      controller.abort();
    }
  };
  return gate.close(profile.id, bounded, remove);
}
