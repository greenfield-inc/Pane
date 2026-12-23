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

/** Changes the choices, keeps the newest within the limit, saves them and tells every reader. */
function write(change: (next: Choices) => void): void {
  const next = new Map(current());
  change(next);
  for (const oldest of next.keys()) {
    if (next.size <= LIMIT) break;
    next.delete(oldest);
  }
  choices = next;
  try { storage()?.setItem(KEY, JSON.stringify(Object.fromEntries(next))); } catch { /* kept for this window only */ }
  listeners.forEach(listener => listener());
}

export function setAgentMessageOpen(panelId: string, ref: string, open: boolean): void {
  const key = keyOf(panelId, ref);
  // Re-inserted last, so the newest choices survive the limit.
  write(next => { next.delete(key); next.set(key, open); });
}

/**
 * Groups of sent messages (D-92) keep their choice here too, under `group:<first M-n>`: the first
 * message the group shows, so a group whose first message is folded away as a retried send, or cut
 * off by the read limit, is a different group with no choice yet.
 *
 * How new groups start is its own entry, `group-default:<n>`: how the person left the group they
 * opened or closed, and the newest M-n the tab had when they did. Only their own open or close
 * writes one (a reply's jump opens its one group and nothing else), and only groups created after
 * it, whose first M-n is higher than n, start that way. Each one is kept, and a group follows the
 * latest one made before it existed: so no group ever moves because another one did, neither one
 * already on screen nor one that started closed and is still untouched when the person opens another.
 *
 * Nothing removes a deleted tab's entries: like the cards' choices they stay until newer ones push
 * them out, and group entries share that limit.
 */
const GROUP = 'group:';
const GROUP_DEFAULT = 'group-default:';
const numberOf = (ref: string) => Number(/^M-(\d+)$/u.exec(ref)?.[1] ?? Number.NaN);

/** How a group whose first message is `number` starts: the latest default made before it existed. */
function groupDefault(panelId: string, number: number): boolean | undefined {
  const prefix = keyOf(panelId, GROUP_DEFAULT);
  let latest: { after: number; open: boolean } | undefined;
  for (const [key, open] of current()) {
    if (!key.startsWith(prefix)) continue;
    const after = Number(key.slice(prefix.length));
    if (after < number && after >= (latest?.after ?? -1)) latest = { after, open };
  }
  return latest?.open;
}

/** Opens or closes one group, and nothing else: what a reply's jump into a closed group does. */
export function setAgentMessageGroupOpen(panelId: string, firstRef: string, open: boolean): void {
  setAgentMessageOpen(panelId, `${GROUP}${firstRef}`, open);
}

/** The person opened or closed a group: kept for that group, and as how groups newer than `newest` (the tab's newest M-n now) start. */
export function chooseAgentMessageGroupOpen(panelId: string, firstRef: string, open: boolean, newest: number): void {
  const byDefault = keyOf(panelId, `${GROUP_DEFAULT}${newest}`);
  write(next => {
    next.delete(byDefault);
    next.set(byDefault, open);
    const own = keyOf(panelId, `${GROUP}${firstRef}`);
    next.delete(own);
    next.set(own, open);
  });
}

/**
 * A group's open state and its setter. In order: the choice made for this group; open, when the
 * person has opened one of its messages (`refs`), so a row they opened while it stood alone never
 * goes out of sight when a second message makes it a group; the tab's default, for a group created
 * after it; else open.
 */
export function useAgentMessageGroupOpen(panelId: string | undefined, firstRef: string, refs: readonly string[], newest: number): [boolean, (open: boolean) => void] {
  const read = () => {
    if (!panelId) return undefined;
    const own = current().get(keyOf(panelId, `${GROUP}${firstRef}`));
    if (own !== undefined) return own;
    if (refs.some(ref => current().get(keyOf(panelId, ref)) === true)) return true;
    return groupDefault(panelId, numberOf(firstRef));
  };
  const chosen = useSyncExternalStore(subscribe, read, read);
  const [local, setLocal] = useState<boolean>();
  const set = useCallback((open: boolean) => {
    if (panelId) chooseAgentMessageGroupOpen(panelId, firstRef, open, newest);
    else setLocal(open);
  }, [panelId, firstRef, newest]);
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
