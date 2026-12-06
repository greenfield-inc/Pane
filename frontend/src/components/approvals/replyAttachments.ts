import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import type { NotifyItem } from '../../../../shared/types/notify';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import type { UploadProgress } from '../../../../shared/chunkedUpload';
import { ChatAttachmentAdapter, type SaveChatFile } from '../chatTab/chatAttachments';
import { uploadFileToHost } from '../../utils/hostUpload';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { notifyReadsFilesHere } from '../../stores/notifyStore';

/** A file attached to an approval's reply: copying to the asker's Pane, or there with its path. */
export interface ReplyAttachment {
  id: string;
  name: string;
  file: File;
  /** Its path on the asker's machine, once copied. */
  path?: string;
  progress?: UploadProgress;
}

/**
 * Whether files can go with a reply to this approval, and why not. They are copied into the asking
 * Pane's folder, as a chat's are (D-139), so the approval needs a Pane on this computer.
 */
export function replyAttachTarget(item: Pick<NotifyItem, 'source' | 'machineId' | 'machine'>, activeMachineId: string): { paneId: string } | { why: string } {
  if (!notifyReadsFilesHere() || !globalThis.window?.electronAPI) return { why: 'Nothing was attached: files can be attached to a reply only in the desktop app.' };
  if ((item.machineId ?? LOCAL_MACHINE_ID) !== LOCAL_MACHINE_ID || activeMachineId !== LOCAL_MACHINE_ID) {
    return { why: `Nothing was attached: this approval is from ${item.machine ?? 'another machine'}. Attach files from Pane on that machine.` };
  }
  const paneId = item.source.paneId;
  if (!paneId) return { why: `Nothing was attached: ${item.source.name} asked from outside a Pane, so there is no folder to copy files to. Reply with a path instead.` };
  return { paneId };
}

/**
 * The reply as sent: the words, then each attached file's path on its own line, as a chat message
 * carries a copied file (ChatTabPanel's onNew joins its parts the same way).
 */
export function replyWithAttachments(text: string, attachments: readonly ReplyAttachment[]): string {
  return [text.trim(), ...attachments.flatMap((attachment) => (attachment.path ? [attachment.path] : []))].filter(Boolean).join('\n');
}

/**
 * Attachments kept by draft key, outside any one mounted reply box (F-1): a copy still running when
 * the person opens a reference and comes back lands in the box shown then, and paging away and back
 * keeps the chips, as the words are kept.
 */
const drafts = new Map<string, readonly ReplyAttachment[]>();
/** Chips removed while their copy ran (ids are unique across drafts): a copy that finishes anyway doesn't bring them back. */
const removedIds = new Set<string>();
const listeners = new Set<() => void>();
const NO_ATTACHMENTS: readonly ReplyAttachment[] = [];

function draftAttachments(key: string): readonly ReplyAttachment[] {
  return drafts.get(key) ?? NO_ATTACHMENTS;
}

function updateDraft(key: string, update: (current: readonly ReplyAttachment[]) => readonly ReplyAttachment[]): void {
  const current = draftAttachments(key);
  const next = update(current);
  if (next === current) return;
  if (next.length > 0) drafts.set(key, next);
  else drafts.delete(key);
  for (const listener of listeners) listener();
}

/** A copy's progress, by attachment id (ids are unique across drafts). */
function noteProgress(id: string, progress: UploadProgress | null): void {
  for (const [key, attachments] of drafts) {
    if (!attachments.some((attachment) => attachment.id === id)) continue;
    updateDraft(key, (current) => current.map((attachment) => (attachment.id === id ? { ...attachment, progress: progress ?? undefined } : attachment)));
    return;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Test seam: forgets every draft's attachments. */
export function resetReplyAttachmentsForTest(): void {
  drafts.clear();
  removedIds.clear();
  for (const listener of listeners) listener();
}

export interface ReplyAttachments {
  attachments: readonly ReplyAttachment[];
  /** Files still copying: Send waits for them. */
  copying: boolean;
  /** Why the last files were not attached; empty when they were. */
  problems: readonly string[];
  dismissProblems(): void;
  add(files: readonly File[]): void;
  remove(id: string): void;
  /** After the reply went: the chips it carried go (not ones added while it was sending); the copied files stay with the agent. */
  clear(sent: readonly ReplyAttachment[]): void;
}

/**
 * An approval reply's attachments, through the chat's own adapter (ChatAttachmentAdapter): every
 * file, images included, is copied to the asker's Pane and its path goes with the reply, since the
 * reply reaches the agent as text in its terminal. `save` stands in for the copy in tests.
 */
export function useReplyAttachments(draftKey: string, target: { paneId: string } | { why: string }, save?: SaveChatFile): ReplyAttachments {
  const snapshot = useCallback(() => draftAttachments(draftKey), [draftKey]);
  const attachments = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [problems, setProblems] = useState<string[]>([]);
  const paneId = 'paneId' in target ? target.paneId : undefined;
  const adapter = useMemo(() => {
    if (!paneId) return undefined;
    const saveFile: SaveChatFile = save ?? ((file, onProgress, signal) => uploadFileToHost({
      invoke: (channel, args) => window.electronAPI.invoke(channel, ...args), file, sessionId: paneId, keepName: true, onProgress, signal,
    }));
    return new ChatAttachmentAdapter({ images: false, saveFile, onProgress: noteProgress });
  }, [paneId, save]);

  const add = (files: readonly File[]) => {
    if (files.length === 0) return;
    setProblems([]);
    if (!adapter) {
      setProblems(['why' in target ? target.why : 'Nothing was attached.']);
      return;
    }
    // Every write goes to the draft, never to this box's state: the box may be gone when the copy ends.
    const key = draftKey;
    for (const file of files) {
      void (async () => {
        let id: string | undefined;
        try {
          for await (const pending of adapter.add({ file })) {
            id = pending.id;
            if (removedIds.has(id)) return;
            const path = pending.content?.flatMap((part) => (part.type === 'text' ? [part.text] : []))[0];
            const seen = id;
            updateDraft(key, (current) => current.some((attachment) => attachment.id === seen)
              ? current.map((attachment) => (attachment.id === seen ? { ...attachment, path } : attachment))
              : [...current, { id: seen, name: file.name, file, path }]);
          }
        } catch (error) {
          const failed = id;
          if (failed) updateDraft(key, (current) => current.filter((attachment) => attachment.id !== failed));
          setProblems((current) => [...current, ipcErrorMessage(error, `${file.name} was not attached.`)]);
        } finally {
          if (id) removedIds.delete(id);
        }
      })();
    }
  };

  const remove = (id: string) => {
    const attachment = draftAttachments(draftKey).find((candidate) => candidate.id === id);
    if (attachment && !attachment.path) removedIds.add(id);
    updateDraft(draftKey, (current) => current.filter((candidate) => candidate.id !== id));
    // Stops a copy still running (whichever box started it); the host deletes what arrived.
    if (attachment && adapter && !attachment.path) {
      void adapter.remove({ id, type: 'file', name: attachment.name, contentType: attachment.file.type, file: attachment.file, status: { type: 'running', reason: 'uploading', progress: 0 } });
    }
  };

  return {
    attachments,
    copying: attachments.some((attachment) => !attachment.path),
    problems,
    dismissProblems: () => setProblems([]),
    add,
    remove,
    clear: (sent) => {
      const ids = new Set(sent.map((attachment) => attachment.id));
      updateDraft(draftKey, (current) => current.filter((attachment) => !ids.has(attachment.id)));
    },
  };
}
