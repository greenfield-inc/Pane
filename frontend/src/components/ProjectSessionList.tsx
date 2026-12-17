import { useReadOnlyHost } from '../stores/readOnlyHostStore';
import { CompactSessionMenu, type CompactSessionMenuState } from './CompactSessionMenu';
import { memo, Fragment, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Check, ChevronDown, ChevronRight, Plus, GitBranch, Archive, GitPullRequest, GitPullRequestDraft, Pin, Monitor, MessageSquare, LayoutGrid, Server, Repeat, Inbox } from 'lucide-react';
import { SessionDetailTooltip } from './SessionDetailTooltip';
import { useSessionStore } from '../stores/sessionStore';
import { useNavigationStore } from '../stores/navigationStore';
import { isMissionControlEnabled, isProfilesEnabled, useConfigStore } from '../stores/configStore';
import { requestOpenNewPane } from '../utils/openNewSession';
import { SETTINGS_PREFERENCE_KEYS, normalizeSidebarPaneRowLayout, type SidebarPaneRowLayout } from '../types/settings';
import { CreateSessionDialog } from './CreateSessionDialog';
import { AddProjectDialog } from './AddProjectDialog';
import ProjectSettings from './ProjectSettings';
import { Tooltip } from './ui/Tooltip';
import { AgentStatusDot, PausedGlyph } from './ui/AgentStatusDot';
import { resumeIfOpenResumes } from '../utils/pause';
import { useSessionAgentDisplayStatus, useBlockedAgentCount } from '../hooks/useAgentStatus';
import { PANE_CHAT_SESSION_ID } from '../../../shared/types/paneChat';
import { API } from '../utils/api';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';
import { showActionError } from '../stores/errorStore';
import { cn } from '../utils/cn';
import { paneIconColor } from '../utils/paneIconColor';
import type { Session } from '../types/session';
import type { GitStatus } from '../../../shared/types/session';
import type { AgentDisplayStatus } from '../../../shared/types/agentStatus';
import type { Project } from '../types/project';
import type { ProjectGroup } from '../../../shared/types/project-groups';
import { usePanelStore } from '../stores/panelStore';
import { useAttentionInboxStore } from '../stores/attentionInboxStore';
import { paneHasWaitingQuestion, useNotifyStore } from '../stores/notifyStore';
import { rollupSessionAgentState } from '../../../shared/utils/agentStatus';
import { AutopilotNavRow } from './autopilot/AutopilotNavRow';
import { OrchestrationSessionNav } from './OrchestrationSessionNav';
import { confirmPaneArchive } from './archiveConfirm';
import { useSshHostsStore } from '../stores/sshHostsStore';
import { navigateToLoops, useLoopsStore } from '../stores/loopsStore';
import { LoopLabel, LoopMark } from './loops/LoopMark';
import type { SidebarPanes } from '../hooks/use-sidebar-panes';
import { useAnyLoopRunning } from './loops/loopRunView';
import { useApprovalsNav } from './approvals/useApprovalsNav';
import { toggleApprovals } from './approvals/approvalsNavigation';
import { TodosNavRow } from './todos/TodosNavRow';
import { ProfilesNavRow } from './profiles/ProfilesNavRow';
import { SSH_HOSTS_SESSION_ID } from '../../../shared/types/sshHosts';
import { DropLine, useRowReorder, type ReorderList, type RowReorder } from '../hooks/useRowReorder';
import { useErrorStore } from '../stores/errorStore';
import type { TerminalPanelState } from '../../../shared/types/panels';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import type { SidebarNavigationScope } from '../stores/navigationStore';
import { getRepositoryName } from '../utils/sessionOrdering';
import { useSidebarProjectsStore } from '../stores/sidebar-projects-store';
import {
  createGroup,
  deleteGroup,
  duplicateGroupPositions,
  groupOfProject,
  moveProjectToGroup,
} from '../utils/project-groups';
import { ProjectRow, type ProjectDrag } from './ProjectRow';
import { ProjectGroupGap, ProjectGroupGuide, ProjectGroupHeader } from './ProjectGroupRows';

const SIDEBAR_ROW_BASE = 'flex w-[calc(100%-1rem)] items-center text-left transition-colors';
const SIDEBAR_ROW_PADDING = 'mx-2 px-2';
const SIDEBAR_ROW_GAP = 'gap-2';
export const SIDEBAR_SECTION_ROW = 'pane-sidebar-projects-header sticky bottom-0 z-30 mt-3 flex h-8 w-full shrink-0 items-center justify-between gap-2 bg-surface-secondary pl-4 pr-3 py-1';
export const SIDEBAR_SECTION_LABEL = 'truncate text-[10px] font-semibold uppercase tracking-wider leading-4 text-text-tertiary';
export const SIDEBAR_SECTION_TOGGLE = 'group/section relative z-20 flex min-h-4 min-w-0 flex-1 items-center justify-between gap-2 text-left text-text-tertiary transition-colors hover:text-text-primary focus-visible:text-text-primary';

interface ProjectSessionListProps {
  panes: SidebarPanes;
  pinnedSectionExpanded: boolean;
  repositoriesSectionExpanded: boolean;
  onPinnedSectionExpandedChange: (expanded: boolean) => void;
  onRepositoriesSectionExpandedChange: (expanded: boolean) => void;
  sshHostsSectionExpanded: boolean;
  onSshHostsSectionExpandedChange: (expanded: boolean) => void;
  sessionsSectionExpanded: boolean;
  onSessionsSectionExpandedChange: (expanded: boolean) => void;
  showRemoteDesktopLink?: boolean;
  onRemoteDesktopClick?: () => void;
  remoteDesktopTooltip?: string;
}

