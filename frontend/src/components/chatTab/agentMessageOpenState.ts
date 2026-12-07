import { useCallback, useState, useSyncExternalStore } from 'react';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';

/**
 * Which agent-message cards the person opened or closed (T-133), by tab and M-n, so a card keeps
 * its state across re-renders, tab switches and reloads. Only the person's choices are kept: a card
 * nobody touched shows its default (own workers' messages collapsed, everyone else's open; any card
 * collapses, T-139).
 * Browser storage is a convenience: when it is unavailable, choices last until the window reloads.
 */

const KEY = 'pane.chat.agentMessageOpen';
/** The newest choices kept; older ones fall back to their card's default. */
const LIMIT = 500;

type Choices = Map<string, boolean>;

function storage(): Storage | undefined {
  try { return window.localStorage; } catch { return undefined; }
}

function read(): Choices {
  try {
    const raw = storage()?.getItem(KEY);
    return raw ? new Map(Object.entries(decodeBoundary(JSON.parse(raw), boundary.record(boundary.boolean)))) : new Map();
  } catch { return new Map(); }
}

let choices: Choices | undefined;
const listeners = new Set<() => void>();

function current(): Choices {
  choices ??= read();
  return choices;
}

const keyOf = (panelId: string, ref: string) => `${panelId}:${ref}`;

export function setAgentMessageOpen(panelId: string, ref: string, open: boolean): void {
  const next = new Map(current());
  const key = keyOf(panelId, ref);
  // Re-inserted last, so the newest choices survive the limit.
  next.delete(key);
  next.set(key, open);
  for (const oldest of next.keys()) {
    if (next.size <= LIMIT) break;
    next.delete(oldest);
  }
  choices = next;
  try { storage()?.setItem(KEY, JSON.stringify(Object.fromEntries(next))); } catch { /* kept for this window only */ }
  listeners.forEach(listener => listener());
}

/**
 * Groups of sent messages (D-92) keep their choice here too, under `group:<first M-n>`. A group the
 * person never touched starts the way they left the last group they opened or closed in this tab,
 * when it is newer than that one; an older untouched group stays as it was, open. The choices are
 * kept oldest first, so the last one a tab's groups made is the last such key.
 */
const GROUP = 'group:';
const numberOf = (ref: string) => Number(/^M-(\d+)$/u.exec(ref)?.[1] ?? Number.NaN);

function lastGroupChoice(panelId: string): { number: number; open: boolean } | undefined {
  const prefix = `${panelId}:${GROUP}`;
  let last: { number: number; open: boolean } | undefined;
  for (const [key, open] of current()) if (key.startsWith(prefix)) last = { number: numberOf(key.slice(prefix.length)), open };
  return last;
}

export function setAgentMessageGroupOpen(panelId: string, firstRef: string, open: boolean): void {
  setAgentMessageOpen(panelId, `${GROUP}${firstRef}`, open);
}

/** A group's open state and its setter: the person's choice for it, else the last choice for an older group, else open. */
export function useAgentMessageGroupOpen(panelId: string | undefined, firstRef: string): [boolean, (open: boolean) => void] {
  const read = () => {
    if (!panelId) return undefined;
    const own = current().get(keyOf(panelId, `${GROUP}${firstRef}`));
    if (own !== undefined) return own;
    const last = lastGroupChoice(panelId);
    return last && numberOf(firstRef) > last.number ? last.open : undefined;
  };
  const chosen = useSyncExternalStore(subscribe, read, read);
  const [local, setLocal] = useState<boolean>();
  const set = useCallback((open: boolean) => {
    if (panelId) setAgentMessageGroupOpen(panelId, firstRef, open);
    else setLocal(open);
  }, [panelId, firstRef]);
  return [chosen ?? local ?? true, set];
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests: forget what was read, so the next read comes from storage again. */
export function resetAgentMessageOpenForTests(): void {
  choices = undefined;
}

/**
 * A card's open state: the person's last choice for it, else `byDefault`; and the setter. Without
 * a tab id (a chat outside a panel) or an M-n (a To-dos line), the choice lasts while the card is shown.
 */
export function useAgentMessageOpen(panelId: string | undefined, ref: string | undefined, byDefault: boolean): [boolean, (open: boolean) => void] {
  const read = () => (panelId && ref ? current().get(keyOf(panelId, ref)) : undefined);
  const chosen = useSyncExternalStore(subscribe, read, read);
  const [local, setLocal] = useState<boolean>();
  const set = useCallback((open: boolean) => {
    if (panelId && ref) setAgentMessageOpen(panelId, ref, open);
    else setLocal(open);
  }, [panelId, ref]);
  return [chosen ?? local ?? byDefault, set];
}
