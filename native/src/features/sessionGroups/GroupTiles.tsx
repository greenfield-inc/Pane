import { useRef } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import type { SessionGroup } from '@shared/types/sessionGroups';

import { useTheme, withAlpha } from '@/theme';
import { Icon, Text } from '@/ui';

import { useGroupView } from './hooks';

const TILE = 48;

/**
 * Session Group tiles: All, then each group, with how many of its Sessions wait on you. Tapping one
 * filters the list; a Session held and dragged onto one moves into it (onto All: out of its group).
 * Self-contained, so Home and the Duo's sidebar can each place a row of them.
 */
export function GroupTiles({ groups, waiting }: { groups: readonly SessionGroup[]; waiting: ReadonlyMap<string, number> }) {
  const chosen = useGroupView(state => state.chosen);
  const choose = useGroupView(state => state.choose);
  if (groups.length === 0) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.row} testID="group-tiles" accessibilityRole="tablist" accessibilityLabel="Session Groups">
      <Tile id={null} name="All" chosen={chosen === null} onPress={() => choose(null)} />
      {groups.map(group => (
        <Tile key={group.id} id={group.id} name={group.name} group={group} count={waiting.get(group.id) ?? 0} chosen={chosen === group.id} onPress={() => choose(chosen === group.id ? null : group.id)} />
      ))}
    </ScrollView>
  );
}

function Tile({ id, name, group, count = 0, chosen, onPress }: { id: string | null; name: string; group?: SessionGroup; count?: number; chosen: boolean; onPress: () => void }) {
  const theme = useTheme();
  const { colors } = theme;
  const ref = useRef<View>(null);
  const placeTile = useGroupView(state => state.placeTile);
  const over = useGroupView(state => state.over === id);
  // Where it sits on screen, for a dragged Session to land on; measured again as the row scrolls or moves.
  const measure = () => ref.current?.measureInWindow((x, y, width, height) => placeTile({ id, x, y, width, height }));
  return (
    <Pressable
      testID={`group-tile-${group ? group.name : 'all'}`}
      accessibilityRole="tab"
      accessibilityState={{ selected: chosen }}
      accessibilityLabel={count > 0 ? `${name}, ${count} waiting` : name}
      onPress={onPress}
      style={({ pressed }) => [styles.tile, { opacity: pressed ? 0.6 : 1 }]}
    >
      <View ref={ref} onLayout={measure} style={[styles.box, { borderColor: chosen || over ? colors.text : 'transparent', borderRadius: theme.radius.md + 4 }]}>
        <GroupMark group={group} />
        {count > 0 ? (
          <View style={[styles.badge, { backgroundColor: colors.warning }]}>
            <Text variant="caption" maxScale={1.2} style={{ color: colors.onWarning }}>{count > 9 ? '9+' : String(count)}</Text>
          </View>
        ) : null}
      </View>
      <Text variant="caption" tone={chosen ? undefined : 'secondary'} numberOfLines={1} maxScale={1.3} style={styles.name}>{name}</Text>
    </Pressable>
  );
}

/** A group's icon: its letter on its colour, its emoji, or its picture. No group: All's grid. */
function GroupMark({ group, size = TILE - 8 }: { group?: SessionGroup; size?: number }) {
  const theme = useTheme();
  const radius = theme.radius.md;
  if (!group) {
    return (
      <View style={[styles.mark, { width: size, height: size, borderRadius: radius, backgroundColor: theme.colors.surfaceRaised }]}>
        <Icon ios="square.grid.2x2" android="grid_view" size={size * 0.5} color={theme.colors.textMuted} />
      </View>
    );
  }
  const { icon } = group;
  if (icon.kind === 'image') return <Image source={{ uri: icon.dataUrl }} accessibilityIgnoresInvertColors style={{ width: size, height: size, borderRadius: radius }} />;
  // The group's colour is data from the person, washed like a machine's avatar.
  return (
    <View style={[styles.mark, { width: size, height: size, borderRadius: radius, backgroundColor: withAlpha(group.color, theme.scheme === 'dark' ? 0.28 : 0.16) }]}>
      <Text variant="headline" maxScale={1} style={{ color: icon.kind === 'letter' ? group.color : undefined, fontSize: size * 0.45, lineHeight: size * 0.6 }}>
        {icon.kind === 'letter' ? icon.letter : icon.emoji}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // A horizontal ScrollView in Home's column would otherwise take all the height the list leaves.
  strip: { flexGrow: 0 },
  row: { paddingHorizontal: 12, paddingBottom: 8, gap: 4 },
  tile: { width: TILE + 16, alignItems: 'center', gap: 2 },
  box: { width: TILE, height: TILE, alignItems: 'center', justifyContent: 'center', borderWidth: 2 },
  mark: { alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: -4, right: -6, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  name: { maxWidth: TILE + 16 },
});
