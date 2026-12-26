import { useEffect } from 'react';
import { AppState } from 'react-native';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';
import { syncSharedCredentials, type SharedCredentialHost, type SharedCredentials } from '@shared/types/sharedCredentials';

import { isReadOnlyProfile } from '@/auth/access';
import { useHostsStore } from '@/auth/hostsStore';
import { createDaemonClient } from '@/daemon/createClient';
import { requestPushRegistration } from '@/features/notifications/usePushSetup';

const SYNC_DEBOUNCE_MS = 500;
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
let pending = false;

/** How long after a return to the app the sync waits, so the screen's reads go first. */
const AFTER_RETURN_MS = 3_000;

/**
 * Copies the newest integration keys between the hosts this phone has saved, never from one paired
 * by a QR link to one saved another way or back: nothing asked the person about that, and the link
 * may be someone else's. The phone relays keys and keeps no copy. Hosts too old to share keys or
 * out of reach are skipped until a later sync.
 */
export function requestSharedCredentialSync(): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void run();
  }, SYNC_DEBOUNCE_MS);
}

async function run(): Promise<void> {
  if (running) {
    pending = true;
    return;
  }
  running = true;
  try {
    // One this phone is paired Read only with neither gives nor takes any.
    const profiles = useHostsStore.getState().profiles.filter(profile => !isReadOnlyProfile(profile));
    const updated = await Promise.all([
      // Computers paired by link reach each other in full, which the person agreed to when the second one was paired.
      syncBetween(profiles.filter(profile => profile.relay)),
      // A computer reached over Tailscale shares keys only with its owner and refuses everyone else.
      syncBetween(profiles.filter(profile => !profile.relay)),
    ]);
    // A computer that just got the push key can now register this phone.
    if (updated.some(count => count > 0)) requestPushRegistration();
  } finally {
    running = false;
    if (pending) {
      pending = false;
      requestSharedCredentialSync();
    }
  }
}

/** How many of `profiles` got a newer key. */
async function syncBetween(profiles: readonly RemotePaneConnectionProfile[]): Promise<number> {
  if (profiles.length < 2) return 0;
  const { updated } = await syncSharedCredentials(profiles.map((profile): SharedCredentialHost => {
    const client = createDaemonClient(profile);
    return {
      read: () => client.invoke<SharedCredentials>('credentials:shared:get', []),
      apply: async credentials => { await client.invoke('credentials:shared:apply', [credentials]); },
    };
  }));
  return updated;
}

/** Syncs when the app opens or returns to the foreground, and when the host list changes. */
export function SharedCredentialSync() {
  const profiles = useHostsStore(state => state.profiles);

  useEffect(() => {
    requestSharedCredentialSync();
  }, [profiles]);

  useEffect(() => {
    // After a return, the screen's own reads go first.
    let later: ReturnType<typeof setTimeout> | undefined;
    const subscription = AppState.addEventListener('change', status => {
      if (status === 'active') later = setTimeout(requestSharedCredentialSync, AFTER_RETURN_MS);
      else clearTimeout(later);
    });
    return () => {
      clearTimeout(later);
      subscription.remove();
    };
  }, []);

  return null;
}
