import type { CreateAttachment } from '@assistant-ui/react-native';

import { ChatTabViewerRegistry, type ChatTabViewer } from '@shared/chatTabViewer';
import type { AgentChatReceipt } from '@shared/types/agentChat';
import type { ChatTabClient, ChatTabSend } from '@shared/types/chatTab';

import { hostIdHash } from '@/auth/hostIdHash';

import { returnedImages } from './chatThread';

/** The longest a change waits to be saved while typing goes on. */
const SAVE_MS = 200;
/** A pasted novel is written less often. */
const LONG_TEXT = 100_000;
const SAVE_LONG_MS = 1000;

/** Small files, one folder per computer. None of these throw: `write` says whether it worked. */
export interface ChatDraftFiles {
  read(host: string, name: string): string | null;
  write(host: string, name: string, text: string): boolean;
  /** Removes one file, or without a name the computer's whole folder. */
  remove(host: string, name?: string): void;
}

interface SavedSend {
  operationId: string;
  text: string;
  /** How many photos it carried. They are not saved. */
  photos: number;
  /** The draft's text was typed since this left the box. Without it, the draft holds this text too. */
  apart?: boolean;
}

interface SavedDraft {
  panelId: string;
  /** Counts up with each save: the higher of a chat's two files is the newer. */
  save: number;
  text: string;
  /** A send whose answer had not come back. */
  sending?: SavedSend;
}

/** A chat's unsent message as it is kept on the phone. */
interface KeptChat {
  host: string;
  panelId: string;
  /** Counts the saves, and which of the two files holds the last good one. */
  save: number;
  slot: 0 | 1;
  /** What the files hold. */
  text: string;
  sending?: string;
  timer?: ReturnType<typeof setTimeout>;
  /** The computer has no record of this restored send: sending the same text again uses its ID, so it can't arrive twice. */
  unsent?: SavedSend;
  /** The send whose text and photos went back into the box, unconfirmed or refused. */
  returned?: ChatTabSend;
  /** The returned photos the person took out of the box, by attachment ID. */
  removed: Set<string>;
  /** The photos in the box while no screen shows it. */
  photos: CreateAttachment[];
}

/** A returned message goes above what was typed after it left. */
const withReturned = (sent: string, since: string) => sent && since.trim() ? `${sent}\n${since}` : sent || since;

/** The box without a returned message that arrived after all. One the person has changed since stays. */
function withoutReturned(sent: string, draft: string): string {
  if (draft.trim() === sent.trim()) return '';
  return sent && draft.startsWith(`${sent}\n`) ? draft.slice(sent.length + 1) : draft;
}

function parseSaved(value: string | null, panelId: string): SavedDraft | undefined {
  if (!value) return undefined;
  try {
    const saved = JSON.parse(value) as Partial<SavedDraft> | null;
    if (!saved || saved.panelId !== panelId || typeof saved.text !== 'string' || typeof saved.save !== 'number') return undefined;
    const send = saved.sending;
    const sending = send && typeof send.operationId === 'string' && typeof send.text === 'string' && typeof send.photos === 'number' ? send : undefined;
    return { panelId, save: saved.save, text: saved.text, sending };
  } catch {
    return undefined;
  }
}

/**
 * Keeps each chat's unsent text on this phone through a quit, a crash, a restart or an update, and
 * puts it back in that chat's box. It never sends anything. The viewer holds the live draft; this
 * only follows it. Photos stay while the app runs, and are not saved on the phone. Storage that is full or unreadable costs the keeping, never the box.
 *
 * Each chat has two small files written in turn, because a write cut short (a kill, a full disk)
 * ruins the file it was writing: the other still holds the save before.
 */
export class ChatDrafts {
  private readonly registry = new ChatTabViewerRegistry();
  private readonly chats = new Map<ChatTabViewer, KeptChat>();
  /** Sends brought back after a restart, and how many photos each has lost. */
  private readonly restored = new WeakMap<ChatTabSend, SavedSend>();

  constructor(private readonly files: ChatDraftFiles) {}

  /** The chat's viewer. Its saved message is in it before any box shows it, so it never replaces newer typing. */
  viewer(hostId: string, panelId: string, client: ChatTabClient): ChatTabViewer {
    const viewer = this.registry.forPanel(hostId, panelId, client);
    if (!this.chats.has(viewer)) this.restore(viewer, hostIdHash(hostId), panelId);
    return viewer;
  }

