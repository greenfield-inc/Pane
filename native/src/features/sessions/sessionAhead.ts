import type { QueryClient } from '@tanstack/react-query';

import type { OrchestrationSessionOpenResult } from '@shared/types/orchestrationSession';

import { keepChatAhead } from '../chatTab/chatsAhead';

/** The sessions read or opened since the app started, by computer. */
const read = new Set<string>();

/** Whether this is the first time the Session is read or opened since the app started. */
export function firstRead(hostId: string, sessionId: string): boolean {
  const id = `${hostId}:${sessionId}`;
  if (read.has(id)) return false;
  read.add(id);
  return true;
}

/** The arguments of a Session's reads; `chatTabs` tells the host this app can open a chat orchestrator (D-203). */
export const sessionViewArgs = (sessionId: string) => [{ sessionId }, { chatTabs: true, chatAgents: true, computerTabs: true }];
export const panelListArgs = (paneId: string) => [paneId, { chatTabs: true, chatAgents: true, computerTabs: true }];

/**
 * Reads what a Session shows first (its details, tabs and newest messages) in one call that changes
 * nothing on the computer and never starts its agent, and keeps it where the Session's screen looks.
 * Details and tabs that reached the phone after this asked are newer, and stay. Whichever are kept still
 * count as old, so opening the Session reads them again: its agent or chat can have changed since.
 */
export async function readSessionAhead(queryClient: QueryClient, hostId: string, sessionId: string, peek: (channel: string, args: unknown[]) => Promise<OrchestrationSessionOpenResult<{ id: string; name: string }>>): Promise<void> {
  const askedAt = Date.now();
  const { view, panels, chat } = await peek('orchestration-sessions:peek', sessionViewArgs(sessionId));
  if (view?.session.id !== sessionId) return;
  // Before the details: the chat mounts as soon as they are in.
  if (chat && chat.panelId === view.panel.id) keepChatAhead(hostId, chat);
  const keep = (queryKey: unknown[], data: unknown) => {
    if ((queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0) >= askedAt) return;
    queryClient.setQueryData(queryKey, data);
    void queryClient.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
  };
  keep([hostId, 'panels:list', ...panelListArgs(view.internalSession.id)], panels);
  keep([hostId, 'orchestration-sessions:get', ...sessionViewArgs(sessionId)], view);
}
