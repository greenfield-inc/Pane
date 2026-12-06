import type { SessionPanelLayout } from '../../../shared/types/panels';
import { allGroups, findGroup } from './panelLayout';

/**
 * Whether a Session's own agent tab is on screen in its tab layout: the active tab of a group that
 * shows (only the maximized group while one is), so its latest reply can be read there. A layout not
 * loaded yet shows nothing; the Overview, To-dos or any other tab in front of the agent hides it
 * (T-117, review #1764 F-1).
 */
export function sessionAgentTabShown(layout: SessionPanelLayout | undefined, agentPanelIds: readonly string[]): boolean {
  if (!layout) return false;
  const zoomed = layout.zoomedGroupId ? findGroup(layout.root, layout.zoomedGroupId) : null;
  const shown = zoomed ? [zoomed] : allGroups(layout.root);
  return shown.some(group => group.activePanelId !== null && agentPanelIds.includes(group.activePanelId));
}
