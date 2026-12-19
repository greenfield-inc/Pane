import * as Haptics from 'expo-haptics';
import { useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { makeMutable, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useTheme } from '@/theme';
import { Text } from '@/ui';

import { useGroupView } from './hooks';
import { tileAt } from './sessionGroups';

/** The finger, in window coordinates, while a Session is dragged; one drag at a time. */
const finger = makeMutable({ x: 0, y: 0, lifted: false });

/** Held this long, the row is lifted: a move then drags it, and staying still opens its menu. */
const HOLD_MS = 300;

/** A held finger that moves this far drags; one that stays this still opens the menu. */
const DRAG_SLOP = 8;
/** After the hold, how long a still finger waits before the menu opens. */
const MENU_AFTER_MS = 250;

/**
 * Hold a Session's row and drag it onto a group tile to move it there (onto All: out of its group).
 * The row lifts as a label under the finger. Held still, it opens the row's menu (`onHold`) as a
 * plain long press does; a swipe that starts at once still pins or archives.
 */
export function DragToGroup({ name, enabled, onDrop, onHold, children }: {
  name: string;
  enabled: boolean;
  onDrop: (groupId: string | null) => void;
  onHold?: () => void;
  children: ReactNode;
}) {
  // 'held' until the finger moves (a drag) or stays still long enough (the menu).
  const mode = useSharedValue<'idle' | 'held' | 'drag' | 'menu'>('idle');
  const from = useSharedValue({ x: 0, y: 0 });
  const held = () => {
    setTimeout(() => {
      if (mode.value !== 'held') return;
      mode.value = 'menu';
      onHold?.();
    }, MENU_AFTER_MS);
  };
  const start = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    // The tiles on screen say where they are now.
    useGroupView.setState({ dragging: name, over: undefined, tiles: [] });
  };
  const move = (atX: number, atY: number) => {
    const over = tileAt(useGroupView.getState().tiles, atX, atY);
    if (over !== useGroupView.getState().over) useGroupView.getState().setOver(over);
  };
  const end = (atX: number, atY: number) => {
    const target = tileAt(useGroupView.getState().tiles, atX, atY);
    useGroupView.setState({ dragging: null, over: undefined });
    if (target !== undefined) onDrop(target);
  };
  const settle = () => useGroupView.setState({ dragging: null, over: undefined });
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
        scheduleOnRN(start);
      }
      if (mode.value !== 'drag') return;
      finger.value = { x: event.absoluteX, y: event.absoluteY, lifted: true };
      scheduleOnRN(move, event.absoluteX, event.absoluteY);
    })
    .onEnd(event => {
      if (mode.value === 'drag') scheduleOnRN(end, event.absoluteX, event.absoluteY);
    })
    .onFinalize(() => {
      mode.value = 'idle';
      finger.value = { ...finger.value, lifted: false };
      scheduleOnRN(settle);
    });
  return <GestureDetector gesture={pan}><View>{children}</View></GestureDetector>;
}

/** The dragged Session's name under the finger. Render once, over the list and the tiles. */
export function DragGhost() {
  const theme = useTheme();
  const name = useGroupView(state => state.dragging);
  const layer = useRef<View>(null);
  // Where this layer starts in the window: Home may sit in a column beside another screen.
  const [origin, setOrigin] = useState({ x: 0, y: 0 });
  const ghost = useAnimatedStyle(() => ({
    opacity: finger.value.lifted ? 1 : 0,
    transform: [{ translateX: finger.value.x - 24 }, { translateY: finger.value.y - 56 }],
  }));
  return (
    <View ref={layer} pointerEvents="none" style={StyleSheet.absoluteFill} onLayout={() => layer.current?.measureInWindow((x, y) => setOrigin({ x, y }))}>
      {name ? (
        <Animated.View style={[styles.ghost, { left: -origin.x, top: -origin.y, backgroundColor: theme.colors.surfaceRaised, borderColor: theme.colors.border, borderRadius: theme.radius.md }, ghost]}>
          <Text variant="callout" numberOfLines={1}>{name}</Text>
        </Animated.View>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({
  ghost: { position: 'absolute', left: 0, top: 0, maxWidth: 220, paddingHorizontal: 12, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth },
});
