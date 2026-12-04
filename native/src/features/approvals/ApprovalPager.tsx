import * as Haptics from 'expo-haptics';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { useWideLayout } from '@/features/layout/wideLayout';
import { useKeyboardVisible } from '@/features/layout/useKeyboardVisible';
import { useTheme } from '@/theme';
import { Button, Icon, Text, useGlass } from '@/ui';

import { DeckStepTouch, type ApprovalDeckHandle } from './ApprovalDeck';
import { pagerShowsLabels } from './pagerLayout';

export interface ApprovalPagerBarProps {
  /** "3 of 36", the list's name under it, and what a screen reader says. */
  pager: { count: string; list: string; spoken: string };
  onPrevious?: () => void;
  onNext?: () => void;
  /** An answer is held for Undo: Next turns primary, since it is where the thumb goes next. */
  held: boolean;
  /** Tapping the count leaves Approvals, for the list it was opened from. */
  onOpenList: () => void;
  /** Set: Previous and Next move the card on the frame the finger lands (ApprovalDeck). */
  deck?: ApprovalDeckHandle;
}

/**
 * Previous, the count and Next under the approval (D-36): within a thumb's reach, and nothing at
 * the top flips cards. Both stop at the ends. The count is a button that leaves Approvals, like
 * Back (D-38). Hidden while the keyboard is up. It floats over the card as a glass island
 * (`PAGER_ISLAND_SPACE` is the room the card leaves under its end). On a phone Previous and Next are arrows alone, two
 * equal boxes either side of the count; in a wide window with room for the words they are spelled
 * out and the three gather at the right (`pagerShowsLabels`).
 */
export function ApprovalPagerBar({ pager, onPrevious, onNext, held, onOpenList, deck }: ApprovalPagerBarProps) {
  const theme = useTheme();
  const { colors } = theme;
  const wide = useWideLayout(state => state.wide);
  const keyboardVisible = useKeyboardVisible();
  const glass = useGlass();
  const { fontScale } = useWindowDimensions();
  const [barWidth, setBarWidth] = useState<number | null>(null);
  if (keyboardVisible) return null;

  const labels = pagerShowsLabels({ wide, barWidth, textScale: theme.uiScale * fontScale });
  const arrowSize = labels ? 16 : 20;
  const touch = (dir: 1 | -1, enabled: boolean, button: ReactNode) => (deck ? <DeckStepTouch deck={deck} dir={dir} enabled={enabled}>{button}</DeckStepTouch> : button);
  const previous = touch(-1, onPrevious !== undefined,
    <Button
      testID="approval-previous"
      title="Previous"
      accessibilityLabel="Previous approval"
      variant="secondary"
      disabled={!onPrevious}
      iconOnly={!labels}
      icon={<Icon ios="chevron.left" android="chevron_left" size={arrowSize} color={colors.text} />}
      onPress={() => onPrevious?.()}
    />,
  );
  const next = touch(1, onNext !== undefined,
    <Button
      testID="approval-next"
      title="Next"
      accessibilityLabel="Next approval"
      variant={held && onNext ? 'primary' : 'secondary'}
      disabled={!onNext}
      iconOnly={!labels}
      trailingIcon={<Icon ios="chevron.right" android="chevron_right" size={arrowSize} color={held && onNext ? colors.onAccent : colors.text} />}
      onPress={() => onNext?.()}
    />,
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
      style={({ pressed }) => [styles.count, !labels && styles.countCompact, { borderRadius: theme.radius.md, borderColor: colors.border, backgroundColor: pressed ? colors.surfacePressed : colors.surface }]}
    >
      <Icon ios="list.bullet" android="list" size={15} color={colors.textSecondary} />
      <View style={styles.countLines}>
        <Text variant="callout" numberOfLines={1} style={styles.countText}>{pager.count}</Text>
        <Text variant="footnote" tone="muted" numberOfLines={1}>{pager.list}</Text>
      </View>
    </Pressable>
  );

  return (
    <View
      testID="approval-pager"
      onLayout={({ nativeEvent: { layout } }) => setBarWidth(layout.width)}
      // The glass island (Layers, muted): it floats over the card, which scrolls on under it.
      style={[styles.bar, labels ? styles.barLabels : styles.barArrows, glass.style, { borderRadius: theme.radius.hero }]}
    >
      {labels ? (
        <>
          {count}
          <View style={styles.labelButton}>{previous}</View>
          <View style={styles.labelButton}>{next}</View>
        </>
      ) : (
        <>
          <View style={styles.arrowButton}>{previous}</View>
          {count}
          <View style={styles.arrowButton}>{next}</View>
        </>
      )}
    </View>
  );
}

/** How much of the card's end the island covers: the card pads its end by this. */
export const PAGER_ISLAND_SPACE = 76;

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, paddingVertical: 6, marginHorizontal: 12, marginBottom: 8 },
  barLabels: { justifyContent: 'flex-end' },
  barArrows: { justifyContent: 'center' },
  // Wider for larger text, never narrower: a label keeps its one line.
  labelButton: { minWidth: 132, flexShrink: 0 },
  // A fixed width, not a share of the bar: nothing the count or a fold does can make one arrow narrower than the other.
  arrowButton: { width: 64, flexShrink: 0 },
  count: { minWidth: 100, flexShrink: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 8, borderWidth: 1, overflow: 'hidden' },
  // Between the arrows the count takes the room that is left, up to a width that still reads as one control on a phone on its side.
  countCompact: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, maxWidth: 280 },
  countLines: { alignItems: 'center', flexShrink: 1 },
  countText: { fontWeight: '600', fontVariant: ['tabular-nums'] },
});
