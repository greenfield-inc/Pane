import * as Haptics from 'expo-haptics';
import { use, useEffect, useId, useSyncExternalStore } from 'react';

import { micState } from '@shared/voice/dictationMic';

import { ScreenFocus } from '@/daemon';
import { StripButton, useControlStrip } from '@/features/layout/ControlStrip';
import { useTheme } from '@/theme';

import { ColumnActive } from '../controller/focusContext';
import type { useVoiceDictation } from './useVoiceDictation';

type Voice = ReturnType<typeof useVoiceDictation>;

/** What the sidebar's mic shows and does: the dictation of the text box in use. */
interface SidebarMic {
  look: ReturnType<typeof micState>['look'];
  label: string;
  dimmed: boolean;
  press: (() => void) | null;
  options: (() => void) | null;
}

const offers = new Map<string, SidebarMic>();
const listeners = new Set<() => void>();
let current: SidebarMic | null = null;

function offer(id: string, mic: SidebarMic | null) {
  offers.delete(id);
  if (mic !== null) offers.set(id, mic);
  current = [...offers.values()].at(-1) ?? null;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * On the iPhone Duo a text box's mic lives in the sidebar (`StripMic`), not in the box's row. The box
 * in use (its screen in front, its side of a split focused) offers its dictation here and learns
 * whether to leave its own mic out. `shown` is whether the box would show a mic at all.
 */
export function useSidebarMic({ voice, blocked, shown = true, onSetup, onOptions }: { voice: Voice; blocked: boolean; shown?: boolean; onSetup: () => void; onOptions: () => void }): boolean {
  const id = useId();
  const strip = useControlStrip();
  const inUse = use(ScreenFocus) && use(ColumnActive);
  const offered = strip && inUse && shown;
  useEffect(() => {
    if (!offered) {
      offer(id, null);
      return;
    }
    const state = micState({ phase: voice.phase, loaded: voice.loaded, available: voice.available, blocked, recordingElsewhere: voice.recordingElsewhere });
    offer(id, {
      look: state.look,
      label: state.label,
      dimmed: state.dimmed,
      press: state.press === 'start' ? () => void voice.start() : state.press === 'stop' ? () => voice.toggle() : state.press === 'setup' ? onSetup : null,
      options: voice.phase === 'idle' && voice.loaded ? onOptions : null,
    });
  });
  useEffect(() => () => offer(id, null), [id]);
  return offered;
}

/** The sidebar's mic: starts and stops dictation into the text box in use; held, it opens the options. */
export function StripMic() {
  const { colors } = useTheme();
  const mic = useSyncExternalStore(subscribe, () => current);
  if (!mic) return null;
  const { press, options } = mic;
  return (
    <StripButton
      testID="strip-mic"
      ios={mic.look === 'stop' ? 'stop.fill' : 'mic'}
      android={mic.look === 'stop' ? 'stop' : 'mic'}
      label={mic.label}
      hint={options ? 'Hold for dictation options' : undefined}
      tint={mic.look === 'stop' ? colors.danger : mic.look === 'setup' ? colors.warning : undefined}
      disabled={mic.dimmed || (press === null && options === null)}
      onPress={() => {
        if (!press) return;
        void Haptics.impactAsync(mic.look === 'stop' ? Haptics.ImpactFeedbackStyle.Light : Haptics.ImpactFeedbackStyle.Medium);
        press();
      }}
      onLongPress={options ? () => {
        void Haptics.selectionAsync();
        options();
      } : undefined}
    />
  );
}
