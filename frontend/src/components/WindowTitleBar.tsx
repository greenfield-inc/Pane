import { useCallback, useEffect, useLayoutEffect, useState, type CSSProperties } from 'react';
import { isArchivedOrchestrationSession, useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { sessionAccount, useAccountsRefresh, useAccountsStore } from '../stores/accountsStore';
import { ACCOUNT_VENDORS } from '../../../shared/types/agentAccounts';
import { SessionAccountChips } from './SessionAccountMenu';
import { useNavigationStore } from '../stores/navigationStore';
import { useSessionStore } from '../stores/sessionStore';
import { useTitleBarSlotStore } from '../stores/titleBarSlotStore';
import { isAllMachinesOn, useAllMachinesStore } from '../stores/allMachinesStore';
import type { Project } from '../types/project';
import { APP_WINDOW_TITLE, formatPaneTitle, formatSessionPaneTitle, resolvePaneStatusPills, resolvePaneTitle } from '../utils/paneTitle';
import { isMac } from '../utils/platformUtils';
import { SIDEBAR_RAIL_WIDTH } from '../utils/sidebarDock';
import { isWindowControlsOverlayEnabled } from '../utils/titleBarOverlay';
import { useApprovalsBackStore } from './approvals/approvalsNavigation';
import { Kbd } from './ui/Kbd';
import { useNotifyStore } from '../stores/notifyStore';
import { shortcutLabel } from './notify/notifyFormat';
import { Badge } from './ui/Badge';
import { RenameDialog } from './CompactSessionMenu';
import { isProfilesEnabled, useConfigStore } from '../stores/configStore';
import { LEGACY_ORCHESTRATION_SESSION_ID } from '../../../shared/types/orchestrationSession';

const GUTTER = 8;
// SAFETY: Electron supports WebkitAppRegion although React's CSSProperties omits it.
// No bottom line (the window base, index.css); where High contrast draws one it is an
// inset shadow, so it takes no pixel from the 38px row and controls stay on whole pixels.
const TITLE_BAR_STYLE = {
  height: 38,
  WebkitAppRegion: 'drag',
} as CSSProperties;
// Traffic lights sit at x=10 with ~70px of width (see `trafficLightPosition` in
// main/src/index.ts); equal padding on both sides clears them and keeps the
// title centered on the window.
const MAC_INSET = 88;
const MAC_INSET_STYLE: CSSProperties = { paddingLeft: MAC_INSET, paddingRight: MAC_INSET };
// Windows and Linux report the page's share of the strip through the Window
// Controls Overlay env() values; the far side is whatever they do not cover.
const OVERLAY_INSET_STYLE: CSSProperties = {
  paddingLeft: `calc(env(titlebar-area-x, 0px) + ${GUTTER}px)`,
  paddingRight: `max(${GUTTER}px, calc(100% - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100%) + ${GUTTER}px))`,
};
const MAC_CONTROLS_LEFT: CSSProperties = { left: 80 + GUTTER };
const OVERLAY_CONTROLS_LEFT: CSSProperties = { left: `calc(env(titlebar-area-x, 0px) + ${GUTTER}px)` };
const MAC_CONTROLS_RIGHT: CSSProperties = { right: GUTTER };
const OVERLAY_CONTROLS_RIGHT: CSSProperties = {
  right: `calc(100% - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100%) + ${GUTTER}px)`,
};
// SAFETY: Electron supports WebkitAppRegion although React's CSSProperties omits it.
const NO_DRAG = { WebkitAppRegion: 'no-drag' } as CSSProperties;
// An rtl line box overflows at its left edge, so the ellipsis lands on the head
// and the end of a long pane name ("… (TM-622)") survives. The inner ltr embed
// keeps the name itself a single left-to-right run — without it, trailing
// punctuation is reordered to the clipped end and lost.
const HEAD_ELLIPSIS_STYLE: CSSProperties = { direction: 'rtl' };
const LTR_RUN_STYLE: CSSProperties = { direction: 'ltr', unicodeBidi: 'embed' };

/**
 * Which of `keys` appeared just now, as opposed to being here all along.
 *
 * The distinction is the whole point of animating these at all. A pill that
 * arrives while you are watching the pane — the PR opened, the branch became
 * mergeable — is a state change, and motion is how a state change stops being a
 * thing you have to notice. A pill that is simply present because you switched
 * to a pane that already had one is not news, and animating it would put motion
 * on pane switching, which is the one thing this must not do.
 *
 * Keyed by `scope` (the pane): when that changes, everything counts as
 * pre-existing.
 */
function useArrivedKeys(scope: string | null, keys: string[]): Set<string> {
  const signature = keys.join('\u0000');
  const [seen, setSeen] = useState({ scope, signature, arrived: new Set<string>() });

  if (seen.scope !== scope || seen.signature !== signature) {
    // Render-phase update: React re-renders immediately with the value below,
    // so the commit that first paints a new pill already carries its class.
    setSeen({
      scope,
      signature,
      arrived: seen.scope === scope
        ? new Set(keys.filter(key => !seen.signature.split('\u0000').includes(key)))
        : new Set(),
    });
  }

  return seen.scope === scope && seen.signature === signature ? seen.arrived : new Set();
}

/**
 * How far the name must stay from each edge of the bar to clear the controls:
 * the sidebar controls on the left, and on the right the global ones plus the
 * pills that hang off the end of the name. A long name then truncates beside
 * them instead of running under them. Null until the slots are laid out.
 */
function useControlsClearance(bar: HTMLElement | null, leading: HTMLElement | null, trailing: HTMLElement | null, pills: HTMLElement | null): { left: number; right: number } | null {
  const [clearance, setClearance] = useState<{ left: number; right: number } | null>(null);
  useLayoutEffect(() => {
    if (!bar || !leading || !trailing) return;
    const measure = () => {
      const barBox = bar.getBoundingClientRect();
      const left = Math.ceil(leading.getBoundingClientRect().right - barBox.left) + GUTTER;
      const right = Math.ceil(barBox.right - trailing.getBoundingClientRect().left + (pills?.getBoundingClientRect().width ?? 0)) + GUTTER;
      setClearance(current => current?.left === left && current.right === right ? current : { left, right });
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [bar, leading, trailing, pills]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [bar, leading, trailing, pills]);
  return clearance;
}

interface WindowTitleBarProps {
  projects: Project[];
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  controlsSlotRef?: (element: HTMLDivElement | null) => void;
}

/**
 * The window's title bar: its own row above the sidebar and every tab strip,
 * the way VS Code lays out its window. It carries the window drag region, the
 * sidebar controls on the left, global controls (Run, inspector, Session
 * settings) on the right, and the name of the pane or Session you are looking
 * at in the middle. Tabs never share this row, so every tab strip — including
 * each group's strip in a split — starts at the same height below it.
 *
 * It renders wherever the app owns the title bar: macOS via `hiddenInset`, and
 * Windows and Linux via the Window Controls Overlay. A Linux desktop that failed
 * the overlay gate in main keeps its native frame and gets no strip — there it
 * is `document.title`, which this also owns, that carries the pane name. That is
 * true on every platform for the taskbar and task switcher.
 */
export function WindowTitleBar({ projects, sidebarWidth, sidebarCollapsed, controlsSlotRef }: WindowTitleBarProps) {
  const setTrailingSlot = useTitleBarSlotStore(state => state.setTrailingSlot);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [leadingSlot, setLeadingSlot] = useState<HTMLDivElement | null>(null);
  const [trailingSlot, setTrailingSlotElement] = useState<HTMLDivElement | null>(null);
  const leadingSlotRef = useCallback((element: HTMLDivElement | null) => { controlsSlotRef?.(element); setLeadingSlot(element); }, [controlsSlotRef]);
  const trailingSlotRef = useCallback((element: HTMLDivElement | null) => { setTrailingSlot(element); setTrailingSlotElement(element); }, [setTrailingSlot]);
  const [pillsElement, setPillsElement] = useState<HTMLDivElement | null>(null);
  const clearance = useControlsClearance(bar, leadingSlot, trailingSlot, pillsElement);
  const activeView = useNavigationStore(state => state.activeView);
  const activeSession = useSessionStore(state => {
    if (!state.activeSessionId) return undefined;
    return state.sessions.find(session => session.id === state.activeSessionId);
  });
  const activeSessionId = useSessionStore(state => state.activeSessionId);
  const orchestrationName = useOrchestrationSessionStore(state => state.sessions.find(session => session.id === state.selectedSessionId)?.name);
  // Profiles on (T-63 build 18): double-clicking the open Session's name renames it, as the sidebar's Rename does.
  const profiles = useConfigStore(state => isProfilesEnabled(state.config));
  const selectedSessionId = useOrchestrationSessionStore(state => state.selectedSessionId);
  const renamableSessionId = profiles && activeView === 'pane-chat' && orchestrationName && selectedSessionId
    && selectedSessionId !== LEGACY_ORCHESTRATION_SESSION_ID ? selectedSessionId : null;
  const [renaming, setRenaming] = useState<{ sessionId: string; name: string } | null>(null);
  // The Session this Pane belongs to, named in place of the project as a way
  // back. The selected Session is the one the Pane was opened from, if it holds it.
  const parentSession = useOrchestrationSessionStore(state => {
    if (activeView !== 'sessions' || !activeSessionId) return undefined;
    const owners = state.sessions.filter(session => (
      !isArchivedOrchestrationSession(session)
      && session.associations.some(association => association.paneId === activeSessionId)
    ));
    return owners.find(session => session.id === state.selectedSessionId) ?? owners[0];
  });
  const shownSession = useOrchestrationSessionStore(state => activeView === 'pane-chat' ? state.sessions.find(session => session.id === state.selectedSessionId) : parentSession);
  const accounts = useAccountsStore(state => state.accounts);
  useAccountsRefresh();
  const accountChips = shownSession && ACCOUNT_VENDORS.some(vendor => sessionAccount(shownSession, accounts, vendor)) ? shownSession : null;
  const setActiveSession = useSessionStore(state => state.setActiveSession);
  const navigateToPaneChat = useNavigationStore(state => state.navigateToPaneChat);
  const selectOrchestrationSession = useOrchestrationSessionStore(state => state.select);
  // The repository view ('project') names its project alone, from the first frame: its own Pane loads after.
  const viewedProjectName = useNavigationStore(state => (state.activeView === 'project' ? projects.find(project => project.id === state.activeProjectId)?.name : undefined));
  const paneTitle = activeView === 'sessions' ? resolvePaneTitle(activeSession, projects) : null;
  const title = activeView === 'project' ? (viewedProjectName ? { project: viewedProjectName, pane: '' } : null)
    : activeView === 'sessions' ? paneTitle ?? (activeSessionId ? { project: 'Pane', pane: activeSession?.name ?? activeSessionId } : null)
    : activeView === 'pane-chat' && orchestrationName ? { project: 'Session', pane: orchestrationName } : null;
  const windowTitle = formatPaneTitle(title);
  // In All machines every row comes from some machine, so the header names the one this is on.
  const allMachines = useAllMachinesStore(isAllMachinesOn);
  const activeMachineName = useAllMachinesStore(state => state.entries.find(entry => entry.active)?.name ?? null);
  const offlineNotice = useAllMachinesStore(state => state.offlineNotice);
  const offlineMachineName = useAllMachinesStore(state => state.entries.find(entry => entry.id === state.offlineNotice?.machineId)?.name ?? null);
  const machineName = offlineNotice ? offlineMachineName : allMachines && title ? activeMachineName : null;

  // Runs before the platform gate below: naming the window is the part of this
  // that a native-framed Windows or Linux window still uses.
  useEffect(() => {
    document.title = windowTitle;
    return () => { document.title = APP_WINDOW_TITLE; };
  }, [windowTitle]);

  // Status pills describe a pane's branch and PR; a Session has neither.
  const pills = activeView === 'sessions' && title ? resolvePaneStatusPills(activeSession) : [];
  const arrived = useArrivedKeys(activeSession?.id ?? null, pills.map(pill => pill.key));

  if (!isMac() && !isWindowControlsOverlayEnabled()) return null;

  const parentSessionName = parentSession?.name ?? null;
  // Under a parent Session the breadcrumb no longer starts with the project, so it trails the Pane instead.
  const parentSessionProject = parentSessionName ? paneTitle?.project ?? null : null;
  // Opens the Session the way its sidebar row does.
  const openParentSession = () => {
    if (!parentSession) return;
    void setActiveSession(null);
    navigateToPaneChat();
    // The store owns selection errors and shows them in the Session view.
    selectOrchestrationSession({ sessionId: parentSession.id }).catch(() => undefined);
  };

  const insetStyle = isMac() ? MAC_INSET_STYLE : OVERLAY_INSET_STYLE;
  // On macOS the name stays centered on the window, so both sides clear the wider of the two.
  const macInset = clearance ? Math.max(MAC_INSET, clearance.left, clearance.right) : MAC_INSET;
  const clearanceStyle: CSSProperties | null = !clearance ? null
    : isMac() ? { paddingLeft: macInset, paddingRight: macInset }
      : { paddingLeft: clearance.left, paddingRight: clearance.right };

  return (
    <div
      ref={setBar}
      className="pane-window-title-bar relative flex flex-shrink-0 items-center justify-center overflow-hidden bg-bg-chrome select-none"
      style={{ ...TITLE_BAR_STYLE, ...(clearanceStyle ?? insetStyle) }}
      data-testid="window-title-bar"
    >
      {/* On the Hybrid base the bar takes the sidebar's colour over the sidebar,
          so the sidebar runs to the top of the window, as in VS Code. On Layers
          the bar is the window base and this segment hides (index.css). */}
      <div
        aria-hidden="true"
        data-sidebar-dock=""
        className="pane-window-title-bar-sidebar pointer-events-none absolute inset-y-0 left-0"
        style={{ width: sidebarCollapsed ? SIDEBAR_RAIL_WIDTH : sidebarWidth }}
        data-testid="window-title-bar-sidebar-segment"
      />
      <div
        ref={leadingSlotRef}
        className="absolute inset-y-0 flex items-center gap-0.5"
        style={{ ...NO_DRAG, ...(isMac() ? MAC_CONTROLS_LEFT : OVERLAY_CONTROLS_LEFT) }}
        data-testid="window-title-bar-controls"
      />
      <div
        ref={trailingSlotRef}
        className="absolute inset-y-0 flex items-center gap-0.5"
        style={{ ...NO_DRAG, ...(isMac() ? MAC_CONTROLS_RIGHT : OVERLAY_CONTROLS_RIGHT) }}
        data-testid="window-title-bar-trailing-controls"
      />
      {activeView === 'notify' && !offlineNotice && <ApprovalsBackHint />}
      {offlineNotice && (
        <div className="relative flex min-w-0 items-center gap-1.5 text-xs" data-testid="window-title-bar-label">
          <span className="truncate font-medium text-text-secondary">{offlineNotice.title}</span>
          <span className="flex-shrink-0 text-text-tertiary">on {offlineMachineName}</span>
        </div>
      )}
      {title && !offlineNotice && (
        <div className="relative flex min-w-0 items-center">
          {/* A trailing project gives way first, then the name (shrink weights scale with width, so the project's must dwarf the name's); the project or parent Session (up to 16rem) shrinks only once the name can't. */}
          <div
            className="flex min-w-0 items-center gap-1.5 text-xs"
            data-testid="window-title-bar-label"
            title={parentSessionName ? formatSessionPaneTitle(parentSessionName, title.pane, parentSessionProject) : windowTitle}
          >
            {parentSessionName ? (
              <button
                type="button"
                className="min-w-0 max-w-64 truncate rounded-sm text-text-tertiary hover:text-text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
                style={NO_DRAG}
                onClick={openParentSession}
                aria-label={`Back to Session ${parentSessionName}`}
                title={`Back to Session ${parentSessionName}`}
                data-testid="window-title-bar-parent-session"
              >
                {parentSessionName}
              </button>
            ) : (
              <span className="min-w-0 max-w-64 truncate text-text-tertiary">{title.project}</span>
            )}
            {title.pane && (
              <>
                <span className="flex-shrink-0 text-text-tertiary" aria-hidden="true">{parentSessionName ? '›' : '·'}</span>
                <span
                  className="min-w-0 shrink-[9999] truncate font-medium text-text-secondary"
                  style={renamableSessionId ? { ...HEAD_ELLIPSIS_STYLE, ...NO_DRAG } : HEAD_ELLIPSIS_STYLE}
                  data-testid="window-title-bar-name"
                  {...(renamableSessionId && orchestrationName ? {
                    title: `${orchestrationName}: double-click to rename`,
                    onDoubleClick: () => setRenaming({ sessionId: renamableSessionId, name: orchestrationName }),
                  } : {})}
                >
                  <span style={LTR_RUN_STYLE}>{title.pane}</span>
                </span>
              </>
            )}
            {parentSessionProject && (
              <span
                className="min-w-0 shrink-[1000000000] truncate text-[11px] text-text-muted"
                data-testid="window-title-bar-project"
              >
                {parentSessionProject}
              </span>
            )}
            {machineName && <span className="flex-shrink-0 text-text-tertiary" data-testid="window-title-bar-machine">on {machineName}</span>}
          </div>
          {(pills.length > 0 || accountChips) && (
            // Anchored past the end of the title rather than laid out after it, so a
            // pill appearing or clearing never nudges the centered name sideways.
            <div
              ref={setPillsElement}
              className="absolute left-full top-1/2 flex -translate-y-1/2 items-center gap-1 pl-2"
              data-testid="window-title-bar-pills"
            >
              {accountChips && <SessionAccountChips session={accountChips} />}
              {pills.map(pill => (
                <Badge
                  key={pill.key}
                  variant={pill.variant}
                  size="sm"
                  className={`whitespace-nowrap px-1.5 py-0 text-[10px] leading-4${
                    arrived.has(pill.key) ? ' origin-left animate-title-pill-enter' : ''
                  }`}
                  title={pill.tooltip}
                >
                  {pill.label}
                </Badge>
              ))}
            </div>
          )}
        </div>
      )}
      {renaming && (
        <RenameDialog noun="Session" initialName={renaming.name} onClose={() => setRenaming(null)} selectOnOpen
          save={async name => { await useOrchestrationSessionStore.getState().update({ sessionId: renaming.sessionId }, { name }); }} />
      )}
    </div>
  );
}

/**
 * Approvals' title bar names where "back" goes (D-239): Esc, or the Notify
 * shortcut again (D-251).
 */
function ApprovalsBackHint() {
  const label = useApprovalsBackStore(state => state.label);
  const shortcut = useNotifyStore(state => state.snapshot?.settings.enabled ? state.snapshot.settings.shortcut : null);
  if (!label) return null;
  return (
    <div className="relative flex min-w-0 items-center gap-1.5 rounded-md border border-border-primary bg-surface-primary px-2 py-0.5 text-xs text-text-secondary" data-testid="approvals-back-hint" style={NO_DRAG}>
      <Kbd size="xs" variant="muted">esc</Kbd>
      {shortcut && <><span className="text-text-tertiary">or</span><Kbd size="xs" variant="muted">{shortcutLabel(shortcut, isMac())}</Kbd></>}
      <span className="flex-shrink-0 text-text-tertiary">back to</span>
      <span className="min-w-0 truncate font-medium text-text-primary">{label}</span>
    </div>
  );
}
