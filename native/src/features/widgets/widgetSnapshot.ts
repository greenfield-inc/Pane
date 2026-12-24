/**
 * The one status snapshot the three home-screen widgets draw from (Recent Panes, Needs you, Status
 * board), and the hold menu on Pane's icon. The app writes it as JSON through `modules/pane-widgets`; the Android widgets
 * (modules/pane-widgets/android) and the iPhone widgets (targets/widgets) read it and never talk to
 * a computer themselves. Everything that needs the app's rules (which Panes count, their order,
 * what a tap opens, clock times in the phone's locale) is settled here, so the native side only
 * lays out what it is given and works out ages ("3 min ago") when it draws.
 *
 * Changing a field's meaning needs a new `version`: the widgets ignore a file with another one.
 * New fields are added beside the old ones and the version stays, so builds already on phones
 * keep drawing what they draw (the Pinned count, the menu, `lastOpened` and `topPin` were added
 * this way; `counts.ready` is still filled for them).
 *
 * Two things the native side holds itself: the fixed links its headers and counts open
 * (`pane://home`, `pane://home?tile=all|needs|working|pinned`, `pane://recent`, which
 * features/links/links.ts reads; `tile=ready` from older widgets opens All panes), and that data
 * is out of date an hour after `updatedAt`.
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

/**
 * An answer a question can take with a single tap. `value` is what the tap sends back:
 * `approve`, `deny`, or `choice:<label>`, then the question's version (`versionedValue`;
 * features/watch/watchAnswers.ts reads it).
 */
export interface WidgetQuickAnswer {
  label: string;
  value: string;
  /** Drawn filled: Approve, or the choice the asker marked as recommended. */
  recommended?: boolean;
  /** The choice's button word when it differs from `label` (D-28, shared/approvalCompact.ts): what a two-button surface draws. */
  short?: string;
}

/**
 * A button's value with the version of the question it was drawn for: `approve::v2`. A small
 * surface sends a value back as it came, so this is how a tap says which version it answers, and
 * the computer refuses a tap on a card whose question the asker has since updated. The version
 * goes last because the watch and the iPhone log a value only by how it starts (`choice:` hides
 * the label).
 */
export function versionedValue(version: number, value: string): string {
  return `${value}::v${version}`;
}

/** Something waiting on the person: an approval, or a Pane waiting at a prompt in its terminal. */
export interface WidgetQuestion {
  id: string;
  kind: 'approval' | 'terminal';
  /** Who asks: the Pane's or Session's name. */
  from: string;
  /**
   * What the widgets, the hold menu and the Watch draw as the question: an approval's headline
   * (the same as `headline`, D-28), "Allow Bash?" for a permission request, or "Waiting in its
   * terminal". It held an approval's whole title before the short text; builds already on phones
   * draw this field, so they show the headline with no store build. The whole title is `title`.
   */
  question: string;
  /** The whole title, for a surface with room for it (the Watch's confirm step). The same as `question` for a terminal prompt. */
  title: string;
  /** Epoch ms it started waiting. */
  at: number;
  /** An approval's choice labels, recommended first, three at most. The phone's widgets draw none. */
  choices: string[];
  /**
   * The two buttons the Apple Watch card offers, in the order drawn (the recommended or approving
   * one last, so it sits on the right; with no recommended choice, in the order given and neither
   * filled). Empty when one tap can't answer: a typed reply, more or fewer than two choices,
   * several questions, a lease, or an agent's own prompt (its command is too long for the card).
   */
  quick: WidgetQuickAnswer[];
  /**
   * Every one-tap answer, for the Apple Watch app, which has room for a button each: Approve then
   * Deny for a plain approval, or all of a question's choices, the recommended one first. Empty
   * when no single tap answers (see `quick`).
   */
  options: WidgetQuickAnswer[];
  /** The question takes a typed answer, which the watch app can dictate. */
  reply: boolean;
  /**
   * The question in a few words for small surfaces (the Live Activity, D-28): the agent's
   * `compact.headline` when its computer sends one, else cut down from `question`
   * (shared/approvalCompact.ts), at most 40 characters.
   */
  headline: string;
  /** The agent's `compact.subhead`, else the subtitle's first sentence cut down, at most 80; null without either. */
  subhead: string | null;
  /**
   * One button word per choice, in the order of the approval's choices (a choice's `short`, else cut
   * down, at most 12): what a button shows. Empty without choices, with several questions, and for a terminal prompt.
   */
  words: string[];
  /** "Open · 3 choices" or "Open · 4 questions": what a two-button surface shows for an approval it can't answer; null otherwise. */
  open: string | null;
  /**
   * The approval's version (1 until the asker updates it): an answer from a small surface is sent
   * only for the version it showed. The watch is not sent this field, so each button's `value`
   * names it too.
   */
  revision: number;
  /**
   * One tap from the phone may answer it (the live-activity plan's S-7): `quick` has two buttons,
   * and its computer can be reached and is not paired read only.
   */
  answerable: boolean;
  /** `pane://approval/<notifyId>?host=<computer>` for an approval, the Pane's link for a terminal prompt. */
  link: string;
}

