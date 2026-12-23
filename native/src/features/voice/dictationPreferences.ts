import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import type { VoiceTranscriptionMode } from '@shared/types/voiceTranscription';

import { parseModePreference, parseSendOnStop } from './dictationRules';

const MODE_KEY = 'dictation.mode';
const SEND_ON_STOP_KEY = 'dictation.sendOnStop';

interface DictationPreferences {
  /** Live or Recorded, as picked in the mic's options; null records in the host's default mode. */
  mode: VoiceTranscriptionMode | null;
  /** Sends the text as soon as a recording ends cleanly, instead of leaving it in the box to review. */
  sendOnStop: boolean;
  setMode(mode: VoiceTranscriptionMode): void;
  setSendOnStop(sendOnStop: boolean): void;
}

/**
 * The mic's options (long-press), remembered on this device in expo-secure-store and read
 * synchronously so the first recording already uses them.
 */
export const useDictationPreferences = create<DictationPreferences>(set => ({
  mode: parseModePreference(SecureStore.getItem(MODE_KEY)),
  sendOnStop: parseSendOnStop(SecureStore.getItem(SEND_ON_STOP_KEY)),
  setMode: mode => {
    set({ mode });
    void SecureStore.setItemAsync(MODE_KEY, mode).catch(() => undefined);
  },
  setSendOnStop: sendOnStop => {
    set({ sendOnStop });
    void (sendOnStop ? SecureStore.setItemAsync(SEND_ON_STOP_KEY, 'true') : SecureStore.deleteItemAsync(SEND_ON_STOP_KEY)).catch(() => undefined);
  },
}));

/** Which box on screen is recording, by its dictation's id; null when none is. */
export const useDictationOwner = create<{ owner: string | null }>(() => ({ owner: null }));
