import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '../utils/cn';

/**
 * The workspace area. While a remote host is not connected it dims and turns
 * inert, so clicks and keys are visibly unavailable instead of silently dropped.
 * Children stay mounted; when it comes back, focus returns to whatever in the
 * workspace had it, unless the person has since focused something else.
 */
export function RemoteWorkspace({ dimmed, covered = false, dockOverhang = 0, children }: {
  dimmed: boolean;
  /** A maximized side region covers the main area (P4): it keeps its size but takes no focus. */
  covered?: boolean;
  /** While the sidebar docks, the area keeps its wide width and reaches this far past the window's edge (useSidebarDock). */
  dockOverhang?: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    // Turning inert blurs to <body> without a focusin, so the last workspace focus survives it.
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      lastFocusedRef.current = target && ref.current?.contains(target) ? target : null;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  useEffect(() => {
    if (dimmed) return;
    const target = lastFocusedRef.current;
    const active = document.activeElement;
    if (target?.isConnected && (!active || active === document.body)) target.focus({ preventScroll: true });
  }, [dimmed]);

  return (
    <div
      ref={ref}
      data-pane-part="main"
      data-focus-region="main"
      data-sidebar-dock="content"
      style={dockOverhang > 0 ? { marginRight: -dockOverhang } : undefined}
      inert={dimmed || covered}
      aria-busy={dimmed || undefined}
      className={cn('pane-content-platform relative flex min-h-0 min-w-0 flex-1 transition-opacity duration-normal', dimmed && 'opacity-50')}
    >
      {children}
    </div>
  );
}
