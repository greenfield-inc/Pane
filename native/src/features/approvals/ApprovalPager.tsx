import * as Haptics from 'expo-haptics';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useWideLayout } from '@/features/layout/wideLayout';
import { useKeyboardVisible } from '@/features/layout/useKeyboardVisible';
import { useTheme } from '@/theme';
import { Button, Icon, Text } from '@/ui';

import { DeckStepTouch, type ApprovalDeckHandle } from './ApprovalDeck';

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
 * Back (D-38). Hidden while the keyboard is up; in a wide window the three gather at the right.
 */
export function ApprovalPagerBar({ pager, onPrevious, onNext, held, onOpenList, deck }: ApprovalPagerBarProps) {
  const theme = useTheme();
  const { colors } = theme;
  const wide = useWideLayout(state => state.wide);
  const keyboardVisible = useKeyboardVisible();
  if (keyboardVisible) return null;

  const touch = (dir: 1 | -1, enabled: boolean, button: ReactNode) => (deck ? <DeckStepTouch deck={deck} dir={dir} enabled={enabled}>{button}</DeckStepTouch> : button);
  const previous = touch(-1, onPrevious !== undefined,
    <Button
      testID="approval-previous"
      title="Previous"
      accessibilityLabel="Previous approval"
      variant="secondary"
      disabled={!onPrevious}
      icon={<Icon ios="chevron.left" android="chevron_left" size={16} color={colors.text} />}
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
      trailingIcon={<Icon ios="chevron.right" android="chevron_right" size={16} color={held && onNext ? colors.onAccent : colors.text} />}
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
      style={({ pressed }) => [styles.count, { borderRadius: theme.radius.md, borderColor: colors.border, backgroundColor: pressed ? colors.surfacePressed : colors.surface }]}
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

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth },
  barWide: { justifyContent: 'flex-end' },
  // Equal halves whatever their labels measure, also on the first layout after a turn.
  button: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
  wideButton: { width: 132 },
  count: { minWidth: 100, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 8, borderWidth: 1, overflow: 'hidden' },
  countLines: { alignItems: 'center', flexShrink: 1 },
  countText: { fontWeight: '600', fontVariant: ['tabular-nums'] },
});
