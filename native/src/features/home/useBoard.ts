import { buildAllMachinesList, type MachineFeed } from '@/features/allMachines/allMachinesList';
import { useArchiveHold } from '@/features/approvals/ArchiveUndo';

import { useFreshCounts } from './seenStore';
import { sessionWaiting } from './statusBoard';

/**
 * The machines' rows as Home, Approvals and Panes read them. Approvals swiped to Archive leave
 * `board` while held for Undo; `held` keeps them, because their Panes still wait on those
 * questions, not in the terminal.
 */
export function useBoard(feeds: readonly MachineFeed[]) {
  const archiving = useArchiveHold();
  const listed = buildAllMachinesList(feeds, '');
  const board = { ...listed, waiting: listed.waiting.filter(row => !archiving.hidden.has(row.key)) };
  const held = listed.waiting.filter(row => archiving.hidden.has(row.key));
  return { archiving, board, held, waitingBySession: sessionWaiting(board, held), fresh: useFreshCounts() };
}
