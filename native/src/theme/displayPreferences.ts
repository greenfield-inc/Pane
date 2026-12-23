import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import { parseTerminalFont, parseUiScale } from './display';

const UI_SCALE_KEY = 'display.uiScale';
const TERMINAL_FONT_KEY = 'display.terminalFontSize';
const REDUCE_TRANSPARENCY_KEY = 'display.reduceTransparency';

interface DisplayPreferences {
  uiScale: number;
  terminalFontSize: number;
  /** Glass draws as the theme's solid raised colour, and a screen that steps back is dimmed with a 92% scrim. */
  reduceTransparency: boolean;
  setUiScale(scale: number): void;
  setTerminalFontSize(size: number): void;
  setReduceTransparency(reduce: boolean): void;
}

/**
 * Settings › Display, kept on this device only (expo-secure-store, read synchronously so the
 * first frame already has them). The desktop and other phones keep their own.
 */
export const useDisplayPreferences = create<DisplayPreferences>(set => ({
  uiScale: parseUiScale(SecureStore.getItem(UI_SCALE_KEY)),
  terminalFontSize: parseTerminalFont(SecureStore.getItem(TERMINAL_FONT_KEY)),
  reduceTransparency: SecureStore.getItem(REDUCE_TRANSPARENCY_KEY) === '1',
  setUiScale: uiScale => {
    set({ uiScale });
    save(UI_SCALE_KEY, String(uiScale));
  },
  setTerminalFontSize: terminalFontSize => {
    set({ terminalFontSize });
    save(TERMINAL_FONT_KEY, String(terminalFontSize));
  },
  setReduceTransparency: reduceTransparency => {
    set({ reduceTransparency });
    save(REDUCE_TRANSPARENCY_KEY, reduceTransparency ? '1' : '0');
  },
}));

function save(key: string, value: string): void {
  void SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }).catch(() => undefined);
}
