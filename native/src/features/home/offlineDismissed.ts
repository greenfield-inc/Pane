import { create } from 'zustand';

import { secureStore } from '@/auth/secureStore';

const STORAGE_KEY = 'pane.native.offlineDismissed';

interface OfflineDismissedState {
  /** The profile ids whose offline note was dismissed, each until that computer answers again. Undefined until loaded from the phone. */
  ids: readonly string[] | undefined;
  dismiss(ids: readonly string[]): void;
  /** A computer answered: the next time it goes offline is news. */
  reached(id: string): void;
}

/** Offline notes the person dismissed, on Home and in Approvals alike, across relaunches. */
export const useOfflineDismissed = create<OfflineDismissedState>((set, get) => {
  const save = (ids: readonly string[]) => {
    set({ ids });
    void secureStore.setItem(STORAGE_KEY, JSON.stringify(ids)).catch(() => undefined);
  };
  const loaded = secureStore.getItem(STORAGE_KEY).then(saved => {
    const parsed: unknown = JSON.parse(saved ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string') : [];
  }).catch(() => []).then(ids => set({ ids }));
  return {
    ids: undefined,
    dismiss: ids => save([...new Set([...get().ids ?? [], ...ids])]),
    // A computer can answer before the saved ids are in.
    reached: id => void loaded.then(() => {
      const ids = get().ids ?? [];
      if (ids.includes(id)) save(ids.filter(kept => kept !== id));
    }),
  };
});

/** The offline computers in `feeds` whose note still shows: none until the phone knows which were dismissed. */
export function offlineShown<T extends { key: string; offlineSince?: number }>(feeds: readonly T[], dismissed: readonly string[] | undefined): T[] {
  return dismissed ? feeds.filter(feed => feed.offlineSince !== undefined && !dismissed.includes(feed.key)) : [];
}
