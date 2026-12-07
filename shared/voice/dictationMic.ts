/**
 * The dictation mic, the same on every surface: the phone's terminal and chat
 * composers, and the desktop's chat composer and terminal toolbar. Each draws
 * it with its own components; what it shows and what a press does come from here.
 */
import type { VoiceTranscriptionMode } from '../types/voiceTranscription';

export type DictationPhase = 'idle' | 'starting' | 'listening' | 'transcribing';

export interface MicSituation {
  phase: DictationPhase;
  /** The host has said which voice keys it has. */
  loaded: boolean;
  /** The host has the keys for at least one mode. */
  available: boolean;
  /** The box can't take text right now: a send is in flight, or the connection is down. */
  blocked: boolean;
  /** Another box on this screen is recording (a foldable's other column, another desktop tab). */
  recordingElsewhere: boolean;
}

export interface MicState {
  /** The mic; the mic with an amber dot; a red stop key; a spinner. */
  look: 'mic' | 'setup' | 'stop' | 'busy';
  dimmed: boolean;
  /** Its accessible name, and its tooltip on desktop. */
  label: string;
  /** What a press does, or null when it does nothing. */
  press: 'start' | 'stop' | 'setup' | null;
}

export function micState({ phase, loaded, available, blocked, recordingElsewhere }: MicSituation): MicState {
  if (phase === 'listening') return { look: 'stop', dimmed: false, label: 'Stop dictation', press: 'stop' };
  if (phase !== 'idle') return { look: 'busy', dimmed: false, label: phase === 'starting' ? 'Starting dictation' : 'Finishing dictation', press: null };
  if (!loaded) return { look: 'mic', dimmed: true, label: 'Dictate', press: null };
  const waiting = blocked || recordingElsewhere;
  if (!available) return { look: 'setup', dimmed: waiting, label: 'Set up dictation', press: waiting ? null : 'setup' };
  return { look: 'mic', dimmed: waiting, label: 'Dictate', press: waiting ? null : 'start' };
}

/** The box's text while listening: the draft, then the words heard so far. */
export function dictationPreview(draft: string, preview: string): string {
  if (!draft.trim()) return preview;
  return `${draft}${/\s$/.test(draft) ? '' : ' '}${preview}`;
}

/** What the host can record with: the modes it has keys for, and the one it prefers. */
export interface DictationHost {
  availableModes: readonly VoiceTranscriptionMode[];
  defaultMode: VoiceTranscriptionMode;
}

/** The mode a recording starts in: this device's choice, else the host's default, else any mode the host has a key for. */
export function pickDictationMode(chosen: VoiceTranscriptionMode | null, host: DictationHost): VoiceTranscriptionMode | null {
  if (chosen && host.availableModes.includes(chosen)) return chosen;
  if (host.availableModes.includes(host.defaultMode)) return host.defaultMode;
  return host.availableModes[0] ?? null;
}

export interface DictationModeRow {
  mode: VoiceTranscriptionMode;
  label: string;
  detail: string;
  selected: boolean;
  /** False when the host has no key for it: the row shows which key, and can't be picked. */
  available: boolean;
}

const MODE_ROWS: readonly { mode: VoiceTranscriptionMode; label: string; detail: string; needs: string }[] = [
  { mode: 'streaming', label: 'Live', detail: 'Words appear as you speak (Deepgram)', needs: 'Needs a Deepgram key' },
  { mode: 'recorded', label: 'Recorded', detail: 'Text appears after you stop (fal)', needs: 'Needs a fal key' },
];

/** The two modes for the mic's options, behind a long-press or a right-click. */
export function dictationModeRows(chosen: VoiceTranscriptionMode | null, host: DictationHost): DictationModeRow[] {
  const current = pickDictationMode(chosen, host);
  return MODE_ROWS.map(({ mode, label, detail, needs }) => {
    const available = host.availableModes.includes(mode);
    return { mode, label, detail: available ? detail : needs, selected: mode === current, available };
  });
}

/**
 * Dictated text for a terminal: one line, with every line break, tab and
 * other control character turned into a space. A terminal reads a line break
 * in pasted text as Enter, so two dictated paragraphs would run as two commands.
 */
export function dictationForTerminal(text: string): string {
  return text.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/ {2,}/g, ' ').trim();
}
