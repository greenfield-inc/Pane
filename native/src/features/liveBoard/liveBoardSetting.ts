import { create } from 'zustand';

import { secureStore } from '@/auth/secureStore';

import { liveBoardSupported, widgetsPlaced } from '../../../modules/pane-widgets';

/** Per phone: Settings › Notifications › Live Activity (iPhone) or Live Update (Android). */
const SETTING_KEY = 'pane.native.liveBoard';

interface LiveBoardSettingState {
  /** The person's switch. On by default (the live-activity plan's S-10). */
  on: boolean;
  /** This build and phone can show a board. False until checked, and on every build before the board's native package. */
  supported: boolean;
  setOn(on: boolean): void;
}

export const useLiveBoardSetting = create<LiveBoardSettingState>(set => ({
  on: true,
  supported: false,
  setOn: on => {
    set({ on });
    void secureStore.setItem(SETTING_KEY, on ? '1' : '0').catch(() => undefined);
  },
}));

// Read once at launch: whatever reads the setting waits for this, so a default never stands in for a switch turned off.
const loaded = Promise.all([
  secureStore.getItem(SETTING_KEY).catch(() => null),
  liveBoardSupported(),
]).then(([saved, supported]) => {
  useLiveBoardSetting.setState(state => ({ on: saved === null ? state.on : saved === '1', supported }));
}).catch(() => undefined);

/** Whether the board is to be shown: the switch is on and this build and phone can show one. */
export async function liveBoardOn(): Promise<boolean> {
  await loaded;
  const { on, supported } = useLiveBoardSetting.getState();
  return on && supported;
}

/**
 * Whether this phone wants its computers' silent pushes and the background refresh that builds
 * the snapshot: a widget is placed, Pane is on its Apple Watch, or the board is on (F-3).
 */
export async function silentUpdatesWanted(): Promise<boolean> {
  // A failed widget check rejects, as it did before the board: the callers keep what they had rather than read it as "no widget".
  const [widgets, board] = await Promise.all([widgetsPlaced(), liveBoardOn()]);
  // A phone whose board is on counts as a phone with a widget, or the board freezes when Pane leaves the foreground.
  return widgets || board;
}
