import { LegendList } from '@legendapp/list/react-native';
import { router } from 'expo-router';
import { use, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { DEVICE_ACCESS_LABELS } from '@shared/types/accessLevel';

import { ReadOnlyChip } from '@/features/hosts/ReadOnlyChip';
import { InColumn } from '@/features/layout/wideLayout';
import { useTheme } from '@/theme';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Icon, Text } from '@/ui';

import { useMachinePrefs } from './machinePrefs';
import type { Machine } from './machines';
import { MachineMark } from './MachineMark';
import { useSelectMachine } from './useMachines';

// Chips grow with the text size up to this, so the row stays one line you can scroll.
const MAX_TEXT_SCALE = 1.6;

// Switching remounts home for the new machine; the row comes back where you left it.
let scrollOffset = 0;

type Chip = { kind: 'all' } | { kind: 'machine'; machine: Machine } | { kind: 'add' };

/**
 * A filter row of pills: All first (when two or more machines are saved), then every machine by its
 * full name in saved order, then + to add one. The selected pill is filled: All, or the machine the
 * phone is on. Tapping another saved machine switches to it; a machine you never connected to
 * connects in that tap. Tapping the selected machine, or long-pressing any, opens Machine details.
 */
export function MachineChips({ machines, showAll }: { machines: Machine[]; showAll: boolean }) {
  const { select, connecting } = useSelectMachine();
  const all = useMachinePrefs(state => state.all) && showAll;
  const setAll = useMachinePrefs(state => state.setAll);
  // Legend List keeps each pill's measured width, so a pill measured in a narrower column (before
  // an unfold, a turn or an expand from the rail) stays cut short. A new width lays them out again.
  const [layout, setLayout] = useState({ width: 0, pass: 0 });
  // + isn't in the scrolling row: it is pinned at its end, so it is never cut in half.
  const chips: Chip[] = [...(showAll ? [{ kind: 'all' as const }] : []), ...machines.map(machine => ({ kind: 'machine' as const, machine }))];
  const theme = useTheme();

  const press = (machine: Machine) => {
    if (machine.current) {
      if (all) setAll(false);
      else openDetails(machine);
      return;
    }
    // Picking one saved machine leaves All machines; a new machine joins the list it is on.
    if (machine.profile && machine.selectable) setAll(false);
    select(machine);
  };

  const list = (
    <LegendList
      key={layout.pass}
      onLayout={event => {
        const width = Math.round(event.nativeEvent.layout.width);
        if (width !== layout.width) setLayout({ width, pass: layout.width === 0 ? 0 : layout.pass + 1 });
      }}
      testID="machine-chips"
      horizontal
      data={chips}
      keyExtractor={chip => (chip.kind === 'machine' ? chip.machine.key : chip.kind)}
      estimatedItemSize={120}
      // Which pill is selected lives outside `data`.
      extraData={all}
      initialScrollOffset={scrollOffset}
      onScroll={event => { scrollOffset = event.nativeEvent.contentOffset.x; }}
      showsHorizontalScrollIndicator={false}
      style={styles.fill}
      contentContainerStyle={styles.content}
      renderItem={({ item: chip }) => chip.kind === 'all'
        ? <AllChip selected={all} onPress={() => setAll(true)} />
        : chip.kind === 'add' ? <AddChip />
        : (
          <MachineChip
            machine={chip.machine}
            selected={!all && chip.machine.current}
            connecting={connecting === chip.machine.tailnet?.name}
            onPress={() => press(chip.machine)}
          />
        )}
    />
  );
  return (
    <View style={styles.row}>
      <View style={styles.fill}>
        {list}
        {/* The row's end fades into the column, so a row that scrolls says so instead of slicing a pill. */}
        <Svg pointerEvents="none" style={styles.fade} width={28} height="100%">
          <Defs>
            <LinearGradient id="chips-fade" x1="0" y1="0" x2="1" y2="0">
              {/* Near the top of the page, where the wash is close to its own colour. */}
              <Stop offset="0" stopColor={theme.colors.washGrouped} stopOpacity={0} />
              <Stop offset="1" stopColor={theme.colors.washGrouped} stopOpacity={1} />
            </LinearGradient>
          </Defs>
          <Rect width="28" height="100%" fill="url(#chips-fade)" />
        </Svg>
      </View>
      <View style={styles.pinned}><AddChip /></View>
    </View>
  );
}

const openDetails = (machine: Machine) => router.push({ pathname: '/machine/[key]', params: { key: machine.key } });

