import { useEffect, useState } from 'react';
import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { panelApi } from '../services/panelApi';
import { useSessionStore } from '../stores/sessionStore';

/**
 * Whether a running Session has chat tabs and no terminal tab, so Pause, which stops terminal tabs only, has
 * nothing to stop. Read from this window's host while the Session's menu is open.
 */
export function useOnlyChatTabs(session: OrchestrationSessionSummary | undefined): boolean {
  const [onlyChatId, setOnlyChatId] = useState<string | null>(null);
  const sessionId = session && !session.paused ? session.id : undefined;
  const ownPaneId = session?.internalSessionId;
  const memberIds = session?.associations.filter(member => !member.machine).map(member => member.paneId).join(' ');
  useEffect(() => {
    if (!sessionId || !ownPaneId) return;
    let current = true;
    // Pause leaves archived Panes alone, so their tabs don't count.
    const live = useSessionStore.getState().sessions.filter(pane => !pane.archived && memberIds?.split(' ').includes(pane.id));
    Promise.all([ownPaneId, ...live.map(pane => pane.id)].map(paneId => panelApi.loadPanelsForSession(paneId))).then(
      tabs => {
        const types = new Set(tabs.flat().map(tab => tab.type));
        if (current && types.has('chat') && !types.has('terminal')) setOnlyChatId(sessionId);
      },
      // Unread, the item stays on, and pausing says what is wrong.
      () => undefined,
    );
    return () => { current = false; setOnlyChatId(null); };
  }, [memberIds, ownPaneId, sessionId]);
  return sessionId !== undefined && onlyChatId === sessionId;
}
