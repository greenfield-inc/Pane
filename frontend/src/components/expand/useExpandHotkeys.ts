import { useEffect } from 'react';
import { useHotkey } from '../../hooks/useHotkey';
import { usePanelStore } from '../../stores/panelStore';
import { useSessionStore } from '../../stores/sessionStore';
import { browserExpandId, collapseExpandedTab, toggleExpandedTab, useExpandedTabStore } from '../../stores/expandedTabStore';
import { inLayout } from '../approvals/cardWebPages';
import { isTypingTarget } from '../../utils/typingTarget';
import { useNavigationStore } from '../../stores/navigationStore';
import { hitTest, isFindRootShown, innermostFirst } from '../find/findRouter';
import { coveredByMaximize, expandTargets, resolveExpandTarget } from './expandTargets';

let lastInteractedId: string | null = null;

function shownTargets() {
  // One a maximized region covers isn't offered (K-3).
  return innermostFirst(Array.from(expandTargets()).filter(([, target]) => !coveredByMaximize(target)).map(([id, target]) => ({ id, root: target.root() })))
    .filter((entry): entry is { id: string; root: Element } => entry.root !== null && isFindRootShown(entry.root, hitTest));
}

function targetIdContaining(node: EventTarget | null): string | null {
  if (!(node instanceof Node)) return null;
  const placed = inLayout(node);
  for (const [id, target] of expandTargets()) {
    if (target.root()?.contains(placed)) return id;
  }
  return null;
}

/** The tab the shortcut expands: the one with focus, else the one last used, else the focused split's tab. */
function resolveFocusedExpandTarget(): string | null {
  const activeElement = document.activeElement;
  const active = activeElement && activeElement !== document.body && activeElement !== document.documentElement ? inLayout(activeElement) : null;
  const sessionId = useSessionStore.getState().activeSessionId;
  const activePanelId = sessionId ? usePanelStore.getState().activePanels[sessionId] : undefined;
  return resolveExpandTarget<Node>({
    active,
    shown: shownTargets(),
    lastInteractedId,
    fallbackId: activePanelId ? browserExpandId(activePanelId) : null,
  });
}

const shown = (element: Element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });

/**
 * An open menu, popover or modal keeps its own Esc, and so does a dialog that holds focus. A list
 * box counts only when something opened it
 * (a control with aria-haspopup says it is expanded, or it sits in a popover): the Diff file list and
 * an approval's choices are list boxes that are always there.
 */
function popupLayerOpen(root: ParentNode = document): boolean {
  if ([...root.querySelectorAll('[aria-modal="true"], [role="menu"], [data-radix-popper-content-wrapper]')].some(shown)) return true;
  // A non-modal Pane dialog (a popover editor, the streamed page's question) keeps Esc while it has focus (G-5).
  const focused = document.activeElement;
  if (focused && [...root.querySelectorAll('[role="dialog"]')].some((dialog) => shown(dialog) && dialog.contains(focused))) return true;
  const opened = [...root.querySelectorAll('[aria-haspopup][aria-expanded="true"]')].some(shown);
  return opened && [...root.querySelectorAll('[role="listbox"]')].some(shown);
}

/**
 * A region maximized with its own state (the Session sidebar) spreads over the main content: an
 * expanded tab collapses, as useExpandHotkeys does for the navigation store's maximize (K-1).
 */
export function useCollapseWhenMaximized(maximized: boolean): void {
  useEffect(() => { if (maximized) collapseExpandedTab(); }, [maximized]);
}

/**
 * Expand or Collapse Tab (⌘⇧↩, T-161), and Esc to collapse. Mount once, at the app root.
 * While a tab is expanded, Esc in Pane's own controls collapses it unless a menu or dialog is
 * open or a text field has focus; Esc inside its page is handled by useGuestEscape.
 */
export function useExpandHotkeys(): void {
  // A sidebar or right panel maximized (⌘K ⌘M or its button) spreads over the main content: the
  // expanded tab collapses, as when it leaves view, so the maximized region is on top (K-1).
  useEffect(() => useNavigationStore.subscribe((state, previous) => {
    if (state.maximizedRegion !== null && state.maximizedRegion !== previous.maximizedRegion) collapseExpandedTab();
  }), []);
  useEffect(() => {
    const remember = (event: Event) => {
      const id = targetIdContaining(event.target);
      if (id) lastInteractedId = id;
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (useExpandedTabStore.getState().expandedId === null) return;
      if (isTypingTarget(event.target) || popupLayerOpen()) return;
      // Captured first, so Esc never also closes the approval column or Session view underneath.
      event.preventDefault();
      event.stopPropagation();
      collapseExpandedTab();
    };
    window.addEventListener('pointerdown', remember, true);
    window.addEventListener('focusin', remember, true);
    window.addEventListener('keydown', onEscape, true);
    return () => {
      window.removeEventListener('pointerdown', remember, true);
      window.removeEventListener('focusin', remember, true);
      window.removeEventListener('keydown', onEscape, true);
    };
  }, []);

  useHotkey({
    id: 'toggle-expand-tab',
    label: 'Expand or Collapse Tab',
    category: 'view',
    enabled: () => useExpandedTabStore.getState().expandedId !== null || resolveFocusedExpandTarget() !== null,
    action: () => {
      const expanded = useExpandedTabStore.getState().expandedId;
      if (expanded !== null) {
        collapseExpandedTab();
        return;
      }
      const id = resolveFocusedExpandTarget();
      if (id) void toggleExpandedTab(id);
    },
  });
}
