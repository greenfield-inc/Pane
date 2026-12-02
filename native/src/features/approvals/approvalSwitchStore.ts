import { useSyncExternalStore } from 'react';

/**
 * PROTOTYPE (approval-switch options). The approval the screen shows while the route catches up.
 * Stepping changes this first, so the card and the pager count move at once; the route (whose
 * re-render costs hundreds of milliseconds on a phone) follows once the stepping stops.
 */
let shown: string | null = null;
let settleTimer: ReturnType<typeof setTimeout> | null = null;
let onSettle: ((id: string) => void) | null = null;
const listeners = new Set<() => void>();

/** How long stepping must pause before the route follows. */
const SETTLE_MS = 900;

export function getShown(): string | null {
  return shown;
}

export function showApproval(id: string): void {
  if (shown === id) return;
  shown = id;
  for (const listener of listeners) listener();
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    settleTimer = null;
    if (shown) onSettle?.(shown);
  }, SETTLE_MS);
}

/**
 * Steps from the approval on screen now (not the one the last render saw), so presses that land
 * before React renders again each count.
 */
export function stepApproval(order: readonly string[], routeId: string, to: 'next' | 'previous'): string | null {
  const at = order.indexOf(shown ?? routeId);
  const target = at < 0 ? null : order[at + (to === 'next' ? 1 : -1)] ?? null;
  if (target) showApproval(target);
  return target;
}

/** The route now shows `routeId`: drop the override if it is the same approval. */
export function routeCaughtUp(routeId: string): void {
  if (shown !== routeId || settleTimer) return;
  shown = null;
  for (const listener of listeners) listener();
}

export function resetShown(): void {
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = null;
  shown = null;
}

export function setSettle(callback: ((id: string) => void) | null): void {
  onSettle = callback;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The approval on screen: the stepped-to one, else the route's. */
export function useShownApproval(routeId: string): string {
  return useSyncExternalStore(subscribe, getShown) ?? routeId;
}
