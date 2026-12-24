import { router } from 'expo-router';
import { useEffect, useSyncExternalStore } from 'react';

import { Text } from '@/ui';

import { RecentPicker } from '../controller/RecentSheet';
import { clearPendingShare, onPendingShareChange, peekPendingShare, sendShareTo, shareDestination } from './pendingShare';
import { sharedLabel } from './received';
import { useLastTabs } from '../terminal/useLastTabs';

/**
 * **Send to**: where what another app shared into Pane goes. Picking a Pane or
 * Session opens it, and the message box of the tab that shows takes the text
 * and the files, unsent. Closing the sheet without picking drops the share.
 */
export function ShareSheet() {
  const shared = useSyncExternalStore(onPendingShareChange, peekPendingShare);
  useEffect(() => () => {
    if (shareDestination() === null) clearPendingShare();
  }, []);
  // Opened with nothing to send (a restored route): there is nothing to pick for.
  useEffect(() => {
    if (!shared) router.back();
  }, [shared]);
  const text = shared?.text.trim();
  return (
    <RecentPicker title="Send to" testID="share-sheet" empty="Open a Pane on this phone first, then share again." onPick={row => {
      const id = row.type === 'pane' ? row.pane.id : row.session.id;
      // It needs a message box, so what opens is the chat or the desktop's tab, not the page, diff or files it was left on.
      useLastTabs.getState().record(row.machineKey, id, null);
      sendShareTo(id);
    }}>
      {shared ? (
        <Text testID="share-summary" variant="body" tone="secondary" numberOfLines={3}>
          {text ? `${sharedLabel(shared)}: ${text}` : sharedLabel(shared)}. It goes into the message box, unsent.
        </Text>
      ) : null}
    </RecentPicker>
  );
}
