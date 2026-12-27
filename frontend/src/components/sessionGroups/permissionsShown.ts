import { useEffect, useState } from 'react';
import { ACCOUNT_VENDORS, type AccountChoices, type AgentAccount } from '../../../../shared/types/agentAccounts';
import type { GroupProject } from '../../../../shared/types/sessionGroups';
import { accountLabel } from '../../stores/accountsStore';

/** A group's permissions as its page shows them, unsaved changes included. `projects` null is any. */
export interface ShownPermissions {
  accounts: AccountChoices;
  projects: GroupProject[] | null;
}

/** The shown computer's projects; null until they are read, and from a Pane too old for group permissions. */
export function useGroupProjects(): GroupProject[] | null {
  const [projects, setProjects] = useState<GroupProject[] | null>(null);
  useEffect(() => {
    let current = true;
    void window.electronAPI.sessionGroups?.projects().then(answer => { if (current && answer.success && answer.data) setProjects(answer.data); }, () => undefined);
    return () => { current = false; };
  }, []);
  return projects;
}

/** The row's words: "Claude · work, 2 projects". */
export function permissionsSummary({ accounts, projects }: ShownPermissions, known: readonly AgentAccount[]): string {
  const parts = ACCOUNT_VENDORS.flatMap(vendor => accounts[vendor] ? [accountLabel(known, vendor, accounts[vendor])] : []);
  if (projects) parts.push(projects.length === 1 ? '1 project' : `${projects.length} projects`);
  return parts.join(', ') || 'No limits';
}
