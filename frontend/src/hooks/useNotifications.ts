import { useCallback, useEffect, useRef } from 'react';
import { useSessionStore } from '../stores/sessionStore';
import { usePanelStore } from '../stores/panelStore';
import { API } from '../utils/api';
import { useConfigStore } from '../stores/configStore';
import { ToolPanel } from '../../../shared/types/panels';
import type { AgentState } from '../../../shared/types/agentStatus';
import { isDesktopAlertHandedOff } from './desktopAlertHandoff';
import { countsAsWaiting, useNotifyStore } from '../stores/notifyStore';
import { openPanelOnClick } from './notificationClick';
import { notificationIconUrl } from './notificationIcon';
import { NotificationsByTag, panelNotificationTag } from './notificationReplacement';

/** How long a blocked tab waits for its approval before notifying by itself. */
const PROMPT_APPROVAL_WAIT_MS = 2000;

// Extend window interface for webkit audio context compatibility
declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext;
  }
}

interface NotificationSettings {
  playSound: boolean;
  enabled: boolean;
}

let chimeContext: AudioContext | undefined;

/** Pane's short two-tone beep, for desktop alerts and Notify questions. */
function playBeep(): void {
  try {
    // Create a simple notification sound using Web Audio API
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      console.warn('AudioContext not supported');
      return;
    }
    if (!chimeContext || chimeContext.state === 'closed') chimeContext = new AudioContextClass();
    const audioContext = chimeContext;
    if (audioContext.state === 'suspended') void audioContext.resume().catch(error => console.warn('Could not resume notification audio:', error));
    const oscillator = audioContext.createOscillator();
    const gainNode = audioContext.createGain();

    oscillator.connect(gainNode);
    gainNode.connect(audioContext.destination);

    oscillator.frequency.setValueAtTime(800, audioContext.currentTime);
    oscillator.frequency.setValueAtTime(600, audioContext.currentTime + 0.1);

    gainNode.gain.setValueAtTime(0.3, audioContext.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.3);

    oscillator.start(audioContext.currentTime);
    oscillator.stop(audioContext.currentTime + 0.3);
  } catch (error) {
    console.warn('Could not play notification sound:', error);
  }
}

