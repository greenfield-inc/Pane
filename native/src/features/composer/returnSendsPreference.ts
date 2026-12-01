import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

const ON_KEY = 'composer.returnSends';

interface ReturnSendsState {
  /** Return sends a chat message when no on-screen keyboard is up. Off until turned on. */
  enabled: boolean;
  setEnabled(enabled: boolean): void;
}

/**
 * Settings > General > "Return sends on a hardware keyboard", remembered on this device
 * (expo-secure-store, read synchronously so the first frame already has it). Off by default:
 * the app can't tell a hardware keyboard from a floating on-screen one (`hardwareKeyboard.ts`).
 */
export const useReturnSends = create<ReturnSendsState>(set => ({
  enabled: SecureStore.getItem(ON_KEY) === 'true',
  setEnabled: enabled => {
    set({ enabled });
    void (enabled ? SecureStore.setItemAsync(ON_KEY, 'true') : SecureStore.deleteItemAsync(ON_KEY)).catch(() => undefined);
  },
}));
