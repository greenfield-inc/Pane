import type { RemoteScreenClientMessage } from '../../../../shared/types/remoteScreen';

/**
 * Touches on the computer's screen (screen-web/page.ts), like a touchscreen, with no DOM or React Native in it:
 * - a tap clicks exactly where it lands; two taps in a row double-click;
 * - one finger sliding pans the picture while zoomed in, and scrolls what is under it at the whole screen;
 * - a finger held still, then moved, drags from under it (select text, move a window);
 * - two fingers pinch to zoom, never below the whole screen, and move the picture with them;
 * - a quick two-finger tap right-clicks between them.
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
const RIGHT_CLICK_MS = 350;
const TWO_TAP_SLOP = 20;

type Phase =
  | { kind: 'idle' }
  | { kind: 'one'; id: number; startX: number; startY: number; at: number; lastX: number; lastY: number; moved: boolean; dragging: boolean; panning: boolean }
  /** `rest`: where the last finger was when the other lifted first, as real fingers do in a two-finger tap. */
  | { kind: 'two'; d0: number; midX: number; midY: number; view: View; at: number; moved: boolean; rest?: { x: number; y: number } }
  /** Fingers left over from a two-finger gesture; nothing happens until every one lifts. */
  | { kind: 'done' };

export interface GestureHost {
  view(): View;
  picture(): { w: number; h: number };
  setView(view: View): void;
  /** True while the picture is larger than the whole screen fits. */
  zoomed(): boolean;
  out(message: GestureOut): void;
}

export function createScreenGestures(host: GestureHost, now: () => number = Date.now) {
  let phase: Phase = { kind: 'idle' };
  /** Where the last touch landed on the picture, for Right-click from the menu. */
  let last = { x: 0.5, y: 0.5 };
  let lastTap: { at: number; x: number; y: number; count: number } | null = null;

  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  /** A window point as a share of the picture. */
  const at = (x: number, y: number) => {
    const view = host.view();
    const { w, h } = host.picture();
    last = { x: clamp((x - view.x) / (w * view.scale)), y: clamp((y - view.y) / (h * view.scale)) };
    return last;
  };

  return {
    /** Call with every finger on the screen whenever one lands, moves or lifts. */
    update(touches: readonly Touch[]) {
      const time = now();
      if (touches.length === 0) {
        if (phase.kind === 'one') {
          if (phase.dragging) host.out({ t: 'up', ...at(phase.lastX, phase.lastY), button: 'left' });
          else if (!phase.moved) {
            const again = lastTap && time - lastTap.at < DOUBLE_TAP_MS
              && Math.hypot(phase.startX - lastTap.x, phase.startY - lastTap.y) < DOUBLE_TAP_SLOP;
            const count = again && lastTap ? Math.min(3, lastTap.count + 1) : 1;
            lastTap = { at: time, x: phase.startX, y: phase.startY, count };
            host.out({ t: 'click', ...at(phase.startX, phase.startY), button: 'left', count });
          }
        } else if (phase.kind === 'two' && !phase.moved && time - phase.at < RIGHT_CLICK_MS) {
          host.out({ t: 'click', ...at(phase.midX, phase.midY), button: 'right', count: 1 });
        }
        phase = { kind: 'idle' };
        return;
      }

      if (touches.length >= 2) {
        const [a, b] = touches;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        // A second finger ends a drag: the button comes up where the first finger is.
        if (phase.kind === 'one' && phase.dragging) {
          host.out({ t: 'up', ...at(phase.lastX, phase.lastY), button: 'left' });
          phase = { kind: 'done' };
          return;
        }
        if (phase.kind === 'idle' || (phase.kind === 'one' && !phase.dragging)) {
          // A finger that already slid (scrolling, panning) makes this a pinch at most, never a two-finger tap.
          phase = { kind: 'two', d0: d, midX, midY, view: host.view(), at: time, moved: phase.kind === 'one' && phase.moved };
          return;
        }
        if (phase.kind !== 'two') return;
        if (!phase.moved && (Math.abs(d - phase.d0) > TWO_TAP_SLOP || Math.hypot(midX - phase.midX, midY - phase.midY) > TWO_TAP_SLOP)) phase.moved = true;
        if (phase.moved) {
          // The point under the fingers when they landed stays under them as they spread, pinch and move.
          const { view } = phase;
          const scale = view.scale * (d / Math.max(1, phase.d0));
          const px = (phase.midX - view.x) / view.scale;
          const py = (phase.midY - view.y) / view.scale;
          host.setView({ scale, x: midX - px * scale, y: midY - py * scale });
        }
        return;
      }

      const [touch] = touches;
      if (phase.kind === 'two' && !phase.moved) {
        // One finger of a two-finger tap lifted first: still a tap, unless the other then slides.
        if (!phase.rest) phase.rest = { x: touch.x, y: touch.y };
        else if (Math.hypot(touch.x - phase.rest.x, touch.y - phase.rest.y) > TWO_TAP_SLOP) phase = { kind: 'done' };
        return;
      }
      if (phase.kind === 'two' || phase.kind === 'done') {
        phase = { kind: 'done' };
        return;
      }
      if (phase.kind === 'idle' || phase.id !== touch.id) {
        phase = { kind: 'one', id: touch.id, startX: touch.x, startY: touch.y, at: time, lastX: touch.x, lastY: touch.y, moved: false, dragging: false, panning: false };
        return;
      }
      if (!phase.moved && Math.hypot(touch.x - phase.startX, touch.y - phase.startY) > TAP_SLOP) {
        phase.moved = true;
        if (time - phase.at >= HOLD_MS) {
          phase.dragging = true;
          host.out({ t: 'down', ...at(phase.startX, phase.startY), button: 'left' });
        } else phase.panning = host.zoomed();
      }
      if (phase.dragging) host.out({ t: 'move', ...at(touch.x, touch.y) });
      else if (phase.panning) {
        const view = host.view();
        host.setView({ scale: view.scale, x: view.x + touch.x - phase.lastX, y: view.y + touch.y - phase.lastY });
      } else if (phase.moved) {
        // At the whole screen, a slide scrolls what is under the finger, the way the finger goes.
        const height = host.picture().h * host.view().scale;
        host.out({ t: 'scroll', ...at(touch.x, touch.y), dx: (touch.x - phase.lastX) / height, dy: (touch.y - phase.lastY) / height });
      }
      phase.lastX = touch.x;
      phase.lastY = touch.y;
    },

    /** Lets go of a drag in progress, for when the picture goes away under the finger (Minimize). */
    cancel() {
      if (phase.kind === 'one' && phase.dragging) host.out({ t: 'up', ...at(phase.lastX, phase.lastY), button: 'left' });
      phase = { kind: 'idle' };
    },

    /** Right-click from the menu: where the last touch landed. */
    rightClickAtLastTouch() {
      host.out({ t: 'click', ...last, button: 'right', count: 1 });
    },
  };
}
