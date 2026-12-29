import { SessionGroupPage } from './components/sessionGroups/SessionGroupPage';
import { SnoozeBox } from './components/sessionSnooze/SnoozeBox';
import { TriggerSheet } from './components/triggers/TriggerSheet';
import { chatTabCreated, chatTabDeleted } from './components/chatTab/useKeptDraft';
import { HealthCardPopups } from './components/machineHealth/HealthCardPopups';
import { BrowserLayer } from './components/panels/browser/BrowserLayer';
import { CardWebPageLayer } from './components/approvals/CardWebPage';
import { SmallScreens } from './components/panels/computer/SmallScreens';
import { askAgentAbout, isHealthCard } from './components/machineHealth/healthCardActions';
import { RemoteConnectionBanner } from './components/RemoteConnectionBanner';
import { SettingsFileBanner } from './components/SettingsFileBanner';
import { AddDeviceHost } from './components/addDevice/AddDeviceDialog';
import { StartLinkHost } from './components/startLink/StartLinkDialog';
import { ConnectionChecklist } from './components/ConnectionChecklist';
import { useRemoteRuntimeState } from './hooks/useRemoteRuntimeState';
import { useConnectionPresence } from './hooks/useConnectionPresence';
import { RemoteWorkspace } from './components/RemoteWorkspace';
import { MainAreaHost } from './components/createNew/MainAreaHost';
import { EngageHold, EngageKept } from './components/RemoteSessionView';
import { endEngageSettling, engageSettled, setEngageLinkUp, useRemoteEngage } from './services/remoteEngage';
import { TailnetHttpsBanner } from './components/TailnetHttpsBanner';
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { followHostAccess } from './stores/readOnlyHostStore';
import { installPageFocusGuard } from './services/pageFocusGuard';
import { useIPCEvents } from './hooks/useIPCEvents';
import { useNotifications } from './hooks/useNotifications';
import { useResizable } from './hooks/useResizable';
import { SidebarResizeHandle } from './components/SidebarResizeHandle';
import { useHotkey } from './hooks/useHotkey';
import { useTerminalShortcuts } from './hooks/useTerminalShortcuts';
import { useShortcutHintsOverlay } from './hooks/useShortcutHintsOverlay';
import { useFocusedSurfaceScrolling } from './hooks/useFocusedSurfaceScrolling';

import { ShortcutHintsOverlay } from './components/ShortcutHintsOverlay';
import { Sidebar } from './components/Sidebar';
import { SessionView } from './components/SessionView';
import { PaneChatIntroOffer } from './components/PaneChatIntroOffer';
import Welcome from './components/Welcome';
import { welcomeCheckStep, windowMachineForWelcome } from './utils/welcomeCheck';
import Help, { KeyboardShortcutSheet } from './components/Help';
import { useCommittedRef } from './hooks/useCommittedRef';
import { isWritableCodeEditorFocused } from './utils/hotkeyUtils';
import OnboardingDialog, {
  ONBOARDING_GH_PROMPT_SHOWN_PREFERENCE,
  ONBOARDING_REPO_SETUP_PREFERENCE,
  SupportPaneDialog,
} from './components/OnboardingDialog';
import { AboutDialog } from './components/AboutDialog';
import { DocsDialog } from './components/DocsDialog';
import { FeedbackDialog } from './components/FeedbackDialog';
import { UpdateDialog } from './components/UpdateDialog';
import { MainProcessLogger } from './components/MainProcessLogger';
import { ErrorDialog } from './components/ErrorDialog';
import { PermissionDialog } from './components/PermissionDialog';
import { DISCORD_INVITE_URL } from './components/DiscordIcon';
import { ResumeSessionsDialog } from './components/ResumeSessionsDialog';
import { showActionError, useErrorStore, reportActionFailure } from './stores/errorStore';
import { useSessionStore } from './stores/sessionStore';
import { openLink } from './utils/openLink';
import { LinkPopoverHost } from './components/links/LinkPopover';
import { subscribePanelStatus } from './services/panelStatusSync';
import { subscribeSessionActivity } from './services/sessionActivitySync';
import { subscribeAttentionInbox, useAttentionInboxStore } from './stores/attentionInboxStore';
import { subscribeNotify, useNotifyStore } from './stores/notifyStore';
import { acceleratorFromKeys } from './components/notify/notifyFormat';
import { openApprovals, toggleApprovals } from './components/approvals/approvalsNavigation';
import { isSessionGroupsEnabled, useConfigStore } from './stores/configStore';
import { usePanelStore } from './stores/panelStore';
import { forgetRevealedTerminal, forgetRevealedTerminalsInSession } from './utils/revealedTerminals';
import { API } from './utils/api';
import { onOpenSettingsRequest } from './utils/openSettings';
import { ControllerLayer } from './controller/ControllerLayer';
import { onOpenFirstRunRequest } from './utils/openFirstRun';
import { dropLaunchOutline, revealApp } from './utils/launchOutline';
import { prepareLaunchChat, restoreHostNavigation, restoreLaunchChat, restoreSessionSelection, startHostNavigationMemoryWrites } from './utils/hostNavigationMemory';
import { useRegionNavigation } from './hooks/useRegionNavigation';
import { KeySequenceHint } from './components/KeySequenceHint';
import { KeymapNotice } from './components/KeymapNotice';
import { MovedLoopsDialog } from './components/MovedLoopsDialog';
import { RestartToUpdateToast } from './components/RestartToUpdateToast';
import { ApprovalSentToast } from './components/approvals/ApprovalSentToast';
import { GroupMoveToast } from './components/sessionGroups/GroupMoveToast';
import { AccountSwitchToast } from './components/accounts/AccountSwitchToast';
import { useRestartToUpdateStore, useRestartToUpdateSync } from './stores/restartToUpdateStore';
import { createVisibilityAwareInterval } from './utils/performanceUtils';
import { useWindowActive } from './hooks/useWindowActive';
import { ContextMenuProvider } from './contexts/ContextMenuContext';