/** What a hold-menu item's icon draws. The iPhone draws one colour, so the shape says it; Android tints it with `status`. */
type WidgetMenuIcon = 'counts' | 'offline' | 'approval' | 'terminal' | 'pane' | 'pin' | 'new' | 'pair';

/** One item of the menu a long press on Pane's icon shows, worked out here so the native side only hands it to the system. */
export interface WidgetMenuItem {
  /**
   * The item's link, so it is stable for what it opens, computer included (`pane://home?tile=needs`,
   * `pane://approval/<id>?host=<computer>`, `pane://pane/<id>?host=<computer>`, `pane://new?host=<computer>`,
   * `pane://home` to pair). Android keeps a shortcut dragged to the Home Screen by it.
   */
  id: string;
  icon: WidgetMenuIcon;
  /** The colour Android tints the icon: a Pane's status, `needs` for what waits; null for neutral. */
  status: WidgetStatus | null;
  /** iPhone's first line: "2 need you", the question, a Pane's name, "New Session". */
  title: string;
  /** iPhone's second line: "4 working · 3 pinned · 12 all", "rate-limit-retries · 9:41", "Last opened 9:50". Clock times, never ages: the menu does not redraw by itself. */
  subtitle: string | null;
  /** Android's one line, cut at a word to fit a launcher's label. */
  label: string;
  link: string;
}

/** One computer's line on the Status board. */
export interface WidgetMachine {
  key: string;
  name: string;
  color: WidgetColor;
  /** False while the phone has no fresh answer from it: its name draws muted. */
  reachable: boolean;
  /**
   * Beside the name: "2 need you", "3 working", "Idle", "Offline since 9:40", "Can't reach", or
   * "Not up to date" when it answered without its statuses or approvals.
   */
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
  /**
   * Home's four counts (All panes, Needs you, Working, Pinned), and Ready, which builds from
   * before Pinned still draw; null draws a dash (a count the phone can't vouch for).
   */
  counts: { all: number | null; needs: number | null; working: number | null; ready: number | null; pinned: number | null };
  /**
   * Set while nothing is known to wait but a computer didn't say (`counts.needs` is null): what the
   * Needs you widget says in place of "All clear", and in `locked` with no computer named, for the
   * lock screen and the Watch. Builds from before runtime 1.25 don't read it.
   */
  unsure: { text: string; locked: string } | null;
  /** Saved computers in saved order. */
  machines: WidgetMachine[];
  /** Recent Panes: Pinned, then the Panes last opened. */
  pinned: WidgetPaneRow[];
  recent: WidgetPaneRow[];
  /** Needs you: what waits, oldest first, then the Panes whose agent works or finished unseen. */
  waiting: WidgetQuestion[];
  working: WidgetPaneRow[];
  ready: WidgetPaneRow[];
  /** The hold menu: at most four items in order, never none. */
  menu: WidgetMenuItem[];
  /** The Pane this phone opened last, pinned or not. */
  lastOpened: WidgetPaneRow | null;
  /** The first pinned Pane: the Lock Screen's rectangular Recent Panes shows it. */
  topPin: WidgetPaneRow | null;
  /** What the Live Activity needs that the lists above can't give (features/liveBoard/liveBoard.ts). */
  live: WidgetLive;
}

/** The Live Activity's part of the snapshot. Only computers the phone can reach count here. */
export interface WidgetLive {
  /** Home's four counts over the computers that answered this time; a computer that can't be reached is left out, not dashed. */
  counts: { all: number; needs: number; working: number; pinned: number };
  /**
   * The working Pane longest without news, on a computer that answered: the board's one line.
   * Computers report no "working since", so its last activity stands in for it.
   */
  longest: WidgetPaneRow | null;
  /** Computers that can't be reached, in saved order, with the clock time they were last heard ("9:40"; empty when never). */
  offline: { name: string; since: string }[];
}
