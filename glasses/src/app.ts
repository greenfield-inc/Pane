// The glasses app's state machine: home (one list across every computer) ↔ card ↔ full question;
// home → terminal; home → an away computer's Retry page.
// It reads and acts through a PaneSource (the demo or the paired computers) and draws through `show`.
import type { NotifyAnswer } from '../../shared/types/notify';
import { BRIGHT, type Page } from './display';
import type { Gesture } from './input';
import { LIST_MARKS, homeListPage, homeRows, outlineRowAt, type HomeListView, type HomeRow, type ListMarks } from './homeList';
import { CHOICE_KEYS, GlassesError, KEY_WAIT_MS, SCREEN_RECONNECTING, SEND_UNCONFIRMED, spokenAnswer, type Card, type Computer, type Dictation, type PaneEntry, type PaneSource, type SessionRequest, type TerminalKey, type TerminalScreen } from './model';
import { findMenu, type Menu } from './menu';
import {
  HALF_PAGE,
  KEY_LIST,
  TERMINAL_LINES,
  awayPage,
  ambientPage,
  bannerPage,
  cardPage,
  cardRows,
  connectingPage,
  dictationPage,
  fullQuestionPage,
  infoCardPage,
  keyListPage,
  keysRefusedPage,
  newSessionPage,
  noComputerPage,
  pickerPage,
  problemPage,
  refusedPage,
  terminalFooter,
  unjoinedPage,
  terminalLines,
  terminalPage,
  voiceAnswerPage,
  wrapRows,
  type AmbientMachine,
} from './screens';
import { isRule, trimChrome } from './terminal';
import type { Cancel } from './timers';

/** How often an open terminal reads the host's screen, and faster while its agent works. */
const SCREEN_POLL_MS = 1_000;
const SCREEN_POLL_WORKING_MS = 500;
/** How many terminal lines a card shows as context. */
const CARD_CONTEXT_LINES = 6;
/** Earlier screen reads kept to spot a footer that never changes. */
const EARLIER_READS = 3;
/** While held at your message, the saved output is read at most this often, and only this much of it. */
const HOLD_READ_MS = 1_000;
const HOLD_LINES = 150;
/** How long after a send your line may take to show up before the view stops waiting for it. */
const HOLD_FIND_MS = 5_000;
/** Your line is found by its first characters, which fit on its first row. */
const HOLD_MATCH_CHARS = 40;
const MENU_CHANGED = 'The menu changed, so nothing was sent';
/** The keys that answer a prompt; arrows and Tab only move within one. */
const ANSWER_KEYS: ReadonlySet<TerminalKey> = new Set(['enter', 'escape']);
const MENU_CHANGED_CODE = 'ERR_GLASSES_MENU_CHANGED';
const KEY_DROPPED_CODE = 'ERR_GLASSES_KEY_DROPPED';
/** A hold at least this long can hold words. */
const SPOKEN_MS = 1_000;
const NUMBER_IGNORED = "The menu didn't take its number; answer it with keys";
/** How long after a choice's number the menu should be gone. */
const PICK_SETTLE_MS = 1_000;
/** Ambient mode: untouched this long, the glasses go quiet; a card that arrives then shows this long. */
const IDLE_MS = 30_000;
const BANNER_MS = 15_000;

/** A new Session's name: the first words of what you said, on one line. The host takes up to 120 characters. */
const SESSION_NAME_WORDS = 8;
const SESSION_NAME_CHARS = 60;
/** The host takes a purpose of up to 2,000 characters. */
const SESSION_GOAL_CHARS = 2_000;
/** Control and format characters (zero-width, bidi) and line breaks, which the host refuses in a name. */
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** What you said as a Session's purpose, and a short name from its first words. */
function sessionRequest(transcript: string): SessionRequest {
  const goal = transcript.replace(HIDDEN_CHARACTERS, ' ').replace(/\s+/g, ' ').trim().slice(0, SESSION_GOAL_CHARS);
  const words = goal.split(' ').slice(0, SESSION_NAME_WORDS).join(' ');
  const name = (words.length > SESSION_NAME_CHARS ? words.slice(0, SESSION_NAME_CHARS) : words).replace(/[\s.,;:!?]+$/u, '');
  return { name, goal };
}

const menuKey = (menu: Menu) => menu.identity;
/** What a terminal asks, to tell one question from the next. */
interface Asked {
  menu: string | null;
  /** Whether its agent needs you. */
  needsYou: boolean;
  /** Every row read, without the cursor: what a prompt with no menu reads like. One taller than the screen can differ only near its top. */
  rows: string;
}
const NOTHING_ASKED: Asked = { menu: null, needsYou: false, rows: '' };
function askedBy({ lines, status }: Pick<TerminalScreen, 'lines' | 'status'>): Asked {
  const menu = findMenu(lines);
  return {
    menu: menu && menuKey(menu),
    needsYou: status === 'needs you',
    rows: lines.map((row) => row.replace(/^(\s*)[❯>›»]/u, '$1 ').trim()).filter(Boolean).join('\n'),
  };
}
/** The same menu; or, with none, the same rows, which only matter while the agent needs you. */
function sameQuestion(before: Asked, now: Asked): boolean {
  if (before.menu !== null || now.menu !== null) return before.menu === now.menu;
  return (!before.needsYou && !now.needsYou) || before.rows === now.rows;
}
/** What an Esc or Tab press answers. Output that only moves on asks nothing new. */
const keysAnswer = ({ menu, needsYou, rows }: Asked) => menu ?? (needsYou ? rows : '');
/** Changes when a card asks again: its asker updated it, or the last reply to it could not be read. */
const cardMark = (card: Card) => `${card.version ?? 1}:${card.replyId ?? ''}`;
/** What a card asks. An older computer sends no version, so its words count too. */
const cardAsks = (card: Card) => JSON.stringify([card.key, card.version ?? 1, card.title, card.context ?? '', cardRows(card).map((row) => row.label)]);
/** A failed send's title: words or keys that may have arrived are not called unsent. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- A send's failure is whatever the source threw; only GlassesError's code is read.
const notSentTitle = (name: string, unsent: string, error: unknown, where = 'terminal') => `${name} · ${error instanceof GlassesError && error.code === SEND_UNCONFIRMED ? `check the ${where}` : unsent}`;
/** What the glasses say went wrong, and what to do about it. */
interface Problem { title: string; message: string; next?: string }
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Every catch in the app lands here; it reads only Error and GlassesError fields.
function problemOf(title: string, error: unknown): Problem {
  const problem: Problem = { title, message: error instanceof Error ? error.message : String(error) };
  if (error instanceof GlassesError && error.next) problem.next = error.next;
  return problem;
}

/** One terminal's keys, sent one at a time in the order pressed; a failed key drops the ones queued behind it. */
interface KeyLine { queue: Promise<void>; failures: number }

/** The last index whose row passes `test`, or -1. */
function lastIndex(rows: readonly string[], test: (row: string) => boolean): number {
  for (let index = rows.length - 1; index >= 0; index -= 1) if (test(rows[index] ?? '')) return index;
  return -1;
}

/** Two rows around the cursor, for the Esc / Tab list: the cursor's row and the next, or the last two rows. */
function cursorRows(rows: readonly string[]): string[] {
  const filled = rows.filter((row) => row.trim() && !isRule(row));
  const at = lastIndex(filled, (row) => /^\s*[❯>›»]/u.test(row));
  return at >= 0 ? filled.slice(at, at + 2) : filled.slice(-2);
}

