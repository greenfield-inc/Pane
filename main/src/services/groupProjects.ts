import { createHash } from 'crypto';
import os from 'os';
import path from 'path';
import { PaneError } from '../../../shared/paneError';
import type { GroupProject, ProjectLimit } from '../../../shared/types/sessionGroups';
import type { Project } from '../database/models';
import { getAppDirectory } from '../utils/appDirectory';
import { savedSessions } from './orchestrationSessionStore';
import { readFirstCommit, readRepositoryIdentity } from './repositoryIdentity';
import { sessionOf, type SecretTab } from './secretUse';
import { groupPermissionsPage, sessionGroupStore } from './sessionGroups';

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
    const projects = group?.permissions?.projects?.chosen;
    if (session && group && projects) return { group: group.name, projects, panes: [session.internalSessionId, ...session.associations.map(association => association.paneId)] };
  }
  return undefined;
}

/**
 * How a group names a project: by its repository, or, with no remote, by its folder's name and first
 * commit. Before a first commit nothing says whether two folders are one project, so each is its own.
 */
async function groupProject(project: Project): Promise<GroupProject> {
  const identity = await readRepositoryIdentity(project);
  if (identity) return { key: identity, name: project.name };
  const folder = path.basename(project.path.replace(/[\\/]+$/, '').replace(/\\/g, '/'));
  const start = await readFirstCommit(project) ?? createHash('sha256').update(`${os.hostname()}\n${project.path}`).digest('hex');
  return { key: `folder:${folder}:${start}`, name: project.name };
}

/** This computer's projects for a group's page; two folders of one repository are one project. */
export async function groupProjects(projects: readonly Project[]): Promise<GroupProject[]> {
  const byKey = new Map<string, GroupProject>();
  for (const project of await Promise.all(projects.map(groupProject))) if (!byKey.has(project.key)) byKey.set(project.key, project);
  return [...byKey.values()].sort((first, second) => first.name.localeCompare(second.name));
}

/**
 * Refuses new work in a project outside the asker's group (docs/SESSIONS.md, "A group's accounts and
 * projects"). Every agent's way to a new Pane ends in `panes create` or `panes adopt`, and to a new tab in
 * `panels create`; those ask here, and so do `runpane start` and `sessions associate` before a Pane that is
 * already there joins the Session. Pane's own window doesn't, so the person can still do either. `sent` is
 * the limit another computer sent along; `paneId` is a Pane already there, allowed when the Session has it.
 */
export async function refuseOtherProject(project: Project, asker: Asker, sent: ProjectLimit | undefined, paneId?: string): Promise<void> {
  const limits = [projectLimitOf(asker), sent].filter(limit => limit !== undefined).filter(limit => !paneId || !limit.panes.includes(paneId));
  if (limits.length === 0) return;
  const { key } = await groupProject(project);
  const limit = limits.find(item => !item.projects.some(allowed => allowed.key === key));
  if (!limit) return;
  const names = limit.projects.map(allowed => allowed.name).join(', ');
  throw new PaneError(
    'PROJECT_NOT_IN_GROUP',
    `Sessions in the ${limit.group} group start work only in ${names ? `these projects: ${names}` : 'no project'}. ${project.name} isn't one of them, so nothing was changed.`,
    `${names ? 'Use one of those projects, or ask' : 'Ask'} the person to add ${project.name} ${groupPermissionsPage(limit.group)}, or to open it themselves in Pane's window.`,
  );
}
