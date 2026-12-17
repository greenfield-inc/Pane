import { ReadOnlyPill } from './machines/ReadOnlyPill';
import { isReadOnlyHost, useReadOnlyHost } from '../stores/readOnlyHostStore';
import { useActiveMachineStore } from '../stores/activeMachineStore';
import { NewDialog } from './NewDialog';
import { onOpenNewDialogRequest } from '../utils/openNewDialog';
import { onOpenNewPaneRequest, onOpenNewSessionRequest } from '../utils/openNewSession';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ProjectSessionList } from './ProjectSessionList';
import { confirmPaneArchive } from './archiveConfirm';
import { ArchiveButton } from './ArchiveButton';
import { ArrowUpDown, BookOpen, ChevronDown, ChevronRight, Info, Key, Keyboard, LayoutGrid, FolderGit2, Home, Monitor, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Pin, Power, Settings as SettingsIcon, Plus, RefreshCw, MessageSquare, Repeat, Search, Inbox, Server, SquareTerminal } from 'lucide-react';
import { SessionDetailTooltip } from './SessionDetailTooltip';
import { IconButton } from './ui/Button';
import { PaneMarkButton } from './PaneMarkButton';
import { Tooltip } from './ui/Tooltip';
import { ResourcesButton } from './machineHealth/ResourcesButton';
import { Kbd } from './ui/Kbd';
import { formatKeyDisplay } from '../utils/hotkeyUtils';
import { useHotkeyStore } from '../stores/hotkeyStore';
import { useHotkey } from '../hooks/useHotkey';
import { Dropdown } from './ui/Dropdown';
import type { DropdownItem } from './ui/Dropdown';
import { useSessionStore } from '../stores/sessionStore';
import { useNavigationStore } from '../stores/navigationStore';
import { useSidebarProjectsStore } from '../stores/sidebar-projects-store';
import { AgentStatusDot, PausedGlyph } from './ui/AgentStatusDot';
import { resumeIfOpenResumes } from '../utils/pause';
import { cn } from '../utils/cn';
import { isMac } from '../utils/platformUtils';
import { SIDEBAR_RAIL_WIDTH } from '../utils/sidebarDock';
import { useSessionAgentDisplayStatus, useBlockedAgentCount } from '../hooks/useAgentStatus';
import { PANE_CHAT_SESSION_ID } from '../../../shared/types/paneChat';
import { API } from '../utils/api';
import { showActionError } from '../stores/errorStore';
import type { Project } from '../types/project';
import type { Session } from '../types/session';
import { useSessionNavigationHotkeys } from '../hooks/useSessionNavigationHotkeys';
import { useRemoteRuntimeState } from '../hooks/useRemoteRuntimeState';
import { useConnectionPresence } from '../hooks/useConnectionPresence';
import { useAppBuildInfo } from '../hooks/useAppBuildInfo';
import { CompactSessionMenu, type CompactSessionMenuState } from './CompactSessionMenu';
import { getRemoteFooterStatus } from '../utils/remoteRuntimePresentation';
import { getHostingSummary } from '../utils/machineList';
import { useMachines } from '../hooks/useMachines';
import { MachineMark, MachineMarkStack } from './machines/MachineMark';
import { RemoteHostSwitcher } from './RemoteHostSwitcher';
import { AllMachinesSidebar } from './machines/AllMachinesSidebar';
import { usePaneSort } from '../hooks/usePaneSort';
import { isAllMachinesOn, startAllMachinesFeed, useAllMachinesStore } from '../stores/allMachinesStore';
import { isMissionControlEnabled, isProfilesEnabled, isTodosEnabled, useConfigStore } from '../stores/configStore';
import { useSidebarPanes } from '../hooks/use-sidebar-panes';
import { projectColor, setGroupCollapsed } from '../utils/project-groups';
import { ProjectAgentStatus, ProjectGroupGuide, GroupFolder, ProjectInitial } from './ProjectGroupRows';
import { DiscordIcon } from './DiscordIcon';
import { requestOpenSettings } from '../utils/openSettings';

const openSecrets = () => requestOpenSettings({ category: 'secrets' });
import { OrchestrationSessionNav } from './OrchestrationSessionNav';
import { AutopilotRailButton } from './autopilot/AutopilotNavRow';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { useSshHostsRefresh, useSshHostsStore } from '../stores/sshHostsStore';
import { navigateToLoops, useLoopsStore } from '../stores/loopsStore';
import { useApprovalsNav } from './approvals/useApprovalsNav';
import { toggleApprovals } from './approvals/approvalsNavigation';
import { TodosRailButton } from './todos/TodosNavRow';
import { ProfilesRailButton } from './profiles/ProfilesNavRow';
import { useTodosMachines, useTodosRefresh } from '../stores/todosStore';
import { useAnyLoopRunning } from './loops/loopRunView';
import { useRestartToUpdateStore } from '../stores/restartToUpdateStore';
import { RestoreRegionButton } from './RestoreRegionButton';
import { useRegionActions } from '../hooks/useRegionNavigation';
import { RESTART_PILL_LABELS, restartPillDescription, restartPillLabel } from './restartToUpdateCopy';

// --- Collapsed sidebar tooltip content ---

// The rail draws every Pane with the Pane icon; agent status sits on its corner.
function CompactPaneIcon({ sessionId, paused, testId }: { sessionId: string; paused: boolean; testId: string }) {
  const status = useSessionAgentDisplayStatus(sessionId);
  return (
    <>
      <SquareTerminal data-testid={testId} aria-hidden="true" className={cn('h-4 w-4', paused && 'text-text-disabled')} />
      {paused
        ? <PausedGlyph size="sm" className="absolute bottom-0 right-0" />
        : <AgentStatusDot status={status} size="sm" className="absolute bottom-0 right-0" />}
    </>
  );
}

function CollapsedProjectTooltip({ project, sessionCount }: { project: Project; sessionCount: number }) {
  return (
    <div className="max-w-xs space-y-1">
      <p className="text-[11px] text-text-primary font-medium">{project.name}</p>
      <p className="text-[10px] text-text-tertiary font-mono break-all">{project.path}</p>
      <p className="text-[10px] text-text-tertiary">
        {sessionCount} {sessionCount === 1 ? 'workspace' : 'workspaces'}
      </p>
    </div>
  );
}

function CompactSessionTooltip({
  session,
  label,
}: {
  session: Session;
  label: string;
}) {
  return (
    <div className="max-w-xs space-y-1.5">
      <p className="text-[11px] font-medium leading-snug text-text-primary whitespace-pre-wrap break-words">
        {label}
      </p>
      <div className="border-t border-border-primary" />
      <SessionDetailTooltip session={session} showName={false} />
    </div>
  );
}

interface SidebarProps {
  /** Spread across the main area (P4); the header shows a pressed restore button. */
  maximized?: boolean;
  onAboutClick: () => void;
  onSettingsClick: () => void;
  onRemoteSettingsClick: () => void;
  /** Opens Remote Access with this Tailscale machine's password field. */
  onMachinePasswordRequest: (machineName: string) => void;
  width: number;
  onResize: (e: React.MouseEvent) => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  /** Title-bar slot the toggle and menu render into; null keeps them in the sidebar header. */
  titleBarControlsSlot?: HTMLDivElement | null;
  onHelpClick: () => void;
  /** Opens the keyboard shortcut sheet (⌘/). */
  onShortcutsClick: () => void;
  onDocsClick: () => void;
  onFeedbackClick: () => void;
  onDiscordClick: () => void;
  /** Opens the Software Update dialog when a release can only be installed by hand. */
  onUpdateAvailableClick: () => void;
}