export interface AppDeps {
  source: PaneSource;
  show(page: Page): void;
  /** Root double press: the system exit dialog (shutDownPageContainer(1)). */
  exit(): void;
  /** Turns the glasses microphone on or off. */
  mic(on: boolean): Promise<boolean>;
  later(fn: () => void, ms: number): Cancel;
  now(): number;
  /** "9:40" for a time of day. */
  clock(epochMs: number): string;
  /** How home rows are marked; LIST_MARKS unless set. */
  marks?: ListMarks;
  /** The computer the glasses last started a Session on, kept in the glasses' local storage. */
  lastSessionComputer: { read(): string | null; write(computerId: string): void };
  /** Ambient mode at start; setAmbient changes it. Off when left out. */
  ambient?: boolean;
}

/**
 * scroll: output only, swipes page through it. keys: the whole screen, swipes and press go to the
 * terminal. key-list: Esc and Tab, behind hold in keys mode. keys-refused: the computer turned a key away.
 */
type TerminalMode = 'scroll' | 'keys' | 'key-list' | 'keys-refused';

/** Held at your message after dictation: the page starts at your line while the reply grows below it. */
interface Hold {
  /** The first characters of what you said. */
  text: string;
  sentAt: number;
  /** The saved output from the last read, wrapped, and where your line starts in it (null until it shows). */
  lines: string[];
  start: number | null;
  /** Lines swiped away from `start`; negative is older. */
  offset: number;
  /** The screen at that read, and when it was. */
  readScreen: string;
  readAt: number;
}

interface TerminalState {
  computerId: string;
  entry: PaneEntry;
  /** The screen's rows from the last read, and a few reads before it, oldest first. */
  screen: string[];
  earlier: string[][];
  /** What the live view shows of the screen: the output above the input box, wrapped. */
  lines: string[];
  /** Older output, wrapped; loaded on the first swipe up. */
  scrollback: string[] | null;
  scrolledUp: number;
  /** The half just read, dimmed after a swipe. */
  dim: 'top' | 'bottom' | null;
  mode: TerminalMode;
  /** Why the computer turned a key away (keys-refused). */
  refusal: { message: string; next?: string } | null;
  /** Shown in keys mode's footer until the next key. */
  notice: string | null;
  /** The menu on the last screen read, and the one double press dismissed (until it leaves the screen). */
  menu: Menu | null;
  dismissed: string | null;
  /** What you last answered here, until the screen no longer asks it. */
  answered: Asked | null;
  /** The menu a pick is answering, while it sends keys. */
  picking: Menu | null;
  hold: Hold | null;
}

const NEW_TERMINAL: Omit<TerminalState, 'computerId' | 'entry'> = {
  screen: [], earlier: [], lines: [], scrollback: null, scrolledUp: 0, dim: null,
  mode: 'scroll', refusal: null, notice: null, menu: null, dismissed: null, answered: null, picking: null, hold: null,
};

/** An open card: the question it was last drawn with, and whether that changed since it was opened. */
interface CardView { name: 'card'; key: string; context: string[]; asks: string; updated: boolean }
/** `card` just opened: its own context shows at once, a terminal's rows once they are read. */
const cardView = (card: Card): CardView => ({ name: 'card', key: card.key, context: card.context && !card.panelId ? [card.context] : [], asks: cardAsks(card), updated: false });

type View =
  | { name: 'home' }
  | CardView
  | { name: 'full'; key: string; back: CardView }
  | { name: 'info'; key: string }
  /** Hold on a card: `card` is the question as it read when you started to speak. */
  | { name: 'voice-answer'; card: Card; transcript: string }
  | ({ name: 'terminal' } & TerminalState)
  /** Hold on a terminal: `asked` is what it asked you, and `failures` the keys that had failed, when you started to speak. */
  | ({ name: 'dictation'; transcript: string; asked: Asked; failures: number } & TerminalState)
  /** A row of a computer that isn't live was pressed: why, and Retry. */
  | { name: 'away'; computerId: string; rowName?: string }
  /** Hold on the new-Session row: listening, then starting the Session on `computerId`. */
  | { name: 'new-session'; computerId: string; machine: string; transcript: string; starting: boolean }
  /** The row of a computer that couldn't join was pressed: why, and what to do. */
  | { name: 'unjoined'; machine: string; reason: string }
  | ({ name: 'problem'; back: View } & Problem);

/** The selected home row: its key, and where it was in case it is gone next time. */
interface ListFocus {
  key: string;
  index: number;
}

export class GlassesApp {
  private view: View = { name: 'home' };
  /** The selected home row; null is the top of the list. */
  private homeFocus: ListFocus | null = null;
  /** Shown in the home header after an answer, until the next swipe. */
  private confirmation: string | undefined;
  /** Cards answered here, by key, hidden until the computer's next Notify state drops them or they ask again (cardMark). */
  private readonly answered = new Map<string, string>();
  /** Info cards read here, gone from the list until the computer's next Notify state drops them. */
  private readonly read = new Set<string>();
  private dictation: Dictation | null = null;
  /** Counts holds; a voice startup that finishes after its hold ended sees a newer number and stands down. */
  private listening = 0;
  private poll: Cancel | null = null;
  /** Counts screen reads; only the newest one draws or schedules the next. */
  private reads = 0;
  private holdReading = false;
  /** Each terminal's keys, so a slow computer holds up only its own. */
  private readonly keyLines = new Map<string, KeyLine>();
  /** Problems with something sent earlier that wait their turn (tellLate). */
  private readonly late: Problem[] = [];
  /** When the current hold started; null from its release on, so a second release sends nothing. */
  private heldAt: number | null = null;
  /** Whether the microphone sent anything during this hold. */
  private heard = false;
  /** The tab this open already resumed, so a tab that stops again is not restarted behind the user. */
  private resumed: string | null = null;
  /** The computer of the last Pane opened here, where a new Session starts when none was started here yet. */
  private lastOpenedOn: string | null = null;
  private readonly unsubscribe: () => void;

  /** Every card key seen so far, so a question that just arrived can be told apart. */
  private readonly seen = new Set<string>();

  private ambient: boolean;
  /**
   * Quiet: the ambient screen replaces the page while the view underneath stays as it was.
   * `banner` holds the cards that arrived while quiet, oldest first.
   */
  private quiet: { banner: string[] } | null = null;
  /** When the glasses go quiet unless touched; one timer checks it. */
  private idleAt = 0;
  private idleTimer: Cancel | null = null;
  private bannerTimer: Cancel | null = null;
  /** The hold that woke the glasses: its release sends nothing. */
  private wokeByHold = false;

  constructor(private readonly deps: AppDeps) {
    this.ambient = deps.ambient ?? false;
    for (const card of deps.source.cards()) this.seen.add(card.key);
    this.unsubscribe = deps.source.subscribe(() => this.sourceChanged());
    this.render();
    this.touched();
  }

  dispose(): void {
    this.unsubscribe();
    this.stopPolling();
    this.idleTimer?.cancel();
    this.bannerTimer?.cancel();
    this.listening += 1;
    this.dictation?.cancel();
  }

  private cards(): Card[] {
    return this.deps.source.cards().filter((card) => this.answered.get(card.key) !== cardMark(card) && !this.read.has(card.key));
  }

  private card(key: string): Card | undefined {
    return this.cards().find((card) => card.key === key);
  }

  /** The home list's rows as the computers have them now, without cards answered here. */
  private rows(): HomeRow[] {
    const computers = this.deps.source.computers();
    // The firmware list (outline marks) can't tell which row a hold is on, so it has no new-Session row.
    const newOn = this.marks() === 'logos' ? this.newSessionComputer(computers) : undefined;
    return homeRows(computers, this.cards(), this.deps.source.unjoined(), newOn);
  }

  /** Where a new Session starts: the computer last started on, else that of the last Pane opened, else the first. */
  private newSessionComputer(computers: readonly Computer[]): Computer | undefined {
    const preferred = [this.deps.lastSessionComputer.read(), this.lastOpenedOn];
    for (const id of preferred) {
      const found = id ? computers.find((computer) => computer.id === id) : undefined;
      if (found) return found;
    }
    return computers[0];
  }

