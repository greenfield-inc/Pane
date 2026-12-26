import type { AgentDisplayStatus } from '@shared/types/agentStatus';
import type { OrchestrationSessionSummary } from '@shared/types/orchestrationSession';
import type { TerminalPausedMark } from '@shared/types/panels';

/** The fields of `sessions:get-all-with-projects` the app reads (shared/types/session.ts). */
interface PaneSession {
  id: string;
  name: string;
  baseBranch?: string;
  isFavorite?: boolean;
  favoritePinnedAt?: string;
  archived?: boolean;
  isHidden?: boolean;
  /** ISO times. Older hosts may leave either out. */
  createdAt?: string;
  lastActivity?: string;
  /** When someone last opened it, on any device, as SQLite's UTC `YYYY-MM-DD HH:MM:SS`. */
  lastViewedAt?: string;
  /** Set while every terminal tab is paused. Older hosts leave it out. */
  paused?: TerminalPausedMark;
}

export interface ProjectWithPanes {
  id: number;
  name: string;
  /** The repository open on the desktop. */
  active?: boolean;
  sessions?: PaneSession[];
}

export interface PaneListEntry {
  id: string;
  name: string;
  projectId: number;
  projectName: string;
  baseBranch?: string;
  isFavorite: boolean;
  status: AgentDisplayStatus;
  agent?: string;
  paused?: TerminalPausedMark;
}

export type SidebarSection = 'pinned' | 'sessions' | 'repositories' | 'archived';
export type SectionExpansion = Record<SidebarSection, boolean>;

export const DEFAULT_EXPANSION: SectionExpansion = { pinned: true, sessions: true, repositories: true, archived: false };

export type SidebarItem =
  | { type: 'section'; key: string; section: SidebarSection; title: string; expanded: boolean; count?: number }
  | { type: 'repo'; key: string; projectId: number; title: string }
  | { type: 'pane'; key: string; pane: PaneListEntry; label: string; nested?: boolean }
  | {
    type: 'session';
    key: string;
    session: OrchestrationSessionSummary;
    label: string;
    paneCount: number;
    nestedExpanded: boolean;
  }
  | { type: 'archived'; key: string; kind: 'session' | 'pane'; id: string; label: string; detail?: string }
  | { type: 'note'; key: string; text: string; danger?: boolean; retry?: 'sessions' | 'archived' }
  /** Archived's rows while they load, drawn as a skeleton. */
  | { type: 'loading'; key: string };

interface StatusLookup {
  status: (paneId: string) => AgentDisplayStatus;
  agent: (paneId: string) => string | undefined;
}

export interface SidebarInput {
  projects: ProjectWithPanes[];
  /** `unavailable` on hosts without Sessions; undefined while they load. */
  sessions: OrchestrationSessionSummary[] | 'unavailable' | undefined;
  sessionsError?: string;
  archivedError?: string;
  /** Loaded the first time Archived opens; undefined until then. */
  archivedProjects: ProjectWithPanes[] | undefined;
  expanded: SectionExpansion;
  /** The Sessions whose panes show; the rest are collapsed. */
  openSessions: readonly string[];
  query: string;
  lookup: StatusLookup;
}

/**
 * The PWA drawer's rows (frontend/src/remote/components/RemoteSidebar.tsx):
 * Pinned (Sessions, then panes newest pin first), Sessions with their panes
 * nested, Repositories with every pane, and Archived. A collapsed section keeps
 * its header. `query` keeps Sessions and panes whose names contain every word;
 * while searching, empty sections and repositories are left out (Archived too,
 * once it is open and loaded), and nothing is returned when nothing matches.
 */
