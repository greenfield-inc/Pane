/**
 * Pane creations this desktop asked for. The host echoes each request's id on session:created, and
 * the desktop opens only Panes it created itself, and only while you are still where you asked: a
 * Pane can take minutes to set up, and one that lands after you moved on waits in the sidebar.
 * A multi-Pane request shares one id, so ids are kept for the window's life.
 */
const ownRequests = new Map<string, (() => boolean) | 'elsewhere'>();

/** Starts watching for the person going elsewhere, and returns the check. utils/personPlace.ts supplies it. */
let watchMoves: () => () => boolean = () => () => false;

export function setMoveWatcher(watch: typeof watchMoves): void {
  watchMoves = watch;
}

/** `elsewhere`: made on another machine, which the window switches to first; it opens until `watchOwnPaneCreation`. */
export function startOwnPaneCreation({ elsewhere = false } = {}): string {
  const id = crypto.randomUUID();
  ownRequests.set(id, elsewhere ? 'elsewhere' : watchMoves());
  return id;
}

/** From now on, going elsewhere keeps this request's Panes from opening. */
export function watchOwnPaneCreation(clientRequestId: string | undefined): void {
  if (clientRequestId !== undefined && ownRequests.has(clientRequestId)) ownRequests.set(clientRequestId, watchMoves());
}

/** Whether a new Pane opens by itself here. Another client's, or one an agent created, never moves this desktop. */
export function opensWhenCreated(clientRequestId: string | undefined): boolean {
  const moved = clientRequestId === undefined ? undefined : ownRequests.get(clientRequestId);
  return moved === 'elsewhere' || (moved !== undefined && !moved());
}

/** Opens one of them. That is the app moving, not you, so the others you stayed for still open. */
export function openOwnPane(open: () => void): void {
  const stayed = [...ownRequests].filter(([, moved]) => moved !== 'elsewhere' && !moved()).map(([id]) => id);
  open();
  stayed.forEach(watchOwnPaneCreation);
}
