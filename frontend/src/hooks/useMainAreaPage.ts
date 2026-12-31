import { useEffect, useLayoutEffect, useRef } from 'react';
import { leaveApprovalsFor } from '../components/approvals/approvalsNavigation';
import { useMainAreaHost } from '../components/createNew/mainAreaHostStore';
import { coverWorkspace, workspaceCovered } from '../stores/hotkeyStore';
import { useNavigationStore } from '../stores/navigationStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { useSessionStore } from '../stores/sessionStore';
import { notePageOpened, personPlace } from '../utils/personPlace';

/** Sidebar rows (by `data-sidebar-key`) that open something in the main area, so leave the page. */
const SIDEBAR_DESTINATION = /^(session-|pane-|main-|machine-session-|machine-pane-|profile:|(profiles|todos|approvals|mission-control)$)/;

export function isSidebarDestination(event: MouseEvent): boolean {
  const row = event.target instanceof Element ? event.target.closest('[data-focus-region="sidebar"] :is([data-sidebar-key], [data-sidebar-destination])') : null;
  return !!row && (row.hasAttribute('data-sidebar-destination') || SIDEBAR_DESTINATION.test(row.getAttribute('data-sidebar-key') ?? ''));
}

/**
 * Where a page drawn over the main area (New Session, a Session Group) goes; null until it is there.
 * The views underneath stay mounted and covered while the page is.
 */
export function useCoveredMainArea(): HTMLElement | null {
  const host = useMainAreaHost(state => state.host);
  // What the page covers can't take focus or clicks meanwhile: a chat that loads underneath would
  // otherwise take focus from To, as the dialog's focus trap used to prevent. Each covered view is
  // also its own stacking context, so nothing in it (a Session's approval column is z-30) paints over
  // the page (QA #1809, build 17). A view that mounts underneath later (leaving Approvals swaps the
  // main view) is covered too.
  useEffect(() => {
    const parent = host?.parentElement;
    if (!host || !parent) return;
    const covered = new Map<HTMLElement, string>();
    const cover = () => {
      for (const element of parent.children) {
        if (element === host || !(element instanceof HTMLElement) || element.hasAttribute('inert')) continue;
        covered.set(element, element.style.isolation);
        element.setAttribute('inert', '');
        element.style.isolation = 'isolate';
      }
    };
    cover();
    const observer = new MutationObserver(cover);
    observer.observe(parent, { childList: true });
    return () => {
      observer.disconnect();
      covered.forEach((isolation, element) => {
        element.removeAttribute('inert');
        element.style.isolation = isolation;
      });
    };
  }, [host]);
  // Inert stops clicks, not shortcuts: the covered Pane's tab and terminal commands wait too (#1809 F-7).
  // BrowserLayer also hides the covered browser pages, before the page first paints.
  useLayoutEffect(() => coverWorkspace(), []);
  return host;
}

interface LeaveMainAreaPage {
  onClose: () => void;
  /** A connection notice replaces the view in place and keeps the current destination. */
  connectionNotice?: 'running' | 'failed';
  /** A menu or a field on the page takes Esc for now. */
  escapeBlocked?: boolean;
  onApprovalsLeft?: () => void;
}

/**
 * Closes a page over the main area when you go anywhere else, or on Esc from the sidebar. What the
 * app moves underneath by itself (see `personPlace`) leaves it, and its draft, as they are.
 */
export function useLeaveMainAreaPage(options: LeaveMainAreaPage): void {
  // Callers hand new functions each render; the listeners below keep the latest.
  const latest = useRef(options);
  useEffect(() => { latest.current = options; });

  // The page covers whatever the main area showed; going anywhere else from the sidebar leaves it.
  useEffect(() => {
    // A switch restores its own selection as it lands. Only explicit clicks and Esc cancel it.
    if (options.connectionNotice === 'running') return;
    if (!options.connectionNotice) notePageOpened();
    let opened = personPlace();
    // A page leaves Approvals, as going anywhere else does, rather than opening beside its queue (T-63
    // build 17, item 1). The page stays while the view and Pane Approvals was opened from come back.
    let leavingApprovals = !options.connectionNotice && useNavigationStore.getState().activeView === 'notify';
    let live = true;
    if (leavingApprovals) {
      void leaveApprovalsFor({ restorePlace: false }).catch(() => undefined).finally(() => {
        leavingApprovals = false;
        if (!live) return;
        opened = personPlace();
        latest.current.onApprovalsLeft?.();
      });
    }
    const leaveOnMove = () => {
      if (leavingApprovals) { opened = personPlace(); return; }
      const next = personPlace();
      if (next === opened) return;
      // A page that asks before it closes may stay: it is asked once for each move.
      opened = next;
      latest.current.onClose();
    };
    const unsubscribe = [useNavigationStore.subscribe(leaveOnMove), useSessionStore.subscribe(leaveOnMove), useOrchestrationSessionStore.subscribe(leaveOnMove)];
    return () => {
      live = false;
      unsubscribe.forEach(stop => stop());
    };
  }, [options.connectionNotice]);
  // A sidebar row for what's already shown changes nothing above, so its click leaves the page too
  // (QA #1809: the selected Session's own row). Rows that only expand, and New and Search, don't.
  // Home and the compact rail's destinations carry data-sidebar-destination (#1809 F-4).
  useEffect(() => {
    const leaveOnRow = (event: MouseEvent) => {
      if (isSidebarDestination(event)) latest.current.onClose();
    };
    // Close the previous notice before the clicked row can replace it with its own.
    const capture = Boolean(options.connectionNotice);
    document.addEventListener('click', leaveOnRow, capture);
    return () => document.removeEventListener('click', leaveOnRow, capture);
  }, [options.connectionNotice]);
  // Esc with focus in the sidebar (or nowhere) leaves the page too, unless a field, menu or dialog
  // takes it. It's read before the sidebar's own Esc, which would move focus into the covered main
  // area; the page's own Esc is handled on the page (#1809 F-5).
  useEffect(() => {
    const leaveOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || latest.current.escapeBlocked) return;
      const target = event.target instanceof Element ? event.target : null;
      if (latest.current.connectionNotice && workspaceCovered()) return;
      const inNotice = latest.current.connectionNotice && target?.closest('[data-focus-region="main"]');
      if (target && target !== document.body && !inNotice && !target.closest('[data-focus-region="sidebar"]')) return;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.onClose();
    };
    window.addEventListener('keydown', leaveOnEscape, true);
    return () => window.removeEventListener('keydown', leaveOnEscape, true);
  }, []);
}
