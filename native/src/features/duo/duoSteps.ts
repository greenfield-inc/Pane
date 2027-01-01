import type { ApprovalPart } from '../approvals/approvalRules';
import type { FilesSource } from '../sessionFiles/openFile';

/**
 * What opens beside the chat (or a list) on the unfolded iPhone Duo on its side: an approval, one of
 * an approval's files, or a file from the chat or the Files list. `file` is the file's key
 * (`fileKey`).
 */
export type DuoItem =
  | { kind: 'approval'; notifyId: string }
  | { kind: 'ref'; notifyId: string; file: string }
  | { kind: 'file'; source: FilesSource; file: string };

/** One state of what is open, kept so the button at its top left goes back exactly one step. */
export interface DuoStep {
  /** Null: nothing beside the chat. */
  item: DuoItem | null;
  /** The item takes the whole window (but the status column and the thumb buttons). */
  full: boolean;
  /** A file opened from a full-screen approval: the approval on the left, the file beside it. */
  pair: boolean;
}

export interface DuoState extends DuoStep {
  /** The steps before this one, oldest first. */
  history: readonly DuoStep[];
  /** The person hid the sidebar, or opening something hid it (`autoHidden`). */
  sideHidden: boolean;
  /** Opening something hid the sidebar: closing it brings the sidebar back. */
  autoHidden: boolean;
  /** The sidebar slides over the chat while something is open beside it. */
  peek: boolean;
  /** Which way the last change went, for its motion: forward, back, or one item swapped for another. */
  move: 'push' | 'pop' | 'swap' | null;
  /** The open approval's part, picked with the thumb buttons: it stays while one of its files is open. */
  part: ApprovalPart;
  /** One of the Session's tabs shows on the right of the one on the left (`sessionSplit.ts`): the sidebar stays away for it. */
  tabBeside: boolean;
}

export const DUO_START: DuoState = { item: null, full: false, pair: false, history: [], sideHidden: false, autoHidden: false, peek: false, move: null, part: 'questions', tabBeside: false };

const snapshot = ({ item, full, pair }: DuoState): DuoStep => ({ item, full, pair });

/** What opening something does to the sidebar: it slides away, and comes back when that closes. */
function hideSide(state: DuoState): Partial<DuoState> {
  if (state.item) return { peek: false };
  return state.sideHidden ? { peek: false } : { sideHidden: true, autoHidden: true, peek: false };
}

/** Closing what is open: the sidebar comes back if opening it hid it, unless a tab still shows beside the left one. */
function restoreSide(state: DuoState): Partial<DuoState> {
  return { peek: false, ...(state.autoHidden && !state.tabBeside ? { sideHidden: false, autoHidden: false } : {}) };
}

function push(state: DuoState, next: Partial<DuoState>): DuoState {
  return { ...state, ...next, history: [...state.history, snapshot(state)], move: 'push' };
}

export function sameItem(a: DuoItem | null, b: DuoItem | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === 'approval') return a.notifyId === (b as typeof a).notifyId;
  if (a.kind === 'ref') return a.notifyId === (b as typeof a).notifyId && a.file === (b as typeof a).file;
  const other = b as typeof a;
  return a.file === other.file && JSON.stringify(a.source) === JSON.stringify(other.source);
}

/** Closes whatever is open beside the chat, all steps at once. */
function closeAll(state: DuoState): DuoState {
  return { ...state, ...restoreSide(state), item: null, full: false, pair: false, history: [], move: 'pop', part: 'questions' };
}

/** One step back: the button at the top left of what is open. */
export function back(state: DuoState): DuoState {
  const last = state.history.at(-1);
  if (!last?.item) return closeAll(state);
  return { ...state, ...last, history: state.history.slice(0, -1), peek: false, move: 'pop' };
}

/** Where one step back goes, for the button's look and name. */
export type BackTarget = 'close' | 'close-file' | 'split' | 'approval';

export const BACK = {
  close: { label: 'Close', ios: 'xmark', android: 'close' },
  'close-file': { label: 'Close the file', ios: 'xmark', android: 'close' },
  split: { label: 'Back to the split view', ios: 'arrow.down.right.and.arrow.up.left', android: 'close_fullscreen' },
  approval: { label: 'Back to the approval', ios: 'chevron.left', android: 'arrow_back' },
} as const;

/** Full screen's button; the way back from it is `BACK.split`. */
export const FULL = { label: 'Full screen', ios: 'arrow.up.left.and.arrow.down.right', android: 'open_in_full' } as const;

export function backTarget(state: DuoState): BackTarget {
  if (state.pair) return 'close-file';
  const last = state.history.at(-1);
  if (!last?.item) return 'close';
  if (state.full && !last.full) return 'split';
  return last.item.kind === 'approval' ? 'approval' : 'close';
}

/**
 * Opens an approval: from the chat or a list it opens beside them; with one of its files showing,
 * it goes back to it; with another item open beside the chat, it takes that one's place, in the steps
 * before too (Next approval in full screen, then back to the split view, shows the new one).
 */
