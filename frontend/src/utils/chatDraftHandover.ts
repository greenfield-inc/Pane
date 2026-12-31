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

/** What a chat does next with an Enter handed to it (`launchSend`): send it now, keep waiting, or give up and why. */
export function pendingSendStep(pending: { until: number }, { edited, now, sendDisabled, linkUp }: { edited: boolean; now: number; sendDisabled: boolean; linkUp: boolean }): 'send' | 'wait' | 'edited' | 'expired' {
  if (edited) return 'edited';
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

/** Keeps `note` for the chat tab `panelId`, or forgets it (null). */
export function rememberDraftNote(panelId: string, note: DraftNote | null): void {
  if (note) draftNotes.set(panelId, note);
  else draftNotes.delete(panelId);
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

/** Text typed into a remote terminal continuity preview while switching to that machine. */
export interface TerminalDraft {
  text: string;
  send: boolean;
  sendBy?: number;
}

interface WaitingTerminalDraft {
  draft: TerminalDraft;
  expiry?: ReturnType<typeof setTimeout>;
}

const terminalTakers = new Map<string, (draft: TerminalDraft) => void>();
const terminalWaiting = new Map<string, WaitingTerminalDraft>();
const terminalShownListeners = new Set<(panelId: string) => void>();
const terminalTakerListeners = new Set<(panelId: string) => void>();

/** Whether a live terminal tab for `panelId` is mounted and ready to receive handed-over input. */
export function terminalDraftTakerMounted(panelId: string): boolean {
  return terminalTakers.has(panelId);
}

/** Calls `listener` when a live terminal tab mounts and can accept handed-over input. */
export function onTerminalDraftTaker(listener: (panelId: string) => void): () => void {
  terminalTakerListeners.add(listener);
  return () => { terminalTakerListeners.delete(listener); };
}

/** Registers a live terminal panel as the target for handed-over remote switch input. */
export function acceptTerminalDraft(panelId: string, taker: (draft: TerminalDraft) => void): () => void {
  terminalTakers.set(panelId, taker);
  const entry = terminalWaiting.get(panelId);
  if (entry) {
    terminalWaiting.delete(panelId);
    clearTimeout(entry.expiry);
    taker(entry.draft);
  }
  for (const listener of terminalTakerListeners) listener(panelId);
  return () => {
    if (terminalTakers.get(panelId) === taker) terminalTakers.delete(panelId);
  };
}

/** Delivers `draft` to the live terminal panel `panelId`, now or as soon as it attaches. */
export function handOverTerminalDraft(panelId: string, draft: TerminalDraft): void {
  const previous = terminalWaiting.get(panelId);
  if (previous) clearTimeout(previous.expiry);
  terminalWaiting.delete(panelId);
  const taker = terminalTakers.get(panelId);
  if (taker) {
    taker(draft);
    return;
  }
  const entry: WaitingTerminalDraft = { draft };
  if (draft.send && draft.sendBy !== undefined) {
    entry.expiry = setTimeout(() => {
      if (terminalWaiting.get(panelId) !== entry) return;
      terminalWaiting.delete(panelId);
      showActionError('Your input was not sent', 'The terminal could not take it in time. Open the terminal and type it again.');
    }, Math.max(0, draft.sendBy - Date.now()));
  }
  terminalWaiting.set(panelId, entry);
}

/** A live terminal tab painted or restored its view. */
export function terminalPanelShown(panelId: string): void {
  for (const listener of terminalShownListeners) listener(panelId);
}

/** Calls `listener` when a live terminal tab finishes mounting/restoring. */
export function onTerminalPanelShown(listener: (panelId: string) => void): () => void {
  terminalShownListeners.add(listener);
  return () => { terminalShownListeners.delete(listener); };
}
