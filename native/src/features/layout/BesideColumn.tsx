import { createContext, use, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { View, type ViewProps } from 'react-native';

import { restsBesideColumn } from './statusColumn';

/**
 * The width to keep clear beside the status column (`columnWidth`), from `WideFrame`. 0 outside it and
 * wherever the window's sides are padded as a whole.
 */
export const StatusColumnWidth = createContext(0);

/**
 * How far a list has scrolled, for the rows in it: a row drawn while the list is scrolled rests lower
 * than where it is measured. Lists whose rows mount as they scroll provide it; others leave it out.
 */
export const ScrolledBy = createContext<RefObject<number> | null>(null);

/** Finds where a row rests in the window: where it is drawn, plus how far its list has scrolled. */
function place(view: View | null, scrolledBy: RefObject<number> | null, set: (beside: boolean) => void) {
  view?.measureInWindow((_x, y) => set(restsBesideColumn(y + (scrolledBy?.current ?? 0))));
}

/**
 * A row that keeps clear of the iPhone Duo's status column. On the folded Duo screens run the full
 * width, under the column too, and the system takes the taps on anything under it. Wrap what can rest
 * near the top of a screen (a top bar, a strip of tabs, the first cards of a page): it measures where it
 * rests and, beside the column, leaves the column's width free on its right. Lower down, and on every
 * other window, it is a plain `View`.
 */
export function BesideColumn({ style, onLayout, ...props }: ViewProps) {
  const column = use(StatusColumnWidth);
  const scrolledBy = use(ScrolledBy);
  const ref = useRef<View>(null);
  const [beside, setBeside] = useState(false);
  // Before the first paint, so a row never draws under the column and then steps aside; and again when
  // the row moves (`onLayout`). Never on a plain render: a scrolled row is not where it rests.
  useLayoutEffect(() => {
    if (column > 0) place(ref.current, scrolledBy, setBeside);
  }, [column, scrolledBy]);
  return (
    <View
      ref={ref}
      {...props}
      onLayout={event => {
        if (column > 0) place(ref.current, scrolledBy, setBeside);
        onLayout?.(event);
      }}
      style={[style, column > 0 && beside ? { paddingRight: column } : null]}
    />
  );
}