export function ProjectSessionList({
  panes,
  pinnedSectionExpanded,
  repositoriesSectionExpanded,
  onPinnedSectionExpandedChange,
  onRepositoriesSectionExpandedChange,
  sshHostsSectionExpanded,
  onSshHostsSectionExpandedChange,
  sessionsSectionExpanded,
  onSessionsSectionExpandedChange,
  showRemoteDesktopLink = false,
  onRemoteDesktopClick,
  remoteDesktopTooltip,
}: ProjectSessionListProps) {
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [createForProject, setCreateForProject] = useState<Project | null>(null);
  const [settingsProject, setSettingsProject] = useState<Project | null>(null);
  const [showProjectSettings, setShowProjectSettings] = useState(false);
  const [sidebarPaneRowLayout, setSidebarPaneRowLayout] = useState<SidebarPaneRowLayout>('single');
  const {
    projects, projectGroups, projectById, projectSections, expandedProjects,
    sessions, sessionsByProject, pinnedSessions, allProjectSessions, visibleSessions,
  } = panes;

  // Add project dialog state
  const [showAddProjectDialog, setShowAddProjectDialog] = useState(false);

  const [drag, setDrag] = useState<ProjectDrag | null>(null);
  const groupPositions = useMemo(() => duplicateGroupPositions(projectGroups.groups), [projectGroups.groups]);
  // A group just made opens its name field once.
  const [renameGroupId, setRenameGroupId] = useState<string | null>(null);
  // A project can move to a different parent, which unmounts its menu trigger.
  const focusAfterMove = useRef<string | null>(null);
  useEffect(() => {
    const key = focusAfterMove.current;
    if (!key) return;
    focusAfterMove.current = null;
    document.querySelector<HTMLElement>(`[data-sidebar-key="${CSS.escape(key)}"]`)?.focus();
  }, [projectSections]);

  const allPanes = useSessionStore(s => s.sessions);
  const activeSessionId = useSessionStore(s => s.activeSessionId);
  const setActiveSession = useSessionStore(s => s.setActiveSession);
  const activeView = useNavigationStore(s => s.activeView);
  const sidebarNavigationScope = useNavigationStore(s => s.sidebarNavigationScope);
  const selectedOrchestrationSessionId = useOrchestrationSessionStore(s => s.selectedSessionId);
  const navigateToSessions = useNavigationStore(s => s.navigateToSessions);
  const navigateToPaneChat = useNavigationStore(s => s.navigateToPaneChat);
  const paneChatStatus = useSessionAgentDisplayStatus(PANE_CHAT_SESSION_ID);
  const orchestrationAvailability = useOrchestrationSessionStore(s => s.availability);
  const selectOrchestrationSession = useOrchestrationSessionStore(s => s.select);
  const navigateToMissionControl = useNavigationStore(s => s.navigateToMissionControl);
  const missionControlEnabled = useConfigStore(s => isMissionControlEnabled(s.config));
  const setSidebarNavigationScope = useNavigationStore(s => s.setSidebarNavigationScope);
  // Expansion state lives in the navigation store so the always-mounted
  // session hotkeys (useSessionNavigationHotkeys) see the same visible ordering
  const inboxEnabled = useAttentionInboxStore(s => s.enabled);
  const inboxShowAll = useAttentionInboxStore(s => s.showAll);
  const inboxMembers = useAttentionInboxStore(s => s.members);
  const dismissInboxPane = useAttentionInboxStore(s => s.dismiss);
  const setInboxShowAll = useAttentionInboxStore(s => s.setShowAll);
  const inboxActive = inboxEnabled && !inboxShowAll;

  useEffect(() => {
    let cancelled = false;

    const loadSidebarPaneRowLayout = async () => {
      try {
        const value = await API.preferences.get(SETTINGS_PREFERENCE_KEYS.sidebarPaneRowLayout);
        if (!cancelled) {
          setSidebarPaneRowLayout(normalizeSidebarPaneRowLayout(value));
        }
      } catch {
        if (!cancelled) setSidebarPaneRowLayout('single');
      }
    };

    const handlePreferenceChanged = (event: Event) => {
      // SAFETY: The registered DOM/custom-event source establishes this target and detail shape.
      const detail = (event as CustomEvent<{ layout?: SidebarPaneRowLayout }>).detail;
      setSidebarPaneRowLayout(normalizeSidebarPaneRowLayout(detail?.layout));
    };

    void loadSidebarPaneRowLayout();
    window.addEventListener('sidebar-pane-row-layout-changed', handlePreferenceChanged);

    return () => {
      cancelled = true;
      window.removeEventListener('sidebar-pane-row-layout-changed', handlePreferenceChanged);
    };
  }, []);

  // Group sessions by project
  const reorderPanes = useSessionStore(s => s.reorderPanes);
  const [paneOrderAnnouncement, setPaneOrderAnnouncement] = useState('');
  const reorderPane = useRowReorder(setPaneOrderAnnouncement);
  const readOnly = useReadOnlyHost();
  /** A project's Panes as one list; a move is saved on the host they run on. */
  const paneList = (projectId: number, panes: Session[]): ReorderList => ({
    id: `project:${projectId}`,
    keys: panes.map(pane => pane.id),
    save: (order) => {
      reorderPanes(projectId, order).catch((cause: unknown) => {
        setPaneOrderAnnouncement('');
        useErrorStore.getState().showError({
          title: 'The Pane order was not saved',
          error: `The list is back in its previous order. ${ipcErrorMessage(cause, 'The host did not answer.')}`,
        });
      });
    },
  });

  const loadError = useSidebarProjectsStore(state => state.loadError);
  const updateProjectGroups = useSidebarProjectsStore(s => s.update);

  const moveToGroup = (projectId: number, group: ProjectGroup | null) => {
    focusAfterMove.current = group?.collapsed ? `project-group-${group.id}` : `project-${projectId}`;
    updateProjectGroups(layout => moveProjectToGroup(layout, projectId, group?.id ?? null));
  };

  const createProjectGroup = (projectIds: number[]) => {
    const id = crypto.randomUUID();
    updateProjectGroups(layout => createGroup(layout, { id, name: 'New group', projectIds }));
    setRenameGroupId(id);
  };

  /** Agents across every session that are waiting on the user — the Mission Control badge. */
  const blockedAgentCount = useBlockedAgentCount();

  const handleSessionClick = useCallback((sessionId: string, scope: SidebarNavigationScope = 'repositories') => {
    setSidebarNavigationScope(scope);
    setActiveSession(sessionId);
    navigateToSessions();
  }, [navigateToSessions, setActiveSession, setSidebarNavigationScope]);

  const handleNewSession = (project: Project) => {
    // Profiles on (T-63): Create New as a Pane, with this project picked.
    if (isProfilesEnabled(useConfigStore.getState().config)) {
      requestOpenNewPane(project.id);
      return;
    }
    setCreateForProject(project);
    setShowCreateDialog(true);
  };

  const handleOpenProjectSettings = (project: Project) => {
    setSettingsProject(project);
    setShowProjectSettings(true);
  };

  const handleProjectUpdated = () => {
    window.dispatchEvent(new Event('project-changed'));
  };

  const handleProjectSettingsDeleted = () => {
    setShowProjectSettings(false);
    setSettingsProject(null);
    window.dispatchEvent(new Event('project-changed'));
  };

  const handleTogglePinnedSession = useCallback(async (sessionId: string) => {
    try {
      const response = await API.sessions.toggleFavorite(sessionId);
      if (!response.success) showActionError('Could not pin or unpin the Pane', response.error);
    } catch (e) {
      console.error('Failed to toggle pinned session:', e);
      showActionError('Could not pin or unpin the Pane', e);
    }
  }, []);

  const dropIntoGroup = (event: React.DragEvent, groupId: string | null) => {
    if (!drag || readOnly) return;
    event.preventDefault();
    setDrag(null);
    if (projectById.has(drag.projectId)) updateProjectGroups(layout => moveProjectToGroup(layout, drag.projectId, groupId));
  };

  const ungroupGap = drag && !readOnly && groupOfProject(projectGroups, drag.projectId)
    ? <ProjectGroupGap onDrop={event => dropIntoGroup(event, null)} />
    : null;

  const groupDropHandlers = (groupId: string) => ({
    onDragOver: (event: React.DragEvent) => {
      if (!drag) return;
      event.preventDefault();
      if (drag.overGroupId !== groupId) setDrag({ projectId: drag.projectId, overGroupId: groupId });
    },
    onDragLeave: () => {
      if (drag?.overGroupId === groupId) setDrag({ projectId: drag.projectId });
    },
    onDrop: (event: React.DragEvent) => dropIntoGroup(event, groupId),
  });

  const globalSessionIndex = useMemo(
    () => new Map(visibleSessions.map((session, index) => [session.id, index])),
    [visibleSessions],
  );

  const paneById = useMemo(
    () => new Map(allPanes.map(session => [session.id, session])),
    [allPanes],
  );

  const availablePaneIds = useMemo(
    () => new Set(sessions.filter(session => !session.archived && !session.isHidden).map(session => session.id)),
    [sessions],
  );

  const handleManagedPaneClick = useCallback(async (paneId: string, parentSessionId: string) => {
    handleSessionClick(paneId, 'orchestration');
    try {
      // Keep the parent Session selected so the top-level Sessions shortcut
      // returns to the conversation that owns the focused Pane.
      await selectOrchestrationSession({ sessionId: parentSessionId });
    } catch {
      // The Pane remains navigable if the orchestration selection cannot refresh.
    }
  }, [handleSessionClick, selectOrchestrationSession]);

  const renderManagedPane = useCallback((paneId: string, parentSessionId: string) => {
    const pane = paneById.get(paneId);
    if (!pane || pane.archived || pane.isHidden) return null;
    if (inboxActive && !inboxMembers.has(pane.id)) return null;

    return (
      <SessionRow
        key={`orchestration-${parentSessionId}-${pane.id}`}
        session={pane}
        isActive={activeView === 'sessions' && sidebarNavigationScope === 'orchestration' && parentSessionId === selectedOrchestrationSessionId && pane.id === activeSessionId}
        globalIndex={globalSessionIndex.get(pane.id) ?? -1}
        onClick={() => void handleManagedPaneClick(pane.id, parentSessionId)}
        onTogglePinned={() => void handleTogglePinnedSession(pane.id)}
        onDismiss={inboxActive ? () => dismissInboxPane(pane.id) : undefined}
        repositoryName={getRepositoryName(pane.projectId != null ? projectById.get(pane.projectId)?.name : undefined)}
        rowLayout={sidebarPaneRowLayout}
      />
    );
  }, [activeView, sidebarNavigationScope, selectedOrchestrationSessionId, activeSessionId, globalSessionIndex, handleManagedPaneClick, handleTogglePinnedSession, paneById, projectById, sidebarPaneRowLayout, inboxActive, inboxMembers, dismissInboxPane]);

  const renderProjectPanes = (projectId: number) => {
    const projectSessions = sessionsByProject.get(projectId);
    if (!expandedProjects.has(projectId) || !projectSessions?.length) return null;
    const list = readOnly ? null : paneList(projectId, projectSessions);
    const reorderSignature = list?.keys.join('\0');
    return (
      <div id={`project-sessions-${projectId}`}>
        {projectSessions.map((session) => (
          <SessionRow
            reorder={list ? reorderPane(list, session.id, session.name || 'Untitled') : undefined}
            reorderSignature={reorderSignature}
            key={session.id}
            session={session}
            isActive={activeView === 'sessions' && sidebarNavigationScope === 'repositories' && session.id === activeSessionId}
            globalIndex={globalSessionIndex.get(session.id) ?? -1}
            onClick={() => handleSessionClick(session.id, 'repositories')}
            onTogglePinned={() => handleTogglePinnedSession(session.id)}
            rowLayout={sidebarPaneRowLayout}
            nested
          />
        ))}
      </div>
    );
  };

  const pinnedPaneRows = pinnedSessions.length > 0 ? (
    <div>
      {pinnedSessions.map(({ session, label, repositoryName }) => (
        <SessionRow
          key={`pinned-${session.id}`}
          session={session}
          isActive={activeView === 'sessions' && sidebarNavigationScope === 'pinned' && session.id === activeSessionId}
          globalIndex={-1}
          displayName={label}
          repositoryName={repositoryName}
          onClick={() => handleSessionClick(session.id, 'pinned')}
          onTogglePinned={() => handleTogglePinnedSession(session.id)}
          rowLayout={sidebarPaneRowLayout}
        />
      ))}
    </div>
  ) : null;

  return (
    <>
      <div className="flex flex-col pb-2">

        {orchestrationAvailability === 'unavailable' || orchestrationAvailability === 'idle' ? (
          <button
            type="button"
            data-sidebar-item
            data-sidebar-key="pane-chat"
            onClick={() => {
              setSidebarNavigationScope('repositories');
              setActiveSession(null);
              navigateToPaneChat();
            }}
            className={cn(
              SIDEBAR_ROW_BASE,
              SIDEBAR_ROW_GAP,
              SIDEBAR_ROW_PADDING,
              'h-7 rounded-md text-[13px] hover:bg-surface-hover hover:text-text-primary',
              activeView === 'pane-chat'
                ? 'bg-surface-hover text-text-primary'
                : 'text-text-secondary',
            )}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>Pane Chat</span>
            <AgentStatusDot status={paneChatStatus} size="sm" className="ml-auto" />
          </button>
        ) : null}

        <LoopsNavRow active={activeView === 'loops'} />
        {/* Approvals sits right under Autopilot, which answers them for you (D-117). */}
        <AutopilotNavRow />
        <ApprovalsNavRow />
        <TodosNavRow />
        <ProfilesNavRow />

        {missionControlEnabled && (
          <button
            type="button"
            data-testid="mission-control-nav"
            data-sidebar-item
            data-sidebar-key="mission-control"
            onClick={() => {
              setSidebarNavigationScope('repositories');
              navigateToMissionControl();
            }}
            className={cn(
              SIDEBAR_ROW_BASE,
              SIDEBAR_ROW_GAP,
              SIDEBAR_ROW_PADDING,
              'h-7 rounded-md text-[13px] hover:bg-surface-hover hover:text-text-primary',
              activeView === 'mission-control'
                ? 'bg-surface-hover text-text-primary'
                : 'text-text-secondary',
            )}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span>Mission Control</span>
            {/* Agents waiting on an answer are worth seeing without opening the grid. */}
            {blockedAgentCount > 0 && (
              <span
                className="ml-auto flex items-center gap-1 rounded-full bg-status-error/15 px-1.5 text-[10px] font-medium tabular-nums text-status-error-on-tint"
                title={`${blockedAgentCount} ${blockedAgentCount === 1 ? 'agent needs' : 'agents need'} input`}
              >
                <AgentStatusDot status="blocked" size="sm" />
                {blockedAgentCount}
              </span>
            )}
          </button>
        )}

        {showRemoteDesktopLink && onRemoteDesktopClick && (
          <Tooltip content={remoteDesktopTooltip} side="right" className="block w-full">
            <button
              type="button"
              onClick={onRemoteDesktopClick}
              className={cn(SIDEBAR_ROW_BASE, SIDEBAR_ROW_GAP, SIDEBAR_ROW_PADDING, 'h-7 rounded-md text-[13px] text-text-secondary hover:bg-surface-hover hover:text-text-primary')}
            >
              <Monitor className="h-3.5 w-3.5" />
              <span>Remote Desktop</span>
            </button>
          </Tooltip>
        )}

        <OrchestrationSessionNav
          availablePaneIds={availablePaneIds}
          renderPane={renderManagedPane}
          pinnedPaneRows={pinnedPaneRows}
          pinnedSectionExpanded={pinnedSectionExpanded}
          onPinnedSectionExpandedChange={onPinnedSectionExpandedChange}
          sessionsSectionExpanded={sessionsSectionExpanded}
          onSessionsSectionExpandedChange={onSessionsSectionExpandedChange}
        />

        <SshHostsSection expanded={sshHostsSectionExpanded} onExpandedChange={onSshHostsSectionExpandedChange} />

        <div className={SIDEBAR_SECTION_ROW}>
          <button
            type="button"
            onClick={() => onRepositoriesSectionExpandedChange(!repositoriesSectionExpanded)}
            data-sidebar-key="projects"
            data-sidebar-item
            className={SIDEBAR_SECTION_TOGGLE}
          >
            <span className={SIDEBAR_SECTION_LABEL}>{inboxActive ? 'Inbox' : 'Projects'}</span>
            <span className="flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center opacity-0 transition-opacity group-hover/section:opacity-100 group-focus-visible/section:opacity-100">
              {repositoriesSectionExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-current" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-current" />
              )}
            </span>
          </button>
          <button
            type="button"
            data-testid="new-project"
            aria-label="New project"
            title="New project"
            onClick={() => setShowAddProjectDialog(true)}
            className="needs-full-access inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-interactive"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {repositoriesSectionExpanded && loadError && (
          <div role="status" className="mx-2 break-words px-2 py-1 text-[12px] text-text-secondary">
            {loadError}{' '}
            <button
              type="button"
              className="rounded text-text-primary underline focus-visible:ring-2 focus-visible:ring-interactive"
              onClick={async event => {
                const retry = event.currentTarget;
                await useSidebarProjectsStore.getState().load();
                // A successful retry can remount the list. Keep focus if the user moved on.
                if (!retry.isConnected && document.activeElement === document.body) {
                  document.querySelector<HTMLElement>('[data-sidebar-key="projects"]')?.focus();
                }
              }}
            >Retry</button>
          </div>
        )}

        {repositoriesSectionExpanded && inboxActive && (
          <div data-testid="attention-inbox">
            {visibleSessions.length === 0 && (
              <p className="mx-2 px-2 py-1 text-[12px] text-text-tertiary">Nothing needs you</p>
            )}
            {visibleSessions.map(session => (
              <SessionRow
                key={`inbox-${session.id}`}
                session={session}
                isActive={activeView === 'sessions' && sidebarNavigationScope === 'repositories' && session.id === activeSessionId}
                globalIndex={globalSessionIndex.get(session.id) ?? -1}
                onClick={() => handleSessionClick(session.id, 'repositories')}
                onTogglePinned={() => handleTogglePinnedSession(session.id)}
                onDismiss={() => dismissInboxPane(session.id)}
                rowLayout={sidebarPaneRowLayout}
              />
            ))}
          </div>
        )}

        {repositoriesSectionExpanded && inboxEnabled && (
          <AttentionInboxToggle
            sessions={allProjectSessions}
            members={inboxMembers}
            showAll={inboxShowAll}
            onShowAllChange={setInboxShowAll}
          />
        )}

        <p role="status" aria-live="polite" className="sr-only">{paneOrderAnnouncement}</p>
        {/* Projects */}
        {repositoriesSectionExpanded && !inboxActive && projectSections.map((section, sectionIndex) => {
          const { group, foldedPanes, selected } = section;
          return (
            <Fragment key={group ? `group-${group.id}` : 'ungrouped'}>
              {group && sectionIndex === 0 && ungroupGap}
              {group && (
                <ProjectGroupHeader
                  group={group}
                  projectCount={section.projects.length}
                  foldedPanes={foldedPanes}
                  selected={selected}
                  canMoveUp={sectionIndex > 0}
                  canMoveDown={sectionIndex < projectGroups.groups.length - 1}
                  renaming={renameGroupId === group.id}
                  onRenamingChange={editing => setRenameGroupId(editing ? group.id : null)}
                  onDelete={() => {
                    const next = projectGroups.groups[sectionIndex + 1] ?? projectGroups.groups[sectionIndex - 1];
                    const project = section.projects[0] ?? projects[0];
                    focusAfterMove.current = next ? `project-group-${next.id}` : project ? `project-${project.id}` : 'projects';
                    updateProjectGroups(layout => deleteGroup(layout, group.id));
                  }}
                  dropTarget={drag?.overGroupId === group.id}
                  {...groupDropHandlers(group.id)}
                />
              )}
              {!group?.collapsed && (
                <div id={group ? `project-group-${group.id}` : undefined} className={group ? 'relative mb-1 pl-5' : undefined}>
                  {group && <ProjectGroupGuide color={group.color} />}
                  {group && section.projects.length === 0 && (
                    <p
                      {...groupDropHandlers(group.id)}
                      className={cn(
                        'mx-2 rounded-md px-2 pb-1.5 pt-1 text-[12px] leading-[1.4]',
                        drag?.overGroupId === group.id ? 'bg-interactive/20 text-text-primary' : 'text-text-tertiary',
                      )}
                    >
                      {readOnly
                        ? "No projects yet. Pick this group in a project's menu."
                        : "No projects yet. Drag one here, or pick this group in a project's menu."}
                    </p>
                  )}
                  {section.projects.map(project => (
                    <ProjectRow
                      key={project.id}
                      project={project}
                      group={group}
                      groupPositions={groupPositions}
                      drag={drag}
                      onDragChange={setDrag}
                      onNewPane={handleNewSession}
                      onSettings={handleOpenProjectSettings}
                      onCreateGroup={createProjectGroup}
                      onMoveToGroup={moveToGroup}
                    >
                      {renderProjectPanes(project.id)}
                    </ProjectRow>
                  ))}
                </div>
              )}
              {group && ungroupGap}
            </Fragment>
          );
        })}
      </div>

      {/* Create Session Dialog */}
      {showCreateDialog && createForProject && (
        <CreateSessionDialog
          isOpen={showCreateDialog}
          onClose={() => {
            setShowCreateDialog(false);
            setCreateForProject(null);
          }}
          projectName={createForProject.name}
          projectId={createForProject.id}
        />
      )}

      {/* Add Project Dialog */}
      <AddProjectDialog
        isOpen={showAddProjectDialog}
        onClose={() => setShowAddProjectDialog(false)}
      />

      {settingsProject && (
        <ProjectSettings
          project={projectById.get(settingsProject.id) ?? settingsProject}
          isOpen={showProjectSettings}
          onClose={() => {
            setShowProjectSettings(false);
            setSettingsProject(null);
          }}
          onUpdate={handleProjectUpdated}
          onDelete={handleProjectSettingsDeleted}
        />
      )}
    </>
  );
}

