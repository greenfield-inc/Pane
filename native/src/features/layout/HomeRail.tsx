import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NewBadge } from '@/features/approvals/NewBadge';
import type { BoardTile } from '@/features/home/statusBoard';
import { statusPresentation } from '@/features/panes/StatusBadge';
import { useTheme, withAlpha, type ThemeColors } from '@/theme';
import { Icon, Text } from '@/ui';
import type { AgentDisplayStatus } from '@shared/types/agentStatus';

import { initials, type RailRecentItem } from './railRecent';
import { RAIL_WIDTH } from './windowRule';

// Rail labels stop growing here (UI scale and system text size together), so a count and its initials stay inside 64 dp.
const MAX_TEXT_SCALE = 1.2;
const COUNTS: ReadonlyArray<{ tile: BoardTile; spoken: string; color: keyof ThemeColors }> = [
  { tile: 'all', spoken: 'All panes', color: 'allPanes' },
  { tile: 'needs', spoken: 'Needs you', color: 'warning' },
  { tile: 'working', spoken: 'Working', color: 'accent' },
  { tile: 'pinned', spoken: 'Pinned', color: 'pinned' },
];

/** One Pane or Session the rail can open in a tap. */
export interface RailRecent extends RailRecentItem {
  onOpen(): void;
  /** A tap on a Session's waiting badge: opens the Session on its newest approval. */
  onOpenWaiting?(): void;
}

/**
 * Home collapsed beside an open screen, as a place to work from rather than only to leave: expand,
 * the four counts as compact numbers (each expands Home on that list), Autopilot when a computer
 * here has it on, then what you were last in,
 * Panes and Sessions as initials with a status dot, one tap each, so you can move between them without
 * opening Home. A Session's amber badge is a button of its own: it opens the Session on its newest approval. Search, + (when a machine here takes new work) and Settings stay in reach below; on a
 * short window the upper part scrolls.
 */
