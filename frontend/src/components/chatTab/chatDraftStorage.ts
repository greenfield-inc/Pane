import { CONFIGURED_AGENT_IDS } from '../../../../shared/agents';
import type { SessionMention } from '../../../../shared/sessionMentions';
import { boundary, decodeOptionalBoundary, type JsonValue } from '../../../../shared/validation/boundaryDecoder';

/** An unsent attachment as saved: a file already on the chat's machine by its path there, else its bytes beside the draft. */
export interface SavedAttachment {
  id: string;
  type: 'image' | 'file';
  name: string;
  contentType?: string;
  path?: string;
  /** The bytes could not be kept (too large, or storage refused them), so the file is missing after a restart. */
  lost?: boolean;
}

const markSchema = boundary.object({
  start: boundary.number,
  end: boundary.number,
  session: boundary.optional(boundary.object({
    name: boundary.string,
    id: boundary.string,
    machine: boundary.object({ id: boundary.string, name: boundary.string }),
    orchestrator: boundary.object({ agent: boundary.enumeration(...CONFIGURED_AGENT_IDS), panelId: boundary.string }),
  })),
});
const messageSchema = boundary.object({
  text: boundary.string,
  /** The @Session references picked in the text, which the sent message names in full. */
  marks: boundary.array(markSchema),
  attachments: boundary.array(boundary.object({
    id: boundary.string,
    type: boundary.enumeration('image', 'file'),
    name: boundary.string,
    contentType: boundary.optional(boundary.string),
    path: boundary.optional(boundary.string),
    lost: boundary.optional(boundary.boolean),
  })),
  /** The send whose answer had not come back, so a restart can ask the host whether it took the message. */
  sending: boundary.optional(boundary.string),
});
const draftSchema = boundary.object({
  key: boundary.string,
  panelId: boundary.string,
  paneId: boundary.string,
  /** The message in the box, then those waiting for it to be sent, in the order they come back. */
  messages: boundary.array(messageSchema),
  /** Names of attachments that could not be brought back, said until dismissed. */
  missing: boundary.optional(boundary.array(boundary.string)),
  at: boundary.number,
});

export interface DraftMark { start: number; end: number; session?: SessionMention }
export interface DraftMessage { text: string; marks: DraftMark[]; attachments: SavedAttachment[]; sending?: string }
export interface SavedDraft {
  key: string;
  panelId: string;
  paneId: string;
  messages: DraftMessage[];
  missing?: string[];
  at: number;
}

/** A draft nobody touched for this long goes; its chat may have been closed while this computer was away. */
export const KEPT_MS = 90 * 24 * 60 * 60 * 1000;

/** A draft read back from disk; undefined for one that can't be read or is too old to keep. */
function readSavedDraft(value: JsonValue | SavedDraft, now = Date.now()): SavedDraft | undefined {
  const draft = decodeOptionalBoundary(value, draftSchema);
  return draft && now - draft.at <= KEPT_MS ? draft : undefined;
}

/** Where unsent chat messages are kept on this computer. Every call may reject: full, blocked or unreadable storage. */
export interface DraftStorage {
  load(): Promise<SavedDraft[]>;
  /** Saves a draft with the files it gained and without those it lost, together. The write starts before this returns. */
  save(draft: SavedDraft, added: ReadonlyMap<string, File>, removed: readonly string[]): Promise<void>;
  remove(key: string): Promise<void>;
  /** The key of every draft kept now, by any window of this app. */
  keys(): Promise<string[]>;
  file(key: string, id: string): Promise<File | undefined>;
}

const DRAFTS = 'drafts';
const FILES = 'files';

function answered<Value>(request: IDBRequest<Value>): Promise<Value> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('The read failed.'));
  });
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('The write was cancelled.'));
  });
}

/** Every file kept with the draft `key`: an array sorts after any string. */
const filesOf = (key: string) => IDBKeyRange.bound([key], [key, []]);

/**
 * IndexedDB rather than localStorage: it holds files, a write never blocks typing, and it reaches
 * the disk as it commits, where localStorage waits seconds that a crash would lose.
 */
export class IndexedDbDrafts implements DraftStorage {
  private db?: IDBDatabase;

  async load(): Promise<SavedDraft[]> {
    const opening = indexedDB.open('pane-chat-drafts', 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore(DRAFTS, { keyPath: 'key' });
      opening.result.createObjectStore(FILES);
    };
    const db = await answered(opening);
    db.onversionchange = () => db.close();
    this.db = db;
    const read = db.transaction([DRAFTS, FILES]);
    const [values, fileKeys] = await Promise.all([answered(read.objectStore(DRAFTS).getAll()), answered(read.objectStore(FILES).getAllKeys())]);
    const drafts = values.flatMap(value => readSavedDraft(value) ?? []);
    const used = new Set(drafts.flatMap(draft => draft.messages.flatMap(({ attachments }) => attachments).map(({ id }) => JSON.stringify([draft.key, id]))));
    const keys = new Set(drafts.map(draft => draft.key));
    const write = db.transaction([DRAFTS, FILES], 'readwrite');
    for (const key of await answered(write.objectStore(DRAFTS).getAllKeys())) if (!keys.has(String(key))) write.objectStore(DRAFTS).delete(key);
    for (const key of fileKeys) if (!used.has(JSON.stringify(key))) write.objectStore(FILES).delete(key);
    return drafts;
  }

  private write(change: (drafts: IDBObjectStore, files: IDBObjectStore) => void): Promise<void> {
    if (!this.db) return Promise.reject(new Error('The drafts are not open.'));
    const transaction = this.db.transaction([DRAFTS, FILES], 'readwrite');
    const done = committed(transaction);
    change(transaction.objectStore(DRAFTS), transaction.objectStore(FILES));
    // Now, not once every request has answered: the page may be closing.
    transaction.commit();
    return done;
  }

  async save(draft: SavedDraft, added: ReadonlyMap<string, File>, removed: readonly string[]): Promise<void> {
    await this.write((drafts, files) => {
      drafts.put(draft);
      for (const [id, file] of added) files.put(file, [draft.key, id]);
      for (const id of removed) files.delete([draft.key, id]);
    });
  }

  async remove(key: string): Promise<void> {
    await this.write((drafts, files) => {
      drafts.delete(key);
      files.delete(filesOf(key));
    });
  }

  async keys(): Promise<string[]> {
    if (!this.db) return [];
    return (await answered(this.db.transaction(DRAFTS).objectStore(DRAFTS).getAllKeys())).map(String);
  }

  async file(key: string, id: string): Promise<File | undefined> {
    if (!this.db) return undefined;
    const value: unknown = await answered(this.db.transaction(FILES).objectStore(FILES).get([key, id]));
    return value instanceof File ? value : undefined;
  }
}