// --- Loops nav entry ---

/** Opens the Loops page; shows how many loops exist and a blue dot while any run is working. */
export function LoopsNavRow({ active }: { active: boolean }) {
  const loops = useLoopsStore(s => s.loops);
  const running = useAnyLoopRunning(loops);
  return (
    <button
      type="button"
      data-testid="loops-nav"
      data-sidebar-item
      data-sidebar-key="loops"
      onClick={() => navigateToLoops()}
      className={cn(
        SIDEBAR_ROW_BASE,
        SIDEBAR_ROW_GAP,
        SIDEBAR_ROW_PADDING,
        'h-[var(--pane-sidebar-row-height,1.75rem)] my-[var(--pane-sidebar-row-gap,0px)] rounded-md text-[length:var(--pane-sidebar-row-text,13px)] hover:bg-surface-hover hover:text-text-primary',
        active ? 'bg-surface-hover text-text-primary' : 'text-text-secondary',
      )}
    >
      <Repeat className="h-3.5 w-3.5" />
      <span>Loops</span>
      {loops.length > 0 && (
        <span className="ml-auto flex items-center gap-1 text-[11px] tabular-nums text-text-tertiary">
          {/* The dot keeps its box while hidden, so the count never shifts. */}
          <span className="flex h-3 w-3 items-center justify-center" aria-hidden="true">
            <span className={cn('h-1.5 w-1.5 rounded-full bg-status-info', !running && 'invisible')} />
          </span>
          <span aria-label={running ? `${loops.length} loops, a run in progress` : `${loops.length} loops`}>{loops.length}</span>
        </span>
      )}
    </button>
  );
}

