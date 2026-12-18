import { createContext, use, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';

import * as Clipboard from 'expo-clipboard';
import { AppState, Keyboard } from 'react-native';

import { ScreenFocus } from '@/daemon/screenFocus';
import { ColumnActive } from '@/features/controller/focusContext';

import { sameDraft, type ApprovalDraft, type ReplyBoxName } from '@shared/approvalReply';

import type { NotifyItem } from '@shared/types/notify';

import { useVoiceDictation, type ReadAgain } from '@/features/voice/useVoiceDictation';
import { VoiceAudio } from '@/features/voice/VoiceAudio';
import { failureMessage, showToast } from '@/ui/toast';

import { useCardItem, useItemOfCard } from '../notify/hooks';
import { addWords, draftOf, startLanding, type Landing, type LandingPlace } from '../notify/replyDrafts';
import { approvalMark } from './heldRows';

type Voice = ReturnType<typeof useVoiceDictation>;
/** `at`: the question on screen when the recording started, so a way back lands on it. */
interface Target { card: string; box: ReplyBoxName; at: number; landing: Landing }
/** Where an answer box's round button sits on screen, so the floating one takes its place, and the box's top edge, which another recording's button rises above. */
export interface Anchor { x: number; y: number; width: number; height: number; boxTop?: number }

interface ReplyVoice {
  voice: Voice;
  /** The box the recording, or the last one, is for. */
  target: Target | null;
  /** A recording for `place` starts now. */
  take: (place: LandingPlace, at: number) => void;
  /** Each card's senders that are drawn, by its draft's key. */
  senders: Map<string, (() => void)[]>;
  /** Ends the recording and, once its words are in, calls `sender`: the Send that was pressed, only while it is still drawn. */
  finishAndSend: (sender: () => void) => void;
  /** How many approvals on screen show each card (`useHeldVoice`). */
  holds: ReadonlyMap<string, number>;
  showHold: (card: string, by: 1 | -1) => void;
  /** How many answer boxes on screen dock each box's round button (`useRecordingDock`). */
  onScreen: ReadonlyMap<string, number>;
  showOnScreen: (name: string, by: 1 | -1) => void;
  /** How many recording rows on screen sit where the floating button would (`useRecordingBar`). */
  bars: number;
  showBar: (by: 1 | -1) => void;
  /** How many approval bottom bars (Next, Send) are on screen (`useFooterBar`). */
  footers: number;
  showFooter: (by: 1 | -1) => void;
  /** What a tap on the docked round button does, by box: the box's own Use. */
  dockPress: Map<string, () => void>;
  /** How a screen over an approval (its open file) steps back to it, by card. */
  exits: Map<string, () => void>;
  anchors: ReadonlyMap<string, Anchor>;
  setAnchor: (name: string, anchor: Anchor) => void;
  /** Ends the recording from afar: its words go in, with a note saying where. */
  finishAway: () => void;
  /** When words last went into each card, and the box they went into. */
  added: ReadonlyMap<string, Added>;
  /** The last card whose reply was asked to open, counted so each ask is new, with the box and question to open. */
  opening: { card: string; count: number; box: ReplyBoxName; at?: number } | null;
  openReply: (card: string, at?: number, box?: ReplyBoxName) => void;
  /** Runs `then` once no recording is left: at once, or after the one going on has ended and its words are in. */
  afterWords: (then: () => void) => void;
  /**
   * Runs `then` with the words of the card's recording and the box they went into once they are in,
   * or at once with none when the card isn't recording. Returns a call that withdraws `then`.
   */
  wordsFirst: (card: string, then: (words: string, box: ReplyBoxName) => void) => () => void;
}
/**
 * A step waiting for the recording to end. `holds`: it needs the words, so a failed transcription
 * keeps it for Retry instead of running it without them. `withdrawn`: taken back (Cancel), so it never runs, even after Retry.
 */
interface Waiting { then: (words: string, box: ReplyBoxName) => void; holds: boolean; withdrawn?: boolean }
interface Added { at: number; box: ReplyBoxName }

const Context = createContext<ReplyVoice | null>(null);
/** Long enough to read why a Send didn't go. */
const UNSENT_MS = 5000;
const nameOf = ({ card, box }: LandingPlace) => `${card}/${box}`;
/** `counts` with `key`'s count moved by `by`, and the key gone at zero. */
function counted(counts: ReadonlyMap<string, number>, key: string, by: 1 | -1): ReadonlyMap<string, number> {
  const next = new Map(counts);
  const count = (next.get(key) ?? 0) + by;
  if (count > 0) next.set(key, count);
  else next.delete(key);
  return next;
}
/** The approval, once it no longer waits for an answer: answered here or elsewhere, closed, or expired. */
const settledItem = (item: NotifyItem | undefined): NotifyItem | null => (item && item.state !== 'waiting' ? item : null);

/** Words that can no longer go with their approval stay in a toast, until the person copies or dismisses them. */
function keepToCopy(item: NotifyItem, words: string): void {
  showToast({
    message: `“${item.title}” ${item.state === 'expired' ? 'was closed' : 'was already answered'}, so your words weren’t sent: “${words}”`,
    duration: 0,
    action: { label: 'Copy', onPress: () => void Clipboard.setStringAsync(words).catch(() => undefined) },
    keep: true,
  });
}

/**
 * Dictation for every approval's reply boxes, above the screens: a recording carries on while the
 * person reads the approval's parts and files, other approvals and other screens, and its words land
 * on its card wherever the person is when it stops.
 */
export function ReplyVoiceProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<Target | null>(null);
  const itemOf = useItemOfCard();
  const [senders] = useState(() => new Map<string, (() => void)[]>());
  const [holds, setHolds] = useState<ReadonlyMap<string, number>>(new Map());
  const [added, setAdded] = useState<ReadonlyMap<string, Added>>(new Map());
  const [opening, setOpening] = useState<ReplyVoice['opening']>(null);
  /** What waits for the recording to end (`afterWords`, `wordsFirst`). */
  const waiting = useRef<Waiting[]>([]);
  /** Why the recording that just ended could not be read, and how to read it again. */
  const lost = useRef<{ message: string; again: ReadAgain | null } | null>(null);
  /** The words the recording that just ended put in. */
  const heard = useRef('');
  /** The card whose words, once in, get a note: they were stopped away from its reply box. */
  const noted = useRef<string | null>(null);
  // "Send when I stop" is for chats and terminals: an approval goes only when its own Send is pressed.
  const markOf = (card: string) => { const item = itemOf(card); return item && approvalMark(item); };
  /** The draft and the approval as they stood when Send was pressed on a recording, and that Send; null while none waits. */
  const pressed = useRef<{ draft: ApprovalDraft; mark?: string; sender: () => void } | null>(null);
  const [onScreen, setOnScreen] = useState<ReadonlyMap<string, number>>(new Map());
  const [bars, setBars] = useState(0);
  const [showBar] = useState(() => (by: 1 | -1) => setBars(before => Math.max(0, before + by)));
  const [footers, setFooters] = useState(0);
  const [showFooter] = useState(() => (by: 1 | -1) => setFooters(before => Math.max(0, before + by)));
  const [dockPress] = useState(() => new Map<string, () => void>());
  const [exits] = useState(() => new Map<string, () => void>());
  const [anchors, setAnchors] = useState<ReadonlyMap<string, Anchor>>(new Map());
  // Kept for the provider's life, so the effects that call them run only when what they show changes.
  const [showOnScreen] = useState(() => (name: string, by: 1 | -1) => setOnScreen(before => counted(before, name, by)));
  const [showHold] = useState(() => (card: string, by: 1 | -1) => setHolds(before => counted(before, card, by)));
  const [setAnchor] = useState(() => (name: string, anchor: Anchor) => setAnchors(before => {
    const last = before.get(name);
    return last && last.x === anchor.x && last.y === anchor.y && last.width === anchor.width && last.height === anchor.height && last.boxTop === anchor.boxTop ? before : new Map(before).set(name, anchor);
  }));
  /**
   * Words read again (Retry, Undo) go where their recording was for. `sends`: an answer or close
   * held for them goes next, so no note says they are unsent. Says whether they went in.
   */
  const landAgain = useEffectEvent((place: LandingPlace, words: string, sends: boolean): boolean => {
    const item = itemOf(place.card);
    if (!words) {
      showToast({ message: sends ? 'Nothing was heard in that recording, so nothing was sent.' : 'Nothing was heard in that recording.' });
      return false;
    }
    const done = settledItem(item);
    if (done) {
      keepToCopy(done, words);
      return false;
    }
    startLanding(place).land(addWords(words));
    setAdded(before => new Map(before).set(place.card, { at: Date.now(), box: place.box }));
    if (!sends && !onScreen.has(nameOf(place))) showToast({ message: `Added to your reply on “${item?.title ?? 'the approval'}”. Not sent.` });
    return true;
  });
  /** Reads a recording's words again, then runs `after` with them; a failure says so, with Retry while the clip is kept. */
  const readAgain = (place: LandingPlace, again: ReadAgain, after?: (words: string) => void) => {
    again().then(words => { if (landAgain(place, words, after !== undefined)) after?.(words); }, (cause: unknown) => failedAway(place, cause, again, after));
  };
  /** `after`: the answer or close that waited for these words, which goes only once they are read. */
  const failedAway = (place: LandingPlace, cause: unknown, again: ReadAgain | null, after?: (words: string) => void) => {
    const failed = failureMessage(`Couldn’t read your reply to “${itemOf(place.card)?.title ?? 'the approval'}”`, cause);
    showToast({
      message: after ? `${failed} Nothing was sent${again ? ': Retry reads it again, then sends.' : '.'}` : failed,
      tone: 'danger',
      action: again ? { label: 'Retry', onPress: () => readAgain(place, again, after) } : undefined,
      keep: true,
    });
  };
  // Said once the recording has settled, where the person is: what waited for it decides how.
  const onFailed = useEffectEvent((message: string, again: ReadAgain | null) => { lost.current = { message, again }; });
  // The × in its box or Discard on the floating button: Undo reads its words after all.
  const onDiscarded = useEffectEvent((again: ReadAgain) => {
    if (!target) return;
    const place: LandingPlace = { card: target.card, box: target.box };
    showToast({ message: 'Recording discarded.', action: { label: 'Undo', onPress: () => readAgain(place, again) }, keep: true });
  });
  // A reply is dictated while its approval and files are read in silence, so only the 15-minute limit ends it on its own.
  const voice = useVoiceDictation((words, send) => {
    if (!target) return;
    const asOf = send ? pressed.current : null;
    const before = draftOf(target.card);
    const done = settledItem(itemOf(target.card));
    if (words && done) {
      // Answered on the computer, by Autopilot or another phone, or closed, while this recorded.
      target.landing.end();
      noted.current = null;
      keepToCopy(done, words);
      return;
    }
    if (words) {
      heard.current = words;
      target.landing.land(addWords(words));
      setAdded(before => new Map(before).set(target.card, { at: Date.now(), box: target.box }));
      if (noted.current === target.card) showToast({ message: `Added to your reply on “${itemOf(target.card)?.title ?? 'the approval'}”. Not sent.` });
    } else target.landing.end();
    noted.current = null;
    if (!asOf) return;
    // That Send was for the card as it looked then, and these words. Anything else on it now, such as a pick that went back, waits for another.
    if (!words) showToast({ message: 'Nothing was heard, so nothing was sent.', duration: UNSENT_MS });
    else if (markOf(target.card) !== asOf.mark) showToast({ message: 'This approval changed, so nothing was sent. Check it and press Send again.', duration: UNSENT_MS });
    else if (!sameDraft(before, asOf.draft) || draftOf(target.card).picks.join('\n') !== asOf.draft.picks.join('\n')) showToast({ message: 'Your answer changed, so it wasn’t sent. Check it and press Send again.', duration: UNSENT_MS });
    // Only the Send that was pressed: one that went with its form (a close started, or cancelled) sends nothing.
    else if (senders.get(target.card)?.includes(asOf.sender)) asOf.sender();
  }, { stopsOnSilence: false, onFailed: (message, again) => onFailed(message, again), onDiscarded: again => onDiscarded(again) });
  // Refused, thrown away, nothing heard, or this computer left: no words are coming.
  const ended = useEffectEvent(() => target?.landing.end());
  const settled = useEffectEvent(() => {
    ended();
    const queued = waiting.current.splice(0);
    const words = heard.current;
    heard.current = '';
    const failure = lost.current;
    lost.current = null;
    const box = target?.box ?? 'reply';
    if (failure && target) {
      // An answer or close that waited for these words never goes without them: it waits for Retry.
      const place: LandingPlace = { card: target.card, box };
      const held = queued.filter(step => step.holds);
      const after = held.length > 0 ? (found: string) => { for (const step of held) if (!step.withdrawn) step.then(found, box); } : undefined;
      // With nothing waiting, a box on screen says why itself.
      if (after || !onScreen.has(nameOf(place))) failedAway(place, new Error(failure.message), failure.again, after);
    }
    for (const step of queued) if (!failure || !step.holds) step.then(words, box);
  });
  useEffect(() => { if (voice.phase === 'idle') settled(); }, [voice.phase, target]);
  useEffect(() => () => ended(), []);
  // Home or the lock ends a recording and keeps its words: it never picks up again without a fresh press.
  // One still starting is left alone, since Android's microphone prompt also sends the app to the background.
  const away = useEffectEvent(() => { if (voice.phase === 'listening') voice.finish(); });
  useEffect(() => {
    const change = AppState.addEventListener('change', state => { if (state === 'background') away(); });
    return () => change.remove();
  }, []);
  // A recording that began listening while the app was away ends as it does.
  useEffect(() => { if (voice.phase === 'listening' && AppState.currentState === 'background') away(); }, [voice.phase]);
  // Its approval stopped waiting while it records: it ends now, and its words are kept to copy.
  // Read from this render's snapshot, so the answer arriving redraws this and ends the recording.
  const targetItem = useCardItem(target?.card ?? null);
  const orphaned = voice.phase === 'listening' && settledItem(targetItem) !== null;
  const end = useEffectEvent(() => voice.finish());
  useEffect(() => { if (orphaned) end(); }, [orphaned]);
  /** Ends the recording from afar: its words go in, with a note saying where. */
  const finishAway = () => {
    if (voice.phase === 'idle') return;
    if (target) noted.current = target.card;
    voice.finish();
  };
  const take = (place: LandingPlace, at: number) => setTarget({ card: place.card, box: place.box, at, landing: startLanding(place) });
  const shared: Voice = {
    ...voice,
    start: (mode, confirmMs) => { pressed.current = null; noted.current = null; heard.current = ''; return voice.start(mode, confirmMs); },
  };
  const finishAndSend = (sender: () => void) => {
    if (target) pressed.current = { draft: draftOf(target.card), mark: markOf(target.card), sender };
    voice.finish(true);
  };
  return (
    <Context value={{
      voice: shared, target, take, senders, finishAndSend, holds, showHold, added, opening, onScreen, anchors, showOnScreen, setAnchor, bars, showBar, footers, showFooter, dockPress, exits,
      finishAway,
      openReply: (card, at, box) => setOpening(before => ({ card, count: (before?.count ?? 0) + 1, box: box ?? added.get(card)?.box ?? 'reply', at })),
      afterWords: then => {
        if (voice.phase === 'idle') return then();
        waiting.current.push({ then: () => then(), holds: false });
        finishAway();
      },
      wordsFirst: (card, then) => {
        if (voice.phase === 'idle' || target?.card !== card) {
          then('', 'reply');
          return () => undefined;
        }
        const step: Waiting = { then, holds: true };
        waiting.current.push(step);
        voice.finish();
        return () => {
          step.withdrawn = true;
          waiting.current = waiting.current.filter(other => other !== step);
        };
      },
    }}>
      {voice.audio ? <VoiceAudio {...voice.audio} /> : null}
      {children}
    </Context>
  );
}

