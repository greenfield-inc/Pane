import { useEffect, useState } from 'react';

/**
 * Dragging a Session, the gesture that tiles it.
 *
 * The payload is a custom MIME type so a Session drag is never mistaken for a
 * tab drag, a file drop or dragged text. Which Session is in flight is also
 * tracked here, because `dataTransfer` is deliberately unreadable during
 * `dragover` — and a tile needs to know, while the cursor is still moving,
 * whether it is being offered a Session it already shows.
 */
const SESSION_DRAG_MIME = 'application/x-pane-session-id';

let draggedSessionId: string | null = null;
const listeners = new Set<() => void>();

function publish(sessionId: string | null): void {
  if (draggedSessionId === sessionId) return;
  draggedSessionId = sessionId;
  for (const listener of listeners) listener();
}

/** Whether a drag carries a Session; its types are readable during `dragover`, its data is not. */
export function carriesSession(dataTransfer: DataTransfer): boolean {
  return dataTransfer.types.includes(SESSION_DRAG_MIME);
}

/** Several selected Sessions dragged together, newline-separated, beside the one row the drag started on. */
const SESSION_IDS_DRAG_MIME = 'application/x-pane-session-ids';

/**
 * Mark a drag as carrying a Session. Call from the drag source's onDragStart. With `selectedIds`
 * (the row's selection, two or more), the drag carries all of them; tiling still takes only the row.
 */
export function startSessionDrag(dataTransfer: Pick<DataTransfer, 'setData' | 'effectAllowed'>, sessionId: string, selectedIds: readonly string[] = []): void {
  dataTransfer.setData(SESSION_DRAG_MIME, sessionId);
  // Plain text keeps the drag legible to anything outside the app.
  dataTransfer.setData('text/plain', sessionId);
  if (selectedIds.length > 1) dataTransfer.setData(SESSION_IDS_DRAG_MIME, selectedIds.join('\n'));
  dataTransfer.effectAllowed = 'move';
  publish(sessionId);
}

/** The Session a drop is carrying, or null. Only readable in a drop handler. */
export function readDraggedSessionId(dataTransfer: Pick<DataTransfer, 'getData'>): string | null {
  const value = dataTransfer.getData(SESSION_DRAG_MIME).trim();
  return value.length > 0 ? value : null;
}

/** Every Session a drop is carrying: the selection dragged together, else the one Session, else none. */
export function readDraggedSessionIds(dataTransfer: Pick<DataTransfer, 'getData'>): string[] {
  const several = dataTransfer.getData(SESSION_IDS_DRAG_MIME).split('\n').filter(id => id.length > 0);
  if (several.length > 0) return several;
  const one = readDraggedSessionId(dataTransfer);
  return one ? [one] : [];
}

/**
 * The Session being dragged anywhere in the window, or null when no Session
 * drag is in flight. Drop targets mount only while this is set, so nothing
 * listens for drags it cannot serve.
 *
 * The end listeners are window-level and capture-phase so a drag that is
 * cancelled, or dropped somewhere unrelated, still clears the flag.
 */
export function useDraggedSessionId(): string | null {
  const [sessionId, setSessionId] = useState(draggedSessionId);

  useEffect(() => {
    const sync = () => setSessionId(draggedSessionId);
    listeners.add(sync);
    const end = () => publish(null);
    window.addEventListener('dragend', end, true);
    window.addEventListener('drop', end, true);
    sync();
    return () => {
      listeners.delete(sync);
      window.removeEventListener('dragend', end, true);
      window.removeEventListener('drop', end, true);
    };
  }, []);

  return sessionId;
}

/**
 * A Session row of All machines being dragged, with the machine it is on. Its own type: tiling
 * takes only Sessions of the machine the window shows.
 */
const MACHINE_SESSION_DRAG_MIME = 'application/x-pane-machine-session';

export function startMachineSessionDrag(dataTransfer: DataTransfer, machineId: string, sessionId: string): void {
  dataTransfer.setData(MACHINE_SESSION_DRAG_MIME, `${machineId}\n${sessionId}`);
}

export function carriesMachineSession(dataTransfer: DataTransfer): boolean {
  return dataTransfer.types.includes(MACHINE_SESSION_DRAG_MIME);
}

export function readDraggedMachineSession(dataTransfer: DataTransfer): { machineId: string; sessionId: string } | null {
  const [machineId, sessionId] = dataTransfer.getData(MACHINE_SESSION_DRAG_MIME).split('\n');
  return machineId && sessionId ? { machineId, sessionId } : null;
}