  private restore(viewer: ChatTabViewer, host: string, panelId: string): void {
    const chat: KeptChat = { host, panelId, save: 0, slot: 1, text: '', removed: new Set(), photos: [] };
    this.chats.set(viewer, chat);
    const slots = [0, 1] as const;
    for (const slot of slots) {
      const saved = parseSaved(this.files.read(host, this.fileName(chat, slot)), panelId);
      if (!saved || saved.save <= chat.save) continue;
      Object.assign(chat, { save: saved.save, slot, text: saved.text, sending: saved.sending?.operationId });
      const request = saved.sending && { operationId: saved.sending.operationId, text: saved.sending.text };
      if (request && saved.sending) this.restored.set(request, { ...saved.sending, apart: undefined });
      viewer.setDraft(request && saved.sending?.apart ? withReturned(request.text, saved.text) : saved.text);
      viewer.setPendingDelivery(request);
      chat.returned = request;
    }
    viewer.onDraftChange = () => this.changed(viewer, chat);
    viewer.onDelivered = request => this.arrived(viewer, request);
  }

  private fileName(chat: KeptChat, slot: 0 | 1): string {
    return `${chat.panelId.replace(/[^\w-]/g, '_')}.${slot}.json`;
  }

  private changed(viewer: ChatTabViewer, chat: KeptChat): void {
    const { draft, pendingDelivery } = viewer.snapshot();
    if (chat.unsent && draft !== chat.unsent.text) chat.unsent = undefined;
    // An emptied box and a settled send are saved at once; typing is gathered.
    if (pendingDelivery?.operationId !== chat.sending || (!draft && !pendingDelivery)) { this.save(viewer); return; }
    chat.timer ??= setTimeout(() => this.save(viewer), draft.length > LONG_TEXT ? SAVE_LONG_MS : SAVE_MS);
  }

  /** Saves the chat's draft now. */
  save(viewer: ChatTabViewer): void {
    const chat = this.chats.get(viewer);
    if (!chat) return;
    clearTimeout(chat.timer);
    chat.timer = undefined;
    const { draft, pendingDelivery } = viewer.snapshot();
    const sending: SavedSend | undefined = pendingDelivery
      ? { operationId: pendingDelivery.operationId, text: pendingDelivery.text, photos: this.lostPhotos(pendingDelivery) || (pendingDelivery.images?.length ?? 0), ...(chat.returned === pendingDelivery ? null : { apart: true }) }
      : draft && chat.unsent?.text === draft ? chat.unsent : undefined;
    if (draft === chat.text && sending?.operationId === chat.sending) return;
    if (!draft && !sending) {
      // The older file first: cut short here, the newer text comes back rather than the older.
      this.files.remove(chat.host, this.fileName(chat, chat.slot === 0 ? 1 : 0));
      this.files.remove(chat.host, this.fileName(chat, chat.slot));
      Object.assign(chat, { text: '', sending: undefined });
      return;
    }
    const slot = chat.slot === 0 ? 1 : 0;
    const saved: SavedDraft = { panelId: chat.panelId, save: chat.save + 1, text: draft, sending };
    if (!this.files.write(chat.host, this.fileName(chat, slot), JSON.stringify(saved))) return;
    Object.assign(chat, { save: saved.save, slot, text: draft, sending: sending?.operationId });
  }

  /** Saves what is still waiting, as the app leaves the screen. */
  flush(): void {
    for (const [viewer, chat] of this.chats) if (chat.timer) this.save(viewer);
  }

  /** Deletes a removed computer's unsent messages, saved and in memory. */
  forget(hostId: string): void {
    this.registry.forget(hostId);
    const host = hostIdHash(hostId);
    for (const [viewer, chat] of this.chats) {
      if (chat.host !== host) continue;
      clearTimeout(chat.timer);
      this.chats.delete(viewer);
    }
    this.files.remove(host);
  }

  /**
   * `request`, the viewer's pending send, is about to leave. Saved first, so a quit from here on asks
   * about it instead of sending it again. A new one leaves the box empty; a retried one stays where it
   * was given back, and an older "no record" no longer frees its text.
   */
  leaving(viewer: ChatTabViewer, request: ChatTabSend): void {
    const chat = this.chats.get(viewer);
    this.restored.delete(request);
    if (chat && chat.returned !== request) {
      chat.returned = undefined;
      viewer.setDraft('');
    }
    this.save(viewer);
  }

  /** Puts an unconfirmed or refused send's text back in the box, once. Its photos follow from `returnedPhotos`. */
  giveBack(viewer: ChatTabViewer, request: ChatTabSend): void {
    const chat = this.chats.get(viewer);
    if (!chat || chat.returned === request) return;
    chat.returned = request;
    viewer.setDraft(withReturned(request.text, viewer.snapshot().draft));
  }

  /** The send whose text and photos went back in the box. */
  returned(viewer: ChatTabViewer): ChatTabSend | undefined { return this.chats.get(viewer)?.returned; }

