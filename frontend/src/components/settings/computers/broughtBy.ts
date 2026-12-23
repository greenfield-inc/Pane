import type { RemoteDaemonClientRecord } from '../../../../../shared/types/remoteDaemon';

export interface BroughtComputer {
  /** Its relay id. */
  id: string;
  name: string;
}

/**
 * The computers linked here that came in through `relayId` (another computer's link, or a phone or computer
 * using it): what Unlink offers to unlink with it. Read from each record's `through`.
 */
export function broughtBy(clients: readonly RemoteDaemonClientRecord[], relayId: string): BroughtComputer[] {
  const seen = new Set<string>();
  return clients.flatMap((client) => {
    const id = client.computerId;
    if (client.kind !== 'computer' || client.access === 'read' || !id || id === relayId || seen.has(id) || !client.through?.includes(relayId)) return [];
    seen.add(id);
    return [{ id, name: client.label }];
  });
}
