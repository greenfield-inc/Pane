import { useEffect } from 'react';
import { sessionIsUnread } from '../../../../shared/sessionUnread';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import type { RemoteRuntimeAdapter } from '../runtime/remoteRuntimeAdapter';

/** Whether the person is at this page: one beside the window they are working in is visible too. */
const looking = () => document.visibilityState === 'visible' && document.hasFocus();

/**
 * Tells the computer what was read here, so the Mac and the phone app don't still show it as unread: the
 * open Pane or Session counts as opened when it shows and each time the person comes back to this page,
 * and a Session's reply is read at once only while they can see it. As the desktop does.
 */
export function useReadHere(adapter: RemoteRuntimeAdapter | null, { paneId, session, panelId }: {
  /** The open Pane, or the open Session's own. */
  paneId: string | null | undefined;
  session?: OrchestrationSessionSummary;
  /** The tab in front, unless something covers it. */
  panelId?: string;
}): void {
  useEffect(() => {
    if (!adapter || !paneId) return;
    const opened = () => { if (looking()) void adapter.markViewed(paneId).catch(() => undefined); };
    opened();
    window.addEventListener('focus', opened);
    return () => window.removeEventListener('focus', opened);
  }, [adapter, paneId]);
  const unreadReply = session && sessionIsUnread(session) ? session.readState?.replied : undefined;
  const agentInFront = !!session && !!panelId && Object.values(session.panelIds).includes(panelId);
  useEffect(() => {
    if (!adapter || !paneId || unreadReply === undefined || !agentInFront || !looking()) return;
    void adapter.markViewed(paneId).catch(() => undefined);
  }, [adapter, paneId, unreadReply, agentInFront]);
}
