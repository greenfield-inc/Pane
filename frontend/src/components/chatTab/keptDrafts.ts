import type { Attachment as ComposerAttachment, CreateAttachment } from '@assistant-ui/react';
import type { AgentChatReceipt } from '../../../../shared/types/agentChat';
import type { ChatTabViewer } from '../../../../shared/chatTabViewer';
import { IndexedDbDrafts, type DraftMark, type DraftMessage, type DraftStorage, type SavedAttachment, type SavedDraft } from './chatDraftStorage';

/** How long typing goes on before it is saved, so a keystroke itself only starts a timer. */
const SAVE_MS = 200;
/** A pasted megabyte is saved less often. */
const LONG_TEXT = 100_000;
const SAVE_LONG_MS = 1000;
/** The largest file whose bytes are kept while it has no copy on the chat's machine yet. */
const MAX_KEPT_FILE_BYTES = 50 * 1024 * 1024;
/** A send waits this long at most for its ID to be saved. */
const SEND_WAITS_MS = 250;
/** A move to another Pane deletes the tab and creates it again at once; only a tab still gone by then was closed. */
const CLOSED_AFTER_MS = 500;
/** When the host is asked again whether it took a message, while it can't be reached. */
const ASK_AGAIN_MS = [0, 500, 1500, 3000];
/** How long one such question may go unanswered. */
const ASK_FOR_MS = 3000;

/** Where a chat shown in this window runs, and what its host can say about its draft. */
export interface DraftPlace {
  machine: string;
  paneId: string;
  panelId: string;
  receipt: (operationId: string) => Promise<AgentChatReceipt | undefined>;
  /** Whether a file copied there is still there; undefined when the host can't say. */
  fileExists: (path: string) => Promise<boolean | undefined>;
}

/** The parts of a draft kept beside the viewer's own text, read and replaced as one. */
export interface DraftParts {
  attachments(viewer: ChatTabViewer): readonly ComposerAttachment[];
  /** What left the box with the send still on its way; whatever else is in the box came later. */
  sent(viewer: ChatTabViewer): SentMessage | undefined;
  setAttachments(viewer: ChatTabViewer, attachments: readonly ComposerAttachment[]): void;
  marks(viewer: ChatTabViewer, text: string): DraftMark[];
  setMarks(viewer: ChatTabViewer, text: string, marks: DraftMark[]): void;
}

export interface SentMessage { text: string; attachments: readonly ComposerAttachment[] }

/** The part of `draft` typed, dictated or handed over after `sent` left. */
export function textSince(sent: string, draft: string): string {
  return draft.startsWith(sent) ? draft.slice(sent.length).trimStart() : draft;
}

export interface KeptDraftState {
  /** Changes each time saved text or files are put in the box. */
  filled: number;
  /** An older unsent message waits for the one in the box to be sent. */
  olderWaits: boolean;
  /** Saved files are still on their way back into the box. */
  filesDue: boolean;
  /** Restored text whose send nobody could confirm: the host did not answer. */
  unsure?: string;
  /** Attachments that could not be brought back, by name, until dismissed or sent without. */
  missing: readonly string[];
}

export const NOTHING_KEPT: KeptDraftState = { missing: [], filled: 0, olderWaits: false, filesDue: false };

interface KeptChat {
  key: string;
  place: DraftPlace;
  /** False until the saved messages were read and the host was asked about their sends: until then none goes into the box. */
  restored: boolean;
  closed: boolean;
  /** Saved attachments not back in the box yet, and the one on its way. */
  due: SavedAttachment[];
  loading?: SavedAttachment;
  /** The saved messages not in the box, in the order they come back. Each stays whole: none joins or replaces another. */
  waiting: DraftMessage[];
  /** The message in the box whose send nobody could confirm: asked about again after a restart. Forgotten at its first change (`stillUnconfirmed`). */
  unconfirmed?: { operationId: string; text: string; files: ReadonlySet<string> };
  missing: readonly string[];
  /** Files whose bytes are with the saved draft. */
  stored: Set<string>;
  refused: Set<string>;
  /** Bytes of files in `waiting`, for when storage refuses them. */
  held: Map<string, File>;
  timer?: ReturnType<typeof setTimeout>;
  written: Promise<void>;
  state: KeptDraftState;
}

/** Images put back from a saved draft: the chat took each as an image before, so it does again before its agent is up. */
export const restoredImages = new WeakSet<File>();

