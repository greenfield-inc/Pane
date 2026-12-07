import {
  useCallback,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';

export const HORIZONTAL_DRAG_THRESHOLD_PX = 6;

export function horizontalScrollFromDrag(startScroll: number, startX: number, currentX: number): number {
  return startScroll - (currentX - startX);
}

export function dragPassedThreshold(startX: number, currentX: number, threshold = HORIZONTAL_DRAG_THRESHOLD_PX): boolean {
  return Math.abs(currentX - startX) >= threshold;
}

/** Fingers pan via overflow-x-auto. Mouse and pen have no native pan, so they drag. */
export function pointerDragsHorizontally(pointerType: string): boolean {
  return pointerType !== 'touch';
}

interface DragState {
  pointerId: number;
  startX: number;
  startScroll: number;
  moved: boolean;
}

/**
 * Click-and-drag horizontal scrolling for a row that can overflow. Native
 * overflow swipe still works; this is for when child buttons use
 * touch-action: manipulation and would otherwise eat a mouse pan.
 */
export function useHorizontalDragScroll<T extends HTMLElement>(): {
  ref: RefObject<T | null>;
  onPointerDown: (event: ReactPointerEvent<T>) => void;
  onPointerMove: (event: ReactPointerEvent<T>) => void;
  onPointerUp: (event: ReactPointerEvent<T>) => void;
  onPointerCancel: (event: ReactPointerEvent<T>) => void;
  onClickCapture: (event: { preventDefault: () => void; stopPropagation: () => void }) => void;
} {
  const ref = useRef<T | null>(null);
  const drag = useRef<DragState | null>(null);
  const suppressClick = useRef(false);

  const onPointerDown = useCallback((event: ReactPointerEvent<T>) => {
    const el = ref.current;
    if (!el || event.button !== 0 || !pointerDragsHorizontally(event.pointerType)) return;
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startScroll: el.scrollLeft,
      moved: false,
    };
  }, []);

  const onPointerMove = useCallback((event: ReactPointerEvent<T>) => {
    const el = ref.current;
    const state = drag.current;
    if (!el || !state || event.pointerId !== state.pointerId) return;
    if (!state.moved && !dragPassedThreshold(state.startX, event.clientX)) return;
    if (!state.moved) {
      state.moved = true;
      el.setPointerCapture(event.pointerId);
    }
    el.scrollLeft = horizontalScrollFromDrag(state.startScroll, state.startX, event.clientX);
    event.preventDefault();
  }, []);

  const endDrag = useCallback((event: ReactPointerEvent<T>) => {
    const state = drag.current;
    if (!state || event.pointerId !== state.pointerId) return;
    if (state.moved) suppressClick.current = true;
    drag.current = null;
  }, []);

  const onClickCapture = useCallback((event: { preventDefault: () => void; stopPropagation: () => void }) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  return {
    ref,
    onPointerDown,
    onPointerMove,
    onPointerUp: endDrag,
    onPointerCancel: endDrag,
    onClickCapture,
  };
}