function useVoiceContext(): ReplyVoice {
  const shared = use(Context);
  if (!shared) throw new Error('A reply box needs ReplyVoiceProvider above it.');
  return shared;
}

/**
 * A card's dictation, whichever of the `boxes` it shows is being dictated into. `deliver` sends the
 * card; `finishAndSend` ends the recording and calls it once the words are in, or is false when
 * there is none to wait for.
 */
export function useCardVoice(card: string, boxes: readonly ReplyBoxName[], deliver: () => void): { phase: Voice['phase']; finishAndSend: () => boolean } {
  const { voice, target, senders, finishAndSend } = useVoiceContext();
  const send = useEffectEvent(deliver);
  const own = useRef<(() => void) | null>(null);
  useEffect(() => {
    const sender = () => send();
    own.current = sender;
    senders.set(card, [...senders.get(card) ?? [], sender]);
    return () => { senders.set(card, (senders.get(card) ?? []).filter(other => other !== sender)); };
  }, [card, senders]);
  const phase = target?.card === card && boxes.includes(target.box) ? voice.phase : 'idle';
  return {
    phase,
    finishAndSend: () => {
      if (phase === 'idle' || !own.current) return false;
      finishAndSend(own.current);
      return true;
    },
  };
}

/**
 * One box's dictation: idle unless the recording is its own. Starting one starts a landing (`startLanding`).
 * The recording outlives the box: only ✓, ×, Send, the box's own close or the app leaving the screen end it.
 * `at` is the question on screen, where a way back to the recording lands.
 */
