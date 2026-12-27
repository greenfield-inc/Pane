import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import type {
  OrchestrationSessionListResult,
  OrchestrationSessionSummary,
  OrchestrationSessionUpdateInput,
  OrchestrationSessionView,
  SessionActivity,
} from '@shared/types/orchestrationSession';
import type { RunpanePauseResult } from '@shared/types/runpaneOrchestration';

import { useDaemon, useDaemonEvent, useDaemonQueryKey, useInvokeMutation, useInvokeQuery } from '@/daemon';
import { channelUnavailable } from '@/features/allMachines/machineSnapshotRead';
import { reorderSessions } from '@/features/home/sessionReorder';
import { useOpenSessions } from '@/features/panes/useOpenSessions';

import { sessionViewArgs } from './sessionAhead';

type SessionView = OrchestrationSessionView<{ id: string; name: string }>;
/** The Session list as the phone reads it, without each Session's activity log and profile (`invokeChannel`). */
type SessionList = OrchestrationSessionListResult<OrchestrationSessionSummary>;

const LIST = 'orchestration-sessions:list';
const ACTIVITY = 'orchestration-sessions:activity-list';
const GET = 'orchestration-sessions:get';
const PANES = 'sessions:get-all-with-projects';

/**
 * Every Session on the host, refetched when the host reports a change. Hosts
 * without Sessions answer with "No Pane daemon command registered"; `unavailable`
 * hides the Sessions section there.
 */
export function useSessions() {
  const queryClient = useQueryClient();
  const { profile } = useDaemon();
  const sessions = useInvokeQuery<SessionList>(LIST, [], { retry: false });
  useDaemonEvent('orchestration-sessions:changed', () => {
    void queryClient.invalidateQueries({ queryKey: [profile.id, LIST] });
    // An open Session follows the desktop when its agent changes.
    void queryClient.invalidateQueries({ queryKey: [profile.id, GET] });
  });
  // A list read since this screen mounted says which Sessions are gone; one painted from the phone may miss a newer one.
  const fresh = sessions.isFetchedAfterMount && !sessions.isError ? sessions.data?.sessions : undefined;
  useEffect(() => {
    if (fresh) useOpenSessions.getState().keepSessions(profile.id, fresh.map(session => session.id));
  }, [fresh, profile.id]);
  return { ...sessions, unavailable: sessionsUnavailable(sessions.error) };
}

/** Which Sessions have an agent at work, read again each time the host says one changed. */
export function useSessionActivity() {
  const queryClient = useQueryClient();
  const queryKey = useDaemonQueryKey(ACTIVITY);
  useDaemonEvent('orchestration-sessions:activity', () => void queryClient.invalidateQueries({ queryKey }));
  return useInvokeQuery<SessionActivity[]>(ACTIVITY, [], { retry: false });
}

/** Hosts without Sessions answer their channels with "No Pane daemon command registered". */
export const sessionsUnavailable = channelUnavailable;

/** A Session with its workspace Pane and agent chat. Never selects it on the host, so the desktop stays put. */
export function useSessionView(sessionId: string) {
  return useInvokeQuery<SessionView>(GET, sessionViewArgs(sessionId));
}

/** Pins, unpins, archives or restores a Session, updating the list before the host confirms. */
export function useUpdateSession() {
  const queryClient = useQueryClient();
  const queryKey = useDaemonQueryKey(LIST);
  const mutation = useInvokeMutation<[{ sessionId: string }, OrchestrationSessionUpdateInput]>('orchestration-sessions:update', { invalidates: [LIST] });
  return async (sessionId: string, update: Pick<OrchestrationSessionUpdateInput, 'isPinned' | 'archived'>) => {
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData<SessionList>(queryKey, list => list && {
      ...list,
      sessions: list.sessions.map(session => session.id === sessionId ? { ...session, ...update, updatedAt: new Date().toISOString() } : session),
    });
    await mutation.mutateAsync([{ sessionId }, update]);
  };
}

/** Saves the order of one list of Sessions on the host, shown at once (`reorderSessions`). */
export function useReorderSessions() {
  const queryClient = useQueryClient();
  const queryKey = useDaemonQueryKey(LIST);
  const mutation = useInvokeMutation<[{ sessionIds: string[] }]>('orchestration-sessions:reorder', { invalidates: [LIST] });
  return (sessionIds: string[]) => reorderSessions({ queryClient, queryKey }, sessionIds, ids => mutation.mutateAsync([{ sessionIds: ids }]));
}

/** Pauses or resumes a Session's chat and every Pane in it, graying the row out (or back) at once. */
export function useSetSessionPaused() {
  const queryClient = useQueryClient();
  const queryKey = useDaemonQueryKey(LIST);
  const pause = useInvokeMutation<[{ sessionId: string }], RunpanePauseResult>('runpane:sessions:pause', { invalidates: [LIST, PANES] });
  const resume = useInvokeMutation<[{ sessionId: string }], RunpanePauseResult>('runpane:sessions:resume', { invalidates: [LIST, PANES] });
  return async (sessionId: string, paused: boolean) => {
    await queryClient.cancelQueries({ queryKey });
    const mark = paused ? { at: new Date().toISOString(), by: 'manual' as const } : undefined;
    queryClient.setQueryData<SessionList>(queryKey, list => list && {
      ...list,
      sessions: list.sessions.map(session => session.id === sessionId ? { ...session, paused: mark } : session),
    });
    const result = await (paused ? pause : resume).mutateAsync([{ sessionId }]);
    if (!result.ok) throw new Error(result.message);
    // Pause leaves chat tabs running (D-187): what the person must know, for the caller to show.
    return result.chatTabsNotPaused ? result.message : undefined;
  };
}
