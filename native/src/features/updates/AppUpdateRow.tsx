import * as Clipboard from 'expo-clipboard';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { useState } from 'react';
import { Dimensions, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/theme';
import { Icon, ListRow, toastFailure } from '@/ui';

import { describeWindow } from '../duo/duoLayout';
import { useWideLayout } from '../layout/wideLayout';

import { describeUpdateRow } from './updateRow';

// Tapping the row checks for an update now, which answers "did my merge reach
// this phone yet?". A downloaded update applies at the next cold start, or
// right away through Restart to update.
// The dev client reports expo-updates as enabled, but Metro serves the
// JavaScript there.
const updatesEnabled = Updates.isEnabled && !__DEV__;

export function AppUpdateRow() {
  const theme = useTheme();
  const { currentlyRunning, isChecking, isDownloading, isUpdatePending, checkError, downloadError } = Updates.useUpdates();
  const row = describeUpdateRow({
    version: Constants.expoConfig?.version ?? '?',
    updatesEnabled,
    isEmbeddedLaunch: currentlyRunning.isEmbeddedLaunch,
    updateId: currentlyRunning.updateId,
    createdAt: currentlyRunning.createdAt,
    isChecking,
    isDownloading,
    isUpdatePending,
    failed: Boolean(checkError ?? downloadError),
  });

  // A long press shows what this window reports and the layout it picks, and copies it.
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const laidOut = useWideLayout(state => state.window);
  const wide = useWideLayout(state => state.wide);
  const [shown, setShown] = useState<string>();
  const showWindow = () => {
    const line = describeWindow(laidOut, Dimensions.get('screen'), window.scale, insets, wide);
    setShown(line);
    void Clipboard.setStringAsync(line).catch(() => undefined);
  };

  const checkNow = async () => {
    // Failures land in checkError and downloadError, which the row shows.
    const check = await Updates.checkForUpdateAsync().catch(() => null);
    if (check?.isAvailable) await Updates.fetchUpdateAsync().catch(() => null);
  };

  if (row.kind === 'restart') {
    return (
      <ListRow
        testID="settings-app-restart"
        title={row.title}
        subtitle={row.subtitle}
        leading={<Icon ios="arrow.clockwise.circle.fill" android="refresh" size={20} color={theme.colors.accentText} />}
        onPress={() => void Updates.reloadAsync().catch(() => toastFailure(
          'Couldn’t restart into the update',
          'Pane kept running the current version. Close Pane and open it again to use the update.',
        ))}
      />
    );
  }
  return (
    <ListRow
      testID="settings-app-version"
      title={row.title}
      subtitle={shown ?? (row.kind === 'version' ? row.subtitle : undefined)}
      subtitleLines={0}
      onPress={updatesEnabled && row.kind === 'version' ? () => void checkNow() : undefined}
      onLongPress={showWindow}
    />
  );
}
