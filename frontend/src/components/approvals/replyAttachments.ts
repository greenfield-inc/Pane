import { useEffect, useMemo, useRef, useState } from 'react';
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

/** Attachments kept by draft key, so paging away and back keeps them, as the words are kept. */
const drafts = new Map<string, ReplyAttachment[]>();

/** Forgets a draft's attachments once its reply was sent. */
function clearReplyAttachments(key: string): void {
  drafts.delete(key);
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
  /** After the reply went: the chips go, the copied files stay with the agent. */
  clear(): void;
}

/**
 * An approval reply's attachments, through the chat's own adapter (ChatAttachmentAdapter): every
 * file, images included, is copied to the asker's Pane and its path goes with the reply, since the
 * reply reaches the agent as text in its terminal. `save` stands in for the copy in tests.
 */
export function useReplyAttachments(draftKey: string, target: { paneId: string } | { why: string }, save?: SaveChatFile): ReplyAttachments {
  const [attachments, setAttachments] = useState<ReplyAttachment[]>(() => drafts.get(draftKey) ?? []);
  const [problems, setProblems] = useState<string[]>([]);
  const paneId = 'paneId' in target ? target.paneId : undefined;
  const adapter = useMemo(() => {
    if (!paneId) return undefined;
    const saveFile: SaveChatFile = save ?? ((file, onProgress, signal) => uploadFileToHost({
      invoke: (channel, args) => window.electronAPI.invoke(channel, ...args), file, sessionId: paneId, keepName: true, onProgress, signal,
    }));
    const onProgress = (id: string, progress: UploadProgress | null) => setAttachments((current) => current.map((attachment) => (attachment.id === id ? { ...attachment, progress: progress ?? undefined } : attachment)));
    return new ChatAttachmentAdapter({ images: false, saveFile, onProgress });
  }, [paneId, save]);
  const latest = useRef(attachments);
  /** Chips removed while their copy ran: a copy that finishes anyway doesn't bring them back. */
  const removed = useRef(new Set<string>());
  useEffect(() => {
    latest.current = attachments;
    if (attachments.length > 0) drafts.set(draftKey, attachments);
    else drafts.delete(draftKey);
  }, [draftKey, attachments]);

  const add = (files: readonly File[]) => {
    if (files.length === 0) return;
    setProblems([]);
    if (!adapter) {
      setProblems(['why' in target ? target.why : 'Nothing was attached.']);
      return;
    }
    for (const file of files) {
      void (async () => {
        let id: string | undefined;
        try {
          for await (const pending of adapter.add({ file })) {
            id = pending.id;
            if (removed.current.has(id)) return;
            const path = pending.content?.flatMap((part) => (part.type === 'text' ? [part.text] : []))[0];
            const seen = id;
            setAttachments((current) => current.some((attachment) => attachment.id === seen)
              ? current.map((attachment) => (attachment.id === seen ? { ...attachment, path } : attachment))
              : [...current, { id: seen, name: file.name, file, path }]);
          }
        } catch (error) {
          const failed = id;
          if (failed) setAttachments((current) => current.filter((attachment) => attachment.id !== failed));
          setProblems((current) => [...current, ipcErrorMessage(error, `${file.name} was not attached.`)]);
        }
      })();
    }
  };

  const remove = (id: string) => {
    const attachment = latest.current.find((candidate) => candidate.id === id);
    removed.current.add(id);
    setAttachments((current) => current.filter((candidate) => candidate.id !== id));
    // Stops a copy still running; the host deletes what arrived.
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
    clear: () => {
      clearReplyAttachments(draftKey);
      setAttachments([]);
    },
  };
}
