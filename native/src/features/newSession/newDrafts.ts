import { create } from 'zustand';

import { DEFAULT_SESSION_PROFILE } from '@shared/types/sessionProfile';
import { boundary, decodeOptionalBoundary } from '@shared/validation/boundaryDecoder';

import { useHostsStore } from '@/auth/hostsStore';

import type { ChatDraftImage } from '../chatTab/chatComposer';
import type { PickedFile } from '../upload/pickFiles';
import { composerDraftStore } from '../composer/composerDrafts';

/** What the person has written and picked for a Session. It outlives a change of machine, and New itself. */
export interface SessionDraft {
  text: string;
  images: ChatDraftImage[];
  /** Files still on the phone: they are copied to the computer once the Session exists. */
  files: PickedFile[];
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

export const newSessionDraft = (): SessionDraft => ({ text: '', images: [], files: [], toKey: null, name: '', goal: '', launch: null, wsl: null });

/** Whether leaving New would lose something the person wrote or attached, rather than only picks. */
const written = (draft: SessionDraft) =>
  [draft.text, draft.name, draft.goal].some(text => text.trim().length > 0) || draft.images.length > 0 || draft.files.length > 0 || draft.behavior !== undefined;

/** What was typed, as it is kept with the composers' drafts for the next start of the app. Pictures, files and picks are not. */
const SAVED_WORDS = 'new-session';
const savedWordsSchema = boundary.object({
  text: boundary.string, name: boundary.string, goal: boundary.string, behavior: boundary.optional(boundary.string),
  /** The computer New last showed them for. */
  machineKey: boundary.optional(boundary.string),
  /** The computer that never answered their last create. */
  mayExistOn: boundary.optional(boundary.string),
});

type OpenedDraft = Pick<NewDraftsState, 'session' | 'problem' | 'machineKey'>;
const emptyDraft = (): OpenedDraft => ({ session: newSessionDraft(), problem: null, machineKey: null });
const pairedComputer = (key: string | null | undefined) => useHostsStore.getState().profiles.find(profile => profile.id === key);

/** The draft as it was when the app last quit, on the computer it was written for. */
function savedDraft(): OpenedDraft {
  let saved;
  try {
    saved = decodeOptionalBoundary(JSON.parse(composerDraftStore.read(SAVED_WORDS).text || 'null'), savedWordsSchema);
  } catch {
    // Unreadable: New opens empty.
  }
  // A computer signed out of or removed takes its words with it.
  if (!saved || !pairedComputer(saved.machineKey)) return emptyDraft();
  const { machineKey = null, mayExistOn, ...words } = saved;
  const session = { ...newSessionDraft(), ...words };
  const tried = pairedComputer(mayExistOn);
  // What Create needs to look for that Session went with the app (attempt.ts), so this doesn't say it will.
  const message = tried && `The Session may already be on ${tried.label}. Look there first: Create makes a new one.`;
  return { session, machineKey, problem: tried && message ? { machineKey: tried.id, message, draft: session, unconfirmed: true } : null };
}

/** The draft as a New that opens now finds it: the demo's or the person's own, back once after a start of the app, and only while its computer is on this phone. */
export function openedDraft(state: NewDraftsState): OpenedDraft {
  const { demo } = useHostsStore.getState();
  if (state.demo !== demo) return demo ? emptyDraft() : savedDraft();
  if (!demo && !state.restored && !written(state.session) && !state.reading) return savedDraft();
  const writtenFor = state.machineKey ?? state.shownKey;
  return demo || !writtenFor || pairedComputer(writtenFor) ? state : emptyDraft();
}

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
  /** How many picks are still being read for the draft. Not in it, as a new draft is a new create (attempt.ts). */
  reading: number;
  /** The words saved before the app last quit are in the draft. */
  restored: boolean;
  /** The draft was written in the demo, and stays there. */
  demo: boolean;
  /** The machine picked for the draft; null until the person picks one. */
  machineKey: string | null;
  /** The machine New last showed, picked or not. */
  shownKey: string | null;
  /** Each New on the stack, by its own key: one can stay under a Session opened from it. */
  news: readonly string[];
  /** The New whose dictation sends itself, once its words are in: that New's next render sends the draft. */
  sendAsked: string | null;
  /** The New that closes as soon as its dictation's words are in: they are kept, and never sent. */
  closing: string | null;
  /** The draft is on its way: edits wait, so the keyboard's last correction can't turn it into another message. */
  sending: boolean;
  problem: SendProblem | null;
  /** The computer has the Pane being made and New only waits for it to show: Close and Back work. */
  mayLeave: boolean;
  patchSession(change: Partial<SessionDraft> | ((draft: SessionDraft) => Partial<SessionDraft>)): void;
  /** A pick began (1) or ended (-1). */
  countReading(by: 1 | -1): void;
  setMachineKey(key: string): void;
  setShownKey(key: string): void;
  /**
   * Puts dictated words into the text as it is now, and asks `from`, the New that recorded them, to
   * send it in the same step. Once that New has closed, or was asked to, they are only kept.
   */
  dictated(from: string, insert: (text: string) => string, send: boolean): void;
  sendTaken(): void;
  setClosing(key: string | null): void;
  entered(key: string): void;
  began(): void;
  /** The Session exists: its draft is done, unless another was begun meanwhile. */
  sent(draft: SessionDraft): void;
  failed(problem: SendProblem): void;
  setMayLeave(mayLeave: boolean): void;
  /** A New closed: what was written waits for the next one, and picks alone are dropped with the last. */
  left(key: string): void;
}

