import { create } from 'zustand';

import type { SessionFace } from '../sessions/SessionProfile';
import type { SessionSegment } from '../sessions/sessionHeader';
import type { FilesSource } from '../sessionFiles/openFile';
import { DUO_START, exitSession, leave, openApproval, openFile, openRef, type DuoState } from './duoSteps';

interface DuoStore extends DuoState {
  /** The window is the unfolded iPhone Duo on its side, and `WideFrame` draws this layout. */
  active: boolean;
  setActive(active: boolean): void;
  /** Moves to the state `step` makes of this one. */
  go(step: (state: DuoState) => DuoState): void;
}

/** What is open beside the chat on the unfolded iPhone Duo on its side (`duoSteps.ts`). */
export const useDuo = create<DuoStore>(set => ({
  ...DUO_START,
  active: false,
  // Folding or turning the phone closes what was open beside the chat: other windows open it as a screen.
  setActive: active => set(state => (state.active === active ? state : { ...DUO_START, active })),
  go: step => set(state => step(state)),
}));

/** On the Duo's split layout, opens an approval beside what is showing and says so; elsewhere does nothing. */
export function duoOpensApproval(notifyId: string): boolean {
  const duo = useDuo.getState();
  if (!duo.active) return false;
  duo.go(state => openApproval(state, notifyId));
  return true;
}

/** On the Duo's split layout, opens a file beside what is showing (an approval's beside or over the approval) and says so. */
export function duoOpensFile(source: FilesSource, file: string): boolean {
  const duo = useDuo.getState();
  if (!duo.active) return false;
  duo.go(state => ('notifyId' in source ? openRef(state, source.notifyId, file) : openFile(state, source, file)));
  return true;
}

/** Each Pane's split on the Duo while the app runs: coming back to a Session reopens it. */
const keptSplits = new Map<string, { left: string; right: string }>();

/** Keeps a Pane's split (its left and right tabs), or forgets it with null. */
export function keepDuoSplit(paneId: string, split: { left: string; right: string } | null): void {
  if (split) keptSplits.set(paneId, split);
  else keptSplits.delete(paneId);
}

export function keptDuoSplit(paneId: string): { left: string; right: string } | undefined {
  return keptSplits.get(paneId);
}

/** Picking another of the Session's views closes what is open beside the chat. */
export function duoLeave(): void {
  const duo = useDuo.getState();
  if (duo.active) duo.go(leave);
}

/** Going to another Session or screen from the sidebar also ends the split, and brings back the sidebar it hid. */
export function duoExit(): void {
  const duo = useDuo.getState();
  if (duo.active) duo.go(exitSession);
}

/** The Session in front, for its thumb buttons: Chat, its pages, Approvals and Files switch its view. */
export interface SessionThumbs {
  sessionId: string;
  /** The views on screen: the chat, and what shows beside it. */
  views: readonly SessionSegment[];
  waiting: number;
  /** How many files the computer lists for the Session; null when it doesn't list them for this phone. */
  files: number | null;
  /** An agent is using one of its pages. Null where this phone gets no pages (Read only). */
  agentOnPage: boolean | null;
  select(segment: SessionSegment): void;
  /** Shows the last page, or the list of them when one is on screen already. */
  pressPage(): void;
  /** Who it is with, whose picture opens the menu; undefined until the Session is known. */
  face: SessionFace | undefined;
  /** Opens the Session's ••• menu. */
  openMenu(): void;
  /** Opens the card about who it is with. */
  openAbout(): void;
  /** Opens the list of its terminals and chats; null with only one of them. */
  openTabs: (() => void) | null;
}

export const useSessionThumbs = create<{ shown: SessionThumbs | null }>(() => ({ shown: null }));
