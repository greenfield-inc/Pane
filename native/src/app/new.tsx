import { LegendList } from '@legendapp/list/react-native';
import { useIsMutating } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CREATE_ON_MACHINE } from '@/daemon/machines';
import { useMachinePrefs } from '@/features/machines/machinePrefs';
import type { Machine } from '@/features/machines/machines';
import { MachineMark } from '@/features/machines/MachineMark';
import { newMachineRow, reachable, startingNewMachine } from '@/features/machines/newMachine';
import { useMachines } from '@/features/machines/useMachines';
import { CreatePaneForm } from '@/features/panes/CreatePaneSheet';
import { CreateSessionForm } from '@/features/sessions/CreateSessionSheet';
import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';
import { FocusScope, ScopeRing } from '@/features/controller/FocusScope';

type Kind = 'session' | 'pane';

/**
 * Home's + (and a repository's own +): one sheet for a Session or a Pane. The toggle picks which,
 * and the form below is the starting machine's: the one a link names as `host`, else the machine
 * picked in home's chips, or under All the last machine New created on. With one machine picked
 * in the chips the sheet says where in one line ("On Mac mini · Change") and keeps the picker
 * under Advanced; under All the picker is in the form (`newMachineRow`). Create goes straight to the picked machine; then the phone switches there and
 * opens what it made.
 */
function NewSheet() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ kind?: Kind; projectId?: string; host?: string }>();
  const machines = useMachines();
  const lastNew = useMachinePrefs(state => state.lastNew);
  const allPref = useMachinePrefs(state => state.all);
  const setLastNew = useMachinePrefs(state => state.setLastNew);
  // A machine this phone only watches takes no new Session or Pane.
  const saved = machines.filter(machine => machine.profile && !machine.readOnly);
  const current = saved.find(machine => machine.current);
  // A repository's own + names a repository on the machine the phone is on.
  const projectId = params.projectId ? Number(params.projectId) : undefined;
  // Home's All, as home reads it: shown only with two or more saved machines.
  const all = allPref && machines.filter(candidate => candidate.profile).length >= 2;
  // Worked out on every render until the person picks, so a last pick read from storage after the
  // sheet opened still applies. The hold menu's New Pane names a computer as `host`.
  const start = startingNewMachine({ saved, all, lastNew, named: params.host, fromRepository: projectId !== undefined });
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>(params.kind ?? 'session');
  const [changing, setChanging] = useState(false);
  // Held here, so picking another machine (whose form starts over) keeps what was typed.
  const [purpose, setPurpose] = useState('');
  const machine = saved.find(candidate => candidate.key === (pickedKey ?? start.key)) ?? current ?? saved[0];
  // The hint explains the selection only while the last pick made it.
  const lastPick = pickedKey === null && start.fromLastPick ? machine : undefined;
  // While a create is in flight the sheet stays open (no Cancel, no swipe down) and the form stays
  // mounted, so its answer still opens what it made.
  const creating = useIsMutating({ mutationKey: CREATE_ON_MACHINE }) > 0;

  const created = (target: { paneId: string } | { sessionId: string }) => {
    if (!machine?.profile) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setLastNew(machine.key);
    if (!machine.current) {
      // Switch to the machine it was made on, then open it there.
      router.replace({ pathname: '/open', params: { host: machine.key, ...target } });
      return;
    }
    router.back();
    if ('paneId' in target) router.push({ pathname: '/pane/[paneId]', params: { paneId: target.paneId } });
    else router.push({ pathname: '/session/[sessionId]', params: { sessionId: target.sessionId } });
  };

  const row = newMachineRow({ machines: saved.length, all, changing });
  const picker = (
    <View style={styles.section}>
      <Text variant="callout" tone="secondary" style={styles.bold}>Machine</Text>
      <LegendList
        testID="new-machines"
        accessibilityRole="radiogroup"
        accessibilityLabel="Machine"
        horizontal
        data={saved}
        keyExtractor={candidate => candidate.key}
        extraData={[machine?.key, creating]}
        estimatedItemSize={120}
        showsHorizontalScrollIndicator={false}
        style={styles.machineList}
        contentContainerStyle={styles.machines}
        renderItem={({ item: candidate }) => (
          <MachineOption
            machine={candidate}
            selected={candidate.key === machine?.key}
            locked={creating}
            onPress={() => setPickedKey(candidate.key)}
          />
        )}
      />
      {lastPick ? <Text variant="footnote" tone="muted">{`${lastPick.name} was your last pick.`}</Text> : null}
    </View>
  );

  return (
    <ScrollView
      testID="new-sheet"
      contentContainerStyle={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 20) }]}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      <Stack.Screen options={{ gestureEnabled: !creating }} />
      <View style={styles.header}>
        <Pressable
          testID="new-cancel"
          accessibilityRole="button"
          accessibilityState={{ disabled: creating }}
          disabled={creating}
          hitSlop={10}
          onPress={() => router.back()}
          style={styles.headerSide}
        >
          <Text variant="body" tone={creating ? 'muted' : 'accent'}>Cancel</Text>
        </Pressable>
        <Text variant="headline" accessibilityRole="header">New</Text>
        <View style={styles.headerSide} />
      </View>

      <View accessibilityRole="tablist" style={[styles.toggle, { borderRadius: theme.radius.lg, backgroundColor: theme.colors.surfaceRaised }]}>
        <Segment testID="sessions-new" title="Session" ios="bubble.left" android="chat_bubble" selected={kind === 'session'} disabled={creating} onPress={() => setKind('session')} />
        <Segment testID="panes-new" title="Pane" ios="arrow.triangle.branch" android="call_split" selected={kind === 'pane'} disabled={creating} onPress={() => setKind('pane')} />
      </View>

      {row === 'picker' ? picker : null}
      {row === 'line' && machine ? (
        <View testID="new-machine-line" style={styles.line}>
          <MachineMark os={machine.os} slot={machine.slot} state={machine.state} />
          <Text variant="callout" tone="secondary" numberOfLines={1} style={styles.lineName}>
            {'On '}<Text variant="callout" style={styles.bold}>{machine.name}</Text>
          </Text>
          <Pressable
            testID="new-machine-change"
            accessibilityRole="button"
            accessibilityLabel={`Change machine, on ${machine.name}`}
            accessibilityState={{ disabled: creating }}
            disabled={creating}
            hitSlop={10}
            onPress={() => setChanging(true)}
          >
            <Text variant="callout" tone={creating ? 'muted' : 'accent'}>Change</Text>
          </Pressable>
        </View>
      ) : null}

      {/* Keyed by machine: another machine's form starts over with its own repositories and agents. */}
      {machine?.profile ? (
        kind === 'session'
          ? (
            <CreateSessionForm
              key={machine.key}
              machine={machine.profile}
              purpose={purpose}
              onPurposeChange={setPurpose}
              advanced={row === 'line' ? picker : undefined}
              onCreated={sessionId => created({ sessionId })}
            />
          )
          : (
            <CreatePaneForm
              key={machine.key}
              machine={machine.profile}
              projectId={machine.current ? projectId : undefined}
              advanced={row === 'line' ? picker : undefined}
              onCreated={paneId => created({ paneId })}
            />
          )
      ) : null}
      <ScopeRing />
    </ScrollView>
  );
}

