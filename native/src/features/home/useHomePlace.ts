import type { LegendListRef, LegendListState } from '@legendapp/list/react-native';
import { useEffect, useRef, type RefObject } from 'react';

import { placeAt, rowsThatStayed, rowToHold, showsPlace, type HomePlace } from './homePlace';

/** Once Home is in view, how long rows may still arrive from other machines before it stops holding its place. */
const ARRIVING_MS = 10_000;

/** After rows arrive, how long the list takes to grow and move: what it reports meanwhile is its own doing. */
const SETTLE_MS = 500;

/** Scrolled less than this, about half a row, the list looks to be at its top, so a new row shows. */
const AT_TOP = 40;

/** How far a list can scroll. */
const endOf = ({ contentLength, scrollLength }: LegendListState) => Math.max(0, contentLength - scrollLength);

/** By list: the machine (or All) and the filter. Kept while the app runs. */
const places = new Map<string, HomePlace>();

/**
 * Keeps Home's list where it was when Home mounts again, as it does when a Session on another
 * machine opens. The list starts at its saved place and is put back there as rows arrive, until it
 * has been in view for a moment or the person scrolls it. A drag says so itself; once the list has
 * settled, so does any report from somewhere else (a controller, a mouse, a screen reader). That is
 * the place from then on. While Home is stepped back behind a sheet, rows that arrive measure short
 * and the list corrects itself once Home is full size, so then only a drag counts. `list` names the
 * list; undefined while searching, whose results have no place to keep.
 *
 * With no place held, Legend List's own `maintainVisibleContentPosition` keeps the rows in view where
 * they are as others come and go, except at the top, where a new row shows. It isn't enough while one
 * is held: the rows on screen aren't the ones the person left while some are still missing.
 */
export function useHomePlace(ref: RefObject<LegendListRef | null>, { list, keys, inView, steppedBack }: { list: string | undefined; keys: readonly string[]; inView: boolean; steppedBack: boolean }) {
  // React Compiler can't see `places` change, so it would start a list drawn again (Home back from
  // its rail) at the place it read the first time.
  'use no memo';

  const held = useRef<HomePlace | undefined>(undefined);
  const settling = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** `offset` is undefined until the list reports one: it may start in place without saying so. */
  const latest = useRef<{ list: string | undefined; keys: readonly string[]; offset: number | undefined }>({ list, keys, offset: undefined });
  /** The content's height on screen, which the list's own count is ahead of when rows arrive. 0 until a list reports it, so a jump before that is made again. */
  const height = useRef(0);
  const stoppedShort = useRef(false);
  const placed = useRef('');
  const searched = useRef(false);
  const small = useRef(false);
  const order = JSON.stringify(keys);

  const save = (name: string, shown: readonly string[], offset: number, state: LegendListState) => {
    // Emptied, it keeps its place for when its rows are back.
    if (shown.length === 0) return;
    const place = placeAt(shown, offset, state.scrollLength, state.positionAtIndex);
    if (place) places.set(name, place);
    else places.delete(name);
  };
  /** Takes the list's position as the person's, unless it is where holding the place puts it. */
  const read = () => {
    const { list: name, keys: shown, offset } = latest.current;
    const state = ref.current?.getState();
    if (name === undefined || offset === undefined || !state || showsPlace(held.current, shown, offset, state)) return;
    held.current = undefined;
    save(name, shown, offset, state);
  };
  const settle = () => {
    clearTimeout(settling.current);
    settling.current = setTimeout(() => {
      settling.current = undefined;
      if (held.current && !small.current) read();
    }, SETTLE_MS);
  };
  const putBack = () => {
    const row = rowToHold(held.current, latest.current.keys);
    const state = ref.current?.getState();
    if (!row || !state) return;
    stoppedShort.current = (state.positionAtIndex(row.index) ?? 0) - row.viewOffset > height.current - state.scrollLength;
    settle();
    void ref.current?.scrollToIndex({ ...row, viewPosition: 0, animated: false });
  };

  useEffect(() => {
    latest.current.list = list;
    latest.current.keys = keys;
  });
  useEffect(() => () => clearTimeout(settling.current), []);
  useEffect(() => {
    // Clearing a search keeps the same list on screen, where the person is already looking.
    held.current = list === undefined || searched.current ? undefined : places.get(list);
    searched.current = list === undefined;
    latest.current.offset = undefined;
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
    if (before === order) return;
    // A list that just got its first rows is a new one, which starts at `start`.
    if (before === '' || before === '[]') {
      height.current = 0;
      stoppedShort.current = false;
      settle();
    } else if (held.current) putBack();
    else {
      // Rows came or went with no scroll to report, and the rows in view may be others now.
      const state = ref.current?.getState();
      if (list !== undefined && state) save(list, keys, state.scroll, state);
    }
  }, [list, order]);
  // After the rows' effect, which forgets the height of a list just replaced.
  useEffect(() => {
    const landed = small.current && !steppedBack;
    small.current = steppedBack;
    if (landed && held.current) putBack();
  }, [steppedBack]);

  // Where the rows in view are before the list moves them for this draw.
  const drawn = ref.current?.getState();
  const positions = new Map(drawn ? latest.current.keys.slice(drawn.start, drawn.end + 1).map((key, index) => [key, drawn.positionAtIndex(drawn.start + index)]) : []);
  /** Found once a draw. `latest` still has the last draw's rows: the list moves its own before any effect here runs. */
  let stayed: ReadonlySet<string> | undefined;
  const findStayed = (): ReadonlySet<string> => {
    const before = latest.current;
    const atTop = (ref.current?.getState().scroll ?? 0) < AT_TOP;
    return held.current || list === undefined || before.list !== list || atTop ? new Set() : rowsThatStayed(before.keys, keys);
  };
  /** Whether going by this row would scroll the list past its end, where an iPhone leaves it, or further past than a finger has pulled it. */
  const passesEnd = (key: string): boolean => {
    const state = ref.current?.getState();
    const was = positions.get(key);
    const now = state?.positionByKey(key);
    if (!drawn || !state || was === undefined || now === undefined || now <= was) return false;
    const pulled = Math.max(0, state.scroll - endOf(drawn));
    return state.scroll + now - was > endOf(state) + pulled + 1;
  };

  // With none of its rows listed, the list starts at the top.
  const row = rowToHold(list === undefined ? undefined : places.get(list), keys);
  return {
    start: row ? { initialScrollIndex: { ...row, viewPosition: 0 } } : { initialScrollOffset: 0 },
    /** Whether the list may go by this row to keep its place as rows change. It takes the first in view that says yes. */
    staysInPlace: (key: string) => {
      stayed ??= findStayed();
      return stayed.has(key) && !passesEnd(key);
    },
    onScrollBeginDrag: () => { held.current = undefined; },
    /** A tap on the iPhone's status bar, reported once the list is at its top. */
    onScrollToTop: () => {
      held.current = undefined;
      read();
    },
    /** A jump made before the list grew stops at its old end, so it is made again. */
    onContentSizeChange: (size: number) => {
      height.current = size;
      if (stoppedShort.current) putBack();
    },
    onScroll: (offset: number) => {
      latest.current.offset = offset;
      if (!held.current || (settling.current === undefined && !small.current)) read();
    },
  };
}
