import { LegendList } from '@legendapp/list/react-native';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View, type TextStyle } from 'react-native';

import type { ConnectionPresence } from '@shared/remoteClient';
import type { SessionGroup } from '@shared/types/sessionGroups';

import { Focusable } from '@/features/controller/Focusable';
import { DemoBadge } from '@/features/demo/DemoBadge';
import { ReadOnlyChip } from '@/features/hosts/ReadOnlyChip';
import { useOpenFromHome } from '@/features/layout/wideLayout';
import type { Machine } from '@/features/machines/machines';
import { useTheme, withAlpha } from '@/theme';
import { Icon, Text } from '@/ui';

import type { SessionFilter } from './homeSessions';

/** The header doesn't scroll, so its words stop growing here and leave the list its room. */
const MAX_TEXT_SCALE = 1.3;
/** Home's top bar: the machine menu, and Collapse beside an open screen. Approvals, search and New are in the bottom bar (HomeBottomBar). */
export function HomeBar({ machines, all, current, presence, onCollapse }: {
  /** The machines Home lists: their colours sit before the menu's name. */
  machines: readonly Machine[];
  all: boolean;
  current: string;
  presence: ConnectionPresence;
  /** Beside an open screen: folds Home into its rail. */
  onCollapse?: () => void;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const openMenu = () => router.push('/menu');
  const readOnly = !all && machines[0]?.readOnly;
  return (
    <View style={styles.bar}>
      {/* Flows wait on the connection through this id. */}
      <View testID={`connection-status-${presence}`} style={styles.fill}>
        <Focusable onActivate={openMenu}>
          <Pressable
            testID="home-machines"
            accessibilityRole="button"
            accessibilityLabel={`${all ? 'All machines' : current}. Machines and more`}
            accessibilityHint="Picks the machines listed here, and opens Panes, History and Settings"
            onPress={openMenu}
            style={({ pressed }) => [styles.machines, { opacity: pressed ? 0.6 : 1 }]}
          >
            <View style={styles.dots}>
              {machines.slice(0, 3).map((machine, index) => (
                <View key={machine.key} style={[styles.dot, index > 0 && styles.overlapped, { backgroundColor: theme.machine[machine.slot % theme.machine.length], opacity: machine.state === 'dimmed' ? 0.5 : 1 }]} />
              ))}
            </View>
            <Text variant="callout" tone="secondary" maxScale={MAX_TEXT_SCALE} numberOfLines={1} style={styles.shrink}>{all ? 'All machines' : current}</Text>
            <Icon ios="chevron.down" android="expand_more" size={12} color={colors.textSecondary} />
          </Pressable>
        </Focusable>
      </View>
      {readOnly ? <ReadOnlyChip /> : null}
      <DemoBadge />
      {onCollapse ? (
        <Pressable testID="home-collapse" accessibilityRole="button" accessibilityLabel="Collapse Home" onPress={onCollapse} style={({ pressed }) => [styles.icon, { opacity: pressed ? 0.6 : 1 }]}>
          <Icon ios="sidebar.left" android="left_panel_close" size={19} color={colors.textSecondary} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function HomeTitle({ group }: { group?: SessionGroup }) {
  if (group) return <GroupTitle group={group} style={styles.title} />;
  return <Text variant="largeTitle" accessibilityRole="header" maxScale={MAX_TEXT_SCALE} style={styles.title}>Sessions</Text>;
}

/** The chosen Session Group's name in place of Sessions; a tap opens its page. */
function GroupTitle({ group, style }: { group: SessionGroup; style: TextStyle }) {
  const { colors } = useTheme();
  const open = useOpenFromHome();
  const openPage = () => open({ pathname: '/group/[groupId]', params: { groupId: group.id } });
  return (
    <Focusable onActivate={openPage}>
      <Pressable testID="home-group-title" accessibilityRole="button" accessibilityLabel={group.name} accessibilityHint="Opens the group’s page" onPress={openPage} style={({ pressed }) => [styles.groupTitle, { opacity: pressed ? 0.6 : 1 }]}>
        <Text variant="largeTitle" maxScale={MAX_TEXT_SCALE} numberOfLines={1} style={[style, styles.shrink, styles.groupName]}>{group.name}</Text>
        <Icon ios="chevron.right" android="chevron_right" size={17} color={colors.textSecondary} />
      </Pressable>
    </Focusable>
  );
}

/** The folded iPhone Duo's one-line title: the machine menu is under the status column. */
export function FoldedTitle({ machines, all, current, presence, group }: { machines: readonly Machine[]; all: boolean; current: string; presence: ConnectionPresence; group?: SessionGroup }) {
  const readOnly = !all && machines[0]?.readOnly;
  return (
    <View testID={`connection-status-${presence}`} style={styles.bar}>
      {group ? <GroupTitle group={group} style={styles.oneLine} /> : <Text variant="largeTitle" accessibilityRole="header" maxScale={MAX_TEXT_SCALE} style={styles.oneLine}>Sessions</Text>}
      <Text variant="callout" tone="secondary" maxScale={MAX_TEXT_SCALE} numberOfLines={1} style={styles.shrink}>{all ? 'All machines' : current}</Text>
      {readOnly ? <ReadOnlyChip /> : null}
      <DemoBadge />
    </View>
  );
}

/** All, Working with how many do, Needs you on the folded iPhone Duo, and, on All machines, one filter per machine. */
export function FilterChips({ filter, working, needs = false, machines, onPick }: {
  filter: SessionFilter;
  working: number;
  needs?: boolean;
  machines: readonly Machine[];
  onPick: (filter: SessionFilter) => void;
}) {
  // Legend List keeps each chip's measured width; a column of another width lays them out again.
  const [width, setWidth] = useState(0);
  const chips: { id: SessionFilter; label: string; machine?: Machine }[] = [
    { id: 'all', label: 'All' },
    { id: 'working', label: `Working · ${working}` },
    ...(needs ? [{ id: 'needs', label: 'Needs you' }] : []),
    ...machines.map(machine => ({ id: machine.key, label: machine.name, machine })),
  ];
  return (
    <View testID="home-filters" style={styles.filters} onLayout={event => setWidth(Math.round(event.nativeEvent.layout.width))}>
      <LegendList
        key={width}
        horizontal
        data={chips}
        keyExtractor={chip => chip.id}
        estimatedItemSize={110}
        extraData={filter}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}
        renderItem={({ item }) => <Chip label={item.label} machine={item.machine} selected={item.id === filter} testID={`home-filter-${item.machine?.name ?? item.id}`} onPress={() => onPick(item.id)} />}
      />
    </View>
  );
}

function Chip({ label, machine, selected, onPress, testID }: { label: string; machine?: Machine; selected: boolean; onPress: () => void; testID: string }) {
  const theme = useTheme();
  const { colors } = theme;
  return (
    <Focusable onActivate={onPress}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label.replace(' · ', ', ')}
        accessibilityHint={machine ? 'Lists this machine’s Sessions only' : undefined}
        accessibilityState={{ selected }}
        hitSlop={{ top: 5, bottom: 5 }}
        onPress={onPress}
        style={({ pressed }) => [styles.chip, { borderColor: selected ? colors.accentText : colors.border, backgroundColor: selected ? withAlpha(colors.accent, 0.12) : pressed ? colors.surfacePressed : 'transparent' }]}
      >
        {machine ? <View style={[styles.dot, { backgroundColor: theme.machine[machine.slot % theme.machine.length] }]} /> : null}
        <Text variant="callout" maxScale={MAX_TEXT_SCALE} numberOfLines={1} tone={selected ? 'accent' : 'secondary'} style={selected ? styles.bold : undefined}>{label}</Text>
      </Pressable>
    </Focusable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  bold: { fontWeight: '600' },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 8 },
  machines: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingLeft: 8 },
  dots: { flexDirection: 'row' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  overlapped: { marginLeft: 1 },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  oneLine: { paddingLeft: 8 },
  title: { fontSize: 34, lineHeight: 41, letterSpacing: -0.6, paddingHorizontal: 16, paddingBottom: 8 },
  groupTitle: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, minWidth: 0, paddingRight: 16 },
  groupName: { paddingRight: 8 },
  // Here, not on the chips: Legend List leaves its content's bottom padding out until a chip changes.
  filters: { paddingBottom: 8 },
  chips: { gap: 8, paddingHorizontal: 16 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 34, borderRadius: 17, borderWidth: 1, paddingHorizontal: 13 },
});
