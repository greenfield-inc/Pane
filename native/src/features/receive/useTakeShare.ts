import { createContext, use, useEffect, useEffectEvent, useSyncExternalStore } from 'react';

import type { SharedContent } from '../../../modules/pane-content';
import { onPendingShareChange, shareDestination, takePendingShare } from './pendingShare';

/**
 * The Pane or Session a screen shows, by id, for the message boxes inside it:
 * a share goes only to a box in the one the person picked. Null where nothing
 * can be shared to (Autopilot's chat).
 */
export const ShareDestination = createContext<string | null>(null);

/**
 * Hands this message box what another app shared into Pane, when the person
 * picked the Pane or Session it is in. `ready` is false while the box can't
 * take it (not in view, no connection, a send in flight); the share then waits.
 */
export function useTakeShare(ready: boolean, take: (shared: SharedContent) => void): void {
  const here = use(ShareDestination);
  const awaited = useSyncExternalStore(onPendingShareChange, shareDestination);
  const deliver = useEffectEvent(take);
  const mine = here !== null && awaited === here;
  useEffect(() => {
    if (!ready || !mine || here === null) return;
    const shared = takePendingShare(here);
    if (shared) deliver(shared);
  }, [ready, mine, here]);
}
