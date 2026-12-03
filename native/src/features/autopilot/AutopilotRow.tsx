import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import type { AutopilotSnapshot } from '@shared/types/autopilot';

import { useOpenFromHome } from '@/features/layout/wideLayout';
import type { Machine } from '@/features/machines/machines';
import { MachineMark } from '@/features/machines/MachineMark';
import { useTheme, withAlpha } from '@/theme';
import { Icon, Text } from '@/ui';

import { autopilotRowState } from './autopilot';
import { useAutopilotControl } from './hooks';

/**
 * Home's Autopilot bar (D-75), under the tiles whichever one is selected, for a computer whose
 * Autopilot is on (`autopilotEntries`). Before Start it carries Start (which starts it and opens
 * it) and reads "Walk these with Autopilot" over Needs you's list (`walkThese`), "Not started"
 * elsewhere; then it says Running, Paused or Sentinel, with how many items are open on its stack.
 * On All it wears its computer's mark, and another computer's bar (`otherMachineKey`) switches to
 * that computer and opens Autopilot there, where Start is.
 */
export function AutopilotRow({ snapshot, walkThese = false, machine, otherMachineKey }: {
  snapshot: AutopilotSnapshot;
  walkThese?: boolean;
  /** On All, the computer it runs on. */
  machine?: Pick<Machine, 'name' | 'os' | 'slot' | 'state'>;
  /** A computer the phone isn't connected to. */
  otherMachineKey?: string;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const start = useAutopilotControl('start');
  const open = useOpenFromHome();
  const openAutopilot = () => (otherMachineKey
    ? router.push({ pathname: '/open', params: { host: otherMachineKey, autopilot: '1' } })
    : open({ pathname: '/autopilot', params: {} }));
  const state = autopilotRowState(snapshot);
  const testID = otherMachineKey ? `autopilot-row-${otherMachineKey}` : 'autopilot-row';
  // Start is a command on the connected computer; another computer's bar opens its screen instead.
  const canStart = state.kind === 'start' && !otherMachineKey;
  const blocked = state.kind === 'start' ? state.blocked : undefined;
  const walking = snapshot.walk.sessions.find(session => session.id === snapshot.walk.sessionId)?.name;
  const detail = state.kind === 'sentinel' ? 'Sentinel · keeping Sessions moving' : state.kind === 'paused' ? 'Paused' : walking ? `Running · ${walking}` : 'Running';
  return (
    <View style={styles.wrap}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={[`Autopilot, ${state.kind === 'start' ? 'not started' : state.kind === 'open' ? `${detail}, ${state.count} open` : detail}`, machine?.name].filter(Boolean).join(', ')}
        onPress={openAutopilot}
        style={({ pressed }) => [styles.row, {
          borderRadius: theme.radius.card,
          borderColor: withAlpha(colors.autopilot, 0.32),
          backgroundColor: withAlpha(colors.autopilot, pressed ? 0.14 : 0.07),
        }]}
      >
        <Icon ios="location" android="near_me" size={15} color={colors.autopilot} />
        {machine ? <MachineMark os={machine.os} slot={machine.slot} state={machine.state} size={12} /> : null}
        {state.kind === 'start' && walkThese ? (
          <Text testID="autopilot-row-state" variant="subhead" numberOfLines={1} style={styles.text}>
            {'Walk these with '}
            <Text variant="subhead" style={styles.bold}>Autopilot</Text>
          </Text>
        ) : (
          <Text testID="autopilot-row-state" variant="subhead" tone="secondary" numberOfLines={1} style={styles.text}>
            <Text variant="subhead" style={styles.bold}>Autopilot</Text>
            {` · ${state.kind === 'start' ? 'Not started' : detail}`}
          </Text>
        )}
        {canStart ? (
          <Pressable
            testID="autopilot-row-start"
            accessibilityRole="button"
            accessibilityLabel="Start Autopilot"
            accessibilityState={{ disabled: !!blocked || start.isPending }}
            disabled={!!blocked || start.isPending}
            hitSlop={8}
            // Starts it, then opens it: the same Start as on its screen.
            onPress={() => start.mutate([], { onSuccess: openAutopilot })}
            style={({ pressed }) => [styles.start, { borderRadius: theme.radius.md, backgroundColor: colors.accent, opacity: blocked || start.isPending ? 0.5 : pressed ? 0.8 : 1 }]}
          >
            <Text variant="callout" tone="onAccent" style={styles.bold}>Start</Text>
          </Pressable>
        ) : (
          <>
            {state.kind === 'open' ? (
              <View style={[styles.count, { backgroundColor: withAlpha(colors.autopilot, 0.16) }]}>
                <Text variant="caption" style={{ color: colors.autopilotText }}>{state.count}</Text>
              </View>
            ) : null}
            <Icon ios="chevron.right" android="chevron_right" size={13} />
          </>
        )}
      </Pressable>
      {start.isError ? <Text testID="autopilot-row-error" variant="footnote" tone="danger" style={styles.error}>{start.error.message}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46, paddingLeft: 14, paddingRight: 8, paddingVertical: 8, borderWidth: 1 },
  text: { flex: 1, minWidth: 0 },
  bold: { fontWeight: '600' },
  start: { justifyContent: 'center', minHeight: 30, paddingHorizontal: 14 },
  count: { minWidth: 28, height: 22, borderRadius: 11, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
  error: { paddingHorizontal: 4 },
});
