import type { LaunchDraft } from './launchOutline';
import { showActionError } from '../stores/errorStore';

/**
 * Hands a message box's text to a chat tab once (T-132): what was typed into another machine's
 * Session while the window switched to it goes into that chat's own box there, with its caret,
 * focus, and an Enter pressed meanwhile, which the chat then sends once (as the launch outline's
 * box does, D-62). A chat that is already mounted takes it at once; otherwise the next one to mount
 * with that tab takes it. Each tab keeps its own waiting handover, so one never drops another's.
 *
 * An Enter carries an absolute deadline (`sendBy`): a chat that takes it later shows the text
 * unsent with why, never sends it late, and one that nobody takes by then tells the person
 * (review 1781 SF-4).
 */

const takers = new Map<string, (draft: LaunchDraft) => void>();
/** A handover no chat has taken yet, and the timer that says so once its Enter's deadline passes. */
interface WaitingDraft {
  draft: LaunchDraft;
  expiry?: ReturnType<typeof setTimeout>;
}

const waiting = new Map<string, WaitingDraft>();
const shownListeners = new Set<(panelId: string) => void>();

/** When the chat must have sent `draft`'s Enter by: its own deadline, or `defaultMs` from now. */
export function sendDeadline(draft: LaunchDraft, defaultMs: number): number {
  return draft.sendBy ?? Date.now() + defaultMs;
}

function take(panelId: string, taker: (draft: LaunchDraft) => void): void {
  const entry = waiting.get(panelId);
  if (!entry) return;
  waiting.delete(panelId);
  clearTimeout(entry.expiry);
  taker(entry.draft);
}

const takerListeners = new Set<(panelId: string) => void>();

/** Whether a live chat tab for `panelId` is mounted, so a handover reaches it now. */
export function chatDraftTakerMounted(panelId: string): boolean {
  return takers.has(panelId);
}

/** Calls `listener` with each live chat tab that mounts and can take a draft; returns the unsubscribe. */
export function onChatDraftTaker(listener: (panelId: string) => void): () => void {
  takerListeners.add(listener);
  return () => { takerListeners.delete(listener); };
}

/**
 * Where the files handed over with a draft are: none came, some are still being attached (copied
 * to the chat's machine), all are attached, or one could not be (refused, failed or removed).
 */
export type HandedFiles = 'none' | 'attaching' | 'attached' | 'failed';

/** The files a chat took with a handed-over draft, and how attaching them went. */
export interface HandoverFiles {
  files: readonly File[];
  state: HandedFiles;
  /** The names of those it could not attach, each with its reason shown above the box. */
  failed: string[];
  /** Attaching has begun (once the chat knew what it takes). */
  started: boolean;
  /** When the chat took the draft: one taken after its Enter's deadline leaves it unsent once the files are in. */
  takenAt: number;
}

/** Why a handed-over message with files stays unsent: one or more could not be attached, or was removed. */
export function handoverFilesNote(failed: readonly string[]): string {
  if (failed.length === 0) return 'Not sent: a file was removed before it was attached. Press Enter to send the message as it is now.';
  const names = failed.length === 1 ? failed[0] : `${failed.slice(0, -1).join(', ')} and ${failed[failed.length - 1]}`;
  return `Not sent: ${names} could not be attached. Your message waits here with the rest: attach ${failed.length === 1 ? 'it' : 'them'} again, or press Enter to send without.`;
}

/**
 * What a chat does next with an Enter handed to it (`launchSend`): send it now, keep waiting, or give up and why.
 * Files still copying hold the send without a deadline (each chip shows how far it has got); one
 * that could not be attached never lets the message go without it.
 */
export function pendingSendStep(pending: { until: number }, { edited, now, sendDisabled, linkUp, files = 'none' }: { edited: boolean; now: number; sendDisabled: boolean; linkUp: boolean; files?: HandedFiles }): 'send' | 'wait' | 'edited' | 'expired' | 'failed' {
  if (edited) return 'edited';
  if (files === 'failed') return 'failed';
  if (files === 'attaching') return 'wait';
  if (now > pending.until) return 'expired';
  // The window's link isn't up yet (a switch still restoring): main would refuse the send.
  if (sendDisabled || !linkUp) return 'wait';
  return 'send';
}

/** A handed-over text's note, and the text it is about. */
export interface DraftNote {
  text: string;
  note: string;
}

/** Each chat tab's note, so a remount of the chat (a reconnect redraws it) keeps showing it. */
const draftNotes = new Map<string, DraftNote>();

