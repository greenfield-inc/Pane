import { createContext, use, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { Keyboard } from 'react-native';

import type { NotifyItem } from '@shared/types/notify';

import { useConnectionPresence } from '@/features/hosts/useConnectionPresence';

import type { AnswerTarget } from './answerInPlace';

/** A question to bring into view: a tap on an unfinished Send asks for it, each tap anew. */
interface Wanted {
  itemId: string;
  at: number;
  tap: number;
}

/** What is being typed into on a Session's Approvals tab, and whether its approvals can be answered now. */
interface Answering {
  target: AnswerTarget | null;
  setTarget: (target: AnswerTarget | null | ((current: AnswerTarget | null) => AnswerTarget | null)) => void;
  wanted: Wanted | null;
  bringIntoView: (itemId: string, at: number) => void;
  /** Whether answers can go now. Read once here: a card that mounts while the computer is away must not start its own grace period. */
  live: boolean;
}

const Context = createContext<Answering | null>(null);

/**
 * Around a Session's tabs, so an answer being typed is still being typed after a look at the chat. Inside
 * another one it adds nothing: the Session's screen has one from before the Session is read.
 */
export function AnsweringProvider({ children }: { children: ReactNode }) {
  const [target, setOpen] = useState<AnswerTarget | null>(null);
  // The answer box goes when its words are used, sent or put aside, and the keyboard with it in the same tap.
  const setTarget: Answering['setTarget'] = next => {
    if (next === null) Keyboard.dismiss();
    setOpen(next);
  };
  const { live } = useConnectionPresence();
  const [wanted, setWanted] = useState<Wanted | null>(null);
  const bringIntoView = (itemId: string, at: number) => setWanted(current => ({ itemId, at, tap: (current?.tap ?? 0) + 1 }));
  if (use(Context)) return children;
  return <Context value={{ target, setTarget, wanted, bringIntoView, live }}>{children}</Context>;
}

export function useAnsweringState(): Answering {
  const value = use(Context);
  if (!value) throw new Error('An approval card needs AnsweringProvider above it.');
  return value;
}

/** What is being typed into, or null when nothing is (or there is no AnsweringProvider above). */
export function useAnswerTarget(): AnswerTarget | null {
  return use(Context)?.target ?? null;
}

/** The question to bring into view, while its approval is one of `items` and still waits. */
export function useWanted(items: readonly NotifyItem[]): { item: NotifyItem; at: number; tap: number } | null {
  const wanted = use(Context)?.wanted;
  const item = wanted && items.find(candidate => candidate.id === wanted.itemId && candidate.state === 'waiting');
  return item ? { item, at: wanted.at, tap: wanted.tap } : null;
}

/** The approval the composer is answering, while it is one of `items` and still waits. Null outside a Session. */
export function useAnswering(items: readonly NotifyItem[]): { item: NotifyItem; target: AnswerTarget; done: () => void } | null {
  const value = use(Context);
  const target = value?.target;
  const item = target && items.find(candidate => candidate.id === target.itemId && candidate.state === 'waiting');
  return item ? { item, target, done: () => value.setTarget(null) } : null;
}

/** Calls `onChange` when the open question being answered is reworded. */
export function useRetitled(item: NotifyItem | undefined, onChange: () => void): void {
  const id = item?.id;
  const title = item?.ui === 'ask' ? item.title : undefined;
  const before = useRef({ id, title });
  const changed = useEffectEvent(onChange);
  useEffect(() => {
    const last = before.current;
    before.current = { id, title };
    if (id === last.id && title !== undefined && last.title !== undefined && title !== last.title) changed();
  }, [id, title]);
}
