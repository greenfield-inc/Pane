import { router, type Href } from 'expo-router';
import type { ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { DEVICE_ACCESS_LABELS } from '@shared/types/accessLevel';

import { autopilotEntries } from '@/features/autopilot/autopilot';
import { AutopilotRow } from '@/features/autopilot/AutopilotRow';
import { useAutopilot, useOtherAutopilots } from '@/features/autopilot/hooks';
import { Focusable } from '@/features/controller/Focusable';
import { FocusScope } from '@/features/controller/FocusScope';
import { ReplayLogo } from '@/features/launch/ReplayLogo';
import { useMachinePrefs } from '@/features/machines/machinePrefs';
import type { Machine } from '@/features/machines/machines';
import { MachineMark } from '@/features/machines/MachineMark';
import { useSelectMachine } from '@/features/machines/useMachines';
import { IconButton } from '@/features/panes/PaneKit';
import { useTheme } from '@/theme';
import { Icon, ListRow, ListSection, Sheet, Text } from '@/ui';
import type { IconProps } from '@/ui/Icon';

import { useHomeFeeds } from './useHomeData';

const close = () => router.back();

/** Closes the menu and opens a screen where it was. */
const go = (href: Href) => {
  close();
  router.push(href);
};

const details = (machine: Machine) => go({ pathname: '/machine/[key]', params: { key: machine.key } });

const PLACES: ReadonlyArray<{ testID: string; title: string; icon: Pick<IconProps, 'ios' | 'android'>; href: Href }> = [
  { testID: 'open-panes', title: 'Panes and repositories', icon: { ios: 'square.split.2x1', android: 'view_column' }, href: '/panes' },
  { testID: 'open-history', title: 'History', icon: { ios: 'clock.arrow.circlepath', android: 'history' }, href: '/history' },
  { testID: 'open-add-computer', title: 'Add a computer', icon: { ios: 'plus', android: 'add' }, href: '/hosts/new' },
  { testID: 'open-settings', title: 'Settings', icon: { ios: 'gearshape', android: 'settings' }, href: '/settings' },
];

/**
 * Home's machine menu: which machines Home lists (All machines, or one, which the phone then
 * switches to), and the way to everything that isn't a Session: Panes and repositories, Autopilot
 * on each computer here that has it on, History, Add a computer and Settings.
 */
export function MachineMenu() {
  const theme = useTheme();
  const { here, all, showAll, saved, chipMachines } = useHomeFeeds({ active: true });
  const setAll = useMachinePrefs(state => state.setAll);
  const { select, connecting } = useSelectMachine();
  const autopilot = useAutopilot();
  const others = useOtherAutopilots(all ? saved.flatMap(machine => (machine.profile && !machine.current ? [machine.profile] : [])) : [], all);
  const autopilots = autopilotEntries([{ key: here.profile.id, snapshot: autopilot.data }, ...others], here.profile.id);

  const pick = (machine: Machine) => {
    // One that can't be reached says why on its details; Home's filters still list what it last sent.
    if (!machine.current && !machine.selectable) return details(machine);
    if (machine.current || machine.profile) {
      setAll(false);
      close();
    }
    // Switches to a saved machine; a new one connects first, asking for its password when it needs one.
    if (!machine.current) select(machine);
  };

  return (
    <FocusScope bare onBack={close}>
      <Sheet testID="machine-menu">
        <View style={styles.brand}>
          <ReplayLogo onReplay={close} />
          <Text variant="title" accessibilityRole="header">Pane</Text>
        </View>
        <ListSection title="Machines">
          {showAll ? (
            <PickRow
              testID="machine-all"
              title="All machines"
              leading={<Icon ios="square.3.layers.3d" android="layers" size={18} color={theme.colors.textSecondary} />}
              selected={all}
              onPress={() => {
                setAll(true);
                close();
              }}
            />
          ) : null}
          {chipMachines.map(machine => (
            <PickRow
              key={machine.key}
              testID={`machine-${machine.name}`}
              title={machine.name}
              detail={[machine.status, machine.readOnly ? DEVICE_ACCESS_LABELS.read : undefined].filter(Boolean).join(' · ')}
              leading={connecting !== null && connecting === machine.tailnet?.name
                ? <ActivityIndicator size="small" color={theme.colors.textMuted} />
                : <MachineMark os={machine.os} slot={machine.slot} state={machine.state} size={18} />}
              selected={!all && machine.current}
              onPress={() => pick(machine)}
              onDetails={() => details(machine)}
            />
          ))}
        </ListSection>
        {autopilots.map(entry => (
          <AutopilotRow
            key={entry.machineKey}
            snapshot={entry.snapshot}
            machine={all ? chipMachines.find(machine => machine.key === entry.machineKey) : undefined}
            otherMachineKey={entry.here ? undefined : entry.machineKey}
            onOpen={close}
          />
        ))}
        <ListSection>
          {PLACES.map(place => (
            <Focusable key={place.testID} onActivate={() => go(place.href)}>
              <ListRow testID={place.testID} title={place.title} titleLines={2} leading={<Icon ios={place.icon.ios} android={place.icon.android} size={18} color={theme.colors.textSecondary} />} trailing="chevron" onPress={() => go(place.href)} />
            </Focusable>
          ))}
        </ListSection>
      </Sheet>
    </FocusScope>
  );
}

/** A machine (or All machines) to list, checked when Home lists it; its "i" opens Machine details. */
function PickRow({ title, detail, leading, selected, onPress, onDetails, testID }: {
  title: string;
  detail?: string;
  leading: ReactNode;
  selected: boolean;
  onPress: () => void;
  onDetails?: () => void;
  testID: string;
}) {
  const theme = useTheme();
  return (
    <Focusable preferred={selected} onActivate={onPress}>
      <ListRow
        testID={testID}
        title={title}
        titleLines={2}
        subtitle={detail}
        selected={selected}
        leading={leading}
        onPress={onPress}
        onLongPress={onDetails}
        accessibilityActions={onDetails ? [{ name: 'details', label: 'Machine details' }] : undefined}
        onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'details') onDetails?.(); }}
        trailing={(
          <View style={styles.trailing}>
            {/* The check keeps its box when hidden, so nothing shifts. */}
            <View style={styles.check}>{selected ? <Icon ios="checkmark" android="check" size={17} color={theme.colors.accentText} /> : null}</View>
            {onDetails ? (
              <IconButton testID={`${testID}-details`} label={`${title} details`} onPress={onDetails}>
                <Icon ios="info.circle" android="info" size={19} />
              </IconButton>
            ) : null}
          </View>
        )}
      />
    </Focusable>
  );
}

const styles = StyleSheet.create({
  brand: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  trailing: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  check: { width: 20, alignItems: 'center' },
});
