import { create } from 'zustand';

import type { SessionSegment } from '../sessions/sessionHeader';
import type { FilesSource } from '../sessionFiles/openFile';
import { DUO_START, leave, openApproval, openFile, openRef, type DuoState } from './duoSteps';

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

/** Going to another Session, list or screen closes what is open beside the chat. */
export function duoLeave(): void {
  const duo = useDuo.getState();
  if (duo.active) duo.go(leave);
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
  /** Opens the Session's ••• menu. */
  openMenu(): void;
  /** Opens the list of its terminals and chats; null with only one of them. */
  openTabs: (() => void) | null;
}

export const useSessionThumbs = create<{ shown: SessionThumbs | null }>(() => ({ shown: null }));
