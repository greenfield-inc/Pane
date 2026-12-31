/**
 * Dictation on desktop, as the mic buttons see it. One recording runs at a
 * time, started by a mic, the Dictate key or a controller's R2
 * (controller/ControllerDictation.tsx, which owns the recording and writes
 * its state here). A mic reads this store to draw itself.
 */
import { create } from 'zustand';
import type { RemotePwaAffordances } from '../../../shared/types/remoteDaemon';
import type { VoiceStreamingFinalizeRequest, VoiceTranscriptionMode, VoiceTranscriptionRequest, VoiceTranscriptionResult } from '../../../shared/types/voiceTranscription';
import type { DictationHost, DictationPhase } from '../../../shared/voice/dictationMic';
import type { MicrophoneSettingsPage } from '../../../shared/voice/microphoneAccess';
import { API } from '../utils/api';
import { openDictationStream, type VoiceStreamSocket } from '../utils/dictationStreamSocket';

const PREFERENCE_KEYS = {
  mode: 'dictation_mode',
  sendOnStop: 'dictation_send_on_stop',
} as const;

/** Set once the mic with no voice key was hidden on this device. */
const SETUP_HIDDEN_KEY = 'pane-dictation-setup-hidden:v1';

function readSetupHidden(): boolean {
  try { return window.localStorage.getItem(SETUP_HIDDEN_KEY) === 'true'; } catch { return false; }
}

/**
 * A problem's way out, as the button beside its text: a key in Settings › Integrations, a page of
 * the system's own settings, or, once that page has been opened, another try.
 */
export type DictationProblemAction =
  | { kind: 'voice-settings'; label: string }
  | { kind: 'system-settings'; label: string; page: MicrophoneSettingsPage }
  | { kind: 'retry'; label: string };

export interface DictationProblem {
  text: string;
  /** The button that fixes it, before Dismiss; null when there is nothing to open. */
  action: DictationProblemAction | null;
  /** The tab whose mic or key press raised it; null shows it in the bar at the bottom of the window. */
  panelId: string | null;
}

interface DictationState {
  /** A dictation layer is mounted in this window (ControllerDictation.tsx); without one, no mic is drawn. */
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
  /** Send was pressed during this recording: its tab's message goes once the words are in. */
  sending: boolean;
  /** What this machine can record with; null until it has been read. */
  host: DictationHost | null;
  /** This device's mode; null follows the host's default. */
  mode: VoiceTranscriptionMode | null;
  /** Send the text as soon as a recording ends, skipping the review in the box. */
  sendOnStop: boolean;
  /** The mic with no voice key was hidden on this device: a chat shows no mic until this machine has a voice key. */
  setupHidden: boolean;
  /** Starts or stops dictation into `panelId`'s box, or into whatever has focus. */
  toggle: (panelId?: string) => void;
  /**
   * Send, pressed in `panelId`: ends the recording into that tab and sends once its words are in the box.
   * False when the tab has no recording, so the caller sends now.
   */
  finishAndSend: (panelId: string) => boolean;
  /** Ends `panelId`'s recording and throws its words away. */
  cancel: (panelId: string) => void;
  /** Runs the problem's action. */
  act: () => void;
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
  sending: false,
  host: null,
  mode: null,
  sendOnStop: false,
  setupHidden: readSetupHidden(),
  toggle: () => undefined,
  finishAndSend: () => false,
  cancel: () => undefined,
  act: () => undefined,
  dismiss: () => undefined,
}));

/** The computer that turns speech into text: this one over IPC, or the one a browser is connected to. */
export interface DictationTransport {
  affordances: () => Promise<Pick<RemotePwaAffordances, 'voiceTranscription'>>;
  transcribe: (request: VoiceTranscriptionRequest) => Promise<VoiceTranscriptionResult>;
  openStream: () => VoiceStreamSocket | Promise<VoiceStreamSocket>;
  finalize: (request: VoiceStreamingFinalizeRequest) => Promise<VoiceTranscriptionResult>;
  /** Pane's Settings and the system's open from this window; a problem's button needs that. */
  opensSettings: boolean;
}

function desktopTransport(opensSettings: boolean): DictationTransport {
  return {
    affordances: () => window.electronAPI.invoke('remote:pwa-affordances'),
    transcribe: request => window.electronAPI.invoke('voice:transcribe', request),
    openStream: () => openDictationStream(window.electronAPI.dictationStream),
    finalize: request => window.electronAPI.invoke('voice:finalize-streaming', request),
    opensSettings,
  };
}

/** The main window's. */
const MAIN_WINDOW_DICTATION = desktopTransport(true);
/** A pop-up approval's window: the same computer, but Settings opens only in the main window. */
export const POPUP_DICTATION = desktopTransport(false);

let transport = MAIN_WINDOW_DICTATION;

export function dictationTransport(): DictationTransport {
  return transport;
}

export function installDictationTransport(next: DictationTransport): void {
  transport = next;
  useDictationStore.setState({ host: null });
}

/** Hides the mic on this device until there is a voice key; blocked storage keeps it hidden until reload. */
export function hideDictationSetup(): void {
  useDictationStore.setState({ setupHidden: true });
  try { window.localStorage.setItem(SETUP_HIDDEN_KEY, 'true'); } catch { /* until reload */ }
}

let hostReads = 0;

/**
 * Reads which voice keys this machine has. A failed read keeps what was known; with nothing known it
 * counts as none, so the mic offers setup. Only the newest of several reads in flight is applied.
 */
export async function loadDictationHost(): Promise<DictationHost> {
  const read = ++hostReads;
  let host: DictationHost;
  try {
    const result = await transport.affordances();
    host = { availableModes: result.voiceTranscription.availableModes, defaultMode: result.voiceTranscription.defaultMode };
  } catch {
    // A new object either way: a start waiting on this read learns that it has finished.
    host = { ...(useDictationStore.getState().host ?? { availableModes: [], defaultMode: 'streaming' }) };
  }
  if (read === hostReads) useDictationStore.setState({ host });
  return useDictationStore.getState().host ?? host;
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

/** The choice already applies in this window; a failed save only means it is not remembered. */
function savePreference(key: string, value: string): void {
  API.preferences.set(key, value).catch(reason => console.warn('[dictation] could not save a preference', reason));
}

export function setDictationMode(mode: VoiceTranscriptionMode): void {
  useDictationStore.setState({ mode });
  savePreference(PREFERENCE_KEYS.mode, mode);
}

export function setDictationSendOnStop(sendOnStop: boolean): void {
  useDictationStore.setState({ sendOnStop });
  savePreference(PREFERENCE_KEYS.sendOnStop, String(sendOnStop));
}
