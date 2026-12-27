import { useEffect, useRef, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import type { SessionGroup } from '@shared/types/sessionGroups';

import { duoExit } from '@/features/duo/duoStore';
import { useOpenFromHome } from '@/features/layout/wideLayout';
import { useTheme, withAlpha } from '@/theme';
import { Icon, Text } from '@/ui';

import { GroupIcon } from './GroupIcon';
import { useGroupView } from './hooks';
import type { GroupCounts } from './sessionGroups';

const TILE = 48;

/**
 * Session Group tiles: No group, then each group, with an amber dot while something in it waits on you.
 * Tapping one filters the list, and tapping the chosen one opens its page; a Session held and dragged
 * onto one moves into it (onto No group: out of its own).
 */
export function GroupTiles({ groups, counts }: { groups: readonly SessionGroup[]; counts: ReadonlyMap<string | null, GroupCounts> }) {
  const theme = useTheme();
  const chosen = useGroupView(state => state.chosen);
  const choose = useGroupView(state => state.choose);
  const open = useOpenFromHome();
  const openPage = (groupId: string) => {
    // On the unfolded Duo, what is open beside the chat would cover the page.
    duoExit();
    open({ pathname: '/group/[groupId]', params: { groupId } });
  };
  if (groups.length === 0) return null;
  // A chosen group that was deleted leaves No group chosen, as Home's list does.
  const shown = groups.some(group => group.id === chosen) ? chosen : null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.row} testID="group-tiles" accessibilityRole="tablist" accessibilityLabel="Session Groups">
      <Tile id={null} name="No group" waiting={counts.get(null)?.waiting} chosen={shown === null} onPress={() => choose(null)}>
        <Icon ios="square.dashed" android="select" size={20 / theme.uiScale} color={theme.colors.textSecondary} />
      </Tile>
      {groups.map(group => (
        <Tile key={group.id} id={group.id} name={group.name} waiting={counts.get(group.id)?.waiting} chosen={shown === group.id} onPress={() => (shown === group.id ? openPage(group.id) : choose(group.id))}>
          <GroupIcon group={group} size={23} />
        </Tile>
      ))}
    </ScrollView>
  );
}

function Tile({ id, name, waiting = 0, chosen, onPress, children }: { id: string | null; name: string; waiting?: number; chosen: boolean; onPress: () => void; children: ReactNode }) {
  const { colors, scheme } = useTheme();
  const ref = useRef<View>(null);
  const placeTile = useGroupView(state => state.placeTile);
  const over = useGroupView(state => state.over === id);
  const dragging = useGroupView(state => state.dragging !== null);
  // Where it sits on screen as a drag starts, for the Session to land on: the row may have scrolled.
  useEffect(() => {
    if (dragging) ref.current?.measureInWindow((x, y, width, height) => placeTile({ id, x, y, width, height }));
  }, [dragging, id, placeTile]);
  const lit = scheme === 'dark' ? 0.12 : 0.1;
  return (
    <Pressable
      testID={`group-tile-${id === null ? 'all' : name}`}
      accessibilityRole="tab"
      accessibilityState={{ selected: chosen }}
      accessibilityLabel={waiting > 0 ? `${name}, ${waiting} waiting on you` : name}
      accessibilityHint={chosen && id !== null ? 'Opens the group’s page' : undefined}
      onPress={onPress}
      style={({ pressed }) => [styles.tile, { opacity: pressed ? 0.6 : 1 }]}
    >
      <View ref={ref} style={[styles.box, { backgroundColor: withAlpha(colors.text, chosen || over ? lit : 0.045), borderColor: over ? colors.accent : 'transparent' }]}>
        {children}
        {waiting > 0 ? <View style={[styles.dot, { backgroundColor: colors.warning }]} /> : null}
      </View>
      <Text variant="footnote" tone={chosen ? 'primary' : 'secondary'} numberOfLines={1} maxScale={1.3} style={chosen ? styles.chosen : undefined}>{name}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // A horizontal ScrollView in a column would otherwise take all the height the list leaves, and
  // give up its own to a long list, which cut the names off in the Duo's sidebar.
  strip: { flexGrow: 0, flexShrink: 0 },
  row: { paddingHorizontal: 10, paddingBottom: 10 },
  tile: { width: 68, alignItems: 'center', gap: 4, paddingHorizontal: 3 },
  box: { width: TILE, height: TILE, borderRadius: 12, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', top: 2, right: 1, width: 7, height: 7, borderRadius: 3.5 },
  chosen: { fontWeight: '500' },
});
