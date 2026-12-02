import type { WidgetColor } from './widgetSnapshot';

/**
 * What the app hands the iPhone widget extension so it can read the computers itself while Pane
 * is closed (native/targets/widgets/Refresh.swift): each saved computer's address and token, in
 * the keychain group the two share. Nothing else of the app's keychain is shared, and no token is
 * ever written to a file. One item per computer plus an index, because a keychain item that
 * grows with the number of computers can fail to save (auth/hosts.ts).
 *
 * Item names and fields must match `Handoff` in Refresh.swift.
 */
export interface HandoffComputer {
  id: string;
  name: string;
  color: WidgetColor;
  /** The phone is paired Read only with it. */
  readOnly: boolean;
  baseUrl: string;
  token: string;
}

export interface WidgetHandoff {
  /** This install's id and name, sent with every read as the app sends them. */
  runtimeId: string;
  clientLabel: string;
  computers: readonly HandoffComputer[];
}

export interface HandoffStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
}

const VERSION = 1;
const INDEX = 'index';
const computerKey = (position: number) => `computer.${position}`;
/** The extension refuses more (`Handoff.largestCount`). */
const LARGEST_COUNT = 50;

/**
 * Saves `handoff` for the extension, or with null (no widget placed, the demo, no computer
 * saved) removes it, which stops the extension reading. The index goes first and comes back
 * last, so an extension that reads halfway through finds nothing and keeps its last snapshot
 * instead of building one from half the computers.
 */
export async function saveWidgetHandoff(store: HandoffStore, handoff: WidgetHandoff | null): Promise<void> {
  const before = savedCount(await store.getItem(INDEX));
  const computers = handoff && handoff.computers.length <= LARGEST_COUNT ? handoff.computers : [];
  await store.deleteItem(INDEX);
  for (let position = computers.length; position < before; position += 1) await store.deleteItem(computerKey(position));
  if (!handoff || computers.length === 0) return;
  for (const [position, computer] of computers.entries()) {
    const { id, name, color, readOnly, baseUrl, token } = computer;
    await store.setItem(computerKey(position), JSON.stringify({ id, name, color, readOnly, baseUrl, token }));
  }
  await store.setItem(INDEX, JSON.stringify({ version: VERSION, runtimeId: handoff.runtimeId, clientLabel: handoff.clientLabel, count: computers.length }));
}

function savedCount(index: string | null): number {
  try {
    const count: unknown = (JSON.parse(index ?? '{}') as { count?: unknown } | null)?.count;
    return typeof count === 'number' && count > 0 ? Math.min(count, LARGEST_COUNT) : 0;
  } catch {
    return 0;
  }
}

/**
 * `saveWidgetHandoff`, skipped while what would be saved is what was last saved: the app
 * refreshes its widgets every two minutes, and the computers rarely change.
 */
export function widgetHandoffSaver(store: HandoffStore): (handoff: WidgetHandoff | null) => Promise<void> {
  let last: string | undefined;
  return async handoff => {
    const next = JSON.stringify(handoff);
    if (next === last) return;
    // Forgotten first: a save that fails halfway is tried again on the next refresh.
    last = undefined;
    await saveWidgetHandoff(store, handoff);
    last = next;
  };
}