const isEmpty = (message: DraftMessage) => !message.text.trim() && !message.attachments.length;
const pathOf = (attachment: ComposerAttachment) => attachment.type === 'file' ? attachment.content?.flatMap(part => part.type === 'text' ? [part.text] : [])[0] : undefined;

/** `messages` after the host was asked about their sends: without those it took, and without a doubt about those it never did. */
function answered(messages: readonly DraftMessage[], answers: ReadonlyMap<string, boolean | undefined>): DraftMessage[] {
  return messages.flatMap(message => {
    const delivered = message.sending ? answers.get(message.sending) : undefined;
    if (delivered) return [];
    return [delivered === false ? { ...message, sending: undefined } : message];
  });
}

/**
 * Keeps each chat's unsent message on this computer through a quit, an update, a reload or a
 * crash, and puts it back in that chat's box, never sending it. A chat is its machine and its tab
 * together: two machines can have tabs with one ID.
 *
 * The viewer and `DraftParts` stay the draft's one live copy; this only follows them. Storage that
 * is full, blocked or slow costs the keeping, never the box.
 */
export class KeptDrafts {
  private readonly chats = new WeakMap<ChatTabViewer, KeptChat>();
  private readonly shown = new Map<string, ChatTabViewer>();
  private readonly saved = new Map<string, SavedDraft>();
  /** Those of `saved` that reached the disk: one no longer there was sent, emptied or closed in another window. */
  private readonly onDisk = new Set<string>();
  private readonly fileIds = new WeakMap<File, string>();
  private readonly listeners = new Set<() => void>();
  private readonly closing = new Map<string, ReturnType<typeof setTimeout>>();
  /** Machines forgotten in another window, for as long as this one is open. */
  private readonly notKept = new Set<string>();
  private opened = false;
  private readonly opening: Promise<void>;

