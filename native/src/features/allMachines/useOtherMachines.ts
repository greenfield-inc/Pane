import { useQueries } from '@tanstack/react-query';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { isReadOnlyProfile } from '@/auth/access';
import { queryClient } from '@/daemon';
import { readChannel } from '@/daemon/invoke';
import { withMachineClient } from '@/daemon/machines';
import { useOfflineDismissed } from '@/features/home/offlineDismissed';

import type { MachineSnapshot } from './allMachinesList';
import { machineSnapshotFrom } from './machineSnapshotRead';

/** How often All machines reads every machine the phone isn't on, while it is on screen. */
const ALL_MACHINES_REFRESH_MS = 15_000;
/** Where each other machine's lists are kept, after its profile id. */
export const OTHER_MACHINE_SNAPSHOT = 'all-machines:snapshot';

export interface OtherMachine {
  profile: RemotePaneConnectionProfile;
  snapshot: MachineSnapshot | undefined;
  /** The last read failed or timed out. */
  unreachable: boolean;
  /** Epoch ms of the last read that answered; 0 before the first. */
  readAt: number;
  refetch(): Promise<unknown>;
}

/**
 * Home's lists from every saved machine the phone isn't on, without connecting to them: six reads
 * each, every 15 s while `enabled`, each read with its own deadline, so a slow or offline machine
 * never holds up another. TanStack Query pauses the timer while the app is in the background.
 */
export function useOtherMachines(profiles: readonly RemotePaneConnectionProfile[], enabled: boolean): OtherMachine[] {
  const results = useQueries({
    queries: profiles.map(profile => ({
      queryKey: [profile.id, OTHER_MACHINE_SNAPSHOT, profile.baseUrl],
      queryFn: () => readMachineSnapshot(profile, queryClient.getQueryData<MachineSnapshot>([profile.id, OTHER_MACHINE_SNAPSHOT, profile.baseUrl])),
      enabled,
      refetchInterval: ALL_MACHINES_REFRESH_MS,
      staleTime: ALL_MACHINES_REFRESH_MS,
      // The next refresh is the retry.
      retry: false,
    })),
  });
  return profiles.map((profile, index) => {
    const result = results[index];
    return {
      profile,
      snapshot: result?.data,
      unreachable: result?.isError ?? false,
      readAt: result?.dataUpdatedAt ?? 0,
      refetch: () => result?.refetch() ?? Promise.resolve(),
    };
  });
}

/**
 * One machine's lists, read without connecting to it: five timed reads, put together by
 * `machineSnapshotFrom` (machineSnapshotRead.ts), which holds the rules for a read that fails.
 */
export async function readMachineSnapshot(profile: RemotePaneConnectionProfile, previous: MachineSnapshot | undefined): Promise<MachineSnapshot> {
  const snapshot = await withMachineClient(profile, client => machineSnapshotFrom((channel, args) => readChannel(client, channel, args), isReadOnlyProfile(profile), previous));
  useOfflineDismissed.getState().reached(profile.id);
  return snapshot;
}
