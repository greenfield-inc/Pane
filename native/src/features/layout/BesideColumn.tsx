import { createContext, use, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { View, type ViewProps } from 'react-native';

import { restsBesideColumn } from './statusColumn';

/**
 * The width to keep clear beside the status column (`columnWidth`), from `WideFrame`. 0 outside it and
 * wherever the window's sides are padded as a whole.
 */
export const StatusColumnWidth = createContext(0);

/**
 * Whether a screen reaches the window's right edge, where the control strip goes. Home over a Pane
 * stops short of it, so its buttons stay in its bar.
 */
export const ReachesColumn = createContext(true);

/**
 * Whether the screen already keeps the whole sidebar clear (`useSidebar`): what is inside it has
 * nothing to step aside from.
 */
const SidebarKept = createContext(false);

/**
 * For a screen that keeps the iPhone Duo's sidebar for its controls on the folded display (a Pane, a
 * Session, Autopilot), as apps built for the Duo do. The inset goes on the screen's root view, so its
 * content and text bar stop at the sidebar while its background runs on under it; `KeepsSidebar`
 * wraps the root, so nothing inside steps aside a second time. Null everywhere else.
 */
export function useSidebarInset(): { paddingRight: number } | null {
  const column = use(StatusColumnWidth);
  const reaches = use(ReachesColumn);
  return column > 0 && reaches ? { paddingRight: column } : null;
}

/**
 * Whether the screen is on the folded iPhone Duo and reaches its status column. Home and a Session run
 * the full width there, under the column, and the strip's buttons float over them in glass.
 */
export function useFolded(): boolean {
  return useSidebarInset() !== null;
}

/**
 * The column's width for a part of a full-width screen that stays clear of it all the way down (a
 * terminal and its box: output under the buttons would be lost), unless the screen already keeps it.
 */
export function useClearOfColumn(): number {
  const kept = use(SidebarKept);
  const column = useSidebarInset()?.paddingRight ?? 0;
  return kept ? 0 : column;
}

/**
 * Keeps what it holds clear of the column on a full-width screen: a bar or note with a button at its
 * right end (Retry now, Try again) that would otherwise sit under the clock, where iOS takes the tap.
 */
export function BesideClock({ children }: { children: ReactNode }) {
  const clear = useClearOfColumn();
  return <View style={clear > 0 ? { paddingRight: clear } : null}>{children}</View>;
}

/** `keeps` off: a full-width screen, whose rows near the top step aside themselves (`BesideColumn`). */
export function KeepsSidebar({ keeps = true, children }: { keeps?: boolean; children: ReactNode }) {
  const kept = useSidebarInset() !== null;
  return <SidebarKept value={keeps && kept}>{children}</SidebarKept>;
}

/**
 * How far a list has scrolled from where it rests, for the rows in it: a row drawn while the list is
 * scrolled rests lower than where it is measured. Lists whose rows mount as they scroll provide it
 * (`useScrolledBy`, `ScrollRest`); others leave it out.
 */
const ScrolledBy = createContext<RefObject<number> | null>(null);

/** Goes up when a list learns where it rests, so its rows find their place again. */
const RestEpoch = createContext(0);

/**
 * Tracks how far a list has scrolled from rest. Under a native header iOS rests a list at a negative
 * offset (the header's height) and says so in a first scroll event, after the rows have drawn: that
 * offset is where the list rests, and the rows measure again. `restored` is the offset a list reopens
 * at, counted from 0.
 */
export function useScrolledBy(restored = 0): { scrolledBy: RefObject<number>; epoch: number; onOffset: (y: number) => void } {
  const scrolledBy = useRef(restored);
  const rest = useRef<number | null>(restored > 0 ? 0 : null);
  const [epoch, setEpoch] = useState(0);
  const onOffset = (y: number) => {
    if (rest.current === null) {
      rest.current = Math.min(y, 0);
      if (rest.current < 0) setEpoch(1);
    }
    scrolledBy.current = y - rest.current;
  };
  return { scrolledBy, epoch, onOffset };
}

/** Gives a list's rows what `useScrolledBy` tracks. */
export function ScrollRest({ scrolledBy, epoch, children }: { scrolledBy: RefObject<number>; epoch: number; children: ReactNode }) {
  return <ScrolledBy value={scrolledBy}><RestEpoch value={epoch}>{children}</RestEpoch></ScrolledBy>;
}

/** Finds where a row rests in the window: where it is drawn, plus how far its list has scrolled. */
function place(view: View | null, scrolledBy: RefObject<number> | null, set: (beside: boolean) => void) {
  view?.measureInWindow((_x, y) => set(restsBesideColumn(y + (scrolledBy?.current ?? 0))));
}

/**
 * A row that keeps clear of the iPhone Duo's status column and the control strip under it. On the
 * folded Duo screens run the full width, under the column too, and the system takes the taps on
 * anything under it. Wrap what can rest near the top of a screen (a top bar, a strip of tabs, the first
 * cards of a page): it measures where it rests and, beside the column or the strip's first control,
 * leaves the column's width free on its right. Lower down, and on every other window, it is a plain
 * `View`. A body that is one block (a terminal, a chat) is not wrapped: it runs the full
 * width and the strip's buttons float over it.
 */
export function BesideColumn({ style, onLayout, ...props }: ViewProps) {
  const kept = use(SidebarKept);
  const column = use(StatusColumnWidth) * (kept ? 0 : 1);
  const scrolledBy = use(ScrolledBy);
  const epoch = use(RestEpoch);
  const ref = useRef<View>(null);
  const [beside, setBeside] = useState(false);
  const measures = column > 0;
  // Before the first paint, so a row never draws under the column and then steps aside; and again when
  // the row moves (`onLayout`) or its list learns where it rests (`epoch`). Never on a plain render: a
  // scrolled row is not where it rests.
  useLayoutEffect(() => {
    if (measures) place(ref.current, scrolledBy, setBeside);
  }, [measures, scrolledBy, epoch]);
  return (
    <View
      ref={ref}
      {...props}
      onLayout={event => {
        if (measures) place(ref.current, scrolledBy, setBeside);
        onLayout?.(event);
      }}
      style={[style, column > 0 && beside ? { paddingRight: column } : null]}
    />
  );
}
