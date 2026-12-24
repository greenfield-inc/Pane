import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';

import type { PanelAgentStatusEvent } from '@shared/types/agentStatus';
import type { PanePermissionRequest, PanePermissionResponse } from '@shared/types/permissions';
import type { RunpanePauseResult, RunpaneWorkspaceStateResult } from '@shared/types/runpaneOrchestration';

import { invokeChannel, useDaemon, useDaemonEvent, useDaemonQueryKey, useInvokeMutation, useInvokeQuery, useScreenReads } from '@/daemon';

import { agentStatusFromWorkspace, applyAgentStatusEvent, markSeen, type AgentStatusSnapshot } from './agentStatus';
import { removePane, setPanePaused, toggleFavorite, type ProjectWithPanes } from './paneList';

const PANES = 'sessions:get-all-with-projects';
const ARCHIVED = 'sessions:get-archived-with-projects';
const WORKSPACE = 'runpane:workspace:state';
const PERMISSIONS = 'permission:getPending';

/** Projects with their panes, refetched whenever the host adds, changes or removes one. */
export function useProjects() {
  const queryClient = useQueryClient();
  const { profile } = useDaemon();
  const projects = useInvokeQuery<ProjectWithPanes[]>(PANES);
  const refetchPanes = () => void queryClient.invalidateQueries({ queryKey: [profile.id, PANES] });
  const refetchPanesAndAgents = () => {
    refetchPanes();
    // New panes bring new agent panels; the snapshot knows which agent each runs.
    void queryClient.invalidateQueries({ queryKey: [profile.id, WORKSPACE] });
  };
  useDaemonEvent('session:created', refetchPanesAndAgents);
  useDaemonEvent('session:deleted', () => {
    refetchPanesAndAgents();
    // Archiving emits session:deleted, so the Archived screen needs it too.
    void queryClient.invalidateQueries({ queryKey: [profile.id, ARCHIVED] });
  });
  useDaemonEvent('session:updated', refetchPanes);
  useDaemonEvent('project:updated', refetchPanes);
  return projects;
}

/** Loads once `enabled` turns on (the Archived section first opens), then stays cached. */
export function useArchivedProjects(enabled: boolean) {
  return useInvokeQuery<ProjectWithPanes[]>(ARCHIVED, [], { enabled });
}

/**
 * Changes the agent statuses the phone holds; before the first snapshot lands there are none to change.
 * One Pane's news doesn't make up for a list that failed or is from before a drop: only a read does,
 * so such a list keeps its mark.
 */
function useUpdateStatuses() {
  const { listsSince } = useDaemon();
  const queryClient = useQueryClient();
  const queryKey = useDaemonQueryKey(WORKSPACE);
  return (update: (snapshot: AgentStatusSnapshot) => AgentStatusSnapshot) => {
    const read = queryClient.getQueryCache().find<AgentStatusSnapshot>({ queryKey });
    if (!read?.state.data) return;
    const behind = read.state.status === 'error' || read.state.isInvalidated || read.state.dataUpdatedAt < listsSince;
    if (behind) read.setState({ data: update(read.state.data) });
    else queryClient.setQueryData<AgentStatusSnapshot>(queryKey, update(read.state.data));
  };
}

/** Every pane's agent status: a snapshot on (re)connect, then live `panel:agentStatus` events. */
export function useAgentStatuses() {
  const { client } = useDaemon();
  const queryClient = useQueryClient();
  const queryKey = useDaemonQueryKey(WORKSPACE);
  const updateStatuses = useUpdateStatuses();
  // Events that arrive while a snapshot is in flight may be newer than it. Each read keeps its own:
  // one that replaces another (the stream opened) starts before that one ends.
  const eventsDuringFetch = useRef<PanelAgentStatusEvent[] | null>(null);
  const screen = useScreenReads(queryKey);
  const statuses = useQuery<AgentStatusSnapshot>({
    ...screen,
    queryKey,
    queryFn: async () => {
      const events: PanelAgentStatusEvent[] = [];
      eventsDuringFetch.current = events;
      try {
        const workspace = await invokeChannel<RunpaneWorkspaceStateResult>(client, WORKSPACE, [{}]);
        const snapshot = agentStatusFromWorkspace(workspace, queryClient.getQueryData<AgentStatusSnapshot>(queryKey));
        return events.reduce(applyAgentStatusEvent, snapshot);
      } finally {
        if (eventsDuringFetch.current === events) eventsDuringFetch.current = null;
      }
    },
  });
  useDaemonEvent('panel:agentStatus', event => {
    const status = event.args[0] as PanelAgentStatusEvent | undefined;
    if (!status) return;
    eventsDuringFetch.current?.push(status);
    updateStatuses(snapshot => applyAgentStatusEvent(snapshot, status));
  });
  return statuses;
}

