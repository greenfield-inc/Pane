import * as Haptics from 'expo-haptics';
import { use, useRef, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type AccessibilityActionEvent } from 'react-native';
import ReanimatedSwipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useReadOnlyHost } from '@/daemon';
import { useTheme, type ThemeColors } from '@/theme';
import { RowShape, showActionMenu, Text } from '@/ui';

import { fullSwipe, rowMenu, type SwipeRowActions } from './rowGestures';
import { RowTouch } from './RowTouch';

/** The row moves half as far as the finger, and an eighth of that past its actions. */
const FRICTION = 2;
const OVERSHOOT_FRICTION = 8;
const ACTION_WIDTH = 84;

/**
 * A home-list row of the machine the phone is on (it stays put when the phone only watches it) that swipes right to pin or unpin, and left to pause or resume and archive. Pin and
 * pause are optional. A short swipe reveals the actions; a swipe across most of the row acts when
 * the finger lifts: Pin on the right swipe, Archive (the outermost) on the left one, with a tick
 * as it arms and the other actions dimmed.
 * The swipe actions' testIDs are `<testIDPrefix>-swipe-pin-<id>`, `<testIDPrefix>-swipe-pause-<id>`
 * and `<testIDPrefix>-swipe-archive-<id>`.
 */
export function SwipeRow({ testIDPrefix, id, pinned, onTogglePinned, onArchive, pause, children }: SwipeRowActions & {
  testIDPrefix: string;
  id: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  // In a grouped list the row touches its neighbours and takes the group's corners; alone, it's a
  // rounded row with a gap below.
  const corners = use(RowShape);
  const readOnly = useReadOnlyHost();
  const swipeable = useRef<SwipeableMethods>(null);
  const rowWidth = useSharedValue(0);
  // Which action a release would run now, on the UI thread for the actions' look and here for the release.
  const armed = useSharedValue<'start' | 'end' | null>(null);
  const armedNow = useRef<'start' | 'end' | null>(null);
  const noteArmed = (next: 'start' | 'end' | null) => {
    armedNow.current = next;
    if (next) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  };
  return (
    <RowTouch style={corners ? [styles.clip, corners] : [styles.clip, styles.apart, { borderRadius: theme.radius.md }]} onLayout={({ nativeEvent: { layout } }) => { rowWidth.value = layout.width; }}>
      <ReanimatedSwipeable
        enabled={!readOnly}
        friction={FRICTION}
        // The screen's left edge belongs to swipe-back on pushed screens. RowTouch keeps a drag there from opening the row.
        hitSlop={{ left: -24 }}
        overshootFriction={OVERSHOOT_FRICTION}
        leftThreshold={48}
        rightThreshold={48}
        renderLeftActions={onTogglePinned ? (_progress, translation, swipe) => (
          <View style={styles.actions}>
            <FullSwipeWatch translation={translation} actionsWidth={ACTION_WIDTH} rowWidth={rowWidth} armed={armed} onChange={noteArmed} />
            <SwipeAction
              testID={`${testIDPrefix}-swipe-pin-${id}`}
              label={pinned ? 'Unpin' : 'Pin'}
              color="accent"
              onPress={() => { swipe.close(); onTogglePinned(); }}
            />
          </View>
        ) : undefined}
        renderRightActions={(_progress, translation, swipe) => (
          <View style={styles.actions}>
            <FullSwipeWatch translation={translation} actionsWidth={pause ? ACTION_WIDTH * 2 : ACTION_WIDTH} rowWidth={rowWidth} armed={armed} onChange={noteArmed} />
            {pause ? (
              <SwipeAction
                testID={`${testIDPrefix}-swipe-pause-${id}`}
                label={pause.paused ? 'Resume' : 'Pause'}
                color="surfacePressed"
                tone="primary"
                dimWhen={armed}
                onPress={() => { swipe.close(); pause.onToggle(); }}
              />
            ) : null}
            {/* Archive stays outermost. */}
            <SwipeAction
              testID={`${testIDPrefix}-swipe-archive-${id}`}
              label="Archive"
              color="danger"
              onPress={() => { swipe.close(); onArchive(); }}
            />
          </View>
        )}
        onSwipeableWillOpen={() => {
          // Lifted past the full-swipe point: the row closes and the action runs, as if its button was tapped.
          const act = armedNow.current;
          if (!act) {
            void Haptics.selectionAsync();
            return;
          }
          armedNow.current = null;
          swipeable.current?.close();
          if (act === 'start') onTogglePinned?.();
          else onArchive();
        }}
        ref={swipeable}
      >
        {children}
      </ReanimatedSwipeable>
    </RowTouch>
  );
}

/** Watches the row's travel on the UI thread and reports when a full swipe arms or disarms. */
function FullSwipeWatch({ translation, actionsWidth, rowWidth, armed, onChange }: {
  translation: SharedValue<number>;
  actionsWidth: number;
  rowWidth: SharedValue<number>;
  armed: SharedValue<'start' | 'end' | null>;
  onChange: (armed: 'start' | 'end' | null) => void;
}) {
  useAnimatedReaction(
    () => fullSwipe({ translation: translation.value, actionsWidth, rowWidth: rowWidth.value, friction: FRICTION, overshootFriction: OVERSHOOT_FRICTION }),
    (next, previous) => {
      if (next === previous) return;
      armed.value = next;
      scheduleOnRN(onChange, next);
    },
  );
  return null;
}

/** Pin/Unpin and Pause/Resume when the row has them, and Archive, as screen reader actions, for the row's focusable Pressable; none for a row that doesn't swipe. */
export function useSwipeRowAccessibility(actions: SwipeRowActions | undefined) {
  const readOnly = useReadOnlyHost();
  if (!actions || readOnly) return {};
  const { pinned, onTogglePinned, onArchive, pause } = actions;
  return {
    accessibilityActions: [
      ...(onTogglePinned ? [{ name: 'pin', label: pinned ? 'Unpin' : 'Pin' }] : []),
      ...(pause ? [{ name: 'pause', label: pause.paused ? 'Resume' : 'Pause' }] : []),
      { name: 'archive', label: 'Archive' },
    ],
    onAccessibilityAction: (event: AccessibilityActionEvent) => {
      if (event.nativeEvent.actionName === 'pin') onTogglePinned?.();
      else if (event.nativeEvent.actionName === 'pause') pause?.onToggle();
      else if (event.nativeEvent.actionName === 'archive') onArchive();
    },
  };
}

/**
 * A long press on a row that swipes opens a menu of the same actions under Open, for the row's
 * Pressable. Nothing for a row that doesn't swipe, or on a machine the phone only watches.
 */
export function useRowMenu(title: string, onOpen: () => void, actions: SwipeRowActions | undefined): { onLongPress?: () => void; accessibilityHint?: string } {
  const readOnly = useReadOnlyHost();
  const menu = readOnly ? null : rowMenu(title, onOpen, actions);
  if (!menu) return {};
  return {
    accessibilityHint: 'Long press for more options',
    onLongPress: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      showActionMenu(menu);
    },
  };
}

function SwipeAction({ label, color, tone = 'onAccent', dimWhen, onPress, testID }: {
  label: string;
  color: keyof ThemeColors;
  tone?: 'onAccent' | 'primary';
  /** Dims while a full swipe is armed for another action, so it is plain which one a release runs. */
  dimWhen?: SharedValue<'start' | 'end' | null>;
  onPress: () => void;
  testID: string;
}) {
  const theme = useTheme();
  const dim = useAnimatedStyle(() => ({ opacity: withTiming(dimWhen?.value ? 0.35 : 1, { duration: 120 }) }));
  return (
    <Animated.View style={[styles.swipeAction, { backgroundColor: theme.colors[color] }, dim]}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
        android_ripple={{ color: theme.colors.scrim }}
        style={({ pressed }) => [styles.press, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Text variant="caption" tone={tone}>{label}</Text>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  // space-y-1 between rows outside a group.
  apart: { marginBottom: 4 },
  actions: { flexDirection: 'row' },
  swipeAction: { width: ACTION_WIDTH },
  press: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
