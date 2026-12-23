import { create } from 'zustand';

import type { NotifyItem } from '@shared/types/notify';

/** Comments sent and not yet in their approval's talk, by approval, so the words show there at once. `after`: how many entries the talk had. */
export const useCommentsGoing = create<Record<string, { text: string; after: number } | undefined>>(() => ({}));

/** The comment on its way to `item`, until its talk has it. */
export function useCommentGoing(item: NotifyItem): string | undefined {
  const going = useCommentsGoing(state => state[item.id]);
  return going && (item.talk?.length ?? 0) <= going.after ? going.text : undefined;
}
