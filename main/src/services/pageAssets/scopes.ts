import type { NotifyItem, NotifySession } from '../../../../shared/types/notify';
import { sessionWorkspacePath } from '../sessionWorkspace';

/**
 * The folders an approval's pages may load files from beyond their own folder (D-1): the asking
 * Pane's worktree and its Session's folder. A page inside one of them may use files anywhere in it;
 * any other page only those in its own folder (pageRoot).
 */
export interface ScopeLookup {
  /** A Pane's worktree, by its id. */
  paneWorktree(paneId: string): string | undefined;
  /** The Session a Pane (or one of its tabs) works in. */
  sessionOf?(paneId: string, panelId?: string): NotifySession | undefined;
}

function scopes(paneId: string | undefined, sessionId: string | undefined, lookup: ScopeLookup): string[] {
  const found: string[] = [];
  const worktree = paneId ? lookup.paneWorktree(paneId) : undefined;
  if (worktree) found.push(worktree);
  if (sessionId) found.push(sessionWorkspacePath(sessionId));
  return found;
}

/** An approval's folders: from the Pane that asked and the Session it was filed in. */
export function approvalScopes(item: Pick<NotifyItem, 'source' | 'connected'>, lookup: ScopeLookup): string[] {
  const sessionId = item.source.session?.id ?? (item.connected?.kind === 'session' ? item.connected.id : undefined);
  return scopes(item.source.paneId, sessionId, lookup);
}

/** A caller's folders, for a card it is posting: its Pane's worktree and its Session's folder. */
export function callerScopes(paneId: string | undefined, panelId: string | undefined, lookup: ScopeLookup): string[] {
  return scopes(paneId, paneId ? lookup.sessionOf?.(paneId, panelId)?.id : undefined, lookup);
}
