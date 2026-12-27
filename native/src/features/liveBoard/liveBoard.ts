import { androidLabel } from '@/features/widgets/holdMenu';
import type { WidgetQuestion, WidgetSnapshot } from '@/features/widgets/widgetSnapshot';

/**
 * The Live Activity on iPhone and the Live Update on Android: one "Session at a glance" board
 * (D-20). This file works out what the board shows from the widgets' snapshot, so the native side
 * only draws it (the live-activity plan's S-2) and its wording and rules change over the air. When
 * it starts, updates and ends is liveBoardRules.ts.
 *
 * Changing a field's meaning needs a new `version`, as the widget snapshot does: builds already on
 * phones draw only the version they know.
 */
const LIVE_BOARD_VERSION = 1;

/** The card calls itself out of date this long after the phone's last fresh read. */
export const LIVE_BOARD_STALE_MS = 45 * 60_000;

/**
 * The board is taken down this long after the phone's last fresh read, even with Pane not running
 * to do it (decision D-37: one hour after the last update). Without it a
 * board whose computers stopped answering, or a phone that went offline, would stay up for good.
 */
export const LIVE_BOARD_REMOVE_MS = 60 * 60_000;

/**
 * `working`: agents work and nothing waits. `needs`: something waits on the person, the one
 * moment the Dynamic Island opens for (S-5). `clear`: nothing works or waits, and every computer
 * said so. `offline`: no computer answered, or nothing works on those that did and one that didn't
 * may have something waiting.
 */
type LiveBoardState = 'working' | 'needs' | 'clear' | 'offline';

/** A button on the board: what it reads, and what a tap sends (`approve`, `deny`, `choice:<label>`). */
interface LiveBoardButton {
  label: string;
  value: string;
  /** Drawn filled, on the right. */
  recommended?: boolean;
}

/** The one question the board shows: the one that has waited longest (S-8). */
interface LiveBoardQuestion {
  /** The snapshot's question id: a tap's answer names it. */
  id: string;
  /** Who asks: a Pane's or Session's name. Hidden while the phone is locked. */
  from: string;
  /** The question in a few words; hidden while locked. */
  headline: string;
  subhead: string | null;
  /** Epoch ms it started waiting: the waiting clock counts from here. */
  at: number;
  /** "1 of 3" with several waiting, null with one. */
  position: string | null;
  /** The approval's version: a tap answers only the version the board showed. */
  revision: number;
  /** Two buttons when one tap may answer it (S-7), drawn in this order; empty: "Open Pane to answer". */
  buttons: LiveBoardButton[];
  /** `pane://approval/<id>?host=<computer>`, or the Pane's link for a prompt in its terminal. */
  link: string;
}

/** The board's whole content: what the app hands the native side on each start and update. */
export interface LiveBoard {
  version: typeof LIVE_BOARD_VERSION;
  state: LiveBoardState;
  /** Epoch ms the board first went up: "since 9:04". Kept when an old board is replaced by a fresh one. */
  since: number;
  /** Epoch ms of the phone's last fresh read. */
  updatedAt: number;
  /** Epoch ms after which the card redraws itself as "No update since 9:40", dimmed and without buttons. */
  staleAt: number;
  /** Epoch ms after which the board takes itself down (`LIVE_BOARD_REMOVE_MS`). */
  removeAt: number;
  /** The phone's clock time of `updatedAt` ("9:40"), for "No update since". */
  updatedClock: string;
  /** All panes, Needs you, Working, Pinned over the computers that answered. Null in state `offline`: dashes. */
  counts: { all: number; needs: number; working: number; pinned: number } | null;
  /** The Pane working longest; its clock counts from `at`. Null when nothing works or a question leads. */
  line: { name: string; at: number; link: string } | null;
  question: LiveBoardQuestion | null;
  /**
   * "studio-mac offline since 9:40", "studio-mac and 1 more offline", or "Not up to date" when one answered without
   * what waits on it. Null when every computer answered.
   */
  offline: string | null;
  /** The Android notification's words (the plan's Android table); the iPhone draws from the fields above. */
  android: LiveBoardAndroid;
  /** A tap on the card: Home. */
  link: string;
}

interface LiveBoardAndroid {
  /** "4 working · none need you", or the question. */
  title: string;
  /** "7 Panes · 3 pinned · fix-checkout-race", or "rate-limit-retries · 2 need you · 3 working". */
  text: string;
  /** The Lock Screen's version: counts only, no name or question. */
  locked: string;
  /** The status-bar chip: a count or one word, never a name. */
  chip: string;
}

/** Longest a name or line runs on the board. */
const NAME_MAX = 32;
const LINE_MAX = 60;

