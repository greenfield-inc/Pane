import type { ProjectColor, ProjectGroup, ProjectGroupLayout } from '../../../shared/types/project-groups';

/** One block of the sidebar's project list: a group and its projects, or the projects in no group. */
export interface ProjectSection<P> {
  group: ProjectGroup | null;
  projects: P[];
}

/** Keep empty groups, skip missing projects and keep the host's order within each section. */
export function arrangeProjects<P extends { id: number }>(projects: readonly P[], layout: ProjectGroupLayout): ProjectSection<P>[] {
  const byProject = new Map<number, P[]>();
  const sections: ProjectSection<P>[] = layout.groups.map(group => {
    const members: P[] = [];
    for (const id of group.projectIds) byProject.set(id, members);
    return { group, projects: members };
  });
  const ungrouped: P[] = [];
  for (const project of projects) (byProject.get(project.id) ?? ungrouped).push(project);
  if (ungrouped.length || !sections.length) sections.push({ group: null, projects: ungrouped });
  return sections;
}

/** Pane cycling includes folded groups. Numbered shortcuts follow only visible projects. */
export function sidebarProjectOrder<P>(sections: ProjectSection<P>[]) {
  return {
    orderedProjects: sections.flatMap(section => section.projects),
    shownProjects: sections.flatMap(section => section.group?.collapsed ? [] : section.projects),
  };
}

/** Count all matching groups in sidebar order, including the project's current group. */
export function duplicateGroupPositions(groups: readonly ProjectGroup[]) {
  const idsByName = new Map<string, string[]>();
  for (const { id, name } of groups) {
    const ids = idsByName.get(name);
    if (ids) ids.push(id);
    else idsByName.set(name, [id]);
  }
  const positions = new Map<string, string>();
  for (const ids of idsByName.values()) {
    if (ids.length > 1) ids.forEach((id, index) => positions.set(id, `(${index + 1} of ${ids.length})`));
  }
  return positions;
}

/** The colour set on a project, if any. */
export function projectColor(layout: ProjectGroupLayout, projectId: number): ProjectColor | null {
  return layout.projectColors[String(projectId)] ?? null;
}

/** The group that holds a project, if any. */
export function groupOfProject(layout: ProjectGroupLayout, projectId: number): ProjectGroup | null {
  return layout.groups.find(group => group.projectIds.includes(projectId)) ?? null;
}

function updateGroup(layout: ProjectGroupLayout, groupId: string, update: (group: ProjectGroup) => ProjectGroup): ProjectGroupLayout {
  return { ...layout, groups: layout.groups.map(group => (group.id === groupId ? update(group) : group)) };
}

/** A new, expanded group at the end of the groups, holding `projectIds` (taken out of any other group). */
export function createGroup(layout: ProjectGroupLayout, group: { id: string; name: string; projectIds?: number[] }): ProjectGroupLayout {
  const projectIds = group.projectIds ?? [];
  const taken = new Set(projectIds);
  return {
    ...layout,
    groups: [
      ...layout.groups.map(existing => ({ ...existing, projectIds: existing.projectIds.filter(id => !taken.has(id)) })),
      { id: group.id, name: group.name, color: null, collapsed: false, projectIds },
    ],
  };
}

export function renameGroup(layout: ProjectGroupLayout, groupId: string, name: string): ProjectGroupLayout {
  return updateGroup(layout, groupId, group => ({ ...group, name }));
}

/** Removes a group. Its projects stay, in no group. */
export function deleteGroup(layout: ProjectGroupLayout, groupId: string): ProjectGroupLayout {
  return { ...layout, groups: layout.groups.filter(group => group.id !== groupId) };
}

export function setGroupColor(layout: ProjectGroupLayout, groupId: string, color: ProjectColor | null): ProjectGroupLayout {
  return updateGroup(layout, groupId, group => ({ ...group, color }));
}

export function setGroupCollapsed(layout: ProjectGroupLayout, groupId: string, collapsed: boolean): ProjectGroupLayout {
  return updateGroup(layout, groupId, group => ({ ...group, collapsed }));
}

/** Moves a group one place up (-1) or down (1). A move past either end changes nothing. */
export function moveGroup(layout: ProjectGroupLayout, groupId: string, offset: -1 | 1): ProjectGroupLayout {
  const from = layout.groups.findIndex(group => group.id === groupId);
  const to = from + offset;
  if (from === -1 || to < 0 || to >= layout.groups.length) return layout;
  const groups = [...layout.groups];
  [groups[from], groups[to]] = [groups[to], groups[from]];
  return { ...layout, groups };
}

/** Puts a project in `groupId`, or in no group when it is null. A project is in one group at most. */
export function moveProjectToGroup(layout: ProjectGroupLayout, projectId: number, groupId: string | null): ProjectGroupLayout {
  return {
    ...layout,
    groups: layout.groups.map(group => {
      const others = group.projectIds.filter(id => id !== projectId);
      return { ...group, projectIds: group.id === groupId ? [...others, projectId] : others };
    }),
  };
}

export function setProjectColor(layout: ProjectGroupLayout, projectId: number, color: ProjectColor | null): ProjectGroupLayout {
  const projectColors = { ...layout.projectColors };
  if (color) projectColors[String(projectId)] = color;
  else delete projectColors[String(projectId)];
  return { ...layout, projectColors };
}
