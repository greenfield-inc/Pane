import { createContext, use, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';

import { AppState, Keyboard } from 'react-native';

import { sameDraft, type ApprovalDraft, type ReplyBoxName } from '@shared/approvalReply';

import { useVoiceDictation } from '@/features/voice/useVoiceDictation';
import { VoiceAudio } from '@/features/voice/VoiceAudio';
import { showToast } from '@/ui/toast';

import { useItemOfCard } from '../notify/hooks';
import { addWords, draftOf, startLanding, type Landing, type LandingPlace } from '../notify/replyDrafts';
import { approvalMark } from './heldRows';

type Voice = ReturnType<typeof useVoiceDictation>;
interface Target { card: string; box: ReplyBoxName; landing: Landing }

interface ReplyVoice {
  voice: Voice;
  /** The box the recording, or the last one, is for. */
  target: Target | null;
  /** A recording for `place` starts now. */
  take: (place: LandingPlace) => void;
  /** Sends a card, by its draft's key: the last one drawn when two screens show it. A card that has gone sends nothing. */
  senders: Map<string, (() => void)[]>;
  /** How many open approvals hold each card's recording (`useHeldVoice`). */
  holds: Map<string, number>;
  /** The last open approval of `card` has gone: its recording ends, with a note once its words are in. */
  letGo: (card: string) => void;
  /** When words last went into each card, and the box they went into. */
  added: ReadonlyMap<string, Added>;
  /** The last card whose reply was asked to open, counted so each ask is new, with the box to open. */
  opening: { card: string; count: number; box: ReplyBoxName } | null;
  openReply: (card: string) => void;
  /** Runs `then` once no recording is left: at once, or after the one going on has ended and its words are in. */
  afterWords: (then: () => void) => void;
}
interface Added { at: number; box: ReplyBoxName }

const Context = createContext<ReplyVoice | null>(null);
/** Long enough to read why a Send didn't go. */
const UNSENT_MS = 5000;
const nameOf = ({ card, box }: LandingPlace) => `${card}/${box}`;

/**
 * Dictation for every approval's reply boxes, above the screens: leaving a card ends its recording
 * and its words still land on that card, though the card has gone.
 */
export function ReplyVoiceProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<Target | null>(null);
  const itemOf = useItemOfCard();
  const [senders] = useState(() => new Map<string, (() => void)[]>());
  const [holds] = useState(() => new Map<string, number>());
  const [added, setAdded] = useState<ReadonlyMap<string, Added>>(new Map());
  const [opening, setOpening] = useState<ReplyVoice['opening']>(null);
  /** What waits for the recording to end (`afterWords`). */
  const waiting = useRef<(() => void) | null>(null);
  /** The card whose words, once in, get a note: they went in after the person left its approval. */
  const noted = useRef<string | null>(null);
  // "Send when I stop" is for chats and terminals: an approval goes only when its own Send is pressed.
  const markOf = (card: string) => { const item = itemOf(card); return item && approvalMark(item); };
  /** The draft and the approval as they stood when Send was pressed on a recording; null while none waits. */
  const pressed = useRef<{ draft: ApprovalDraft; mark?: string } | null>(null);
  const voice = useVoiceDictation((words, send) => {
    if (!target) return;
    const asOf = send ? pressed.current : null;
    const before = draftOf(target.card);
    if (words) {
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
    else senders.get(target.card)?.at(-1)?.();
  });
  // Refused, thrown away, nothing heard, or this computer left: no words are coming.
  const ended = useEffectEvent(() => target?.landing.end());
  const settled = useEffectEvent(() => {
    ended();
    const then = waiting.current;
    waiting.current = null;
    then?.();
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
  const letGo = useEffectEvent((card: string) => {
    if (target?.card !== card || voice.phase === 'idle') return;
    noted.current = card;
    voice.finish();
  });
  const take = (place: LandingPlace) => setTarget({ card: place.card, box: place.box, landing: startLanding(place, () => itemOf(place.card)) });
  const shared: Voice = {
    ...voice,
    start: (mode, confirmMs) => { pressed.current = null; noted.current = null; return voice.start(mode, confirmMs); },
    finish: (send = false) => { if (send && target) pressed.current = { draft: draftOf(target.card), mark: markOf(target.card) }; voice.finish(send); },
  };
  return (
    <Context value={{
      voice: shared, target, take, senders, holds, added, opening,
      letGo,
      openReply: card => setOpening(before => ({ card, count: (before?.count ?? 0) + 1, box: added.get(card)?.box ?? 'reply' })),
      afterWords: then => {
        if (voice.phase === 'idle') return then();
        waiting.current = then;
        if (target) noted.current = target.card;
        voice.finish();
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
  const { voice, target, senders } = useVoiceContext();
  const send = useEffectEvent(deliver);
  useEffect(() => {
    const sender = () => send();
    senders.set(card, [...senders.get(card) ?? [], sender]);
    return () => { senders.set(card, (senders.get(card) ?? []).filter(other => other !== sender)); };
  }, [card, senders]);
  const phase = target?.card === card && boxes.includes(target.box) ? voice.phase : 'idle';
  return {
    phase,
    finishAndSend: () => {
      if (phase === 'idle') return false;
      voice.finish(true);
      return true;
    },
  };
}

/** One box's dictation: idle unless the recording is its own. Starting one starts a landing (`startLanding`). */
export function useReplyVoice(card: string, box: ReplyBoxName, replaces?: number, asked?: string): Voice {
  const { voice, target, take, holds } = useVoiceContext();
  const here: LandingPlace = { card, box, replaces, asked };
  const name = nameOf(here);
  const mine = target !== null && nameOf(target) === name;
  // An approval that is still open keeps it going: the box went with a part, or under a file opened over it.
  const leave = useEffectEvent(() => { if (mine && !holds.has(card)) voice.finish(); });
  useEffect(() => () => leave(), [name]);
  const claim = () => {
    if (voice.phase !== 'idle') return;
    take(here);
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

/**
 * While an approval is open, its recording outlives the box it started in: the person can read its
 * other parts and files. Leaving the approval ends it, and its words go in with a note saying so.
 */
export function useHeldVoice(card: string): void {
  const { holds, letGo } = useVoiceContext();
  useEffect(() => {
    holds.set(card, (holds.get(card) ?? 0) + 1);
    return () => {
      const left = (holds.get(card) ?? 1) - 1;
      if (left > 0) holds.set(card, left);
      else {
        holds.delete(card);
        letGo(card);
      }
    };
  }, [card, holds]);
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

/** Calls `onOpen` with the box the card's words last went into, each time its reply is asked to open (`useOpenReply`). */
export function useReplyOpening(card: string, onOpen: (box: ReplyBoxName) => void): void {
  const { opening } = useVoiceContext();
  const open = useEffectEvent(() => onOpen(opening?.box ?? 'reply'));
  const count = opening?.card === card ? opening.count : 0;
  const [seen] = useState(count);
  useEffect(() => { if (count > seen) open(); }, [count, seen]);
}

/**
 * Runs a step once any recording has ended and its words are in: switching to another computer
 * closes this one's dictation, which would lose words still being read.
 */
export function useAfterWords(): (then: () => void) => void {
  return useVoiceContext().afterWords;
}

/** The box this card is being dictated into now, or null when it isn't. */
export function useLiveBox(card: string): ReplyBoxName | null {
  const { voice, target } = useVoiceContext();
  return target?.card === card && voice.phase !== 'idle' ? target.box : null;
}

/** The approval's recording, whichever of its boxes it is in; with none, a new one goes into its reply box. */
export function useApprovalVoice(card: string, asked?: string): Voice {
  const { voice, target, holds } = useVoiceContext();
  const own = useReplyVoice(card, useLiveBox(card) ?? 'reply', undefined, asked);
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