export function useReplyVoice(card: string, box: ReplyBoxName, at = 0): Voice {
  const { voice, target, take } = useVoiceContext();
  const here: LandingPlace = { card, box };
  const name = nameOf(here);
  const mine = target !== null && nameOf(target) === name;
  const claim = () => {
    if (voice.phase !== 'idle') return;
    take(here, at);
    // The heard words take the text field's place. Closed while that still has focus: Android leaves its keyboard up over them after.
    Keyboard.dismiss();
  };
  return {
    ...voice,
    phase: mine ? voice.phase : 'idle',
    preview: mine ? voice.preview : '',
    error: mine ? voice.error : null,
    // One recording at a time: another box's mic waits.
    recordingElsewhere: voice.recordingElsewhere || (!mine && voice.phase !== 'idle'),
    start: (mode, confirmMs) => { claim(); return voice.start(mode, confirmMs); },
    toggle: () => { claim(); if (mine && voice.phase === 'listening') voice.finish(); else void voice.start(); },
    hold: () => { claim(); voice.hold(); },
    release: () => { if (mine) voice.release(); },
    finish: () => { if (mine) voice.finish(); },
    cancel: () => { if (mine) voice.cancel(); },
  };
}

/** Whether the screen around this is the one in view: not under another screen, nor a card parked beside the deck's. */
function useInView(): boolean {
  return use(ScreenFocus) && use(ColumnActive);
}

