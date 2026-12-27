import * as Haptics from 'expo-haptics';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { makeMutable, measure, useAnimatedRef, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { create } from 'zustand';

import { dropIndex, slideBy } from '@/features/home/sessionReorder';
import { useTheme } from '@/theme';
import { Text } from '@/ui';

import { useGroupView } from './hooks';
import { tileAt } from './sessionGroups';

/** The finger, in window coordinates, while a Session is dragged; one drag at a time. */
const finger = makeMutable({ x: 0, y: 0, lifted: false });

/**
 * The row being reordered: its list, where it was and would land, its height (how far the others
 * slide), how far it moved, and where it was in the window. `from` is -1 while nothing is lifted.
 */
const lift = makeMutable({ list: '', from: -1, to: -1, step: 0, dy: 0, x: 0, y: 0, width: 0 });
const IDLE = { list: '', from: -1, to: -1, step: 0, dy: 0, x: 0, y: 0, width: 0 };

/** The lifted row's look, drawn over the list by the `DragGhost` of the same `scope`. */
const useLifted = create<{ node: ReactNode; scope: string | null }>(() => ({ node: null, scope: null }));

/** Held this long, the row is lifted: a move then drags it, and staying still opens its menu. */
const HOLD_MS = 300;

/** A held finger that moves this far drags; one that stays this still opens the menu. */
const DRAG_SLOP = 8;
/** After the hold, how long a still finger waits before the menu opens. */
const MENU_AFTER_MS = 250;
const SLIDE_MS = 160;

/** Where a row sits in the list it reorders in, and what dropping it elsewhere there does. */
export interface Reorder {
  /** The `DragGhost` that draws the row while it moves: Home's and the Duo sidebar's can both be mounted. */
  scope: string;
  /** `reorderList`: a drag moves rows only within it. */
  list: string;
  index: number;
  count: number;
  /** Resolves once the new order shows. */
  onMove: (to: number) => Promise<void>;
}

/**
 * Hold a Session's row and drag it: up or down within its list to reorder it (`reorder`; the row
 * lifts and the others slide out of the way), or onto a group tile to move it there (onto No
 * group: out of its own). Held still, it opens the row's menu (`onHold`) as a plain long press does; a swipe
 * that starts at once still pins or archives. `lifted` is how the row looks while it moves.
 */
export function DragToGroup({ name, enabled, onDrop, onHold, reorder, lifted, children }: {
  name: string;
  enabled: boolean;
  onDrop?: (groupId: string | null) => void;
  onHold?: () => void;
  reorder?: Reorder;
  lifted?: ReactNode;
  children: ReactNode;
}) {
  const row = useAnimatedRef<Animated.View>();
  // 'held' until the finger moves (a drag) or stays still long enough (the menu).
  const mode = useSharedValue<'idle' | 'held' | 'drag' | 'menu'>('idle');
  const from = useSharedValue({ x: 0, y: 0 });
  const list = reorder?.list ?? '';
  const index = reorder?.index ?? -1;
  const count = reorder?.count ?? 0;
  const held = () => {
    // A row with no menu stays held, so a slower start still drags.
    if (!onHold) return;
    setTimeout(() => {
      if (mode.value !== 'held') return;
      mode.value = 'menu';
      onHold?.();
    }, MENU_AFTER_MS);
  };
  const start = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (reorder && lifted) useLifted.setState({ node: lifted, scope: reorder.scope });
    // The tiles on screen say where they are now.
    if (onDrop) useGroupView.setState({ dragging: name, over: undefined, tiles: [] });
  };
  const move = (atX: number, atY: number) => {
    if (!onDrop) return;
    const over = tileAt(useGroupView.getState().tiles, atX, atY);
    if (over !== useGroupView.getState().over) useGroupView.getState().setOver(over);
  };
  const settle = () => {
    lift.value = IDLE;
    useLifted.setState({ node: null, scope: null });
  };
  const cancel = () => {
    useGroupView.setState({ dragging: null, over: undefined });
    settle();
  };
  const end = (atX: number, atY: number, to: number) => {
    const target = onDrop ? tileAt(useGroupView.getState().tiles, atX, atY) : undefined;
    useGroupView.setState({ dragging: null, over: undefined });
    if (target !== undefined) {
      settle();
      onDrop?.(target);
    } else if (reorder && to !== reorder.index) {
      // The others stay slid until the list shows the new order, so nothing jumps back first.
      void reorder.onMove(to).finally(settle);
    } else settle();
  };
  const pan = Gesture.Pan()
    .enabled(enabled)
    .activateAfterLongPress(HOLD_MS)
    .onStart(event => {
      mode.value = 'held';
      from.value = { x: event.absoluteX, y: event.absoluteY };
      scheduleOnRN(held);
    })
    .onUpdate(event => {
      if (mode.value === 'held' && Math.hypot(event.absoluteX - from.value.x, event.absoluteY - from.value.y) > DRAG_SLOP) {
        mode.value = 'drag';
        const box = index >= 0 ? measure(row) : null;
        if (box) lift.value = { list, from: index, to: index, step: box.height, dy: 0, x: box.pageX, y: box.pageY, width: box.width };
        scheduleOnRN(start);
      }
      if (mode.value !== 'drag') return;
      finger.value = { x: event.absoluteX, y: event.absoluteY, lifted: true };
      if (lift.value.from >= 0) {
        const dy = event.absoluteY - from.value.y;
        lift.value = { ...lift.value, dy, to: dropIndex(lift.value.from, dy, lift.value.step, count) };
      }
      scheduleOnRN(move, event.absoluteX, event.absoluteY);
    })
    .onEnd((event, success) => {
      if (mode.value !== 'drag') return;
      // A drag the system cancelled (a call, the app leaving) drops nothing.
      if (success) scheduleOnRN(end, event.absoluteX, event.absoluteY, lift.value.to);
      else scheduleOnRN(cancel);
    })
    .onFinalize(() => {
      mode.value = 'idle';
      finger.value = { ...finger.value, lifted: false };
    });
  // The lifted row leaves a gap; the others in its list slide into it.
  const place = useAnimatedStyle(() => {
    const lifting = lift.value.from >= 0 && lift.value.list === list;
    const slide = lifting ? slideBy(index, lift.value.from, lift.value.to, lift.value.step) : 0;
    return {
      opacity: lifting && index === lift.value.from ? 0 : 1,
      transform: [{ translateY: lifting ? withTiming(slide, { duration: SLIDE_MS }) : 0 }],
    };
  });
  return <GestureDetector gesture={pan}><Animated.View ref={row} style={place}>{children}</Animated.View></GestureDetector>;
}