/** The Session being written in New, kept until it is sent, whatever closes the screen. Its words also outlive the app. */
export const useNewDrafts = create<NewDraftsState>(set => ({
  session: newSessionDraft(),
  reading: 0,
  restored: false,
  demo: false,
  machineKey: null,
  shownKey: null,
  news: [],
  sendAsked: null,
  closing: null,
  sending: false,
  problem: null,
  mayLeave: false,
  // The same values leave the same draft, so a create still waiting for its answer keeps its request id.
  patchSession: change => set(state => {
    if (state.sending) return {};
    const session = { ...state.session, ...(typeof change === 'function' ? change(state.session) : change) };
    return (Object.keys(session) as (keyof SessionDraft)[]).every(key => session[key] === state.session[key]) ? {} : { session };
  }),
  countReading: by => set(state => ({ reading: state.reading + by })),
  setMachineKey: machineKey => set({ machineKey }),
  setShownKey: shownKey => set({ shownKey }),
  dictated: (from, insert, send) => set(state => {
    const text = insert(state.session.text);
    return { session: text === state.session.text ? state.session : { ...state.session, text }, ...(send && state.news.includes(from) && state.closing !== from ? { sendAsked: from } : null) };
  }),
  sendTaken: () => set({ sendAsked: null }),
  setClosing: closing => set({ closing }),
  entered: key => set(state => {
    const { session, problem, machineKey } = openedDraft(state);
    const { demo } = useHostsStore.getState();
    return { news: [...state.news, key], session, problem, machineKey, demo, restored: !demo };
  }),
  began: () => set({ sending: true, problem: null }),
  sent: draft => set(state => ({ sending: false, ...(state.session === draft ? { session: newSessionDraft(), machineKey: null } : null) })),
  failed: problem => set({ sending: false, problem }),
  setMayLeave: mayLeave => set({ mayLeave }),
  left: key => set(state => {
    const news = state.news.filter(open => open !== key);
    return {
      news,
      sendAsked: state.sendAsked === key ? null : state.sendAsked,
      closing: state.closing === key ? null : state.closing,
      // A create that may have gone through is kept even with nothing written, while the next New can still look for its Session: an edit ends that.
      ...(news.length > 0 || written(state.session) || state.reading > 0 || (state.problem?.unconfirmed && state.problem.draft === state.session) ? null : { session: newSessionDraft(), machineKey: null, problem: null }),
    };
  }),
}));

useNewDrafts.subscribe(({ session, sending, restored, demo, problem, machineKey, shownKey }) => {
  // The demo keeps nothing.
  if (!restored || demo || useHostsStore.getState().demo) return;
  // On its way, it may be a Session already: an app that ends now doesn't offer it again. A create that failed saves it back.
  const kept = !sending && written({ ...session, images: [], files: [] });
  const { text, name, goal, behavior } = session;
  const words = { text, name, goal, behavior, machineKey: machineKey ?? shownKey ?? undefined, mayExistOn: problem?.unconfirmed ? problem.machineKey : undefined };
  composerDraftStore.update(SAVED_WORDS, kept ? JSON.stringify(words) : '');
});

/** A failure belongs to the computer and the draft it happened with; one that may have gone through stays in view, also in the next New. */
export const shownProblem = ({ problem, session }: Pick<NewDraftsState, 'problem' | 'session'>, machineKey: string): string | undefined => (
  problem?.machineKey === machineKey && (problem.unconfirmed || problem.draft === session) ? problem.message : undefined
);

/** The behavior text to send: Pane's own text, left as it was, leaves the one saved on the computer. */
export const savedBehavior = (text: string): string | undefined => (text === DEFAULT_SESSION_PROFILE ? undefined : text);

export type NewPage = 'main' | 'options' | 'behavior';

/**
 * What Back does: goes up a page, closes New, or nothing while New is held by a create on its way, so its
 * answer still finds New. While a dictation runs it finishes that first, so its words are in the draft.
 */
export function newBack(page: NewPage, held: boolean, dictating: boolean): NewPage | 'close' | 'hold' | 'finish' {
  if (page === 'behavior') return 'options';
  if (page === 'options') return 'main';
  if (held) return 'hold';
  return dictating ? 'finish' : 'close';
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
