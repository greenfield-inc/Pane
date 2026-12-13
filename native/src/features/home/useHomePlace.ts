import type { LegendListRef } from '@legendapp/list/react-native';
import { useEffect, useRef, type RefObject } from 'react';

import { placeAt, rowToHold, showsPlace, type HomePlace } from './homePlace';

/** Once Home is in view, how long rows may still arrive from other machines before it stops holding its place. */
const ARRIVING_MS = 10_000;

/** By list: the machine (or All) and the filter. Kept while the app runs. */
const places = new Map<string, HomePlace>();

/**
 * Keeps Home's list where it was when Home mounts again, as it does when a Session on another
 * machine opens. The list starts at its saved place and is put back there as rows arrive, until it
 * has been in view for a moment, and only while it is still where this put it: any other scroll
 * (a finger, a controller, a mouse, a screen reader) is the person's, and is the place from then on.
 * `list` names the list; undefined while searching, whose results have no place to keep.
 */
export function useHomePlace(ref: RefObject<LegendListRef | null>, { list, keys, inView }: { list: string | undefined; keys: readonly string[]; inView: boolean }) {
  // React Compiler can't see `places` change, so it would start a list drawn again (Home back from
  // its rail) at the place it read the first time.
  'use no memo';

  const held = useRef<HomePlace | undefined>(undefined);
  const scrolledAway = useRef(false);
  const placed = useRef('');
  const searched = useRef(false);
  const order = JSON.stringify(keys);

  useEffect(() => {
    // Clearing a search keeps the same list on screen, where the person is already looking.
    held.current = list === undefined || searched.current ? undefined : places.get(list);
    searched.current = list === undefined;
    scrolledAway.current = false;
    placed.current = '';
  }, [list]);
  useEffect(() => {
    if (!inView) return undefined;
    const timer = setTimeout(() => { held.current = undefined; }, ARRIVING_MS);
    return () => clearTimeout(timer);
  }, [list, inView]);
  useEffect(() => {
    const before = placed.current;
    placed.current = order;
    // A list that just got its first rows is a new one, which starts at `start`.
    if (scrolledAway.current || before === '' || before === '[]' || before === order) return;
    const row = rowToHold(held.current, JSON.parse(order) as string[]);
    if (row) void ref.current?.scrollToIndex({ ...row, viewPosition: 0, animated: false });
  }, [list, order, ref]);

  // With none of its rows listed, the list starts at the top.
  const row = rowToHold(list === undefined ? undefined : places.get(list), keys);
  return {
    start: row ? { initialScrollIndex: { ...row, viewPosition: 0 } } : { initialScrollOffset: 0 },
    onScroll: (offset: number) => {
      const state = ref.current?.getState();
      if (list === undefined || !state) return;
      scrolledAway.current = !showsPlace(held.current, keys, offset, state);
      const place = scrolledAway.current ? placeAt(keys, offset, state.scrollLength, state.positionAtIndex) : held.current;
      if (place) places.set(list, place);
      else places.delete(list);
    },
  };
}