// --- Approvals nav entry ---

/**
 * Opens Approvals, and clicked again returns to the view you left. Its amber count is
 * everything waiting on you; at zero it shows none.
 */
export function ApprovalsNavRow() {
  const nav = useApprovalsNav();
  if (!nav.enabled) return null;
  return (
    <button
      type="button"
      data-testid="approvals-nav"
      data-sidebar-item
      data-sidebar-key="approvals"
      aria-pressed={nav.open}
      aria-label={nav.label}
      title={nav.title}
      onClick={toggleApprovals}
      className={cn(
        SIDEBAR_ROW_BASE,
        SIDEBAR_ROW_GAP,
        SIDEBAR_ROW_PADDING,
        'h-[var(--pane-sidebar-row-height,1.75rem)] my-[var(--pane-sidebar-row-gap,0px)] rounded-md text-[length:var(--pane-sidebar-row-text,13px)] hover:bg-surface-hover hover:text-text-primary',
        nav.open ? 'bg-surface-hover text-text-primary' : 'text-text-secondary',
      )}
    >
      <Inbox className="h-3.5 w-3.5" aria-hidden="true" />
      <span>Approvals</span>
      {nav.count > 0 && (
        <span className="ml-auto inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-status-warning px-[5px] text-[11px] font-semibold tabular-nums text-text-on-status-warning" aria-hidden="true">
          {nav.count}
        </span>
      )}
    </button>
  );
}

