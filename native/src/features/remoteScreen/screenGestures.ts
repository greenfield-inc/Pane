import type { RemoteScreenClientMessage } from '../../../../shared/types/remoteScreen';

/**
 * Touches on the computer's screen (screen-web/page.ts), with no DOM or React Native in it:
 * - a tap clicks where it lands; two taps in a row double-click;
 * - one finger sliding moves the pointer, faster than the finger, from where it is;
 * - a finger held still, then moved, drags from under it;
 * - two fingers sliding scroll; spreading or pinching them zooms, never below the whole screen;
 * - a quick two-finger tap right-clicks.
 * While zoomed in, the picture follows the pointer to the edges.
 */

/** Where the picture sits in the window: picture pixels times `scale`, moved by `x` and `y`. */
export interface View {
  scale: number;
  x: number;
  y: number;
}

export interface Touch {
  id: number;
  x: number;
  y: number;
}

export type GestureOut = Extract<RemoteScreenClientMessage, { t: 'move' | 'down' | 'up' | 'click' | 'scroll' }>;

export const HOLD_MS = 350;
const TAP_SLOP = 8;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP = 30;
const PINCH_SLOP = 20;
const SCROLL_SLOP = 10;
const RIGHT_CLICK_MS = 350;
/** A slide moves the pointer this much faster than the finger. */
const POINTER_SPEED = 1.5;
/** How close to the window's edge the pointer may come before a zoomed-in picture follows it. */
const FOLLOW_MARGIN = 40;

type Phase =
  | { kind: 'idle' }
  | { kind: 'one'; id: number; startX: number; startY: number; at: number; lastX: number; lastY: number; moved: boolean; dragging: boolean }
  | { kind: 'two'; d0: number; midX: number; midY: number; view: View; at: number; mode: 'undecided' | 'pinch' | 'scroll'; lastX: number; lastY: number }
  /** Fingers left over from a two-finger gesture; nothing happens until every one lifts. */
  | { kind: 'done' };

export interface GestureHost {
  view(): View;
  picture(): { w: number; h: number };
  setView(view: View): void;
  out(message: GestureOut): void;
}

