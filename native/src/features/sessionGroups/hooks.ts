import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { create } from 'zustand';

import type { OrchestrationSessionListResult, OrchestrationSessionSummary } from '@shared/types/orchestrationSession';
import { groupMoveMessage, SESSION_GROUP_CHANNELS, SESSION_GROUPS_CHANGED_EVENT, tileOfSession, type SessionGroup } from '@shared/types/sessionGroups';

import { useDaemonEvent, useDaemonQueryKey, useInvokeMutation, useInvokeQuery } from '@/daemon';
import { useDuo } from '@/features/duo/duoStore';
import { useHomeView } from '@/features/home/homeView';
import { useSidebarSections } from '@/features/panes/sidebarSections';
import { toastFailure } from '@/ui';
import { showToast } from '@/ui/toast';

import { looksEverywhere, type TileRect } from './sessionGroups';

const LIST = 'orchestration-sessions:list';

/** The group Home shows (null: the first tile, No group), and the tiles' places for a dragged Session to land on. */
export const useGroupView = create<{
  chosen: string | null;
  choose: (groupId: string | null) => void;
  tiles: TileRect[];
  placeTile: (tile: TileRect) => void;
  /** The tile a dragged Session is over: a group's id, null for No group, undefined for none. */
  over: string | null | undefined;
  /** The name of the Session being dragged. */
  dragging: string | null;
  setOver: (over: string | null | undefined) => void;
}>(set => ({
  chosen: null,
  choose: chosen => set({ chosen }),
  tiles: [],
  placeTile: tile => set(state => ({ tiles: [...state.tiles.filter(other => other.id !== tile.id), tile] })),
  over: undefined,
  dragging: null,
  setOver: over => set({ over }),
}));

/**
 * This machine's groups in tile order, shown only while its Session Groups switch is on (D-673); a Pane
 * without the switch counts as off. `hostHasGroups` says whether its Pane has groups at all: they came in
 * the same release as Snooze, so an older Pane, which answers with no such channel, can't snooze either.
 */
export function useSessionGroups(): { groups: SessionGroup[]; hostHasGroups: boolean; loading: boolean } {
  const queryClient = useQueryClient();
  const queryKey = useDaemonQueryKey(SESSION_GROUP_CHANNELS.list);
  const enabledKey = useDaemonQueryKey(SESSION_GROUP_CHANNELS.enabled);
  const groups = useInvokeQuery<SessionGroup[]>(SESSION_GROUP_CHANNELS.list, [], { retry: false });
  const enabled = useInvokeQuery<boolean>(SESSION_GROUP_CHANNELS.enabled, [], { retry: false });
  useDaemonEvent(SESSION_GROUPS_CHANGED_EVENT, () => {
    void queryClient.invalidateQueries({ queryKey });
    void queryClient.invalidateQueries({ queryKey: enabledKey });
  });
  return { groups: enabled.data === true ? groups.data ?? [] : [], hostHasGroups: groups.isSuccess, loading: groups.isPending || enabled.isPending };
}

/** The group Home shows, or undefined for the first tile: also once that group is gone, or on a computer without it. */
export function useChosenGroup(): SessionGroup | undefined {
  const { groups } = useSessionGroups();
  const chosen = useGroupView(state => state.chosen);
  return groups.find(group => group.id === chosen);
}

/** Moves a Session into a group, or out of all with null, at once on the list. */
function useAssignGroup() {
  const queryClient = useQueryClient();
  const listKey = useDaemonQueryKey(LIST);
  const assign = useInvokeMutation<[{ sessionIds: string[]; group: string | null }]>(SESSION_GROUP_CHANNELS.assign, { invalidates: [LIST] });
  return async (sessionId: string, groupId: string | null) => {
    await queryClient.cancelQueries({ queryKey: listKey });
    queryClient.setQueryData<OrchestrationSessionListResult<OrchestrationSessionSummary>>(listKey, list => list && {
      ...list,
      sessions: list.sessions.map(session => session.id === sessionId ? { ...session, groupId: groupId ?? undefined } : session),
    });
    await assign.mutateAsync([{ sessionIds: [sessionId], group: groupId }]);
  };
}

/**
 * Moves a dropped Session to a tile's group and says so, with Undo. A move never changes the
 * Sessions' order, so Undo puts it back in its place.
 */
export function useMoveToGroup() {
  const assign = useAssignGroup();
  const { groups } = useSessionGroups();
  return async (session: Pick<OrchestrationSessionSummary, 'id' | 'name' | 'groupId'>, target: string | null) => {
    const from = tileOfSession(session, groups);
    if (from === target) return;
    const nameOf = (id: string | null) => groups.find(group => group.id === id);
    try {
      await assign(session.id, target);
    } catch (error) {
      toastFailure('Couldn’t move the Session', error);
      return;
    }
    showToast({
      message: groupMoveMessage([session.name], nameOf(target), nameOf(from)),
      action: { label: 'Undo', onPress: () => void assign(session.id, from).catch((error: unknown) => toastFailure('Couldn’t undo the move', error)) },
    });
  };
}

/**
 * An opened Session (from a notification, a link, an approval) chooses the tile that lists its row,
 * unless the list already shows it: under the chosen tile, in an opened In groups, or in a search or
 * filter that looks everywhere.
 */
export function useShowTileOf(sessionId: string): void {
  const { groups } = useSessionGroups();
  const session = useInvokeQuery<OrchestrationSessionListResult<OrchestrationSessionSummary>>(LIST, [], { retry: false }).data?.sessions.find(one => one.id === sessionId);
  const followed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!session || groups.length === 0 || followed.current === sessionId) return;
    followed.current = sessionId;
    const { chosen, choose } = useGroupView.getState();
    const shown = groups.some(group => group.id === chosen) ? chosen : null;
    const tile = tileOfSession(session, groups);
    const { query, filter: picked } = useHomeView.getState();
    // The unfolded Duo's sidebar has no filters; one picked while folded stays picked.
    const filter = useDuo.getState().active ? 'all' : picked;
    const inGroupsShows = useSidebarSections.getState().expanded.inGroups && !session.snooze;
    if (tile === shown || looksEverywhere(shown, query, filter) || (shown === null && inGroupsShows)) return;
    choose(tile);
  }, [groups, session, sessionId]);
}

/** Snooze until an instant (with a message for when it wakes), and Wake now. */
export function useSnooze() {
  const snooze = useInvokeMutation<[{ sessionId: string }, { until: number; message?: string }]>('orchestration-sessions:snooze', { invalidates: [LIST] });
  const wake = useInvokeMutation<[{ sessionId: string }]>('orchestration-sessions:wake', { invalidates: [LIST] });
  return {
    snooze: (sessionId: string, until: number, message?: string) => snooze.mutateAsync([{ sessionId }, { until, message }]),
    wake: (sessionId: string) => wake.mutateAsync([{ sessionId }]),
  };
}