export function useNotifications() {
  const settings = useConfigStore((state) => state.config?.notifications) ?? {
    playSound: false,
    enabled: true,
  } satisfies NotificationSettings;

  // Mirror settings into a ref so the Zustand subscription callback reads the
  // latest value without needing to re-subscribe every time a toggle changes.
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Window focus state synced from the main process via IPC. document.hasFocus()
  // lies when DevTools is focused or another Electron sub-window has focus, so
  // we use the BrowserWindow.isFocused() source of truth exposed by preload.
  const windowFocusedRef = useRef<boolean | null>(null);
  if (windowFocusedRef.current === null) {
    windowFocusedRef.current = document.hasFocus();
  }

  useEffect(() => {
    const electronWindow = window.electronAPI?.window;
    const electronEvents = window.electronAPI?.events;
    if (!electronWindow?.isFocused || !electronEvents?.onWindowFocusChanged) {
      return;
    }

    // Pull authoritative initial state from the main process. document.hasFocus()
    // is a cold-start fallback; if DevTools or another Electron sub-window owns
    // DOM focus at mount time, document.hasFocus() returns false even though
    // BrowserWindow.isFocused() is true. Without this pull, no focus event
    // fires until the next focus change, and notifications misfire in between.
    electronWindow.isFocused().then((focused) => {
      windowFocusedRef.current = focused;
    }).catch(() => {
      // Leave the document.hasFocus() bootstrap in place on IPC failure.
    });

    const unsubscribe = electronEvents.onWindowFocusChanged((focused) => {
      windowFocusedRef.current = focused;
    });
    return unsubscribe;
  }, []);

  // Track previous agentStatus per panelId to detect transitions.
  const prevAgentStatusRef = useRef<Record<string, AgentState>>({});

  // The notification shown for each tag, so a newer one for the same tab replaces it.
  const shownNotificationsRef = useRef(new NotificationsByTag<Notification>());

  // Project name cache keyed by project id, refreshed on mount and on project changes.
  const projectNamesRef = useRef<Map<number, string>>(new Map());
  useEffect(() => {
    const loadProjects = async () => {
      const res = await API.projects.getAll();
      if (res.success && res.data) {
        projectNamesRef.current = new Map(
          // SAFETY: The named IPC/API channel contract establishes this response payload type.
          (res.data as { id: number; name: string }[]).map((p) => [p.id, p.name])
        );
      }
    };
    loadProjects();
    window.addEventListener('project-changed', loadProjects);
    return () => window.removeEventListener('project-changed', loadProjects);
  }, []);

  const requestPermission = useCallback(async (): Promise<boolean> => {
    if (!('Notification' in window)) {
      console.warn('This browser does not support notifications');
      return false;
    }

    if (Notification.permission === 'granted') {
      return true;
    }

    if (Notification.permission === 'denied') {
      return false;
    }

    const permission = await Notification.requestPermission();
    return permission === 'granted';
  }, []);

  const playNotificationSound = useCallback(() => {
    if (settingsRef.current.playSound) playBeep();
  }, []);

  // Pane Notify: main decides when a question chimes (its own Sound setting).
  useEffect(() => window.electronAPI?.notify?.onChime(playBeep), []);

  // Fires unconditionally; activity gating lives in the maybeNotify* callers.
  // A notification replaces an earlier one with the same tag: the tag is also
  // passed to Chromium, and the earlier one is closed here because not every OS
  // notification center honours it. A panel target makes the notification open
  // that tab when clicked.
  const fireNotification = useCallback((
    title: string,
    body: string,
    icon?: string,
    tag?: string,
    panelTarget?: { paneId: string; panelId: string },
  ) => {
    requestPermission().then((hasPermission) => {
      if (hasPermission) {
        const defaultIcon = notificationIconUrl();
        const notification = new Notification(title, {
          body,
          icon: icon || defaultIcon,
          badge: defaultIcon,
          tag,
          requireInteraction: false,
        });
        shownNotificationsRef.current.replace(tag, notification);
        const openPaneLink = window.electronAPI?.window?.openPaneLink;
        if (panelTarget && openPaneLink) openPanelOnClick(notification, panelTarget, openPaneLink);

        playNotificationSound();
      }
    });
  }, [playNotificationSound, requestPermission]);

  // showNotification is for the two direct callers in App.tsx
  // (unclean-shutdown and version-update), so they always work.
  const showNotification = useCallback((
    title: string,
    body: string,
    icon?: string,
    tag?: string,
  ) => {
    fireNotification(title, body, icon, tag);
  }, [fireNotification]);

  /** Resolve a panel to its session + display names, or null when unknown. */
  function findPanelContext(panelId: string) {
    const panelStoreState = usePanelStore.getState();
    let foundSessionId: string | undefined;
    let foundPanel: ToolPanel | undefined;
    for (const [sessionId, panels] of Object.entries(panelStoreState.panels)) {
      const panel = panels.find((p) => p.id === panelId);
      if (panel) {
        foundSessionId = sessionId;
        foundPanel = panel;
        break;
      }
    }
    if (!foundSessionId || !foundPanel) return null;

    const session = useSessionStore.getState().sessions.find((s) => s.id === foundSessionId);
    if (!session) return null;

    const projectName = session.projectId
      ? projectNamesRef.current.get(session.projectId) ?? ''
      : '';
    return {
      session,
      panelTarget: { paneId: session.id, panelId },
      panelName: foundPanel.title || 'Terminal',
      body: projectName ? `${session.name} · ${projectName}` : session.name,
    };
  }

  function maybeNotifyPanelIdle(panelId: string) {
    const currentSettings = settingsRef.current;
    if (!currentSettings.enabled) return;

    // Sole gate: window must be blurred. Everything else (same session, same
    // panel, different panel) is moot if the user can see Pane.
    if (windowFocusedRef.current) return;

    const panelStoreState = usePanelStore.getState();

    if (panelStoreState.agentStatus[panelId] !== 'idle') return;

    const context = findPanelContext(panelId);
    if (!context) return;

    void isDesktopAlertHandedOff(window.electronAPI?.notifications?.isHandedOff).then((handedOff) => {
      if (handedOff) return;
      fireNotification(`${context.panelName} finished`, context.body, undefined, panelNotificationTag(panelId), context.panelTarget);
    });
  }

  // An approval for the same prompt sends the one notification, from main. It can arrive just after
  // the tab reads blocked, so wait for it before deciding nobody else tells the person.
  function maybeNotifyPanelBlocked(panelId: string) {
    window.setTimeout(() => {
      if (usePanelStore.getState().agentStatus[panelId] === 'blocked' && !hasPromptApproval(panelId)) notifyPanelBlocked(panelId);
    }, PROMPT_APPROVAL_WAIT_MS);
  }

  /** A waiting approval asks what this tab is blocked on: its Claude prompt, or any question of a chat tab. */
  function hasPromptApproval(panelId: string): boolean {
    const isChat = Object.values(usePanelStore.getState().panels).some((panels) => panels.some((panel) => panel.id === panelId && panel.type === 'chat'));
    return useNotifyStore.getState().snapshot?.items.some((item) => countsAsWaiting(item) && item.source.panelId === panelId
      && (isChat || item.originKind === 'claude-prompt')) ?? false;
  }

  function notifyPanelBlocked(panelId: string) {
    const currentSettings = settingsRef.current;
    if (!currentSettings.enabled) return;
    if (windowFocusedRef.current) return;

    const context = findPanelContext(panelId);
    if (!context) return;

    void isDesktopAlertHandedOff(window.electronAPI?.notifications?.isHandedOff).then((handedOff) => {
      if (handedOff) return;
      fireNotification(`${context.panelName} needs your input`, context.body, undefined, panelNotificationTag(panelId), context.panelTarget);
    });
  }

  // Subscribe to panelStore.agentStatus (the unified per-panel agent state) and
  // notify on its transitions: -> blocked fires ("needs your
  // input") unless an approval announces it. "Finished" fires on lastFinish, which only an agent
  // seen working sets.
  // Uses the unary subscribe form since panelStore does
  // not use the subscribeWithSelector middleware.
  useEffect(() => {
    // Seed from current store state so panels already tracked at mount time
    // (e.g. restored terminals, agents still running during app startup) are
    // detected on their next transition — and an agent already sitting blocked
    // when the app opens doesn't re-ping.
    prevAgentStatusRef.current = { ...usePanelStore.getState().agentStatus };
    const unsubscribe = usePanelStore.subscribe((state, previousState) => {
      if (state.agentStatusSnapshotVersion !== previousState.agentStatusSnapshotVersion) {
        prevAgentStatusRef.current = { ...state.agentStatus };
        return;
      }
      if (state.lastFinish && state.lastFinish !== previousState.lastFinish) maybeNotifyPanelIdle(state.lastFinish.panelId);
      if (state.agentStatus === previousState.agentStatus) return;
      const agentStatus = state.agentStatus;
      const prev = prevAgentStatusRef.current;
      for (const [panelId, status] of Object.entries(agentStatus)) {
        const prevStatus = prev[panelId];
        if (prevStatus === status) continue;
        if (status === 'blocked') {
          maybeNotifyPanelBlocked(panelId);
        }
      }
      prevAgentStatusRef.current = { ...agentStatus };
    });
    return unsubscribe;
    // oxlint-disable-next-line react/exhaustive-deps -- subscription must be created once; the notify helpers read live state via refs
  }, []);

  useEffect(() => {
    void requestPermission();
  }, [requestPermission]);

  return {
    settings,
    requestPermission,
    showNotification,
  };
}
