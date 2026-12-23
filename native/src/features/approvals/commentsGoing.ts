import { create } from 'zustand';

import { timesSaid } from '@shared/approvalTalk';
import type { NotifyItem } from '@shared/types/notify';

interface Going {
  text: string;
  /** `timesSaid` when it went. */
  after: number;
}

/** Words sent and not yet in their approval's talk, by approval, so they show there at once and no pick goes ahead of them. */
export const useCommentsGoing = create<Record<string, Going | undefined>>(() => ({}));

const waiting = (item: NotifyItem, going: Going | undefined) => (going && timesSaid(item) <= going.after ? going.text : undefined);

/** The words on their way to `item`, until its talk has them. */
export function useCommentGoing(item: NotifyItem): string | undefined {
  return waiting(item, useCommentsGoing(state => state[item.id]));
}

/** The same at the moment of a tap, which a component's last render may not have yet. */
export function commentGoing(item: NotifyItem): string | undefined {
  return waiting(item, useCommentsGoing.getState()[item.id]);
}
