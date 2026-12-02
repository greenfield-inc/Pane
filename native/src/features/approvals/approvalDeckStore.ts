import { useSyncExternalStore } from 'react';

/** How long stepping must pause before the route follows. */
const SETTLE_MS = 900;

/**
 * The approval one Approval screen's deck shows while its route catches up. A step (played on the
 * UI thread by ApprovalDeck) sets it, so the pager count follows at once; the route, whose
 * re-render costs hundreds of milliseconds on a phone, follows once stepping pauses. Each screen
 * has its own, so a second Approval screen pushed on top (an approval link) never moves this one.
 */
export interface ApprovalDeckStore {
  /** The stepped-to approval, or null when the route already names the one on screen. */
  getShown(): string | null;
  show(id: string): void;
  /** The route now names `routeId`: stop overriding it if that is the approval shown. */
  caughtUp(routeId: string): void;
  subscribe(listener: () => void): () => void;
  /** The screen is gone: drop any pending route move, and ignore steps that land late. */
  dispose(): void;
}

export function createApprovalDeckStore(onSettle: (id: string) => void): ApprovalDeckStore {
  let shown: string | null = null;
  /** What the route names: a settle back onto it moves nothing and lets go (a peek and return). */
  let route: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    getShown: () => shown,
    show(id) {
      if (disposed || shown === id) return;
      shown = id;
      notify();
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (!shown || disposed) return;
        if (shown === route) {
          shown = null;
          notify();
        } else onSettle(shown);
      }, SETTLE_MS);
    },
    caughtUp(routeId) {
      route = routeId;
      if (shown !== routeId || timer) return;
      shown = null;
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      shown = null;
      listeners.clear();
    },
  };
}

/** The approval on screen: the stepped-to one, else the route's. */
export function useShownApproval(store: ApprovalDeckStore, routeId: string): string {
  return useSyncExternalStore(store.subscribe, store.getShown) ?? routeId;
}
