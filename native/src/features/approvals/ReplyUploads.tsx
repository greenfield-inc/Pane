import { createContext, use, useEffect, useEffectEvent, useState, type ReactNode } from 'react';

import type { ReplyBoxName } from '@shared/approvalReply';

import { useDaemon } from '@/daemon';
import type { AttachSource } from '@/features/upload/pickFiles';
import { useUploads } from '@/features/upload/useUploads';

import { useItemOfCard, useNotifyShared } from '../notify/hooks';
import { addPath, cardIsOpen, startLanding } from '../notify/replyDrafts';

interface ReplyUploads {
  uploads: ReturnType<typeof useUploads>;
  itemOf: ReturnType<typeof useItemOfCard>;
  /** The card the last file was picked for: a picker's error shows there only. */
  pickedFor: string | null;
  setPickedFor: (card: string) => void;
}

const Context = createContext<ReplyUploads | null>(null);

/**
 * The files being copied for every approval, above the screens: closing the composer, answering
 * another question or leaving the card doesn't stop one, and its path still lands on that card. A card
 * that stops waiting (answered elsewhere, withdrawn) stops its files.
 */
export function ReplyUploadsProvider({ children }: { children: ReactNode }) {
  // Every file here is attached with a target of its own.
  const uploads = useUploads('', () => undefined);
  const { profile } = useDaemon();
  const itemOf = useItemOfCard();
  const items = useNotifyShared().data?.items;
  const stopClosed = useEffectEvent(() => {
    for (const { id, target } of uploads.receipts) if (items && target && !cardIsOpen(profile.id, target.card, items)) uploads.cancel(id);
  });
  useEffect(() => stopClosed(), [items, uploads.receipts]);
  const [pickedFor, setPickedFor] = useState<string | null>(null);
  return <Context value={{ uploads, itemOf, pickedFor, setPickedFor }}>{children}</Context>;
}

/** One approval's files, whichever of its boxes they go in. `paneId` is the Pane that asked: files are copied into its folder. */
export function useReplyUploads(card: string, paneId: string | undefined) {
  const shared = use(Context);
  if (!shared) throw new Error('An approval needs ReplyUploadsProvider above it.');
  const { uploads, itemOf, pickedFor, setPickedFor } = shared;
  const receipts = uploads.receipts.filter(receipt => receipt.target?.card === card);
  return {
    receipts,
    /** The names of the files still on their way: Send waits for them. */
    copying: receipts.filter(receipt => receipt.state !== 'done' && receipt.state !== 'failed').map(receipt => receipt.name),
    /** Copies files for `box`. Each one chosen starts a landing (`startLanding`). */
    attach: async (source: AttachSource, box: ReplyBoxName = 'reply', replaces?: number, asked?: string) => {
      setPickedFor(card);
      const start = () => {
        const landing = startLanding({ card, box, replaces, asked }, () => itemOf(card));
        return { ...landing, land: (path: string) => landing.land(addPath(path)) };
      };
      await uploads.attach(source, { card, box, paneId: paneId ?? '', start });
    },
    cancel: uploads.cancel,
    retry: uploads.retry,
    pickError: pickedFor === card ? uploads.pickError : null,
    clearPickError: uploads.clearPickError,
  };
}
