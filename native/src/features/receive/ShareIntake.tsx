import { router } from 'expo-router';
import { useEffect, useSyncExternalStore } from 'react';
import { Alert } from 'react-native';

import { onShare, takeShared } from '../../../modules/pane-content';
import { clearPendingShare, holdShare, onPendingShareChange, shareDestination } from './pendingShare';

/** How long a share waits for a composer after the person picked where it goes. */
const TAKE_WITHIN_MS = 20_000;

/**
 * Receives what another app shares into Pane (Android's Send): holds it and
 * opens **Send to**, where the person picks the Pane or Session it goes to.
 * Signed out there is nowhere to send it, so it says so. A share no composer
 * took (the tab it landed on has no text box, or never connected) is dropped with a message, so it
 * never turns up in a box opened later.
 */
export function ShareIntake({ signedIn }: { signedIn: boolean }) {
  useEffect(() => {
    let live = true;
    const receive = async () => {
      const shared = await takeShared().catch(() => null);
      if (!live || !shared) return;
      if (shared.error) Alert.alert('Some items were not added', shared.error);
      if (!shared.text.trim() && !shared.files.length) return;
      if (!signedIn) {
        Alert.alert('Connect a computer first', 'Pane sends what you share to an agent on your computer. Connect one, then share again.');
        return;
      }
      holdShare(shared);
      router.push('/share');
    };
    void receive();
    const subscription = onShare(() => void receive());
    return () => {
      live = false;
      subscription.remove();
    };
  }, [signedIn]);

  const awaiting = useSyncExternalStore(onPendingShareChange, shareDestination) !== null;
  useEffect(() => {
    if (!awaiting) return;
    const timer = setTimeout(() => {
      clearPendingShare();
      Alert.alert('Nothing was added', 'No message box took what you shared. Open a terminal or chat tab that is connected, then share again.');
    }, TAKE_WITHIN_MS);
    return () => clearTimeout(timer);
  }, [awaiting]);

  return null;
}