/** All machines: the layers icon, labelled "All" in the docked column. VoiceOver and TalkBack read "All machines". */
function AllChip({ selected, onPress }: { selected: boolean; onPress: () => void }) {
  const theme = useTheme();
  const labelled = use(InColumn);
  const color = selected ? theme.colors.background : theme.colors.text;
  return (
    <Pressable
      testID="machine-chip-all"
      accessibilityRole="button"
      accessibilityLabel="All machines"
      accessibilityHint="Lists every machine's Panes"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, !labelled && styles.iconChip, { backgroundColor: chipBackground(theme, selected, pressed) }]}
    >
      <Icon ios="square.3.layers.3d" android="layers" size={16} color={color} />
      {labelled ? <Text variant="callout" numberOfLines={1} maxScale={MAX_TEXT_SCALE} style={[styles.name, { color }]}>All</Text> : null}
    </Pressable>
  );
}

/** + after the last machine: Add a computer (scan a code, paste one, or Tailscale). */
function AddChip() {
  const theme = useTheme();
  return (
    <Pressable
      testID="machine-chip-add"
      accessibilityRole="button"
      accessibilityLabel="Add a machine"
      onPress={() => router.push('/hosts/new')}
      style={({ pressed }) => [styles.chip, styles.iconChip, { backgroundColor: chipBackground(theme, false, pressed) }]}
    >
      <Icon ios="plus" android="add" size={16} color={theme.colors.text} />
    </Pressable>
  );
}

function MachineChip({ machine, selected, connecting, onPress }: { machine: Machine; selected: boolean; connecting: boolean; onPress: () => void }) {
  const theme = useTheme();
  const inactive = !machine.selectable && !machine.current;
  return (
    <Pressable
      testID={`machine-chip-${machine.name}`}
      accessibilityRole="button"
      accessibilityLabel={[machine.name, machine.status, machine.readOnly ? DEVICE_ACCESS_LABELS.read : undefined].filter(Boolean).join(', ')}
      accessibilityHint={selected ? 'Opens machine details' : machine.current ? 'Lists this machine only' : machine.profile ? 'Switches to this machine' : 'Connects to this machine'}
      accessibilityState={{ selected, disabled: inactive, busy: connecting }}
      onPress={onPress}
      onLongPress={() => openDetails(machine)}
      accessibilityActions={[{ name: 'details', label: 'Machine details' }]}
      onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'details') openDetails(machine); }}
      style={({ pressed }) => [styles.chip, { backgroundColor: chipBackground(theme, selected, pressed), opacity: inactive ? 0.4 : 1 }]}
    >
      <View style={styles.mark}>
        {connecting
          ? <ActivityIndicator size="small" color={theme.colors.textMuted} style={styles.spinner} />
          : <MachineMark os={machine.os} slot={machine.slot} state={machine.state} color={selected ? theme.colors.background : undefined} />}
      </View>
      <Text
        variant="callout"
        numberOfLines={1}
        maxScale={MAX_TEXT_SCALE}
        style={[styles.name, { color: selected ? theme.colors.background : theme.colors.text }]}
      >
        {machine.name}
      </Text>
      {machine.readOnly ? <ReadOnlyChip color={selected ? theme.colors.background : undefined} /> : null}
    </Pressable>
  );
}

function chipBackground(theme: ReturnType<typeof useTheme>, selected: boolean, pressed: boolean): string {
  if (selected) return theme.colors.text;
  return pressed ? theme.colors.surfacePressed : theme.colors.card;
}

const styles = StyleSheet.create({
  // The row, not the list, carries the 12 dp gap above the tiles, so pinning + keeps it.
  row: { flexDirection: 'row', alignItems: 'flex-start', paddingBottom: 12 },
  fill: { flex: 1 },
  fade: { position: 'absolute', right: 0, top: 0, bottom: 0 },
  pinned: { paddingTop: 4, paddingRight: 12, paddingLeft: 2, justifyContent: 'flex-start' },
  content: { gap: 6, paddingHorizontal: 12, paddingTop: 4 },
  chip: { minHeight: 34, borderRadius: 17, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 13 },
  iconChip: { minWidth: 40, paddingHorizontal: 11, justifyContent: 'center' },
  // A spinner swaps in for the mark in the same box.
  mark: { width: 15, height: 15, alignItems: 'center', justifyContent: 'center' },
  spinner: { transform: [{ scale: 0.7 }] },
  name: { fontWeight: '600' },
});
