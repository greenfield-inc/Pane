/**
 * Pane creations this desktop asked for. The host echoes each request's id on session:created, and
 * the desktop opens only Panes it created itself, and only while you are still where you asked: a
 * Pane can take minutes to set up, and one that lands after you moved on waits in the sidebar.
 * A multi-Pane request shares one id, so ids are kept for the window's life.
 */
const ownRequests = new Map<string, () => boolean>();

/** Starts watching for the person going elsewhere, and returns the check. utils/personPlace.ts supplies it. */
let watchMoves: () => () => boolean = () => () => false;

export function setMoveWatcher(watch: typeof watchMoves): void {
  watchMoves = watch;
}

export function startOwnPaneCreation(): string {
  const id = crypto.randomUUID();
  watchOwnPaneCreation(id);
  return id;
}

/** Register local requests immediately and remote requests once the window reaches their host. */
export function watchOwnPaneCreation(clientRequestId: string): void {
  ownRequests.set(clientRequestId, watchMoves());
}

/** Whether a new Pane opens by itself here. Another client's, or one an agent created, never moves this desktop. */
export function opensWhenCreated(clientRequestId: string | undefined): boolean {
  const moved = clientRequestId === undefined ? undefined : ownRequests.get(clientRequestId);
  return moved !== undefined && !moved();
}

/** Opens one of them. That is the app moving, not you, so the others you stayed for still open. */
export function openOwnPane(open: () => void): void {
  const stayed = [...ownRequests].filter(([, moved]) => !moved()).map(([id]) => id);
  open();
  stayed.forEach(watchOwnPaneCreation);
}