import { CommandPalette } from './components/CommandPalette';
import { AccountSignInDialog } from './components/AccountSignInDialog';
import { SessionArchiveConfirmDialog } from './components/SessionArchiveConfirmDialog';
import { ArchiveConfirmDialog } from './components/ArchiveConfirmDialog';
import { PauseConfirmDialog } from './components/PauseConfirmDialog';
import { TerminalCloseDialog } from './components/TerminalCloseDialog';
import { Settings } from './components/Settings';
import { CreateSessionDialog } from './components/CreateSessionDialog';
import { AddProjectDialog } from './components/AddProjectDialog';
import { WindowTitleBar } from './components/WindowTitleBar';
import { MachineOfflineView } from './components/machines/AllMachinesSidebar';
import { useAllMachinesStore } from './stores/allMachinesStore';
import { useNavigationStore } from './stores/navigationStore';
import {
  aliasInstallIdentity,
  aliasWebVisitor,
  capture,
  captureAppFirstOpened,
  captureUnconditionally,
  flushPendingEvents,
  initPostHog,
  posthog,
  queuePendingEvent,
} from './services/posthog';
import type { VersionInfo, VersionUpdateInfo } from './types/session';
import type { AnalyticsIdentity, TerminalShortcut } from '../../shared/types/config';
import type { ResumableSession } from '../../shared/types/panels';
import { useFindHotkeys } from './components/find/findRouter';
import { useExpandHotkeys } from './components/expand/useExpandHotkeys';
import { useApprovalHotkeys } from './hooks/useApprovalHotkeys';
import { useSidebarDock } from './hooks/useSidebarDock';
import { SIDEBAR_RAIL_WIDTH } from './utils/sidebarDock';
import type { Project } from './types/project';
import type { SettingsCategoryId, SettingsOpenRequest, SettingsTarget } from './types/settings';
import type {
  PanePermissionRequest,
  PanePermissionResolvedEvent,
  PanePermissionInput,
} from '../../shared/types/daemon';
import { boundary, decodeOptionalBoundary } from '../../shared/validation/boundaryDecoder';

// Stable empty array to avoid creating new references in render
const EMPTY_TERMINAL_SHORTCUTS: TerminalShortcut[] = [];

