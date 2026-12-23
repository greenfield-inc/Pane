import type { LegendListRef } from '@legendapp/list/react-native';
import { createContext, use, useEffect, useMemo, useState, type RefObject } from 'react';

import { GLASS_MOTION } from '@/ui/motion';

/** Whether the screen around is drawn smaller, stepped back behind a sheet, or on its way forward again. */
export const SteppedBack = createContext(false);

/** The last frames of the way forward can come late. */
const LANDED_MS = GLASS_MOTION.sheet.out + 200;

/** True from the moment the screen goes behind a sheet until it is full size again. */
export function useSteppedBack(behind: boolean): boolean {
  const [away, setAway] = useState(behind);
  useEffect(() => {
    if (behind) {
      setAway(true);
      return undefined;
    }
    const timer = setTimeout(() => setAway(false), LANDED_MS);
    return () => clearTimeout(timer);
  }, [behind]);
  return behind || away;
}

/**
 * Props that keep a Legend List's rows at the heights they had while their screen is stepped back.
 * The list measures a row again whenever it is drawn again, and React Native measures it as it
 * looks: 6% shorter behind a sheet. That made the list shorter, so one near its end moved, and it
 * stayed moved. Put `steppedBack` in the list's `extraData`: its rows are measured again once the
 * screen is full size, in case one really changed meanwhile.
 */
export function useSteadyRows<Row>(ref: RefObject<LegendListRef | null>, keyOf: (row: Row) => string) {
  const steppedBack = use(SteppedBack);
  const getFixedItemSize = useMemo(() => (steppedBack ? (row: Row) => ref.current?.getState().sizes.get(keyOf(row)) : undefined), [steppedBack, ref, keyOf]);
  return { steppedBack, getFixedItemSize };
}
