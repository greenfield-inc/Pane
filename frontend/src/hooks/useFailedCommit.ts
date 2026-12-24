import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import type { Session } from '../types/session';
import { API } from '../utils/api';

interface FailedCommit { message: string; error: string }

/** The commit that failed last in each Pane and main checkout, until its next try. Their views go away while a slow hook still runs. */
const useFailedCommits = create<Readonly<Record<string, FailedCommit>>>(() => ({}));

/** Commits all changes. If that fails, the message is kept with the reason, for when it is tried again. */
export async function commitAll(sessionId: string, message: string): Promise<{ success: boolean; error?: string }> {
  useFailedCommits.setState(({ [sessionId]: _, ...others }) => others, true);
  let error: string | undefined;
  try {
    const response = await API.sessions.gitStageAndCommit(sessionId, message);
    if (response.success) return { success: true };
    error = response.error;
  } catch (thrown) {
    if (thrown instanceof Error) error = thrown.message;
  }
  error ||= 'Failed to commit changes';
  useFailedCommits.setState({ [sessionId]: { message, error } });
  return { success: false, error };
}

/** The commit that failed here. `show` gets the reason as it fails, or once the person comes back to it. */
export function useFailedCommit(session: Session | null | undefined, show: (error: string) => void): FailedCommit | undefined {
  const failed = useFailedCommits(commits => session ? commits[session.id] : undefined);
  const latest = useRef({ session, show });
  latest.current = { session, show };
  useEffect(() => {
    const status = latest.current.session?.gitStatus;
    // With nothing left to commit, something else has committed it since, such as the agent.
    const settled = status && !status.hasUncommittedChanges && !status.hasUntrackedFiles;
    if (failed && !settled) latest.current.show(failed.error);
  }, [session?.id, failed]);
  return failed;
}
