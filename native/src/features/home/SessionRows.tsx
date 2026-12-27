import { useEffect } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { cancelAnimation, Easing, makeMutable, useAnimatedStyle, useReducedMotion, withRepeat, withTiming } from 'react-native-reanimated';

import type { SessionGroup } from '@shared/types/sessionGroups';

import { Focusable } from '@/features/controller/Focusable';
import { initials } from '@/features/layout/railRecent';
import type { Machine } from '@/features/machines/machines';
import { RowTouch } from '@/features/panes/RowTouch';
import { SwipeRow, useRowMenu, useSwipeRowAccessibility } from '@/features/panes/SwipeRow';
import type { SwipeRowActions } from '@/features/panes/rowGestures';
import { GroupIcon } from '@/features/sessionGroups/GroupIcon';
import { DragToGroup, type Reorder } from '@/features/sessionGroups/DragToGroup';
import { SessionClock } from '@/features/sessionGroups/SnoozeParts';
import { useTheme, withAlpha } from '@/theme';
import { Icon, RowShape, Skeleton, Text } from '@/ui';
import { groupCorners } from '@/ui/groupShape';

import { rowPreview, rowSpoken, rowTime, type SessionRow } from './homeSessions';

const AVATAR = 50;
/** How strongly the avatar is washed in its machine's colour. */
const AVATAR_WASH = { light: 0.12, dark: 0.15 } as const;
/** The row's side padding plus the avatar and its gap: where the text, and the line under it, start. */
const TEXT_LEFT = 16 + AVATAR + 12;

/** A row of a list with no cards: a swipe row clips to it without rounding or a gap. */
const SQUARE = groupCorners(1, 3, 0);

const TURN_MS = 1_000;
// Shared by every ring, so they turn together. Runs while any is mounted.
const turn = makeMutable(0);
let turning = 0;

