import { useEffect, useState } from 'react';
import { Alert, AppState, Linking, Platform, StyleSheet, Switch, View } from 'react-native';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { isReadOnlyProfile } from '@/auth/access';
import { useHostsStore } from '@/auth/hostsStore';
import { isDemoProfile } from '@/features/demo/demoHost';
import { useLiveBoardSetting } from '@/features/liveBoard/liveBoardSetting';
import { stopLiveBoard } from '@/features/liveBoard/liveBoardSync';
import { refreshWidgetsNow } from '@/features/widgets/widgetSync';
import { useTheme, type ThemeColors } from '@/theme';
import { ListRow, ListSection } from '@/ui';

import { liveBoardBlockedBy, type LiveBoardBlock } from '../../../modules/pane-widgets';

import type { PushSetupResult } from './registration';
import { requestPushRegistration, usePushStore } from './usePushSetup';

const SYSTEM_SETTINGS = Platform.OS === 'ios' ? 'iOS Settings' : 'Android Settings';
/** What each system calls the board (the live-activity plan's S-10). */
const BOARD_NAME = Platform.OS === 'ios' ? 'Live Activity' : 'Live Update';
const PUSH_KEY = Platform.OS === 'ios' ? 'Apple push key' : 'Firebase push key';

/** The phone-wide alert switches, then whether each saved computer can alert this phone. */
export function NotificationSettings() {
  const theme = useTheme();
  const profiles = useHostsStore(state => state.profiles).filter(profile => !isDemoProfile(profile));
  const preferences = usePushStore(state => state.preferences);
  const results = usePushStore(state => state.results);
  const setPreference = usePushStore(state => state.setPreference);
  const board = useLiveBoardSetting();
  const blocked = useBoardBlock(board.supported);

  if (profiles.length === 0) return null;

  const trackColor = { true: theme.colors.accent, false: undefined };
  return (
    <ListSection
      title="Notifications"
      footer="Your computers alert this phone when an agent needs input or finishes a turn. Alerts never include terminal output."
    >
      <ListRow
        title="Needs input"
        subtitle="An agent is waiting for you"
        trailing={<Switch testID="notifications-needs-input" trackColor={trackColor} value={preferences.needsInputEnabled} onValueChange={value => setPreference('needsInputEnabled', value)} />}
      />
      <ListRow
        title="Finished"
        subtitle="An agent completed its turn"
        trailing={<Switch testID="notifications-completed" trackColor={trackColor} value={preferences.completedEnabled} onValueChange={value => setPreference('completedEnabled', value)} />}
      />
      <ListRow
        title="Only when I’m away from my computer"
        titleLines={2}
        subtitle="Alerts wait until 30 seconds after you stop using it, or until it locks"
        subtitleLines={2}
        trailing={<Switch testID="notifications-only-when-away" trackColor={trackColor} value={preferences.onlyWhenAway} onValueChange={value => setPreference('onlyWhenAway', value)} />}
      />
      {board.supported && (
        <ListRow
          title={BOARD_NAME}
          subtitle={blocked ? BLOCKED[blocked] : 'Your agents at a glance on the Lock Screen while they work or wait'}
          subtitleLines={2}
          onPress={blocked ? () => void Linking.openSettings() : undefined}
          trailing={<Switch testID="notifications-live-board" trackColor={trackColor} value={board.on} onValueChange={value => setBoard(board.setOn, value)} />}
        />
      )}
      {profiles.map(profile => <ComputerRow key={profile.id} profile={profile} result={results[profile.id]} />)}
    </ListSection>
  );
}

/** Where to turn the board back on when the phone won't show it (the plan's "turned off" row). */
const BLOCKED: Record<LiveBoardBlock, string> = {
  notifications: `Off: Pane's notifications are off in ${SYSTEM_SETTINGS}`,
  channel: `Off: turn on Live progress in Pane's notifications in ${SYSTEM_SETTINGS}`,
  system: `Off in ${SYSTEM_SETTINGS}`,
};

/** Whether the phone itself keeps the board from showing, read again each time Pane comes back to the front. */
function useBoardBlock(supported: boolean): LiveBoardBlock | null {
  const [blocked, setBlocked] = useState<LiveBoardBlock | null>(null);
  useEffect(() => {
    if (!supported) return undefined;
    let live = true;
    const read = () => void liveBoardBlockedBy().then(next => {
      if (live) setBlocked(next);
    });
    read();
    const subscription = AppState.addEventListener('change', status => {
      if (status === 'active') read();
    });
    return () => {
      live = false;
      subscription.remove();
    };
  }, [supported]);
  return blocked;
}

/** Turning the board on or off changes whether the computers wake this phone, and whether it refreshes in the background. */
function setBoard(setOn: (on: boolean) => void, on: boolean): void {
  setOn(on);
  if (!on) void stopLiveBoard();
  requestPushRegistration();
  void refreshWidgetsNow();
}

function ComputerRow({ profile, result }: { profile: RemotePaneConnectionProfile; result: PushSetupResult | undefined }) {
  const theme = useTheme();
  const readOnly = isReadOnlyProfile(profile);
  const { summary, color, onPress } = present(profile, result, readOnly);
  return (
    <ListRow
      testID={`notifications-host-${profile.label}`}
      title={profile.label}
      subtitle={summary}
      subtitleLines={2}
      leading={<View style={styles.dotBox}><View style={[styles.dot, { backgroundColor: theme.colors[color] }]} /></View>}
      trailing={onPress ? 'chevron' : undefined}
      onPress={onPress}
    />
  );
}

function present(profile: RemotePaneConnectionProfile, result: PushSetupResult | undefined, readOnly: boolean): { summary: string; color: keyof ThemeColors; onPress?: () => void } {
  if (readOnly) return { summary: 'Read only, so it sends no alerts here', color: 'neutral' };
  if (!result) return { summary: 'Checking…', color: 'neutral' };
  switch (result.state) {
    case 'registered':
      // Through Pane's servers, alerts start once this phone hands the computer its grant.
      if (result.status.code === 'PUSH_AWAITING_PHONE') return { summary: result.status.message, color: 'warning', onPress: () => explain(profile, result.status.message) };
      return { summary: 'On', color: 'success' };
    case 'denied':
      return { summary: `Notifications are off in ${SYSTEM_SETTINGS}`, color: 'danger', onPress: () => void Linking.openSettings() };
    case 'unreachable':
      return { summary: 'Can’t reach this computer', color: 'warning', onPress: () => explain(profile, result.message) };
    case 'host-not-ready':
      if (result.provider === 'missing-config') {
        const summary = `No ${PUSH_KEY} on this computer. Load it in Settings › Integrations on any computer.`;
        return { summary, color: 'warning', onPress: () => explain(profile, summary) };
      }
      return { summary: result.message, color: 'warning', onPress: () => explain(profile, result.message) };
    case 'error':
      // A Pane from before codeless alerts refuses a phone that connected without a code.
      if (result.code === 'ERR_MOBILE_PUSH_PAIRING_REQUIRED' && profile.tailnetMachine) {
        const summary = 'Update Pane on this computer to get its alerts here.';
        return { summary, color: 'warning', onPress: () => explain(profile, summary) };
      }
      return { summary: result.message, color: 'danger', onPress: () => explain(profile, result.message) };
  }
}

/** The row holds two lines; the alert shows the whole message. */
function explain(profile: RemotePaneConnectionProfile, message: string): void {
  Alert.alert(profile.label, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Try Again', onPress: () => requestPushRegistration() },
  ]);
}

const styles = StyleSheet.create({
  dotBox: { width: 12, height: 12, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