export function buildSidebar(input: SidebarInput): SidebarItem[] {
  const { expanded } = input;
  const words = input.query.toLowerCase().split(/\s+/).filter(Boolean);
  const searching = words.length > 0;
  const matches = (text: string) => words.every(word => text.toLowerCase().includes(word));
  const sessionsSupported = input.sessions !== 'unavailable';
  const allSessions = Array.isArray(input.sessions) ? input.sessions : [];

  const paneById = new Map<string, PaneListEntry>();
  const repositories: Array<{ project: ProjectWithPanes; panes: PaneListEntry[] }> = [];
  const pinnedPanes: Array<{ pane: PaneListEntry; label: string; pinnedAt: string }> = [];
  for (const project of input.projects) {
    const panes: PaneListEntry[] = [];
    for (const session of project.sessions ?? []) {
      if (session.archived || session.isHidden) continue;
      const pane: PaneListEntry = {
        id: session.id,
        name: session.name,
        projectId: project.id,
        projectName: project.name,
        baseBranch: session.baseBranch,
        isFavorite: Boolean(session.isFavorite),
        status: input.lookup.status(session.id),
        agent: input.lookup.agent(session.id),
        paused: session.paused,
      };
      paneById.set(pane.id, pane);
      if (!matches(`${session.name} ${project.name} ${session.baseBranch ?? ''}`)) continue;
      panes.push(pane);
      if (pane.isFavorite) pinnedPanes.push({ pane, label: pinnedPaneLabel(project.name, pane.name), pinnedAt: session.favoritePinnedAt ?? '' });
    }
    if (panes.length > 0 || !searching) repositories.push({ project, panes });
  }
  pinnedPanes.sort((a, b) => b.pinnedAt.localeCompare(a.pinnedAt) || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));

  const activeSessions = allSessions.filter(session => !session.archived && matches(session.name));
  const pinnedSessions = activeSessions.filter(session => session.isPinned);

  const sessionRows = (session: OrchestrationSessionSummary, placement: 'pinned' | 'sessions'): SidebarItem[] => {
    const panes = session.associations.flatMap(association => paneById.get(association.paneId) ?? []);
    const nestedKey = `${placement}:${session.id}`;
    const nestedExpanded = input.openSessions.includes(session.id);
    return [
      { type: 'session', key: nestedKey, session, label: session.name || 'Untitled', paneCount: panes.length, nestedExpanded },
      ...(nestedExpanded ? panes.map(pane => ({ type: 'pane' as const, key: `${nestedKey}:${pane.id}`, pane, label: pane.name, nested: true })) : []),
    ];
  };
  const section = (name: SidebarSection, title: string, rows: () => SidebarItem[], count?: number): SidebarItem[] => [
    { type: 'section', key: `section-${name}`, section: name, title, expanded: expanded[name], count },
    ...(expanded[name] ? rows() : []),
  ];

  const items: SidebarItem[] = [];
  if (pinnedSessions.length + pinnedPanes.length > 0) {
    items.push(...section('pinned', 'Pinned', () => [
      ...pinnedSessions.flatMap(session => sessionRows(session, 'pinned')),
      ...pinnedPanes.map(({ pane, label }) => ({ type: 'pane' as const, key: `pinned-${pane.id}`, pane, label })),
    ]));
  }
  if (sessionsSupported && (!searching || activeSessions.length > 0)) {
    items.push(...section('sessions', 'Sessions', () => {
      if (input.sessionsError) return [{ type: 'note', key: 'sessions-error', text: input.sessionsError, danger: true, retry: 'sessions' }];
      if (Array.isArray(input.sessions) && activeSessions.length === 0) {
        return [{ type: 'note', key: 'sessions-empty', text: 'Create a Session to keep intent and discussion together.' }];
      }
      return activeSessions.flatMap(session => sessionRows(session, 'sessions'));
    }));
  }
  if (repositories.length > 0 || !searching) {
    items.push(...section('repositories', 'Repositories', () => repositories.flatMap(({ project, panes }) => [
      { type: 'repo' as const, key: `project-${project.id}`, projectId: project.id, title: project.name },
      ...panes.map(pane => ({ type: 'pane' as const, key: pane.id, pane, label: pane.name })),
    ])));
  }
  const archivedSessions = allSessions
    .filter(session => session.archived && matches(session.name))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const archivedPanes = (input.archivedProjects ?? []).flatMap(project => (project.sessions ?? [])
    .filter(pane => matches(`${pane.name} ${project.name}`))
    .map(pane => ({ pane, project })));
  const archivedCount = input.archivedProjects ? archivedSessions.length + archivedPanes.length : undefined;
  // An open, loaded archive with no match says nothing during a search.
  const archivedMatches = !(searching && expanded.archived && archivedCount === 0 && !input.archivedError);
  if (searching && items.length === 0 && !(expanded.archived && archivedMatches)) return [];
  if (archivedMatches) items.push(...section('archived', 'Archived', () => {
    const errors: SidebarItem[] = input.archivedError ? [{ type: 'note', key: 'archived-error', text: input.archivedError, danger: true, retry: 'archived' }] : [];
    if (!input.archivedProjects && errors.length) return errors;
    if (!input.archivedProjects) return [{ type: 'loading', key: 'archived-loading' }];
    if (archivedCount === 0 && errors.length) return errors;
    if (archivedCount === 0) return [{ type: 'note', key: 'archived-empty', text: 'No archived panes' }];
    return [
      ...errors,
      ...archivedSessions.map(session => ({
        type: 'archived' as const, key: `archived-${session.id}`, kind: 'session' as const, id: session.id, label: session.name || 'Untitled',
      })),
      ...archivedPanes.map(({ pane, project }) => ({
        type: 'archived' as const, key: `archived-${pane.id}`, kind: 'pane' as const, id: pane.id, label: pane.name || 'Untitled', detail: project.name,
      })),
    ];
  }, archivedCount || undefined));
  return items;
}

/** The PWA's pinned-row label: the project cut to six characters, then the pane. */
function pinnedPaneLabel(projectName: string, paneName: string): string {
  const project = projectName.length > 6 ? `${projectName.slice(0, 6)}...` : projectName;
  return `${project}/${paneName}`;
}

/** Optimistic copy of what `sessions:toggle-favorite` does on the host. */
export function toggleFavorite(projects: ProjectWithPanes[], paneId: string, now: string): ProjectWithPanes[] {
  return projects.map(project => ({
    ...project,
    sessions: project.sessions?.map(session => session.id !== paneId ? session : {
      ...session,
      isFavorite: !session.isFavorite,
      favoritePinnedAt: session.isFavorite ? undefined : now,
    }),
  }));
}

export function removePane(projects: ProjectWithPanes[], paneId: string): ProjectWithPanes[] {
  return projects.map(project => ({ ...project, sessions: project.sessions?.filter(session => session.id !== paneId) }));
}

/** Optimistic copy of a Pane pause or resume, until the host's update lands. */
export function setPanePaused(projects: ProjectWithPanes[], paneId: string, paused: TerminalPausedMark | undefined): ProjectWithPanes[] {
  return projects.map(project => ({
    ...project,
    sessions: project.sessions?.map(session => session.id === paneId ? { ...session, paused } : session),
  }));
}
