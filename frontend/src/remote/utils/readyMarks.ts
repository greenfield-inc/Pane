import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';

/**
 * Which Panes read Ready on this device, by saved computer, and which were working when last seen: one of
 * those that is idle once this page is back finished while it was away.
 */
const KEY = 'pane.remote.ready.';

const schema = boundary.object({
  ready: boundary.array(boundary.object({ paneId: boundary.string, at: boundary.string })),
  working: boundary.array(boundary.string),
});
export type ReadyMarks = ReturnType<typeof schema.decode>;

const NONE: ReadyMarks = { ready: [], working: [] };

export function readyMarks(computer: string): ReadyMarks {
  try {
    return decodeOptionalBoundary(JSON.parse(localStorage.getItem(KEY + computer) ?? 'null'), schema) ?? NONE;
  } catch {
    return NONE;
  }
}

export function keepReadyMarks(computer: string, marks: ReadyMarks): void {
  try {
    localStorage.setItem(KEY + computer, JSON.stringify(marks));
  } catch {
    // A full or blocked store only means the marks go with the page.
  }
}

export function forgetReadyMarks(computer: string): void {
  try {
    localStorage.removeItem(KEY + computer);
  } catch {
    // Blocked storage kept nothing.
  }
}
