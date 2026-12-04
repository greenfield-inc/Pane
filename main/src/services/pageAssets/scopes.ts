import type { NotifyConnected } from '../../../../shared/types/notify';
import { sessionWorkspacePath } from '../sessionWorkspace';

/**
 * The folders an approval's pages may load files from beyond their own folder (D-1): the asking
 * Pane's worktree and its Session's folder. A page inside one of them may use files anywhere in it;
 * any other page only those in its own folder (pageRoot). Serving a page and checking it at post
 * time both take the scope from the item that is served, through approvalScopes.
 */
export interface ScopeLookup {
  /** A Pane's worktree, by its id. */
  paneWorktree(paneId: string): string | undefined;
}

/** The part of an approval its scope comes from: the Pane that asked, the Session it was filed in. */
export interface ScopedItem {
  source: { paneId?: string; session?: { id: string } };
  connected?: NotifyConnected;
}

/** An approval's folders: from the Pane that asked and the Session it was filed in. */
export function approvalScopes(item: ScopedItem, lookup: ScopeLookup): string[] {
  const found: string[] = [];
  const worktree = item.source.paneId ? lookup.paneWorktree(item.source.paneId) : undefined;
  if (worktree) found.push(worktree);
  const sessionId = item.source.session?.id ?? (item.connected?.kind === 'session' ? item.connected.id : undefined);
  if (sessionId) found.push(sessionWorkspacePath(sessionId));
  return found;
}

/**
 * The approval a worker's blocked report becomes, as Notify files it: the worker's Pane, and the
 * Session the report is recorded on.
 */
export function workerReportItem(paneId: string, sessionId: string | undefined): ScopedItem {
  return sessionId
    ? { source: { paneId, session: { id: sessionId } }, connected: { kind: 'session', id: sessionId, name: '', paneId: '' } }
    : { source: { paneId } };
}