// --- Attention inbox footer ---

/** Hosts from the SSH config; hidden when it lists none. A click shows the host's tab in the SSH view. */
function SshHostsSection({ expanded, onExpandedChange }: { expanded: boolean; onExpandedChange: (expanded: boolean) => void }) {
  const hosts = useSshHostsStore(s => s.hosts);
  const rows = useSshHostsStore(s => s.rows);
  const configured = useMemo(() => new Set(hosts), [hosts]);
  const openHosts = useSshHostsStore(s => s.openHosts);
  const openHost = useSshHostsStore(s => s.open);
  const refresh = useSshHostsStore(s => s.refresh);
  const activeView = useNavigationStore(s => s.activeView);
  const activeHost = usePanelStore(s => {
    const activePanelId = s.activePanels[SSH_HOSTS_SESSION_ID];
    const panel = s.panels[SSH_HOSTS_SESSION_ID]?.find(candidate => candidate.id === activePanelId);
    // SAFETY: SSH view tabs are terminal panels, whose custom state is TerminalPanelState.
    return (panel?.state.customState as TerminalPanelState | undefined)?.sshHost;
  });
  const setSidebarNavigationScope = useNavigationStore(s => s.setSidebarNavigationScope);

  if (rows.length === 0) return null;
  const open = (alias: string, newTab: boolean) => {
    setSidebarNavigationScope('repositories');
    void openHost(alias, newTab);
  };

  return (
    <div className="contents ph-no-capture" role="group" aria-label="SSH hosts">
      <div data-testid="ssh-hosts-section-header" className="mt-3 flex h-8 w-full shrink-0 items-center justify-between gap-2 pl-4 pr-3 py-1">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => {
            if (!expanded) void refresh();
            onExpandedChange(!expanded);
          }}
          data-sidebar-item
          className={SIDEBAR_SECTION_TOGGLE}
        >
          <span className={SIDEBAR_SECTION_LABEL}>SSH hosts</span>
          <span className="flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center opacity-0 transition-opacity group-hover/section:opacity-100 group-focus-visible/section:opacity-100">
            {expanded ? <ChevronDown className="h-3.5 w-3.5 text-current" /> : <ChevronRight className="h-3.5 w-3.5 text-current" />}
          </span>
        </button>
      </div>
      {expanded && rows.map(alias => (
        <div key={alias} className="group/ssh-host relative">
          <button
            type="button"
            data-testid="ssh-host-row"
            data-sidebar-item
            title={`ssh ${alias}`}
            onClick={() => open(alias, false)}
            onContextMenu={event => {
              event.preventDefault();
              if (configured.has(alias)) open(alias, true);
            }}
            className={cn(
              SIDEBAR_ROW_BASE,
              SIDEBAR_ROW_GAP,
              SIDEBAR_ROW_PADDING,
              'h-7 rounded-md pr-8 text-[13px] hover:bg-surface-hover hover:text-text-primary',
              activeView === 'ssh' && activeHost === alias ? 'bg-surface-hover text-text-primary' : 'text-text-secondary',
            )}
          >
            <Server className="h-3.5 w-3.5 flex-shrink-0" />
            <span className="min-w-0 flex-1 truncate">{alias}</span>
          </button>
          {configured.has(alias) && <button
            type="button"
            aria-label={`New terminal on ${alias}`}
            title={`New terminal on ${alias}`}
            onClick={() => open(alias, true)}
            className="peer absolute right-3 top-0.5 inline-flex h-6 w-6 items-center justify-center rounded text-text-tertiary opacity-0 hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-interactive group-hover/ssh-host:opacity-100"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>}
          {/* The open-tab dot and the hover "+" share one fixed box, so neither shifts the row. */}
          {openHosts.has(alias) && <span className={cn('pointer-events-none absolute right-3 top-0.5 flex h-6 w-6 items-center justify-center', configured.has(alias) && 'group-hover/ssh-host:invisible peer-focus-visible:invisible')}>
            <span data-testid="ssh-host-open-dot" role="img" aria-label="Open tab" className="h-1.5 w-1.5 rounded-full bg-interactive" />
          </span>}
        </div>
      ))}
    </div>
  );
}

