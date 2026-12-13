import { createContext, use, useState, type ReactNode } from 'react';

import type { NotifyItem } from '@shared/types/notify';

import { useConnectionPresence } from '@/features/hosts/useConnectionPresence';

import type { AnswerTarget } from './answerInPlace';

/** What is being typed into on a Session's approvals, and which cards are open in its chat. */
interface Answering {
  target: AnswerTarget | null;
  setTarget: (target: AnswerTarget | null) => void;
  opened: ReadonlySet<string>;
  open: (itemId: string) => void;
  /** Whether answers can go now. Read once here: a card that mounts while the computer is away must not start its own grace period. */
  live: boolean;
}

const Context = createContext<Answering | null>(null);

/** Around a Session's tabs, so an answer being typed in its chat is still being typed on its Approvals tab. */
export function AnsweringProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<AnswerTarget | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const { live } = useConnectionPresence();
  const open = (itemId: string) => setOpened(current => new Set([...current, itemId]));
  return <Context value={{ target, setTarget, opened, open, live }}>{children}</Context>;
}

export function useAnsweringState(): Answering {
  const value = use(Context);
  if (!value) throw new Error('An approval card needs AnsweringProvider above it.');
  return value;
}

/** The card opened last in the Session's chat. */
export function useLastOpened(): string | undefined {
  const value = use(Context);
  return value ? [...value.opened].at(-1) : undefined;
}

/** The approval the composer is answering, while it is one of `items` and still waits. Null outside a Session. */
export function useAnswering(items: readonly NotifyItem[]): { item: NotifyItem; target: AnswerTarget; done: () => void } | null {
  const value = use(Context);
  const target = value?.target;
  const item = target && items.find(candidate => candidate.id === target.itemId && candidate.state === 'waiting');
  return item ? { item, target, done: () => value.setTarget(null) } : null;
}