const REMOTE_DESKTOP_URL = 'https://remotedesktop.google.com/access';
const REMOTE_DESKTOP_TOOLTIP = 'Use Remote Desktop to access the host device for Electron apps, native windows, and UI running on the remote machine.';
type SidebarSection = 'pinned' | 'repositories' | 'sshHosts' | 'sessions';
const COMPACT_RAIL_BUTTON = 'relative flex h-9 min-h-9 w-9 min-w-9 shrink-0 items-center justify-center rounded transition-colors focus:outline-none focus:ring-2 focus:ring-interactive';
const COMPACT_RAIL_IDLE = 'text-text-tertiary hover:bg-surface-hover hover:text-text-primary';
const COMPACT_RAIL_ACTIVE = 'bg-surface-selected text-text-primary';


const HelpCircleIcon = ({ className }: { className?: string }) => (
  <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
  </svg>
);

export function Sidebar({ maximized = false, onAboutClick, onSettingsClick, onRemoteSettingsClick, onMachinePasswordRequest, width, onResize, collapsed, onToggleCollapse, titleBarControlsSlot, onHelpClick, onShortcutsClick, onDocsClick, onFeedbackClick, onDiscordClick, onUpdateAvailableClick }: SidebarProps) {
  // Five icons and Home share the bottom row; below 240 px they shrink so Home keeps its icon.
  const footerIconSize = width < 240 ? 'h-7 w-7' : 'h-8 w-8';
  const footerIconClassName = `pane-press inline-flex ${footerIconSize} flex-shrink-0 items-center justify-center rounded-md text-text-tertiary hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle`;
  // Maximize spreads the sidebar over the main area; minimize collapses it to its rail (P4).
  const shellRef = useRef<HTMLDivElement>(null);
  const setMaximizedRegion = useNavigationStore((s) => s.setMaximizedRegion);
  useRegionActions(shellRef, {
    toggleMaximize: () => setMaximizedRegion(maximized ? null : 'sidebar'),
    minimize: () => { if (!collapsed) onToggleCollapse?.(); },
  });
  const showFooterHomeLabel = width >= 260;
  const hotkeys = useHotkeyStore((s) => s.hotkeys);
  const hotkeyDisplay = useCallback((id: string) => {
    const keys = hotkeys.get(id)?.keys;
    return keys ? formatKeyDisplay(keys) : null;
  }, [hotkeys]);
  // The sidebar's search opens the same launcher as its shortcut.
  const openSearch = useCallback(() => hotkeys.get('open-command-palette')?.action(), [hotkeys]);
  const { version, gitCommit, worktreeName } = useAppBuildInfo();
  const [sidebarSectionExpansion, setSidebarSectionExpansion] = useState<Record<SidebarSection, boolean>>({
    pinned: true,
    repositories: true,
    sshHosts: true,
    sessions: true,
  });
  const { connectionState: remoteConnectionState, hostState: remoteHostState } = useRemoteRuntimeState();
  const { presence: remotePresence } = useConnectionPresence(remoteConnectionState);
  const hydrateExpandedProjects = useNavigationStore(s => s.hydrateExpandedProjects);
  const hydrateExpandedSessions = useNavigationStore(s => s.hydrateExpandedSessions);
  const hydrateExpandedArchivedProjects = useNavigationStore(s => s.hydrateExpandedArchivedProjects);

  useEffect(() => {
    let cancelled = false;

    const loadUIState = async () => {
      try {
        const result = await window.electronAPI.uiState.getExpanded();
        if (cancelled) return;
        if (result.success && result.data) {
          hydrateExpandedProjects(result.data.expandedProjects ?? []);
          hydrateExpandedSessions(result.data.expandedSessions ?? []);
          hydrateExpandedArchivedProjects(result.data.expandedArchivedProjects ?? []);
          setSidebarSectionExpansion({
            pinned: result.data.pinnedSectionExpanded ?? true,
            repositories: result.data.repositoriesSectionExpanded ?? true,
            sshHosts: result.data.sshHostsSectionExpanded ?? true,
            sessions: result.data.sessionsSectionExpanded ?? true,
          });
        }
      } catch (error) {
        console.error('Failed to load UI state:', error);
      }
    };

    void loadUIState();

    return () => {
      cancelled = true;
    };
  }, [hydrateExpandedArchivedProjects, hydrateExpandedProjects, hydrateExpandedSessions]);

  const handleSidebarSectionExpandedChange = useCallback((section: SidebarSection, expanded: boolean) => {
    setSidebarSectionExpansion(prev => ({
      ...prev,
      [section]: expanded,
    }));

    void window.electronAPI.uiState.saveSidebarSectionExpanded(section, expanded).catch(error => {
      console.error('Failed to save sidebar section expanded state:', error);
    });
  }, []);

  const handlePinnedSectionExpandedChange = useCallback((expanded: boolean) => {
    handleSidebarSectionExpandedChange('pinned', expanded);
  }, [handleSidebarSectionExpandedChange]);


  const handleRepositoriesSectionExpandedChange = useCallback((expanded: boolean) => {
    handleSidebarSectionExpandedChange('repositories', expanded);
  }, [handleSidebarSectionExpandedChange]);

  const handleSshHostsSectionExpandedChange = useCallback((expanded: boolean) => {
    handleSidebarSectionExpandedChange('sshHosts', expanded);
  }, [handleSidebarSectionExpandedChange]);

  const handleSessionsSectionExpandedChange = useCallback((expanded: boolean) => {
    handleSidebarSectionExpandedChange('sessions', expanded);
  }, [handleSidebarSectionExpandedChange]);




  const restartState = useRestartToUpdateStore((state) => state.state);
  const toggleRestartToast = useRestartToUpdateStore((state) => state.togglePillToast);
  const restartLabel = restartPillLabel(restartState);
  const restartDescription = restartPillDescription(restartState) ?? '';
  const openRestartToUpdate = restartState?.readyVersion ? toggleRestartToast : onUpdateAvailableClick;
  const activeSessionId = useSessionStore((state) => (collapsed ? state.activeSessionId : null));
  const setActiveSession = useSessionStore((state) => state.setActiveSession);
  const remoteFooterStatus = useMemo(
    () => getRemoteFooterStatus(remoteConnectionState, remoteHostState, remotePresence),
    [remoteConnectionState, remoteHostState, remotePresence],
  );
  const remoteFooterTooltip = (
    <div className="max-w-[260px] space-y-1">
      <p className="text-[11px] font-medium text-text-primary">{remoteFooterStatus.title}</p>
      <p className="text-[10px] text-text-tertiary">{remoteFooterStatus.description}</p>
    </div>
  );
  const showRemoteDesktopLink = remoteConnectionState.mode === 'remote' && remoteConnectionState.status === 'connected';
  const fetchConfig = useConfigStore((state) => state.fetchConfig);
  // Profiles live in the config store; a host imported or connected outside
  // Settings shows up here once the connection it caused is pushed.
  useEffect(() => {
    void fetchConfig().catch(() => undefined);
  }, [fetchConfig, remoteConnectionState.mode, remoteConnectionState.activeProfileId]);
  // Tailscale machines are listed once after start-up and again each time the menu opens.
  const { machines, select: selectMachine, switchingId, refresh: refreshMachines } = useMachines({ connectionState: remoteConnectionState });
  const activeMachine = machines.find((machine) => machine.active) ?? machines[0];
  const setActiveMachine = useActiveMachineStore((state) => state.set);
  // Chat tabs show the machine they run on in their composer.
  const machineId = activeMachine?.id;
  const machineName = activeMachine?.name;
  const machineOs = activeMachine?.os ?? null;
  const machineSlot = activeMachine?.slot ?? 0;
  const machineLetters = activeMachine?.letters ?? '?';
  const machineLocal = activeMachine?.kind === 'local';
  useEffect(() => {
    setActiveMachine(machineId && machineName ? { id: machineId, name: machineName, os: machineOs, slot: machineSlot, letters: machineLetters, local: machineLocal } : null);
  }, [machineId, machineName, machineOs, machineSlot, machineLetters, machineLocal, setActiveMachine]);
  // Hidden only while no other machine is saved or on Tailscale.
  const switcherVisible = machines.length > 1 || remoteConnectionState.mode === 'remote';
  const paneSort = usePaneSort({ id: machineId, local: machineLocal });
  const allMachines = useAllMachinesStore(isAllMachinesOn);
  const readOnly = useReadOnlyHost();
  const setAllMachines = useAllMachinesStore((state) => state.setEnabled);
  // Saved machines and this computer: the ones All machines lists.
  const savedMachines = useMemo(() => machines.filter((machine) => machine.kind === 'local' || machine.profile), [machines]);
  useEffect(() => { void useAllMachinesStore.getState().hydrate(); }, []);
  useEffect(() => {
    useAllMachinesStore.setState({
      entries: machines.map(({ id, name, os, slot, letters, active }) => ({ id, name, os, slot, letters, active })),
      menuShown: switcherVisible,
      switchMachine: async (machineId) => {
        const machine = machines.find((entry) => entry.id === machineId);
        return machine ? selectMachine(machine) : { ok: false, error: 'That machine is no longer saved.' };
      },
      askMachinePassword: onMachinePasswordRequest,
    });
  }, [machines, onMachinePasswordRequest, selectMachine, switcherVisible]);
  useEffect(() => (allMachines ? startAllMachinesFeed() : undefined), [allMachines]);
  // Machines by key (P6): ⌘⌥O opens the switcher (then 0 or 1-9), ⌃⌘] and ⌃⌘[
  // step through the machines in its order, skipping ones that cannot be
  // picked, and ⌃⌘0 goes between All machines and the machine it shows.
  const stepMachine = useCallback((delta: 1 | -1) => {
    // Next and previous skip a computer that is offline or can't be reached here; the switcher still offers it.
    const pickable = machines.filter((machine) => machine.active || (machine.action !== 'none' && machine.presence !== 'dimmed'));
    if (pickable.length === 0) return;
    const current = allMachines ? -1 : pickable.findIndex((machine) => machine.active);
    const next = pickable[(current + delta + pickable.length) % pickable.length];
    if (!next || (next.active && !allMachines)) return;
    setAllMachines(false);
    void selectMachine(next).then((outcome) => {
      if (outcome.ok) return;
      if (outcome.needsPassword) onMachinePasswordRequest(next.name);
      else showActionError(`Could not switch to ${next.name}`, outcome.error);
    });
  }, [allMachines, machines, onMachinePasswordRequest, selectMachine, setAllMachines]);
  useHotkey({
    id: 'open-machine-switcher',
    label: 'Open Machine Switcher',
    category: 'machines',
    enabled: () => switcherVisible,
    action: () => {
      const trigger = document.querySelector<HTMLElement>('[data-sidebar-key="machine-switcher"], [data-testid="compact-machine-switcher"]');
      trigger?.click();
    },
  });
  useHotkey({ id: 'next-machine', label: 'Next Machine', category: 'machines', enabled: () => switcherVisible, action: () => stepMachine(1) });
  useHotkey({ id: 'previous-machine', label: 'Previous Machine', category: 'machines', enabled: () => switcherVisible, action: () => stepMachine(-1) });
  useHotkey({
    id: 'toggle-all-machines',
    label: 'Toggle All Machines and Last Machine',
    category: 'machines',
    enabled: () => switcherVisible,
    action: () => setAllMachines(!allMachines),
  });
  const switcherLabel = allMachines ? 'Showing all machines. Switch machine' : `Agents run on ${activeMachine.name}. Switch machine`;
  const renderRemoteHostSwitcher = (trigger: React.ReactElement, position: 'bottom-left' | 'top-right') => (
    <RemoteHostSwitcher
      trigger={trigger}
      position={position}
      machines={machines}
      switching={switchingId !== null}
      hostingSummary={getHostingSummary(remoteHostState)}
      onSelect={(machine) => {
        // Picking one machine leaves All machines for today's sidebar on it.
        setAllMachines(false);
        return selectMachine(machine);
      }}
      allMachines={{ selected: allMachines, machines: savedMachines, onSelect: () => setAllMachines(true) }}
      onNeedsPassword={(machine) => onMachinePasswordRequest(machine.name)}
      onOpenChange={(open) => { if (open) void refreshMachines(); }}
      onOpenRemoteAccess={onRemoteSettingsClick}
    />
  );
  const railRemoteButton = (
    <button
      type="button"
      data-compact-rail-item
      data-testid="compact-machine-switcher"
      onClick={switcherVisible ? undefined : onRemoteSettingsClick}
      aria-label={switcherVisible ? switcherLabel : remoteFooterStatus.ariaLabel}
      className={`${COMPACT_RAIL_BUTTON} ${COMPACT_RAIL_IDLE}`}
    >
      {switcherVisible
        ? <MachineMark letters={activeMachine.letters} slot={activeMachine.slot} presence={activeMachine.presence} size="rail" />
        : <span className={`h-2.5 w-2.5 rounded-full ${remoteFooterStatus.dotClassName}`} />}
    </button>
  );
  const handleOpenRemoteDesktop = useCallback(() => {
    void window.electronAPI.openExternal(REMOTE_DESKTOP_URL).catch(error => {
      console.error('Failed to open Remote Desktop:', error);
    });
  }, []);

  // State for collapsed sidebar
  const panes = useSidebarPanes();
  const { projects, projectGroups, projectSections, expandedProjects, sessions, sessionsByProject, pinnedSessions } = panes;
  const projectHostId = useSidebarProjectsStore(state => state.hostId);
  const updateProjectGroups = useSidebarProjectsStore(state => state.update);
  const [showNewDialog, setShowNewDialog] = useState(false);
  // Profiles on (T-63): New Session (the + beside Sessions, Search, the shortcut) opens Create New as a Session.
  const [newDialogMode, setNewDialogMode] = useState<'session' | 'pane' | undefined>(undefined);
  // A project's + (Profiles on): Create New as a Pane in that project.
  const [newDialogProjectId, setNewDialogProjectId] = useState<number | undefined>(undefined);
  const [compactSessionMenu, setCompactSessionMenu] = useState<CompactSessionMenuState | null>(null);
  const activeProjectId = useNavigationStore((state) => state.activeProjectId);
  const activeView = useNavigationStore((state) => state.activeView);
  const navigateToProject = useNavigationStore((state) => state.navigateToProject);
  const navigateToSessions = useNavigationStore((state) => state.navigateToSessions);
  const navigateToPaneChat = useNavigationStore((state) => state.navigateToPaneChat);
  const navigateToMissionControl = useNavigationStore((state) => state.navigateToMissionControl);
  const navigateToSsh = useNavigationStore((state) => state.navigateToSsh);
  const hasSshHosts = useSshHostsStore((state) => state.rows.length > 0);
  const missionControlEnabled = useConfigStore((state) => isMissionControlEnabled(state.config));
  const todosEnabled = useConfigStore((state) => isTodosEnabled(state.config));
  const profilesRailOn = useConfigStore((state) => isProfilesEnabled(state.config));
  const paneChatStatus = useSessionAgentDisplayStatus(PANE_CHAT_SESSION_ID);
  const orchestrationAvailability = useOrchestrationSessionStore((state) => state.availability);
  const loadOrchestrationSessions = useOrchestrationSessionStore((state) => state.load);
  const setSidebarNavigationScope = useNavigationStore((state) => state.setSidebarNavigationScope);
  /** Agents waiting on the user, anywhere — surfaced on the Mission Control rail button. */
  const blockedAgentCount = useBlockedAgentCount();
  const loops = useLoopsStore((state) => state.loops);
  const loopRunning = useAnyLoopRunning(loops);
  const approvals = useApprovalsNav();
  useSessionNavigationHotkeys(panes);
  useSshHostsRefresh();
  // To-dos (D-409): the sidebar entry's count and spinner, and the list behind it, from every machine.
  useTodosRefresh();
  useTodosMachines();

  useEffect(() => {
    void loadOrchestrationSessions();
  }, [loadOrchestrationSessions]);

  // Home's Get Started "New" opens this same dialog.
  useEffect(() => onOpenNewDialogRequest(() => { if (!isReadOnlyHost()) setShowNewDialog(true); }), []);
  useEffect(() => onOpenNewSessionRequest(() => {
    if (isReadOnlyHost()) return;
    if (!isProfilesEnabled(useConfigStore.getState().config)) return;
    setNewDialogMode('session');
    setShowNewDialog(true);
  }), []);
  useEffect(() => onOpenNewPaneRequest(projectId => {
    if (!isProfilesEnabled(useConfigStore.getState().config)) return;
    setNewDialogMode('pane');
    setNewDialogProjectId(projectId);
    setShowNewDialog(true);
  }), []);
  // Profiles on, New is a page in the main area: a maximized sidebar gives the main area back to show it (#1809 F-6).
  useEffect(() => {
    if (showNewDialog && profilesRailOn && maximized) setMaximizedRegion(null);
  }, [showNewDialog, profilesRailOn, maximized, setMaximizedRegion]);

  const handleRefreshGitStatus = async () => {
    try {
      if (activeProjectId) {
        await window.electronAPI.projects.refreshGitStatus(activeProjectId);
      }
    } catch (error) {
      console.error('Failed to refresh git status:', error);
    }
  };

  // Fetch projects for collapsed sidebar rendering and always-mounted session hotkeys.
  useEffect(() => {
    const { load: loadProjects } = useSidebarProjectsStore.getState();
    void loadProjects();
    window.addEventListener('project-changed', loadProjects);
    window.addEventListener('project-sessions-refresh', loadProjects);
    return () => {
      window.removeEventListener('project-changed', loadProjects);
      window.removeEventListener('project-sessions-refresh', loadProjects);
    };
  }, []);

  const activeProject = useMemo(() => {
    if (activeProjectId) return projects.find(p => p.id === activeProjectId);
    return projects.find(p => p.active) || projects[0];
  }, [projects, activeProjectId]);

  const openCompactSession = useCallback((session: Session, scope: 'pinned' | 'repositories') => {
    setCompactSessionMenu(null);
    setSidebarNavigationScope(scope);
    resumeIfOpenResumes({ kind: 'pane', id: session.id }, Boolean(session.paused));
    void setActiveSession(session.id);
    navigateToSessions();
  }, [navigateToSessions, setActiveSession, setSidebarNavigationScope]);

  // The rail icon a menu opened from, so focus returns to it when the archive confirm closes.
  const compactMenuOpener = useRef<HTMLElement | null>(null);
  const openCompactSessionMenu = useCallback((event: React.MouseEvent, session: Session) => {
    event.preventDefault();
    event.stopPropagation();
    compactMenuOpener.current = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    setCompactSessionMenu({ session, x: event.clientX, y: event.clientY });
  }, []);

  const archiveCompactSession = useCallback(() => {
    if (!compactSessionMenu) return;
    setCompactSessionMenu(null);
    confirmPaneArchive(compactSessionMenu.session, { returnFocus: compactMenuOpener.current });
  }, [compactSessionMenu]);

  const toggleCompactSessionPinned = useCallback(async () => {
    if (!compactSessionMenu) return;
    const { id } = compactSessionMenu.session;
    setCompactSessionMenu(null);
    try {
      const response = await API.sessions.toggleFavorite(id);
      if (!response.success) showActionError('Could not pin or unpin the Pane', response.error);
    } catch (error) {
      console.error('Failed to toggle pinned session:', error);
      showActionError('Could not pin or unpin the Pane', error);
    }
  }, [compactSessionMenu]);

  const shortcutSheetKey = useHotkeyStore((state) => state.hotkeys.get('show-keyboard-shortcuts')?.keys ?? '');

  const goHome = () => {
    setSidebarNavigationScope('repositories');
    void setActiveSession(null);
    navigateToSessions();
  };

  // Home, Secrets, Feedback and Settings are buttons beside this menu, so it
  // holds what has no button of its own, Discord included.
  const moreMenuItems = [
        {
          id: 'help',
          label: 'Help',
          icon: HelpCircleIcon,
          onClick: onHelpClick
        },
        {
          id: 'keyboard-shortcuts',
          label: 'Keyboard Shortcuts',
          description: shortcutSheetKey ? formatKeyDisplay(shortcutSheetKey) : undefined,
          icon: Keyboard,
          onClick: onShortcutsClick
        },
        // Actions on the host: each re-sorts its Panes once, then drags hold until the next pick.
        ...(readOnly ? [] : [{
          id: 'sort-newest',
          label: 'Sort: Newest first',
          description: paneSort.newPanes === 'top' ? 'Current · new on top' : 'New on top',
          icon: ArrowUpDown,
          onClick: () => void paneSort.sort('newest')
        },
        {
          id: 'sort-oldest',
          label: 'Sort: Oldest first',
          description: paneSort.newPanes === 'bottom' ? 'Current · new at bottom' : 'New at bottom',
          icon: ArrowUpDown,
          onClick: () => void paneSort.sort('oldest')
        },
        {
          id: 'refresh',
          label: 'Refresh git status',
          icon: RefreshCw,
          onClick: handleRefreshGitStatus
        }]),
        {
          id: 'remote',
          label: 'Remote',
          description: remoteFooterStatus.title,
          descriptionInTooltip: true,
          icon: Monitor,
          showDot: true,
          dotColor: remoteFooterStatus.dotClassName,
          onClick: onRemoteSettingsClick
        },
        {
          id: 'docs',
          label: 'Docs',
          icon: BookOpen,
          onClick: onDocsClick
        },
        {
          id: 'about',
          label: 'About Pane',
          description: [version ? `v${version}` : undefined, worktreeName, gitCommit].filter(Boolean).join(' · ') || undefined,
          descriptionInTooltip: true,
          icon: Info,
          onClick: onAboutClick
        },
        { id: 'discord', label: 'Discord', icon: DiscordIcon, onClick: onDiscordClick },
  ] satisfies DropdownItem[];

  // Last in both menus. macOS has this in the Pane menu.
  const quitItems = isMac() ? [] : [{
    id: 'quit-and-stop-agents',
    label: 'Quit and stop agents',
    icon: Power,
    onClick: () => void window.electronAPI.window.quitAndStopAgents()
  }] satisfies DropdownItem[];

  // The collapsed rail has Home and Settings buttons but no Secrets or Feedback.
  const compactMoreMenuItems = [
    ...moreMenuItems,
    { id: 'secrets', label: 'Secrets', icon: Key, onClick: openSecrets },
    { id: 'feedback', label: 'Feedback', icon: MessageSquare, onClick: onFeedbackClick },
    ...quitItems,
  ] satisfies DropdownItem[];

  // Expanded controls sit beside the window controls. The collapsed toggle stays
  // in the rail so reopening the sidebar is reachable where the sidebar lives.
  // The host pill keeps to the sidebar's width: the room right of the toggle,
  // capped at 180px, and only its icon once a name no longer fits.
  // Room for the collapse button and the Resources icon beside the pill.
  const hostPillRoom = width - (titleBarControlsSlot?.offsetLeft ?? 0) - 76;
  const hostPillMaxWidth = Math.min(180, hostPillRoom);
  const showHostPillLabel = hostPillRoom >= 96;
  const headerControls = (
    <>
      <PaneMarkButton className="mr-1 h-6 w-6" />
      {onToggleCollapse && (
        <Tooltip
          content={(
            <span className="flex items-center gap-2">
              <span>{collapsed ? 'Expand sidebar' : 'Collapse sidebar'}</span>
              {hotkeyDisplay('toggle-sidebar') && <Kbd size="xs" variant="muted">{hotkeyDisplay('toggle-sidebar')}</Kbd>}
            </span>
          )}
          side="bottom"
        >
          <IconButton
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            size="sm"
            icon={collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          />
        </Tooltip>
      )}
      {!collapsed && switcherVisible && renderRemoteHostSwitcher(
        <button
          type="button"
          data-sidebar-item
          data-sidebar-key="machine-switcher"
          data-focus-region="sidebar"
          aria-label={switcherLabel}
          style={{ maxWidth: hostPillMaxWidth }}
          className="ml-1 flex h-6 min-w-0 shrink items-center gap-1.5 rounded-full border border-border-primary bg-surface-secondary pl-1 pr-1.5 text-[12px] font-medium text-text-primary hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
        >
          {allMachines
            ? <MachineMarkStack machines={savedMachines} />
            : <MachineMark letters={activeMachine.letters} slot={activeMachine.slot} presence={activeMachine.presence} size="sm" className="rounded-full" />}
          {showHostPillLabel && <span className="min-w-0 truncate">{allMachines ? 'All machines' : activeMachine.name}</span>}
          {showHostPillLabel && readOnly && !allMachines && <ReadOnlyPill className="bg-surface-tertiary" />}
          <ChevronDown className="h-3 w-3 shrink-0 text-text-tertiary" />
        </button>,
        'bottom-left',
      )}
      {!collapsed && <ResourcesButton className="ml-auto mr-1" />}
    </>
  );

  if (collapsed) {
    return (
      <>
        <div
          data-testid="sidebar"
          data-pane-part="sidebar"
          data-focus-region="sidebar"
          className="pane-sidebar-shell pane-sidebar-shell-collapsed bg-surface-secondary text-text-primary h-full flex flex-col flex-shrink-0"
          style={{ width: SIDEBAR_RAIL_WIDTH }}
        >
          <div className="flex shrink-0 flex-col items-center gap-1 border-b border-border-primary py-2">
            <PaneMarkButton className="h-9 w-9" />
            {onToggleCollapse && (
              <Tooltip content={hotkeyDisplay('toggle-sidebar') ? <Kbd>{hotkeyDisplay('toggle-sidebar')}</Kbd> : undefined} side="right">
                <button
                  type="button"
                  data-compact-rail-item
                  onClick={onToggleCollapse}
                  aria-label="Expand sidebar"
                  className={`${COMPACT_RAIL_BUTTON} ${COMPACT_RAIL_IDLE}`}
                >
                  <PanelLeftOpen className="h-4 w-4" />
                </button>
              </Tooltip>
            )}
            <Tooltip content={<span className="flex items-center gap-2">Search{hotkeyDisplay('open-command-palette') && <Kbd>{hotkeyDisplay('open-command-palette')}</Kbd>}</span>} side="right">
              <button type="button" data-compact-rail-item aria-label="Search" onClick={openSearch} className={`${COMPACT_RAIL_BUTTON} ${COMPACT_RAIL_IDLE}`}><Search className="h-4 w-4" /></button>
            </Tooltip>
            <Tooltip content="New" side="right">
              <button type="button" data-compact-rail-item aria-label="New" onClick={() => setShowNewDialog(true)} className={`${allMachines ? '' : 'needs-full-access '}${COMPACT_RAIL_BUTTON} ${COMPACT_RAIL_IDLE}`}><Plus className="h-4 w-4" /></button>
            </Tooltip>
            {showRemoteDesktopLink && (
              <Tooltip content={REMOTE_DESKTOP_TOOLTIP} side="right">
                <button
                  type="button"
                  data-compact-rail-item
                  onClick={handleOpenRemoteDesktop}
                  aria-label="Open Remote Desktop"
                  className={`${COMPACT_RAIL_BUTTON} ${COMPACT_RAIL_IDLE}`}
                >
                  <Monitor className="h-4 w-4" />
                </button>
              </Tooltip>
            )}
          </div>

          <nav
            aria-label="Compact sidebar"
            className="pane-sidebar-list flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden"
          >
            <Tooltip content="Home" side="right">
              <button
                type="button"
                data-compact-rail-item
                onClick={goHome}
                data-sidebar-destination
                aria-label="Home"
                className={`${COMPACT_RAIL_BUTTON} ${activeView === 'sessions' && !activeSessionId ? COMPACT_RAIL_ACTIVE : COMPACT_RAIL_IDLE}`}
              >
                <Home className="h-4 w-4" />
              </button>
            </Tooltip>


            {(orchestrationAvailability === 'unavailable' || orchestrationAvailability === 'idle') && (
              <Tooltip content="Pane Chat" side="right">
                <button
                  type="button"
                  data-testid="compact-pane-chat"
                  data-sidebar-destination
                  data-compact-rail-item
                  onClick={() => {
                    setSidebarNavigationScope('repositories');
                    void setActiveSession(null);
                    navigateToPaneChat();
                  }}
                  aria-label="Pane Chat"
                  className={`${COMPACT_RAIL_BUTTON} ${activeView === 'pane-chat' ? COMPACT_RAIL_ACTIVE : COMPACT_RAIL_IDLE}`}
                >
                  <MessageSquare className="h-4 w-4" />
                  <AgentStatusDot status={paneChatStatus} size="sm" className="absolute right-0 top-0" />
                </button>
              </Tooltip>
            )}

            {/* Like SSH hosts, the rail lists Loops once there is one; the full sidebar always does. */}
            {loops.length > 0 && <Tooltip content="Loops" side="right">
              <button
                type="button"
                data-testid="compact-loops"
                data-sidebar-destination
                data-compact-rail-item
                onClick={() => navigateToLoops()}
                aria-label="Loops"
                className={`${COMPACT_RAIL_BUTTON} ${activeView === 'loops' ? COMPACT_RAIL_ACTIVE : COMPACT_RAIL_IDLE}`}
              >
                <Repeat className="h-4 w-4" />
                {loopRunning && (
                  <span className="absolute right-0 top-0 flex h-3 w-3 items-center justify-center" aria-hidden="true">
                    <span className="h-1.5 w-1.5 rounded-full bg-status-info" />
                  </span>
                )}
              </button>
            </Tooltip>}

            {/* Same order as the full sidebar: Autopilot, then Approvals right under it. */}
            <AutopilotRailButton buttonClass={COMPACT_RAIL_BUTTON} activeClass={COMPACT_RAIL_ACTIVE} idleClass={COMPACT_RAIL_IDLE} />

            {approvals.enabled && <Tooltip content={approvals.title} side="right">
              <button
                type="button"
                data-testid="compact-approvals"
                data-compact-rail-item
                onClick={toggleApprovals}
                aria-pressed={approvals.open}
                aria-label={approvals.label}
                className={`${COMPACT_RAIL_BUTTON} ${approvals.open ? COMPACT_RAIL_ACTIVE : COMPACT_RAIL_IDLE}`}
              >
                <Inbox className="h-4 w-4" />
                {approvals.count > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-status-warning px-0.5 text-[9px] font-semibold tabular-nums text-text-on-status-warning" aria-hidden="true">
                    {approvals.count}
                  </span>
                )}
              </button>
            </Tooltip>}

            {todosEnabled && (
              <Tooltip content="To-dos" side="right">
                <TodosRailButton buttonClass={COMPACT_RAIL_BUTTON} activeClass={COMPACT_RAIL_ACTIVE} idleClass={COMPACT_RAIL_IDLE} />
              </Tooltip>
            )}

            {window.electronAPI?.profiles && profilesRailOn && (
              <Tooltip content="Profiles" side="right">
                <ProfilesRailButton buttonClass={COMPACT_RAIL_BUTTON} activeClass={COMPACT_RAIL_ACTIVE} idleClass={COMPACT_RAIL_IDLE} />
              </Tooltip>
            )}

            {missionControlEnabled && (
              <Tooltip content="Mission Control" side="right">
                <button
                  type="button"
                  data-testid="compact-mission-control"
                  data-sidebar-destination
                  data-compact-rail-item
                  onClick={() => {
                    setSidebarNavigationScope('repositories');
                    navigateToMissionControl();
                  }}
                  aria-label={blockedAgentCount > 0
                    ? `Mission Control — ${blockedAgentCount} waiting for input`
                    : 'Mission Control'}
                  className={`${COMPACT_RAIL_BUTTON} ${activeView === 'mission-control' ? COMPACT_RAIL_ACTIVE : COMPACT_RAIL_IDLE}`}
                >
                  <LayoutGrid className="h-4 w-4" />
                  {/* Same affordance as Pane Chat above: an agent is waiting. */}
                  {blockedAgentCount > 0 && (
                    <AgentStatusDot status="blocked" size="sm" className="absolute right-0 top-0" />
                  )}
                </button>
              </Tooltip>
            )}

            {hasSshHosts && (
              <Tooltip content="SSH hosts" side="right">
                <button
                  type="button"
                  data-testid="compact-ssh-hosts"
                  data-sidebar-destination
                  data-compact-rail-item
                  onClick={() => {
                    setSidebarNavigationScope('repositories');
                    void setActiveSession(null);
                    navigateToSsh();
                  }}
                  aria-label="SSH hosts"
                  className={`${COMPACT_RAIL_BUTTON} ${activeView === 'ssh' ? COMPACT_RAIL_ACTIVE : COMPACT_RAIL_IDLE}`}
                >
                  <Server className="h-4 w-4" />
                </button>
              </Tooltip>
            )}

            <OrchestrationSessionNav compact />
            {pinnedSessions.length > 0 && (
              <div role="group" aria-label="Pinned panes" className="flex w-full shrink-0 flex-col items-center gap-0.5">
                <Tooltip content={`${sidebarSectionExpansion.pinned ? 'Collapse' : 'Expand'} pinned panes`} side="right">
                  <button
                    type="button"
                    data-testid="compact-pinned-toggle"
                    data-compact-rail-item
                    onClick={() => handlePinnedSectionExpandedChange(!sidebarSectionExpansion.pinned)}
                    aria-label={`${sidebarSectionExpansion.pinned ? 'Collapse' : 'Expand'} pinned panes`}
                    aria-expanded={sidebarSectionExpansion.pinned}
                    className={`${COMPACT_RAIL_BUTTON} ${COMPACT_RAIL_IDLE}`}
                  >
                    <Pin className="h-4 w-4" />
                    {sidebarSectionExpansion.pinned
                      ? <ChevronDown className="absolute bottom-0.5 right-0.5 h-2.5 w-2.5" />
                      : <ChevronRight className="absolute bottom-0.5 right-0.5 h-2.5 w-2.5" />}
                  </button>
                </Tooltip>

                {sidebarSectionExpansion.pinned && pinnedSessions.map(({ session, label }) => (
                  <Tooltip
                    key={`compact-pinned-${session.id}`}
                    content={<CompactSessionTooltip session={session} label={label} />}
                    side="right"
                    interactive
                  >
                    <button
                      type="button"
                      data-testid={`compact-pinned-pane-${session.id}`}
                      data-sidebar-destination
                      data-compact-rail-item
                      onClick={() => openCompactSession(session, 'pinned')}
                      onContextMenu={(event) => openCompactSessionMenu(event, session)}
                      aria-label={`Open pinned pane ${label}`}
                      className={`${COMPACT_RAIL_BUTTON} ${session.id === activeSessionId && activeView === 'sessions' ? COMPACT_RAIL_ACTIVE : COMPACT_RAIL_IDLE}`}
                    >
                      <CompactPaneIcon sessionId={session.id} paused={Boolean(session.paused)} testId={`compact-pinned-pane-placeholder-${session.id}`} />
                    </button>
                  </Tooltip>
                ))}
              </div>
            )}

            <div role="group" aria-label="Projects" className="contents">
              <div className="pane-sidebar-projects-header sticky bottom-0 z-30 flex h-10 w-full shrink-0 items-center justify-center bg-surface-secondary">
                <Tooltip content={`${sidebarSectionExpansion.repositories ? 'Collapse' : 'Expand'} projects`} side="right">
                  <button
                    type="button"
                    data-testid="compact-repositories-toggle"
                    data-compact-rail-item
                    onClick={() => handleRepositoriesSectionExpandedChange(!sidebarSectionExpansion.repositories)}
                    aria-label={`${sidebarSectionExpansion.repositories ? 'Collapse' : 'Expand'} projects`}
                    aria-expanded={sidebarSectionExpansion.repositories}
                    className={`${COMPACT_RAIL_BUTTON} ${COMPACT_RAIL_IDLE}`}
                  >
                    <FolderGit2 className="h-4 w-4" />
                    {sidebarSectionExpansion.repositories
                      ? <ChevronDown className="absolute bottom-0.5 right-0.5 h-2.5 w-2.5" />
                      : <ChevronRight className="absolute bottom-0.5 right-0.5 h-2.5 w-2.5" />}
                  </button>
                </Tooltip>
              </div>

              {sidebarSectionExpansion.repositories && projectSections.map(({ group, projects: sectionProjects, foldedPanes, selected }) => {
                return <div
                  key={group ? `group-${group.id}` : 'ungrouped'}
                  className={group ? 'relative flex w-full shrink-0 flex-col items-center gap-0.5' : 'contents'}
                >
                  {/* A group folds here as in the full list, and keeps its colour on the folder. */}
                  {group && (
                    <Tooltip content={group.name} side="right">
                      <button
                        type="button"
                        data-testid={`compact-project-group-${group.id}`}
                        data-compact-rail-item
                        onClick={() => updateProjectGroups(layout => setGroupCollapsed(layout, group.id, !group.collapsed))}
                        aria-label={`${group.collapsed ? 'Expand' : 'Collapse'} group ${group.name}`}
                        aria-expanded={!group.collapsed}
                        aria-current={selected ? 'page' : undefined}
                        className={cn(COMPACT_RAIL_BUTTON, selected ? COMPACT_RAIL_ACTIVE : COMPACT_RAIL_IDLE, 'h-6 min-h-6')}
                      >
                        <GroupFolder color={group.color} />
                        {group.collapsed && <ProjectAgentStatus sessions={foldedPanes} placement="rail-group" />}
                        {group.collapsed
                          ? <ChevronRight className="absolute bottom-0 right-0.5 h-2.5 w-2.5" />
                          : <ChevronDown className="absolute bottom-0 right-0.5 h-2.5 w-2.5" />}
                      </button>
                    </Tooltip>
                  )}
                  {group && !group.collapsed && sectionProjects.length > 0 && <ProjectGroupGuide color={group.color} compact />}
                  {!group?.collapsed && sectionProjects.map((project) => {
                    const isActiveProject = project.id === activeProject?.id && activeView === 'project';
                    const initial = project.name.charAt(0).toUpperCase();
                    const projectSessions = sessionsByProject.get(project.id) ?? [];
                    const color = projectColor(projectGroups, project.id);

                    return (
                      <div key={project.id} className="flex w-full shrink-0 flex-col items-center gap-0.5">
                        <Tooltip content={<CollapsedProjectTooltip project={project} sessionCount={projectSessions.length} />} side="right">
                          <button
                            type="button"
                            data-testid={`compact-repository-${project.id}`}
                            data-sidebar-destination
                            data-compact-rail-item
                            onClick={() => navigateToProject(project.id)}
                            aria-label={`Open main workspace for ${project.name}`}
                            className={`${COMPACT_RAIL_BUTTON} text-xs font-semibold ${isActiveProject ? COMPACT_RAIL_ACTIVE : COMPACT_RAIL_IDLE}`}
                          >
                            <ProjectInitial color={color} initial={initial} />
                            <ProjectAgentStatus sessions={projectSessions} placement="rail-project" />
                          </button>
                        </Tooltip>

                        {expandedProjects.has(project.id) && projectSessions.map((session) => (
                          <Tooltip
                            key={session.id}
                            content={<CompactSessionTooltip session={session} label={session.name || 'Untitled'} />}
                            side="right"
                            interactive
                          >
                            <button
                              type="button"
                              data-testid={`compact-repository-pane-${session.id}`}
                              data-sidebar-destination
                              data-compact-rail-item
                              onClick={() => openCompactSession(session, 'repositories')}
                              onContextMenu={(event) => openCompactSessionMenu(event, session)}
                              aria-label={`Open pane ${project.name}/${session.name || 'Untitled'}`}
                              className={`${COMPACT_RAIL_BUTTON} ${session.id === activeSessionId && activeView === 'sessions' ? COMPACT_RAIL_ACTIVE : COMPACT_RAIL_IDLE}`}
                            >
                              <CompactPaneIcon sessionId={session.id} paused={Boolean(session.paused)} testId={`compact-repository-pane-placeholder-${session.id}`} />
                            </button>
                          </Tooltip>
                        ))}
                      </div>
                    );
                  })}
                </div>;
              })}

            </div>
          </nav>

          {/* Bottom actions stay reachable even with a long Session list. */}
          <div className="flex shrink-0 flex-col items-center gap-1 border-t border-border-primary py-2">
            {restartLabel && (
              <Tooltip content={restartDescription} side="right">
                <button
                  type="button"
                  data-compact-rail-item
                  onClick={openRestartToUpdate}
                  aria-label={restartDescription}
                  className={`${COMPACT_RAIL_BUTTON} bg-interactive/15 text-interactive hover:bg-interactive/25`}
                >
                  <RefreshCw className="h-4 w-4" />
                </button>
              </Tooltip>
            )}
            <Tooltip content={remoteFooterTooltip} side="right" interactive delay={250}>
              {switcherVisible ? renderRemoteHostSwitcher(railRemoteButton, 'top-right') : railRemoteButton}
            </Tooltip>
            <ResourcesButton rail className={COMPACT_RAIL_BUTTON} />
            <Tooltip content={hotkeyDisplay('open-settings') ? <Kbd>{hotkeyDisplay('open-settings')}</Kbd> : undefined} side="right">
              <button
                type="button"
                data-compact-rail-item
                onClick={onSettingsClick}
                aria-label="Settings"
                className={`${COMPACT_RAIL_BUTTON} ${COMPACT_RAIL_IDLE}`}
              >
                <SettingsIcon className="h-4 w-4" />
              </button>
            </Tooltip>
            <Dropdown
              trigger={
                <button
                  type="button"
                  data-compact-rail-item
                  aria-label="More"
                  className={`${COMPACT_RAIL_BUTTON} ${COMPACT_RAIL_IDLE}`}
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              }
              items={compactMoreMenuItems}
              position="top-right"
              width="sm"
            />
          </div>
        </div>

        {showNewDialog && <NewDialog key={newDialogProjectId ?? 'new'} projects={projects} defaultProjectId={newDialogProjectId ?? sessions.find(session => session.id === useSessionStore.getState().activeSessionId)?.projectId ?? activeProject?.id} fromProject={newDialogProjectId !== undefined} machines={machines} onSwitchMachine={selectMachine} initialMode={newDialogMode} onClose={() => { setShowNewDialog(false); setNewDialogMode(undefined); setNewDialogProjectId(undefined); }} />}

        <CompactSessionMenu
          menu={compactSessionMenu}
          onClose={() => setCompactSessionMenu(null)}
          onTogglePinned={() => void toggleCompactSessionPinned()}
          onArchive={archiveCompactSession}
        />
      </>
    );
  }

  return (
    <>
      <div
        ref={shellRef}
        data-testid="sidebar"
        data-pane-part="sidebar"
        data-focus-region="sidebar"
        className={`pane-sidebar-shell${allMachines ? ' pane-sidebar-roomy' : ''} bg-surface-secondary text-text-primary h-full flex flex-col relative flex-shrink-0`}
        style={{ width: maximized ? '100%' : `${width}px` }}
      >
        {/* Resize handle */}
        <div
          className="absolute top-0 right-0 w-1 h-full cursor-col-resize group z-10"
          onMouseDown={onResize}
        >
          {/* Visual indicator: the theme's border-hover tone, not the accent */}
          <div className="absolute inset-0 group-hover:bg-border-hover group-active:bg-border-hover" />
          {/* Larger grab area */}
          <div className="absolute -left-2 -right-2 top-0 bottom-0" />
        </div>
        {maximized && (
          <div className="absolute right-2 top-1 z-20">
            <RestoreRegionButton onRestore={() => setMaximizedRegion(null)} />
          </div>
        )}
        {titleBarControlsSlot
          ? createPortal(headerControls, titleBarControlsSlot)
          : (
            <div className="flex h-8 items-center justify-end gap-0.5 px-1.5">
              {headerControls}
            </div>
          )}

        <button
          type="button"
          data-sidebar-item
          data-sidebar-key="search"
          onClick={openSearch}
          className="mx-2 mt-1 flex h-[30px] flex-shrink-0 items-center gap-2 rounded-input border border-border-primary bg-surface-primary px-2 text-[13px] text-text-muted hover:border-border-hover hover:text-text-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive"
        >
          <Search className="h-3.5 w-3.5 flex-shrink-0" />
          <span>{allMachines ? 'Search all machines' : 'Search'}</span>
        </button>

        <button
          type="button"
          data-sidebar-item
          data-sidebar-key="new"
          onClick={() => setShowNewDialog(true)}
          // Profiles on, New is a page in the main area (T-63 round 6): the row reads as where you are.
          aria-current={showNewDialog && profilesRailOn ? 'page' : undefined}
          className={`${allMachines ? '' : 'needs-full-access '}mx-2 mt-1 flex h-[var(--pane-sidebar-row-height,1.75rem)] flex-shrink-0 items-center gap-2 rounded-md px-2 text-[length:var(--pane-sidebar-row-text,13px)] font-medium hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive ${showNewDialog && profilesRailOn ? 'bg-surface-selected text-text-primary' : 'bg-surface-hover text-text-secondary'}`}
        >
          <Plus className="h-3.5 w-3.5 flex-shrink-0" />
          <span>New</span>
        </button>

        <div className="pane-sidebar-list flex-1 overflow-y-auto overflow-x-hidden min-h-0">
          {/* A host switch ends drags and closes menus before another host can reuse the same project ids. */}
          {allMachines ? <AllMachinesSidebar onNew={() => setShowNewDialog(true)} /> : <ProjectSessionList
            key={projectHostId === undefined ? undefined : projectHostId ?? ''}
            panes={panes}
            pinnedSectionExpanded={sidebarSectionExpansion.pinned}
            repositoriesSectionExpanded={sidebarSectionExpansion.repositories}
            onPinnedSectionExpandedChange={handlePinnedSectionExpandedChange}
            onRepositoriesSectionExpandedChange={handleRepositoriesSectionExpandedChange}
            sshHostsSectionExpanded={sidebarSectionExpansion.sshHosts}
            onSshHostsSectionExpandedChange={handleSshHostsSectionExpandedChange}
            sessionsSectionExpanded={sidebarSectionExpansion.sessions}
            onSessionsSectionExpandedChange={handleSessionsSectionExpandedChange}
            showRemoteDesktopLink={showRemoteDesktopLink}
            onRemoteDesktopClick={handleOpenRemoteDesktop}
            remoteDesktopTooltip={REMOTE_DESKTOP_TOOLTIP}
          />}
        </div>

        {restartLabel && (
          <div className="flex flex-shrink-0 px-2 pt-1">
            <button
              type="button"
              onClick={openRestartToUpdate}
              aria-label={restartDescription}
              className="flex h-6 items-center gap-1.5 rounded-full bg-interactive/15 px-2.5 text-[11px] font-semibold text-interactive hover:bg-interactive/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive"
            >
              <RefreshCw className="h-3 w-3 shrink-0" />
              {/* Every label shares one grid cell, so the pill keeps the widest one's width. */}
              <span className="grid">
                {RESTART_PILL_LABELS.map(label => (
                  <span key={label} aria-hidden="true" className={`col-start-1 row-start-1 whitespace-nowrap ${label === restartLabel ? '' : 'invisible'}`}>
                    {label}
                  </span>
                ))}
              </span>
            </button>
          </div>
        )}
        {/* One icon row: Home, then Secrets, Archive, Feedback, Settings and More, each with a tooltip. */}
        <div data-testid="sidebar-footer" className="flex h-12 flex-shrink-0 items-center gap-0.5 px-2">
          <button
            type="button"
            onClick={goHome}
            data-sidebar-destination
            aria-label="Home"
            className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md bg-surface-hover/40 px-2 text-[13px] font-medium text-text-secondary hover:bg-surface-hover/60 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
          >
            <Home className="h-3.5 w-3.5 shrink-0" />
            {showFooterHomeLabel && <span className="min-w-0 truncate">Home</span>}
          </button>
          <Tooltip content="Secrets" side="top">
            <button type="button" onClick={openSecrets} aria-label="Secrets" className={footerIconClassName}>
              <Key className="h-4 w-4" />
            </button>
          </Tooltip>
          <ArchiveButton className={footerIconSize} />
          <Tooltip content="Feedback" side="top">
            <button type="button" onClick={onFeedbackClick} aria-label="Feedback" className={footerIconClassName}>
              <MessageSquare className="h-4 w-4" />
            </button>
          </Tooltip>
          <Tooltip content="Settings" side="top">
            <button type="button" onClick={onSettingsClick} aria-label="Settings" className={footerIconClassName}>
              <SettingsIcon className="h-4 w-4" />
            </button>
          </Tooltip>
          <Dropdown
            trigger={
              <Tooltip content="More" side="top">
                <button type="button" aria-label="More" className={cn(footerIconClassName, 'aria-expanded:bg-surface-hover')}>
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </Tooltip>
            }
            items={[...moreMenuItems, ...quitItems]}
            position="top-right"
            width="sm"
          />
        </div>
    </div>
    {showNewDialog && <NewDialog key={newDialogProjectId ?? 'new'} projects={projects} defaultProjectId={newDialogProjectId ?? sessions.find(session => session.id === useSessionStore.getState().activeSessionId)?.projectId ?? activeProject?.id} fromProject={newDialogProjectId !== undefined} machines={machines} onSwitchMachine={selectMachine} initialMode={newDialogMode} onClose={() => { setShowNewDialog(false); setNewDialogMode(undefined); setNewDialogProjectId(undefined); }} />}
    </>
  );
}