/**
 * The approval on screen: its mic may start a recording (`useApprovalVoice`), and a way back to its
 * recording opens its reply box in place (`useBackToRecording`).
 */
export function useHeldVoice(card: string): void {
  const { showHold } = useVoiceContext();
  const shown = useInView();
  useEffect(() => {
    if (!shown) return undefined;
    showHold(card, 1);
    return () => showHold(card, -1);
  }, [card, showHold, shown]);
}

/**
 * The answer box on screen for this box: while it records, the floating round button sits in its
 * corner (at the spot `useRecordingAnchor` reports) and a tap on it is `press`, the box's own Use.
 * Another box's recording carries on; its button rises above this box.
 */
export function useRecordingDock(card: string, box: ReplyBoxName, press: () => void): void {
  const { showOnScreen, dockPress } = useVoiceContext();
  const name = nameOf({ card, box });
  const shown = useInView();
  const pressNow = useEffectEvent(press);
  useEffect(() => {
    if (!shown) return undefined;
    showOnScreen(name, 1);
    const handler = () => pressNow();
    dockPress.set(name, handler);
    return () => {
      if (dockPress.get(name) === handler) dockPress.delete(name);
      showOnScreen(name, -1);
    };
  }, [name, shown, showOnScreen, dockPress]);
}