function AttentionInboxToggle({ sessions, members, showAll, onShowAllChange }: {
  sessions: readonly Session[];
  members: ReadonlySet<string>;
  showAll: boolean;
  onShowAllChange: (showAll: boolean) => void;
}) {
  const hidden = sessions.filter(session => !members.has(session.id));
  // Only this footer subscribes to live status, so background status changes
  // rerender one row, not the list.
  const running = usePanelStore(state => hidden.filter(session => (
    rollupSessionAgentState(state.agentStatus, state.agentStatusSession, session.id) === 'working'
  )).length);
  const idle = hidden.length - running;
  const summary = [running > 0 && `${running} running`, idle > 0 && `${idle} idle`].filter(Boolean).join(' · ');

  return (
    <button
      type="button"
      data-testid="attention-inbox-toggle"
      aria-label={showAll ? 'Show only Panes that need you' : 'Show all Panes'}
      onClick={() => onShowAllChange(!showAll)}
      className={cn(SIDEBAR_ROW_BASE, SIDEBAR_ROW_GAP, SIDEBAR_ROW_PADDING, 'h-7 rounded-md text-[12px] text-text-tertiary hover:bg-surface-hover hover:text-text-primary')}
    >
      <span className="min-w-0 flex-1 truncate tabular-nums">{showAll ? `${members.size} need you` : summary}</span>
      <span className="flex-shrink-0 font-medium">{showAll ? 'Inbox only' : 'Show all'}</span>
    </button>
  );
}

// --- Session row button content ---

/** Same footprint as AgentStatusDot, so the swap never shifts the row. */
function NotifyWaitingDot({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex h-3 w-3 flex-shrink-0 items-center justify-center', className)} role="status" aria-label="Notify question waiting">
      <span className="h-2 w-2 rounded-full bg-status-warning ring-status ring-status-warning/20" />
    </span>
  );
}

function NotifyWaitingLabel() {
  return <span className="ml-auto shrink-0 pl-1 text-[11px] text-status-warning-on-tint">Waiting</span>;
}

