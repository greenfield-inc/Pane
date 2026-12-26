import type { PaneError } from '../../../../shared/paneError';
import type { TerminalPausedMark } from '../../../../shared/types/panels';
import { sessionMovingError, type SessionMoveMark } from '../../../../shared/types/sessionMove';

let movedAway: (panelId: string) => SessionMoveMark | undefined = () => undefined;

/** Startup binds OrchestrationSessionManager.movedAway: a tab's hold is the same during and after a move, and only its Session says which. */
export function bindMovedAway(find: typeof movedAway): void {
  movedAway = find;
}

/** Why a tab that a move holds takes nothing. */
export function moveHoldError(panelId: string, hold: TerminalPausedMark): PaneError {
  return sessionMovingError(hold, movedAway(panelId) !== undefined);
}