  /** The selected row's index: the focused row, or the one now nearest its place. */
  private selected(rows: readonly HomeRow[]): number {
    const focus = this.homeFocus;
    if (!focus) return 0;
    const found = rows.findIndex((row) => row.key === focus.key);
    return found >= 0 ? found : Math.max(0, Math.min(focus.index, rows.length - 1));
  }

  /** Selects the first row `test` matches; with none, the selection stays where it was. */
  private focusOn(test: (row: HomeRow) => boolean): void {
    const rows = this.rows();
    const index = rows.findIndex(test);
    const row = rows[index];
    if (row) this.homeFocus = { key: row.key, index };
  }

  private sourceChanged(): void {
    const keys = new Set(this.deps.source.cards().map((card) => card.key));
    for (const key of this.answered.keys()) if (!keys.has(key)) this.answered.delete(key);
    for (const key of this.read) if (!keys.has(key)) this.read.delete(key);
    const arrived = this.deps.source.cards().filter((card) => !this.seen.has(card.key));
    for (const card of arrived) this.seen.add(card.key);
    // At the top of the list, a new question takes the selection (journey J2): the first row under the new-Session row.
    if (this.view.name === 'home' && arrived.some((card) => card.waiting) && (this.homeFocus?.index ?? 0) <= 1) this.focusOn((row) => row.kind === 'question');
    const view = this.view;
    // A card answered on another screen leaves; go home rather than show a stale question.
    if ((view.name === 'card' || view.name === 'full' || view.name === 'info') && !this.card(view.key)) this.view = { name: 'home' };
    // A computer that answers again needs no Retry page.
    if (view.name === 'away' && this.deps.source.computers().find((computer) => computer.id === view.computerId)?.status === 'live') this.view = { name: 'home' };
    if (this.quiet) this.updateBanner(arrived);
    this.render();
  }

  // ---------- drawing ----------

  private render(): void {
    this.noteUpdate();
    this.deps.show(this.quiet ? this.quietPage(this.quiet) : this.page());
  }

  /** A card whose question changed since it was drawn says so, also when it was under another page meanwhile. */
  private noteUpdate(): void {
    const { view } = this;
    const card = view.name === 'card' ? this.card(view.key) : undefined;
    if (view.name !== 'card' || !card) return;
    const asks = cardAsks(card);
    if (asks !== view.asks) this.view = { ...view, asks, updated: true };
  }

  private quietPage(quiet: { banner: string[] }): Page {
    const newest = this.bannerCard();
    const source = this.deps.source;
    const computers = source.computers();
    const os = (computerId: string) => computers.find((computer) => computer.id === computerId)?.os ?? null;
    if (newest) return bannerPage(newest, quiet.banner.length, os(newest.computerId));
    if (!source.demo && computers.length && !computers.some((computer) => computer.status === 'live' || computer.status === 'connecting')) return ambientPage('unreachable');
    const cards = this.cards();
    const machines: AmbientMachine[] = [];
    for (const card of [...cards].sort((a, b) => b.createdAt - a.createdAt)) {
      if (!machines.some((machine) => machine.name === card.machine)) machines.push({ name: card.machine, os: os(card.computerId) });
    }
    const questions = cards.filter((card) => card.waiting).length;
    return ambientPage({ machines, questions, updates: cards.length - questions });
  }

  private page(): Page {
    const view = this.view;
    const source = this.deps.source;
    switch (view.name) {
      case 'home':
        return this.homePage();
      case 'card': {
        const card = this.card(view.key);
        return card ? { ...cardPage(card, view.context, view.updated), asks: view.asks } : this.homePage();
      }
      case 'full': {
        const card = this.card(view.key);
        return card ? fullQuestionPage(card) : this.homePage();
      }
      case 'info': {
        const card = this.card(view.key);
        return card ? infoCardPage(card) : this.homePage();
      }
      case 'voice-answer':
        return voiceAnswerPage(view.card, view.transcript);
      case 'terminal':
        return this.terminalPage(view);
      case 'dictation':
        return dictationPage(view.entry, view.lines, view.transcript);
      case 'away': {
        const computer = source.computers().find((candidate) => candidate.id === view.computerId);
        if (!computer) return this.homePage();
        return computer.refusal ? refusedPage(computer.name, computer.refusal) : awayPage(computer, this.deps.clock, view.rowName);
      }
      case 'new-session':
        return newSessionPage(view.machine, view.transcript, view.starting);
      case 'unjoined':
        return unjoinedPage(view.machine, view.reason);
      case 'problem':
        return problemPage(view.title, view.message, view.next);
    }
  }

  /** No computer answers and none has rows to show: home is one page about that. */
  private unreachable(): boolean {
    const source = this.deps.source;
    const computers = source.computers();
    return !source.demo && computers.length > 0 && computers.every((computer) => computer.status !== 'live' && !computer.entries.length);
  }

  private homePage(): Page {
    const computers = this.deps.source.computers();
    if (this.unreachable()) {
      const refused = computers.find((computer) => computer.refusal);
      if (refused?.refusal) return refusedPage(refused.name, refused.refusal);
      if (computers.some((computer) => computer.status === 'offline')) return noComputerPage(computers.length, computers.find((computer) => computer.hint)?.hint);
      return connectingPage(computers.length);
    }
    const rows = this.rows();
    const view: HomeListView = { selected: this.selected(rows), marks: this.marks() };
    if (this.confirmation) view.confirmation = this.confirmation;
    return homeListPage(rows, view, this.deps.clock);
  }

  private marks(): ListMarks {
    return this.deps.marks ?? LIST_MARKS;
  }

  private computerName(id: string): string {
    return this.deps.source.computers().find((computer) => computer.id === id)?.name ?? 'Computer';
  }

  private elsewhere(state: TerminalState): Card | undefined {
    return this.cards().find((card) => !(card.computerId === state.computerId && card.panelId === state.entry.panelId));
  }

  /** The picker's menu, when one shows: the menu being picked, or a menu not dismissed. */
  private pickerMenu(state: TerminalState): Menu | null {
    if (state.picking) return state.picking;
    if (state.mode !== 'scroll' || !state.menu || state.dismissed === menuKey(state.menu)) return null;
    return state.menu;
  }

  private terminalPage(state: TerminalState): Page {
    const elsewhere = this.elsewhere(state);
    switch (state.mode) {
      case 'keys-refused':
        return keysRefusedPage(state.entry, state.refusal?.message ?? '', state.refusal?.next);
      case 'key-list':
        return { ...keyListPage(cursorRows(state.screen), terminalFooter(elsewhere)), asks: `${state.entry.panelId} ${keysAnswer(askedBy({ lines: state.screen, status: state.entry.status }))}` };
      case 'keys':
        return terminalPage({
          entry: state.entry, keys: true, scrolledUp: 0, lines: terminalLines(state.screen).slice(-TERMINAL_LINES),
          footer: state.notice ? { text: state.notice, brightness: BRIGHT } : terminalFooter(elsewhere, 'double press = done'),
        });
      case 'scroll':
        break;
    }
    const footer = terminalFooter(elsewhere);
    const menu = this.pickerMenu(state);
    if (menu) return { ...pickerPage(state.entry, menu.question, menu.choices, state.picking !== null, footer), asks: `${state.entry.panelId} ${menuKey(menu)}` };
    const page = { entry: state.entry, scrolledUp: state.scrolledUp, footer, dim: state.dim };
    const hold = state.hold;
    if (hold && hold.start !== null) {
      const top = this.heldTop(hold);
      return terminalPage({ ...page, lines: hold.lines.slice(top, top + TERMINAL_LINES), more: Math.max(0, hold.lines.length - top - TERMINAL_LINES) });
    }
    if (!state.scrolledUp || !state.scrollback) return terminalPage({ ...page, lines: state.lines.slice(-TERMINAL_LINES) });
    const end = state.scrollback.length - state.scrolledUp;
    return terminalPage({ ...page, lines: state.scrollback.slice(Math.max(0, end - TERMINAL_LINES), end) });
  }

