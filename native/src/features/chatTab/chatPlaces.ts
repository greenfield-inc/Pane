import type { ChatTabViewer } from '@shared/chatTabViewer';

import type { BegunAnswer } from './ChatTabDock';

/** Where a chat was left scrolled up: the row at the top of the screen, and how far into it the screen began. */
export interface ChatPlace {
  row: string;
  into: number;
}

interface Kept {
  place?: ChatPlace;
  /** Turns and steps opened, by turn ID and row key. */
  opened: ReadonlySet<string>;
  /** Half-answered questions, by question ID. */
  answers: ReadonlyMap<string, BegunAnswer>;
}

const UNTOUCHED: Kept = { opened: new Set(), answers: new Map() };
const kept = new WeakMap<ChatTabViewer, Kept>();
const screens = new WeakMap<ChatTabViewer, () => void>();

const of = (viewer: ChatTabViewer): Kept => kept.get(viewer) ?? UNTOUCHED;

/**
 * How the person left each chat, for while the app runs: a chat's screen goes away with every look at
 * another tab. It is held by the chat's viewer, so it goes when the computer is removed.
 */
export const chatPlaces = {
  /** Where to open the chat; undefined is at its newest message. */
  left: (viewer: ChatTabViewer): ChatPlace | undefined => of(viewer).place,
  leave(viewer: ChatTabViewer, place: ChatPlace | undefined): void {
    kept.set(viewer, { ...of(viewer), place });
    // Else it keeps only its newest messages once closed, which can leave this place out.
    viewer.readingUp = place !== undefined;
  },
  /** Forgets where the chat was left, and has its screen go to the newest message when it is open. */
  toNewest(viewer: ChatTabViewer): void {
    chatPlaces.leave(viewer, undefined);
    screens.get(viewer)?.();
  },
  /** Tells an open chat's screen of `toNewest`, until the returned function is called. */
  onNewest(viewer: ChatTabViewer, go: () => void): () => void {
    screens.set(viewer, go);
    return () => { if (screens.get(viewer) === go) screens.delete(viewer); };
  },
  opened: (viewer: ChatTabViewer): ReadonlySet<string> => of(viewer).opened,
  /** Opens a turn or step, or closes it, and says what is open now. */
  toggle(viewer: ChatTabViewer, key: string): ReadonlySet<string> {
    const opened = new Set(of(viewer).opened);
    if (!opened.delete(key)) opened.add(key);
    kept.set(viewer, { ...of(viewer), opened });
    return opened;
  },
  begun: (viewer: ChatTabViewer, questionId: string): BegunAnswer | undefined => of(viewer).answers.get(questionId),
  begin(viewer: ChatTabViewer, questionId: string, answer: BegunAnswer): void {
    kept.set(viewer, { ...of(viewer), answers: new Map(of(viewer).answers).set(questionId, answer) });
  },
};