export function openApproval(state: DuoState, notifyId: string): DuoState {
  const item: DuoItem = { kind: 'approval', notifyId };
  if (!state.item) return push(state, { ...hideSide(state), item, full: false, pair: false, part: 'questions' });
  const last = state.history.at(-1);
  if (state.item.kind === 'ref' && last?.item && sameItem(last.item, item)) return back(state);
  if (sameItem(state.item, item)) return { ...state, peek: false, move: null };
  // The steps that showed the one it replaces (its split view, under full screen) show this one now.
  const replaced = state.item;
  const history = state.history.map(step => (sameItem(step.item, replaced) ? { ...step, item } : step));
  return { ...state, item, history, pair: false, peek: false, move: 'swap', part: 'questions' };
}

/** A thumb button for one of an approval's parts: back to the approval (from one of its files) on that part. */
export function showPart(state: DuoState, notifyId: string, part: ApprovalPart): DuoState {
  return { ...openApproval(state, notifyId), part };
}

/** The approval was dismissed: it and its files leave, and what was open before them comes back. */
export function dismissApproval(state: DuoState, notifyId: string): DuoState {
  return back({ ...state, history: state.history.filter(step => itemApproval(step.item) !== notifyId) });
}

/** Opens one of an approval's files: in place of the approval, or beside it when the approval is full screen. */
export function openRef(state: DuoState, notifyId: string, file: string): DuoState {
  const item: DuoItem = { kind: 'ref', notifyId, file };
  if (state.item?.kind === 'ref') return sameItem(state.item, item) ? state : { ...state, item, move: 'swap' };
  if (state.item?.kind === 'approval') return push(state, { item, pair: state.full });
  return push(state, { ...hideSide(state), item, full: false, pair: false });
}

/** Opens a file from the chat or the Files list beside them; another file from the chat takes its place. */
export function openFile(state: DuoState, source: FilesSource, file: string): DuoState {
  const item: DuoItem = { kind: 'file', source, file };
  if (state.item?.kind === 'file') return sameItem(state.item, item) ? state : { ...state, item, move: 'swap' };
  if (state.item) return { ...state, item, pair: false, peek: false, move: 'swap' };
  return push(state, { ...hideSide(state), item, full: false, pair: false });
}

/**
 * Full screen: what is open grows over the chat (a step of its own); the chat alone hides the
 * sidebar, the same state the sidebar button makes, so the thumb buttons stay where they are.
 */
export function toggleFull(state: DuoState): DuoState {
  if (state.item) return state.full ? back(state) : push(state, { full: true, peek: false });
  return toggleSide(state);
}

/** The sidebar button: with something open beside the chat, or a tab beside the left one, it slides the list over the chat. */
export function toggleSide(state: DuoState): DuoState {
  if (isSplit(state) || state.tabBeside) return { ...state, peek: !state.peek, move: null };
  return { ...state, sideHidden: !state.sideHidden, autoHidden: false, move: null };
}

/**
 * A tab opened on the right of the one on the left: it takes the place of what was open beside the
 * chat, and the sidebar slides away for it.
 */
export function openTabBeside(state: DuoState): DuoState {
  const base = state.item ? closeAll(state) : state;
  if (base.tabBeside) return base;
  return { ...base, tabBeside: true, peek: false, move: null, ...(base.sideHidden ? {} : { sideHidden: true, autoHidden: true }) };
}

/** The tab on the right closed: the sidebar comes back if opening it hid it and nothing else is open beside the chat. */
export function closeTabBeside(state: DuoState): DuoState {
  if (!state.tabBeside) return state;
  const restores = state.autoHidden && state.item === null;
  return { ...state, tabBeside: false, peek: false, ...(restores ? { sideHidden: false, autoHidden: false } : {}) };
}

/** Leaving the Session's screen (another Session, Approvals, Settings): nothing stays open, and a sidebar the split hid comes back. */
export function exitSession(state: DuoState): DuoState {
  return closeTabBeside(leave(state));
}

/** A sidebar tap that opens nothing (the Session you are in, or one whose computer is offline): the sidebar slides back and the split stays. */
export function stay(state: DuoState): DuoState {
  return { ...state, peek: false, move: null };
}

/** Another view (Chat, Files, Approvals on the rail) or another screen: nothing stays open beside the chat. A tab beside stays (`exitSession` ends it). */
export function leave(state: DuoState): DuoState {
  return state.item ? closeAll(state) : { ...state, peek: false, move: null };
}

/** Something open beside what it came from, which stays on the left. */
export function isSplit(state: DuoStep): boolean {
  return state.item !== null && (!state.full || state.pair);
}

/** Whether the sidebar shows in its place on the left. */
export function sideShown(state: DuoState): boolean {
  return !state.sideHidden && state.item === null;
}

/** The approval an open item belongs to, for the thumb buttons: its parts. */
export function itemApproval(item: DuoItem | null): string | undefined {
  return item?.kind === 'approval' || item?.kind === 'ref' ? item.notifyId : undefined;
}
