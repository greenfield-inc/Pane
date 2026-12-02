import * as Haptics from 'expo-haptics';
import { useEffect, useRef, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useWideLayout } from '@/features/layout/wideLayout';
import { useKeyboardVisible } from '@/features/layout/useKeyboardVisible';
import { useTheme } from '@/theme';
import { Button, Icon, Text } from '@/ui';

import { flickAllowed, flickOutcome, type ApprovalNeighbours } from './approvals';
import { APPROVAL_MOTION, RollingCount } from './ApprovalSwitch';

/** The screen's left edge belongs to Back (Android's edge strip, the iPhone's edge swipe): a flick starts inside it. */
const BACK_EDGE = 20;
/** How far a card comes in from when the screen steps to it. */
const ENTER_OFFSET = 0.3;

export interface ApprovalPagerBarProps {
  /** "3 of 36", the list's name under it, and what a screen reader says. */
  pager: { count: string; list: string; spoken: string };
  onPrevious?: () => void;
  onNext?: () => void;
  /** An answer is held for Undo: Next turns primary, since it is where the thumb goes next. */
  held: boolean;
  /** Tapping the count leaves Approvals, for the list it was opened from. */
  onOpenList: () => void;
  /** PROTOTYPE (Lift): the side the count rolls in from, 1 below (Next), -1 above. */
  roll?: 1 | -1;
}

/**
 * Previous, the count and Next under the approval (D-36): within a thumb's reach, and nothing at
 * the top flips cards. Both stop at the ends. The count is a button that leaves Approvals, like
 * Back (D-38). Hidden while the keyboard is up; in a wide window the three gather at the right.
 */
export function ApprovalPagerBar({ pager, onPrevious, onNext, held, onOpenList, roll = 1 }: ApprovalPagerBarProps) {
  const theme = useTheme();
  const { colors } = theme;
  const wide = useWideLayout(state => state.wide);
  const keyboardVisible = useKeyboardVisible();
  if (keyboardVisible) return null;

  const previous = (
    <Button
      testID="approval-previous"
      title="Previous"
      accessibilityLabel="Previous approval"
      variant="secondary"
      disabled={!onPrevious}
      icon={<Icon ios="chevron.left" android="chevron_left" size={16} color={colors.text} />}
      onPress={() => onPrevious?.()}
    />
  );
  const next = (
    <Button
      testID="approval-next"
      title="Next"
      accessibilityLabel="Next approval"
      variant={held && onNext ? 'primary' : 'secondary'}
      disabled={!onNext}
      trailingIcon={<Icon ios="chevron.right" android="chevron_right" size={16} color={held && onNext ? colors.onAccent : colors.text} />}
      onPress={() => onNext?.()}
    />
  );
  const count = (
    <Pressable
      testID="approval-position"
      accessibilityRole="button"
      accessibilityLabel={pager.spoken}
      hitSlop={4}
      onPress={() => {
        void Haptics.selectionAsync();
        onOpenList();
      }}
      android_ripple={{ color: colors.surfacePressed, borderless: false }}
      // Drawn as a button (D-38's option 3): outlined, with a list glyph, so it reads as tappable.
      style={({ pressed }) => [styles.count, { borderRadius: theme.radius.md, borderColor: colors.border, backgroundColor: pressed ? colors.surfacePressed : colors.surface }]}
    >
      <Icon ios="list.bullet" android="list" size={15} color={colors.textSecondary} />
      <View style={styles.countLines}>
        {APPROVAL_MOTION === 3
          ? <RollingCount text={pager.count} dir={roll}><Text variant="callout" numberOfLines={1} style={styles.countText}>{pager.count}</Text></RollingCount>
          : <Text variant="callout" numberOfLines={1} style={styles.countText}>{pager.count}</Text>}
        <Text variant="footnote" tone="muted" numberOfLines={1}>{pager.list}</Text>
      </View>
    </Pressable>
  );

  return (
    <View
      testID="approval-pager"
      style={[styles.bar, wide && styles.barWide, { backgroundColor: colors.surface, borderTopColor: colors.border }]}
    >
      {wide ? (
        <>
          {count}
          <View style={styles.wideButton}>{previous}</View>
          <View style={styles.wideButton}>{next}</View>
        </>
      ) : (
        <>
          <View style={styles.button}>{previous}</View>
          {count}
          <View style={styles.button}>{next}</View>
        </>
      )}
    </View>
  );
}

/**
 * The approval card, flipped by a sideways flick: left for the next card, right for the one
 * before. The card follows the finger; past the first or last card it drags stiffly and springs
 * back with a firmer bump. Up-and-down drags still scroll the card. A card the screen steps to
 * (a flick, the bar, or an answered card leaving) slides in from the side it came from. While the
 * keyboard is up the card stays put, as the bar hides: a sideways drag there is the reply box's
 * caret, not a flip.
 */
export function FlickCard({ cardId, enterFrom, neighbours, onFlip, children }: {
  cardId: string;
  /** The side the card showing came in from: 1 the right (a later card), -1 the left. */
  enterFrom: 1 | -1;
  neighbours: ApprovalNeighbours;
  onFlip: (to: 'next' | 'previous') => void;
  children: ReactNode;
}) {
  const width = useSharedValue(0);
  const x = useSharedValue(0);
  const keyboardVisible = useKeyboardVisible();
  const shown = useRef(cardId);
  useEffect(() => {
    if (shown.current === cardId) return;
    shown.current = cardId;
    x.value = enterFrom * width.value * ENTER_OFFSET;
    x.value = withTiming(0, { duration: 180 });
  }, [cardId, enterFrom, width, x]);

  const landed = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  const refused = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
  const { previous, next } = neighbours;
  const flick = Gesture.Pan()
    .enabled(flickAllowed({ keyboardVisible }))
    // Mostly sideways: a drag that goes up or down first is the card's scroll.
    .activeOffsetX([-16, 16])
    .failOffsetY([-12, 12])
    .hitSlop({ left: -BACK_EDGE })
    .onUpdate(event => {
      const open = event.translationX < 0 ? next !== null : previous !== null;
      x.value = open ? event.translationX : event.translationX / 4;
    })
    .onEnd(event => {
      const outcome = flickOutcome({ dx: event.translationX, vx: event.velocityX, width: width.value }, { previous, next });
      if (outcome === 'next' || outcome === 'previous') {
        x.value = withTiming((outcome === 'next' ? -1 : 1) * width.value, { duration: 140 });
        scheduleOnRN(landed);
        scheduleOnRN(onFlip, outcome);
        return;
      }
      if (outcome === 'refused') scheduleOnRN(refused);
      x.value = withSpring(0, { damping: 22, stiffness: 260 });
    })
    .onFinalize((_event, success) => {
      // A drag the system took over (the back swipe) leaves the card where it was.
      if (!success) x.value = withSpring(0, { damping: 22, stiffness: 260 });
    });

  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return (
    <GestureDetector gesture={flick}>
      <Animated.View
        testID="approval-flick"
        onLayout={({ nativeEvent: { layout } }) => { width.value = layout.width; }}
        style={[styles.fill, style]}
      >
        {children}
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth },
  barWide: { justifyContent: 'flex-end' },
  // Equal halves whatever their labels measure, also on the first layout after a turn.
  button: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
  wideButton: { width: 132 },
  count: { minWidth: 100, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 8, borderWidth: 1, overflow: 'hidden' },
  countLines: { alignItems: 'center', flexShrink: 1 },
  countText: { fontWeight: '600', fontVariant: ['tabular-nums'] },
});
