import type { LegendListRef } from '@legendapp/list/react-native';
import { useEffect, useRef, type RefObject } from 'react';

import { placeAt, rowToHold, type HomePlace } from './homePlace';

/** Once Home is in view, how long rows may still arrive from other machines before it stops holding its place. */
const ARRIVING_MS = 10_000;

/** By list: the machine (or All) and the filter. Kept while the app runs. */
const places = new Map<string, HomePlace>();

/**
 * Keeps Home's list where it was when Home mounts again, as it does when a Session on another
 * machine opens. The list starts at its saved place, and is put back there as rows arrive, until
 * the person scrolls it or it has been in view for a moment. `list` names the list; undefined while
 * searching, whose results have no place to keep.
 */
export function useHomePlace(ref: RefObject<LegendListRef | null>, { list, keys, inView }: { list: string | undefined; keys: readonly string[]; inView: boolean }) {
  const holding = useRef(true);
  const placed = useRef('');
  const searched = useRef(false);
  const order = JSON.stringify(keys);

  useEffect(() => {
    // Clearing a search keeps the same list on screen, where the person is already looking.
    holding.current = !searched.current;
    searched.current = list === undefined;
    placed.current = '';
  }, [list]);
  useEffect(() => {
    if (!inView) return undefined;
    const timer = setTimeout(() => { holding.current = false; }, ARRIVING_MS);
    return () => clearTimeout(timer);
  }, [list, inView]);
  useEffect(() => {
    const before = placed.current;
    placed.current = order;
    // A list that just got its first rows is a new one, which starts at `start`.
    if (list === undefined || !holding.current || before === '' || before === '[]' || before === order) return;
    const row = rowToHold(places.get(list), JSON.parse(order) as string[]);
    if (row) void ref.current?.scrollToIndex({ ...row, viewPosition: 0, animated: false });
  }, [list, order, ref]);

  const saved = list === undefined ? undefined : places.get(list);
  const row = rowToHold(saved, keys);
  const release = () => { holding.current = false; };
  return {
    start: row ? { initialScrollIndex: { ...row, viewPosition: 0 } } : { initialScrollOffset: saved?.offset ?? 0 },
    onScrollBeginDrag: release,
    // A tap on the iPhone's status bar.
    onScrollToTop: () => {
      release();
      if (list !== undefined) places.delete(list);
    },
    onScroll: (offset: number) => {
      // While it holds, the list may be shorter than it was and stop early: that isn't where the person left it.
      if (list === undefined || (holding.current && places.has(list))) return;
      const state = ref.current?.getState();
      if (!state) return;
      const place = placeAt(keys, offset, state.scrollLength, state.positionAtIndex);
      if (place) places.set(list, place);
      else places.delete(list);
    },
  };
}
