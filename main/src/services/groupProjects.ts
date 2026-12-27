import path from 'path';
import { PaneError } from '../../../shared/paneError';
import type { GroupProject, ProjectLimit } from '../../../shared/types/sessionGroups';
import type { Project } from '../database/models';
import { getAppDirectory } from '../utils/appDirectory';
import { savedSessions } from './orchestrationSessionStore';
import { readRepositoryIdentity } from './repositoryIdentity';
import { sessionOf, type SecretTab } from './secretUse';
import { sessionGroupStore } from './sessionGroups';

/** Who asks for a Pane: its tab, and the Session its new Pane is to join. */
interface Asker {
  tab?: SecretTab;
  sessionId?: string;
}

/** The projects an asker's Session is kept to by its group now; undefined for any. The tab counts also when it wants the Pane in no Session. */
export function projectLimitOf({ tab, sessionId }: Asker): ProjectLimit | undefined {
  const groups = sessionGroupStore(getAppDirectory()).list();
  for (const session of [sessionOf(tab ?? {}), savedSessions().find(item => item.id === sessionId)]) {
    const group = groups.find(item => item.id === session?.groupId);
    if (group?.permissions?.projects) return { group: group.name, projects: group.permissions.projects };
  }
  return undefined;
}

/** How a group names a project: by its repository, or by its folder's name when it has no remote. */
async function groupProject(project: Project): Promise<GroupProject> {
  const identity = await readRepositoryIdentity(project);
  return { key: identity ?? `folder:${path.basename(project.path.replace(/[\\/]+$/, '').replace(/\\/g, '/'))}`, name: project.name };
}

/** This computer's projects for a group's page; two folders of one repository are one project. */
export async function groupProjects(projects: readonly Project[]): Promise<GroupProject[]> {
  const byKey = new Map<string, GroupProject>();
  for (const project of await Promise.all(projects.map(groupProject))) if (!byKey.has(project.key)) byKey.set(project.key, project);
  return [...byKey.values()].sort((first, second) => first.name.localeCompare(second.name));
}

/**
 * Refuses a new Pane in a project outside the asker's group (docs/SESSIONS.md, "What a group's Sessions may
 * use"). Every agent's way to a new Pane ends in `panes create` or `panes adopt`, which both ask here; Pane's
 * own window doesn't, so the person can still open one. `sent` is the limit another computer sent along.
 */
export async function refuseOtherProject(project: Project, asker: Asker, sent: ProjectLimit | undefined): Promise<void> {
  const limits = [projectLimitOf(asker), sent].filter(limit => limit !== undefined);
  if (limits.length === 0) return;
  const { key } = await groupProject(project);
  const limit = limits.find(item => !item.projects.some(allowed => allowed.key === key));
  if (!limit) return;
  const names = limit.projects.map(allowed => allowed.name).join(', ');
  throw new PaneError(
    'PROJECT_NOT_IN_GROUP',
    `Sessions in the ${limit.group} group open new Panes only in ${names ? `these projects: ${names}` : 'no project'}. ${project.name} isn't one of them, so nothing was created.`,
    `${names ? 'Use one of those projects, or ask' : 'Ask'} the person to add ${project.name} on the ${limit.group} group's page > Permissions, or to open the Pane themselves in Pane's window.`,
  );
}
