import type { SessionFile } from '@shared/types/sessionFiles';

import { fileKey } from './sessionFiles';

/** The file open in the viewer, as it was last listed, and its place then. */
export interface OpenFile {
  key: string;
  index: number;
  file?: SessionFile;
}

/**
 * The files to swipe through. One that leaves the list while it is open keeps its place, so what the
 * person is reading never changes under them; it goes once they move to another.
 */
export function filesWithOpen(files: readonly SessionFile[], open: OpenFile): readonly SessionFile[] {
  if (!open.file || files.some(file => fileKey(file) === open.key)) return files;
  return files.toSpliced(Math.min(open.index, files.length), 0, open.file);
}

/** The card's width on a 390 pt phone, and its height: the approved design's sizes, kept in proportion. */
const CARD = { of: 390, width: 300, height: 560 };
const MAX_CARD_WIDTH = 560;
/** The strip between two full-size files. */
const FULL_GAP = 10;

export interface Flow {
  /** How far apart two files are. */
  spacing: number;
  width: number;
  height: number;
  /** A card draws its file at a phone's width and shrinks it by this. */
  scale: number;
}

/** A file's size and spacing in a room of this size: cards with their neighbours in view, or edge to edge. */
export function flowLayout(room: { width: number; height: number }, full: boolean): Flow {
  if (full) return { spacing: room.width + FULL_GAP, width: room.width, height: room.height, scale: 1 };
  const width = Math.min(MAX_CARD_WIDTH, Math.round(room.width * (CARD.width / CARD.of)));
  return { spacing: width, width, height: Math.max(0, Math.min(Math.round(width * (CARD.height / CARD.width)), room.height - 28)), scale: CARD.width / CARD.of };
}

const MAX_DOTS = 9;

/** The dots under the cards: one per file, or a window of them around the open one when there are many. */
export function dotWindow(count: number, at: number): number[] {
  const shown = Math.min(count, MAX_DOTS);
  const from = Math.max(0, Math.min(at - Math.floor(shown / 2), count - shown));
  return Array.from({ length: shown }, (_, index) => from + index);
}

/** Open on Mac's words, for the computer it opens on. */
export function openOnLabel(os: string | null | undefined): string {
  return os === 'macOS' ? 'Open on Mac' : 'Open on computer';
}
