import { useFocusEffect } from 'expo-router';
import { useEffect, useId } from 'react';
import { create } from 'zustand';

import { secureStore } from '@/auth/secureStore';

import { freshCounts, reconcileSeen, type FreshCounts, type SeenMap, type SeenTarget, type WaitingThing } from './seenWaiting';

/** Per device, across machines: thing keys carry their machine. */
const STORAGE_KEY = 'pane.native.seenWaiting';

interface SeenState {
  /** Undefined until loaded from the phone; null when nothing was ever saved. */
  seen: SeenMap | null | undefined;
  things: readonly WaitingThing[];
  complete: ReadonlySet<string>;
  open: ReadonlyArray<{ id: number; target: SeenTarget }>;
  /** Things that were new when Needs you showed them, while it still shows: their rows wear a dot. */
  justSeen: ReadonlySet<string>;
  /** The Homes mounted, oldest first: usually one, and a second where the stack holds Home twice (a link to Home followed while a screen is open). */
  homes: readonly string[];
  /** A Home mounted; the returned function says it unmounted. */
  joinHome(home: string): () => void;
  /**
   * Home's waiting things, and the machines whose lists are all in. Only the oldest Home's count:
   * each Home times a lost connection itself, so two can disagree for a moment on which machines
   * are complete, and if both wrote here, each would redraw the other without end.
   */
  publish(home: string, things: readonly WaitingThing[], complete: ReadonlySet<string>): void;
  /** A screen showing `target` came into view; the returned function says it left. */
  show(target: SeenTarget): () => void;
}

let nextId = 0;

/** What waits on the person that the phone has shown them: everything else is "new". */
export const useSeenWaiting = create<SeenState>((set, get) => {
  const reconcile = (change: Partial<SeenState>) => {
    const state = { ...get(), ...change };
    if (state.seen === undefined) return set(change);
    const open = state.open.map(entry => entry.target);
    const { seen, marked } = reconcileSeen({ seen: state.seen, things: state.things, complete: state.complete, open, now: Date.now() });
    const justSeen = open.includes('needs') ? (marked.length > 0 ? new Set([...state.justSeen, ...marked]) : state.justSeen) : new Set<string>();
    // The same map keeps its identity, so Home doesn't draw again for nothing.
    const changed = JSON.stringify(seen) !== JSON.stringify(state.seen);
    if (changed && seen !== null) void secureStore.setItem(STORAGE_KEY, JSON.stringify(seen)).catch(() => undefined);
    set({ ...change, seen: changed ? seen : state.seen, justSeen: justSeen.size === 0 && state.justSeen.size === 0 ? state.justSeen : justSeen });
  };
  // Loading always reconciles: Home may have published these same things before it finished.
  void secureStore.getItem(STORAGE_KEY).then(saved => {
    const parsed: unknown = saved ? JSON.parse(saved) : null;
    return parsed && typeof parsed === 'object' ? parsed as SeenMap : null;
  }).catch(() => null).then(seen => reconcile({ seen }));
  return {
    seen: undefined,
    things: [],
    complete: new Set(),
    open: [],
    justSeen: new Set(),
    homes: [],
    joinHome: home => {
      set({ homes: [...get().homes, home] });
      return () => set({ homes: get().homes.filter(mounted => mounted !== home) });
    },
    publish: (home, things, complete) => {
      const state = get();
      if (state.homes[0] !== home) return;
      // Home draws often; the same things change nothing.
      if (state.seen !== undefined && JSON.stringify([things, [...complete]]) === JSON.stringify([state.things, [...state.complete]])) return;
      reconcile({ things, complete });
    },
    show: target => {
      const id = nextId++;
      reconcile({ open: [...get().open, { id, target }] });
      return () => reconcile({ open: get().open.filter(entry => entry.id !== id) });
    },
  };
});

/** Home's part: says what waits while it is the Home that publishes, and again when that becomes its turn. */
export function usePublishWaiting(things: readonly WaitingThing[], complete: ReadonlySet<string>) {
  const home = useId();
  const publishes = useSeenWaiting(state => state.homes[0] === home);
  useEffect(() => useSeenWaiting.getState().joinHome(home), [home]);
  useEffect(() => {
    if (publishes) useSeenWaiting.getState().publish(home, things, complete);
  }, [publishes, home, things, complete]);
}

/** While this screen is in view, what it shows (a Pane, Session or approval on the current machine) stops being new. */
export function useShowsWaiting(target: SeenTarget) {
  // By value: a target object made in render is new every time.
  const signature = JSON.stringify(target);
  useFocusEffect(() => useSeenWaiting.getState().show(JSON.parse(signature) as SeenTarget));
}

/** The "+N" counts for what Home last listed. */
export function useFreshCounts(): FreshCounts {
  const things = useSeenWaiting(state => state.things);
  const seen = useSeenWaiting(state => state.seen);
  return freshCounts(things, seen);
}
