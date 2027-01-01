import type { Query, QueryClient } from '@tanstack/react-query';

import { readOnScreen } from './screenFocus';

/** The lists that together say what waits on the person. */
const WAITING: ReadonlySet<unknown> = new Set(['notify:remote-snapshot', 'permission:getPending', 'runpane:workspace:state', 'sessions:get-all-with-projects']);
const saysWhatWaits = (query: Query) => WAITING.has(query.queryKey[1]);

/**
 * Reads the host's lists again once the event stream is open: it replays nothing from before.
 * A read already on its way since the return (the focus refetch) is joined, and a list answered
 * after `since`, when the connection dropped, is skipped. Not so for what waits on the person: a
 * question asked between that answer and the stream would be missed, so those lists are always read
 * once more. Lists only a screen out of view reads (Home under a Pane) wait until it is in view
 * again, so the screen in view gets the connection first.
 */
export function readListsAgain(queryClient: QueryClient, hostId: string, since: number): Promise<unknown> {
  const queryKey = [hostId];
  const missed = (query: Query) => !saysWhatWaits(query) && query.state.dataUpdatedAt < since;
  const waiting = new Set(queryClient.getQueryCache().findAll({
    queryKey, type: 'active', predicate: query => saysWhatWaits(query) && (readOnScreen(query) || query.state.fetchStatus !== 'idle'),
  }));
  // Stopped first: a refetch alone joins a list's very first read, which asked before the stream opened.
  void queryClient.cancelQueries({ predicate: query => waiting.has(query) }, { silent: true });
  void queryClient.invalidateQueries({
    queryKey, refetchType: 'none', predicate: query => (saysWhatWaits(query) ? !waiting.has(query) : missed(query) && !readOnScreen(query)),
  });
  // One list failing (a channel an older host lacks) fails only itself.
  return Promise.all([
    queryClient.refetchQueries({ predicate: query => waiting.has(query) }),
    queryClient.refetchQueries({ queryKey, type: 'active', predicate: query => missed(query) && readOnScreen(query) }, { cancelRefetch: false }),
  ]);
}