/**
 * A recording row on screen near the bottom (a file opened from the approval): the floating button
 * rises above it. `exit` leaves that screen, so the button's way back lands on the approval under it.
 */
export function useRecordingBar(card: string, shows: boolean, exit?: () => void): void {
  const { showBar, exits } = useVoiceContext();
  const shown = useInView() && shows;
  const leave = useEffectEvent(() => exit?.());
  const leaves = exit !== undefined;
  useEffect(() => {
    if (!shown) return undefined;
    showBar(1);
    const handler = () => leave();
    if (leaves) exits.set(card, handler);
    return () => {
      if (exits.get(card) === handler) exits.delete(card);
      showBar(-1);
    };
  }, [card, shown, leaves, showBar, exits]);
}

/** An approval's bottom bar on screen (Next, Send): away from its approval, the floating button rises above it. */
export function useFooterBar(): void {
  const showFooter = use(Context)?.showFooter;
  const shown = use(ScreenFocus);
  useEffect(() => {
    if (!shown || !showFooter) return undefined;
    showFooter(1);
    return () => showFooter(-1);
  }, [shown, showFooter]);
}

/**
 * Tells the floating button where this box's round button is, so it appears in the same place. Only
 * a box in view tells: one on a card parked beside the deck sits off screen.
 */
