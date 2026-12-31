import { useCallback } from 'react';
import { useAccountsStore } from '../../stores/accountsStore';
import { UndoToast } from '../ui/UndoToast';

/** Shown once after a switch, over whatever the person is looking at. */
export function AccountSwitchToast() {
  const switched = useAccountsStore(state => state.switched);
  const dismiss = useCallback(() => useAccountsStore.setState({ switched: null }), []);
  if (!switched) return null;
  return <UndoToast key={switched.key} message={switched.message} detail={switched.detail} durationMs={10_000} onDismiss={dismiss} onUndo={() => { dismiss(); switched.undo(); }} />;
}
