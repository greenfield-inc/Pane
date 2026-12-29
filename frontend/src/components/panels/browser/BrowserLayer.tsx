import { Suspense, lazy, memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import type { BrowserPanelState, ToolPanel } from '../../../../../shared/types/panels';
import { useCardTabStore } from '../../../stores/cardTabStore';
import { useHotkeyStore } from '../../../stores/hotkeyStore';
import { usePanelStore } from '../../../stores/panelStore';
import { panelApi } from '../../../services/panelApi';
import { PanelErrorBoundary } from '../PanelErrorBoundary';
import { useMainAreaHost } from '../../createNew/mainAreaHostStore';
import { drawnFromHost, mountsThisComputersTabs, reportShownTabs, type WatchedTab } from './browserWatch';
import { StreamedBrowserPanel } from './stream/StreamedBrowserPanel';
import { useRemoteRuntimeState } from '../../../hooks/useRemoteRuntimeState';
import { browserExpandId, collapseExpandedTab, useExpandedTabStore } from '../../../stores/expandedTabStore';
import { EXPANDED_Z_INDEX, expandedArea, watchExpandedArea } from '../../expand/expandTargets';
import { inertBackground } from '../../expand/expandDom';

const BrowserPanel = lazy(() => import('./BrowserPanel'));

/** Main's event with the tabs whose pages stay alive (main/src/services/browser/browserHost.ts). */
const HELD_EVENT = 'browser-panel:held';
/** Main's event while a call runs on a tab: its hidden page paints, transparent, so captures are current. */
const BUSY_EVENT = 'browser-panel:busy';

/**
 * Where browser tabs' pages live (P4, D-126). A <webview> reloads its page whenever it moves in the
 * DOM or unmounts, so every browser tab's page renders here, in one layer that stays mounted across
 * tab and Pane switches. A tab's slot in its Pane only says where it is; the layer draws the page
 * over the slot when the tab is in view and hides it with CSS otherwise. A page mounts only while
 * its tab is in view or main holds it (an agent acted on it in the last 15 minutes, or a screen
 * showed it in the last 30), so tabs nobody uses cost nothing when hidden.
 */
interface Slot { panel: ToolPanel; element: HTMLElement; active: boolean }

const slots = new Map<string, Slot>();
const lastRects = new Map<string, { left: number; top: number; width: number; height: number }>();
/** The last panel seen for each page, so a held page stays mounted while its Pane's tabs reload. */
const lastPanels = new Map<string, ToolPanel>();
/** Held tabs whose Pane's tabs this window asked main for, so it asks once. */
const requested = new Map<string, 'pending' | 'deleted' | 'loaded'>();
/** `hosted`: main loaded the tab's page itself, in a hidden window; this window draws it as a stream. */
interface HeldTab { panelId: string; sessionId?: string; painting?: boolean; hosted?: boolean }
let held: readonly HeldTab[] = [];
/** The window tells main whether it mounts this computer's held tabs: only while it shows this computer. */
const MOUNTS_CHANNEL = 'browser-panel:mounts-tabs';
const busy = new Map<string, number>();
/** The expanded tab's id once its page was drawn over its view's main content (T-161). */
let drawnExpanded: string | null = null;
/** The layout made inert under the expanded page, and how to give it back. */
let inertUnder: { id: string; undo: () => void } | null = null;

function setInertUnder(id: string | null): void {
  if (inertUnder?.id === id) return;
  inertUnder?.undo();
  inertUnder = null;
  if (!id) return;
  const panelId = id.slice('browser:'.length);
  const page = document.querySelector(`[data-browser-page="${CSS.escape(panelId)}"]`);
  const slot = slots.get(panelId)?.element;
  if (page && slot) inertUnder = { id, undo: inertBackground(page, slot) };
}
/** A page in an approval card: over the card, which can lie over a split at z-30 (SplitApprovalOverlay). */
export const CARD_PAGE_Z_INDEX = 31;
/** The tab this render draws expanded, if any. */
interface DrawnExpanded { expanded: string | null }
/** How long an expanded tab may take to come into view (its tab is selected first) before it collapses. */
const EXPAND_SHOW_GRACE_MS = 1000;
let version = 0;
const listeners = new Set<() => void>();

function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A browser tab's place in its Pane. The layer draws its page there. */
export function BrowserSlot({ panel, isActive }: { panel: ToolPanel; isActive: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    slots.set(panel.id, { panel, element, active: isActive });
    changed();
    const observer = new ResizeObserver(changed);
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (slots.get(panel.id)?.element === element) slots.delete(panel.id);
      changed();
    };
  }, [panel, isActive]);
  return <div ref={ref} className="h-full w-full" data-browser-slot={panel.id} />;
}