export function useRecordingAnchor(card: string, box: ReplyBoxName): (anchor: Anchor) => void {
  const { setAnchor } = useVoiceContext();
  const shown = useInView();
  return anchor => { if (shown) setAnchor(nameOf({ card, box }), anchor); };
}

/**
 * The reply recording going on, if any, for the floating button. `docked`: its answer box is on
 * screen, and a tap is that box's Use. `home`: its approval is on screen, so the button may keep its
 * box's spot. `raised`: another box, a recording row or, away from its approval, another's bottom
 * bar sits where the button would, so it rises above them. `heard`: the words so far, when the
 * transcription streams. `back` opens the reply box on the approval under the screen
 * in view and returns true, or returns false when no such approval is mounted, for the caller to open it.
 * `since` tells one recording from the next, so a menu opened on one never acts on another.
 */
export function useReplyRecording(): {
  card: string; title: string; itemId: string | null; phase: Voice['phase']; since: number; docked: boolean; home: boolean; raised: boolean; anchor: Anchor | null; heard: string;
  /** The round button of another answer box on screen, which this one rises above. */
  over: Anchor | null;
  press: () => void; back: () => boolean; stop: () => void; discard: () => void;
} | null {
  const { voice, target, onScreen, bars, footers, anchors, holds, exits, dockPress, openReply, finishAway } = useVoiceContext();
  const itemOf = useItemOfCard();
  if (!target || voice.phase === 'idle') return null;
  const item = itemOf(target.card);
  const name = nameOf(target);
  const docked = onScreen.has(name);
  const other = [...onScreen.keys()].find(key => key !== name);
  const home = holds.has(target.card);
  return {
    card: target.card,
    title: item?.title ?? 'the approval',
    itemId: item?.id ?? null,
    phase: voice.phase,
    since: voice.startedAt,
    docked,
    home,
    raised: bars > 0 || other !== undefined || (!home && footers > 0),
    heard: voice.preview,
    over: other === undefined ? null : anchors.get(other) ?? null,
    anchor: anchors.get(name) ?? null,
    press: () => dockPress.get(name)?.(),
    back: () => {
      const exit = exits.get(target.card);
      if (!exit && !holds.has(target.card)) return false;
      openReply(target.card, target.at, target.box);
      exit?.();
      return true;
    },
    stop: finishAway,
    discard: () => voice.cancel(),
  };
}