function App() {
  const [isWelcomeOpen, setIsWelcomeOpen] = useState(false);
  const [hasCheckedAnalyticsDefault, setHasCheckedAnalyticsDefault] = useState(false);
  const [isAboutOpen, setIsAboutOpen] = useState(false);
  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
  const [isUpdateDialogOpen, setIsUpdateDialogOpen] = useState(false);
  const [updateVersionInfo, setUpdateVersionInfo] = useState<VersionUpdateInfo | null>(null);
  const [currentPermissionRequest, setCurrentPermissionRequest] = useState<PanePermissionRequest | null>(null);
  const [hasResolvedStartupDialogs, setHasResolvedStartupDialogs] = useState(false);
  const [isOnboardingOpen, setIsOnboardingOpen] = useState(false);
  /** The first-run screen was reopened from Home's "Start a Session". */
  const [onboardingFromHome, setOnboardingFromHome] = useState(false);
  const [isSupportPaneOpen, setIsSupportPaneOpen] = useState(false);
  const [hasCheckedOnboarding, setHasCheckedOnboarding] = useState(false);
  const [completedOnboardingThisSession, setCompletedOnboardingThisSession] = useState(false);
  /** Onboarding opened by itself on this launch: the person is new to Pane. */
  const [firstRunThisLaunch, setFirstRunThisLaunch] = useState(false);
  const { visible: windowVisible, focused: windowFocused } = useWindowActive();
  const analyticsCheckStarted = useRef(false);
  const analyticsIdentityPromise = useRef<Promise<AnalyticsIdentity | undefined> | null>(null);
  const appFirstOpenedCaptured = useRef(false);
  const onboardingCheckStarted = useRef(false);
  /** The Welcome check ran or was skipped for good: only this window's own first load decides (F-5). */
  const welcomeChecked = useRef(false);
  const supportPromptCheckStarted = useRef(false);

  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  // Each opening mounts a fresh launcher: empty query, All, nothing selected.
  const [searchOpenCount, setSearchOpenCount] = useState(0);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategoryId>('general');
  const [settingsOpenRequest, setSettingsOpenRequest] = useState<SettingsOpenRequest>();
  const settingsRequestNonce = useRef(0);
  const [resumableSessions, setResumableSessions] = useState<ResumableSession[]>([]);
  const [isResumeDialogOpen, setIsResumeDialogOpen] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [isKeyboardShortcutsOpen, setIsKeyboardShortcutsOpen] = useState(false);
  const keyboardShortcutsOpenRef = useCommittedRef(isKeyboardShortcutsOpen);
  const [isDocsOpen, setIsDocsOpen] = useState(false);
  const [showCreateSessionDialog, setShowCreateSessionDialog] = useState(false);
  const [showAddProjectDialog, setShowAddProjectDialog] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const activeProjectId = useNavigationStore(s => s.activeProjectId);
  const navigateToProject = useNavigationStore(s => s.navigateToProject);
  const sidebarCollapsed = useNavigationStore(s => s.sidebarCollapsed);
  const sidebarMaximized = useNavigationStore(s => s.maximizedRegion === 'sidebar' && !s.sidebarCollapsed);
  const [titleBarControlsSlot, setTitleBarControlsSlot] = useState<HTMLDivElement | null>(null);
  const setSidebarCollapsed = useNavigationStore(s => s.setSidebarCollapsed);

  const handleToggleSidebar = useCallback(() => {
    if (sidebarCollapsed) {
      setSidebarCollapsed(false);
    } else {
      setSidebarCollapsed(true);
    }
  }, [sidebarCollapsed, setSidebarCollapsed]);
  const { currentError, clearError } = useErrorStore();
  const permissionSession = useSessionStore(state => currentPermissionRequest ? state.sessions.find(session => session.id === currentPermissionRequest.sessionId) : undefined);
  const isLoaded = useSessionStore(state => state.isLoaded);
  const activeSessionId = useSessionStore(state => state.activeSessionId);
  const fetchConfig = useConfigStore((state) => state.fetchConfig);
  const appConfig = useConfigStore((state) => state.config);
  const terminalShortcuts = appConfig?.terminalShortcuts ?? EMPTY_TERMINAL_SHORTCUTS;
  const { isVisible: shortcutHintsVisible } = useShortcutHintsOverlay();
  useFocusedSurfaceScrolling(activeSessionId);
  const { connectionState, connectionKnown, connectionReadFailed } = useRemoteRuntimeState();
  const shownConnectionCheck = connectionState.check?.outcome !== 'passed' ? connectionState.check ?? null : null;
  const { presence: connectionPresence } = useConnectionPresence(connectionState);
  // An engage that landed keeps the main area live until the connection says connected (T-132).
  const engageSettling = useRemoteEngage(state => state.settling === true);
  useEffect(() => {
    if (engageSettling && engageSettled(connectionState, connectionPresence)) endEngageSettling();
  }, [engageSettling, connectionPresence, connectionState.mode, connectionState.status]);
  // An engage that switched waits, held and marked not sent yet, while the link there is down (QA 1781 F-1).
  useEffect(() => {
    setEngageLinkUp(engageSettled(connectionState, connectionPresence));
  }, [connectionPresence, connectionState.mode, connectionState.status]);

  const openSettings = useCallback((target?: SettingsTarget) => {
    if (target) {
      settingsRequestNonce.current += 1;
      setSettingsOpenRequest({ target, nonce: settingsRequestNonce.current });
    }
    setIsSettingsOpen(true);
  }, []);

  const closeSettings = useCallback(() => {
    setIsSettingsOpen(false);
    setSettingsOpenRequest(undefined);
  }, []);

  const { width: sidebarWidth, startResize } = useResizable({
    defaultWidth: 352,
    minWidth: 200,
    maxWidth: 500,
    storageKey: 'pane-sidebar-width'
  });
  const sidebarDock = useSidebarDock({ collapsed: sidebarCollapsed, width: sidebarWidth, animate: !sidebarMaximized });


  useIPCEvents();
  useEffect(() => followHostAccess(), []);
  // An agent's click in a browser tab never takes the person's typing (pageFocusGuard).
  useEffect(() => installPageFocusGuard(), []);
  const { showNotification } = useNotifications();

  // Subscribe to live statuses and reconcile the daemon baseline on attach/reconnect.
  useEffect(() => subscribePanelStatus(), []);
  useEffect(() => subscribeSessionActivity(), []);
  useEffect(() => {
    void useAttentionInboxStore.getState().loadEnabled();
    return subscribeAttentionInbox();
  }, []);

  // Pane Notify: keep the queue's snapshot, and open the inbox or its settings when main asks.
  useEffect(() => subscribeNotify(), []);
  // Native Wayland may never deliver the answer-all shortcut to Pane, even while it is in front
  // (GNOME 46 has no global-shortcut portal), so the window answers it itself there.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const snapshot = useNotifyStore.getState().snapshot;
      if (!snapshot || snapshot.showOutsideSupported || !snapshot.settings.enabled) return;
      if (acceleratorFromKeys(event, false) !== snapshot.settings.shortcut) return;
      event.preventDefault();
      event.stopPropagation();
      // In front, the shortcut goes to Approvals and back (D-251), as main does elsewhere.
      toggleApprovals();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
  // Menus deep in the window, such as the + menu's More agents…, open Settings here.
  useEffect(() => onOpenSettingsRequest(openSettings), [openSettings]);
  useEffect(() => onOpenFirstRunRequest(() => {
    setOnboardingFromHome(true);
    setIsOnboardingOpen(true);
  }), []);
  useEffect(() => window.electronAPI?.notify?.onNavigate((target) => {
    if (target === 'settings') {
      openSettings({ category: 'notify' });
      return;
    }
    closeSettings();
    if (target === 'toggle-inbox') {
      toggleApprovals();
      return;
    }
    if (target === 'inbox') {
      openApprovals();
      return;
    }
    if ('resources' in target) {
      useNavigationStore.getState().navigateToResources(target.resources);
      return;
    }
    if ('link' in target) {
      // A link from a floating card: show the Pane it came from, then open the link beside it.
      void useSessionStore.getState().setActiveSession(target.paneId).then(() => openLink(target.link, target.paneId));
      return;
    }
    if ('askAgent' in target) {
      // A health card's Ask an agent from a floating window: this window knows the active machine.
      const item = useNotifyStore.getState().snapshot?.items.find(candidate => candidate.id === target.askAgent);
      if (item && isHealthCard(item)) void askAgentAbout(item);
      return;
    }
    openApprovals(target.approval);
  }), [closeSettings, openSettings]);

  /**
   * Forget a pane's status when the pane itself goes.
   *
   * `SessionView` already reconciles the *active* session's panel list, but a
   * pane deleted in a background session — from RunPane, from Mission Control,
   * from a remote daemon — leaves its status entries behind: the sidebar keeps
   * a "needs input" badge for a pane that no longer exists, and Mission Control
   * keeps a tile waiting on output that will never come. Archiving a session
   * deletes its panes without a per-panel event, so it is handled the same way
   * from the session side.
   */
  useEffect(() => {
    const events = window.electronAPI?.events;
    const unsubscribePanel = events?.onPanelDeleted?.((data) => {
      usePanelStore.getState().forgetPanel(data.panelId);
      chatTabDeleted(data.panelId);
      forgetRevealedTerminal(data.panelId);
    });
    const unsubscribeCreated = events?.onPanelCreated?.((panel) => chatTabCreated(panel.id, panel.sessionId));
    const unsubscribeSession = events?.onSessionDeleted?.((session) => {
      forgetRevealedTerminalsInSession(session.id);
    });
    return () => {
      unsubscribePanel?.();
      unsubscribeCreated?.();
      unsubscribeSession?.();
    };
  }, []);

  useEffect(() => {
    const clearViewedCompletedActivity = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const detail = decodeOptionalBoundary(event.detail, boundary.object({
        sessionId: boundary.optional(boundary.string),
      }));
      const sessionId = detail?.sessionId;
      if (sessionId) {
        usePanelStore.getState().clearUnviewedCompletedActivity(sessionId);
      }
    };

    window.addEventListener('session-switched', clearViewedCompletedActivity);
    return () => window.removeEventListener('session-switched', clearViewedCompletedActivity);
  }, []);

  // Keyboard shortcuts

  // Cmd/Ctrl+F, Cmd/Ctrl+G and Shift+Cmd/Ctrl+G find in the focused tab.
  useFindHotkeys();
  useExpandHotkeys();

  // ⇧⌘A, ⌥⌘A, next and previous approval, Group by, and ⌘↩ in an approval (D-381).
  useApprovalHotkeys();

  useHotkey({
    id: 'open-command-palette',
    label: 'Open Search',
    category: 'navigation',
    action: () => {
      setSearchOpenCount(count => count + 1);
      setIsCommandPaletteOpen(true);
    },
  });

  useHotkey({
    id: 'toggle-sidebar',
    label: 'Toggle Sidebar',
    category: 'view',
    action: handleToggleSidebar,
  });

  useHotkey({
    id: 'open-settings',
    label: 'Open Settings',
    category: 'navigation',
    action: () => openSettings(),
  });

  // ⌘0, ⌘⌥+arrows, F6 and the sidebar's arrow keys (P3).
  useRegionNavigation();

  // ⌘/ opens and closes the shortcut sheet from anywhere, typing included;
  // a focused, writable file editor keeps it for toggling comments.
  useHotkey({
    id: 'show-keyboard-shortcuts',
    label: 'Show Keyboard Shortcuts',
    category: 'shortcuts',
    allowInModal: true,
    // Inside another dialog (the palette, a confirm) the key does nothing; inside the sheet it closes it.
    enabled: () => !isWritableCodeEditorFocused() && (keyboardShortcutsOpenRef.current || !document.activeElement?.closest('[aria-modal="true"]')),
    action: () => setIsKeyboardShortcutsOpen(open => !open),
  });

  useHotkey({
    id: 'open-shortcut-settings',
    label: 'Open Keyboard Shortcuts',
    category: 'shortcuts',
    action: () => {
      openSettings({ category: 'shortcuts', setting: 'keyboard-shortcut-map' });
    },
  });

  useHotkey({
    id: 'new-session',
    label: 'New Pane',
    category: 'session',
    action: () => {
      if (activeProject) setShowCreateSessionDialog(true);
    },
  });

  // mod+shift+n is New Project, so New Session is palette-only.
  // OrchestrationSessionNav owns the Create Session dialog and opens it on this event.
  useHotkey({
    id: 'new-orchestration-session',
    label: 'New Session',
    category: 'navigation',
    action: () => window.dispatchEvent(new Event('open-create-orchestration-session')),
  });

  useHotkey({
    id: 'new-project',
    label: 'New Project',
    category: 'navigation',
    action: () => setShowAddProjectDialog(true),
  });

  // Register terminal shortcuts (hotkey-triggered clipboard paste)
  useTerminalShortcuts();

  // Follow main's restart-to-update state for the sidebar pill and the toast.
  useRestartToUpdateSync();

  // Load config on app startup
  useEffect(() => {
    fetchConfig();
    return useConfigStore.getState().subscribeToUpdates();
  }, [fetchConfig]);

  // Remember where the user is on the active host, so a host switch can return here.
  useEffect(() => {
    const stopWrites = startHostNavigationMemoryWrites();
    void restoreSessionSelection();
    prepareLaunchChat();
    return stopWrites;
  }, []);

  // Pull after mount: the page may already have loaded before it can subscribe.
  useEffect(() => {
    const consume = window.electronAPI?.window?.consumeUncleanShutdown;
    if (!consume) return;
    void consume().then(detected => {
      if (detected) {
        showNotification(
          'Pane didn\'t shut down cleanly',
          'Your OS may have been overloaded. Check RAM usage if this keeps happening.'
        );
      }
    }).catch(error => console.error('Failed to read startup notice:', error));
  }, [showNotification]);

  // Fetch projects for global shortcuts
  useEffect(() => {
    const fetchProjects = async () => {
      const res = await API.projects.getAll();
      if (res.success && res.data) setProjects(res.data);
    };
    fetchProjects();
    const handle = () => fetchProjects();
    window.addEventListener('project-changed', handle);
    window.addEventListener('project-sessions-refresh', handle);
    return () => {
      window.removeEventListener('project-changed', handle);
      window.removeEventListener('project-sessions-refresh', handle);
    };
  }, []);

  const handleNewPaneInProject = useCallback((projectId: number) => {
    navigateToProject(projectId);
    setShowCreateSessionDialog(true);
  }, [navigateToProject]);

  const activeProject = useMemo(() => {
    if (activeProjectId) return projects.find(p => p.id === activeProjectId);
    return projects.find(p => p.active) || projects[0];
  }, [projects, activeProjectId]);

  const resolveAnalyticsIdentity = useCallback(async (): Promise<AnalyticsIdentity | undefined> => {
    if (!analyticsIdentityPromise.current) {
      analyticsIdentityPromise.current = (async () => {
        // Main fails when it can't save config.json, for example while Windows holds the file open. Without an
        // identity the launch counts as someone new, so ask again.
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            const identityResult = await window.electronAPI?.analytics?.getIdentity?.();
            if (!identityResult) return undefined;
            if (identityResult.success && identityResult.data) return identityResult.data;
          } catch (error) {
            console.error('[App] Error resolving analytics identity:', error);
          }
          if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        return undefined;
      })();
    }

    const identity = await analyticsIdentityPromise.current;
    if (!identity) {
      analyticsIdentityPromise.current = null;
    }
    return identity;
  }, []);

  const captureFirstOpenOnce = useCallback(async (identity?: AnalyticsIdentity): Promise<void> => {
    if (!identity || appFirstOpenedCaptured.current) return;
    appFirstOpenedCaptured.current = true;
    await captureAppFirstOpened(identity);
  }, []);

  // The analytics effects depend on these values, never on the config object: every read of the settings makes a
  // new object (a tab bar mounting, a phone connecting), and each run of the effects sends identity events.
  const configLoaded = Boolean(appConfig);
  const analyticsSetting = appConfig?.analytics?.enabled;
  const analyticsOffByEnvironment = appConfig?.analytics?.disabledByEnvironment;
  const posthogApiKey = appConfig?.analytics?.posthogApiKey;
  const posthogHost = appConfig?.analytics?.posthogHost;

  // Apply the default-on experiment only to an undecided install whose config
  // doesn't store analytics off. A stored false stays off: a fresh install's
  // default is true, and builds before 2026-08-31 stored false by default.
  useEffect(() => {
    // Main sends the config again once the environment has said whether anything may be sent.
    if (!configLoaded || analyticsOffByEnvironment === 'asking' || hasCheckedAnalyticsDefault || analyticsCheckStarted.current) return;
    analyticsCheckStarted.current = true;
    let cancelled = false;

    const checkAnalyticsDefault = async () => {
      if (!window.electronAPI?.preferences) {
        if (!cancelled) setHasCheckedAnalyticsDefault(true);
        return;
      }

      try {
        const [legacyConsentResult, defaultAppliedResult] = await Promise.all([
          API.preferences.get('analytics_consent_shown'),
          API.preferences.get('analytics_default_applied'),
        ]);
        const hasLegacyChoice = legacyConsentResult === 'true';
        const hasAppliedDefault = defaultAppliedResult === 'true';

        // The environment's off is not a choice to record: once it is gone, the default applies.
        if (hasLegacyChoice || hasAppliedDefault || analyticsOffByEnvironment) return;
        if (analyticsSetting === false) {
          await API.preferences.set('analytics_default_applied', 'true');
          return;
        }
        const identity = await resolveAnalyticsIdentity();
        // A config change during the identity lookup restarts this effect;
        // only the latest run captures and aliases.
        if (cancelled) return;

        initPostHog({
          enabled: true,
          posthogApiKey,
          posthogHost,
          identity,
        }, { flushPendingEvents: false });

        aliasInstallIdentity(identity);
        if (identity?.webDistinctId) {
          aliasWebVisitor(identity.webDistinctId, identity.distinctId);
          void window.electronAPI?.analytics?.redeemAttribution?.();
        }

        await captureUnconditionally('analytics_default_enabled', { experiment: 'analytics_default_on' }, identity);
        await captureFirstOpenOnce(identity);
        flushPendingEvents();
        await API.preferences.set('analytics_default_applied', 'true');
      } catch (error) {
        console.error('[App] Error applying analytics default:', error);
      } finally {
        if (!cancelled) setHasCheckedAnalyticsDefault(true);
      }
    };

    void checkAnalyticsDefault();
    return () => {
      cancelled = true;
      analyticsCheckStarted.current = false;
    };
  }, [configLoaded, analyticsSetting, analyticsOffByEnvironment, posthogApiKey, posthogHost, captureFirstOpenOnce, hasCheckedAnalyticsDefault, resolveAnalyticsIdentity]);

  // Initialize PostHog after config loads, then start forwarding main-process events.
  // Both must live in the same effect so buffered events aren't replayed before init.
  useEffect(() => {
    if (!configLoaded || !hasCheckedAnalyticsDefault) return;

    let cleanup: (() => void) | undefined;
    let cancelled = false;

    const initializeAnalytics = async () => {
      const analyticsEnabled = analyticsSetting ?? false;
      let consentDecided = false;

      try {
        const [legacyConsentResult, defaultAppliedResult] = await Promise.all([
          API.preferences.get('analytics_consent_shown'),
          API.preferences.get('analytics_default_applied'),
        ]);
        consentDecided = [legacyConsentResult, defaultAppliedResult].some((result) =>
          result === 'true'
        );
      } catch (error) {
        console.error('[App] Error resolving analytics consent state:', error);
      }

      const identity = await resolveAnalyticsIdentity();

      if (cancelled) return;

      initPostHog({
        enabled: analyticsEnabled,
        posthogApiKey,
        posthogHost,
        identity,
      }, { flushPendingEvents: false });

      if (analyticsEnabled && identity) {
        aliasInstallIdentity(identity);
        if (identity.webDistinctId) {
          aliasWebVisitor(identity.webDistinctId, identity.distinctId);
          void window.electronAPI?.analytics?.redeemAttribution?.();
        }
      }

      // Sync distinct ID to main process so shutdown analytics use the same identity
      const distinctId = identity?.distinctId || posthog.get_distinct_id();
      if (distinctId) {
        window.electronAPI?.analytics?.syncDistinctId(distinctId);
      }

      // Now that PostHog is initialized, register the IPC listener.
      // The preload buffers any events that arrived before this point and replays them.
      if (!window.electronAPI?.analytics?.onMainEvent) return;
      cleanup = window.electronAPI.analytics.onMainEvent((event) => {
        if (analyticsEnabled) {
          capture(event.eventName, event.properties);
        } else if (!consentDecided) {
          queuePendingEvent(event);
        }
      });

      if (analyticsEnabled) {
        await captureFirstOpenOnce(identity);
        flushPendingEvents();
      }
    };

    void initializeAnalytics();

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [configLoaded, analyticsSetting, posthogApiKey, posthogHost, captureFirstOpenOnce, hasCheckedAnalyticsDefault, resolveAnalyticsIdentity]);

  // CRITICAL PERFORMANCE FIX: Cleanup to prevent V8 array iteration issues
  // Uses visibility-aware interval: 60s when active, 600s when hidden
  useEffect(() => {
    const runCleanup = () => {
      const store = useSessionStore.getState();
      if (store.sessions.length > 0) {
        store.cleanupInactiveSessions();
      }
    };

    const cleanupDispose = createVisibilityAwareInterval(runCleanup, 60 * 1000);

    // Defer cleanup out of the click frame so pane switches never block paint
    let switchCleanupTimer: ReturnType<typeof setTimeout> | null = null;
    const handleSessionSwitch = () => {
      if (switchCleanupTimer) clearTimeout(switchCleanupTimer);
      switchCleanupTimer = setTimeout(() => {
        switchCleanupTimer = null;
        runCleanup();
      }, 0);
    };
    window.addEventListener('session-switched', handleSessionSwitch);

    return () => {
      if (switchCleanupTimer) clearTimeout(switchCleanupTimer);
      cleanupDispose();
      window.removeEventListener('session-switched', handleSessionSwitch);
    };
  }, []);

  // Pause animations while the window is hidden or in the background, which is
  // the same pair of signals Mission Control idles on.
  useEffect(() => {
    document.documentElement.classList.toggle('window-hidden', !windowVisible);
    document.documentElement.classList.toggle('window-blurred', !windowFocused);
  }, [windowVisible, windowFocused]);

  useEffect(() => {
    window.electronAPI.window?.reportVisibility?.(windowVisible);
  }, [windowVisible]);

  // Check if onboarding should be shown after analytics defaults are resolved. A slow login shell holds
  // only analytics back: what onboarding captures stays queued until the shell has answered.
  const environmentAsking = analyticsOffByEnvironment === 'asking';
  useEffect(() => {
    if (hasCheckedOnboarding || onboardingCheckStarted.current || (!hasCheckedAnalyticsDefault && !environmentAsking)) return;
    onboardingCheckStarted.current = true;
    let cancelled = false;

    const checkOnboarding = async () => {
      if (!window.electronAPI?.preferences) {
        if (!cancelled) setHasCheckedOnboarding(true);
        return;
      }
      try {
        const result = await API.preferences.get(ONBOARDING_REPO_SETUP_PREFERENCE);
        if (result !== 'true') {
          // Only show onboarding for truly new users (no existing projects).
          // Existing users who upgrade won't have this preference but already have projects.
          const projectsRes = await API.projects.getAll();
          const hasExistingProjects = projectsRes.success && projectsRes.data && projectsRes.data.length > 0;
          if (!hasExistingProjects && !cancelled) {
            setFirstRunThisLaunch(true);
            setIsOnboardingOpen(true);
          }
        }
      } catch (error) {
        console.error('[App] Error checking onboarding:', error);
      } finally {
        if (!cancelled) setHasCheckedOnboarding(true);
      }
    };

    void checkOnboarding();
    return () => {
      cancelled = true;
      onboardingCheckStarted.current = false;
    };
  }, [hasCheckedOnboarding, hasCheckedAnalyticsDefault, environmentAsking]);

  useEffect(() => {
    // Show the welcome screen intelligently based on user state, once, on this window's own first
    // load: never again on a host switch, and never for another machine (QA 1781 F-5).
    const step = welcomeCheckStep({ checked: welcomeChecked.current, isLoaded, hasCheckedOnboarding, isOnboardingOpen, machine: windowMachineForWelcome(connectionKnown, connectionReadFailed, connectionState.mode) });
    if (step === 'wait') return;
    welcomeChecked.current = true;
    if (step === 'skip') {
      setHasResolvedStartupDialogs(true);
      return;
    }
    let cancelled = false;

    const checkInitialState = async () => {
      if (!window.electronAPI?.preferences) {
        if (!cancelled) setHasResolvedStartupDialogs(true);
        return;
      }

      try {
        // Get preferences from database
        const hideWelcomeResult = await API.preferences.get('hide_welcome');
        const welcomeShownResult = await API.preferences.get('welcome_shown');
        const hideWelcome = hideWelcomeResult === 'true';
        const hasSeenWelcome = welcomeShownResult === 'true';


        // If user explicitly said "don't show again", respect that preference
        if (!hideWelcome && !completedOnboardingThisSession) {
          try {
            const projectsResponse = await API.projects.getAll();
            const hasProjects = projectsResponse.success && projectsResponse.data && projectsResponse.data.length > 0;
            // Get sessions from the API to avoid stale closure
            const sessionsResponse = await API.sessions.getAll();
            const hasSessions = sessionsResponse.success && sessionsResponse.data && sessionsResponse.data.length > 0;

            // Show welcome if:
            // 1. First time user (no projects and never seen welcome)
            // 2. Returning user with no active data (no projects and no sessions)
            const isFirstTimeUser = !hasProjects && !hasSeenWelcome;
            const isReturningUserWithNoData = !hasProjects && !hasSessions && hasSeenWelcome;


            if ((isFirstTimeUser || isReturningUserWithNoData) && !cancelled) {
              setIsWelcomeOpen(true);
              // Mark that welcome has been shown at least once
              await API.preferences.set('welcome_shown', 'true');
            }
          } catch (error) {
            console.error('Error checking initial state:', error);
          }
        }

      } finally {
        setHasResolvedStartupDialogs(true);
      }
    };

    void checkInitialState();
    // A switch while it reads (the window's data changed under it): what it read may be the other
    // machine's, so it shows nothing, and it doesn't run again.
    return () => { cancelled = true; };
  }, [isLoaded, hasCheckedOnboarding, isOnboardingOpen, completedOnboardingThisSession, connectionKnown, connectionReadFailed, connectionState.mode]);

  /**
   * The once-only Support Pane dialog, for users past the first screen with GitHub CLI ready.
   * It shows on a later launch or right after the first archive, whichever comes first.
   */
  const showSupportPromptOnce = useCallback(async (
    source: 'future_launch' | 'first_archive',
    isCancelled: () => boolean,
    isTrigger: () => Promise<boolean> = async () => true,
  ) => {
    if (!window.electronAPI?.preferences || !window.electronAPI?.onboarding?.detectEnvironment) {
      return;
    }

    try {
      const onboardingResult = await API.preferences.get(ONBOARDING_REPO_SETUP_PREFERENCE);
      if (onboardingResult !== 'true') return;

      const promptResult = await API.preferences.get(ONBOARDING_GH_PROMPT_SHOWN_PREFERENCE);
      if (promptResult === 'true') return;
      if (!(await isTrigger())) return;

      const envResult = await window.electronAPI.onboarding.detectEnvironment();
      if (!envResult.success || envResult.data?.ghReady !== true) return;

      await API.preferences.set(ONBOARDING_GH_PROMPT_SHOWN_PREFERENCE, 'true');
      capture('onboarding_support_prompt_shown', {
        source,
        gh_status: 'gh_ready',
      });
      if (!isCancelled()) setIsSupportPaneOpen(true);
    } catch (error) {
      console.error('[App] Failed to check onboarding support prompt:', error);
    }
  }, []);

  // A Pane leaves the session store when it is archived or deleted; only the first archive outside the sample repo counts.
  useEffect(() => {
    const handleSessionDeleted = (event: CustomEvent<{ id?: string }>) => {
      const id = event.detail?.id;
      if (!id) return;
      void showSupportPromptOnce('first_archive', () => false, async () => {
        const response = await window.electronAPI.onboarding.firstSteps();
        const archived = response.success ? response.data?.archivedPaneIds ?? [] : [];
        return archived.length === 1 && archived[0] === id;
      });
    };
    // SAFETY: useIPCEvents dispatches session-deleted as a CustomEvent carrying { id }.
    window.addEventListener('session-deleted', handleSessionDeleted as EventListener);
    // SAFETY: Same listener and event shape as registered above.
    return () => window.removeEventListener('session-deleted', handleSessionDeleted as EventListener);
  }, [showSupportPromptOnce]);

  useEffect(() => {
    if (
      supportPromptCheckStarted.current ||
      !isLoaded ||
      !hasCheckedAnalyticsDefault ||
      !hasCheckedOnboarding ||
      isOnboardingOpen ||
      completedOnboardingThisSession ||
      !hasResolvedStartupDialogs ||
      isWelcomeOpen
    ) {
      return;
    }

    supportPromptCheckStarted.current = true;
    let cancelled = false;

    void showSupportPromptOnce('future_launch', () => cancelled);
    return () => {
      cancelled = true;
      supportPromptCheckStarted.current = false;
    };
  }, [
    isLoaded,
    hasCheckedAnalyticsDefault,
    hasCheckedOnboarding,
    isOnboardingOpen,
    completedOnboardingThisSession,
    hasResolvedStartupDialogs,
    isWelcomeOpen,
    showSupportPromptOnce,
  ]);

  // Check for resumable sessions on startup and on each host switch (auto-resume feature).
  // A reconnect to the same host does not prompt again. The launch after a restart to
  // update skips the prompt: main has already resumed every agent, so reopen the
  // remembered Pane and say what came back instead. Any other launch reopens the
  // last chat when a chat tab was the last thing shown.
  useEffect(() => {
    if (!isLoaded) return;
    let cancelled = false;
    let firstCheck = true;

    const takeRestoreResult = async () => {
      try {
        const result = await window.electronAPI.updater?.takeRestoreResult?.();
        return result?.success ? result.data ?? null : null;
      } catch (error) {
        console.error('[App] Failed to read the restart-to-update result:', error);
        return null;
      }
    };

    const checkResumableSessions = async () => {
      if (firstCheck) {
        firstCheck = false;
        const restored = await takeRestoreResult();
        if (cancelled) return;
        if (restored) {
          useRestartToUpdateStore.getState().showRestoreResult(restored);
          if (!useConfigStore.getState().config) await useConfigStore.getState().fetchConfig();
          dropLaunchOutline();
          if (!cancelled) await restoreHostNavigation(() => true, restored.navigation);
          // Panes whose agents could not resume stay interrupted; offer them as on any launch.
          if (cancelled || restored.panesFailed === 0) return;
        } else {
          void restoreLaunchChat();
        }
      }
      let sessions: ResumableSession[] = [];
      try {
        const result = await window.electronAPI.sessions.getResumable();
        if (result.success && Array.isArray(result.data)) sessions = result.data;
      } catch (error) {
        console.error('[App] Failed to check for resumable sessions:', error);
      }
      if (cancelled) return;
      setResumableSessions(sessions);
      setIsResumeDialogOpen(sessions.length > 0);
    };

    void checkResumableSessions();
    const removeRemoteResync = window.electronAPI.events.onRemoteDaemonResyncRequested?.(({ hostChanged }) => {
      if (hostChanged) void checkResumableSessions();
    });
    return () => {
      cancelled = true;
      removeRemoteResync?.();
    };
  }, [isLoaded]);

  // The first frame with sessions replaces the launch outline (index.html), and main may now send menu actions and links.
  useEffect(() => {
    if (!isLoaded) return;
    const frame = requestAnimationFrame(() => {
      revealApp();
      window.electronAPI?.notifyRendererReady?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [isLoaded]);

  useEffect(() => window.electronAPI?.events?.onAppMenuAction?.((action) => {
    if (action === 'open-settings') openSettings();
    else setIsAboutOpen(true);
  }), [openSettings]);

  const loadNextPendingPermission = useCallback(async () => {
    try {
      const result = await API.permissions.getPending();
      if (result.success) {
        setCurrentPermissionRequest(result.data?.[0] ?? null);
      } else {
        console.error('Failed to fetch pending permission requests:', result.error);
      }
    } catch (error) {
      console.error('Failed to load pending permission requests:', error);
    }
  }, []);

  useEffect(() => {
    if (!window.electronAPI?.events) {
      return;
    }

    const removePermissionRequest = window.electronAPI.events.onPermissionRequest((request: PanePermissionRequest) => {
      setCurrentPermissionRequest(request);
    });
    const removePermissionResolved = window.electronAPI.events.onPermissionResolved((event: PanePermissionResolvedEvent) => {
      setCurrentPermissionRequest((currentRequest) => (
        currentRequest?.id === event.request.id ? null : currentRequest
      ));
      void loadNextPendingPermission();
    });

    // Another host has its own prompts, and a reconnect may have missed some.
    const removeRemoteResync = window.electronAPI.events.onRemoteDaemonResyncRequested?.(() => {
      void loadNextPendingPermission();
    });

    void loadNextPendingPermission();

    return () => {
      removePermissionRequest();
      removePermissionResolved();
      removeRemoteResync?.();
    };
  }, [loadNextPendingPermission]);

  useEffect(() => {
    // Set up version update listener
    if (!window.electronAPI?.events) return;

    // Remembered for the "Update available" pill; the dialog opens only when asked.
    const handleVersionUpdate = (versionInfo: VersionUpdateInfo) => {
      setUpdateVersionInfo(versionInfo);
    };

    // Set up the listener using the events API
    const removeListener = window.electronAPI.events.onVersionUpdateAvailable(handleVersionUpdate);

    return () => {
      if (removeListener) {
        removeListener();
      }
    };
  }, []);

  const handleUpdateRequest = useCallback((versionInfo: VersionInfo) => {
    setUpdateVersionInfo({
      ...versionInfo,
      version: versionInfo.latest,
    });
    setIsAboutOpen(false);
    setIsUpdateDialogOpen(true);
  }, []);


  // The release the version check found; a renderer reload loses it, so ask again.
  const openAvailableUpdate = useCallback(async () => {
    if (updateVersionInfo) {
      setIsUpdateDialogOpen(true);
      return;
    }
    try {
      const response = await window.electronAPI.checkForUpdates();
      if (!response.success || !response.data) {
        showActionError('Could not check for updates', response);
        return;
      }
      handleUpdateRequest(response.data);
    } catch (error) {
      showActionError('Could not check for updates', error);
    }
  }, [updateVersionInfo, handleUpdateRequest]);

  const handlePermissionResponse = useCallback(async (
    requestId: string,
    behavior: 'allow' | 'deny',
    updatedInput?: PanePermissionInput,
    message?: string,
  ) => {
    try {
      const result = await API.permissions.respond(requestId, {
        behavior,
        updatedInput,
        message,
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to respond to permission request');
      }
      await loadNextPendingPermission();
    } catch (error) {
      console.error('Failed to respond to permission request:', error);
    }
  }, [loadNextPendingPermission]);

  // A row opened on a machine that stopped answering shows why in place of the Pane.
  const offlineMachineShown = useAllMachinesStore(state => state.offlineNotice !== null);
  // An engage keeps another machine's Session on screen through its switch, taking text (T-132).
  const engaging = useRemoteEngage(state => state.engaging !== undefined || state.settling === true);

  // Another dialog is open, or Pane hasn't yet decided whether to show onboarding or Welcome: one-time notices wait.
  const anotherDialogFirst = !hasCheckedOnboarding || !hasResolvedStartupDialogs || isOnboardingOpen || isWelcomeOpen || isSettingsOpen || isAboutOpen || isFeedbackOpen
    || isUpdateDialogOpen || isSupportPaneOpen || isResumeDialogOpen || isCommandPaletteOpen || isHelpOpen
    || isKeyboardShortcutsOpen || isDocsOpen || showCreateSessionDialog || showAddProjectDialog
    || !!currentError || !!currentPermissionRequest;

  return (
    <ContextMenuProvider>
      <div data-pane-part="app" className="pane-app-shell relative h-screen flex flex-col overflow-hidden bg-bg-primary">
        <div className={isSettingsOpen ? 'hidden' : 'contents'}>
          <WindowTitleBar projects={projects} sidebarWidth={sidebarWidth} sidebarCollapsed={sidebarDock.shownCollapsed} controlsSlotRef={setTitleBarControlsSlot} />
          {/* Settings draws its own title-bar spacer, which the window controls overlap. */}
          <TailnetHttpsBanner />
        </div>
        <SettingsFileBanner />
        <RemoteConnectionBanner onSettings={() => openSettings({ category: 'remote-access' })} />
        <AddDeviceHost />
        <StartLinkHost />
        <div className="pane-main-layout relative flex flex-1 min-h-0">
        <MainProcessLogger />
        {isSettingsOpen && (
          <Settings
            isOpen={isSettingsOpen}
            onClose={closeSettings}
            category={settingsCategory}
            onCategoryChange={setSettingsCategory}
            openRequest={settingsOpenRequest}
            onOpenRequestHandled={() => setSettingsOpenRequest(undefined)}
            onShowKeyboardShortcuts={() => {
              closeSettings();
              setIsKeyboardShortcutsOpen(true);
            }}
            onUpdate={handleUpdateRequest}
            onSendFeedback={() => setIsFeedbackOpen(true)}
          />
        )}
        <div className={isSettingsOpen ? 'hidden' : 'contents'}>
        {/* Maximized (P4), the sidebar spreads over the main area while this
            placeholder keeps the main area's size, so no terminal refits. */}
        {sidebarMaximized && <div aria-hidden="true" className="flex-shrink-0" style={{ width: `${sidebarWidth}px` }} />}
        {/* Opening and closing, the sidebar docks: it and the content slide together (useSidebarDock). */}
        <div
          data-sidebar-dock=""
          className={sidebarMaximized
            ? 'pane-sidebar-slot absolute inset-y-0 left-0 right-0 z-30 overflow-hidden'
            : 'pane-sidebar-slot max-w-full flex-shrink-0 overflow-hidden'}
          style={sidebarMaximized ? undefined : { width: sidebarDock.shownCollapsed ? `${SIDEBAR_RAIL_WIDTH}px` : `${sidebarWidth}px` }}
        >
          <Sidebar
            onAboutClick={() => setIsAboutOpen(true)}
            onSettingsClick={() => openSettings()}
            onRemoteSettingsClick={() => openSettings({ category: 'remote-access' })}
            onMachinePasswordRequest={(machine) => openSettings({ category: 'remote-access', setting: 'remote-machines', machine })}
            width={sidebarWidth}
            maximized={sidebarMaximized}
            collapsed={sidebarDock.shownCollapsed}
            onToggleCollapse={handleToggleSidebar}
            titleBarControlsSlot={titleBarControlsSlot}
            onHelpClick={() => setIsHelpOpen(true)}
            onShortcutsClick={() => setIsKeyboardShortcutsOpen(true)}
            onDocsClick={() => setIsDocsOpen(true)}
            onFeedbackClick={() => setIsFeedbackOpen(true)}
            onDiscordClick={() => {
              capture('discord_clicked', { source: 'sidebar' });
              void reportActionFailure('Could not open Discord', window.electronAPI.openExternal(DISCORD_INVITE_URL));
            }}
            onUpdateAvailableClick={() => void openAvailableUpdate()}
          />
        </div>
        {!sidebarDock.shownCollapsed && !sidebarMaximized && <SidebarResizeHandle onResize={startResize} />}
        {/* Connection notices have their own controls even when the current host is offline. */}
        <RemoteWorkspace dimmed={connectionPresence !== 'connected' && !shownConnectionCheck && !offlineMachineShown && !engaging} covered={sidebarMaximized} dockOverhang={sidebarDock.contentOverhang}>
          {shownConnectionCheck
            ? <ConnectionChecklist key={shownConnectionCheck.id} check={shownConnectionCheck} onOpenSettings={openSettings} />
            : offlineMachineShown
              ? <MachineOfflineView onMachineDetails={() => openSettings({ category: 'remote-access', setting: 'remote-machines' })} />
              : <SessionView />}
          {!shownConnectionCheck && <EngageHold />}
          <PaneChatIntroOffer suppressed={isSettingsOpen || isOnboardingOpen || isWelcomeOpen} />
          {/* The New Session page draws here, over the view (Profiles on, T-63 round 6). */}
          <MainAreaHost />
        </RemoteWorkspace>
        {/* Outside the workspace's dimming: what was typed and not sent stays usable (QA 1781 F-1). */}
        <EngageKept />
        </div>
        <OnboardingDialog
          isOpen={isOnboardingOpen}
          fromHome={onboardingFromHome}
          onClose={() => {
            setCompletedOnboardingThisSession(true);
            setIsOnboardingOpen(false);
            setOnboardingFromHome(false);
            window.dispatchEvent(new Event('project-changed'));
          }}
        />
        <SupportPaneDialog
          isOpen={isSupportPaneOpen}
          onClose={() => setIsSupportPaneOpen(false)}
        />
        <BrowserLayer />
        <CardWebPageLayer />
        <SmallScreens />
        <Welcome isOpen={isWelcomeOpen} onClose={() => setIsWelcomeOpen(false)} />
        <AboutDialog isOpen={isAboutOpen} onClose={() => setIsAboutOpen(false)} onUpdate={handleUpdateRequest} />
        <FeedbackDialog isOpen={isFeedbackOpen} onClose={() => setIsFeedbackOpen(false)} />
        {isSessionGroupsEnabled(appConfig) && <SessionGroupPage />}
        <SnoozeBox />
        <TriggerSheet />
        <RestartToUpdateToast />
        <ApprovalSentToast />
        <AccountSwitchToast />
        <GroupMoveToast />
        <HealthCardPopups suppressed={isSettingsOpen || isOnboardingOpen || isWelcomeOpen} />
        <KeySequenceHint />
        <KeymapNotice
          onOpenKeyboardShortcuts={() => openSettings({ category: 'shortcuts', setting: 'keyboard-shortcut-map' })}
          firstRun={firstRunThisLaunch}
          suppressed={anotherDialogFirst}
        />
        <MovedLoopsDialog suppressed={anotherDialogFirst || !connectionKnown || connectionState.mode !== 'local'} />
        <UpdateDialog
          isOpen={isUpdateDialogOpen}
          onClose={() => setIsUpdateDialogOpen(false)}
          versionInfo={updateVersionInfo || undefined}
        />
        <ErrorDialog
          isOpen={!!currentError}
          onClose={clearError}
          title={currentError?.title}
          error={currentError?.error || ''}
          details={currentError?.details}
          command={currentError?.command}
        />
        <PermissionDialog
          request={currentPermissionRequest}
          onRespond={handlePermissionResponse}
          session={permissionSession}
        />
        {isResumeDialogOpen && (
          <ResumeSessionsDialog
            // A host switch brings another host's list: its selection starts over.
            key={resumableSessions.map(session => session.sessionId).join('\n')}
            isOpen={isResumeDialogOpen}
            onClose={() => setIsResumeDialogOpen(false)}
            sessions={resumableSessions}
          />
        )}
        <CommandPalette
          key={searchOpenCount}
          isOpen={isCommandPaletteOpen}
          onClose={() => setIsCommandPaletteOpen(false)}
          projects={projects}
          onNewPane={handleNewPaneInProject}
        />
        <SessionArchiveConfirmDialog />
        <AccountSignInDialog />
        <ControllerLayer />
        <ArchiveConfirmDialog />
        <PauseConfirmDialog />
        <TerminalCloseDialog />
        {showCreateSessionDialog && activeProject && (
          <CreateSessionDialog
            isOpen={showCreateSessionDialog}
            onClose={() => setShowCreateSessionDialog(false)}
            projectName={activeProject.name}
            projectId={activeProject.id}
          />
        )}
        <AddProjectDialog
          isOpen={showAddProjectDialog}
          onClose={() => setShowAddProjectDialog(false)}
        />
        <Help
          isOpen={isHelpOpen}
          onClose={() => setIsHelpOpen(false)}
          onShowKeyboardShortcuts={() => { setIsHelpOpen(false); setIsKeyboardShortcutsOpen(true); }}
        />
        <KeyboardShortcutSheet
          isOpen={isKeyboardShortcutsOpen}
          onClose={() => setIsKeyboardShortcutsOpen(false)}
          onOpenKeyboardShortcuts={() => { setIsKeyboardShortcutsOpen(false); openSettings({ category: 'shortcuts', setting: 'keyboard-shortcut-map' }); }}
          onOpenAnswerAllSetting={() => { setIsKeyboardShortcutsOpen(false); openSettings({ category: 'notify', setting: 'notify-shortcut' }); }}
        />
        <DocsDialog isOpen={isDocsOpen} onClose={() => setIsDocsOpen(false)} />
        <ShortcutHintsOverlay isVisible={shortcutHintsVisible} shortcuts={terminalShortcuts} />
        <LinkPopoverHost />
        </div>
      </div>
    </ContextMenuProvider>
  );
}

export default App;