/** The pages of browser tabs in view or held, each over its tab's slot or hidden. */
export const BrowserLayer = memo(function BrowserLayer() {
  const layerVersion = useSyncExternalStore(subscribe, () => version);
  const panelsBySession = usePanelStore(state => state.panels);
  const inCards = useCardTabStore(state => state.cards);
  const [, relayout] = useState(0);
  // On a desktop showing another computer's Pane, tabs stream from that computer (S3).
  const runtime = useRemoteRuntimeState();
  const remote = runtime.connectionState.mode === 'remote';
  const mountsTabs = mountsThisComputersTabs(runtime.connectionKnown, runtime.connectionState.mode);
  useEffect(() => {
    if (mountsTabs === undefined) return;
    void window.electronAPI?.invoke(MOUNTS_CHANNEL, mountsTabs)?.catch(() => undefined);
  }, [mountsTabs]);
  // An expanded tab's page is drawn over its view's main content instead of its slot (T-161). Only its rect and
  // stacking change: the page element stays where it is, so its webview never reloads.
  const expandedId = useExpandedTabStore(state => state.expandedId);
  // A page over the main area (New, a Session Group, a trigger) hides the browser pages under it. Stacking can't:
  // while the workspace is dimmed its opacity holds the covering page below this layer.
  const mainArea = useMainAreaHost(state => state.host)?.parentElement;
  const covered = useHotkeyStore(state => state.workspaceCovers > 0);
  const drawnNow: DrawnExpanded = { expanded: null };

  useEffect(() => {
    const onHeld = (event: Event) => {
      // SAFETY: preload dispatches this event with main's { tabs } payload.
      held = (event as CustomEvent<{ tabs: HeldTab[] }>).detail.tabs;
      changed();
    };
    window.addEventListener(HELD_EVENT, onHeld);
    const onBusy = (event: Event) => {
      // SAFETY: preload dispatches this event with main's { panelId, busy } payload.
      const detail = (event as CustomEvent<{ panelId: string; busy: boolean }>).detail;
      const count = (busy.get(detail.panelId) ?? 0) + (detail.busy ? 1 : -1);
      if (count > 0) busy.set(detail.panelId, count);
      else busy.delete(detail.panelId);
      changed();
    };
    window.addEventListener(BUSY_EVENT, onBusy);
    // A page stays here while its Pane is out of view, and its tab's state keeps changing (the size
    // another screen gives it, its URL, who drives): take every browser tab's update, not only the
    // shown Pane's, or its view keeps a stale size and frames streamed from it come out cut off.
    const stopUpdates = window.electronAPI?.events?.onPanelUpdated(panel => {
      if (panel.type !== 'browser') return;
      usePanelStore.getState().updatePanelState(panel);
      if (lastPanels.has(panel.id)) lastPanels.set(panel.id, panel);
      changed();
    });
    const stopDeletes = window.electronAPI?.events?.onPanelDeleted?.(({ panelId }) => {
      if (requested.get(panelId) === 'pending') requested.set(panelId, 'deleted');
    });
    const onResize = () => relayout(count => count + 1);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener(HELD_EVENT, onHeld);
      window.removeEventListener(BUSY_EVENT, onBusy);
      stopUpdates?.();
      stopDeletes?.();
      window.removeEventListener('resize', onResize);
    };
  }, []);

  // A held tab this window doesn't have yet (its Pane's tabs never loaded, or the agent just opened
  // it in a Pane out of view): load that Pane's tabs once.
  useEffect(() => {
    for (const { panelId, sessionId } of held) {
      if (!sessionId || requested.has(panelId)) continue;
      if (panelsBySession[sessionId]?.some(panel => panel.id === panelId)) continue;
      requested.set(panelId, 'pending');
      void panelApi.loadPanelsForSession(sessionId).then(panels => {
        if (!held.some(tab => tab.panelId === panelId && tab.sessionId === sessionId)) {
          requested.delete(panelId);
          return;
        }
        const deleted = requested.get(panelId) === 'deleted';
        requested.set(panelId, 'loaded');
        // Only fill the missing tab. Other tabs and even this tab may have changed during the read.
        const tab = panels.find(panel => panel.id === panelId && panel.sessionId === sessionId && panel.type === 'browser');
        if (tab && !deleted) usePanelStore.getState().addPanel(tab);
      }).catch(() => requested.delete(panelId));
    }
  }, [panelsBySession, layerVersion]);

  const byId = new Map<string, ToolPanel>();
  for (const panels of Object.values(panelsBySession)) for (const panel of panels) if (panel.type === 'browser') byId.set(panel.id, panel);
  const ids = new Set([...slots.keys(), ...held.map(tab => tab.panelId)]);
  for (const id of lastPanels.keys()) if (!ids.has(id)) lastPanels.delete(id);
  for (const id of lastRects.keys()) if (!ids.has(id)) lastRects.delete(id);
  for (const [id, state] of requested) if (state === 'loaded' && !ids.has(id)) requested.delete(id);
  // Another device streams these, so their pages keep drawing while hidden here.
  const streamed = new Set(held.filter(tab => tab.painting).map(tab => tab.panelId));
  // Main hosts these pages itself; a webview here would be a second page for the same tab.
  const hosted = new Set(held.filter(tab => tab.hosted).map(tab => tab.panelId));
  const shown = new Map<string, WatchedTab>();
  // Main hears which tabs this window shows, so their pages outlive a switch away.
  useEffect(() => reportShownTabs(shown));
  // Drawn expanded, a page follows its view's main content as sidebars are dragged, collapsed or shown.
  const drawnSlot = expandedId?.startsWith('browser:') ? slots.get(expandedId.slice('browser:'.length))?.element : undefined;
  useEffect(() => (drawnSlot ? watchExpandedArea(drawnSlot, () => relayout(count => count + 1)) : undefined), [drawnSlot]);
  // An expanded tab that leaves view (another Pane or tab shown, the tab closed) collapses, so it
  // comes back in place next time. One expanded before it came into view gets a moment to show.
  useEffect(() => {
    // While a page is drawn expanded, the layout under it is out of reach (Tab, screen readers).
    setInertUnder(drawnNow.expanded);
    if (!expandedId?.startsWith('browser:')) {
      drawnExpanded = null;
      return;
    }
    if (drawnNow.expanded === expandedId) {
      drawnExpanded = expandedId;
      return;
    }
    if (drawnExpanded === expandedId) {
      drawnExpanded = null;
      collapseExpandedTab();
      return;
    }
    const timer = setTimeout(() => {
      if (drawnExpanded !== expandedId && useExpandedTabStore.getState().expandedId === expandedId) collapseExpandedTab();
    }, EXPAND_SHOW_GRACE_MS);
    return () => clearTimeout(timer);
  });

  return (
    <>
      {/* A fixed order: React never moves a page's element, which would reload its webview. */}
      {[...ids].sort().map(id => {
        const slot = slots.get(id);
        const panel = byId.get(id) ?? slot?.panel ?? lastPanels.get(id);
        if (!panel) return null;
        lastPanels.set(id, panel);
        // A slot inside something hidden (Settings over the Pane) is not on screen, whatever its tab says.
        const measured = slot?.active && !(covered && mainArea?.contains(slot.element)) && slot.element.isConnected && slot.element.checkVisibility() ? slot.element.getBoundingClientRect() : undefined;
        const visible = measured !== undefined && measured.width > 0 && measured.height > 0;
        const slotRect = visible ? { left: measured.left, top: measured.top, width: measured.width, height: measured.height } : lastRects.get(id) ?? { left: 0, top: 0, width: 1280, height: 800 };
        lastRects.set(id, slotRect);
        const expanded = visible && expandedId === browserExpandId(id);
        if (expanded) drawnNow.expanded = expandedId;
        const rect = expanded && slot ? expandedArea(slot.element) : slotRect;
        // A desktop showing another computer's Pane reports from the stream itself (StreamedBrowserPanel).
        // A tab this computer's own agents hold is this computer's page, even while it shows another computer.
        // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
        const signInPopup = (panel.state.customState as BrowserPanelState | undefined)?.signInPopup === true;
        // A sign-in popup's page lives only in a hidden window on its host, this computer included: every screen streams it.
        const hostedHere = hosted.has(id);
        const heldHere = held.some(tab => tab.panelId === id);
        // The initial connection mode is a placeholder. Mounting a copy now can load a
        // sign-in link in this computer's browser before we learn which host owns it.
        if (!runtime.connectionKnown && !heldHere) {
          if (!visible || !runtime.connectionReadFailed) return null;
          return (
            <div key={id} role="status" style={rect} className="fixed z-[1] bg-bg-primary p-3 text-sm text-text-secondary">
              Pane couldn't tell which computer owns this tab. Reconnect to open it.
            </div>
          );
        }
        const fromHost = drawnFromHost({ signInPopup, hosted: hostedHere, remote, held: heldHere });
        if (visible && !fromHost) shown.set(id, { width: rect.width, height: rect.height });
        // A hidden page is not drawn, and Chromium throttles it. While a call runs on it, or another
        // device streams it, it is drawn fully transparent under the tab in view, so its frames are current.
        const painting = visible || busy.has(id) || streamed.has(id);
        const style: CSSProperties = {
          position: 'fixed',
          ...rect,
          // Above the panel area it covers, below every popover, dropdown and dialog.
          zIndex: expanded ? EXPANDED_Z_INDEX : !visible ? 0 : inCards[id]?.length ? CARD_PAGE_Z_INDEX : 1,
          visibility: painting ? 'visible' : 'hidden',
          opacity: visible ? 1 : 0,
          pointerEvents: visible ? 'auto' : 'none',
        };
        return (
          <div key={id} style={style} aria-hidden={!visible} inert={!visible ? true : undefined} data-browser-page={id} data-browser-page-visible={visible} data-expanded={expanded || undefined}
            role={expanded ? 'region' : undefined} aria-label={expanded ? `${panel.title}, expanded` : undefined}>
            <PanelErrorBoundary panelId={panel.id}>
              <Suspense fallback={null}>
                {fromHost
                  ? <StreamedBrowserPanel
                      panel={panel}
                      isActive={visible}
                      hostOnly={hostedHere}
                      hostName={runtime.connectionState.activeProfileLabel ?? 'the host'}
                      ownCopy={onViewLive => <BrowserPanel panel={panel} isActive={visible} onViewLive={onViewLive} />}
                    />
                  : <BrowserPanel panel={panel} isActive={visible} />}
              </Suspense>
            </PanelErrorBoundary>
          </div>
        );
      })}
    </>
  );
});