function Segment({ title, ios, android, selected, disabled, onPress, testID }: {
  title: string;
  ios: 'bubble.left' | 'arrow.triangle.branch';
  android: 'chat_bubble' | 'call_split';
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
  testID: string;
}) {
  const theme = useTheme();
  const color = selected ? theme.colors.text : theme.colors.textSecondary;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="tab"
      accessibilityLabel={title}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.segment, {
        borderRadius: theme.radius.md,
        backgroundColor: selected ? theme.colors.surface : 'transparent',
        borderColor: selected ? theme.colors.border : 'transparent',
      }]}
    >
      <Icon ios={ios} android={android} size={16} color={color} />
      <Text variant="callout" style={[styles.bold, { color }]}>{title}</Text>
    </Pressable>
  );
}

function MachineOption({ machine, selected, locked, onPress }: { machine: Machine; selected: boolean; locked: boolean; onPress: () => void }) {
  const theme = useTheme();
  const offline = !reachable(machine);
  const ink = selected ? theme.colors.background : theme.colors.text;
  return (
    <Pressable
      testID={`new-machine-${machine.name}`}
      accessibilityRole="radio"
      accessibilityLabel={offline ? `${machine.name}, offline` : machine.name}
      accessibilityState={{ selected, disabled: offline || locked }}
      disabled={offline || locked}
      onPress={onPress}
      style={({ pressed }) => [styles.machine, {
        backgroundColor: selected ? theme.colors.text : pressed ? theme.colors.surfacePressed : theme.colors.surfaceRaised,
        opacity: offline ? 0.4 : 1,
      }]}
    >
      <MachineMark os={machine.os} slot={machine.slot} state={machine.state} color={selected ? ink : undefined} />
      <Text variant="callout" numberOfLines={1} style={[styles.bold, { color: ink }]}>{offline ? `${machine.name} · offline` : machine.name}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sheet: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 16, gap: 16 },
  bold: { fontWeight: '600' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerSide: { minWidth: 64 },
  toggle: { flexDirection: 'row', padding: 3 },
  segment: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 40, borderWidth: 1 },
  section: { gap: 8 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  lineName: { flex: 1 },
  // Full width, so chips scroll to the sheet's edges.
  machineList: { flexGrow: 0, marginHorizontal: -16 },
  machines: { gap: 8, paddingHorizontal: 16 },
  machine: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 34, borderRadius: 17, paddingHorizontal: 13, paddingVertical: 6 },
});

/** A controller stays inside this sheet while it is open; B closes it. */
export default function NewSheetRoute() {
  return <FocusScope bare onBack={() => router.back()}><NewSheet /></FocusScope>;
}
