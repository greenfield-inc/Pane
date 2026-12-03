import { useLayoutEffect, useRef, useState } from 'react';
import { announceTerminalReflow } from '../utils/terminalReflow';
import {
  DOCK_EASING,
  DOCK_IN_MS,
  DOCK_OUT_MS,
  SIDEBAR_RAIL_WIDTH,
  dockTravel,
  prefersReducedMotion,
  translateXOf,
  type DockPhase,
} from '../utils/sidebarDock';

/** Marks the parts that move together while the sidebar docks: the sidebar, its title-bar segment and the content. */
const DOCK_PART_ATTRIBUTE = 'data-sidebar-dock';

export interface SidebarDock {
  phase: DockPhase;
  /** What the sidebar and its slot draw: still expanded while it closes. */
  shownCollapsed: boolean;
  /**
   * How far the content reaches past its slot while the sidebar moves, in px:
   * it keeps its wide width so a terminal in it refits once, not every frame.
   */
  contentOverhang: number;
}

/**
 * Docks the sidebar open or closed (glass plan, D4; utils/sidebarDock.ts).
 * While it moves, the sidebar slot is at its open width, the content hangs
 * past the window's edge at its wide width, and the sidebar, its title-bar
 * segment and the content slide together by transform, so no frame lays out
 * the window or puts the sidebar over content. A visible terminal refits
 * behind its loading overlay: at the start of a close, when the content widens,
 * and at the end of an open, when it narrows.
 */
export function useSidebarDock({ collapsed, width, animate }: {
  collapsed: boolean;
  width: number;
  /**
   * False skips the slide: the layout changes at once. Reduce Motion skips it
   * too. A maximized sidebar that collapses still slides, from its normal width.
   */
  animate: boolean;
}): SidebarDock {
  const [dock, setDock] = useState<{ seen: boolean; phase: DockPhase; change: number }>({ seen: collapsed, phase: 'rest', change: 0 });
  if (dock.seen !== collapsed) {
    setDock({ seen: collapsed, phase: animate && canAnimate() ? (collapsed ? 'closing' : 'opening') : 'rest', change: dock.change + 1 });
  }
  const { phase, change } = dock;

  const distance = Math.max(0, width - SIDEBAR_RAIL_WIDTH);
  const distanceRef = useRef(distance);
  useLayoutEffect(() => { distanceRef.current = distance; });
  const animationsRef = useRef<Animation[]>([]);
  const previousPhaseRef = useRef<DockPhase>('rest');

  useLayoutEffect(() => {
    if (change === 0) return;
    const previous = previousPhaseRef.current;
    previousPhaseRef.current = phase;

    const running = animationsRef.current;
    if (phase === 'rest') {
      // Same frame as the layout change, so the parts land where they stopped.
      running.forEach((animation) => animation.cancel());
      animationsRef.current = [];
      // An instant change (no slide) resizes the content now.
      if (previous === 'rest') queueMicrotask(announceTerminalReflow);
      return;
    }

    const parts = Array.from(document.querySelectorAll<HTMLElement>(`[${DOCK_PART_ATTRIBUTE}]`));
    const travel = dockTravel(phase, distanceRef.current);
    // Reversed mid-way: carry on from where the parts are now.
    const now = running.length > 0 && parts[0] ? translateXOf(getComputedStyle(parts[0]).transform) : null;
    const from = now ?? travel.from;
    running.forEach((animation) => animation.cancel());
    // The content widens as a close starts; the overlay has to be up before that frame paints.
    if (phase === 'closing' && previous === 'rest') queueMicrotask(announceTerminalReflow);

    const distanceNow = distanceRef.current;
    const animations = parts.map((part) => {
      const keyframes: Keyframe[] = [{ transform: `translateX(${from}px)` }, { transform: `translateX(${travel.to}px)` }];
      if (part.getAttribute(DOCK_PART_ATTRIBUTE) === 'content') {
        // The content hangs past the window's edge while it moves: clip it at
        // the frame, in step with its slide, so its right edge and corners stay put.
        const radius = getComputedStyle(part).borderTopRightRadius;
        keyframes[0].clipPath = `inset(0 ${distanceNow + from}px 0 0 round ${radius})`;
        keyframes[1].clipPath = `inset(0 ${distanceNow + travel.to}px 0 0 round ${radius})`;
      }
      return part.animate(keyframes, { duration: phase === 'opening' ? DOCK_IN_MS : DOCK_OUT_MS, easing: DOCK_EASING, fill: 'forwards' });
    });
    animationsRef.current = animations;
    const settle = () => {
      if (animationsRef.current !== animations) return;
      // The content narrows as an open ends: announce it just before the layout changes.
      if (phase === 'opening') announceTerminalReflow();
      setDock((current) => ({ ...current, phase: 'rest', change: current.change + 1 }));
    };
    if (animations[0]) animations[0].finished.then(settle, () => {});
    else settle();
  }, [change, phase]);

  useLayoutEffect(() => () => animationsRef.current.forEach((animation) => animation.cancel()), []);

  return {
    phase,
    shownCollapsed: collapsed && phase !== 'closing',
    contentOverhang: phase === 'rest' ? 0 : distance,
  };
}

function canAnimate(): boolean {
  return !prefersReducedMotion() && 'animate' in Element.prototype;
}