/** The ring that says a Session works: on its avatar here, and in its own header. It holds still under Reduce Motion. */
export function WorkingRing({ size }: { size: number }) {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  useEffect(() => {
    if (reduceMotion) return undefined;
    turning += 1;
    if (turning === 1) {
      turn.value = 0;
      turn.value = withRepeat(withTiming(1, { duration: TURN_MS, easing: Easing.linear }), -1);
    }
    return () => {
      turning -= 1;
      if (turning === 0) cancelAnimation(turn);
    };
  }, [reduceMotion]);
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 360}deg` }] }));
  return (
    <Animated.View style={[styles.ring, { width: size, height: size, borderRadius: size / 2, borderColor: withAlpha(theme.colors.accentText, 0.2), borderTopColor: theme.colors.accentText }, spin]} />
  );
}

/**
 * A Session on Home: its initials in its machine's colour, its name, when it last said something,
 * two lines of what, and how much waits on you in it. The count is a button of its own where
 * `onOpenWaiting` is given: the Session on its newest approval.
 */
export function SessionRowView({ row, machine, now, named, onOpen, onOpenWaiting, swipe, group, onDropOnGroup, reorder }: {
  row: SessionRow;
  machine: Pick<Machine, 'name' | 'slot'> | undefined;
  now: number;
  /** On All machines: a screen reader also hears the machine's name. */
  named: boolean;
  onOpen: () => void;
  onOpenWaiting?: () => void;
  /** Pin, pause and archive, on the machine the phone is on. */
  swipe?: SwipeRowActions;
  /** Its group, whose icon stands before its time where the list mixes groups. */
  group?: SessionGroup;
  /** Given while there are Session Groups: hold and drag the row onto a tile to move it there. */
  onDropOnGroup?: (groupId: string | null) => void;
  /** Given on the machine the phone is on: hold and drag the row up or down its list to reorder it. */
  reorder?: Reorder;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const { fontScale } = useWindowDimensions();
  const name = row.session.name || 'Untitled';
  const tint = theme.machine[(machine?.slot ?? 0) % theme.machine.length];
  const { state, text } = rowPreview(row, now);
  const accessibility = useSwipeRowAccessibility(swipe);
  const menu = useRowMenu(name, onOpen, swipe);
  const count = row.waiting > 0 ? (
    <View style={[styles.count, { backgroundColor: colors.warning }]}>
      <Text variant="caption" maxScale={1.3} style={[styles.countText, { color: colors.onWarning }]}>{row.waiting > 99 ? '99+' : String(row.waiting)}</Text>
    </View>
  ) : null;
  const content = (
    <Pressable
      testID={`session-row-${row.key}`}
      accessibilityRole="button"
      accessibilityLabel={[rowSpoken(row, named ? machine?.name : undefined, now), group ? `in ${group.name}` : ''].filter(Boolean).join(', ')}
      // The count sits inside the row's focus target, so a screen reader reaches it as an action.
      accessibilityActions={[...(accessibility.accessibilityActions ?? []), ...(count && onOpenWaiting ? [{ name: 'approvals', label: 'Open its newest approval' }] : [])]}
      onAccessibilityAction={event => {
        if (event.nativeEvent.actionName === 'approvals') onOpenWaiting?.();
        else accessibility.onAccessibilityAction?.(event);
      }}
      accessibilityHint={row.stale ? `${machine?.name ?? 'Its machine'} is offline` : menu.accessibilityHint}
      onLongPress={menu.onLongPress}
      onPress={onOpen}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.surfacePressed : colors.background }]}
    >
      {row.unread ? <View testID={`session-unread-${row.key}`} style={[styles.unread, { backgroundColor: colors.accentText }]} /> : null}
      <View>
        <View style={[styles.avatar, { backgroundColor: withAlpha(tint, AVATAR_WASH[theme.scheme]), opacity: row.stale ? 0.5 : 1 }]}>
          <Text variant="headline" maxScale={1} style={[styles.initials, { color: tint }]}>{initials(name)}</Text>
        </View>
        {row.working ? <View style={[styles.working, { backgroundColor: colors.background }]}><WorkingRing size={13} /></View> : null}
      </View>
      <View style={styles.body}>
        <View style={styles.top}>
          <Text variant="headline" numberOfLines={fontScale > 1.5 ? 2 : 1} style={styles.name}>{name}</Text>
          {group ? <View testID={`session-group-${row.key}`} style={styles.group}><GroupIcon group={group} size={13} /></View> : null}
          {row.session.isPinned ? <View testID={`session-pinned-${row.key}`}><Icon ios="pin.fill" android="push_pin" size={11} color={colors.textMuted} /></View> : null}
          {row.stale ? null : <SessionClock session={row.session} now={now} />}
          <Text variant="rowDetail" tone="muted" maxScale={1.5} numberOfLines={1} style={styles.time}>{row.stale ? 'Offline' : rowTime(row.at, now)}</Text>
        </View>
        <View style={styles.preview}>
          <Text variant="subhead" tone="muted" numberOfLines={2} style={[styles.text, { minHeight: theme.typography.subhead.lineHeight * 2 }]}>
            {state ? <Text variant="callout" tone="secondary">{text ? `${state} · ` : state}</Text> : null}
            {text}
          </Text>
          {count && onOpenWaiting ? (
            <Pressable testID={`session-waiting-${row.key}`} hitSlop={{ top: 12, bottom: 12, left: 12, right: 16 }} onPress={onOpenWaiting} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}>{count}</Pressable>
          ) : count}
        </View>
      </View>
      <View style={[styles.line, { backgroundColor: colors.border }]} />
    </Pressable>
  );
  return (
    <Focusable onActivate={onOpen}>
      <DragToGroup name={name} enabled={onDropOnGroup !== undefined || reorder !== undefined} onDrop={onDropOnGroup} onHold={menu.onLongPress} reorder={reorder} lifted={content}>
        {swipe ? <RowShape value={SQUARE}><SwipeRow testIDPrefix="session" id={row.session.id} {...swipe}>{content}</SwipeRow></RowShape> : <RowTouch>{content}</RowTouch>}
      </DragToGroup>
    </Focusable>
  );
}

/** Home's rows while the first read runs, in SessionRowView's footprint. */
export function SessionRowsSkeleton() {
  const theme = useTheme();
  const { headline, subhead } = theme.typography;
  return (
    <View testID="sessions-skeleton" accessible accessibilityLabel="Loading Sessions">
      {[70, 52, 78, 60, 46, 66, 58].map(width => (
        <View key={width} style={styles.row}>
          <Skeleton width={AVATAR} height={AVATAR} radius={AVATAR / 2} />
          <View style={styles.body}>
            <View style={[styles.bone, { height: headline.lineHeight }]}><Skeleton width={`${width}%`} height={15} /></View>
            <View style={styles.preview}>
              <View style={styles.text}>
                <View style={[styles.bone, { height: subhead.lineHeight }]}><Skeleton width="94%" height={11} /></View>
                <View style={[styles.bone, { height: subhead.lineHeight }]}><Skeleton width="58%" height={11} /></View>
              </View>
            </View>
          </View>
          <View style={[styles.line, { backgroundColor: theme.colors.border }]} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 16, paddingTop: 10 },
  unread: { position: 'absolute', left: 4, top: 31, width: 8, height: 8, borderRadius: 4 },
  avatar: { width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2, alignItems: 'center', justifyContent: 'center' },
  initials: { fontWeight: '700' },
  working: { position: 'absolute', right: -2, bottom: -2, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  ring: { borderWidth: 2 },
  body: { flex: 1, minWidth: 0, paddingBottom: 10 },
  top: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  name: { flex: 1, minWidth: 0 },
  group: { alignSelf: 'center' },
  time: { flexShrink: 0, fontVariant: ['tabular-nums'] },
  preview: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 2 },
  text: { flex: 1, minWidth: 0 },
  count: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  countText: { fontWeight: '700' },
  line: { position: 'absolute', left: TEXT_LEFT, right: 16, bottom: 0, height: StyleSheet.hairlineWidth },
  bone: { justifyContent: 'center' },
});