export function createScreenGestures(host: GestureHost, now: () => number = Date.now) {
  let phase: Phase = { kind: 'idle' };
  let pointer = { x: 0.5, y: 0.5 };
  let lastTap: { at: number; x: number; y: number; count: number } | null = null;

  /** A window point as a share of the picture. */
  const share = (x: number, y: number) => {
    const view = host.view();
    const { w, h } = host.picture();
    return { x: (x - view.x) / (w * view.scale), y: (y - view.y) / (h * view.scale) };
  };
  const clamp = (value: number) => Math.min(1, Math.max(0, value));

  /** Moves a zoomed-in picture so the pointer stays in the window. */
  const follow = () => {
    const view = host.view();
    const { w, h } = host.picture();
    const px = view.x + pointer.x * w * view.scale;
    const py = view.y + pointer.y * h * view.scale;
    if (!w || !h) return;
    let { x, y } = view;
    if (px < FOLLOW_MARGIN) x += FOLLOW_MARGIN - px;
    if (px > windowWidth() - FOLLOW_MARGIN) x -= px - (windowWidth() - FOLLOW_MARGIN);
    if (py < FOLLOW_MARGIN) y += FOLLOW_MARGIN - py;
    if (py > windowHeight() - FOLLOW_MARGIN) y -= py - (windowHeight() - FOLLOW_MARGIN);
    if (x !== view.x || y !== view.y) host.setView({ scale: view.scale, x, y });
  };
  let windowWidth = () => Number.POSITIVE_INFINITY;
  let windowHeight = () => Number.POSITIVE_INFINITY;

  const pointAt = (x: number, y: number) => {
    const at = share(x, y);
    pointer = { x: clamp(at.x), y: clamp(at.y) };
  };

  return {
    /** The window's size, for following the pointer. */
    setWindow(width: () => number, height: () => number) {
      windowWidth = width;
      windowHeight = height;
    },

    /** Call with every finger on the screen whenever one lands, moves or lifts. */
    update(touches: readonly Touch[]) {
      const time = now();
      if (touches.length === 0) {
        if (phase.kind === 'one') {
          if (phase.dragging) host.out({ t: 'up', ...pointer, button: 'left' });
          else if (!phase.moved) {
            pointAt(phase.lastX, phase.lastY);
            const again = lastTap && time - lastTap.at < DOUBLE_TAP_MS
              && Math.hypot(phase.lastX - lastTap.x, phase.lastY - lastTap.y) < DOUBLE_TAP_SLOP;
            const count = again && lastTap ? Math.min(3, lastTap.count + 1) : 1;
            lastTap = { at: time, x: phase.lastX, y: phase.lastY, count };
            host.out({ t: 'click', ...pointer, button: 'left', count });
          }
        } else if (phase.kind === 'two' && phase.mode === 'undecided' && time - phase.at < RIGHT_CLICK_MS) {
          pointAt(phase.midX, phase.midY);
          host.out({ t: 'click', ...pointer, button: 'right', count: 1 });
        }
        phase = { kind: 'idle' };
        return;
      }

      if (touches.length >= 2) {
        const [a, b] = touches;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        if (phase.kind === 'idle' || (phase.kind === 'one' && !phase.dragging)) {
          phase = { kind: 'two', d0: d, midX, midY, view: host.view(), at: time, mode: 'undecided', lastX: midX, lastY: midY };
          return;
        }
        if (phase.kind !== 'two') return;
        if (phase.mode === 'undecided') {
          if (Math.abs(d - phase.d0) > PINCH_SLOP) phase.mode = 'pinch';
          else if (Math.hypot(midX - phase.midX, midY - phase.midY) > SCROLL_SLOP) phase.mode = 'scroll';
        }
        if (phase.mode === 'pinch') {
          // The point under the fingers when they landed stays under them.
          const { view } = phase;
          const scale = view.scale * (d / Math.max(1, phase.d0));
          const px = (phase.midX - view.x) / view.scale;
          const py = (phase.midY - view.y) / view.scale;
          host.setView({ scale, x: midX - px * scale, y: midY - py * scale });
        } else if (phase.mode === 'scroll') {
          const view = host.view();
          const height = host.picture().h * view.scale;
          pointAt(midX, midY);
          host.out({ t: 'scroll', ...pointer, dx: (midX - phase.lastX) / height, dy: (midY - phase.lastY) / height });
        }
        phase.lastX = midX;
        phase.lastY = midY;
        return;
      }

      const [touch] = touches;
      if (phase.kind === 'two' || phase.kind === 'done') {
        phase = { kind: 'done' };
        return;
      }
      if (phase.kind === 'idle' || phase.id !== touch.id) {
        phase = { kind: 'one', id: touch.id, startX: touch.x, startY: touch.y, at: time, lastX: touch.x, lastY: touch.y, moved: false, dragging: false };
        return;
      }
      if (!phase.moved && Math.hypot(touch.x - phase.startX, touch.y - phase.startY) > TAP_SLOP) {
        phase.moved = true;
        if (time - phase.at >= HOLD_MS) {
          phase.dragging = true;
          pointAt(phase.startX, phase.startY);
          host.out({ t: 'down', ...pointer, button: 'left' });
        }
      }
      if (phase.moved) {
        if (phase.dragging) {
          pointAt(touch.x, touch.y);
        } else {
          const view = host.view();
          const { w, h } = host.picture();
          pointer = {
            x: clamp(pointer.x + ((touch.x - phase.lastX) * POINTER_SPEED) / (w * view.scale)),
            y: clamp(pointer.y + ((touch.y - phase.lastY) * POINTER_SPEED) / (h * view.scale)),
          };
        }
        host.out({ t: 'move', ...pointer });
        follow();
      }
      phase.lastX = touch.x;
      phase.lastY = touch.y;
    },

    /** Right-click from the menu: where the pointer is. */
    rightClickAtPointer() {
      host.out({ t: 'click', ...pointer, button: 'right', count: 1 });
    },
  };
}
