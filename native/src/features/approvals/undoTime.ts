import { useEffect, useState } from 'react';

/** How long a computer holds an answer before its agent gets it (NOTIFY_UNDO_MS in its notifyQueue.ts). */
export const UNDO_MS = 3_000;

/** Less than this is too short to read what went and tap Undo, so none is offered. */
export const WORTH_OFFERING_MS = 500;

/** A hold that ended this long ago was an earlier answer's. */
const FORGET_MS = 30_000;

/** The longest an Undo on its way keeps its place: 15 s for the computer's reply, 8 s to read its list again, and a little more. One that never answers is let go. */
const UNDOING_MS = 25_000;

/** When the hold of each answer this phone sent ends. */
const holdEnds = new Map<string, number>();

/** A computer took this phone's answer: its hold runs from here, however long the phone then takes to read the list again. */
export const answerTaken = (itemId: string): void => void holdEnds.set(itemId, Date.now() + UNDO_MS);
export const answerUndone = (itemId: string): void => void holdEnds.delete(itemId);

/** How long Undo still works, in ms. An answer sent from another screen counts from when it shows here. */
export function undoLeft(itemId: string): number {
  const left = (holdEnds.get(itemId) ?? -Infinity) - Date.now();
  return left > -FORGET_MS ? left : UNDO_MS;
}

/** Whether what shows an answer still shows its Undo: while it works, and while a tapped one is on its way (`undoing`). For a component that mounts once the approval is answered. */
export function useUndoTime(itemId: string, undoing: boolean): boolean {
  const [left] = useState(() => undoLeft(itemId));
  const [open, setOpen] = useState(left >= WORTH_OFFERING_MS);
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => setOpen(false), left);
    return () => clearTimeout(timer);
  }, [open, left]);
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    if (!undoing) return;
    const timer = setTimeout(() => setGaveUp(true), UNDOING_MS);
    return () => { clearTimeout(timer); setGaveUp(false); };
  }, [undoing]);
  return open || (undoing && !gaveUp);
}
