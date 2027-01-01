import { useRef, useState } from 'react';

import type { ChatTabViewer } from '@shared/chatTabViewer';
import type { CreateAttachment } from '@assistant-ui/react-native';

import { failureHaptic } from '@/ui';

import type { ReceivedContent } from '../../../modules/pane-content';
import { explainDemoLimit } from '../demo/explainDemoLimit';
import { discardReceived } from '../receive/discard';
import { pickFiles, toPickedFile, type AttachSource, type PickedFile } from '../upload/pickFiles';
import type { UploadReceipt, UploadTarget } from '../upload/useUploads';
import { addToChatDraft } from './chatDraftAdditions';
import { copiedFile, imageBytes, sortForChat } from './chatFiles';
import { chatImageAttachment } from './chatThread';

/**
 * What a chat's message box attaches: from the + button's sheet, a drop, a paste or a share. Images the
 * agent takes go straight into the box, as many as one message carries. Everything else is copied by the Pane screen's uploads, which
 * keep going while another tab is shown, and reaches this chat's draft whether or not it is shown then.
 */
export function useChatAttachments({ panelId, paneId, uploads, takesImages, demo, attachedImages, addAttachment, viewer }: {
  panelId: string;
  paneId: string;
  uploads: { receipts: readonly UploadReceipt[]; attachFiles: (files: readonly PickedFile[], target: UploadTarget) => void };
  /** The agent takes images inside a message. */
  takesImages: boolean;
  /** The demo has no computer to copy files to. */
  demo: boolean;
  /** The images in the message box now, base64-encoded. */
  attachedImages: () => readonly string[];
  /** Puts an attachment in the message box. */
  addAttachment: (attachment: CreateAttachment) => Promise<void>;
  viewer: Pick<ChatTabViewer, 'setError'>;
}) {
  const [reading, setReading] = useState(0);
  /** One batch goes into the box at a time, so the next one counts its images. */
  const adding = useRef<Promise<void>>(Promise.resolve());
  const target: UploadTarget = {
    card: `chat:${panelId}`, box: panelId, paneId, keepName: true,
    start: file => ({ land: path => addToChatDraft(panelId, { images: [], files: [copiedFile(file, path)] }), end: () => undefined, again: () => undefined }),
  };
  const add = async (read: () => Promise<readonly PickedFile[]>, leftOut?: string) => {
    setReading(count => count + 1);
    try {
      const files = await read();
      const sorting = adding.current.then(async () => {
        const sorted = await sortForChat(files, takesImages, imageBytes(attachedImages()));
        for (const image of sorted.images) await addAttachment(chatImageAttachment(image));
        return sorted;
      });
      adding.current = sorting.then(() => undefined, () => undefined);
      const { copies, problem } = await sorting;
      if (demo && copies.length) {
        for (const file of copies) discardReceived(file.uri);
        explainDemoLimit('Sending files');
      } else if (copies.length) uploads.attachFiles(copies, target);
      viewer.setError(problem ?? leftOut);
    } catch (error) {
      failureHaptic();
      viewer.setError(`${error instanceof Error ? error.message : String(error)} Nothing was attached: try again, or choose another file.`);
    } finally {
      setReading(count => count - 1);
    }
  };
  // A finished file shows as its chip in the box.
  const receipts = uploads.receipts.filter(receipt => receipt.target.box === panelId && receipt.state !== 'done');
  return {
    receipts,
    /** A file is still being read or copied: a message sent now would go without it. */
    waiting: reading > 0 || receipts.some(receipt => receipt.state !== 'failed'),
    attach: (source: AttachSource) => add(() => pickFiles(source)),
    receive: async ({ files, error }: ReceivedContent) => {
      if (!files.length) return viewer.setError(error);
      await add(async () => files.map(file => toPickedFile(file.uri, file.name, file.mimeType)), error);
    },
  };
}
