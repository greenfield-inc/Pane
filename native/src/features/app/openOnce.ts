import { router } from 'expo-router';

import { nearestOpenIs } from './reopenScreen';

type SessionOrPane =
  | { pathname: '/session/[sessionId]'; params: { sessionId: string } }
  | { pathname: '/pane/[paneId]'; params: { paneId: string; panelId?: string } };

/**
 * Opens a Session or a Pane over the open screens. When the nearest one of its kind under them is that very one, it
 * goes back to it instead: two copies of a chat would overwrite each other's unsent text.
 */
export function openOnce(target: SessionOrPane): void {
  if (nearestOpenIs(target)) router.dismissTo(target);
  else router.push(target);
}