  /** The held page's first line. */
  private heldTop(hold: Hold): number {
    return Math.max(0, Math.min((hold.start ?? 0) + hold.offset, hold.lines.length - 1));
  }

  // ---------- input ----------

  handle(gesture: Gesture): void {
    if (gesture.type === 'audio') {
      if (this.dictation) this.heard = true;
      this.dictation?.push(gesture.pcm);
      return;
    }
    if (gesture.type === 'foreground') {
      this.deps.source.retry();
      if (this.view.name === 'terminal' || this.view.name === 'dictation') this.markViewed(this.view.computerId, this.view.entry);
      if (this.quiet) this.wake();
      else this.render();
      this.touched();
      return;
    }
    if (gesture.type === 'background' || gesture.type === 'exit') {
      if (this.view.name === 'terminal' || this.view.name === 'dictation') this.markViewed(this.view.computerId, this.view.entry);
      return;
    }
    if (gesture.type === 'release' && this.wokeByHold) {
      this.wokeByHold = false;
      return;
    }
    if (this.quiet) {
      this.onQuiet(gesture);
      this.touched();
      return;
    }
    this.touched();
    // Held and released again while the first words are still on their way: those go out, and this is nothing.
    if (gesture.type === 'release' && this.heldAt === null) return;
    const view = this.view;
    switch (view.name) {
      case 'home': this.onHome(gesture); break;
      case 'card': this.onCard(view, gesture); break;
      case 'full': if (gesture.type === 'double' || gesture.type === 'press') this.go(view.back); break;
      case 'info':
        // Leaving an info card marks it read, so its row leaves the list.
        if (gesture.type === 'double') {
          this.read.add(view.key);
          this.goHome();
        }
        break;
      case 'voice-answer': if (gesture.type === 'release') void this.finishVoiceAnswer(view.card); break;
      case 'terminal': this.onTerminal(view, gesture); break;
      case 'dictation': if (gesture.type === 'release') void this.finishDictation(view); break;
      case 'away':
        // Retry goes back to the list, where the computer's rows show it connecting.
        if (gesture.type === 'press') this.deps.source.retry(view.computerId);
        if (gesture.type === 'press' || gesture.type === 'double') this.go({ name: 'home' });
        break;
      case 'new-session':
        if (view.starting) break;
        if (gesture.type === 'release') void this.finishNewSession(view);
        else if (gesture.type === 'double') this.cancelNewSession();
        break;
      case 'unjoined': if (gesture.type === 'double' || gesture.type === 'press') this.goHome(); break;
      case 'problem':
        if (gesture.type !== 'double' && gesture.type !== 'press') break;
        this.go(view.back);
        // The terminal behind it was not read meanwhile, and may ask something else by now.
        if (this.view.name === 'terminal') this.readNow();
        break;
    }
  }

  private go(view: View): void {
    const left = this.view;
    if ((left.name === 'terminal' || left.name === 'dictation') && view.name !== 'terminal' && view.name !== 'dictation') {
      this.stopPolling();
      this.markViewed(left.computerId, left.entry);
    }
    this.view = view;
    this.render();
    this.tellLate();
  }

  /** Home with the row `test` matches selected, or where you left it. */
  private goHome(test?: (row: HomeRow) => boolean): void {
    if (test) this.focusOn(test);
    this.go({ name: 'home' });
  }

  private onHome(gesture: Gesture): void {
    const source = this.deps.source;
    const computers = source.computers();
    if (this.unreachable()) {
      if (gesture.type === 'press') {
        // Retry now: a computer allowed again shows "Connecting…", then home, or its refusal again.
        const refused = computers.filter((computer) => computer.refusal);
        if (refused.length) for (const computer of refused) source.retry(computer.id);
        else source.retry();
        this.render();
      } else if (gesture.type === 'double') this.deps.exit();
      return;
    }
    const rows = this.rows();
    const index = this.selected(rows);
    const row = rows[index];
    switch (gesture.type) {
      case 'up':
      case 'down': {
        // The firmware list (outline marks) moves its own selection.
        if (this.marks() === 'outline') return;
        const next = Math.max(0, Math.min(rows.length - 1, index + (gesture.type === 'down' ? 1 : -1)));
        const target = rows[next];
        this.homeFocus = target ? { key: target.key, index: next } : null;
        this.confirmation = undefined;
        this.render();
        return;
      }
      case 'press':
        if (row) this.openRow(row, index);
        return;
      case 'select': {
        if (this.marks() !== 'outline') return;
        const pressed = outlineRowAt(rows, gesture.index, this.deps.clock);
        if (pressed) this.openRow(pressed, rows.indexOf(pressed));
        return;
      }
      case 'hold':
        // The firmware list doesn't report its selection, so outline marks answer by press only.
        if (this.marks() !== 'logos') return;
        if (row?.kind === 'question') void this.startVoiceAnswer(row.card);
        else if (row?.kind === 'new') void this.startNewSession(row.computerId, row.machine);
        return;
      case 'double':
        this.deps.exit();
        return;
      default:
        return;
    }
  }

  /**
   * A question opens its card, an info card its message, a live row its terminal; a row of an away
   * computer says why and offers Retry, and one of a computer that couldn't join says why.
   */
  private openRow(row: HomeRow, index: number): void {
    this.homeFocus = { key: row.key, index };
    this.confirmation = undefined;
    if (row.kind === 'new') {
      this.confirmation = 'Hold, say what the Session is for, release';
      this.render();
    } else if (row.kind === 'question') this.openCard(row.card);
    else if (row.kind === 'info') this.go({ name: 'info', key: row.card.key });
    else if (row.kind === 'computer' && row.reason) this.go({ name: 'unjoined', machine: row.machine, reason: row.reason });
    else if (row.kind === 'entry' && row.status === 'live') this.openTerminal(row.computerId, row.entry);
    else this.go(row.kind === 'entry' ? { name: 'away', computerId: row.computerId, rowName: row.entry.name } : { name: 'away', computerId: row.computerId });
  }

  /** A banner's card opens as its row in the list does: a question its card, an info card its message. */
  private openEntry(card: Card): void {
    if (card.waiting) this.openCard(card);
    else this.go({ name: 'info', key: card.key });
  }

  /** Matches the home row for `card`. */
  private rowFor(card: Card): (row: HomeRow) => boolean {
    return (row) => (row.kind === 'question' || row.kind === 'info') && row.card.key === card.key;
  }

  private openCard(card: Card): void {
    this.go(cardView(card));
    if (!card.panelId) return;
    void this.deps.source.screen(card.computerId, card.panelId).then((screen) => {
      const view = this.view;
      if (view.name !== 'card' || view.key !== card.key) return;
      this.view = { ...view, context: trimChrome(screen.lines).filter((line) => line.trim()).slice(-CARD_CONTEXT_LINES) };
      this.render();
    }, () => {
      // Context is a nicety: the card works without the terminal lines.
    });
  }

  private onCard(view: CardView, gesture: Gesture): void {
    const card = this.card(view.key);
    if (!card) {
      this.goHome();
      return;
    }
    if (gesture.type === 'double') this.goHome((row) => row.kind === 'question' && row.card.key === card.key);
    else if (gesture.type === 'hold') void this.startVoiceAnswer(card);
    else if (gesture.type === 'select') {
      const row = cardRows(card)[gesture.index];
      if (!row) return;
      if (row.kind === 'read-all') this.go({ name: 'full', key: card.key, back: view });
      else if (row.kind === 'choice') void this.sendAnswer(card, { choice: row.label }, `Answered ${card.paneName}: ${row.label}`);
      else if (row.kind === 'approve') void this.sendAnswer(card, { approved: row.approved }, `Answered ${card.paneName}: ${row.label}`);
    }
  }

