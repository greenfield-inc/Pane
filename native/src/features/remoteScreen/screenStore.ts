import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import type { RemoteScreenEndReason, RemoteScreenSharpness } from '@shared/types/remoteScreen';

import type { ScreenCard, ScreenRouteName } from './screenSession';

const READOUT_KEY = 'remoteScreen.readout';

interface RemoteScreenState {
  /** Bumped by the screen button; the layer opens the screen of the computer the phone is on. */
  request: number;
  /** A screen is open, waiting for setup, or reconnecting. */
  open: boolean;
  phase: 'opening' | 'setup' | 'live' | 'lost';
  mode: 'full' | 'mini';
  card: ScreenCard | null;
  /** 1 is the whole screen; the faint button shows more as "2×". */
  zoom: number;
  route: ScreenRouteName;
  sharpness: RemoteScreenSharpness;
  /** The picture's shape, for the minimized picture. */
  aspect: number;
  /** How each computer's last screen ended, by profile id: a closed lid says so when it is then asleep. */
  lastEnd: Record<string, RemoteScreenEndReason>;
  /** The corner readout (delay, pictures a second, route), for tuning. Kept on this phone. */
  readout: boolean;
  setReadout(on: boolean): void;
}

export const useRemoteScreen = create<RemoteScreenState>(set => ({
  request: 0,
  open: false,
  phase: 'opening',
  mode: 'full',
  card: null,
  zoom: 1,
  route: 'relay',
  sharpness: 'full',
  aspect: 16 / 10,
  lastEnd: {},
  readout: SecureStore.getItem(READOUT_KEY) === 'true',
  setReadout: on => {
    set({ readout: on });
    void (on ? SecureStore.setItemAsync(READOUT_KEY, 'true') : SecureStore.deleteItemAsync(READOUT_KEY)).catch(() => undefined);
  },
}));

/** The screen button: opens the screen, or brings a minimized one back. */
export function pressScreenButton(): void {
  const state = useRemoteScreen.getState();
  if (state.open && state.mode === 'mini') useRemoteScreen.setState({ mode: 'full' });
  else if (!state.open) useRemoteScreen.setState({ request: state.request + 1, card: null });
}
