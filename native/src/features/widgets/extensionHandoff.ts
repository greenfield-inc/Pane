import type { WidgetColor } from './widgetSnapshot';

/**
 * What the app hands the iPhone widget extension so it can read the computers itself while Pane
 * is closed (native/targets/widgets/Refresh.swift): each saved computer's address, token and key fingerprint, in
 * the keychain group the two share. Nothing else of the app's keychain is shared, and no token is
 * ever written to a file. One item per computer plus an index, because a keychain item that
 * grows with the number of computers can fail to save (auth/hosts.ts).
 *
 * `Handoff` in Refresh.swift reads these names and fields; extensionHandoff.test.ts fails when
 * the Swift file no longer contains one of them.
 */
export interface HandoffComputer {
  id: string;
  name: string;
  color: WidgetColor;
  /** The phone is paired Read only with it. */
  readOnly: boolean;
  baseUrl: string;
  token: string;
  /** The key a computer reached through a relay must show. The extension reads one with a `relay:` id only when it has this. */
  fingerprint?: string;
}

/** Which script package the app saved for the extension (extension/widgetScript.generated.json). */
export interface HandoffScript {
  /** The version of the script's contract with Swift (`WIDGET_SCRIPT_API`). */
  api: number;
  /** SHA-256 of the package file's bytes, in hex. The extension runs only a file with this hash. */
  sha256: string;
}

export interface WidgetHandoff {
  /** This install's id and name, sent with every read as the app sends them. */
  runtimeId: string;
  clientLabel: string;
  computers: readonly HandoffComputer[];
  script?: HandoffScript;
}

export interface HandoffStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
}

/** The keychain service the items are saved under. expo-secure-store adds `:no-auth` to it for an item kept without Face ID. */
export const HANDOFF_SERVICE = 'pane.widgets';
/** The keychain group the widget extension shares: the app group's own name, which iOS accepts as one. */
export const HANDOFF_GROUP = 'group.com.dcouple.pane.mobile';
export const HANDOFF_VERSION = 1;
export const HANDOFF_INDEX = 'index';
export const HANDOFF_COMPUTER_PREFIX = 'computer.';
/** The extension refuses more (`Handoff.largestCount`). */
export const HANDOFF_LARGEST_COUNT = 50;
const computerKey = (position: number) => `${HANDOFF_COMPUTER_PREFIX}${position}`;

/** One computer's item, as saved. */
export function handoffComputerItem({ id, name, color, readOnly, baseUrl, token, fingerprint }: HandoffComputer): Record<string, unknown> {
  return { id, name, color, readOnly, baseUrl, token, ...(fingerprint ? { fingerprint } : {}) };
}

/** The index item, as saved. */
export function handoffIndexItem(handoff: WidgetHandoff, count: number): Record<string, unknown> {
  return { version: HANDOFF_VERSION, runtimeId: handoff.runtimeId, clientLabel: handoff.clientLabel, count, ...(handoff.script ? { script: handoff.script } : {}) };
}

/**
 * What to hand over for these saved computers, or null when there is nothing for the extension
 * to read: no Pane widget placed (`computers` null) or no computer saved.
 */
export function handoffFor(computers: readonly HandoffComputer[] | null, install: { runtimeId: string; clientLabel: string; script?: HandoffScript }): WidgetHandoff | null {
  if (!computers || computers.length === 0) return null;
  return { ...install, computers };
}

/**
 * Saves `handoff` for the extension, or with null (no widget placed, no computer saved) removes
 * it, which stops the extension reading. Items past the new count go first, then the index,
 * which comes back last: an extension that reads halfway through finds no index, or an index
 * that counts a computer no longer there, and either way keeps its last snapshot instead of
 * building one from half the computers.
 */
export async function saveWidgetHandoff(store: HandoffStore, handoff: WidgetHandoff | null): Promise<void> {
  const computers = handoff && handoff.computers.length <= HANDOFF_LARGEST_COUNT ? handoff.computers : [];
  // Without a readable index nothing says how many items an interrupted save left behind, so every
  // position is cleared: a removed computer's token must not stay in the shared group.
  const before = savedCount(await store.getItem(HANDOFF_INDEX)) ?? HANDOFF_LARGEST_COUNT;
  for (let position = computers.length; position < before; position += 1) await store.deleteItem(computerKey(position));
  await store.deleteItem(HANDOFF_INDEX);
  if (!handoff || computers.length === 0) return;
  for (const [position, computer] of computers.entries()) {
    await store.setItem(computerKey(position), JSON.stringify(handoffComputerItem(computer)));
  }
  await store.setItem(HANDOFF_INDEX, JSON.stringify(handoffIndexItem(handoff, computers.length)));
}

/** How many computer items the saved index counts, or null when there is no index to trust. */
function savedCount(index: string | null): number | null {
  if (index === null) return null;
  try {
    // SAFETY: only `count` is read, and it is checked to be a number before use.
    const count: unknown = (JSON.parse(index) as { count?: unknown } | null)?.count;
    return typeof count === 'number' && count >= 0 ? Math.min(count, HANDOFF_LARGEST_COUNT) : null;
  } catch {
    return null;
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