  /** Answers `card` as it was shown: the computer refuses it, in plain words, once that question changed or ended. */
  private async sendAnswer(card: Card, answer: NotifyAnswer, confirmation: string): Promise<void> {
    this.answered.set(card.key, cardMark(card));
    this.confirmation = confirmation;
    // The row in the answered question's place is selected: the next question, if any.
    this.go({ name: 'home' });
    try {
      await this.deps.source.answer(card, answer);
    } catch (error) {
      this.answered.delete(card.key);
      this.confirmation = undefined;
      this.showLate(notSentTitle(card.paneName, 'not answered', error, 'card'), error);
    }
  }

  private async startVoiceAnswer(card: Card): Promise<void> {
    // A spoken secret would pass through the transcription provider.
    if (card.ui === 'secret') return;
    if (!spokenAnswer(card, 'words')) {
      this.showProblem(card.paneName, new GlassesError('ERR_GLASSES_CHOICES_ONLY', "This question takes only its own choices, so it can't be answered by voice.", card.questions?.length ? 'Answer it on your phone or computer.' : 'Pick one from its list.'), cardView(card));
      return;
    }
    this.go({ name: 'voice-answer', card, transcript: '' });
    try {
      await this.startListening(card.computerId, (text) => {
        const view = this.view;
        if (view.name === 'voice-answer' && view.card === card) {
          this.view = { ...view, transcript: text };
          this.render();
        }
      });
    } catch (error) {
      this.showProblem(`${card.paneName} · ${card.machine}`, error, cardView(card));
    }
  }

  /** Sends what you said to the question you heard, never to one that took its place: if it can't, you are told. */
  private async finishVoiceAnswer(card: Card): Promise<void> {
    const back = (): View => (this.card(card.key) ? cardView(card) : { name: 'home' });
    let text = '';
    try {
      text = await this.stopListening();
    } catch (error) {
      this.showProblem(`${card.paneName} · not answered`, error, back());
      return;
    }
    const answer = text ? spokenAnswer(card, text) : null;
    if (answer) await this.sendAnswer(card, answer, `Replied to ${card.paneName}: "${text}"`);
    else this.go(back());
  }

  // ---------- a new Session ----------

  private async startNewSession(computerId: string, machine: string): Promise<void> {
    const title = `New Session on ${machine}`;
    const computer = this.deps.source.computers().find((candidate) => candidate.id === computerId);
    if (computer?.status !== 'live') {
      const error = computer?.refusal
        ? new GlassesError('ERR_GLASSES_SESSION_REFUSED', `${machine} refused these glasses, so no Session was started.`, computer.refusal.next)
        : new GlassesError('ERR_GLASSES_SESSION_OFFLINE', `${machine} is offline, so no Session was started.`, 'Hold again once it is back.');
      this.showProblem(title, error, { name: 'home' });
      return;
    }
    this.go({ name: 'new-session', computerId, machine, transcript: '', starting: false });
    try {
      await this.startListening(computerId, (text) => {
        const view = this.view;
        if (view.name === 'new-session' && view.computerId === computerId && !view.starting) {
          this.view = { ...view, transcript: text };
          this.render();
        }
      });
    } catch (error) {
      this.showProblem(title, error, { name: 'home' });
    }
  }

  /** Release: starts the Session with what you said as its purpose, then opens it. Nothing said starts nothing. */
  private async finishNewSession(view: Extract<View, { name: 'new-session' }>): Promise<void> {
    const stopping = this.stopListening();
    // A double press while the last words are written down still cancels: it counts a newer hold.
    const attempt = this.listening;
    let text: string;
    try {
      text = await stopping;
    } catch (error) {
      if (attempt !== this.listening) return;
      this.showProblem(`New Session on ${view.machine} · not started`, error, { name: 'home' });
      return;
    }
    if (attempt !== this.listening) return;
    const request = sessionRequest(text);
    // Nothing said, or only a breath the transcriber wrote as punctuation.
    if (!request.name) {
      this.goHome();
      return;
    }
    this.go({ ...view, transcript: text, starting: true });
    let entry: PaneEntry;
    try {
      entry = await this.deps.source.createSession(view.computerId, request);
    } catch (error) {
      this.showProblem(`New Session on ${view.machine} · not started`, error, { name: 'home' });
      return;
    }
    this.deps.lastSessionComputer.write(view.computerId);
    this.openTerminal(view.computerId, entry);
  }

  /** Double press while listening: stops listening and starts nothing. */
  private cancelNewSession(): void {
    this.listening += 1;
    this.dictation?.cancel();
    this.dictation = null;
    void this.deps.mic(false).catch(() => false);
    this.goHome();
  }

  // ---------- terminal ----------

  /**
   * Opening and leaving a Pane mark it viewed on its computer, so what was read here stops
   * showing as new on the desktop and phone. A Session has no viewed marker. Best effort.
   */
  private markViewed(computerId: string, entry: PaneEntry): void {
    if (entry.kind === 'pane') void this.deps.source.markViewed(computerId, entry.id).catch(() => {});
  }

  private openTerminal(computerId: string, entry: PaneEntry): void {
    this.resumed = null;
    this.lastOpenedOn = computerId;
    this.markViewed(computerId, entry);
    this.go({ name: 'terminal', computerId, entry, ...NEW_TERMINAL });
    this.stopPolling();
    void this.refreshScreen();
  }

  private stopPolling(): void {
    this.poll?.cancel();
    this.poll = null;
  }

  /** The open terminal, when it is still the one `panelId` names. */
  private terminalOn(panelId: string): Extract<View, { name: 'terminal' }> | null {
    const view = this.view;
    return view.name === 'terminal' && view.entry.panelId === panelId ? view : null;
  }

  private update(state: Extract<View, { name: 'terminal' }>, change: Partial<TerminalState>): void {
    this.view = { ...state, ...change };
    this.render();
    this.tellLate();
  }

  /** Reads the screen now rather than at the next poll, so a key's effect shows quickly. */
  private readNow(): void {
    this.stopPolling();
    void this.refreshScreen();
  }

  /** Reads the host's rendered screen, then schedules the next read while the terminal stays open. */
  private async refreshScreen(): Promise<void> {
    const view = this.view;
    if (view.name !== 'terminal' && view.name !== 'dictation') return;
    const { computerId, entry } = view;
    const read = ++this.reads;
    let working = entry.status === 'working';
    try {
      const screen = await this.deps.source.screen(computerId, entry.panelId);
      working = screen.status === 'working';
      // A tab opened while stopped starts once, as opening it in Pane does; polling shows it come up.
      if (screen.status === 'stopped' && this.resumed !== entry.panelId) {
        this.resumed = entry.panelId;
        await this.deps.source.resume(computerId, entry.panelId);
      }
      const current = this.view;
      if (read === this.reads && (current.name === 'terminal' || current.name === 'dictation') && current.entry.panelId === entry.panelId) {
        const earlier = [...current.earlier, current.screen].filter((rows) => rows.length).slice(-EARLIER_READS);
        const lines = terminalLines(trimChrome(screen.lines, earlier));
        const menu = findMenu(screen.lines);
        const next: TerminalState = { ...current, screen: screen.lines, earlier, lines, menu, entry: { ...current.entry, status: screen.status, agent: screen.agent } };
        // A dismissed menu that leaves the screen can come back as a new one.
        if (!menu) next.dismissed = null;
        if (next.answered && !sameQuestion(next.answered, askedBy(screen))) next.answered = null;
        // A new menu takes over a held view: the picker shows it.
        if (menu && next.hold && next.dismissed !== menuKey(menu)) next.hold = null;
        this.view = current.name === 'terminal' ? { ...next, name: 'terminal' } : { ...next, name: 'dictation', transcript: current.transcript, asked: current.asked, failures: current.failures };
        // Scrolled up, the view stays where the person put it; press opens keys mode at live.
        const still = current.name === 'terminal' && (current.mode !== 'scroll' || !current.scrolledUp || this.pickerMenu(next));
        if (still) this.render();
        if (current.name === 'terminal' && next.hold) void this.readHeld(entry.panelId);
      }
    } catch (error) {
      // A drop keeps the last screen up and reading; only a computer that stopped reconnecting is a problem.
      const reconnecting = error instanceof GlassesError && error.code === SCREEN_RECONNECTING;
      if (!reconnecting && this.view.name === 'terminal' && read === this.reads) {
        this.showProblem(entry.name, error, { name: 'home' });
        return;
      }
    }
    const still = this.view;
    if (!this.quiet && read === this.reads && (still.name === 'terminal' || still.name === 'dictation') && still.entry.panelId === entry.panelId) {
      this.poll = this.deps.later(() => void this.refreshScreen(), working ? SCREEN_POLL_WORKING_MS : SCREEN_POLL_MS);
    }
  }

