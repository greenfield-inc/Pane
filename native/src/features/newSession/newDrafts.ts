import type { SetStateAction } from 'react';
import { create } from 'zustand';

import { DEFAULT_SESSION_PROFILE } from '@shared/types/sessionProfile';

import type { ChatDraftImage } from '../chatTab/chatComposer';

/** What the person has written and picked for a Session. It outlives a change of machine, and New itself. */
export interface SessionDraft {
  text: string;
  images: ChatDraftImage[];
  readingImages: boolean;
  /** Who it is to (a `SessionChoice` key); null follows the last Session made. */
  toKey: string | null;
  name: string;
  goal: string;
  /** Undefined follows the computer's own default. */
  pinned?: boolean;
  /** The launch command picked or typed; null leaves the agent's default. A `saved` one belongs to the machines that have it. */
  launch: { command: string; saved: boolean } | null;
  /** The edited Session behavior; undefined leaves the computer's own. */
  behavior?: string;
  wsl: { machineKey: string; distribution: string } | null;
}

export const newSessionDraft = (): SessionDraft => ({ text: '', images: [], readingImages: false, toKey: null, name: '', goal: '', launch: null, wsl: null });

/** Whether leaving New would lose something the person wrote or attached, rather than only picks. */
const written = (draft: SessionDraft) =>
  [draft.text, draft.name, draft.goal].some(text => text.trim().length > 0) || draft.images.length > 0 || draft.readingImages || draft.behavior !== undefined;

interface NewDraftsState {
  session: SessionDraft;
  /** The machine picked for the draft; null until the person picks one. */
  machineKey: string | null;
  /** New is on the stack: a dictation that ends after it closed keeps its words but sends nothing. */
  open: boolean;
  /** A dictation that sends itself has put its words in: the next render sends the draft. */
  sendAsked: boolean;
  setSession(update: SetStateAction<SessionDraft>): void;
  setMachineKey(key: string): void;
  /** Puts dictated words into the text as it is now, and asks to send it in the same step. */
  dictated(insert: (text: string) => string, send: boolean): void;
  sendTaken(): void;
  entered(): void;
  /** The Session exists: its draft is done, unless another was begun meanwhile. */
  sent(draft: SessionDraft): void;
  /** New closed: what was written waits for the next New, and picks alone are dropped. */
  left(): void;
}

/** The Session being written in New, kept until it is sent, whatever closes the screen. In memory only. */
export const useNewDrafts = create<NewDraftsState>(set => ({
  session: newSessionDraft(),
  machineKey: null,
  open: false,
  sendAsked: false,
  setSession: update => set(state => ({ session: typeof update === 'function' ? update(state.session) : update })),
  setMachineKey: machineKey => set({ machineKey }),
  dictated: (insert, send) => set(state => {
    const text = insert(state.session.text);
    // Nothing heard leaves the same draft, so a create still waiting for its answer keeps its request id.
    return { session: text === state.session.text ? state.session : { ...state.session, text }, sendAsked: send && state.open };
  }),
  sendTaken: () => set({ sendAsked: false }),
  entered: () => set({ open: true }),
  sent: draft => set(state => (state.session === draft ? { session: newSessionDraft(), machineKey: null } : {})),
  left: () => set(state => ({ open: false, sendAsked: false, ...(written(state.session) ? null : { session: newSessionDraft(), machineKey: null }) })),
}));

/** The behavior text to send: Pane's own text, left as it was, leaves the one saved on the computer. */
export const savedBehavior = (text: string): string | undefined => (text === DEFAULT_SESSION_PROFILE ? undefined : text);

export type NewPage = 'main' | 'options' | 'behavior';

/** What Back does: goes up a page, closes New, or nothing while a create is on its way, so its answer still finds New. */
export function newBack(page: NewPage, creating: boolean): NewPage | 'close' | 'hold' {
  if (page === 'behavior') return 'options';
  if (page === 'options') return 'main';
  return creating ? 'hold' : 'close';
}

/**
 * Runs one create at a time. Buttons turn off only once React has drawn that a create runs, so a
 * second tap can come first, and the live connection would send it as a second create.
 */
export function oneAtATime(): (run: () => Promise<unknown>) => void {
  let running = false;
  return run => {
    if (running) return;
    running = true;
    // The mutation reports its own failure.
    void run().catch(() => undefined).finally(() => { running = false; });
  };
}

/** New's one create, shared by Session and Pane, and by a New opened again while the last one's create runs. */
export const createOnce = oneAtATime();
