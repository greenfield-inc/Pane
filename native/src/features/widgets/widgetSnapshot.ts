/**
 * The one status snapshot the three home-screen widgets draw from (Recent Panes, Needs you, Status
 * board). The app writes it as JSON through `modules/pane-widgets`; the Android widgets
 * (modules/pane-widgets/android) and the iPhone widgets (targets/widgets) read it and never talk to
 * a computer themselves. Everything that needs the app's rules (which Panes count, their order,
 * what a tap opens, clock times in the phone's locale) is settled here, so the native side only
 * lays out what it is given and works out ages ("3 min ago") when it draws.
 *
 * Changing a field's meaning needs a new `version`: the widgets ignore a file with another one.
 */
export const WIDGET_SNAPSHOT_VERSION = 1;

/** A row's glyph: a filled dot, a diamond, a ring, a small dot. Paused is its own flag. */
export type WidgetStatus = 'working' | 'needs' | 'ready' | 'idle';

/** A machine's colour from the app's palette (theme/tokens.ts machineColors), by theme. */
export interface WidgetColor {
  light: string;
  dark: string;
}

/** A Pane's row in Recent Panes, or under Working and Ready in Needs you. */
export interface WidgetPaneRow {
  /** Unique across machines. */
  id: string;
  name: string;
  status: WidgetStatus;
  /** Draws the pause bars in place of the glyph. */
  paused: boolean;
  /** Its machine can't be reached: the row keeps its last status and draws faded. */
  faded: boolean;
  /** Epoch ms of its last activity; the row's age counts from here. */
  at: number;
  /** In place of the status and age on a faded row: "Offline since 9:40". */
  detail: string | null;
  machineName: string;
  machineColor: WidgetColor;
  /** `pane://pane/<paneId>?host=<computer>` */
  link: string;
}

/** Something waiting on the person: an approval, or a Pane waiting at a prompt in its terminal. */
export interface WidgetQuestion {
  id: string;
  kind: 'approval' | 'terminal';
  /** Who asks: the Pane's or Session's name. */
  from: string;
  question: string;
  /** Epoch ms it started waiting. */
  at: number;
  /** An approval's choice labels, recommended first, three at most. The widgets don't answer yet, so they draw none. */
  choices: string[];
  /** `pane://approval/<notifyId>?host=<computer>` for an approval, the Pane's link for a terminal prompt. */
  link: string;
}

/** One computer's line on the Status board. */
export interface WidgetMachine {
  key: string;
  name: string;
  color: WidgetColor;
  /** False while the phone has no fresh answer from it: its name draws muted. */
  reachable: boolean;
  /** Beside the name: "2 need you", "3 working", "Idle", "Offline since 9:40", "Can't reach". */
  label: string;
  /** The label draws in amber: something on it needs the person. */
  labelNeeds: boolean;
  /**
   * Its last two hours, oldest first: 24 five-minute slots, one letter each. `b` needed you
   * (tall), `w` working and `d` ready (mid), `i` idle (low), `o` offline or unknown (hollow).
   * Null when the computer's Pane is too old to report its history: the line draws without a strip.
   */
  strip: string | null;
  /** `pane://machine/<computer>` */
  link: string;
}

export interface WidgetSnapshot {
  version: typeof WIDGET_SNAPSHOT_VERSION;
  /** Epoch ms of the phone's last fresh read: "3 min ago" counts from here, and it turns amber after an hour. */
  updatedAt: number;
  /**
   * `unpaired`: no computer saved, the widgets say "Pair a computer". `loading`: paired, but no
   * list has answered yet, so they draw placeholder bars. `ready`: draw the fields below.
   */
  state: 'unpaired' | 'loading' | 'ready';
  /**
   * Set when the phone has no fresh data from the computer most rows are on: the freshness label
   * reads `since` ("from 9:40"), `note` goes under the rows, and the counts are null.
   */
  unreachable: { name: string; since: string; note: string } | null;
  /** Home's four counts; null draws a dash (a count the phone can't vouch for). */
  counts: { all: number | null; needs: number | null; working: number | null; ready: number | null };
  /** Saved computers in saved order. */
  machines: WidgetMachine[];
  /** Recent Panes: Pinned, then the Panes last opened. */
  pinned: WidgetPaneRow[];
  recent: WidgetPaneRow[];
  /** Needs you: what waits, oldest first, then the Panes whose agent works or finished unseen. */
  waiting: WidgetQuestion[];
  working: WidgetPaneRow[];
  ready: WidgetPaneRow[];
}

/** The fixed links the widgets' headers and counts open (features/links/links.ts reads them). */
export const WIDGET_LINKS = {
  home: 'pane://home',
  recent: 'pane://recent',
  all: 'pane://home?tile=all',
  needs: 'pane://home?tile=needs',
  working: 'pane://home?tile=working',
  ready: 'pane://home?tile=ready',
} as const;

/** After this long without a fresh read the widgets call the data out of date. */
export const WIDGET_STALE_AFTER_MS = 60 * 60_000;
