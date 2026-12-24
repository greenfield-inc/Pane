import type { QueryClient } from '@tanstack/react-query';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { NotifyRemoteCommand } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { sendToMachine } from '@/daemon/machines';
import { OTHER_MACHINE_SNAPSHOT } from '@/features/allMachines/useOtherMachines';
import { toastFailure } from '@/ui';

import type { HeldArchive } from './archiveHold';

/** How the host takes a close: with a reason only when the person gave one. */
export const closeCommand = ({ id, reason }: Pick<HeldArchive, 'id' | 'reason'>): NotifyRemoteCommand => (reason ? { type: 'close', id, reason } : { type: 'close', id });

/**
 * Closes a held approval on the machine the phone is leaving: its connection is closing, so this goes
 * straight to the machine. Its lists are off screen by the time it fails, so a toast says so.
 */
export async function closeOnLeftMachine(queryClient: QueryClient, machine: RemotePaneConnectionProfile, entry: HeldArchive): Promise<void> {
  try {
    await sendToMachine(machine, 'notify:remote-command', [closeCommand(entry)], `${entry.title} may still be waiting on ${machine.label}. Check it there.`);
  } catch (error) {
    if (error instanceof RemoteUnconfirmedResultError) toastFailure(error.message);
    else toastFailure(`Not archived: ${entry.title}`, error);
  }
  // All machines still lists it as this phone last read it.
  await queryClient.invalidateQueries({ queryKey: [machine.id, OTHER_MACHINE_SNAPSHOT] });
}
