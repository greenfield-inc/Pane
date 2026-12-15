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

/** Why the last create from New didn't end in a Session, and the draft it was made of. */
interface SendProblem {
  machineKey: string;
  draft: SessionDraft;
  message: string;
  /** The Session may exist all the same. */
  unconfirmed: boolean;
}

interface NewDraftsState {
  session: SessionDraft;
  /** The machine picked for the draft; null until the person picks one. */
  machineKey: string | null;
  /** Each New on the stack, by its own key: one can stay under a Session opened from it. */
  news: readonly string[];
  /** The New whose dictation sends itself, once its words are in: that New's next render sends the draft. */
  sendAsked: string | null;
  /** The draft is on its way: edits wait, so the keyboard's last correction can't turn it into another message. */
  sending: boolean;
  problem: SendProblem | null;
  /** The computer has the Pane being made and New only waits for it to show: Close and Back work. */
  mayLeave: boolean;
  patchSession(change: Partial<SessionDraft> | ((draft: SessionDraft) => Partial<SessionDraft>)): void;
  setMachineKey(key: string): void;
  /**
   * Puts dictated words into the text as it is now, and asks `from`, the New that recorded them, to
   * send it in the same step. Once that New has closed they are only kept.
   */
  dictated(from: string, insert: (text: string) => string, send: boolean): void;
  sendTaken(): void;
  entered(key: string): void;
  began(): void;
  /** The Session exists: its draft is done, unless another was begun meanwhile. */
  sent(draft: SessionDraft): void;
  failed(problem: SendProblem): void;
  setMayLeave(mayLeave: boolean): void;
  /** A New closed: what was written waits for the next one, and picks alone are dropped with the last. */
  left(key: string): void;
}

/** The Session being written in New, kept until it is sent, whatever closes the screen. In memory only. */
export const useNewDrafts = create<NewDraftsState>(set => ({
  session: newSessionDraft(),
  machineKey: null,
  news: [],
  sendAsked: null,
  sending: false,
  problem: null,
  mayLeave: false,
  // The same values leave the same draft, so a create still waiting for its answer keeps its request id.
  patchSession: change => set(state => {
    if (state.sending) return {};
    const session = { ...state.session, ...(typeof change === 'function' ? change(state.session) : change) };
    return (Object.keys(session) as (keyof SessionDraft)[]).every(key => session[key] === state.session[key]) ? {} : { session };
  }),
  setMachineKey: machineKey => set({ machineKey }),
  dictated: (from, insert, send) => set(state => {
    const text = insert(state.session.text);
    return { session: text === state.session.text ? state.session : { ...state.session, text }, ...(send && state.news.includes(from) ? { sendAsked: from } : null) };
  }),
  sendTaken: () => set({ sendAsked: null }),
  entered: key => set(state => ({ news: [...state.news, key] })),
  began: () => set({ sending: true, problem: null }),
  sent: draft => set(state => ({ sending: false, ...(state.session === draft ? { session: newSessionDraft(), machineKey: null } : null) })),
  failed: problem => set({ sending: false, problem }),
  setMayLeave: mayLeave => set({ mayLeave }),
  left: key => set(state => {
    const news = state.news.filter(open => open !== key);
    return {
      news,
      sendAsked: state.sendAsked === key ? null : state.sendAsked,
      // A create that may have gone through is kept even with nothing written, while the next New can still look for its Session: an edit ends that.
      ...(news.length > 0 || written(state.session) || (state.problem?.unconfirmed && state.problem.draft === state.session) ? null : { session: newSessionDraft(), machineKey: null, problem: null }),
    };
  }),
}));

/** A failure belongs to the computer and the draft it happened with; one that may have gone through stays in view, also in the next New. */
export const shownProblem = ({ problem, session }: Pick<NewDraftsState, 'problem' | 'session'>, machineKey: string): string | undefined => (
  problem?.machineKey === machineKey && (problem.unconfirmed || problem.draft === session) ? problem.message : undefined
);

/** The behavior text to send: Pane's own text, left as it was, leaves the one saved on the computer. */
export const savedBehavior = (text: string): string | undefined => (text === DEFAULT_SESSION_PROFILE ? undefined : text);

export type NewPage = 'main' | 'options' | 'behavior';

/** What Back does: goes up a page, closes New, or nothing while New is held by a create on its way, so its answer still finds New. */
export function newBack(page: NewPage, held: boolean): NewPage | 'close' | 'hold' {
  if (page === 'behavior') return 'options';
  if (page === 'options') return 'main';
  return held ? 'hold' : 'close';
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
