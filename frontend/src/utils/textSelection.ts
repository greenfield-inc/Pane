/** Farther than this between press and release, in CSS pixels, is a drag rather than a click. */
const DRAG_PX = 4;

interface Point { x: number; y: number }
interface Press { clientX: number; clientY: number; currentTarget: Element }

const pressedAt = new WeakMap<Element, Point>();

/** Mouse down on a control whose text can be selected: remembers where the press started. */
export function notePress(event: Press): void {
  pressedAt.set(event.currentTarget, { x: event.clientX, y: event.clientY });
}

/**
 * True when this click ends selecting text in the control it lands on, so it must not press it.
 * Pair with `notePress` on mouse down; `selectsText` has the rule.
 */
export function endsTextSelection(event: Press & { detail: number }): boolean {
  const control = event.currentTarget;
  const start = pressedAt.get(control);
  pressedAt.delete(control);
  return selectsText(start, { x: event.clientX, y: event.clientY, detail: event.detail }, () => {
    const selection = control.ownerDocument.getSelection();
    return Boolean(selection && !selection.isCollapsed && selection.rangeCount > 0 && selection.containsNode(control, true));
  });
}

/**
 * A click selected text rather than pressed: a drag across the control's words (the press moved),
 * or the double or triple click that selects a word or line, with text of the control selected.
 * A plain click always presses, even with an earlier selection still showing, and so does a key
 * press (`detail` 0).
 */
export function selectsText(start: Point | undefined, end: Point & { detail: number }, selectedInControl: () => boolean): boolean {
  if (end.detail === 0) return false;
  const dragged = start !== undefined && Math.hypot(end.x - start.x, end.y - start.y) > DRAG_PX;
  if (!dragged && end.detail < 2) return false;
  return selectedInControl();
}
