import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import type { AutopilotSnapshot } from '@shared/types/autopilot';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { invokeChannel, useDaemon, useDaemonEvent, useInvokeMutation, useInvokeQuery } from '@/daemon';
import { readChannel } from '@/daemon/invoke';
import { withMachineClient } from '@/daemon/machines';
import { readUnlessRefused } from '@/daemon/readOnlyReads';

import { autopilotUnsupported } from './autopilot';

const SNAPSHOT = 'autopilot:snapshot';

/**
 * Autopilot on the connected computer, refetched when it changes there (`autopilot:changed`).
 * `unsupported`: the computer's Pane predates Autopilot, so home shows no row.
 */
export function useAutopilot() {
  const queryClient = useQueryClient();
  const { profile } = useDaemon();
  const snapshot = useInvokeQuery<AutopilotSnapshot>(SNAPSHOT, [], { retry: false });
  useDaemonEvent('autopilot:changed', () => void queryClient.invalidateQueries({ queryKey: [profile.id, SNAPSHOT] }));
  return { ...snapshot, unsupported: autopilotUnsupported(snapshot.error) };
}

/** How often All reads Autopilot on the computers the phone isn't on: the same beat as their lists (useOtherMachines). */
const OTHER_MACHINES_REFRESH_MS = 15_000;

/**
 * Autopilot on saved computers the phone isn't connected to, for Home's bars on All: one timed read
 * each while `enabled`, without connecting. The key is the live hook's, so switching to that
 * computer paints its last snapshot. A computer older than Autopilot has no snapshot and so no
 * bar. One that stops answering keeps its last snapshot in the cache, so it is marked `unanswered`
 * and `autopilotEntries` leaves its bar out until a read succeeds again.
 */
export function useOtherAutopilots(profiles: readonly RemotePaneConnectionProfile[], enabled: boolean) {
  const results = useQueries({
    queries: profiles.map(profile => ({
      queryKey: [profile.id, SNAPSHOT],
      queryFn: () => readUnlessRefused<AutopilotSnapshot>(profile, SNAPSHOT, () => withMachineClient(profile, client => readChannel<AutopilotSnapshot>(client, SNAPSHOT, []))),
      enabled,
      refetchInterval: OTHER_MACHINES_REFRESH_MS,
      staleTime: OTHER_MACHINES_REFRESH_MS,
      // The next refresh is the retry.
      retry: false,
    })),
  });
  return profiles.map((profile, index) => ({
    key: profile.id,
    snapshot: results[index]?.data,
    unanswered: results[index]?.isError ?? false,
    refetch: () => results[index]?.refetch() ?? Promise.resolve(),
  }));
}

/** Start, Pause and Go on: the same commands as the desktop's buttons. Never retried. */
export function useAutopilotControl(action: 'start' | 'pause' | 'go-on') {
  return useInvokeMutation<[]>(`autopilot:${action}`, { invalidates: [SNAPSHOT] });
}

/** Sentinel Mode's toggle (package 7): the same command as the desktop header's. Turning it on also starts Autopilot. */
export function useAutopilotSentinel() {
  return useInvokeMutation<[boolean]>('autopilot:sentinel', { invalidates: [SNAPSHOT] });
}

/**
 * Tells the computer the person is looking at Autopilot: when the screen opens and when the app
 * comes back to the front on it. With Sentinel on, that is how they return for the While you were
 * away card (J29); otherwise nothing happens. An older Pane without the channel is ignored.
 */
export function useAutopilotOpened() {
  const { client } = useDaemon();
  useEffect(() => {
    const opened = () => { void invokeChannel(client, 'autopilot:opened').catch(() => undefined); };
    opened();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') opened(); });
    return () => subscription.remove();
  }, [client]);
}
