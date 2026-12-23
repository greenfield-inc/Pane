import { router } from 'expo-router';
import { use, useEffect, useState } from 'react';
import { AppState, Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Focusable } from '@/features/controller/Focusable';
import { InColumn, useOpenFromHome } from '@/features/layout/wideLayout';
import { useChosenGroup } from '@/features/sessionGroups/hooks';
import { useTheme } from '@/theme';
import { Icon, Text, useGlass, useKeyboardHeight } from '@/ui';

import { SearchField } from './SearchField';

const CONTROL = 44;
const PADDING_TOP = 10;
/** The count stops growing here, so the bar keeps one height. */
const MAX_TEXT_SCALE = 1.3;

/** How much of the list's end the bar covers: the list pads its end by this. */
export function bottomBarHeight(insetBottom: number): number {
  return PADDING_TOP + CONTROL + Math.max(insetBottom, 12);
}

/**
 * Home's bottom bar, in thumb reach: Approvals with what waits on you, Search Sessions, and New
 * Session (none when no machine takes one, `canCreate`). It floats over the list's end and rides
 * up with the keyboard frame by frame. Docked beside an open screen, it rises only for its own
 * keyboard, not one the screen beside it opens.
 */
export function HomeBottomBar({ query, onQuery, waiting, canCreate, searchable }: {
  query: string;
  onQuery: (query: string) => void;
  waiting: number;
  canCreate: boolean;
  /** There are Sessions to search, or they are still loading. */
  searchable: boolean;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  const glass = useGlass();
  const returns = useReturnsToForeground();
  const inColumn = use(InColumn);
  const open = useOpenFromHome();
  const [typing, setTyping] = useState(false);
  const follows = !inColumn || typing;
  // The keyboard closes while the app is in the background, and that last update never reaches the
  // screen; reading it again on each return puts the bar back on the bottom edge. Listing deps
  // replaces Reanimated's own, so the inset is listed too (a rotation changes it).
  const lift = useAnimatedStyle(() => ({ transform: [{ translateY: follows ? -Math.max(0, keyboardHeight.value - insets.bottom) : 0 }] }), [returns, insets.bottom, follows]);
  const openApprovals = () => open({ pathname: '/approvals', params: {} });
  const groupId = useChosenGroup()?.id;
  const newSession = () => router.push({ pathname: '/new', params: { kind: 'session', groupId } });
  const ink = waiting > 0 ? colors.warning : colors.textSecondary;
  return (
    <Animated.View testID="home-bottom-bar" style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 12) }, lift]}>
      <Focusable onActivate={openApprovals}>
        <Pressable
          testID="home-approvals"
          accessibilityRole="button"
          accessibilityLabel={waiting > 0 ? `Approvals, ${waiting} waiting` : 'Approvals, nothing waiting'}
          onPress={openApprovals}
          style={({ pressed }) => [styles.approvals, glass.style, { opacity: pressed ? 0.7 : 1 }]}
        >
          <Icon ios="tray" android="inbox" size={19} color={ink} />
          {waiting > 0 ? (
            <View style={[styles.badge, { backgroundColor: colors.warning }]}>
              <Text variant="caption" maxScale={MAX_TEXT_SCALE} style={[styles.count, { color: colors.onWarning }]}>{waiting > 99 ? '99+' : String(waiting)}</Text>
            </View>
          ) : null}
        </Pressable>
      </Focusable>
      {searchable ? <SearchField query={query} onQuery={onQuery} label="Search Sessions" testID="sessions-search" takesRequests inBar onTyping={setTyping} /> : <View style={styles.fill} />}
      {canCreate ? (
        <Focusable onActivate={newSession}>
          <Pressable
            testID="home-new"
            accessibilityRole="button"
            accessibilityLabel="New Session"
            onPress={newSession}
            style={({ pressed }) => [styles.new, { backgroundColor: colors.accent, opacity: pressed ? 0.85 : 1 }]}
          >
            <Icon ios="plus" android="add" size={22} color={colors.onAccent} />
          </Pressable>
        </Focusable>
      ) : null}
    </Animated.View>
  );
}

/** Counts returns from the background. */
function useReturnsToForeground(): number {
  const [returns, setReturns] = useState(0);
  useEffect(() => {
    let backgrounded = false;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') backgrounded = true;
      else if (state === 'active' && backgrounded) {
        backgrounded = false;
        setReturns(count => count + 1);
      }
    });
    return () => subscription.remove();
  }, []);
  return returns;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: PADDING_TOP },
  approvals: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minWidth: CONTROL, height: CONTROL, borderRadius: CONTROL / 2, paddingHorizontal: 12 },
  badge: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  count: { fontWeight: '700' },
  new: { width: CONTROL, height: CONTROL, borderRadius: CONTROL / 2, alignItems: 'center', justifyContent: 'center' },
});