/** Clears a pane's Ready badge once it has been opened on this phone. */
export function useMarkPaneSeen() {
  const updateStatuses = useUpdateStatuses();
  return (paneId: string) => updateStatuses(snapshot => markSeen(snapshot, paneId));
}

export function usePendingPermissions() {
  const queryClient = useQueryClient();
  const { profile } = useDaemon();
  const pending = useInvokeQuery<PanePermissionRequest[]>(PERMISSIONS);
  const refetch = () => void queryClient.invalidateQueries({ queryKey: [profile.id, PERMISSIONS] });
  useDaemonEvent('permission:request', refetch);
  useDaemonEvent('permission:resolved', refetch);
  return pending;
}

export function useRespondToPermission() {
  return useInvokeMutation<[requestId: string, response: PanePermissionResponse]>('permission:respond', { invalidates: [PERMISSIONS] });
}

/** Stars or unstars a pane, updating the list before the host confirms. */
export function useToggleFavorite() {
  const queryClient = useQueryClient();
  const queryKey = useDaemonQueryKey(PANES);
  const mutation = useInvokeMutation<[paneId: string]>('sessions:toggle-favorite', { invalidates: [PANES] });
  return async (paneId: string) => {
    // A refetch already in flight would land after this write and undo it.
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData<ProjectWithPanes[]>(queryKey, projects =>
      projects && toggleFavorite(projects, paneId, new Date().toISOString()));
    await mutation.mutateAsync([paneId]);
  };
}

/**
 * Pauses or resumes every terminal tab of a Pane. The row grays out (or back) at once; the host's
 * update replaces the guess, and a failure refetches the real state.
 */
export function useSetPanePaused() {
  const queryClient = useQueryClient();
  const queryKey = useDaemonQueryKey(PANES);
  const pause = useInvokeMutation<[{ paneId: string }], RunpanePauseResult>('runpane:panes:pause', { invalidates: [PANES, WORKSPACE] });
  const resume = useInvokeMutation<[{ paneId: string }], RunpanePauseResult>('runpane:panes:resume', { invalidates: [PANES, WORKSPACE] });
  return async (paneId: string, paused: boolean) => {
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData<ProjectWithPanes[]>(queryKey, projects =>
      projects && setPanePaused(projects, paneId, paused ? { at: new Date().toISOString(), by: 'manual' } : undefined));
    const result = await (paused ? pause : resume).mutateAsync([{ paneId }]);
    if (!result.ok) throw new Error(result.message);
    // Pause leaves chat tabs running (D-187): what the person must know, for the caller to show.
    return result.chatTabsNotPaused ? result.message : undefined;
  };
}

/**
 * `sessions:delete` archives: it stops the agents, removes the worktree and
 * keeps the history. The row leaves the list at once; a failure brings it back.
 * `checked` archives although that deletes work git can't bring back (ARCHIVE_WOULD_LOSE_WORK).
 */
export function useArchivePane() {
  return useOptimisticRemoval('sessions:delete', PANES, [PANES, ARCHIVED, WORKSPACE]);
}

export function useRestorePane() {
  return useOptimisticRemoval('sessions:restore', ARCHIVED, [PANES, ARCHIVED, WORKSPACE]);
}

/** Only archived panes can be deleted for good. */
export function useDeleteArchivedPane() {
  return useOptimisticRemoval('sessions:permanent-delete', ARCHIVED, [ARCHIVED]);
}

function useOptimisticRemoval(channel: string, list: string, invalidates: string[]) {
  const queryClient = useQueryClient();
  const queryKey = useDaemonQueryKey(list);
  const mutation = useInvokeMutation<[paneId: string, options?: { checked: boolean }], { note?: string } | undefined>(channel, { invalidates });
  return async (paneId: string, options?: { checked: boolean }) => {
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData<ProjectWithPanes[]>(queryKey, projects => projects && removePane(projects, paneId));
    return mutation.mutateAsync(options ? [paneId, options] : [paneId]);
  };
}
