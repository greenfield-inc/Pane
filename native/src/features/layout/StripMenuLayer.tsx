import { Fragment, useEffect, useRef, useState, type ComponentProps } from 'react';
import { AccessibilityInfo, Keyboard, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { placeStripMenu, STRIP_BUTTON, STRIP_MENU_ROW, STRIP_TRAILING, type StripSource } from './statusColumn';

/** One row of a screen's "…" menu: a symbol and a short title, one line. */
export interface StripMenuItem {
  id: string;
  title: string;
  ios: ComponentProps<typeof Icon>['ios'];
  android: ComponentProps<typeof Icon>['android'];
  onPress: () => void;
  /** For a row that turns something on and off: a tick at its end while it is on. */
  checked?: boolean;
  /** For a row that removes or clears something: drawn in the danger colour. */
  destructive?: boolean;
  /** Starts a new group of rows at this one, under this title; an empty title draws only the line between groups. */
  section?: string;
}

/** The card's width: the system menu's on the Duo. */
const CARD_WIDTH = 250;
/** How the card opens: a spring that overshoots a little, as the system's menu does. */
const OPEN = { duration: 380, dampingRatio: 0.72 } as const;
/** Closing is quicker than opening, and does not bounce. */
const CLOSE_MS = 160;
/** With Reduce Motion on the card only fades. */
const FADE_MS = 150;
/** The size the card grows from and shrinks to. */
const SMALL = 0.2;

/**
 * A strip menu's scrim and card, filling its parent (which fills the window): a tap on a row runs it
 * and closes, a tap outside closes. The card sits on the button that opened it (`source`) and opens
 * and closes as the system's pull-down menu does: it grows out of the button on a spring, dropping
 * from a button at the top and rising from one at the bottom, and shrinks back into it, a little
 * faster. A row's action runs at once, not after the card has gone. With Reduce Motion on the card
 * only fades. It takes the keyboard down as it opens: over a keyboard there is no room for it under
 * the status column. VoiceOver stays inside it, starts on its first row and closes it with the escape
 * gesture or the row after the last.
 */
export function StripMenuLayer({ onClose, items, source, testID }: {
  /** Called once the card has gone. */
  onClose: () => void;
  items: readonly StripMenuItem[];
  source: StripSource;
  testID?: string;
}) {
  const { colors } = useTheme();
  const window = useWindowDimensions();
  const still = useReducedMotion();
  const shown = useSharedValue(0);
  const first = useRef<View>(null);
  // The card is placed once it has been measured, and stays clear until then.
  const [height, setHeight] = useState<number | null>(null);
  const [closing, setClosing] = useState(false);
  const measured = height !== null;
  const place = placeStripMenu(window.height, source, height ?? 0);
  useEffect(() => {
    Keyboard.dismiss();
  }, []);
  useEffect(() => {
    if (!measured) return;
    shown.value = still ? withTiming(1, { duration: FADE_MS }) : withSpring(1, OPEN);
    // After the card is on screen, or VoiceOver has nothing to move to.
    const focus = setTimeout(() => {
      if (first.current) AccessibilityInfo.sendAccessibilityEvent(first.current, 'focus');
    }, 100);
    return () => clearTimeout(focus);
  }, [measured, shown, still]);
  const close = () => {
    if (closing) return;
    setClosing(true);
    shown.value = withTiming(0, { duration: still ? FADE_MS : CLOSE_MS, easing: Easing.in(Easing.quad) }, () => {
      scheduleOnRN(onClose);
    });
  };
  const grow = useAnimatedStyle(() => ({
    // The spring passes 1 before it settles: the card may, its opacity may not.
    opacity: Math.min(1, Math.max(0, shown.value * 1.6)),
    transform: [{ scale: still ? 1 : SMALL + (1 - SMALL) * shown.value }],
  }));
  return (
    <View style={styles.layer} pointerEvents={closing ? 'none' : 'auto'} accessibilityViewIsModal onAccessibilityEscape={close}>
      {/* VoiceOver closes with the escape gesture or the row at the card's end, so the scrim is for touch only. */}
      <Pressable testID={testID ? `${testID}-scrim` : undefined} accessible={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={close} />
      <Animated.View
        testID={testID}
        accessibilityRole="menu"
        onLayout={event => setHeight(event.nativeEvent.layout.height)}
        style={[
          styles.card,
          // The button's centre is the strip's axis: half a button in from the card's right edge.
          { top: place.top, maxHeight: place.maxHeight, transformOrigin: [CARD_WIDTH - STRIP_BUTTON / 2, place.originY, 0], backgroundColor: colors.surfaceRaised, borderColor: colors.glassEdge, shadowColor: colors.shadow },
          grow,
        ]}
      >
        {/* A handful of fixed rows, which scroll only when large text makes them taller than the window. */}
        <ScrollView alwaysBounceVertical={false} style={styles.rows} contentContainerStyle={styles.rowsContent}>
          {items.map((item, index) => {
            const ink = item.destructive ? colors.danger : colors.text;
            return (
              <Fragment key={item.id}>
                {item.section !== undefined && index > 0 ? <View style={[styles.rule, { backgroundColor: colors.border }]} /> : null}
                {item.section ? <Text variant="footnote" tone="muted" numberOfLines={1} accessibilityRole="header" style={styles.section}>{item.section}</Text> : null}
                <Pressable
                  ref={index === 0 ? first : undefined}
                  testID={testID ? `${testID}-${item.id}` : undefined}
                  accessibilityRole="menuitem"
                  accessibilityLabel={item.title}
                  accessibilityState={item.checked === undefined ? undefined : { checked: item.checked }}
                  onPress={() => {
                    if (closing) return;
                    item.onPress();
                    close();
                  }}
                  style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.surfacePressed : 'transparent' }]}
                >
                  <View style={styles.symbol}><Icon ios={item.ios} android={item.android} size={19} color={ink} /></View>
                  <Text variant="rowTitle" numberOfLines={1} style={[styles.title, { color: ink }]}>{item.title}</Text>
                  {item.checked ? <Icon ios="checkmark" android="check" size={15} color={colors.text} /> : null}
                </Pressable>
              </Fragment>
            );
          })}
          <Pressable
            testID={testID ? `${testID}-close` : undefined}
            accessibilityRole="button"
            accessibilityLabel="Close menu"
            onPress={close}
            style={styles.close}
          />
        </ScrollView>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Over the whole screen and its strip, so a tap outside the card closes the menu.
  layer: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 20 },
  // The system menu's measures on the Duo: 250pt wide, its edge on the strip's, 28pt corners.
  card: {
    position: 'absolute', right: STRIP_TRAILING, width: CARD_WIDTH, borderRadius: 28,
    borderWidth: StyleSheet.hairlineWidth * 2,
    elevation: 12, shadowOpacity: 0.28, shadowRadius: 24, shadowOffset: { width: 0, height: 8 },
  },
  // The rows are clipped to the card's corners; the card itself is not, or it would lose its shadow.
  rows: { borderRadius: 28 },
  rowsContent: { paddingVertical: 8 },
  // At least the system's 44pt, and taller with larger text.
  row: { minHeight: STRIP_MENU_ROW, flexDirection: 'row', alignItems: 'center', paddingVertical: 11, paddingLeft: 22, paddingRight: 18 },
  symbol: { width: 30, alignItems: 'flex-start' },
  title: { flex: 1 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 6 },
  section: { paddingLeft: 22, paddingRight: 18, paddingTop: 4, paddingBottom: 2 },
  // Found by VoiceOver after the last row; it takes no room and no touch of its own.
  close: { height: 1, marginTop: -1 },
});
