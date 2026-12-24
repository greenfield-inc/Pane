import { SESSION_LIST_SUMMARY } from '../../../shared/types/orchestrationSession';

/**
 * Whether an open Session on any reachable computer would move to the Branches and Workers commands
 * with "Use it in the Sessions I already have too", which the other computers follow. Answers at the
 * first one found. Archived Sessions don't count: they move only once reopened.
 */
export async function hasSessionsToMove(): Promise<boolean> {
  const machines = await window.electronAPI.machines.list();
  return new Promise(resolve => {
    const reads = machines.filter(machine => machine.status === 'online').map(async ({ id }) => {
      const { data } = await window.electronAPI.machines.read(id, 'orchestration-sessions:list', [SESSION_LIST_SUMMARY]);
      if (data.data?.sessions.some(session => !session.archived && !session.events)) resolve(true);
    });
    void Promise.allSettled(reads).then(() => resolve(false));
  });
}
