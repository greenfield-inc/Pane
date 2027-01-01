import type { NotifySharedState } from '@shared/types/notify';
import { SESSION_LIST_SUMMARY, type OrchestrationSessionListResult, type OrchestrationSessionSummary, type SessionActivity } from '@shared/types/orchestrationSession';
import type { PanePermissionRequest } from '@shared/types/permissions';
import type { RunpaneWorkspaceStateResult } from '@shared/types/runpaneOrchestration';

import { answerUnlessRefused } from '@/daemon/readOnlyAnswers';
import { agentStatusFromWorkspace } from '@/features/panes/agentStatus';
import type { ProjectWithPanes } from '@/features/panes/paneList';

import type { MachinePart, MachineSnapshot } from './allMachinesList';

/** The order `missed` names them in. */
const PARTS: readonly MachinePart[] = ['statuses', 'permissions', 'notify', 'sessions'];

/** One read of a channel on one machine, unwrapped; rejects when it fails or times out. */
export type MachineRead = <T>(channel: string, args?: unknown[]) => Promise<T>;

/** Hosts without a feature answer its channels with "No Pane daemon command registered". */
export function channelUnavailable(error: Error | null): boolean {
  return error?.message.includes('No Pane daemon command registered') ?? false;
}

/**
 * Who is working, from the connected machine's own read: nothing once a read fails, though the query
 * keeps its last answer, so rows go by the Panes' statuses instead of an old "Working".
 */
export function activityNow(read: { isError: boolean; data: SessionActivity[] | undefined }): SessionActivity[] | undefined {
  return read.isError ? undefined : read.data;
}

/**
 * One machine's lists from six reads. `previous` is its last answer: a Pane that was working
 * then and is idle now reads as Ready, and a read that failed keeps its last list and is named in
 * `missed`. `readOnly` says the phone is paired Read only, so the reads such a machine refuses
 * are answered here. Has no React or network of its own: the app passes reads made through a
 * client, and the iPhone widget extension passes the answers it fetched (features/widgets/extension).
 */
export async function machineSnapshotFrom(read: MachineRead, readOnly: boolean, previous: MachineSnapshot | undefined): Promise<MachineSnapshot> {
  // Hosts without Sessions, Notify or permission requests answer those reads as unknown
  // channels; the list goes on without them. Any other failure, such as a read that timed out,
  // keeps the last answer. Statuses have no "not there": without them nothing says whether an
  // agent is working, so a host that can't answer them is missing them.
  const missed = new Set<MachinePart>();
  const optional = <T,>(part: MachinePart, answer: Promise<T>, last: T | undefined) => answer.catch((error: Error) => {
    if (part !== 'statuses' && channelUnavailable(error)) return undefined;
    missed.add(part);
    return last;
  });
  const [projects, statuses, permissions, notify, sessions, activity] = await Promise.all([
    read<ProjectWithPanes[]>('sessions:get-all-with-projects'),
    // Against the last read, so a Pane that finished between reads shows as Ready.
    optional('statuses', read<RunpaneWorkspaceStateResult>('runpane:workspace:state', [{}])
      .then(workspace => agentStatusFromWorkspace(workspace, previous?.statuses)), previous?.statuses),
    optional('permissions', answerUnlessRefused(readOnly, 'permission:getPending', () => read<PanePermissionRequest[]>('permission:getPending')), previous?.permissions),
    optional('notify', answerUnlessRefused(readOnly, 'notify:remote-snapshot', () => read<NotifySharedState>('notify:remote-snapshot')), previous?.notify),
    optional('sessions', read<OrchestrationSessionListResult<OrchestrationSessionSummary>>('orchestration-sessions:list', [SESSION_LIST_SUMMARY]).then(list => list.sessions), previous?.sessions),
    // Who is working now is never kept from before: without an answer, rows go by their Panes' statuses.
    read<SessionActivity[]>('orchestration-sessions:activity-list').catch(() => undefined),
  ]);
  if (missed.size === 0) return { projects, statuses, permissions, notify, sessions, activity };
  return { projects, statuses, permissions, notify, sessions, activity, missed: PARTS.filter(part => missed.has(part)) };
}
