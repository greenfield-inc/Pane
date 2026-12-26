import type { MachinePart } from '@/features/allMachines/allMachinesList';
import { channelUnavailable } from '@/features/allMachines/machineSnapshotRead';

/** What a query says about its last read. */
interface ListRead {
  isError: boolean;
  isFetching: boolean;
  error: Error | null;
  dataUpdatedAt: number;
}

/** The reads that together say what waits on the person on the machine the phone is on. */
interface WaitingReads {
  projects: ListRead;
  statuses: ListRead;
  permissions: ListRead;
  notify: ListRead;
}

/**
 * Whether what waits there is known, so that none is none. `missed` names the lists whose read
 * failed. `checking` says one is not known yet: it is from before `listsSince`, when the live
 * connection opened (saved on the phone, from before a drop, or answered while the connection was
 * still opening), or its read failed and has not settled yet.
 */
export function waitingKnown(reads: WaitingReads, { connected, listsSince }: { connected: boolean; listsSince: number }): { missed: MachinePart[]; checking: boolean } {
  const missed = new Set<MachinePart>();
  let checking = false;
  const look = (part: MachinePart, read: ListRead) => {
    // A host from before permission requests or approvals has none waiting.
    if (part !== 'statuses' && channelUnavailable(read.error)) return;
    if (read.isError && connected && !read.isFetching) missed.add(part);
    else if (read.isError || read.dataUpdatedAt < listsSince) checking = true;
  };
  // Without its Panes, a machine's agents waiting in their terminals can't be listed.
  look('statuses', reads.projects);
  look('statuses', reads.statuses);
  look('permissions', reads.permissions);
  look('notify', reads.notify);
  return { missed: [...missed], checking };
}
