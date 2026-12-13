import { createContext, use, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';

import { Keyboard } from 'react-native';

import type { ReplyBoxName } from '@shared/approvalReply';

import { useVoiceDictation } from '@/features/voice/useVoiceDictation';
import { VoiceAudio } from '@/features/voice/VoiceAudio';

import { addBoxWords, clearPick } from '../notify/replyDrafts';

type Voice = ReturnType<typeof useVoiceDictation>;
interface Target { card: string; box: ReplyBoxName }

interface ReplyVoice {
  voice: Voice;
  /** The box the recording, or the last one, is for. */
  target: Target | null;
  take: (target: Target) => void;
  /** Sends a card, by its draft's key: the last one drawn when two screens show it. A card that has gone sends nothing. */
  senders: Map<string, (() => void)[]>;
}

const Context = createContext<ReplyVoice | null>(null);
const nameOf = ({ card, box }: Target) => `${card}/${box}`;

/**
 * Dictation for every approval's reply boxes, above the screens: leaving a card ends its recording
 * and its words still land on that card, though the card has gone.
 */
export function ReplyVoiceProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<Target | null>(null);
  const [senders] = useState(() => new Map<string, (() => void)[]>());
  // "Send when I stop" is for chats and terminals: an approval goes only when its own Send is pressed.
  const asked = useRef(false);
  const voice = useVoiceDictation((words, send) => {
    if (!target) return;
    addBoxWords(target.card, target.box, words);
    if (send && asked.current) senders.get(target.card)?.at(-1)?.();
  });
  const shared: Voice = {
    ...voice,
    start: (mode, confirmMs) => { asked.current = false; return voice.start(mode, confirmMs); },
    finish: (send = false) => { if (send) asked.current = true; voice.finish(send); },
  };
  return (
    <Context value={{ voice: shared, target, take: setTarget, senders }}>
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

/** One box's dictation: idle unless the recording is its own. Starting one takes the pick off question `replaces`. */
export function useReplyVoice(card: string, box: ReplyBoxName, replaces?: number): Voice {
  const { voice, target, take } = useVoiceContext();
  const here: Target = { card, box };
  const name = nameOf(here);
  const mine = target !== null && nameOf(target) === name;
  const leave = useEffectEvent(() => { if (mine) voice.finish(); });
  useEffect(() => () => leave(), [name]);
  const claim = () => {
    if (voice.phase !== 'idle') return;
    take(here);
    if (replaces !== undefined) clearPick(card, replaces);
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