  /**
   * Held at your message: reads the saved output when the screen changed, at most once a second,
   * and finds your line again. A line that is gone (the screen was cleared) releases the hold.
   */
  private async readHeld(panelId: string): Promise<void> {
    const view = this.terminalOn(panelId);
    const hold = view?.hold;
    if (!view || !hold || this.holdReading) return;
    const now = this.deps.now();
    const screen = view.screen.join('\n');
    if (screen === hold.readScreen || now - hold.readAt < HOLD_READ_MS) return;
    this.holdReading = true;
    let saved: string[];
    try {
      saved = await this.deps.source.scrollback(view.computerId, panelId, HOLD_LINES);
    } catch {
      return;
    } finally {
      this.holdReading = false;
    }
    const current = this.terminalOn(panelId);
    if (!current || current.hold?.sentAt !== hold.sentAt) return;
    const rows = trimChrome(saved);
    const at = lastIndex(rows, (row) => row.includes(hold.text));
    if (at < 0) {
      // Not there yet just after the send; gone later, or never showing up, means follow live.
      const waiting = hold.start === null && now - hold.sentAt < HOLD_FIND_MS;
      this.update(current, { hold: waiting ? { ...current.hold, readAt: now, readScreen: screen } : null, dim: null });
      return;
    }
    this.update(current, { hold: { ...current.hold, lines: terminalLines(rows), start: wrapRows(rows.slice(0, at)).length, readAt: now, readScreen: screen } });
  }

  private onTerminal(view: Extract<View, { name: 'terminal' }>, gesture: Gesture): void {
    // A pick in flight owns the terminal until it sends Enter or stops.
    if (view.picking) return;
    if (gesture.type === 'hold' && (view.mode === 'scroll' || view.mode === 'keys-refused')) {
      void this.startDictation({ ...view, mode: 'scroll', scrolledUp: 0, dim: null, refusal: null });
      return;
    }
    switch (view.mode) {
      case 'keys-refused':
        if (gesture.type === 'press' || gesture.type === 'double') this.update(view, { mode: 'scroll', refusal: null });
        return;
      case 'key-list':
        if (gesture.type === 'double') this.update(view, { mode: 'keys' });
        else if (gesture.type === 'select') {
          const entry = KEY_LIST[gesture.index];
          if (entry) void this.sendKey(view, entry.key, 'keys');
        }
        return;
      case 'keys':
        this.onKeys(view, gesture);
        return;
      case 'scroll':
        if (this.pickerMenu(view)) this.onPicker(view, gesture);
        else this.onScroll(view, gesture);
    }
  }

  private onKeys(view: Extract<View, { name: 'terminal' }>, gesture: Gesture): void {
    switch (gesture.type) {
      case 'up':
      case 'down':
        void this.sendKey(view, gesture.type, 'keys');
        return;
      case 'press':
        // Enter answers what is on screen; the menu it answered is not offered again.
        void this.sendKey({ ...view, dismissed: view.menu ? menuKey(view.menu) : view.dismissed }, 'enter', 'scroll');
        return;
      case 'hold':
        this.update(view, { mode: 'key-list', notice: null });
        return;
      case 'double':
        this.update(view, { mode: 'scroll', notice: null });
        return;
      default:
        return;
    }
  }

  /** Presses one key, then shows `after` with the screen read again at once. */
  private async sendKey(view: Extract<View, { name: 'terminal' }>, key: TerminalKey, after: TerminalMode): Promise<void> {
    const panelId = view.entry.panelId;
    // Enter and Esc answer what was on screen, as a pick does: a question that changed gets nothing.
    const answer = ANSWER_KEYS.has(key) ? { asked: askedBy({ lines: view.screen, status: view.entry.status }) } : {};
    this.update(view, { mode: after, notice: null, answered: answer.asked ?? view.answered });
    try {
      await this.pressKey(view.computerId, panelId, key, answer);
    } catch (error) {
      this.keyRefused(view.entry, error);
      return;
    }
    if (this.terminalOn(panelId)) this.readNow();
  }

  /** Whether the terminal still asks `asked`; rejects when it can't be read within `withinMs`. */
  private async stillAsks(computerId: string, panelId: string, asked: Asked, withinMs: number): Promise<boolean> {
    return sameQuestion(asked, askedBy(await this.deps.source.screen(computerId, panelId, withinMs)));
  }

  private keyLine(computerId: string, panelId: string): KeyLine {
    const terminal = `${computerId}:${panelId}`;
    const line = this.keyLines.get(terminal) ?? { queue: Promise.resolve(), failures: 0 };
    this.keyLines.set(terminal, line);
    return line;
  }

  /** How long a key pressed at `pressedAt` may still take; throws once that is over. */
  private keyTimeLeft(computerId: string, pressedAt: number): number {
    const left = KEY_WAIT_MS - (this.deps.now() - pressedAt);
    if (left > 0) return left;
    throw new GlassesError('ERR_GLASSES_KEY_LATE', `${this.computerName(computerId)} was too slow to answer, so this key was not sent.`, 'Look at the terminal, then try again.');
  }

  /**
   * Sends one key after every key pressed before it and, with `asked`, only while the terminal still
   * asks that; once one fails, the keys already queued are not sent. A key that waited too long is not
   * sent either.
   */
  private pressKey(computerId: string, panelId: string, key: TerminalKey, { asked, pressedAt = this.deps.now() }: { asked?: Asked; pressedAt?: number } = {}): Promise<void> {
    const line = this.keyLine(computerId, panelId);
    const { failures } = line;
    const sent = line.queue.then(async () => {
      if (failures !== line.failures) {
        throw new GlassesError(KEY_DROPPED_CODE, 'A key before this one was not sent, so this one was not sent either.', 'Look at the terminal, then try again.');
      }
      try {
        if (asked && !(await this.stillAsks(computerId, panelId, asked, this.keyTimeLeft(computerId, pressedAt)))) throw new GlassesError(MENU_CHANGED_CODE, `${MENU_CHANGED}.`);
        await this.deps.source.key(computerId, panelId, key, this.keyTimeLeft(computerId, pressedAt));
      } catch (error) {
        line.failures += 1;
        throw error;
      }
    });
    line.queue = sent.catch(() => {});
    return sent;
  }

