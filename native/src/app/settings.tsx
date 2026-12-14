import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Switch, useColorScheme, View } from 'react-native';

import { getThemeLabel } from '@shared/theme/themeCatalog';
import { DEVICE_ACCESS_LABELS } from '@shared/types/accessLevel';

import { useDaemon, useReadOnlyHost } from '@/daemon';
import { PRIVACY_POLICY_URL } from '@/features/app/privacyPolicy';
import { useAffordances } from '@/features/hosts/hostSettings';
import { ReadOnlyChip } from '@/features/hosts/ReadOnlyChip';
import { useConnectionPresence } from '@/features/hosts/useConnectionPresence';
import type { Machine } from '@/features/machines/machines';
import { MachineMark } from '@/features/machines/MachineMark';
import { useAutocorrect } from '@/features/composer/autocorrectPreference';
import { useReturnSends } from '@/features/composer/returnSendsPreference';
import { LETTER_LABELS } from '@/features/controller/CheatSheet';
import { useControllerState } from '@/features/controller/controllerState';
import { useMachines, useSelectMachine } from '@/features/machines/useMachines';
import { usePushStore } from '@/features/notifications/usePushSetup';
import { AppUpdateRow } from '@/features/updates/AppUpdateRow';
import { useAppearancePreferences, useDisplayPreferences, useTheme } from '@/theme';
import type { AppearanceSlot } from '@/theme/appearance';
import { stepTerminalFont, stepUiScale, TERMINAL_FONT, UI_SCALE } from '@/theme/display';
import { useRemoteScreen } from '@/features/remoteScreen/screenStore';
import { Icon, ListRow, ListSection, Screen, Text } from '@/ui';

/**
 * Settings: the current machine on top, every other machine one tap away, then what's saved on
 * the current machine ("on studio-mac") and what's about the app.
 */
export default function SettingsScreen() {
  const theme = useTheme();
  const { profile } = useDaemon();
  const readOnly = useReadOnlyHost();
  const machines = useMachines();
  const { select, connecting } = useSelectMachine();
  const affordances = useAffordances();
  const current = machines.find(machine => machine.current);
  const others = machines.filter(machine => !machine.current);
  const shortcuts = affordances.data?.terminalShortcuts?.length;
  const on = `on ${profile.label}`;
  const letters = useControllerState(state => state.letters);

  return (
    <Screen scroll grouped testID="settings-screen">
      {current ? <HeroCard machine={current} /> : null}

      <ListSection title="Switch to">
        {others.map(machine => (
          <ListRow
            key={machine.key}
            testID={`settings-machine-${machine.name}`}
            title={machine.name}
            subtitle={connecting === machine.tailnet?.name ? 'Connecting…' : machine.separate ? `${machine.status} · Separate` : machine.status}
            leading={<MachineMark os={machine.os} slot={machine.slot} state={machine.state} variant="tile" size={30} />}
            onPress={machine.selectable ? () => select(machine) : undefined}
            onLongPress={() => openDetails(machine)}
            accessibilityActions={[{ name: 'details', label: 'Machine details' }]}
            onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'details') openDetails(machine); }}
            trailing={machine.readOnly ? <View style={styles.rowEnd}><ReadOnlyChip /><DetailsButton machine={machine} /></View> : <DetailsButton machine={machine} />}
          />
        ))}
        <ListRow
          testID="settings-add-machine"
          title="Add a machine"
          accent
          leading={<View style={[styles.addTile, { backgroundColor: theme.colors.selected }]}><Icon ios="plus" android="add" size={14} color={theme.colors.accentText} /></View>}
          onPress={() => router.push('/hosts/new')}
        />
      </ListSection>

      {/* Alerts, glasses and autocorrect reach every saved machine, so this section names none. */}
      <ListSection title="General">
        <NotificationsRow />
        <ListRow testID="settings-glasses" title="Glasses" value="Even G2" leading={<RowIcon ios="eyeglasses" android="eyeglasses" />} trailing="chevron" onPress={() => router.push('/settings/glasses')} />
        <AutocorrectRow />
        <ReturnSendsRow />
        <ListRow testID="settings-controller" title="Controller" value={LETTER_LABELS[letters]} leading={<RowIcon ios="gamecontroller" android="sports_esports" />} trailing="chevron" onPress={() => router.push('/settings/controller')} />
      </ListSection>

      {/* Sizes that suit this screen: each phone keeps its own, and the desktop keeps its own. */}
      <ListSection title="Display" footer="Kept on this phone only. The desktop's themes; with Follow system on, the phone's light or dark setting picks between two. UI scale sizes text and icons across the app. Reduce transparency draws the island, the pager and sheets solid.">
        <AppearanceRows />
        <DisplayRows />
        <ReduceTransparencyRow />
      </ListSection>

      <ListSection title="Computer screen" footer="Kept on this phone only. Shows the delay, pictures a second and route in a corner of a computer's screen, for tuning.">
        <ScreenReadoutRow />
      </ListSection>

      {/* A machine this phone only watches keeps its settings to itself. */}
      {readOnly ? null : <ListSection title="Composer" titleSuffix={on} footer="Saved on the machine, so desktop sees the same settings.">
        <ListRow
          testID="settings-shortcuts"
          title="Shortcuts"
          value={shortcuts === undefined ? undefined : String(shortcuts)}
          leading={<RowIcon ios="bolt" android="bolt" />}
          trailing="chevron"
          onPress={() => router.push('/settings/shortcuts')}
        />
        <ListRow testID="settings-voice" title="Voice" leading={<RowIcon ios="mic" android="mic" />} trailing="chevron" onPress={() => router.push('/settings/voice')} />
      </ListSection>}

      <ListSection title="About">
        <AppUpdateRow />
        <ListRow testID="settings-privacy" title="Privacy Policy" trailing="chevron" onPress={() => void Linking.openURL(PRIVACY_POLICY_URL)} />
      </ListSection>
    </Screen>
  );
}