const noteListeners = new Map<string, Set<(note: DraftNote | null) => void>>();

/** Keeps `note` for the chat tab `panelId`, or forgets it (null), and tells the chat showing it. */
export function rememberDraftNote(panelId: string, note: DraftNote | null): void {
  if (note) draftNotes.set(panelId, note);
  else draftNotes.delete(panelId);
  for (const listener of noteListeners.get(panelId) ?? []) listener(note);
}

/** Calls `listener` with each note kept for `panelId` from now on; returns the unsubscribe. */
export function onDraftNote(panelId: string, listener: (note: DraftNote | null) => void): () => void {
  const listeners = noteListeners.get(panelId) ?? new Set();
  listeners.add(listener);
  noteListeners.set(panelId, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) noteListeners.delete(panelId);
  };
}

/** Whether every handed file has its own chip in `attached` (by name, each name as often as it was handed). */
export function everyFileAttached(handed: readonly { name: string }[], attached: readonly { name: string }[]): boolean {
  const left = new Map<string, number>();
  for (const { name } of attached) left.set(name, (left.get(name) ?? 0) + 1);
  return handed.every(({ name }) => {
    const count = left.get(name) ?? 0;
    left.set(name, count - 1);
    return count > 0;
  });
}

/** The note a chat tab showed before it remounted, if it still has one. */
export function rememberedDraftNote(panelId: string): DraftNote | null {
  return draftNotes.get(panelId) ?? null;
}

/** Whether the note on a handed-over text still applies: the box still holds that text, unsent. */
export function draftNoteStays(note: { text: string }, composerText: string): boolean {
  return composerText === note.text;
}

/** A chat tab that can take a handed-over draft; returns its cleanup. */
export function acceptChatDraft(panelId: string, taker: (draft: LaunchDraft) => void): () => void {
  takers.set(panelId, taker);
  take(panelId, taker);
  for (const listener of takerListeners) listener(panelId);
  return () => {
    if (takers.get(panelId) === taker) takers.delete(panelId);
  };
}

/** Gives `draft` to the chat tab `panelId`: now, or when it mounts. Each handover is taken once. */
export function handOverChatDraft(panelId: string, draft: LaunchDraft): void {
  const previous = waiting.get(panelId);
  if (previous) clearTimeout(previous.expiry);
  waiting.delete(panelId);
  const taker = takers.get(panelId);
  if (taker) {
    taker(draft);
    return;
  }
  const entry: WaitingDraft = { draft };
  if (draft.send && draft.sendBy !== undefined) {
    // Nobody took it in time: it stays waiting, unsent, and the person hears why now, not when the chat next shows.
    entry.expiry = setTimeout(() => {
      if (waiting.get(panelId) !== entry) return;
      entry.expiry = undefined;
      showActionError('Your message was not sent', 'The chat could not take it in time. It waits in that chat\'s message box: open the chat and press Enter to send it.');
    }, Math.max(0, draft.sendBy - Date.now()));
  }
  waiting.set(panelId, entry);
}

/** A live chat tab (not one shown read-only from another machine) painted its conversation. */
export function chatTabShown(panelId: string): void {
  for (const listener of shownListeners) listener(panelId);
}

/** Calls `listener` with each live chat tab that paints; returns the unsubscribe. */
export function onChatTabShown(listener: (panelId: string) => void): () => void {
  shownListeners.add(listener);
  return () => { shownListeners.delete(listener); };
}

const declinedListeners = new Set<(panelId: string, draft: LaunchDraft) => void>();

/**
 * The chat tab `panelId` did not take a handed-over draft: its own message box already holds a
 * different draft or attachments, which the handover would have replaced (or sent along, #1781
 * review F-1). Whoever handed it over keeps the text, unsent, for the person to move across.
 */
export function declineChatDraft(panelId: string, draft: LaunchDraft): void {
  for (const listener of declinedListeners) listener(panelId, draft);
}

/** Calls `listener` with each draft a chat tab declined; returns the unsubscribe. */
export function onChatDraftDeclined(listener: (panelId: string, draft: LaunchDraft) => void): () => void {
  declinedListeners.add(listener);
  return () => { declinedListeners.delete(listener); };
}

/**
 * Whether a handed-over draft would replace what the person left in this chat's message box: other
 * text, or attachments (restored or still being restored), which an Enter would send along.
 */
export function draftConflicts(incoming: string, box: { text: string; attachments: number }): boolean {
  if (box.attachments > 0) return true;
  const left = box.text.trim();
  return left !== '' && left !== incoming.trim();
}