  /** A key the computer turned away: an older Pane says so on its own screen; anything else is a problem. */
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- A key's failure is whatever the source threw; only GlassesError fields are read.
  private keyRefused(entry: PaneEntry, error: unknown): void {
    const current = this.terminalOn(entry.panelId);
    if (!current) {
      // You left, or started to speak, before the answer came.
      if (!(error instanceof GlassesError && error.code === KEY_DROPPED_CODE)) this.showLate(notSentTitle(entry.name, 'keys not sent', error), error);
      return;
    }
    if (error instanceof GlassesError && error.code === MENU_CHANGED_CODE) {
      this.update(current, { mode: 'keys', notice: MENU_CHANGED, answered: null });
      this.readNow();
      return;
    }
    if (error instanceof GlassesError && (error.code === 'ERR_GLASSES_KEYS_UNSUPPORTED' || error.code === 'ERR_GLASSES_KEY_REFUSED')) {
      this.update(current, { mode: 'keys-refused', picking: null, answered: null, refusal: error.next ? { message: error.message, next: error.next } : { message: error.message } });
      return;
    }
    this.showProblem(notSentTitle(current.entry.name, 'keys not sent', error), error, { ...current, mode: 'scroll', picking: null, answered: null });
  }

  private onScroll(view: Extract<View, { name: 'terminal' }>, gesture: Gesture): void {
    switch (gesture.type) {
      case 'up':
        if (view.hold?.start != null) this.update(view, { hold: { ...view.hold, offset: Math.max(view.hold.offset - HALF_PAGE, -view.hold.start) }, dim: 'bottom' });
        else void this.scrollUp(view);
        return;
      case 'down':
        this.scrollDown(view);
        return;
      case 'press':
        // Keys mode works at live, on the whole screen.
        this.update(view, { mode: 'keys', scrolledUp: 0, scrollback: null, dim: null, hold: null, notice: null });
        this.readNow();
        return;
      case 'double': {
        // Home, on the card named in the footer (its question, or its Pane's row), else on this Pane.
        const card = this.elsewhere(view);
        const panel = card ? card.panelId : view.entry.panelId;
        const computerId = card ? card.computerId : view.computerId;
        this.goHome((row) => row.computerId === computerId && (row.kind === 'question' || row.kind === 'info' ? row.card.key === card?.key : row.kind === 'entry' && row.entry.panelId === panel));
        return;
      }
      default:
        return;
    }
  }

  /** Half a page down; a step that reaches the end of a held reply, or of older output, follows live again. */
  private scrollDown(view: Extract<View, { name: 'terminal' }>): void {
    const hold = view.hold;
    if (hold?.start != null) {
      // From older output, swiping down stops at your line before reading on.
      if (this.heldTop(hold) + HALF_PAGE + TERMINAL_LINES >= hold.lines.length) this.update(view, { hold: null, dim: null });
      else this.update(view, { hold: { ...hold, offset: hold.offset < 0 ? Math.min(hold.offset + HALF_PAGE, 0) : hold.offset + HALF_PAGE }, dim: 'top' });
      return;
    }
    const scrolledUp = Math.max(0, view.scrolledUp - HALF_PAGE);
    this.update(view, { scrolledUp, dim: scrolledUp ? 'top' : null });
  }

  private async scrollUp(view: Extract<View, { name: 'terminal' }>): Promise<void> {
    // Leaving live reads Pane's saved output afresh; later swipes page through that copy.
    let scrollback = view.scrolledUp ? view.scrollback : null;
    if (!scrollback) {
      try {
        scrollback = terminalLines(trimChrome(await this.deps.source.scrollback(view.computerId, view.entry.panelId)));
      } catch (error) {
        if (this.terminalOn(view.entry.panelId)) this.showProblem(view.entry.name, error, view);
        return;
      }
    }
    const current = this.terminalOn(view.entry.panelId);
    if (!current || current.mode !== 'scroll') return;
    const most = Math.max(0, scrollback.length - TERMINAL_LINES);
    const scrolledUp = Math.min(most, current.scrolledUp + HALF_PAGE);
    this.update(current, { scrollback, scrolledUp, dim: scrolledUp ? 'bottom' : null });
  }

  private onPicker(view: Extract<View, { name: 'terminal' }>, gesture: Gesture): void {
    const menu = view.menu;
    if (!menu) return;
    if (gesture.type === 'double') this.update(view, { dismissed: menuKey(menu) });
    else if (gesture.type === 'select' && menu.choices[gesture.index] !== undefined) void this.pick(view, menu, gesture.index);
  }

  /**
   * Answers a menu by pressing its choice's number, so where the cursor is never matters. Keys
   * pressed before it land first; then the screen is read again, and a menu that changed at all
   * gets nothing and opens keys mode. A menu still there after its number ignores numbers: keys
   * mode opens for it. The key is never resent.
   */
  private async pick(view: Extract<View, { name: 'terminal' }>, menu: Menu, index: number): Promise<void> {
    const { computerId, entry } = view;
    const panelId = entry.panelId;
    const key = CHOICE_KEYS[index];
    if (!key) return;
    this.update(view, { picking: menu });
    const answered: Asked = { ...NOTHING_ASKED, menu: menuKey(menu) };
    const pressedAt = this.deps.now();
    try {
      // Gestures wait while picking, so no key can join the queue between this read and the press.
      await this.keyLine(computerId, panelId).queue;
      if (!this.terminalOn(panelId)?.picking) return;
      const asks = await this.stillAsks(computerId, panelId, answered, this.keyTimeLeft(computerId, pressedAt));
      const current = this.terminalOn(panelId);
      if (!current?.picking) return;
      if (!asks) {
        this.update(current, { picking: null, mode: 'keys', notice: MENU_CHANGED });
        this.readNow();
        return;
      }
      await this.pressKey(computerId, panelId, key, { pressedAt });
    } catch (error) {
      this.keyRefused(entry, error);
      return;
    }
    const ignored = await this.stillShows(computerId, panelId, menu);
    const current = this.terminalOn(panelId);
    if (current) {
      this.update(current, ignored
        ? { picking: null, mode: 'keys', notice: NUMBER_IGNORED }
        : { picking: null, mode: 'scroll', notice: null, dismissed: menuKey(menu), answered, hold: null, scrolledUp: 0, dim: null });
      this.readNow();
    }
  }

  /** Whether `menu` is still on screen a moment after it was answered; a failed read says no. */
  private async stillShows(computerId: string, panelId: string, menu: Menu): Promise<boolean> {
    await new Promise<void>((resolve) => { this.deps.later(resolve, PICK_SETTLE_MS); });
    try {
      const found = findMenu((await this.deps.source.screen(computerId, panelId, KEY_WAIT_MS)).lines);
      return found !== null && menuKey(found) === menuKey(menu);
    } catch {
      return false;
    }
  }

  private async startDictation(view: TerminalState): Promise<void> {
    // A question you just answered can still be on the last screen read: by now nothing is asked, until something new is.
    const shown = askedBy({ lines: view.screen, status: view.entry.status });
    const { answered } = view;
    const asked = answered && (answered.menu !== null || answered.needsYou) && sameQuestion(answered, shown) ? NOTHING_ASKED : shown;
    this.view = { ...view, name: 'dictation', transcript: '', asked, failures: this.keyLine(view.computerId, view.entry.panelId).failures };
    this.render();
    try {
      await this.startListening(view.computerId, (text) => {
        const current = this.view;
        if (current.name === 'dictation') {
          this.view = { ...current, transcript: text };
          this.render();
        }
      });
    } catch (error) {
      this.showProblem(`${view.entry.name} · ${this.computerName(view.computerId)}`, error, { ...view, name: 'terminal' });
    }
  }