export function HomeRail({ counts, fresh = 0, recent, onExpand, onSelectTile, onSearch, onAutopilot, canCreate }: {
  counts: Partial<Record<BoardTile, number>> | undefined;
  /** "+N" on Needs: what waits on you that the phone hasn't shown you yet. */
  fresh?: number;
  /** Recently opened Panes and Sessions, newest first. */
  recent: readonly RailRecent[];
  onExpand: () => void;
  onSelectTile: (tile: BoardTile) => void;
  onSearch: () => void;
  /** Opens Autopilot; absent while no computer here has it on. */
  onAutopilot?: () => void;
  /** Some machine here takes new work (not one paired read-only). */
  canCreate: boolean;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // The same status colors and words as Home's rows.
  const statusColor = (status: AgentDisplayStatus) => theme.colors[statusPresentation[status].color];

  return (
    <View testID="home-rail" style={[styles.rail, { width: RAIL_WIDTH, paddingTop: insets.top + 6, paddingBottom: Math.max(insets.bottom, 12) }]}>
      <ScrollView style={styles.fill} contentContainerStyle={styles.upper} showsVerticalScrollIndicator={false}>
        <RailButton testID="home-expand" label="Expand Home" onPress={onExpand}>
          <Icon ios="sidebar.left" android="left_panel_open" size={20} color={theme.colors.text} />
        </RailButton>

        {/* Counts: still a way into Home's lists, but small, so the rail has room for real work. */}
        <View style={styles.counts}>
          {COUNTS.map(({ tile, spoken, color }) => {
            const count = counts?.[tile];
            const fresher = tile === 'needs' && count !== undefined ? fresh : 0;
            return (
              <Pressable
                key={tile}
                testID={`home-rail-${tile}`}
                accessibilityRole="button"
                accessibilityLabel={[spoken, count === undefined ? undefined : String(count), fresher > 0 ? `${fresher} new` : undefined].filter(Boolean).join(', ')}
                onPress={() => onSelectTile(tile)}
                style={({ pressed }) => [styles.count, { borderRadius: theme.radius.md, backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.surfaceRaised }]}
              >
                {/* Pinned's mark is a pin, the others' a dot, in one box so the numbers line up. */}
                <View style={styles.countMark}>
                  {tile === 'pinned'
                    ? <Icon ios="pin.fill" android="push_pin" size={9} color={theme.colors[color]} />
                    : <View style={[styles.countDot, { backgroundColor: theme.colors[color] }]} />}
                </View>
                <Text variant="subhead" maxScale={MAX_TEXT_SCALE} style={[styles.countNum, { color: theme.colors.text }]}>{count === undefined ? '–' : String(count)}</Text>
                <NewBadge count={fresher} testID="home-rail-needs-new" style={styles.fresh} />
              </Pressable>
            );
          })}
        </View>

        {onAutopilot ? (
          <RailButton testID="home-rail-autopilot" label="Autopilot" onPress={onAutopilot}>
            <View style={[styles.autopilot, { borderRadius: theme.radius.md, backgroundColor: withAlpha(theme.colors.autopilot, 0.14) }]}>
              <Icon ios="location" android="near_me" size={18} color={theme.colors.autopilot} />
            </View>
          </RailButton>
        ) : null}

        {recent.length > 0 ? <>
          <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
          <Text variant="caption" tone="muted" maxScale={MAX_TEXT_SCALE} style={styles.section}>Recent</Text>
        </> : null}

        {recent.map(row => (
          <Pressable
            key={row.key}
            testID={`home-rail-recent-${row.key}`}
            accessibilityRole="button"
            accessibilityLabel={[`${row.kind === 'session' ? 'Session' : 'Pane'} ${row.name}`, statusPresentation[row.status].label, row.waiting > 0 ? `${row.waiting} waiting` : undefined].filter(Boolean).join(', ')}
            accessibilityState={{ selected: row.open }}
            onPress={row.onOpen}
            style={({ pressed }) => [
              styles.badge,
              {
                borderRadius: theme.radius.md,
                backgroundColor: row.open ? withAlpha(theme.colors.accent, 0.14) : pressed ? theme.colors.surfacePressed : 'transparent',
              },
            ]}
          >
            {/* The open one wears the same accent edge as Home's open rows. */}
            {row.open ? <View style={[styles.openEdge, { backgroundColor: theme.colors.accent }]} /> : null}
            {/* A Session is round, a Pane square-cornered, as in Home's list. */}
            <View style={[styles.avatar, { borderRadius: row.kind === 'session' ? 18 : theme.radius.md, backgroundColor: theme.colors.surfaceRaised, borderColor: theme.colors.border }]}>
              <Text variant="caption" maxScale={MAX_TEXT_SCALE} style={[styles.initials, { color: theme.colors.text }]}>{initials(row.name)}</Text>
              <View style={[styles.statusDot, { backgroundColor: statusColor(row.status), borderColor: theme.colors.background }]} />
            </View>
            {row.waiting > 0 && row.onOpenWaiting ? (
              <Pressable
                testID={`home-rail-waiting-${row.key}`}
                accessibilityRole="button"
                accessibilityLabel={`${row.waiting} waiting in ${row.name}`}
                accessibilityHint="Opens the Session on its newest approval"
                hitSlop={8}
                onPress={row.onOpenWaiting}
                style={({ pressed }) => [styles.waiting, { backgroundColor: theme.colors.warning, opacity: pressed ? 0.6 : 1 }]}
              >
                <Text variant="caption" maxScale={1} style={[styles.waitingText, { color: theme.colors.onWarning }]}>{row.waiting}</Text>
              </Pressable>
            ) : row.waiting > 0 ? (
              <View style={[styles.waiting, { backgroundColor: theme.colors.warning }]}>
                <Text variant="caption" maxScale={1} style={[styles.waitingText, { color: theme.colors.onWarning }]}>{row.waiting}</Text>
              </View>
            ) : null}
          </Pressable>
        ))}
      </ScrollView>
      <View style={styles.lower}>
        <RailButton testID="home-rail-search" label="Search panes" onPress={onSearch}>
          <Icon ios="magnifyingglass" android="search" size={20} color={theme.colors.text} />
        </RailButton>
        {canCreate ? (
          <Pressable
            testID="home-rail-new"
            accessibilityRole="button"
            accessibilityLabel="New"
            accessibilityHint="Starts a Session or a Pane"
            onPress={() => router.push('/new')}
            style={({ pressed }) => [styles.new, { backgroundColor: theme.colors.accent, opacity: pressed ? 0.85 : 1 }]}
          >
            <Icon ios="plus" android="add" size={22} color={theme.colors.onAccent} />
          </Pressable>
        ) : null}
        <RailButton testID="home-rail-settings" label="Settings" onPress={() => router.push('/settings')}>
          <Icon ios="gearshape" android="settings" size={20} color={theme.colors.text} />
        </RailButton>
      </View>
    </View>
  );
}

function RailButton({ testID, label, onPress, children }: { testID: string; label: string; onPress: () => void; children: ReactNode }) {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.button, { borderRadius: theme.radius.md, backgroundColor: pressed ? theme.colors.surfacePressed : 'transparent' }]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  rail: { flex: 1, alignItems: 'center' },
  fill: { flex: 1, alignSelf: 'stretch' },
  upper: { alignItems: 'center', gap: 6, paddingBottom: 8 },
  button: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  counts: { gap: 4, alignItems: 'center' },
  count: { width: 52, height: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
  autopilot: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  countMark: { width: 9, height: 9, alignItems: 'center', justifyContent: 'center' },
  countDot: { width: 7, height: 7, borderRadius: 4 },
  countNum: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  fresh: { position: 'absolute', top: -4, right: -4 },
  divider: { width: 32, height: StyleSheet.hairlineWidth, marginTop: 6, alignSelf: 'center' },
  section: { alignSelf: 'center', fontWeight: '600', marginBottom: 2 },
  badge: { width: 56, height: 52, alignItems: 'center', justifyContent: 'center' },
  openEdge: { position: 'absolute', left: 0, top: 8, bottom: 8, width: 3, borderRadius: 2 },
  avatar: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  initials: { fontWeight: '700', letterSpacing: 0.3 },
  statusDot: { position: 'absolute', right: -3, bottom: -3, width: 12, height: 12, borderRadius: 6, borderWidth: 2 },
  waiting: { position: 'absolute', top: 2, right: 4, minWidth: 16, height: 16, borderRadius: 8, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  waitingText: { fontSize: 10, fontWeight: '700' },
  lower: { alignItems: 'center', gap: 12, paddingTop: 8 },
  new: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
});
