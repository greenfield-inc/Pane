/**
 * Dictation on desktop, as the mic buttons see it. One recording runs at a
 * time, started by a mic, the Dictate key or a controller's R2
 * (controller/ControllerDictation.tsx, which owns the recording and writes
 * its state here). A mic reads this store to draw itself.
 */
import { create } from 'zustand';
import type { RemotePwaAffordances } from '../../../shared/types/remoteDaemon';
import type { VoiceTranscriptionMode } from '../../../shared/types/voiceTranscription';
import type { DictationHost, DictationPhase } from '../../../shared/voice/dictationMic';
import { API } from '../utils/api';

const PREFERENCE_KEYS = {
  mode: 'dictation_mode',
  sendOnStop: 'dictation_send_on_stop',
} as const;

export interface DictationProblem {
  text: string;
  /** The fix is a key in Settings › Integrations. */
  settings: boolean;
  /** The tab whose mic or key press raised it; null shows it in the bar at the bottom of the window. */
  panelId: string | null;
}

interface DictationState {
  /** The desktop dictation layer is mounted. The web client has none, so its chat tabs draw no mic. */
  ready: boolean;
  phase: DictationPhase;
  /** The tab the words go to; null while idle, or when they go to a plain text field. */
  panelId: string | null;
  /** Words the service has settled on. */
  heard: string;
  /** Words it may still change. */
  hearing: string;
  /** When the recording began listening, in epoch ms. */
  startedAt: number;
  problem: DictationProblem | null;
  /** What this machine can record with; null until it has been read. */
  host: DictationHost | null;
  /** This device's mode; null follows the host's default. */
  mode: VoiceTranscriptionMode | null;
  /** Send the text as soon as a recording ends, skipping the review in the box. */
  sendOnStop: boolean;
  /** Starts or stops dictation into `panelId`'s box, or into whatever has focus. */
  toggle: (panelId?: string) => void;
  dismiss: () => void;
}

export const useDictationStore = create<DictationState>(() => ({
  ready: false,
  phase: 'idle',
  panelId: null,
  heard: '',
  hearing: '',
  startedAt: 0,
  problem: null,
  host: null,
  mode: null,
  sendOnStop: false,
  toggle: () => undefined,
  dismiss: () => undefined,
}));

/** Reads which voice keys this machine has. A failed read counts as none, so the mic offers setup. */
export async function loadDictationHost(): Promise<DictationHost> {
  let host: DictationHost;
  try {
    const result: RemotePwaAffordances = await window.electronAPI.invoke('remote:pwa-affordances');
    host = { availableModes: result.voiceTranscription.availableModes, defaultMode: result.voiceTranscription.defaultMode };
  } catch {
    host = { availableModes: [], defaultMode: 'streaming' };
  }
  useDictationStore.setState({ host });
  return host;
}

function parseMode(value: string | null): VoiceTranscriptionMode | null {
  return value === 'streaming' || value === 'recorded' ? value : null;
}

export async function loadDictationPreferences(): Promise<void> {
  const [mode, sendOnStop] = await Promise.all([
    API.preferences.get(PREFERENCE_KEYS.mode),
    API.preferences.get(PREFERENCE_KEYS.sendOnStop),
  ]);
  useDictationStore.setState({ mode: parseMode(mode), sendOnStop: sendOnStop === 'true' });
}

export function setDictationMode(mode: VoiceTranscriptionMode): void {
  useDictationStore.setState({ mode });
  void API.preferences.set(PREFERENCE_KEYS.mode, mode);
}

export function setDictationSendOnStop(sendOnStop: boolean): void {
  useDictationStore.setState({ sendOnStop });
  void API.preferences.set(PREFERENCE_KEYS.sendOnStop, String(sendOnStop));
}