/** The current machine: its mark, name and state. Tapping it opens Machine details. */
function HeroCard({ machine }: { machine: Machine }) {
  const theme = useTheme();
  const { presence, notice, retry } = useConnectionPresence();
  return (
    <View>
      <Pressable
        testID="settings-current-host"
        accessibilityRole="button"
        accessibilityLabel={[machine.name, machine.os ?? 'Computer', machine.status, machine.readOnly ? DEVICE_ACCESS_LABELS.read : undefined, machine.separate ? 'Kept separate' : undefined].filter(Boolean).join(', ')}
        accessibilityHint="Opens machine details"
        onPress={() => openDetails(machine)}
        style={({ pressed }) => [styles.hero, {
          borderRadius: theme.radius.hero,
          borderColor: theme.colors.cardBorder,
          backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.card,
        }]}
      >
        <MachineMark os={machine.os} slot={machine.slot} state={machine.state} variant="tile" size={44} />
        <View style={styles.heroText}>
          <Text variant="title" numberOfLines={1} style={styles.heroName}>{machine.name}</Text>
          <Text testID={`connection-status-${presence}`} variant="subhead" tone="muted" numberOfLines={1}>
            {`${machine.os ?? 'Computer'} · ${machine.status}${machine.separate ? ' · Separate' : ''}`}
          </Text>
        </View>
        {machine.readOnly ? <ReadOnlyChip /> : null}
        <Icon ios="info.circle" android="info" size={22} color={theme.colors.accentText} />
      </Pressable>
      {/* Past the grace window: the same message and Retry as the bar on home and in a Pane. */}
      {notice ? (
        <View style={styles.heroFooter}>
          <Text testID="settings-connection-notice" variant="footnote" tone="muted">{notice.message}</Text>
          {notice.canRetry ? (
            <Pressable testID="settings-retry-connection" accessibilityRole="button" accessibilityLabel="Retry now" hitSlop={8} onPress={retry}>
              <Text variant="footnote" tone="accent" style={styles.retry}>Retry now</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function openDetails(machine: Machine) {
  router.push({ pathname: '/machine/[key]', params: { key: machine.key } });
}

function DetailsButton({ machine }: { machine: Machine }) {
  const theme = useTheme();
  return (
    <Pressable
      testID={`settings-machine-details-${machine.name}`}
      accessibilityRole="button"
      accessibilityLabel={`${machine.name} details`}
      hitSlop={10}
      onPress={() => openDetails(machine)}
    >
      <Icon ios="info.circle" android="info" size={20} color={theme.colors.accentText} />
    </Pressable>
  );
}

/** The phone-wide alert switches: "On" while either is on. */
function NotificationsRow() {
  const preferences = usePushStore(state => state.preferences);
  return (
    <ListRow
      testID="settings-notifications"
      title="Notifications"
      value={preferences.needsInputEnabled || preferences.completedEnabled ? 'On' : 'Off'}
      leading={<RowIcon ios="bell" android="notifications" />}
      trailing="chevron"
      onPress={() => router.push('/settings/notifications')}
    />
  );
}

/** Kept on this phone: the keyboard's corrections in the terminal and chat boxes. */
function AutocorrectRow() {
  const theme = useTheme();
  const enabled = useAutocorrect(state => state.enabled);
  const setEnabled = useAutocorrect(state => state.setEnabled);
  return (
    <ListRow
      title="Autocorrect"
      leading={<RowIcon ios="textformat.abc.dottedunderline" android="spellcheck" />}
      trailing={(
        <Switch
          testID="settings-autocorrect"
          accessibilityLabel="Autocorrect"
          trackColor={{ true: theme.colors.accent, false: undefined }}
          value={enabled}
          onValueChange={setEnabled}
        />
      )}
    />
  );
}

/** Kept on this phone: the corner readout on a computer's screen. */
function ScreenReadoutRow() {
  const theme = useTheme();
  const enabled = useRemoteScreen(state => state.readout);
  const setReadout = useRemoteScreen(state => state.setReadout);
  return (
    <ListRow
      title="Speed readout"
      leading={<RowIcon ios="speedometer" android="speed" />}
      trailing={(
        <Switch
          testID="settings-screen-readout"
          accessibilityLabel="Speed readout on a computer's screen"
          trackColor={{ true: theme.colors.accent, false: undefined }}
          value={enabled}
          onValueChange={setReadout}
        />
      )}
    />
  );
}

/**
 * Kept on this phone, off until turned on: Return sends a chat message when no on-screen keyboard
 * is up. The app can't tell a hardware keyboard from a floating on-screen one, so the person says.
 */
function ReturnSendsRow() {
  const theme = useTheme();
  const enabled = useReturnSends(state => state.enabled);
  const setEnabled = useReturnSends(state => state.setEnabled);
  return (
    <ListRow
      title="Return sends"
      subtitle="In a chat, on a hardware keyboard"
      leading={<RowIcon ios="keyboard" android="keyboard" />}
      trailing={(
        <Switch
          testID="settings-return-sends"
          accessibilityLabel="Return sends, in a chat on a hardware keyboard"
          trackColor={{ true: theme.colors.accent, false: undefined }}
          value={enabled}
          onValueChange={setEnabled}
        />
      )}
    />
  );
}

/** Appearance, as on the desktop: follow the system with a theme for light and one for dark, or one theme. */
function AppearanceRows() {
  const theme = useTheme();
  const system = useColorScheme() === 'light' ? 'light' : 'dark';
  const appearance = useAppearancePreferences(state => state.appearance);
  const setFollowSystem = useAppearancePreferences(state => state.setFollowSystem);
  const follows = appearance.mode === 'system';
  const pick = (slot: AppearanceSlot) => router.push({ pathname: '/settings/theme', params: { slot } });
  return (
    <>
      <ListRow
        title="Follow system"
        titleLines={2}
        leading={<RowIcon ios="circle.lefthalf.filled" android="contrast" />}
        trailing={(
          <Switch
            testID="settings-follow-system"
            accessibilityLabel="Follow the system's light or dark setting"
            trackColor={{ true: theme.colors.accent, false: undefined }}
            value={follows}
            onValueChange={follow => setFollowSystem(follow, system)}
          />
        )}
      />
      {follows ? (
        <>
          <ListRow
            testID="settings-theme-light"
            title="Light theme"
            subtitle={system === 'light' ? 'Showing now' : undefined}
            value={getThemeLabel(appearance.light)}
            leading={<RowIcon ios="sun.max" android="light_mode" />}
            trailing="chevron"
            onPress={() => pick('light')}
          />
          <ListRow
            testID="settings-theme-dark"
            title="Dark theme"
            subtitle={system === 'dark' ? 'Showing now' : undefined}
            value={getThemeLabel(appearance.dark)}
            leading={<RowIcon ios="moon" android="dark_mode" />}
            trailing="chevron"
            onPress={() => pick('dark')}
          />
        </>
      ) : (
        <ListRow
          testID="settings-theme"
          title="Theme"
          value={getThemeLabel(appearance.theme)}
          leading={<RowIcon ios="paintpalette" android="palette" />}
          trailing="chevron"
          onPress={() => pick('theme')}
        />
      )}
    </>
  );
}

/**
 * Kept on this phone: what floats over content (the bottom island, the approval pager, sheets) draws
 * solid instead of as glass. Android has no system setting for it; on iOS the system's also counts.
 */
function ReduceTransparencyRow() {
  const theme = useTheme();
  const enabled = useDisplayPreferences(state => state.reduceTransparency);
  const setEnabled = useDisplayPreferences(state => state.setReduceTransparency);
  return (
    <ListRow
      title="Reduce transparency"
      titleLines={2}
      leading={<RowIcon ios="square.on.square" android="opacity" />}
      trailing={(
        <Switch
          testID="settings-reduce-transparency"
          accessibilityLabel="Reduce transparency"
          trackColor={{ true: theme.colors.accent, false: undefined }}
          value={enabled}
          onValueChange={setEnabled}
        />
      )}
    />
  );
}

/** UI scale and terminal font size, with the desktop's ranges and steps. */
function DisplayRows() {
  const uiScale = useDisplayPreferences(state => state.uiScale);
  const setUiScale = useDisplayPreferences(state => state.setUiScale);
  const fontSize = useDisplayPreferences(state => state.terminalFontSize);
  const setFontSize = useDisplayPreferences(state => state.setTerminalFontSize);
  return (
    <>
      <ListRow
        title="UI scale"
        // Wraps instead of truncating beside the stepper on a narrow phone at a large UI scale.
        titleLines={2}
        leading={<RowIcon ios="textformat.size" android="format_size" />}
        trailing={(
          <Stepper
            testID="settings-ui-scale"
            label="UI scale"
            value={`${uiScale.toFixed(1)}x`}
            canDecrease={uiScale > UI_SCALE.min}
            canIncrease={uiScale < UI_SCALE.max}
            onStep={steps => setUiScale(stepUiScale(uiScale, steps))}
          />
        )}
      />
      <ListRow
        title="Terminal font"
        titleLines={2}
        leading={<RowIcon ios="terminal" android="terminal" />}
        trailing={(
          <Stepper
            testID="settings-terminal-font"
            label="Terminal font size"
            value={`${fontSize}px`}
            canDecrease={fontSize > TERMINAL_FONT.min}
            canIncrease={fontSize < TERMINAL_FONT.max}
            onStep={steps => setFontSize(stepTerminalFont(fontSize, steps))}
          />
        )}
      />
    </>
  );
}

/** − value +, as the desktop's settings draw a stepped size. */
function Stepper({ testID, label, value, canDecrease, canIncrease, onStep }: {
  testID: string;
  label: string;
  value: string;
  canDecrease: boolean;
  canIncrease: boolean;
  onStep: (steps: number) => void;
}) {
  return (
    <View style={styles.stepper}>
      <StepButton testID={`${testID}-decrease`} label={`Decrease ${label.toLowerCase()}`} ios="minus" android="remove" enabled={canDecrease} onPress={() => onStep(-1)} />
      <Text testID={`${testID}-value`} variant="rowValue" tone="secondary" style={styles.stepValue}>{value}</Text>
      <StepButton testID={`${testID}-increase`} label={`Increase ${label.toLowerCase()}`} ios="plus" android="add" enabled={canIncrease} onPress={() => onStep(1)} />
    </View>
  );
}

function StepButton({ testID, label, ios, android, enabled, onPress }: {
  testID: string;
  label: string;
  ios: Parameters<typeof Icon>[0]['ios'];
  android: Parameters<typeof Icon>[0]['android'];
  enabled: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !enabled }}
      disabled={!enabled}
      hitSlop={6}
      onPress={onPress}
      style={({ pressed }) => [styles.stepButton, { backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.surfaceRaised, opacity: enabled ? 1 : 0.4 }]}
    >
      <Icon ios={ios} android={android} size={14} color={theme.colors.text} />
    </Pressable>
  );
}

function RowIcon({ ios, android }: { ios: Parameters<typeof Icon>[0]['ios']; android: Parameters<typeof Icon>[0]['android'] }) {
  const theme = useTheme();
  return <Icon ios={ios} android={android} size={20} color={theme.colors.textSecondary} />;
}

const styles = StyleSheet.create({
  hero: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 18, borderWidth: StyleSheet.hairlineWidth },
  heroText: { flex: 1, gap: 2 },
  heroName: { fontSize: 22, fontWeight: '700' },
  heroFooter: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 12, paddingHorizontal: 4, paddingTop: 6 },
  retry: { fontWeight: '600' },
  rowEnd: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  // Wide enough for "1.5x" and "24px" at any scale, so stepping never moves the buttons.
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stepValue: { minWidth: 48, textAlign: 'center', fontVariant: ['tabular-nums'] },
  stepButton: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  addTile: { width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
});