/**
 * The dragged Session over the list and the tiles: the lifted row under the finger, or its name
 * over a group tile. Render once per `scope` (`Reorder.scope`), over the list and the tiles.
 */
export function DragGhost({ scope }: { scope: string }) {
  const theme = useTheme();
  const name = useGroupView(state => state.dragging);
  const over = useGroupView(state => state.over);
  const lifted = useLifted(state => (state.scope === scope ? state.node : null));
  const layer = useRef<View>(null);
  // Where this layer starts in the window: Home may sit in a column beside another screen. Read as each
  // drag starts, because the Duo's sidebar over the chat slides in from off screen after it is laid out.
  const [origin, setOrigin] = useState({ x: 0, y: 0 });
  const dragging = name !== null || lifted !== null;
  useLayoutEffect(() => {
    if (dragging) layer.current?.measureInWindow((x, y) => setOrigin({ x, y }));
  }, [dragging]);
  const label = useAnimatedStyle(() => ({
    opacity: finger.value.lifted ? 1 : 0,
    transform: [{ translateX: finger.value.x - 24 }, { translateY: finger.value.y - 56 }],
  }));
  const row = useAnimatedStyle(() => ({
    width: lift.value.width,
    transform: [{ translateX: lift.value.x }, { translateY: lift.value.y + lift.value.dy }, { scale: 1.02 }],
  }));
  const showRow = lifted !== null && over === undefined;
  return (
    <View ref={layer} pointerEvents="none" style={StyleSheet.absoluteFill}>
      {showRow ? (
        <Animated.View testID="session-lifted" style={[styles.row, { left: -origin.x, top: -origin.y, backgroundColor: theme.colors.surfaceRaised, borderRadius: theme.radius.md, shadowColor: theme.colors.shadow }, row]}>
          {lifted}
        </Animated.View>
      ) : name ? (
        <Animated.View style={[styles.ghost, { left: -origin.x, top: -origin.y, backgroundColor: theme.colors.surfaceRaised, borderColor: theme.colors.border, borderRadius: theme.radius.md }, label]}>
          <Text variant="callout" numberOfLines={1}>{name}</Text>
        </Animated.View>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({
  ghost: { position: 'absolute', left: 0, top: 0, maxWidth: 220, paddingHorizontal: 12, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth },
  row: { position: 'absolute', overflow: 'visible', shadowOpacity: 0.18, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 8 },
});