  private async finishDictation(view: Extract<View, { name: 'dictation' }>): Promise<void> {
    const { transcript: _transcript, asked, failures, ...state } = view;
    const terminal: View = { ...state, name: 'terminal' };
    const { computerId, entry: { panelId } } = view;
    let sending = false;
    try {
      const text = await this.stopListening();
      if (text) {
        // The words end with Enter, so they too go only to what was asked when you started to speak.
        const line = this.keyLine(computerId, panelId);
        await line.queue;
        if (failures !== line.failures) throw new GlassesError(KEY_DROPPED_CODE, 'A key before your words was not sent, so they were not sent either.', 'Look at the terminal, then hold to try again.');
        if (!(await this.stillAsks(computerId, panelId, asked, KEY_WAIT_MS))) throw new GlassesError(MENU_CHANGED_CODE, 'The terminal asks something else now, so your words were not sent.', 'Look at it, then hold to try again.');
      }
      // After a send, the view holds at your line while the reply grows below it.
      const hold: Hold | null = text
        ? { text: text.slice(0, HOLD_MATCH_CHARS), sentAt: this.deps.now(), lines: [], start: null, offset: 0, readScreen: '', readAt: 0 }
        : null;
      sending = Boolean(text);
      this.go({ ...terminal, hold, answered: text ? asked : null });
      if (text) await this.deps.source.submit(computerId, panelId, text);
      this.readNow();
    } catch (error) {
      const title = notSentTitle(view.entry.name, 'not sent', error);
      if (!sending) {
        this.showProblem(title, error, { ...terminal, answered: null });
        return;
      }
      const current = this.terminalOn(panelId);
      if (current) this.update(current, { hold: null, answered: null });
      this.showLate(title, error);
    }
  }

  // ---------- ambient ----------

  /** Turns ambient mode on or off now; off wakes the glasses and stops the timer. */
  setAmbient(on: boolean): void {
    this.ambient = on;
    if (on) this.touched();
    else {
      this.idleTimer?.cancel();
      this.idleTimer = null;
      if (this.quiet) this.wake();
    }
  }

  /** Moves the quiet deadline to 30 s from now, with one timer for it: a chain of timers adds up their delays. */
  private touched(): void {
    this.idleAt = this.deps.now() + IDLE_MS;
    this.idleTimer?.cancel();
    this.idleTimer = null;
    this.armIdle();
  }

  private armIdle(): void {
    if (!this.ambient || this.quiet || this.idleTimer) return;
    this.idleTimer = this.deps.later(() => {
      this.idleTimer = null;
      this.idleCheck();
    }, Math.max(0, this.idleAt - this.deps.now()));
  }

  /** Runs when the timer fires, which can be late; a touch since then moved the deadline. */
  private idleCheck(): void {
    if (!this.ambient || this.quiet) return;
    if (this.busy()) this.idleAt = this.deps.now() + IDLE_MS;
    if (this.deps.now() < this.idleAt) {
      this.armIdle();
      return;
    }
    this.quiet = { banner: [] };
    this.stopPolling();
    this.render();
  }

  /** Listening or sending: the glasses stay as they are. */
  private busy(): boolean {
    const view = this.view;
    return view.name === 'voice-answer' || view.name === 'dictation' || (view.name === 'terminal' && view.picking !== null);
  }

  /** Back to the view underneath, as it was; an open terminal reads its screen at once. */
  private wake(): void {
    this.endQuiet();
    this.render();
    if (this.view.name === 'terminal') this.readNow();
    this.tellLate();
  }

  private endQuiet(): void {
    this.quiet = null;
    this.bannerTimer?.cancel();
    this.bannerTimer = null;
  }

  /**
   * Every touch wakes the glasses and does nothing else, except on a banner: press opens its card,
   * hold answers it by voice, and swipe or double press opens the cards on it.
   */
  private onQuiet(gesture: Gesture): void {
    const card = this.bannerCard();
    if (!card) {
      this.wokeByHold = gesture.type === 'hold';
      this.wake();
      return;
    }
    this.endQuiet();
    if (gesture.type === 'hold' && card.waiting) void this.startVoiceAnswer(card);
    else if (gesture.type === 'press' || gesture.type === 'select') this.openEntry(card);
    else if (gesture.type === 'hold') {
      this.wokeByHold = true;
      this.wake();
    } else this.goHome(this.rowFor(card));
  }

  /** The newest card, still on its computer, of those that arrived while quiet. */
  private bannerCard(): Card | undefined {
    const key = this.quiet?.banner.at(-1);
    return key === undefined ? undefined : this.card(key);
  }

  /** Cards that arrived join the banner and keep it up 15 s more; cards that left drop out. */
  private updateBanner(arrived: readonly Card[]): void {
    const quiet = this.quiet;
    if (!quiet) return;
    const added = [...arrived].sort((a, b) => a.createdAt - b.createdAt).map((card) => card.key);
    quiet.banner = [...quiet.banner, ...added].filter((key) => this.card(key));
    if (arrived.length) {
      this.bannerTimer?.cancel();
      this.bannerTimer = this.deps.later(() => {
        this.bannerTimer = null;
        if (!this.quiet) return;
        this.quiet.banner = [];
        this.render();
      }, BANNER_MS);
    }
    if (!quiet.banner.length) {
      this.bannerTimer?.cancel();
      this.bannerTimer = null;
    }
  }

  // ---------- voice ----------

  private async startListening(computerId: string, onPreview: (text: string) => void): Promise<void> {
    this.dictation?.cancel();
    this.dictation = null;
    this.heldAt = this.deps.now();
    this.heard = false;
    const attempt = ++this.listening;
    const released = () => attempt !== this.listening;
    let dictation: Dictation;
    try {
      dictation = await this.deps.source.dictate(computerId, onPreview);
    } catch (error) {
      if (released()) return;
      throw error;
    }
    if (released()) {
      dictation.cancel();
      return;
    }
    this.dictation = dictation;
    const on = await this.deps.mic(true).catch(() => false);
    if (released()) {
      // Released while the microphone was starting: the release already took the dictation.
      if (on) void this.deps.mic(false).catch(() => false);
      return;
    }
    if (!on) {
      dictation.cancel();
      this.dictation = null;
      throw new GlassesError('ERR_GLASSES_MIC', 'The glasses microphone did not start.', 'Check that Pane may use the microphone in the Even app, then hold again.');
    }
  }

  /** What you said since the hold started. A hold too short to say anything in, released before the glasses listened, is nothing. */
  private async stopListening(): Promise<string> {
    this.listening += 1;
    const heldMs = this.heldAt === null ? 0 : this.deps.now() - this.heldAt;
    this.heldAt = null;
    await this.deps.mic(false).catch(() => false);
    const { dictation, heard } = this;
    this.dictation = null;
    const text = dictation ? (await dictation.finish()).trim() : '';
    if (text || heard || heldMs < SPOKEN_MS) return text;
    throw new GlassesError('ERR_GLASSES_NOT_LISTENING', "The glasses weren't listening yet, so your words were not heard.", 'Hold to try again.');
  }

  /**
   * Shows what became of something sent earlier, over whatever is open now. While you speak, answer a
   * menu or read another problem it waits its turn, so neither your words nor that page are lost; and
   * while the glasses are quiet it waits for the touch that wakes them, so it is seen.
   */
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- A send's failure is whatever the source threw; problemOf reads it.
  private showLate(title: string, error: unknown): void {
    this.late.push(problemOf(title, error));
    this.tellLate();
  }

  private tellLate(): void {
    const { view } = this;
    if (!this.late.length || this.quiet || this.busy() || view.name === 'new-session' || view.name === 'problem') return;
    const problem = this.late.shift();
    if (problem) this.go({ name: 'problem', ...problem, back: view });
  }

  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- What a catch in the app caught; problemOf reads it.
  private showProblem(title: string, error: unknown, back: View): void {
    this.listening += 1;
    this.dictation?.cancel();
    this.dictation = null;
    void this.deps.mic(false).catch(() => false);
    this.go({ name: 'problem', ...problemOf(title, error), back });
  }
}