export const SessionRowContent = memo(function SessionRowContent({
  session,
  gs,
  iconColor,
  hasDiff,
  adds,
  dels,
  displayName,
  repositoryName,
  showActivity,
  showUnviewedCompleted,
  agentDisplayStatus,
  rowLayout,
  loopName,
  notifyWaiting,
}: {
  session: Session;
  gs: GitStatus | undefined;
  iconColor: string;
  hasDiff: boolean;
  adds: number;
  dels: number;
  displayName?: string;
  repositoryName?: string;
  showActivity: boolean;
  showUnviewedCompleted: boolean;
  agentDisplayStatus: AgentDisplayStatus;
  rowLayout: SidebarPaneRowLayout;
  /** The loop this Pane is a run of: the loop icon replaces the status dot, labelled "Loop: <name>". */
  loopName?: string;
  /** A Notify question from this Pane is waiting: an amber dot and "Waiting". */
  notifyWaiting: boolean;
}) {
  const title = displayName || gs?.prTitle || session.name || 'Untitled';
  // A paused Pane is grayed out in place: muted name and icon, the pause glyph in the dot's box, no Waiting mark.
  const paused = Boolean(session.paused);
  const waiting = notifyWaiting && !paused;
  const statusIndicator = (className?: string) => paused
    ? <PausedGlyph size="sm" className={cn('flex-shrink-0', className)} />
    : loopName !== undefined
      ? <LoopMark loopName={loopName} className={className} />
      : waiting
      ? <NotifyWaitingDot className={className} />
      : <AgentStatusDot status={agentDisplayStatus} size="sm" className={cn('flex-shrink-0', className)} />;
  const titleTone = paused ? 'font-normal text-text-muted' : 'font-medium text-text-primary';
  const branchIconColor = paused ? 'text-text-disabled' : iconColor;
  const prNumber = gs?.prNumber;
  const PullRequestIcon = gs?.prIsDraft ? GitPullRequestDraft : GitPullRequest;
  const trailingLabel = loopName !== undefined ? <LoopLabel loopName={loopName} /> : waiting && <NotifyWaitingLabel />;
  const showMetadata = Boolean(prNumber || hasDiff || session.worktreeOwnership === 'external');
  // The repository yields all its space before the Pane name gives up any.
  const repositoryLabel = repositoryName ? (
    <span className="min-w-0 shrink-[9999] truncate text-[11px] text-text-muted">{repositoryName}</span>
  ) : null;

  if (rowLayout === 'single') {
    return (
      <div className="flex min-w-0 w-full items-center gap-1.5">
        {prNumber ? (
          <PullRequestIcon className={`w-3.5 h-3.5 flex-shrink-0 ${branchIconColor}`} />
        ) : (
          <GitBranch className={`w-3.5 h-3.5 flex-shrink-0 ${branchIconColor}`} />
        )}
        {statusIndicator()}
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className={cn(
            'min-w-0 truncate text-[13px] decoration-status-info decoration-2 underline-offset-4',
            titleTone,
            showActivity && !paused && 'animate-sidebar-active-label',
            showUnviewedCompleted && 'underline decoration-dashed'
          )}>
            {title}
          </span>
          {repositoryLabel}
        </span>
        {trailingLabel}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 w-full items-start gap-1.5">
      {prNumber ? (
        <PullRequestIcon className={`mt-0.5 w-3.5 h-3.5 flex-shrink-0 ${branchIconColor}`} />
      ) : (
        <GitBranch className={`mt-0.5 w-3.5 h-3.5 flex-shrink-0 ${branchIconColor}`} />
      )}
      {statusIndicator('mt-0.5')}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className={cn(
            'min-w-0 truncate text-[13px] leading-5 decoration-status-info decoration-2 underline-offset-4',
            titleTone,
            showActivity && !paused && 'animate-sidebar-active-label',
            showUnviewedCompleted && 'underline decoration-dashed'
          )}>
            {title}
          </span>
          {repositoryLabel}
          {trailingLabel}
        </span>
        {showMetadata && (
          <span className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[10px] font-semibold leading-3">
            {prNumber && (
              <span className="text-text-tertiary">#{prNumber}</span>
            )}
            {hasDiff && (
              <>
                <span className="text-status-success">+{adds}</span>
                <span className="text-status-error">-{dels}</span>
              </>
            )}
            {session.worktreeOwnership === 'external' && (
              <span className="text-text-tertiary">External</span>
            )}
          </span>
        )}
      </div>
    </div>
  );
});

// --- Session row sub-component ---

interface SessionRowProps {
  session: Session;
  isActive: boolean;
  globalIndex: number;
  onClick: () => void;
  onTogglePinned: () => void;
  /** Attention inbox only: hide the row until the agent works again. */
  onDismiss?: () => void;
  displayName?: string;
  repositoryName?: string;
  rowLayout: SidebarPaneRowLayout;
  nested?: boolean;
  /** Drag and Alt+Up/Down within the row's project. */
  reorder?: RowReorder;
  /** Stable key sequence for the row's reorder list so memoized rows update when sibling order changes. */
  reorderSignature?: string;
}

interface GitStatusIPCResponse {
  success: boolean;
  gitStatus?: GitStatus;
}

const SessionRow = memo(function SessionRow({
  session, isActive, globalIndex, onClick,
  onTogglePinned, onDismiss, displayName, repositoryName, rowLayout, nested = false, reorder,
}: SessionRowProps) {
  const [contextMenu, setContextMenu] = useState<CompactSessionMenuState | null>(null);
  const initialGitStatusRequestRef = useRef<string | null>(null);

  const hasUnviewedCompletedActivity = usePanelStore(s => Boolean(s.unviewedCompletedActivity[session.id]));
  const agentDisplayStatus = useSessionAgentDisplayStatus(session.id);
  const loopName = useLoopsStore(s => s.runsBySessionId.get(session.id)?.loop.name);
  const notifyWaiting = useNotifyStore(s => paneHasWaitingQuestion(s.snapshot, session.id));

  // Queue the initial refresh even when cached status is available, so cached
  // PR state is corrected by the background git/PR refresh path.
  useEffect(() => {
    if (initialGitStatusRequestRef.current === session.id || session.archived || session.status === 'error') return;
    initialGitStatusRequestRef.current = session.id;
    const fetchStatus = async () => {
      try {
        if (!window.electron?.invoke) return;
        // SAFETY: The named IPC/API channel contract establishes this response payload type.
        const res = await window.electron.invoke(
          'sessions:get-git-status',
          session.id,
          false,
          true
        ) as GitStatusIPCResponse;
        if (res?.success && res.gitStatus) {
          useSessionStore.getState().updateSessionGitStatus(session.id, res.gitStatus);
        }
      } catch {
        // Silently fail
      }
    };
    fetchStatus();
  }, [session.id, session.archived, session.status]);

  const gs = session.gitStatus;

  const iconColor = paneIconColor(session);

  const adds = (gs?.commitAdditions ?? 0) + (gs?.additions ?? 0);
  const dels = (gs?.commitDeletions ?? 0) + (gs?.deletions ?? 0);
  const hasDiff = adds > 0 || dels > 0;
  const showActivity = agentDisplayStatus === 'working';
  const accessibleName = displayName || gs?.prTitle || session.name || 'Untitled';
  const openButtonRef = useRef<HTMLButtonElement>(null);
  // The dialog names the Pane as this row does, and focus comes back to the row when it closes.
  const archive = () => confirmPaneArchive(session, { label: accessibleName, returnFocus: openButtonRef.current });
  // Composite translucent row tokens over an opaque base to mask the title.
  const actionSurfaceClassName = cn(
    'flex h-full items-center bg-surface-secondary transition-opacity group-hover/session:opacity-100 group-focus-within/session:opacity-100',
    isActive
      ? 'bg-[linear-gradient(var(--color-surface-selected),var(--color-surface-selected))]'
      : 'group-hover/session:bg-[linear-gradient(var(--color-surface-hover),var(--color-surface-hover))]'
  );

  return (<>
    <div
      data-pane-part="sidebar-pane"
      data-row-key={reorder ? session.id : undefined}
      {...reorder?.drag}
      onKeyDown={reorder?.onKeyDown}
      onContextMenu={event => { event.preventDefault(); setContextMenu({ session, x: event.clientX, y: event.clientY }); }}
      className={cn(
        'group/session relative mx-2 flex w-[calc(100%-1rem)] items-center gap-1 rounded-md text-left transition-colors',
        nested ? 'pl-6' : 'pl-2',
        // A pinned row's pin stays visible, so its text ends before the pin.
        session.isFavorite ? 'pr-9' : 'pr-2',
        rowLayout === 'single' ? 'py-1' : 'py-1.5',
        isActive ? 'bg-surface-selected' : 'hover:bg-surface-hover'
      )}
      data-sidebar-selected={isActive || undefined}
    >
      {reorder && <DropLine edge={reorder.indicator} />}
      <Tooltip
        content={<SessionDetailTooltip session={session} gitStatus={session.gitStatus} showName showDiffStats={false} globalIndex={globalIndex} />}
        side="right"
        interactive
      >
        <button
          type="button"
          ref={openButtonRef}
          data-row-open
          data-sidebar-item
          data-sidebar-key={`pane-${session.id}`}
          onClick={() => { resumeIfOpenResumes({ kind: 'pane', id: session.id }, Boolean(session.paused)); onClick(); }}
          aria-current={isActive ? 'page' : undefined}
          aria-label={accessibleName}
          className="absolute inset-0 z-0 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-interactive"
        />
      </Tooltip>
      <div className="pointer-events-none contents">
        <SessionRowContent
          session={session}
          gs={gs}
          iconColor={iconColor}
          hasDiff={hasDiff}
          adds={adds}
          dels={dels}
          displayName={accessibleName}
          repositoryName={repositoryName}
          showActivity={showActivity}
          showUnviewedCompleted={hasUnviewedCompletedActivity && !isActive && !showActivity}
          agentDisplayStatus={agentDisplayStatus}
          rowLayout={rowLayout}
          loopName={loopName}
          notifyWaiting={notifyWaiting}
        />
      </div>

      {/* Each action masks only its own area, inset 2px so the row's focus ring
          stays whole. A pinned row shows just the pin at rest; hover or
          keyboard focus reveals Archive as well. */}
      <div className="absolute inset-y-0.5 right-2 z-10 flex items-center">
        {onDismiss && (
          <div className={cn(actionSurfaceClassName, 'pr-0.5 opacity-0')}>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onDismiss(); }}
              className="inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-text-muted hover:bg-surface-hover hover:text-text-primary"
              title="Dismiss"
              aria-label={`Dismiss ${accessibleName}`}
            >
              <Check className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <div className={cn('needs-full-access', actionSurfaceClassName, 'pr-0.5 opacity-0')}>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); archive(); }}
            className="inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-text-muted hover:bg-surface-hover hover:text-status-error"
            title="Archive"
            aria-label={`Archive ${accessibleName}`}
          >
            <Archive className="h-3.5 w-3.5" />
          </button>
        </div>
        {loopName === undefined && <div className={cn('needs-full-access', actionSurfaceClassName, session.isFavorite ? 'opacity-100' : 'opacity-0')}>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onTogglePinned(); }}
            className="inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-text-muted hover:bg-surface-hover hover:text-text-tertiary"
            title={session.isFavorite ? 'Unpin' : 'Pin'}
            aria-label={`${session.isFavorite ? 'Unpin' : 'Pin'} ${accessibleName}`}
          >
            <Pin className="h-3.5 w-3.5 rotate-45" />
          </button>
        </div>}
      </div>
    </div>
    {contextMenu && (
      <CompactSessionMenu menu={contextMenu} onClose={() => setContextMenu(null)}
        onArchive={() => { setContextMenu(null); archive(); }}
        // A loop's run Pane is never pinned.
        onTogglePinned={loopName === undefined ? () => { setContextMenu(null); onTogglePinned(); } : undefined} />
    )}
  </>);
}, (prev, next) => (
  prev.session === next.session
  && prev.isActive === next.isActive
  && prev.globalIndex === next.globalIndex
  && prev.displayName === next.displayName
  && prev.repositoryName === next.repositoryName
  && prev.rowLayout === next.rowLayout
  && prev.nested === next.nested
  && Boolean(prev.onDismiss) === Boolean(next.onDismiss)
  && Boolean(prev.reorder) === Boolean(next.reorder)
  && (prev.reorder?.indicator ?? null) === (next.reorder?.indicator ?? null)
  && prev.reorderSignature === next.reorderSignature
));
