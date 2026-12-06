import type { DictationPhase } from '@shared/voice/dictationMic';
import type { VoiceTranscriptionMode } from '@shared/types/voiceTranscription';

/** What dictation says when the phone has no microphone access; the message line then offers Settings. */
export const MIC_PERMISSION_MESSAGE = 'Allow microphone access in Settings to dictate.';

/** The message line shows "Open Settings" beside Dismiss only for the microphone permission message. */
export function voiceMessageOpensSettings(message: string): boolean {
  return message === MIC_PERMISSION_MESSAGE;
}

/** "Send when I stop" sends only text that ended cleanly: a notice or an empty result leaves the box for review. */
export function shouldSendOnStop({ sendOnStop, text, notice }: { sendOnStop: boolean; text: string; notice: string | undefined }): boolean {
  return sendOnStop && !notice && text.trim().length > 0;
}

/** Below this width a composer row can't hold the recording timer beside its keys (a foldable's cover screen, a narrow column). */
const NARROW_ROW_WIDTH = 360;

/** A row narrower than 360 pt; 0, not measured yet, counts as wide. */
export function isNarrowRow(width: number): boolean {
  return width > 0 && width < NARROW_ROW_WIDTH;
}

/** The saved mode, or null for the host's default. */
export function parseModePreference(raw: string | null): VoiceTranscriptionMode | null {
  return raw === 'streaming' || raw === 'recorded' ? raw : null;
}

/** "Send when I stop" is off unless saved on. */
export function parseSendOnStop(raw: string | null): boolean {
  return raw === 'true';
}

/** The phone records one box at a time: `owner` is the box recording, or null. */
export function canStartDictation(owner: string | null, id: string): boolean {
  return owner === null || owner === id;
}

/** Another box is recording, so this one's mic waits. */
export function recordingElsewhere(owner: string | null, id: string): boolean {
  return owner !== null && owner !== id;
}

/** The owner after box `id` stops: only the recording box frees the microphone. */
export function releasedOwner(owner: string | null, id: string): string | null {
  return owner === id ? null : owner;
}

/** A box's text with dictated `words` added at its end, a space apart. */
export function joinDictation(draft: string, words: string): string {
  const kept = draft.trimEnd();
  return kept ? `${kept} ${words}` : words;
}

/**
 * Whether a terminal's "Send when I stop" may press Send: only while the tab that recorded is still the
 * open one (Send belongs to the open tab), and only for an agent. A plain shell would run the words as a command.
 */
export function dictationMaySend({ stillOpen, agent }: { stillOpen: boolean; agent: boolean }): boolean {
  return stillOpen && agent;
}

/** A chat whose agent has stopped draws no mic; a recording already running keeps its stop key. */
export function showsChatMic(stopped: boolean, phase: DictationPhase): boolean {
  return !stopped || phase !== 'idle';
}
