import { useEffect, useMemo, useRef } from 'react';
import { useListedPanes, useIsLoopRun } from './useListedPanes';
import { persistExpandedProjects, useNavigationStore } from '../stores/navigationStore';
import { useSessionStore } from '../stores/sessionStore';
import { useSidebarProjectsStore } from '../stores/sidebar-projects-store';
import { useAttentionInboxStore } from '../stores/attentionInboxStore';
import { arrangeProjects, sidebarProjectOrder } from '../utils/project-groups';
import {
  createProjectById,
  flattenSessionsByProjects,
  getPinnedSessions,
  groupSessionsByProject,
} from '../utils/sessionOrdering';

/** The full sidebar, compact rail and shortcuts share the same listed Panes and order. */
export function useSidebarPanes() {
  const projects = useSidebarProjectsStore(state => state.projects);
  const projectGroups = useSidebarProjectsStore(state => state.layout);
  const sessions = useListedPanes();
  const isLoopRun = useIsLoopRun();
  const expandedProjects = useNavigationStore(state => state.expandedProjects);
  const viewingProjects = useNavigationStore(state =>
    state.activeView === 'sessions' && state.sidebarNavigationScope === 'repositories');
  const activeSessionId = useSessionStore(state => state.activeSessionId);
  const inboxActive = useAttentionInboxStore(state => state.enabled && !state.showAll);
  const inboxMembers = useAttentionInboxStore(state => state.members);

  // Opening a hidden loop run makes its Pane newly listed without creating it.
  // Start fresh on each host so restoring a selection keeps saved projects folded.
  const loaded = useSessionStore(state => state.isLoaded);
  const previousPanes = useRef<typeof sessions | null>(null);
  useEffect(() => {
    const previous = previousPanes.current;
    previousPanes.current = loaded ? sessions : null;
    if (!loaded || !previous || !activeSessionId || previous.some(pane => pane.id === activeSessionId)) return;
    const projectId = sessions.find(pane => pane.id === activeSessionId)?.projectId;
    if (projectId != null) persistExpandedProjects(useNavigationStore.getState().expandProject(projectId));
  }, [loaded, sessions, activeSessionId]);

  const projectById = useMemo(() => createProjectById(projects), [projects]);
  const sessionsByProject = useMemo(() => groupSessionsByProject(sessions), [sessions]);
  const pinnedSessions = useMemo(
    () => getPinnedSessions(sessions.filter(pane => !isLoopRun(pane.id)), projectById),
    [sessions, isLoopRun, projectById],
  );
  const sections = useMemo(() => arrangeProjects(projects, projectGroups), [projects, projectGroups]);
  const projectSections = useMemo(() => sections.map(section => {
    const foldedPanes = section.group?.collapsed ? flattenSessionsByProjects(section.projects, sessionsByProject) : [];
    const selected = viewingProjects && foldedPanes.some(pane => pane.id === activeSessionId);
    return { ...section, foldedPanes, selected };
  }), [sections, sessionsByProject, viewingProjects, activeSessionId]);

  const { orderedProjects, shownProjects } = useMemo(() => sidebarProjectOrder(sections), [sections]);
  const allProjectSessions = useMemo(
    () => flattenSessionsByProjects(orderedProjects, sessionsByProject),
    [orderedProjects, sessionsByProject],
  );
  // Number only rows the person can see. Cycling can still reach folded projects.
  const visibleSessions = useMemo(() => {
    if (inboxActive) return allProjectSessions.filter(session => inboxMembers.has(session.id));
    return flattenSessionsByProjects(shownProjects, sessionsByProject, expandedProjects);
  }, [inboxActive, inboxMembers, allProjectSessions, shownProjects, sessionsByProject, expandedProjects]);

  return {
    projects, projectGroups, projectById, projectSections, expandedProjects,
    sessions, sessionsByProject, pinnedSessions, allProjectSessions, visibleSessions,
  };
}

export type SidebarPanes = ReturnType<typeof useSidebarPanes>;