/** Whether the phone's last read reached any computer. */
export function anyComputerAnswered({ machines, live }: WidgetSnapshot): boolean {
  return machines.length === 0 || live.offline.length < machines.length;
}

/**
 * What the board shows, from the widgets' snapshot. Null while the snapshot has nothing to say
 * (no computer paired, or none read yet): the board is left as it is.
 */
export function buildLiveBoard(snapshot: WidgetSnapshot, { since, clock }: { since: number; clock(at: number): string }): LiveBoard | null {
  if (snapshot.state !== 'ready') return null;
  const { live } = snapshot;
  const reached = anyComputerAnswered(snapshot);
  const waiting = snapshot.waiting;
  const lead = waiting[0];
  const total = Math.max(live.counts.needs, waiting.length);
  const question = lead ? leadQuestion(lead, total) : null;
  const longest = live.longest;
  const line = !question && longest ? { name: androidLabel(longest.name, NAME_MAX), at: longest.at, link: longest.link } : null;
  // Nothing known to wait, but a computer didn't say (`counts.needs` in widgetSnapshot.ts): never "none need you" or "All clear".
  const unsure = !question && snapshot.counts.needs === null;
  const offline = offlineLine(live.offline) ?? (unsure ? 'Not up to date' : null);
  const state: LiveBoardState = !reached ? 'offline' : question ? 'needs' : live.counts.working > 0 ? 'working' : unsure ? 'offline' : 'clear';
  const counts = state === 'offline' ? null : live.counts;
  return {
    version: LIVE_BOARD_VERSION,
    state,
    since,
    updatedAt: snapshot.updatedAt,
    staleAt: snapshot.updatedAt + LIVE_BOARD_STALE_MS,
    removeAt: snapshot.updatedAt + LIVE_BOARD_REMOVE_MS,
    updatedClock: clock(snapshot.updatedAt),
    counts,
    line,
    question,
    offline,
    android: androidWords({ state, counts, question, line, offline }, { reached, unsure }),
    link: 'pane://home',
  };
}

/** Whether the board has something to show: an agent works or something waits, on a computer that answered. */
export function boardIsBusy(board: LiveBoard): boolean {
  return board.state === 'working' || board.state === 'needs';
}

function leadQuestion(question: WidgetQuestion, total: number): LiveBoardQuestion {
  return {
    id: question.id,
    from: androidLabel(question.from, NAME_MAX),
    headline: question.headline,
    subhead: question.subhead,
    at: question.at,
    position: total > 1 ? `1 of ${total}` : null,
    revision: question.revision,
    buttons: question.answerable ? question.quick.map(({ label, short, value, recommended }) => ({ label: short ?? label, value, ...(recommended ? { recommended } : {}) })) : [],
    link: question.link,
  };
}

function offlineLine(offline: WidgetSnapshot['live']['offline']): string | null {
  const [first, ...more] = offline;
  if (!first) return null;
  const name = androidLabel(first.name, NAME_MAX);
  if (more.length > 0) return `${name} and ${more.length} more offline`;
  return first.since ? `${name} offline since ${first.since}` : `${name} offline`;
}

function androidWords({ state, counts, question, line, offline }: Pick<LiveBoard, 'state' | 'counts' | 'question' | 'line' | 'offline'>, { reached, unsure }: { reached: boolean; unsure: boolean }): LiveBoardAndroid {
  if (!counts) {
    const text = offline ?? 'No computer answered';
    if (reached) return { title: 'Can\'t check every computer', text, locked: 'Pane · not up to date', chip: '–' };
    return { title: 'Can\'t reach your computers', text, locked: 'Pane · offline', chip: 'Offline' };
  }
  if (unsure) {
    const working = `${counts.working} working`;
    return { title: working, text: offline ?? 'Not up to date', locked: `Pane · ${working}`, chip: String(counts.working) };
  }
  const needs = counts.needs === 0 ? 'none need you' : `${counts.needs} need${counts.needs === 1 ? 's' : ''} you`;
  const locked = `Pane · ${needs} · ${counts.working} working`;
  if (state === 'needs' && question) {
    return { title: question.headline, text: androidLabel(`${question.from} · ${needs} · ${counts.working} working`, LINE_MAX), locked, chip: `${counts.needs} need` };
  }
  const panes = `${counts.all} Pane${counts.all === 1 ? '' : 's'}`;
  if (state === 'clear') return { title: 'All clear', text: offline ?? `${panes} · ${counts.pinned} pinned`, locked: `Pane · all clear · ${panes}`, chip: 'Idle' };
  const parts = [panes, `${counts.pinned} pinned`, ...(line ? [line.name] : [])];
  return { title: `${counts.working} working · ${needs}`, text: offline ?? androidLabel(parts.join(' · '), LINE_MAX), locked, chip: String(counts.working) };
}