  /** The returned photos that belong in the box: those the person has not removed. */
  returnedPhotos(viewer: ChatTabViewer): ReturnType<typeof returnedImages> {
    const chat = this.chats.get(viewer);
    return chat?.returned ? returnedImages(chat.returned).filter(({ id }) => !chat.removed.has(id)) : [];
  }

  /** The box's own photos, kept while no screen shows it. A returned send's photos come back with it instead. */
  keepPhotos(viewer: ChatTabViewer, photos: CreateAttachment[]): void {
    const chat = this.chats.get(viewer);
    if (!chat) return;
    const returned = new Set(this.returnedPhotos(viewer).map(({ id }) => id));
    chat.photos = photos.filter(({ id }) => !id || !returned.has(id));
  }

  /** The photos kept for the box, for a screen showing it again. */
  takePhotos(viewer: ChatTabViewer): CreateAttachment[] {
    const chat = this.chats.get(viewer);
    if (!chat) return [];
    const { photos } = chat;
    chat.photos = [];
    return photos;
  }

  /** The person removed a photo from the box: a returned one stays out when the chat is opened again. */
  photoRemoved(viewer: ChatTabViewer, id: string): void { this.chats.get(viewer)?.removed.add(id); }

  /** The computer has the message: a copy given back leaves the box, and anything typed since stays. */
  private arrived(viewer: ChatTabViewer, request: ChatTabSend): void {
    const chat = this.chats.get(viewer);
    if (!chat) return;
    const inBox = chat.returned === request;
    chat.unsent = undefined;
    chat.returned = undefined;
    viewer.setDraft(inBox ? withoutReturned(request.text, viewer.snapshot().draft) : viewer.snapshot().draft);
  }

  /** The photos a restored send has lost: it can be checked, but not sent again as it was. */
  lostPhotos(request: ChatTabSend): number {
    return this.restored.get(request)?.photos ?? 0;
  }

  /** The ID to send `text` with when it is a restored message the computer had no record of. */
  operationId(viewer: ChatTabViewer, text: string): string | undefined {
    const unsent = this.chats.get(viewer)?.unsent;
    return unsent && text && unsent.text === text ? unsent.operationId : undefined;
  }

  /** What to say about a restored message that never arrived, until it is edited or sent. */
  notice(viewer: ChatTabViewer): string | undefined {
    const unsent = this.chats.get(viewer)?.unsent;
    if (!unsent || viewer.snapshot().draft !== unsent.text) return undefined;
    return unsent.photos
      ? 'Your last message was not sent: the app closed first. Its photos were not kept, so attach them again before you send it.'
      : 'Your last message was not sent: the app closed first. It is still in the box.';
  }

  /**
   * Applies the computer's answer about a send; true once it has the message. A refused one goes back
   * in the box. Undefined when the send was settled first: the box has moved on, so a late answer
   * changes nothing.
   */
  settle(viewer: ChatTabViewer, request: ChatTabSend, receipt: AgentChatReceipt | undefined): boolean | undefined {
    if (viewer.snapshot().pendingDelivery !== request) return undefined;
    const chat = this.chats.get(viewer);
    const restored = this.restored.get(request);
    if (!receipt) {
      if (!chat || !restored) {
        viewer.setError('The computer has no record of that message yet. Retry sends it once, with the same ID.');
        return false;
      }
      // The app that was sending it is gone, so it is not on its way: the text is the person's to edit or send.
      chat.unsent = restored;
      viewer.setPendingDelivery(undefined);
      viewer.setError(undefined);
      return false;
    }
    if (receipt.state === 'failed') {
      this.notSent(viewer, request, receipt.error);
      return false;
    }
    this.arrived(viewer, request);
    viewer.setPendingDelivery(undefined);
    viewer.setError(undefined);
    return true;
  }

  /** The message was refused or never left: it is the person's again, to edit or send. */
  notSent(viewer: ChatTabViewer, request: ChatTabSend, reason?: string): void {
    const chat = this.chats.get(viewer);
    if (chat) chat.unsent = undefined;
    this.giveBack(viewer, request);
    viewer.setPendingDelivery(undefined);
    viewer.setError(reason);
  }

  /**
   * Asks the computer, once connected, about a send still waiting for its answer: one from before the
   * app quit, or one whose connection went away. Without an answer it stays as it is.
   */
  async checkPendingSend(viewer: ChatTabViewer, client: ChatTabClient): Promise<void> {
    const request = viewer.snapshot().pendingDelivery;
    if (!request) return;
    try {
      const receipt = await client.receipt(viewer.panelId, request.operationId);
      // Still being sent: no record yet is no news.
      if (!receipt && viewer.snapshot().confirmingDelivery) return;
      this.settle(viewer, request, receipt);
    } catch {
      // Asked again on the next connection; Check delivery asks at once.
    }
  }
}
