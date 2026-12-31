import { useEffect } from 'react';
import { tileOfSession } from '../../../shared/types/sessionGroups';
import { isSessionGroupsEnabled, useConfigStore } from '../stores/configStore';
import { IN_GROUPS_OPEN, isAllMachinesOn, useAllMachinesStore } from '../stores/allMachinesStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { useSessionGroupsStore } from '../stores/sessionGroupsStore';

/** The open already followed, kept while the sidebar is not mounted, so only one made since is followed when it returns. */
let followed: { sessionId: string } | null = null;

/**
 * Opening a Session (from search, a notification, a link, an approval) chooses the tile that lists
 * its row, unless the row is already on screen: under the chosen tile, in an opened In groups, or on
 * the collapsed rail, which lists every Session while the first tile is chosen.
 */
export function useShowOpenedSession({ rail, inGroupsOpen }: { rail: boolean; inGroupsOpen: boolean }): void {
  const opened = useOrchestrationSessionStore(state => state.opened);
  const session = useOrchestrationSessionStore(state => state.sessions.find(one => one.id === opened?.sessionId));
  const on = useConfigStore(state => isSessionGroupsEnabled(state.config));
  const loaded = useSessionGroupsStore(state => state.loaded);
  const allMachines = useAllMachinesStore(isAllMachinesOn);
  const allMachinesOpen = useAllMachinesStore(state => state.layout.open.includes(IN_GROUPS_OPEN));

  useEffect(() => {
    // A Session of a machine the window is still switching to is followed once it is listed.
    if (!on || !loaded || !opened || !session || opened === followed) return;
    followed = opened;
    const { groups, chosenGroupId, choose } = useSessionGroupsStore.getState();
    const tile = tileOfSession(session, groups);
    if (tile === chosenGroupId) return;
    // With one computer a snoozed Session waits under its own tile's Snoozed.
    const inGroupsShows = allMachines ? allMachinesOpen : inGroupsOpen && !session.snooze;
    if (chosenGroupId === null && (rail || inGroupsShows)) return;
    choose(tile);
  }, [on, loaded, opened, session, rail, inGroupsOpen, allMachines, allMachinesOpen]);
}
