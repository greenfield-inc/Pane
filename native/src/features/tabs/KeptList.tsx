import type { LegendListProps, LegendListRef } from '@legendapp/list/react-native';
import { useRef, useState } from 'react';

import { LegendList } from '@/features/layout/scrollBar';

/** Where a list was left: the row at the top of the screen, and how far into it the screen began. */
export interface ListPlace {
  row: string;
  into: number;
}

type KeptListProps<T> = Omit<LegendListProps<T>, 'data' | 'keyExtractor' | 'children'> & {
  data: readonly T[];
  keyExtractor: (item: T, index: number) => string;
  /** Where it opens; its top without one, or when that row is gone. */
  place: ListPlace | undefined;
  /** It was scrolled: keep this for the next time it opens. */
  onPlace: (place: ListPlace) => void;
};

/** A list that opens where it was left. Looking at another tab takes a tab's list away, so whoever draws it keeps its place. */
export function KeptList<T>({ data, keyExtractor, place, onPlace, ...list }: KeptListProps<T>) {
  const ref = useRef<LegendListRef>(null);
  const [opening] = useState(() => {
    const index = place ? data.findIndex((item, at) => keyExtractor(item, at) === place.row) : -1;
    // The list takes the offset off the row's position, so a place inside the row is a negative one.
    return place && index >= 0 ? { index, viewOffset: -place.into } : undefined;
  });
  /** It stands where it opened. Until then its scrolls are its own way there. */
  const placed = useRef(false);
  return (
    <LegendList
      {...list}
      ref={ref}
      data={data}
      keyExtractor={keyExtractor}
      initialScrollIndex={opening}
      onLoad={() => { placed.current = true; }}
      scrollEventThrottle={64}
      onScroll={() => {
        const shown = ref.current?.getState();
        const top = shown ? data[shown.start] : undefined;
        if (placed.current && shown && top !== undefined) onPlace({ row: keyExtractor(top, shown.start), into: Math.max(0, shown.scroll - shown.positionAtIndex(shown.start)) });
      }}
    />
  );
}