/** The question a recording into this card started on, while it goes on; else null. */
export function useRecordingQuestion(card: string): number | null {
  const { voice, target } = useVoiceContext();
  return target?.card === card && voice.phase !== 'idle' ? target.at : null;
}

/** When dictated words last went into the card, or null before any did. */
export function useWordsAdded(card: string): number | null {
  return useVoiceContext().added.get(card)?.at ?? null;
}

/** Asks the approval to show its reply box, from wherever its words were dictated. */
export function useOpenReply(card: string): () => void {
  const { openReply } = useVoiceContext();
  return () => openReply(card);
}

/** Calls `onOpen` with the box the card's words last went into and the question to show, each time its reply is asked to open (`useOpenReply`). */
export function useReplyOpening(card: string, onOpen: (box: ReplyBoxName, at?: number) => void): void {
  const { opening } = useVoiceContext();
  const open = useEffectEvent(() => onOpen(opening?.box ?? 'reply', opening?.at));
  const count = opening?.card === card ? opening.count : 0;
  const [seen] = useState(count);
  useEffect(() => { if (count > seen) open(); }, [count, seen]);
}

/**
 * Runs a step once any recording has ended and its words are in: switching to another computer
 * closes this one's dictation, which would lose words still being read.
 */
export function useAfterWords(): (then: () => void) => void {
  // Signed out there is no dictation to wait for.
  return use(Context)?.afterWords ?? (then => then());
}

/**
 * Runs a step that ends a card's approval (a one-tap answer, Close now, Close with a message) with
 * the words of the card's recording: it ends first, and the step gets its words once they are in.
 */
export function useWordsFirst(): ReplyVoice['wordsFirst'] {
  return use(Context)?.wordsFirst ?? ((_card, then) => { then('', 'reply'); return () => undefined; });
}

/** A one-tap answer on `card`: a recording into it ends first, and the reply its words went into goes with the picks. */
export function usePicksWithWords(card: string, sendPicks: (picks: string[], text: string) => void): (picks: string[]) => void {
  const wordsFirst = useWordsFirst();
  // Words dictated into another box (a close's message) go with the reply, since sending clears the whole draft.
  return picks => void wordsFirst(card, (words, box) => sendPicks(picks, !words ? '' : box === 'reply' ? draftOf(card).text : [draftOf(card).text.trim(), words].filter(Boolean).join(' ')));
}

/** The box this card is being dictated into now, or null when it isn't. */
export function useLiveBox(card: string): ReplyBoxName | null {
  const { voice, target } = useVoiceContext();
  return target?.card === card && voice.phase !== 'idle' ? target.box : null;
}

/** The approval's recording, whichever of its boxes it is in; with none, a new one goes into its reply box. */
export function useApprovalVoice(card: string): Voice {
  const { voice, target, holds } = useVoiceContext();
  const own = useReplyVoice(card, useLiveBox(card) ?? 'reply');
  // Only an approval on screen, or under its open file, starts one: the deck keeps its neighbours mounted out of sight.
  const shown = () => holds.has(card);
  return {
    ...own,
    // A recording in another of its boxes that failed still says why here.
    error: target?.card === card ? voice.error : own.error,
    start: (mode, confirmMs) => (shown() ? own.start(mode, confirmMs) : Promise.resolve(null)),
    toggle: () => { if (shown()) own.toggle(); },
    hold: () => { if (shown()) own.hold(); },
  };
}
