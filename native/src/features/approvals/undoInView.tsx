import { useIsFocused } from 'expo-router';
import { createContext, use, useEffect, useEffectEvent, useRef, type RefObject } from 'react';
import { View, type ViewProps } from 'react-native';

/** Whether a part of the screen is in sight. Outside a frame nothing is known to be. */
const InSight = createContext<(part: View | null) => boolean>(() => false);
const Nested = createContext(false);

interface Edges { top: number; bottom: number }

/** Whether all of `part` is between the top and bottom of `frame`. A hidden tab's parts have no height. */
function isWithin(part: Edges | undefined, frame: Edges | undefined): boolean {
  return part !== undefined && frame !== undefined && part.bottom > part.top && part.top >= frame.top && part.bottom <= frame.bottom;
}

/** Around what scrolls: an Undo in it counts as seen while it is between these edges, on the screen in front. One frame in another must pass both. */
export function UndoFrame({ covered = false, ...view }: ViewProps & { /** Something is drawn over it. */ covered?: boolean }) {
  const outer = use(InSight);
  const nested = use(Nested);
  const focused = useIsFocused();
  const frame = useRef<View>(null);
  const inSight = (part: View | null) => focused && !covered && (!nested || outer(part)) && isWithin(part?.getBoundingClientRect(), frame.current?.getBoundingClientRect());
  return <Nested value><InSight value={inSight}><View ref={frame} collapsable={false} {...view} /></InSight></Nested>;
}

/** Everything that shows an approval's Undo, each saying whether it is in sight now. */
const shown = new Map<string, Set<() => boolean>>();

export const undoInView = (itemId: string): boolean => [...shown.get(itemId) ?? []].some(inSight => inSight());

/** For what shows an approval's Undo while `offers`: the ref goes on the part that holds the button, so the toast leaves Undo to it. */
export function useUndoInView(itemId: string, offers: boolean): RefObject<View | null> {
  const part = useRef<View>(null);
  const sight = use(InSight);
  const inSight = useEffectEvent(() => offers && sight(part.current));
  useEffect(() => {
    const look = () => inSight();
    const all = shown.get(itemId) ?? new Set();
    shown.set(itemId, all.add(look));
    return () => { all.delete(look); if (all.size === 0) shown.delete(itemId); };
  }, [itemId]);
  return part;
}