  constructor(private readonly storage: DraftStorage, private readonly parts: DraftParts) {
    this.opening = storage.load().then(drafts => {
      for (const draft of drafts) { this.saved.set(draft.key, draft); this.onDisk.add(draft.key); }
      this.opened = true;
    });
    this.opening.catch(() => console.warn('[ChatDrafts] Unsent messages can\'t be kept through a restart: this computer\'s storage did not open.'));
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  state(viewer: ChatTabViewer): KeptDraftState { return this.chats.get(viewer)?.state ?? NOTHING_KEPT; }

  /** `viewer` shows the chat at `place`: its saved message goes into its empty box, once per run of Pane. */
  show(viewer: ChatTabViewer, place: DraftPlace): void {
    if (this.notKept.has(place.machine)) return;
    const key = JSON.stringify([place.machine, place.panelId]);
    const known = this.chats.get(viewer);
    if (known?.key === key && !known.closed) {
      known.place = place;
      this.bringBackWaiting(viewer, known);
      return;
    }
    if (known && known.key !== key) this.leave(viewer, known);
    const chat: KeptChat = {
      key, place, restored: false, closed: false, waiting: [], due: [], missing: [], stored: new Set(), refused: new Set(), held: new Map(), written: Promise.resolve(), state: NOTHING_KEPT,
    };
    this.chats.set(viewer, chat);
    this.shown.set(key, viewer);
    viewer.onDraftChange = () => this.changed(viewer);
    // As soon as it can be, so the box is hardly seen empty first.
    if (this.opened) this.read(viewer, chat);
    else void this.opening.then(() => { if (this.chats.get(viewer) === chat && !chat.closed) this.read(viewer, chat); }, () => undefined);
  }

  /** The same tab ID on another machine is another chat: this one's message stays with its own. */
  private leave(viewer: ChatTabViewer, chat: KeptChat): void {
    void this.write(viewer, chat);
    this.shown.delete(chat.key);
    this.chats.delete(viewer);
    viewer.onDraftChange = undefined;
    this.parts.setAttachments(viewer, []);
    this.parts.setMarks(viewer, '', []);
    viewer.setPendingDelivery(undefined);
    viewer.setDraft('');
  }

  /** The chat's saved messages all wait at first, so whatever is typed before they can be shown is saved ahead of them. */
  private read(viewer: ChatTabViewer, chat: KeptChat): void {
    const saved = this.saved.get(chat.key);
    chat.waiting = saved?.messages ?? [];
    chat.missing = saved?.missing ?? [];
    chat.stored = new Set(chat.waiting.flatMap(({ attachments }) => attachments).filter(({ path, lost }) => !path && !lost).map(({ id }) => id));
    if (!this.onDisk.has(chat.key)) { this.askThenRestore(viewer, chat); return; }
    void this.storage.keys().then(keys => keys.includes(chat.key), () => true).then(still => {
      if (this.chats.get(viewer) !== chat || chat.closed) return;
      if (!still) { chat.waiting = []; chat.missing = []; chat.stored.clear(); }
      this.askThenRestore(viewer, chat);
    });
  }

  /** Puts the saved messages back once the host has said which of them it took. */
  private askThenRestore(viewer: ChatTabViewer, chat: KeptChat): void {
    const sends = chat.waiting.flatMap(({ sending }) => sending ?? []);
    if (!sends.length) { this.restore(viewer, chat); return; }
    this.changed(viewer);
    void Promise.all(sends.map(async (sending): Promise<[string, boolean | undefined]> => [sending, await this.delivered(chat, sending)])).then(asked => {
      if (this.chats.get(viewer) !== chat || chat.closed) return;
      const answers = new Map(asked);
      // Files missing from a message the host turned out to have are missed no more.
      if (answers.get(chat.waiting[0].sending ?? '')) chat.missing = [];
      chat.waiting = answered(chat.waiting, answers);
      this.restore(viewer, chat);
    });
  }

  /** Whether the host took the send Pane closed on; undefined when it can't be asked. */
  private async delivered(chat: KeptChat, operationId: string): Promise<boolean | undefined> {
    for (const wait of ASK_AGAIN_MS) {
      if (wait) await new Promise(resolve => { setTimeout(resolve, wait); });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // Any receipt means it is in the conversation or its queue, also when its turn then failed.
        return !!await Promise.race([
          chat.place.receipt(operationId),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('No answer.')), ASK_FOR_MS); }),
        ]);
      } catch {
        // Not connected yet.
      } finally {
        clearTimeout(timer);
      }
    }
    return undefined;
  }

  /** The first message goes into the box, unless something was typed, attached or handed over meanwhile: that keeps the box. */
  private restore(viewer: ChatTabViewer, chat: KeptChat): void {
    chat.restored = true;
    const [first, ...others] = chat.waiting;
    if (first && this.boxHasOnly(viewer, chat, first.text)) {
      chat.waiting = others;
      this.fill(viewer, chat, first);
    } else this.bringBackWaiting(viewer, chat);
    this.publish(chat);
    this.changed(viewer);
  }

  /** The same text is in the box already: the saved message is that one. */
  private boxHasOnly(viewer: ChatTabViewer, chat: KeptChat, text: string): boolean {
    const { draft, pendingDelivery } = viewer.snapshot();
    return !!text.trim() && !pendingDelivery && draft.trim() === text.trim() && !this.attached(viewer, chat).length;
  }

  private fill(viewer: ChatTabViewer, chat: KeptChat, message: DraftMessage): void {
    chat.unconfirmed = message.sending ? { operationId: message.sending, text: message.text, files: new Set(message.attachments.map(({ id }) => id)) } : undefined;
    chat.due = [...chat.due, ...message.attachments];
    if (message.text) {
      this.parts.setMarks(viewer, message.text, message.marks);
      viewer.setDraft(message.text);
    }
    this.publish(chat, { filled: chat.state.filled + 1, unsure: message.sending ? message.text : undefined });
  }

  private boxIsEmpty(viewer: ChatTabViewer, chat: KeptChat): boolean {
    return !viewer.snapshot().pendingDelivery && !viewer.snapshot().draft.trim() && !this.parts.attachments(viewer).length && !chat.due.length && !chat.loading;
  }

  private bringBackWaiting(viewer: ChatTabViewer, chat: KeptChat): void {
    if (!chat.restored || !chat.waiting.length || !this.boxIsEmpty(viewer, chat)) return;
    const [next, ...waiting] = chat.waiting;
    chat.waiting = waiting;
    this.fill(viewer, chat, next);
    this.changed(viewer);
  }

  /** The draft in the box makes way for a text handed to this chat, and comes back once that is sent. False when it can't be kept. */
  setAside(viewer: ChatTabViewer): boolean {
    const chat = this.chats.get(viewer);
    if (!chat?.restored || chat.closed || viewer.snapshot().pendingDelivery) return false;
    const messages = this.inBox(viewer, chat);
    for (const attachment of this.parts.attachments(viewer)) {
      const id = attachment.file && this.fileIds.get(attachment.file);
      if (id && attachment.file) chat.held.set(id, attachment.file);
    }
    chat.due = [];
    chat.loading = undefined;
    this.parts.setAttachments(viewer, []);
    chat.waiting = [...messages, ...chat.waiting];
    this.publish(chat);
    this.changed(viewer);
    return true;
  }

  /** The host took the message: its saved copy goes now, and an older one waiting comes into the box. */
  sent(viewer: ChatTabViewer): void {
    const chat = this.chats.get(viewer);
    if (!chat) return;
    chat.missing = [];
    chat.unconfirmed = undefined;
    this.publish(chat);
    this.bringBackWaiting(viewer, chat);
    void this.write(viewer, chat);
  }

  /** The next saved file to put back, which stays part of the draft until `fileIsBack`. */
  nextFile(viewer: ChatTabViewer): SavedAttachment | undefined {
    const chat = this.chats.get(viewer);
    if (!chat || chat.loading) return undefined;
    chat.loading = chat.due.shift();
    return chat.loading;
  }

  /** What to attach again for `saved`; undefined when it is gone. */
  async openFile(viewer: ChatTabViewer, saved: SavedAttachment): Promise<File | CreateAttachment | undefined> {
    const chat = this.chats.get(viewer);
    if (!chat) return undefined;
    const { id, type, name, contentType, path } = saved;
    if (path) {
      const exists = await chat.place.fileExists(path).catch(() => undefined);
      return exists === false ? undefined : { id, type, name, contentType, content: [{ type: 'text', text: path }] };
    }
    const stored = chat.held.get(id) ?? (saved.lost ? undefined : await this.storage.file(chat.key, id).catch(() => undefined));
    // Read now: a saved file whose bytes are gone from disk fails here, not when it is sent.
    const bytes = await stored?.arrayBuffer().catch(() => undefined);
    if (!bytes) return undefined;
    const file = new File([bytes], name, { type: contentType });
    this.fileIds.set(file, id);
    if (type === 'image') restoredImages.add(file);
    return file;
  }

  /** Whether `saved` is still wanted: its draft was not set aside while it was read. */
  isDue(viewer: ChatTabViewer, saved: SavedAttachment): boolean { return this.chats.get(viewer)?.loading === saved; }

  /** `saved` could not be read: the chat says so, also after another restart. */
  fileIsMissing(viewer: ChatTabViewer, saved: SavedAttachment): void {
    const chat = this.chats.get(viewer);
    if (chat?.loading === saved) chat.missing = [...chat.missing, saved.name];
    this.fileIsBack(viewer, saved);
  }

  /** The chat said its `unsure` text may have been sent: once is enough. */
  unsureSaid(viewer: ChatTabViewer): void {
    const chat = this.chats.get(viewer);
    if (chat?.state.unsure !== undefined) this.publish(chat, { unsure: undefined });
  }

  dismissMissing(viewer: ChatTabViewer): void {
    const chat = this.chats.get(viewer);
    if (!chat?.missing.length) return;
    chat.missing = [];
    this.publish(chat);
    this.changed(viewer);
  }

  fileIsBack(viewer: ChatTabViewer, saved: SavedAttachment): void {
    const chat = this.chats.get(viewer);
    if (!chat || chat.loading !== saved) return;
    chat.loading = undefined;
    chat.held.delete(saved.id);
    this.publish(chat);
    this.changed(viewer);
  }

  /** The chat left the screen before `saved` was back in its box; the next showing puts it back. */
  fileWaits(viewer: ChatTabViewer, saved: SavedAttachment): void {
    const chat = this.chats.get(viewer);
    if (!chat || chat.loading !== saved) return;
    chat.loading = undefined;
    chat.due.unshift(saved);
    // A chat shown again meanwhile found this file taken: it looks once more.
    this.publish(chat, { filled: chat.state.filled + 1, unsure: undefined });
  }

  /** Something in the draft changed: it is saved soon, along with what changes until then. */
  changed(viewer: ChatTabViewer): void {
    const chat = this.chats.get(viewer);
    if (!chat || chat.closed) return;
    if (chat.unconfirmed && !this.stillUnconfirmed(viewer, chat, chat.unconfirmed)) chat.unconfirmed = undefined;
    if (chat.timer) return;
    chat.timer = setTimeout(() => void this.write(viewer, chat), viewer.snapshot().draft.length > LONG_TEXT ? SAVE_LONG_MS : SAVE_MS);
  }

  /** The page may be about to go: saves every change still waiting for its timer. */
  saveNow(): void {
    for (const viewer of this.shown.values()) {
      const chat = this.chats.get(viewer);
      if (chat?.timer) void this.write(viewer, chat);
    }
  }

  /** Saves the draft with its send's ID before that send goes out, so a restart can tell whether it arrived. */
  async beforeSend(viewer: ChatTabViewer): Promise<void> {
    const chat = this.chats.get(viewer);
    if (!chat) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([this.write(viewer, chat), new Promise(resolve => { timer = setTimeout(resolve, SEND_WAITS_MS); })]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The tab was deleted on `machine`. Archiving deletes no tab, so its Undo finds the draft. */
  tabDeleted(machine: string, panelId: string): void {
    const key = JSON.stringify([machine, panelId]);
    clearTimeout(this.closing.get(key));
    this.closing.set(key, setTimeout(() => { this.closing.delete(key); this.forget(key); }, CLOSED_AFTER_MS));
  }

  /** A tab moved to another Pane is deleted and created again: its draft goes with it. */
  tabCreated(machine: string, panelId: string, paneId: string): void {
    const key = JSON.stringify([machine, panelId]);
    clearTimeout(this.closing.get(key));
    this.closing.delete(key);
    const saved = this.saved.get(key);
    if (!saved || saved.paneId === paneId) return;
    const moved = { ...saved, paneId };
    this.saved.set(key, moved);
    const viewer = this.shown.get(key);
    const chat = viewer && this.chats.get(viewer);
    if (chat) chat.place = { ...chat.place, paneId };
    void this.storage.save(moved, new Map(), []).catch(() => undefined);
  }

  /** The Pane was deleted for good, with every chat in it. */
  paneDeleted(machine: string, paneId: string): void {
    for (const draft of [...this.saved.values()]) {
      if (draft.paneId === paneId && draft.key === JSON.stringify([machine, draft.panelId])) this.forget(draft.key);
    }
  }

  /**
   * The person removed `machine` or signed out of it: nothing they typed to its chats stays on this computer,
   * in another window of this app either. With `keepNoMore`, this window keeps nothing for it from here on.
   */
  async machineForgotten(machine: string, keepNoMore = false): Promise<void> {
    if (keepNoMore) this.notKept.add(machine);
    // SAFETY: every key is JSON.stringify([machine, panelId]), written above.
    const of = (key: string) => (JSON.parse(key) as [string, string])[0] === machine;
    for (const key of new Set([...this.saved.keys(), ...this.shown.keys()])) if (of(key)) this.forget(key);
    await this.opening.catch(() => undefined);
    for (const key of [...this.saved.keys()]) if (of(key)) this.forget(key);
    for (const key of await this.storage.keys().catch(() => [])) if (of(key)) await this.storage.remove(key).catch(() => undefined);
  }

  private forget(key: string): void {
    const viewer = this.shown.get(key);
    const chat = viewer && this.chats.get(viewer);
    if (chat) { chat.closed = true; clearTimeout(chat.timer); chat.timer = undefined; }
    this.shown.delete(key);
    if (this.saved.delete(key)) void this.storage.remove(key).catch(() => undefined);
  }

  private publish(chat: KeptChat, patch: Partial<KeptDraftState> = {}): void {
    chat.state = { ...chat.state, ...patch, olderWaits: chat.restored && chat.waiting.length > 0, filesDue: chat.due.length > 0 || !!chat.loading, missing: chat.missing };
    for (const listener of this.listeners) listener();
  }

  private savedForm(chat: KeptChat, attachment: ComposerAttachment): SavedAttachment | undefined {
    const { name, contentType, file } = attachment;
    const type = attachment.type === 'image' ? 'image' : 'file';
    const path = pathOf(attachment);
    if (path) return { id: attachment.id, type, name, contentType, path };
    if (!file) return undefined;
    let id = this.fileIds.get(file);
    if (!id) { id = crypto.randomUUID(); this.fileIds.set(file, id); }
    return file.size > MAX_KEPT_FILE_BYTES || chat.refused.has(id) ? { id, type, name, contentType, lost: true } : { id, type, name, contentType };
  }

  /** Every attachment in the box, or on its way back into it. */
  private attached(viewer: ChatTabViewer, chat: KeptChat): SavedAttachment[] {
    const attachments = this.parts.attachments(viewer).flatMap(attachment => this.savedForm(chat, attachment) ?? []);
    const ids = new Set(attachments.map(({ id }) => id));
    return [...attachments, ...[...chat.loading ? [chat.loading] : [], ...chat.due].filter(({ id }) => !ids.has(id))];
  }

  /** What is in the box, as messages: one, or while a send is on its way, that one and then whatever was added since. */
  private inBox(viewer: ChatTabViewer, chat: KeptChat): DraftMessage[] {
    const { draft, pendingDelivery } = viewer.snapshot();
    const attachments = this.attached(viewer, chat);
    const message = (text: string, files: SavedAttachment[], sending?: string): DraftMessage => (
      { text, marks: this.parts.marks(viewer, text), attachments: files, ...sending && { sending } });
    const sent = pendingDelivery && this.parts.sent(viewer);
    if (!sent) return [message(draft, attachments, pendingDelivery?.operationId ?? chat.unconfirmed?.operationId)].filter(one => !isEmpty(one));
    const left = sent.attachments.flatMap(attachment => this.savedForm(chat, attachment) ?? []);
    const ids = new Set(left.map(({ id }) => id));
    return [
      message(sent.text, left, pendingDelivery.operationId),
      message(textSince(sent.text, draft), attachments.filter(({ id }) => !ids.has(id))),
    ].filter(one => !isEmpty(one));
  }

  /**
   * Whether the box still holds only what that send had. If the host turns out to have it, the whole
   * saved message goes, so anything new in it, or the same words typed again, ends the doubt for good.
   */
  private stillUnconfirmed(viewer: ChatTabViewer, chat: KeptChat, { text, files }: NonNullable<KeptChat['unconfirmed']>): boolean {
    if (viewer.snapshot().draft !== text) return false;
    const attachments = this.attached(viewer, chat);
    return attachments.every(({ id }) => files.has(id)) && (!!text.trim() || attachments.length > 0);
  }

  private bytes(viewer: ChatTabViewer, chat: KeptChat): Map<string, File> {
    const bytes = new Map(chat.held);
    for (const { file } of [...this.parts.sent(viewer)?.attachments ?? [], ...this.parts.attachments(viewer)]) {
      const id = file && this.fileIds.get(file);
      if (id) bytes.set(id, file);
    }
    return bytes;
  }

  private write(viewer: ChatTabViewer, chat: KeptChat): Promise<void> {
    clearTimeout(chat.timer);
    chat.timer = undefined;
    if (chat.closed) return chat.written;
    if (!this.opened) return chat.written;
    const inBox = this.inBox(viewer, chat);
    const messages = [...inBox, ...chat.waiting];
    const before = this.saved.get(chat.key)?.messages ?? [];
    if (chat.restored && !inBox.length && chat.missing.length && before.length > chat.waiting.length && before[0].text.trim()) {
      // The message they were missing from was cleared.
      chat.missing = [];
      this.publish(chat);
    }
    if (!messages.length && !chat.missing.length) {
      chat.stored.clear();
      if (this.saved.delete(chat.key)) chat.written = this.storage.remove(chat.key).catch(() => undefined);
      return chat.written;
    }
    const draft: SavedDraft = { key: chat.key, panelId: chat.place.panelId, paneId: chat.place.paneId, messages, at: Date.now() };
    if (chat.missing.length) draft.missing = [...chat.missing];
    const bytes = this.bytes(viewer, chat);
    const wanted = new Set(messages.flatMap(({ attachments }) => attachments).filter(({ id, path, lost }) => !path && !lost && !chat.refused.has(id)).map(({ id }) => id));
    const added = new Map([...bytes].filter(([id]) => wanted.has(id) && !chat.stored.has(id)));
    const removed = [...chat.stored].filter(id => !wanted.has(id));
    this.saved.set(chat.key, draft);
    for (const id of added.keys()) chat.stored.add(id);
    for (const id of removed) chat.stored.delete(id);
    chat.written = this.storage.save(draft, added, removed).then(() => { this.onDisk.add(chat.key); }, () => {
      this.onDisk.delete(chat.key);
      // Too little room, or a file that can no longer be read: the text is kept without the new files.
      for (const id of added.keys()) { chat.stored.delete(id); chat.refused.add(id); }
      if (added.size && this.chats.get(viewer) === chat) return this.write(viewer, chat);
      return undefined;
    });
    return chat.written;
  }
}

/** This app's own drafts, read as it starts: the desktop's, or the web app's in its browser. The phone app has its own. */
export function openKeptDrafts(parts: DraftParts): KeptDrafts | undefined {
  if (!globalThis.window || !globalThis.indexedDB) return undefined;
  const drafts = new KeptDrafts(new IndexedDbDrafts(), parts);
  window.addEventListener('pagehide', () => drafts.saveNow());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') drafts.saveNow(); });
  return drafts;
}
