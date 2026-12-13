import { createContext, use, useState, type ReactNode } from 'react';

import type { ReplyBoxName } from '@shared/approvalReply';

import type { AttachSource } from '@/features/upload/pickFiles';
import { useUploads } from '@/features/upload/useUploads';

import { addBoxPath } from '../notify/replyDrafts';

interface ReplyUploads {
  uploads: ReturnType<typeof useUploads>;
  /** The card the last file was picked for: a picker's error shows there only. */
  pickedFor: string | null;
  setPickedFor: (card: string) => void;
}

const Context = createContext<ReplyUploads | null>(null);

/**
 * The files being copied for every approval, above the screens: closing the composer, answering
 * another question or leaving the card doesn't stop one, and its path still lands on that card.
 */
export function ReplyUploadsProvider({ children }: { children: ReactNode }) {
  // Every file here is attached with a target of its own.
  const uploads = useUploads('', () => undefined);
  const [pickedFor, setPickedFor] = useState<string | null>(null);
  return <Context value={{ uploads, pickedFor, setPickedFor }}>{children}</Context>;
}

/** One approval's files, whichever of its boxes they go in. `paneId` is the Pane that asked: files are copied into its folder. */
export function useReplyUploads(card: string, paneId: string | undefined) {
  const shared = use(Context);
  if (!shared) throw new Error('An approval needs ReplyUploadsProvider above it.');
  const { uploads, pickedFor, setPickedFor } = shared;
  const receipts = uploads.receipts.filter(receipt => receipt.target?.card === card);
  return {
    receipts,
    /** The names of the files still on their way: Send waits for them. */
    copying: receipts.filter(receipt => receipt.state !== 'done' && receipt.state !== 'failed').map(receipt => receipt.name),
    /** Copies files for `box`; their paths replace the pick on question `replaces`, as typed words do. */
    attach: (source: AttachSource, box: ReplyBoxName = 'reply', replaces?: number) => {
      setPickedFor(card);
      return uploads.attach(source, { card, box, paneId: paneId ?? '', onUploaded: path => addBoxPath(card, path, box, replaces) });
    },
    cancel: uploads.cancel,
    retry: uploads.retry,
    pickError: pickedFor === card ? uploads.pickError : null,
    clearPickError: uploads.clearPickError,
  };
}
