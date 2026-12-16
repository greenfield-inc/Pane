import { createContext, use, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';

import { Keyboard } from 'react-native';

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
}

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
  // "Send when I stop" is for chats and terminals: an approval goes only when its own Send is pressed.
  const markOf = (card: string) => { const item = itemOf(card); return item && approvalMark(item); };
  /** The draft and the approval as they stood when Send was pressed on a recording; null while none waits. */
  const pressed = useRef<{ draft: ApprovalDraft; mark?: string } | null>(null);
  const voice = useVoiceDictation((words, send) => {
    if (!target) return;
    const asOf = send ? pressed.current : null;
    const before = draftOf(target.card);
    if (words) target.landing.land(addWords(words));
    else target.landing.end();
    if (!asOf) return;
    // That Send was for the card as it looked then, and these words. Anything else on it now, such as a pick that went back, waits for another.
    if (!words) showToast({ message: 'Nothing was heard, so nothing was sent.', duration: UNSENT_MS });
    else if (markOf(target.card) !== asOf.mark) showToast({ message: 'This approval changed, so nothing was sent. Check it and press Send again.', duration: UNSENT_MS });
    else if (!sameDraft(before, asOf.draft) || draftOf(target.card).picks.join('\n') !== asOf.draft.picks.join('\n')) showToast({ message: 'Your answer changed, so it wasn’t sent. Check it and press Send again.', duration: UNSENT_MS });
    else senders.get(target.card)?.at(-1)?.();
  });
  // Refused, thrown away, nothing heard, or this computer left: no words are coming.
  const ended = useEffectEvent(() => target?.landing.end());
  useEffect(() => { if (voice.phase === 'idle') ended(); }, [voice.phase, target]);
  useEffect(() => () => ended(), []);
  const take = (place: LandingPlace) => setTarget({ card: place.card, box: place.box, landing: startLanding(place, () => itemOf(place.card)) });
  const shared: Voice = {
    ...voice,
    start: (mode, confirmMs) => { pressed.current = null; return voice.start(mode, confirmMs); },
    finish: (send = false) => { if (send && target) pressed.current = { draft: draftOf(target.card), mark: markOf(target.card) }; voice.finish(send); },
  };
  return (
    <Context value={{ voice: shared, target, take, senders }}>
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
  const { voice, target, take } = useVoiceContext();
  const here: LandingPlace = { card, box, replaces, asked };
  const name = nameOf(here);
  const mine = target !== null && nameOf(target) === name;
  const leave = useEffectEvent(() => { if (mine) voice.finish(); });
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
