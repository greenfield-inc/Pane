import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import type {
  NotifyActor,
  NotifyAgentState,
  NotifyAnswer,
  NotifyAnswerCommand,
  NotifyCardsOnStatus,
  NotifyChoice,
  NotifySubQuestion,
  NotifyClosed,
  NotifyCommentCommand,
  NotifyConnected,
  NotifyInstructionsFile,
  NotifyItem,
  NotifyLeaseTarget,
  NotifyQuestion,
  NotifyReply,
  NotifyReplyReader,
  NotifyRemindAfter,
  NotifyRemoteCommand,
  NotifyResult,
  NotifySession,
  NotifySettings,
  NotifySharedState,
  NotifySnapshot,
  NotifySource,
  NotifyStripView,
  NotifyTalkEntry,
  NotifyTalkStatus,
  NotifyVersion,
} from '../../../../shared/types/notify';
import { isTodosOwnCard, mainTabLink, NOTIFY_CHANGED_CODE, NOTIFY_LINKS_MAX, NOTIFY_VERSIONS_MAX } from '../../../../shared/types/notify';
import type { CardFields } from './cardCheck';
import type { MachineState } from '../../../../shared/types/machineConnections';
import type { AppConfig } from '../../types/config';
import { PaneError } from '../../../../shared/paneError';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import { teammateSecretRefusal } from '../../../../shared/types/paneSecrets';
import { leadingQn } from '../../../../shared/leadingQn';
import { answerLine, askerRef, closedLine, closedTail, correctedAnswerLine, correctionLine, idTag, NOT_ANSWERED, oneLine, picksText, replyLine, wordsLine } from '../../../../shared/notifyTabLines';
import { NO_ANSWER_MS, agentTrouble, askingAgent, canTakeComments, isHardToUndo, isSubmission, joinedWords, keptUnread, openWords, submissionReply, submitsAnswer, unansweredWords, wordsNext } from '../../../../shared/approvalTalk';
import { approvalHolder } from '../../../../shared/approvalStatus';
import { newestFirst } from '../../../../shared/approvalOrder';
import { choiceForButton, compactText } from '../../../../shared/approvalCompact';
import { updatedCompact } from './compactCheck';
import { withOrigins } from './linkOrigin';
import { APPROVAL_RETENTION_MS, connectedOf, originOf, type ApprovalStore } from '../approvals/approvalStore';

/** Pane holds an answer this long so Undo can take it back. */
const NOTIFY_UNDO_MS = 3_000;
/** The "stopped waiting" card shows this long before it hides. */
const NOTIFY_EXPIRED_SHOW_MS = 3_000;
/** A client on the resume loop must call again within this long, or it stopped waiting. */
const NOTIFY_RESUME_GRACE_MS = 30_000;
/** A client on the resume loop gets `unavailable` after this long without an answer (D-2). */
const NOTIFY_RESUME_CAP_MS = 15 * 60_000;
/** An agent whose panel sits idle this long while its call is open has stopped waiting. */
const NOTIFY_IDLE_BACKSTOP_MS = 10_000;
/** An agent at rest this long after it read the person's words has ended its turn. */
const TURN_ENDED_MS = 20_000;
/** Give a worker time to get back to its prompt before handing delivery to the relay. */
const WORKER_DELIVERY_MS = 30_000;
/** Answered and updates keep at most this many entries on screen; the store keeps the record. */
const HISTORY_LIMIT = 200;
/** The Answered list shows this long; the store keeps the record for 7 days. */
const HISTORY_MS = 24 * 60 * 60_000;
/** Why an answer that can never be typed into its asker's tab was not (F-3). */
const UNDELIVERED_REASONS = {
  gone: 'its tab closed',
  readonly: 'the linked machine allows read-only access',
  unconfirmed: 'Pane lost confirmation. Check the worker tab before sending again.',
  unavailable: 'the worker tab did not become ready',
  disconnected: 'the worker machine is offline',
  unsupported: "Pane can't see what runs in its tab",
  outdated: "the Pane on its machine is too old to type into its tab; update Pane there",
} as const;
/** An item unanswered this long goes stale: grouped, and never rings or pushes again (tests shorten it). */
function staleAfterMs(): number {
  const configured = Number(process.env.PANE_APPROVALS_STALE_AFTER_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 3 * 24 * 60 * 60_000;
}
/** A worker's question rings once its orchestrator has left it this long (tests shorten it). */
function relayAfterMs(): number {
  const configured = Number(process.env.PANE_APPROVALS_RELAY_AFTER_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 10 * 60_000;
}

const REMIND_AFTER_MS = { '3m': 3 * 60_000, '5m': 5 * 60_000, '15m': 15 * 60_000, '10m': 10 * 60_000, '1h': 60 * 60_000 } satisfies Record<Exclude<NotifyRemindAfter, 'pane'>, number>;
const ASK_IN_TERMINAL = 'Ask in the terminal instead.';
/** A secret must never be typed into a terminal or chat. */
const SECRET_UNAVAILABLE_NEXT = 'Ask the person to save it in Pane under Settings > Secrets, then run your command with `runpane secrets exec`. Do not ask them to paste it into the chat.';

/** A secret card's unavailable result points at Settings, never at the terminal. */
function forSecret(result: NotifyResult): NotifyResult {
  return 'unavailable' in result ? { ...result, next: SECRET_UNAVAILABLE_NEXT } : result;
}

const ASKER_STOPPED = 'the asker stopped waiting';
/** Why an item's asker is gone when only its tab closed: a relaying orchestrator can still read for it. */
export const ASKING_TAB_CLOSED = 'the asking tab was closed';
/** `askerGone` reasons that mean the asking tab itself is gone; any other is shown as it is. */
const TAB_GONE_REASONS = new Set([ASKING_TAB_CLOSED, 'Pane archived', 'Pane deleted']);
/** Why a card closed when its asker ran `runpane notify --close`. */
const ASKER_WITHDREW = 'its asker withdrew it';

type Timer = ReturnType<typeof setTimeout>;

interface Waiter {
  resolve: (result: NotifyResult) => void;
  detach: () => void;
  /** Its 15 minutes ended during an Undo hold: the held answer still reaches it, and an Undo ends it. */
  pastCap?: boolean;
  /** An orchestrator's `--relays` call, which hears a worker card's answer itself. */
  relay?: boolean;
}

interface Entry {
  item: NotifyItem;
  waiter?: Waiter;
  /** A relay outside Pane has no panel to record in relayedBy. */
  tablessRelay?: boolean;
  /** An answer reached while a resume-loop client was between calls; the next resume takes it. */
  pending?: NotifyResult;
  /** The client returned `waiting` and has time to resume. */
  resumeLoop: boolean;
  holdTimer?: Timer;
  graceTimer?: Timer;
  remindTimer?: Timer;
  idleTimer?: Timer;
  ringTimer?: Timer;
  remindOnPaneFocus?: boolean;
  /** A secret card's value is being written to the store; a second answer waits for it. */
  saving?: boolean;
  /** Saved from before this start: its call is gone, so an answer goes to its tab. */
  restored?: boolean;
  /**
   * Its Session is moving to another machine (T-44): its tab stopping or its call ending no longer
   * ends it, so the move can carry it. Cleared when the move takes it or lets it go.
   */
  moveHold?: boolean;
  /** Tabs that could not take the current reply, by panel id. */
  replyTried?: Set<string>;
  /**
   * The id the open call that got the current reply continues with (D-294). Only that call's result
   * holds it: it is kept here, never on the item, so no snapshot, history or other screen sees it.
   */
  continuation?: string;
  /** Readers that couldn't take the person's words, by the words' id. */
  wordsTried?: Map<string, Set<string>>;
  /** Since when the agent has been at rest with these words (their id) unanswered. */
  resting?: { id: string; since: number };
  talkStatus?: NotifyTalkStatus;
  /**
   * Its worker's question ended while the person's answer was in its Undo time or their reply was being
   * typed. They get to finish; without them the card closes for this reason, under the D-n of the ack.
   */
  questionEnded?: { reason: string; decision?: string };
}

/** What an item's asker is told when it has no open call: typed into its tab, once, when it's at its prompt. */
interface TabMessage {
  itemId: string;
  panelId: string;
  text: string;
  /** Once staged, a retry only checks whether the terminal took the line. */
  pending?: 'staged' | 'busy' | 'offline';
  /** Looks at a staged line again after 30 s, between sweeps. */
  stagedCheck?: { at: number; timer: NodeJS.Timeout };
  /** Still staged at that check: its card asks the person to look at the tab until the line goes out. */
  stuck?: boolean;
  /** Marks the item's answer delivered. A close or correction just needs saying. */
  answer: boolean;
  /** A reply's line: marks that reply delivered, or passes it to the next reader when its tab can't take it. */
  reply?: string;
  /** The person's words on a card that stays open, by id: marks them delivered. */
  words?: string;
  /** The asking tab's Pane, which says which machine a Session member on another computer is on. */
  paneId?: string;
  remoteMember?: NotifySource['remoteMember'];
  /** A close's line, `closed: <ref> <tail>`: closes waiting for the same tab with the same tail go as one line. */
  closed?: { ref: string; tail: string };
  /** Epoch ms it was said: after a restart, lines go out in this order. */
  at: number;
  /** Its id among the saved lines; absent on an answer, a reply or words, which a restart finds on their card. */
  savedId?: string;
}

/** One version of a card: the same words on a later version are another answer. */
function versionKey(item: NotifyItem): string {
  return `${item.id}:${item.version ?? 1}:`;
}

/** Where the lines no card holds (a close, a correction) are kept until their tab takes them. */
const SAVED_LINES_KEY = 'owed-tab-lines';
const savedLineSchema = boundary.object({
  savedId: boundary.nonEmptyString,
  itemId: boundary.nonEmptyString,
  panelId: boundary.nonEmptyString,
  paneId: boundary.optional(boundary.string),
  remoteMember: boundary.optional(boundary.object({ machineId: boundary.nonEmptyString, sessionId: boundary.nonEmptyString })),
  text: boundary.string,
  closed: boundary.optional(boundary.object({ ref: boundary.string, tail: boundary.string })),
  at: boundary.number,
});

/** A card a move held that was answered before the move took it: it stays on this machine (T-44). */
export interface MoveStayed {
  id: string;
  title: string;
  answer?: string;
}

/** What a move took from this machine's queue, and what stayed. */
export interface MoveTaken {
  carried: NotifyItem[];
  stayed: MoveStayed[];
}

/** A worker's blocked question, as the inbox reports it. */
export interface WorkerQuestion {
  /** The inbox item's id, which the card shares. */
  id: string;
  question: string;
  source: NotifySource;
  /** Epoch ms when it asked. */
  at: number;
  connected?: NotifyConnected;
  links?: NotifyQuestion['links'];
  /** The worker's report summary: what it was doing when it asked. */
  context?: string;
  /** The options its status file's question offers: the card asks with them instead of a text box. */
  choices?: NotifyChoice[];
  /** Several questions from its status file, each with its own buttons, instead of `choices`. */
  questions?: NotifySubQuestion[];
  /** Its small text: the report's --headline and --subhead, or its status file's needs_you.compact. */
  compact?: NotifyItem['compact'];
  /** Set when Pane tidied its question by rule: the question and context as sent. */
  asSent?: NotifyItem['asSent'];
  /** Its own Explainer page, and its status file (read for where it stands). */
  summaryPage?: string;
  statusFile?: string;
  /** To-dos (D-408): the to-do the worker's question is about. */
  todo?: NotifyItem['todo'];
}

export interface NotifyQueueEnvironment {
  settings: () => NotifySettings;
  showOutsideSupported: boolean;
  shortcutRegistered: () => boolean;
  instructionFiles: () => NotifyInstructionsFile[];
  /** This machine's name, as connected screens and phones show it. */
  machine?: string;
  /** This machine's install id (`AppConfig.machineId`), which "Show cards on" names it by. */
  machineId?: string;
  /** Where a secret card's answer goes. The value is passed here and nowhere else. */
  secrets?: {
    exists(project: string, name: string): boolean;
    save(project: string, name: string, value: string): Promise<void>;
    /** The person's yes: the group may use the secret from now on. */
    allowGroup(project: string, name: string, groupId: string): Promise<void>;
  };
  /** What a lease card shows about this machine's side of a lease. */
  leases?: {
    /** `lengthMs` is null on a machine that doesn't grant leases (a headless host). */
    describe(project: string, names: readonly string[]): { references: Record<string, string>; lengthMs: number | null; memoryOnly: boolean };
  };
  /** The Session a Pane (and tab) works in, filed on each new item; Approvals groups by it. */
  sessionOf?: (paneId: string, panelId?: string) => NotifySession | undefined;
  /** The machines saved on this screen (Settings → Remote), read from config: listed before their connections start. */
  savedMachineIds?: () => string[];
  /** The named profile a tab runs, filed on each new item. */
  profileOf?: (panelId: string) => string | undefined;
  /** The project a Pane belongs to, filed on each new item. */
  projectOf?: (paneId: string) => string | undefined;
  /** This machine's table. Without one the queue only remembers while it runs. */
  store?: Pick<ApprovalStore, 'saveItem' | 'claim' | 'readItem' | 'openItems' | 'recentItems' | 'prune' | 'meta' | 'setMeta' | 'transaction'>;
  /** Why this item's asker is gone (the owning machine decides, D-145), or undefined while someone can take the answer. */
  askerGone?: (item: NotifyItem) => string | undefined;
  /**
   * To-dos is removed, so this is always true in the app: its own cards (review, stuck, question, reminder) are left out of every list
   * and can't be acted on, so nothing answers a to-do while it can't act; and a worker's card loses its
   * to-do link. They stay saved as they were. Absent: To-dos is on (tests).
   */
  todosOff?: () => boolean;
  /** The person used this computer in the last 2 minutes, with its screen unlocked (D-144). Absent: yes. */
  inUse?: () => boolean;
  /** Where "Show cards on" leaves this machine. Absent: whichever computer is in use. */
  cardsOn?: () => NotifyCardsOnStatus;
  /** A worker's question closed because its asker is gone: its inbox item goes with it. */
  workerQuestionGone?: (inboxId: string) => void;
  /**
   * Types into a tab when an agent is at its prompt. `busy`: try again later. `gone`: the tab is no
   * more. `unsupported`: no agent's input box shows in a terminal whose foreground Pane can't read (Windows, WSL, the PTY host).
   * `outdated`: the tab is on another machine whose Pane is too old to type into it.
   * `cardKey` names the card's version (`versionKey`) and, for a reply's line, that reply.
   */
  typeIntoTab?: (panelId: string, text: string, paneId: string | undefined, staged: boolean, cardKey?: string, remoteMember?: NotifySource['remoteMember']) => Promise<'delivered' | 'busy' | 'offline' | 'staged' | keyof typeof UNDELIVERED_REASONS>;
  /** Whether this is the tab of an orchestrator that gets events: typeIntoTab puts the line in its Session's events. */
  takesEvents?: (panelId: string) => boolean;
  /** A call took the card's answer, so an event with it is no longer needed. `keep`: the lines whose words weren't in it. */
  answerCollected?: (versionKey: string, keep: readonly string[]) => void;
  /** Whether a card line recorded as an event (`typeIntoTab`'s cardKey) still waits for its orchestrator to read it. */
  eventUnread?: (cardKey: string) => boolean;
  /** Whether the asking tab is being closed, or its Pane is archived: its agent is ending, so an open call's answer would be lost. */
  askerClosing?: (item: NotifyItem) => boolean;
  /** Whether a tab still exists (an orchestrator that relayed a question). Absent: yes. */
  tabAlive?: (panelId: string) => boolean;
}

/**
 * Where "Show cards on" leaves this machine (D-6 to D-8): the picked machine alerts, and every other
 * machine stays quiet while the picked one reads it (`readsHere`). When it can't, this machine alerts
 * as if nothing were picked, so no question goes unseen. Names follow this machine's picker.
 */
export function cardsOnStatus(config: AppConfig, readsHere: (machineId: string) => boolean, machines: MachineState[], now = Date.now()): NotifyCardsOnStatus {
  const picked = config.notify?.cardsOn;
  if (!picked) return { kind: 'any' };
  if (picked.id === config.machineId) return { kind: 'here' };
  const saved = machines.find(machine => machine.kind === 'remote' && machine.installId === picked.id);
  const name = saved?.label ?? picked.name;
  // A picked machine that slept or left the network can leave its stream half-open here for minutes; this
  // machine's own connection to it notices within its heartbeat timeout, so that one is believed first.
  if (saved?.status === 'offline') return { kind: 'not-connected', name };
  if (readsHere(picked.id)) return { kind: 'elsewhere', name };
  // A machine that just came online may still be waiting to reconnect to this one, so it counts as not added only after a while.
  const onlineFor = saved?.status === 'online' && saved.onlineSince ? now - Date.parse(saved.onlineSince) : 0;
  const answering = onlineFor >= NOT_ADDED_AFTER_MS;
  return { kind: answering ? 'not-added' : 'not-connected', name };
}

/** Longer than a desktop's reconnect backoff to a machine that restarted (about 30 s). */
const NOT_ADDED_AFTER_MS = 60_000;

/** Who runs `--took` or `--update`: the calling tab. */
export interface NotifyReaderCaller {
  paneId?: string;
  panelId?: string;
}

/** `runpane notify --update`: the new version's fields; any question field passed replaces that field. */
export interface NotifyUpdate {
  /** The person's typed question this version answers; empty for the asker's own update. */
  asked: string;
  whatChanged: string;
  title?: string;
  context?: string;
  choices?: NotifyQuestion['choices'];
  questions?: NotifyQuestion['questions'];
  links?: NotifyQuestion['links'];
  /** Either part replaces that part; the other is kept (S-9). */
  compact?: NotifyQuestion['compact'];
  summaryPage?: string;
}

/**
 * One saved machine's questions, shown beside this machine's own. Every id here is the card's
 * key, `<machineId>:<id>`, as the glasses key cards: two machines can hold the same id.
 */
interface RemoteQueue {
  machineId: string;
  machine: string;
  /** What it calls itself, which is what receipts name it by until this screen's picker renames them. */
  hostName: string;
  online: boolean;
  epoch: string;
  revision: number;
  /** Each item carries its key as its id, plus its machine's id and name. */
  items: Map<string, NotifyItem>;
  queue: string[];
  hidden: Set<string>;
}

/** What `setRemote` takes for one machine: its name, whether it answers, and its shared state when read. */
export interface NotifyRemoteUpdate {
  machine: string;
  online: boolean;
  state?: NotifySharedState;
}

/** The machine id this computer's own cards carry (MachineConnections' LOCAL_MACHINE_ID). */
const LOCAL_MACHINE = 'local';

/**
 * The one place that holds every question and update, decides what shows where, and resolves
 * each waiting call. Events: `change` after any state change, `chime` when a question arrives
 * that should make a sound.
 */
export class NotifyQueue extends EventEmitter {
  private readonly entries = new Map<string, Entry>();
  /** Waiting question ids, oldest first. */
  private queue: string[] = [];
  /** Questions Skip sent to the back: newer ones go in front of them, whatever their time (T-88). */
  private readonly skipped = new Set<string>();
  private readonly hidden = new Set<string>();
  /** The tabs each moving Session is stopping, by move id: their cards are held for the move (T-44). */
  private readonly moveHoldPanels = new Map<string, Set<string>>();
  private transient: { view: NotifyStripView; timer?: Timer } | null = null;
  private paneFocused = false;
  private roundOpen = false;
  private pausedUntil: number | null = null;
  private pauseTimer?: Timer;
  /** The first question ever on a strip carries the "Click to answer" hint for as long as it shows. */
  private hintItemId: string | undefined;
  /** One slot per saved machine with Notify, by machine id. */
  private readonly remotes = new Map<string, RemoteQueue>();
  /** The machine the app is on: `local`, or a saved machine's id. Open in Pane works only there. */
  private activeMachineId = LOCAL_MACHINE;
  /** Questions that rang and were neither seen nor announced yet (takeUnannounced). */
  private unannounced = new Set<string>();
  /** When the person last spoke on each card that came back because its agent can't answer (cameBackInTrouble). */
  private readonly troubleTold = new Map<string, number>();
  /** Orders this machine's shared states for other screens (see NotifySharedState). */
  private readonly epoch = randomUUID();
  private revision = 0;
  /** Other machines' questions this screen answered, by key: they read "Sent to", not "Answered on". */
  private readonly answeredHere = new Set<string>();
  /** Other machines' questions reminded "when I switch to Pane", by key: hidden on this screen only. */
  private readonly remindedHere = new Set<string>();
  /**
   * Other machines' questions answered from here that the machine hasn't shown as answered yet, by key:
   * the card reads "Sent to" meanwhile. `epoch` and `revision` are the machine's state when the answer left.
   */
  private readonly sendingHere = new Map<string, { epoch: string; revision: number; delivered: boolean }>();
  private importError: { code: string; message: string; next: string } | undefined;
  private quitting = false;
  private tabMessages: TabMessage[] = [];
  private readonly tabsTyping = new Set<string>();
  /** The lines being typed right now: one that already left can't be taken back. */
  private readonly messagesTyping = new Set<TabMessage>();
  /** Saved lines (by savedId) the table holds, and those typed or dropped since: a failed write is tried again. */
  private readonly linesStored = new Set<string>();
  private readonly linesDone = new Set<string>();
  /** In use and "Show cards on" as last polled; a change redraws the strip and Settings. */
  private lastAlertState: string | undefined;

  constructor(private readonly env: NotifyQueueEnvironment) {
    super();
    this.restore();
  }

  /** Back from the table: what's waiting waits again and its asker is found through its tab (J6). */
  private restore(): void {
    const { store } = this.env;
    if (!store) return;
    const now = Date.now();
    store.prune(now);
    for (const item of store.recentItems(now - HISTORY_MS)) this.entries.set(item.id, { item, resumeLoop: false, restored: true });
    for (const item of store.openItems()) {
      // To-dos is removed: its own cards stay in the table as they were, so nothing here ends or prunes them.
      if (this.env.todosOff?.() && isTodosOwnCard(item)) continue;
      const entry: Entry = { item, resumeLoop: false, restored: true, talkStatus: talkBeforeRead(item) };
      this.entries.set(item.id, entry);
      // A prompt's hook and a call from outside Pane can't come back, and nothing could tell them the answer.
      if (item.agentPrompt || (!item.source.panelId && !item.summaryOf)) {
        if (item.reply && isUnread(item.reply)) item.reply = { ...item.reply, state: 'unread', reader: undefined };
        item.state = 'expired';
        item.resolvedAt = now;
        item.closed = { by: 'pane', reason: ASKER_STOPPED, at: now };
        this.save(entry);
        continue;
      }
      if (item.state === 'sent') {
        // Pane quit during its Undo hold: the answer stands, and goes to the tab.
        item.state = 'answered';
        item.resolvedAt = now;
        this.noteUnreadWords(entry);
        this.save(entry);
        continue;
      }
      this.queue.push(item.id);
      if (item.dismissedAt !== undefined) this.hidden.add(item.id);
      if (item.quiet) this.armRing(entry);
    }
    // Newest first, as it was before the restart (T-88).
    this.queue = this.byNewest(this.queue);
    // In the order they were said: a correction read before its answer would leave the asker with the wrong one.
    const owed: TabMessage[] = [];
    for (const entry of this.entries.values()) {
      const { item } = entry;
      if (item.state === 'answered' && !item.delivered && !item.undelivered && item.source.panelId && !item.agentPrompt) {
        if (this.noteUnreadWords(entry)) this.save(entry);
        owed.push({ itemId: item.id, panelId: item.source.panelId, paneId: item.source.paneId, remoteMember: item.source.remoteMember, text: oneLine(answerLine(item)), answer: true, at: item.resolvedAt ?? now });
      }
    }
    // At the same millisecond the answer goes first: the sort keeps the order given here.
    this.tabMessages = [...owed, ...this.savedLines()].sort((a, b) => a.at - b.at);
    this.dropOldLines(now);
    this.flushTabMessages();
    for (const entry of this.entries.values()) {
      const { item } = entry;
      // A reply that never reached its reader goes out once more; one already typed is never typed again.
      if (item.state === 'waiting' && item.reply?.state === 'reading' && item.reply.deliveredAt === undefined) this.routeReply(entry);
      // Delivered by an older Pane, which waited for --took: it is the answer.
      else if (item.state === 'waiting' && item.reply?.state === 'reading') this.takeAsAnswer(entry);
      this.sendUnread(entry);
    }
  }

  private savedLines(): TabMessage[] {
    try {
      const lines = this.readSavedLines();
      for (const line of lines) if (line.savedId) this.linesStored.add(line.savedId);
      return lines;
    } catch (error) {
      console.warn('[Notify] Could not read the lines still owed to tabs; the next start tries again:', error);
      return [];
    }
  }

  /** The table's lines, without any that are damaged. Throws when the table can't be read, so a write never replaces lines it didn't see. */
  private readSavedLines(): TabMessage[] {
    const saved = this.env.store?.meta(SAVED_LINES_KEY);
    if (!saved) return [];
    try {
      return decodeBoundary(JSON.parse(saved), boundary.array(boundary.json)).flatMap((line) => {
        try {
          return [{ ...decodeBoundary(line, savedLineSchema), answer: false }];
        } catch (error) {
          console.warn('[Notify] Skipping a line owed to a tab that could not be read:', error);
          return [];
        }
      });
    } catch (error) {
      console.warn('[Notify] The lines owed to tabs are damaged, so they are not typed:', error);
      return [];
    }
  }

  /** Writes what changed since the last save. Read and written as one, since another Pane process may share the table. */
  private saveLines(): void {
    const { store } = this.env;
    if (!store) return;
    const added = this.tabMessages.filter(message => message.savedId && !this.linesStored.has(message.savedId));
    if (added.length === 0 && this.linesDone.size === 0) return;
    try {
      store.transaction(() => {
        const kept = this.readSavedLines().filter(line => !line.savedId || !this.linesDone.has(line.savedId));
        store.setMeta(SAVED_LINES_KEY, JSON.stringify([...kept, ...added]));
      });
    } catch (error) {
      console.warn('[Notify] Could not save the lines owed to tabs; the next sweep tries again:', error);
      return;
    }
    for (const { savedId } of added) if (savedId) this.linesStored.add(savedId);
    for (const savedId of this.linesDone) this.linesStored.delete(savedId);
    this.linesDone.clear();
  }

  /** Takes back saved lines their tab hasn't got. One being typed has already left. */
  private dropLines(which: (message: TabMessage) => boolean): void {
    const dropped = new Set(this.tabMessages.filter(message => message.savedId && !this.messagesTyping.has(message) && which(message)));
    if (dropped.size === 0) return;
    this.tabMessages = this.tabMessages.filter(message => !dropped.has(message));
    for (const { savedId } of dropped) if (savedId) this.linesDone.add(savedId);
    this.saveLines();
  }

  /** A line whose tab never took it, such as one on a saved machine since removed, goes when its card's record does. */
  private dropOldLines(now: number): void {
    this.dropLines(message => message.at < now - APPROVAL_RETENTION_MS);
  }

  private save(entry: Entry): void {
    try {
      this.env.store?.saveItem(entry.item);
    } catch (error) {
      console.warn('[Notify] Could not save an approval; it stays in memory until Pane quits:', error);
    }
  }

  /** Handles one notify call. Resolves when the person answers, the call must return, or the caller leaves. */
  ask(request: { question?: NotifyQuestion; resume?: string; relays?: string; returnAfterMs?: number; source: NotifySource; connected?: NotifyConnected; id?: string }, signal?: AbortSignal): Promise<NotifyResult> {
    const secret = request.question?.ui === 'secret' || (request.resume !== undefined && this.entries.get(request.resume)?.item.ui === 'secret');
    const result = this.askOnce(request, signal);
    return secret ? result.then(forSecret) : result;
  }

  private askOnce(request: { question?: NotifyQuestion; resume?: string; relays?: string; returnAfterMs?: number; source: NotifySource; connected?: NotifyConnected; id?: string }, signal?: AbortSignal): Promise<NotifyResult> {
    if (!this.env.settings().enabled) {
      return Promise.resolve(unavailable('Approvals are off in Pane.'));
    }
    if (request.resume) return this.resume(request.resume, request.returnAfterMs, signal);
    const question = request.question;
    if (!question) return Promise.resolve(unavailable('The call named no question.'));
    if (request.relays) return this.relay(request.relays, question, request.returnAfterMs, signal, this.withSession(request.source));

    const source = this.withSession(request.source);
    const again = request.id ? undefined : this.sameQuestion(source, question);
    if (again) {
      // An agent that asks again rather than answering hasn't answered the person's words: they have the card.
      this.leftUnanswered(again, 'silent');
      // The same tab asks the same thing (after a restart, say): it joins the card already there (J19).
      if (!holdsVersion(again.item)) {
        Object.assign(again.item, question);
        // A card sent well formed this time is no longer one Pane tidied.
        if (!question.asSent) delete again.item.asSent;
      }
      again.restored = false;
      this.save(again);
      const result = this.wait(again, request.returnAfterMs, signal);
      this.changed();
      return result;
    }

    if (question.ui === 'secret' && (!question.secret || !this.env.secrets)) {
      return Promise.resolve(unavailable('This Pane cannot save secrets.'));
    }
    const item: NotifyItem = {
      ...question,
      id: request.id ?? randomUUID(),
      source,
      state: question.ui === 'info' ? 'info' : 'waiting',
      createdAt: Date.now(),
    };
    if (question.secret) {
      const { project, name } = question.secret;
      item.secret = { project, name, replaces: this.env.secrets?.exists(project, name) ?? false };
    }
    if (question.lease) {
      if (question.ui !== 'approve' || !this.env.leases) return Promise.resolve(unavailable('This Pane cannot lease secrets.'));
      Object.assign(item, leaseCard(question.lease, this.env.leases, this.machine()));
    }
    item.originKind = originOf(item);
    item.connected = request.connected ?? connectedOf(item, this.machine());
    const entry: Entry = { item, resumeLoop: false };
    this.entries.set(item.id, entry);
    this.save(entry);

    if (question.ui === 'info') {
      // An update never covers a question, a confirmation or an expiry; those send it to the inbox.
      const current = this.strip();
      const delivered = this.canShowStrip() && (current === null || current.kind === 'info') ? 'screen' : 'inbox';
      if (delivered === 'screen') this.showInfo(item.id);
      this.trimHistory();
      this.changed();
      return Promise.resolve({ delivered });
    }

    // Newest on top, like a stack (T-88).
    this.enqueue(item);
    // A question from a snoozed Session wakes it (docs/SESSIONS.md, "Snooze a Session").
    if (source.session?.id) this.emit('asked', source.session.id);
    // A question never waits behind an update; the update stays under For your information.
    if (this.transient?.view.kind === 'info') this.clearTransient();
    this.chime(item.id);
    const result = this.wait(entry, request.returnAfterMs, signal);
    this.changed();
    return result;
  }

  run(command: NotifyAnswerCommand
    | NotifyCommentCommand
    | { type: 'undo' | 'dismiss' | 'skip' | 'reopen'; id: string }
    | { type: 'close'; id: string; reason?: string }
    | { type: 'override'; id: string; answer: NotifyAnswer }
    | { type: 'remind'; id: string; after: NotifyRemindAfter }
    | { type: 'hover-info'; id: string; hovering: boolean }
    | { type: 'pause'; minutes: number }
    | { type: 'resume' }
    | { type: 'fix-reply'; id: string; as: 'answer' | 'question' }): void | Promise<void> {
    if ('id' in command) this.refuseWhileTodosOff(command.id);
    switch (command.type) {
      case 'answer':
        this.refuseEarlierVersion(command);
        return this.answer(command.id, command.answer);
      case 'comment': return this.comment(command);
      // An older screen's "It was my answer" / "It was a question": nothing to fix any more.
      case 'fix-reply': break;
      case 'undo': this.undo(command.id); break;
      case 'close': this.closeBy(command.id, command.reason ?? ''); break;
      case 'reopen': this.reopenClosed(command.id); break;
      case 'override': this.override(command.id, command.answer, 'you'); break;
      case 'dismiss': this.hide(command.id); break;
      case 'remind': this.remind(command.id, command.after); break;
      case 'skip': this.skip(command.id); break;
      case 'hover-info': this.hoverInfo(command.id, command.hovering); break;
      case 'pause': this.pause(command.minutes); break;
      case 'resume': this.unpause(); break;
    }
  }

  /**
   * Refuses an answer given to an earlier version of a waiting item: its asker updated it
   * (`update`) after the screen that answers last read it, so the person may not have seen what
   * they would be answering. An answer that names no version comes from a sender that predates
   * the check, and is taken as before, except typed words for each question: every sender of those
   * names a version, and without one the words could land on another question than they were typed for.
   */
  private refuseEarlierVersion(command: NotifyAnswerCommand | NotifyCommentCommand): void {
    const item = this.entries.get(command.id)?.item;
    if (!item || item.state !== 'waiting') return;
    const current = item.version ?? 1;
    if (command.version === undefined) {
      if (command.type === 'comment' || !('answers' in command.answer)) return;
      throw new PaneError(current > 1 ? NOTIFY_CHANGED_CODE : 'ERR_NOTIFY_INVALID', `That answer has words for each question but doesn't say which version of the card it was typed on${current > 1 ? `, and the card is now version ${current}` : ''}. Nothing was sent.`, 'Review the card, then answer again.');
    }
    if (command.version === current) return;
    throw new PaneError(NOTIFY_CHANGED_CODE, `This question changed: ${item.revision?.by ?? item.source.name} updated it after the version you answered (you saw version ${command.version}, it is now version ${current}). Nothing was sent.`, 'Review the new version, then answer again.');
  }

  /**
   * The oldest question still waiting from this tab, for a pane:// link to open as Open in Pane
   * does; a question on a machine the app isn't on is left out.
   */
  waitingCardFrom(paneId: string, panelId: string): string | undefined {
    return this.snapshot().items.find(candidate => candidate.state === 'waiting' && !candidate.elsewhere
      && candidate.source.paneId === paneId && candidate.source.panelId === panelId)?.id;
  }

  /** Refuses an answer that lets a profile update do more (`profileUpdate.accept`), for a sender not proven to be the person at a Pane window. */
  refuseGuarded(command: NotifyRemoteCommand): void {
    const item = this.find(command.id);
    if (!item?.profileUpdate?.accept || !('answer' in command)) return;
    let result: NotifyResult;
    try { result = toResult(item, command.answer); }
    catch { return; } // Not one of its choices: refused where it is answered.
    if (!('answer' in result) || result.answer !== item.profileUpdate.accept) return;
    throw new PaneError('ERR_NOTIFY_NEEDS_WINDOW', 'A profile update that can do more is accepted only in a Pane window. Nothing was changed.', `Accept it in Pane on ${item.machine ?? this.machine()}, or on another computer of yours once its Pane is up to date.`);
  }

  /**
   * A command from another screen or a phone (`notify:remote-command`). `device` is the server's
   * name for the sender, and `teammate` the login of a sender who is not this computer's owner.
   * Refuses a command for a question no longer in the state it needs.
   */
  runRemote(command: Exclude<NotifyRemoteCommand, { type: 'open-link' }>, device: string, teammate: string | null): void | Promise<void> {
    this.refuseWhileTodosOff(command.id);
    const entry = this.entries.get(command.id);
    if (!entry) {
      throw new PaneError('ERR_NOTIFY_GONE', `That question is no longer on ${this.machine()}: it finished earlier. Nothing was sent.`, 'Nothing to do: the agent is no longer waiting on it.');
    }
    if (teammate && (entry.item.ui === 'secret' || entry.item.lease || entry.item.secretGroup) && command.type !== 'dismiss' && command.type !== 'skip' && command.type !== 'remind') {
      const card = entry.item.lease ? 'a lease card' : 'a secret card';
      throw teammateSecretRefusal(teammate, command.type === 'answer' ? `answer ${card}` : `${command.type} ${card}`);
    }
    switch (command.type) {
      case 'close': this.closeBy(command.id, command.reason ?? '', device); return;
      case 'reopen': this.reopenClosed(command.id, device); return;
      case 'override': this.override(command.id, command.answer, 'you'); return;
      case 'fix-reply': return;
      default:
    }
    const needs = command.type === 'answer' || command.type === 'comment' ? 'waiting' : command.type === 'undo' ? 'sent' : 'queued';
    const state = entry.item.state;
    if ((needs === 'queued' && !this.queue.includes(command.id)) || (needs !== 'queued' && state !== needs)) {
      if (state === 'expired' || state === 'answered' || state === 'sent') throw this.alreadyEnded(entry.item);
      throw new PaneError('ERR_NOTIFY_NOT_SENT', `That question is waiting again (it was undone). Nothing was changed.`, 'Answer it again if you meant to.');
    }
    if (command.type === 'answer' || command.type === 'comment') {
      if (command.type === 'answer') this.refuseEarlierVersion(command);
      const invalidAnswer = (error: Error): never => {
        if (error instanceof PaneError) throw error;
        throw new PaneError('ERR_NOTIFY_INVALID', `${error.message} Nothing was sent.`, 'Answer with one of the question\'s choices, or the kind of answer it asks for.');
      };
      try {
        const saving = command.type === 'comment' ? this.comment(command) : this.answer(command.id, command.answer, device);
        return saving?.catch(invalidAnswer);
      } catch (error) {
        invalidAnswer(error instanceof Error ? error : new Error(String(error)));
      }
      return;
    }
    this.run(command);
  }

  /**
   * A worker's blocked question (J7): a card at once, with an answer box. It rings once its
   * orchestrator relays it or after the grace (D-79's intent: orchestrators answer first what the
   * plan settles). Its asker is its tab, since a worker has no call open.
   */
  /** Whether a worker's question is carded already: this start, or days ago with the card since answered and off the list. */
  holdsWorkerQuestion(id: string): boolean {
    return this.entries.has(id) || this.isRewrittenFrom(id) || Boolean(this.env.store?.readItem(id));
  }

  addWorkerQuestion(question: WorkerQuestion): void {
    if (this.holdsWorkerQuestion(question.id)) return;
    const item: NotifyItem = {
      id: question.id,
      ui: question.choices?.length || question.questions?.length ? 'options' : 'ask',
      title: question.question,
      source: this.withSession(question.source),
      state: 'waiting',
      createdAt: question.at,
      originKind: 'worker',
    };
    // Past its grace already (brought in from before this start): it shows as ringing, without a chime for each.
    if (Date.now() - question.at < relayAfterMs()) item.quiet = true;
    if (question.links?.length) item.links = question.links;
    if (question.context) item.context = question.context;
    if (question.asSent) item.asSent = question.asSent;
    if (question.summaryPage) item.summaryPage = question.summaryPage;
    if (question.statusFile) item.statusFile = question.statusFile;
    if (question.todo) item.todo = question.todo;
    if (question.questions?.length) item.questions = question.questions;
    else if (question.choices?.length) item.choices = question.choices;
    if (question.compact) item.compact = question.compact;
    item.connected = question.connected ?? connectedOf(item, this.machine());
    const entry: Entry = { item, resumeLoop: false };
    this.entries.set(item.id, entry);
    this.save(entry);
    this.enqueue(item);
    if (item.quiet) this.armRing(entry);
    this.changed();
  }

  /** The inbox let go of a worker's question: the worker moved on, or its orchestrator dealt with it. */
  endWorkerQuestion(id: string, reason: string, acknowledged = false): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.item.id !== id && entry.item.rewrittenFrom?.id !== id) continue;
      if (!isOpen(entry.item)) {
        this.endWaitingAnswer(entry, acknowledged);
        continue;
      }
      // The orchestrator acked the answer its relay got, but the worker took that reply as a question.
      if (acknowledged && (entry.item.reply?.state === 'question' || entry.item.revision !== undefined || openWords(entry.item).length > 0)) continue;
      // What the person picked, or typed with nobody having read it yet, is their answer: the worker still gets it.
      const unread = this.unreadAnswer(entry);
      const picked = entry.item.state === 'sent';
      if (picked || unread) {
        entry.item.askedEarlier = true;
        // A D-n that came with the ack was for the orchestrator's own decision: this answer needs its own.
        entry.questionEnded = { reason, decision: entry.item.decision };
        entry.item.decision = undefined;
        const typing = unread !== undefined && this.tabMessages.some(message => (message.reply ?? message.words) === unread.id && (this.messagesTyping.has(message) || message.pending === 'staged'));
        // A pick in its Undo time, or words being typed, is settled when that ends (deliver, undo, replyTyped, wordsTyped).
        if (picked || typing) this.save(entry);
        else this.settleEnded(entry);
        continue;
      }
      this.closeOpen(entry, { by: 'pane', reason }, closedResult(`Closed: ${reason}.`));
    }
  }

  /** Hand an unsent answer to the acknowledging relay, or name the question in full in case its worker reuses the Q-n. */
  private endWaitingAnswer(entry: Entry, acknowledged: boolean): void {
    const line = this.tabMessages.find(message => message.answer && message.itemId === entry.item.id);
    if (!line) return;
    if (acknowledged && !this.messagesTyping.has(line) && this.handOffDelivery(line, true)) return;
    entry.item.askedEarlier = true;
    line.text = oneLine(answerLine(entry.item));
    this.save(entry);
  }

  /** Ends the card of a question that ended earlier: words nobody read become the answer, and without any it closes. */
  private settleEnded(entry: Entry): void {
    const ended = entry.questionEnded;
    if (!ended || entry.item.state !== 'waiting') return;
    entry.questionEnded = undefined;
    const reply = this.unreadAnswer(entry);
    if (!reply) {
      entry.item.decision = ended.decision;
      this.closeOpen(entry, { by: 'pane', reason: ended.reason }, closedResult(`Closed: ${ended.reason}.`));
      return;
    }
    try {
      this.unreadAsAnswer(entry, reply);
    } catch (error) {
      // Another Pane process on this table ended the card first: what it saved stands.
      console.warn('[Notify] A typed reply did not become the answer:', error);
    }
  }

  /** Another machine's lease card, rewritten with this desktop's references and length, when this desktop grants leases. */
  private asGranted(item: NotifyItem): NotifyItem {
    if (!item.lease || !this.env.leases) return item;
    const granted = leaseCard(item.lease, this.env.leases, item.lease.machine ?? item.machine ?? '');
    if (granted.lease?.lengthMs === undefined) return item;
    return { ...item, title: granted.title, lease: { ...granted.lease, memoryOnly: item.lease.memoryOnly } };
  }

  /** Why this desktop could not start the lease a card asks for; the card keeps waiting with it shown. Null clears it. */
  noteLeaseError(id: string, text: string | null): void {
    // Another machine's card too: this screen shows the error until that machine's next state replaces the item.
    const item = this.find(id);
    if (!item?.lease || item.state !== 'waiting') return;
    if (text === null) delete item.leaseError;
    else {
      item.leaseError = text;
      item.leaseAttempt = (item.leaseAttempt ?? 0) + 1;
    }
    this.changed();
  }

  /** The orchestrator recorded this answer as a D-n (J8). */
  recordDecision(id: string, decision: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    entry.item.decision = decision;
    this.save(entry);
    this.changed();
    return true;
  }

  /** A close or answer lost the race, or came too late: says who got there first. */
  private alreadyEnded(item: NotifyItem): PaneError {
    const on = this.deviceLabel(item.answeredOn) ?? this.machine();
    const who = (by: NotifyActor | undefined) => (by === 'autopilot' ? 'Autopilot' : by === 'orchestrator' ? 'the orchestrator' : by === 'pane' ? 'Pane' : 'you');
    if (item.closed && item.closed.reason !== ASKER_STOPPED) {
      return new PaneError('ERR_NOTIFY_EXPIRED', `Already closed by ${who(item.closed.by)} on ${on}${item.closed.reason ? ` (${item.closed.reason})` : ''}. Nothing was sent.`, 'Nothing to do: it is no longer waiting.');
    }
    if (item.state === 'expired') {
      return new PaneError('ERR_NOTIFY_EXPIRED', `${askingAgent(item)} stopped waiting on this question. Nothing was sent.`, 'Nothing to do: the agent moved on.');
    }
    return new PaneError('ERR_NOTIFY_ANSWERED', `Already answered by ${who(item.answeredBy?.by)} on ${on}. Nothing was sent.`, 'Nothing to do: the agent has its answer.');
  }

  /**
   * The liveness rule on the owning machine (D-147): closes what its asker left, marks what's old,
   * and drops what's past the record. Events call it as well as the 60 s timer.
   */
  sweep(): void {
    const now = Date.now();
    let dirty = false;
    const staleAfter = staleAfterMs();
    for (const entry of [...this.entries.values()]) {
      const { item } = entry;
      if (item.state !== 'waiting') continue;
      const reason = this.env.askerGone?.(item);
      // Only its tab closed, and another reader can still take a reply for it (D-258): it waits on.
      if (reason && !(reason === ASKING_TAB_CLOSED && this.relayReader(entry, new Set()))) {
        const unread = this.unreadReply(entry);
        if (outlivesCall(item) && unread) {
          // Not delivered, so no call of the asker's gets it either. A worker's call is its orchestrator's
          // relay, which hears a typed reply but never a comment or submission nobody read.
          const kept = (item.talk ?? []).some(said => said.id === unread.id);
          const own = item.originKind !== 'worker' || kept;
          if (own) entry.waiter?.resolve(closedResult(`Closed: ${reason}.`));
          this.unreadAsAnswer(entry, unread);
          if (own) entry.pending = undefined;
          if (kept) this.workerGone(item);
          continue;
        }
        this.closeOpen(entry, { by: 'pane', reason }, closedResult(`Closed: ${reason}.`));
        continue;
      }
      this.sendUnread(entry);
      const reply = item.reply;
      if (reply && isUnread(reply) && !this.tabMessages.some(message => message.reply === reply.id)) {
        // Nobody could read it earlier: try every reader again, now that one may be back.
        entry.replyTried = new Set();
        this.routeReply(entry);
        if (entry.item.reply?.state !== reply.state) dirty = true;
      }
      const waitingSince = Math.max(item.createdAt, item.reopened?.at ?? 0, item.revision?.at ?? 0, item.readyAgain ?? 0, item.talk?.at(-1)?.at ?? 0);
      if (item.staleSince === undefined && now - waitingSince >= staleAfter && !item.summaryOf) {
        item.staleSince = now;
        clearTimeout(entry.ringTimer);
        this.save(entry);
        dirty = true;
      }
    }
    if (this.pruneOld()) dirty = true;
    this.dropOldLines(now);
    this.saveLines();
    try {
      this.env.store?.prune(now);
    } catch (error) {
      console.warn('[Notify] Could not prune old approvals; the next sweep tries again:', error);
    }
    this.flushTabMessages();
    this.pollInUse();
    if (dirty) this.changed();
  }

  /**
   * The one-time cleanup on the first start of this build (J25): closes every moved item whose
   * asker is gone, then one card lists the rest, oldest first, with Close all and Keep.
   */
  upgradeCleanup(): void {
    const now = Date.now();
    for (const entry of [...this.entries.values()]) {
      if (entry.item.state !== 'waiting') continue;
      const reason = this.env.askerGone?.(entry.item);
      if (reason) this.closeOpen(entry, { by: 'pane', reason: `closed on upgrade: ${reason}`, at: now }, closedResult(`Closed: ${reason}.`));
    }
    const rest = [...this.entries.values()].filter(entry => entry.item.state === 'waiting').map(entry => entry.item).sort((a, b) => a.createdAt - b.createdAt);
    if (rest.length === 0) return;
    const entry: Entry = {
      resumeLoop: false,
      item: {
        id: randomUUID(),
        ui: 'options',
        title: rest.length === 1 ? '1 older approval is still waiting' : `${rest.length} older approvals are still waiting`,
        context: rest.map(item => `• ${item.title}`).join('\n').slice(0, 3_900),
        choices: [{ label: 'Close all' }, { label: 'Keep', recommended: true }],
        source: { name: 'Pane', agent: 'Pane' },
        state: 'waiting',
        createdAt: now,
        originKind: 'pane',
        connected: { kind: 'machine', id: this.machine(), name: 'Pane' },
        summaryOf: rest.map(item => item.id),
      },
    };
    this.entries.set(entry.item.id, entry);
    this.save(entry);
    this.queue.push(entry.item.id);
    this.changed();
  }

  /** Items waiting and old enough to be flagged; connected screens read staleness from each item. */
  private armRing(entry: Entry): void {
    clearTimeout(entry.ringTimer);
    const due = entry.item.createdAt + relayAfterMs() - Date.now();
    entry.ringTimer = setTimeout(() => this.ring(entry), Math.max(0, due));
  }

  /** A worker's question comes out of its orchestrator's first call and starts ringing. */
  private ring(entry: Entry): void {
    clearTimeout(entry.ringTimer);
    if (!entry.item.quiet || entry.item.state !== 'waiting') return;
    if (this.env.todosOff?.() && isTodosOwnCard(entry.item)) return;
    entry.item.quiet = undefined;
    this.save(entry);
    if (entry.item.staleSince === undefined) this.chime(entry.item.id);
    this.changed();
  }

  /** `runpane notify --relays <item>`: the orchestrator improves the worker's card and waits on it as on any notify (J8). */
  private relay(id: string, question: NotifyQuestion, returnAfterMs: number | undefined, signal?: AbortSignal, by?: NotifySource): Promise<NotifyResult> {
    const entry = this.relayEntry(id);
    if (!entry) {
      return Promise.resolve({ unavailable: `There's no waiting worker question ${id}: it was answered or closed, or its worker moved on. Nothing was shown.`, next: 'Check runpane inbox for the answer.' });
    }
    const relayer = by?.session ? `the ${by.session.name} orchestrator` : by?.name;
    // A pending reply or pick belongs to the question and choices the person saw.
    if (!holdsVersion(entry.item)) {
      const { title, ...improved } = question;
      if (improved.questions) delete entry.item.choices;
      if (improved.choices) delete entry.item.questions;
      if (!improved.asSent) delete entry.item.asSent;
      if (improved.compact) improved.compact = { ...entry.item.compact, ...improved.compact };
      if (improved.links) improved.links = withOrigins(entry.item, keepingMainTab(entry.item.links, improved.links), relayer);
      Object.assign(entry.item, improved, title.trim() ? { title } : {});
    }
    // It reads a reply when the worker's tab can't (D-258).
    if (by?.panelId && relayer) entry.item.relayedBy = { panelId: by.panelId, name: relayer };
    else entry.tablessRelay = true;
    this.ring(entry);
    this.save(entry);
    const result = this.wait(entry, returnAfterMs, signal);
    if (entry.waiter) entry.waiter.relay = true;
    this.changed();
    return result;
  }

  /** The waiting worker card `--relays <id>` improves, if there still is one. */
  private relayEntry(id: string): Entry | undefined {
    const entry = this.entries.get(id) ?? [...this.entries.values()].find(candidate => candidate.item.rewrittenFrom?.id === id && isOpen(candidate.item));
    return entry && entry.item.originKind === 'worker' && entry.item.state === 'waiting' ? entry : undefined;
  }

  /**
   * The card an --update or --relays call is about to change, as it stands, so Pane can check the
   * new version's files against it before anything changes. Undefined when there is none, or the
   * caller may not change it: the call itself then says why.
   */
  storedCard(target: { update: string; reader: NotifyReaderCaller } | { relays: string }): CardFields | undefined {
    const item = this.storedItem(target);
    if (!item) return undefined;
    const { title, context, choices, questions, links, compact, summaryPage } = item;
    const card: CardFields = { title };
    if (summaryPage) card.summaryPage = summaryPage;
    if (context !== undefined) card.context = context;
    if (choices) card.choices = choices;
    if (questions) card.questions = questions;
    if (links) card.links = links;
    if (compact) card.compact = compact;
    return card;
  }

  /** The item an --update or --relays call changes (and keeps serving, with its own source), when the caller may. */
  storedItem(target: { update: string; reader: NotifyReaderCaller } | { relays: string }): NotifyItem | undefined {
    try {
      return ('update' in target ? this.forReader(target.reader, target.update, 'update') : this.relayEntry(target.relays))?.item;
    } catch {
      return undefined;
    }
  }

  /** Files the item under its Pane's Session, as a new card from this source is filed. */
  filedSource(source: NotifySource): NotifySource {
    return this.withSession(source);
  }

  private isRewrittenFrom(id: string): boolean {
    return [...this.entries.values()].some(entry => entry.item.rewrittenFrom?.id === id);
  }

  /** The waiting card this tab already asked this on: the same Q-n, or the same title. */
  private sameQuestion(source: NotifySource, question: NotifyQuestion): Entry | undefined {
    if (!source.panelId || question.ui === 'info') return undefined;
    const qn = leadingQn(question.title);
    for (const entry of this.entries.values()) {
      const { item } = entry;
      if (item.state !== 'waiting' || item.agentPrompt || item.source.panelId !== source.panelId) continue;
      // Pane words its own card about a secret: no other question joins it, or becomes it.
      if (JSON.stringify(item.secretGroup) !== JSON.stringify(question.secretGroup)) continue;
      if (qn ? leadingQn(item.title) === qn : item.title === question.title) return entry;
    }
    return undefined;
  }

  /** One conditional row write: false means another answer or close got there first, and the row's version is back in memory. */
  private claimRow(entry: Entry, _before: NotifyItem): boolean {
    const { store } = this.env;
    if (!store) return true;
    let claimed: boolean;
    try {
      claimed = store.claim(entry.item);
    } catch (error) {
      console.warn('[Notify] Could not save an approval; it stays in memory until Pane quits:', error);
      return true;
    }
    if (claimed) return true;
    const row = store.readItem(entry.item.id);
    if (!row) {
      // An earlier save failed, so there's nothing to race: this write is the row.
      this.save(entry);
      return true;
    }
    entry.item = row;
    return false;
  }

  /**
   * The person typed a reply (D-245): it goes to the first reader that can take it (D-258), once,
   * and is the answer once delivered. A reply sent while an earlier one is still being typed goes too.
   */
  private replyTo(entry: Entry, text: string, picks: string[], device?: string): void {
    const { item } = entry;
    const earlier = item.reply;
    if (picks.some(Boolean)) this.checkPicks(item, picks, true);
    // A reply nobody has read yet is replaced, and its line, if still waiting for a busy tab, never goes.
    if (earlier) this.tabMessages = this.tabMessages.filter(message => message.reply !== earlier.id);
    item.reply = { id: randomUUID(), text, at: Date.now(), state: 'reading' };
    // Positional: one entry per question, '' for one left unpicked, so a pick never moves to another question.
    if (picks.some(Boolean)) item.reply.picks = [...picks];
    item.readyAgain = undefined;
    item.answeredOn = device;
    item.quiet = undefined;
    entry.replyTried = new Set();
    endReminder(entry);
    this.routeReply(entry);
    this.save(entry);
    this.changed();
  }

  /** Offers the current reply to the first reader that hasn't refused it yet; none left: it waits unread. */
  private routeReply(entry: Entry): void {
    const { item } = entry;
    if (!item.reply) return;
    const tried = entry.replyTried ?? (entry.replyTried = new Set());
    if (this.callIsEnding(item)) entry.waiter?.resolve(closingResult());
    const reader = this.firstReader(entry, tried);
    if (!reader) {
      item.reply = { ...item.reply, state: 'unread', reader: undefined };
      this.save(entry);
      return;
    }
    this.deliverReply(entry, reader);
  }

  /** The reader order (D-258): the asker (its call, else its tab), then the orchestrator that relayed it. */
  private firstReader(entry: Entry, tried: Set<string>): NotifyReplyReader | undefined {
    const { item } = entry;
    // A worker's call belongs to its relay. Between resume rounds, prefer a tab that can read now.
    const ownCall = item.originKind !== 'worker' && !this.callIsEnding(item);
    if (ownCall && entry.waiter) return { kind: 'asker', name: askerName(item) };
    const asker = item.source.panelId;
    if (asker && !tried.has(asker) && !item.agentPrompt && this.env.typeIntoTab && !this.env.askerGone?.(item)) return { kind: 'asker', panelId: asker, name: askerName(item) };
    if (ownCall && entry.resumeLoop) return { kind: 'asker', name: askerName(item) };
    return this.relayReader(entry, tried);
  }

  /** A relay can wait outside a tab. Only the tab needs a saved panel id. */
  private relayReader(entry: Entry, tried: Set<string>): NotifyReplyReader | undefined {
    const { item } = entry;
    if (item.originKind !== 'worker') return undefined;
    const relayed = item.relayedBy;
    const call: NotifyReplyReader = { kind: 'orchestrator', name: relayed?.name ?? 'the orchestrator' };
    if (entry.waiter) return call;
    if (relayed && this.env.typeIntoTab && !tried.has(relayed.panelId) && (this.env.tabAlive?.(relayed.panelId) ?? true)) return { ...call, panelId: relayed.panelId };
    return entry.resumeLoop ? call : undefined;
  }

  /** Hands the reply to one reader: the open call's result, or one line typed into its tab. */
  private deliverReply(entry: Entry, reader: NotifyReplyReader): void {
    const { item } = entry;
    const reply = item.reply;
    if (!reply) return;
    item.reply = { ...reply, state: 'reading', reader };
    if (!reader.panelId) {
      // Only mark the reply delivered once the call actually resumes.
      if (!entry.waiter) {
        this.save(entry);
        return;
      }
      item.reply.deliveredAt = Date.now();
      // Its own id, not the reply's: the reply's id is on every screen, and this one names this call (F-6).
      const continuation = randomUUID();
      entry.continuation = continuation;
      const result: NotifyResult = { reply: reply.text, id: item.id, replyId: continuation, next: replyNext(item, continuation) };
      if (reply.picks?.length) Object.assign(result, { picks: reply.picks });
      this.takeAsAnswer(entry, result);
      return;
    }
    this.save(entry);
    this.enqueueTabMessage(item, replyLine(item, reply), false, { panelId: reader.panelId, reply: reply.id });
  }

  /** The person's words no agent has read, as the reply an ended card keeps. */
  private unreadReply(entry: Entry): NotifyReply | undefined {
    const { item } = entry;
    const words = openWords(item).filter(said => said.state !== 'delivered' || this.wordsUnread(entry, said));
    const said = words.filter(unread => unread.picks).at(-1) ?? words.at(-1);
    if (said) {
      const reply = submissionReply(item, said);
      return { ...reply, text: joinedWords(words) || reply.text };
    }
    const { reply } = item;
    return reply && isUnread(reply) ? reply : undefined;
  }

  /** Those words when they are an answer. A comment isn't, nor is a hard-to-undo pick whose words still need one. */
  private unreadAnswer(entry: Entry): NotifyReply | undefined {
    const reply = this.unreadReply(entry);
    const said = entry.item.talk?.find(words => words.id === reply?.id);
    return said && (!said.submitted || (said.picks && isHardToUndo(entry.item))) ? undefined : reply;
  }

  /** How typing a reply's line went: delivered, or on to the next reader when this one's tab can't take it. */
  private replyTyped(entry: Entry, message: TabMessage, outcome: 'delivered' | 'offline' | keyof typeof UNDELIVERED_REASONS): void {
    const reply = entry.item.reply;
    if (!this.replyStillOwed(message) || reply?.state !== 'reading') return;
    // The tab still gets the earlier line, but only a fresh reply clears readyAgain and answers the revision.
    if (entry.item.readyAgain !== undefined && !entry.questionEnded) {
      entry.item.reply = undefined;
      this.save(entry);
      this.changed();
      return;
    }
    if (outcome === 'unconfirmed' || outcome === 'unavailable') {
      // Keep the words for the receipt and the waiting relay without queuing a second send.
      entry.item.undelivered = { reason: UNDELIVERED_REASONS[outcome], at: Date.now() };
      entry.questionEnded = undefined;
      const relay = entry.waiter && this.relayReader(entry, new Set());
      if (relay) this.deliverReply(entry, relay);
      else this.unreadAsAnswer(entry, reply);
      return;
    }
    if (outcome === 'delivered') {
      // Delivered is answered, like a pick: its reader runs --update to reopen it.
      entry.item.reply = { ...reply, deliveredAt: Date.now() };
      entry.questionEnded = undefined;
      this.takeAsAnswer(entry);
      return;
    }
    if (entry.questionEnded) {
      this.settleEnded(entry);
      return;
    }
    (entry.replyTried ?? (entry.replyTried = new Set())).add(message.panelId);
    this.routeReply(entry);
    this.changed();
  }

  /**
   * `runpane notify --took <id|Q-n> answer`: the agent acted on what the person submitted with words, so
   * the card is done, unless the person said more since: that still needs the agent. Everything else is
   * already settled (a delivered reply is the answer) and stays as it is.
   */
  took(caller: NotifyReaderCaller, ref: string, as: 'answer' | 'question'): NotifyResult {
    const entry = this.forReader(caller, ref, 'took');
    const { item } = entry;
    const result = { took: as, id: item.id };
    if (as !== 'answer') return result;
    const recorded = { ...result, next: `${refOf(item)} is done. Nothing else to do.` };
    if (item.unconfirmed) {
      item.unconfirmed = undefined;
      this.save(entry);
      this.changed();
      return recorded;
    }
    const words = item.state === 'waiting' ? unansweredWords(item) : [];
    const said = words.filter(sent => sent.submitted && mayHaveArrived(sent)).at(-1);
    if (!said) return result;
    if (said.picks && isHardToUndo(item)) {
      throw new PaneError('ERR_NOTIFY_REPLY_FIRST', `${refOf(item)} is hard to undo, and the person's words on it have no answer yet. Nothing was changed, and the pick isn't approved yet.`, `Answer them with runpane notify --update ${ref.trim()} --what-changed "<your answer>"; the person then submits again.`);
    }
    if (said !== words.at(-1)) {
      this.setWords(entry, words.slice(0, words.indexOf(said) + 1).map(sent => sent.id), { ended: 'answered' });
      if (item.reply?.id === said.id) item.reply = undefined;
      this.save(entry);
      this.changed();
      return { ...result, next: `The person said more on ${refOf(item)} since, so it stays open. Answer that too; if you haven't read it, it comes to you next.` };
    }
    this.takeSubmission(entry, said);
    return recorded;
  }

  /** A submission becomes the answer: the agent acted on it, or its turn ended without saying so. */
  private takeSubmission(entry: Entry, said: NotifyTalkEntry): void {
    entry.item.reply = submissionReply(entry.item, said);
    this.takeAsAnswer(entry);
  }

  /** The person's words on a card that stays open, with the agent until it answers (`approvalHolder`). */
  private comment(command: NotifyCommentCommand): void {
    const entry = this.entries.get(command.id);
    if (!entry || entry.item.state !== 'waiting') return;
    const { item } = entry;
    const { picks = [] } = command;
    const text = command.text.trim();
    if (!canTakeComments(item)) {
      throw new PaneError('ERR_NOTIFY_INVALID', "This card can't take a comment: its agent waits for the answer itself. Nothing was sent.", 'Answer it with one of its choices.');
    }
    if (command.submit) {
      this.refuseEarlierVersion(command);
      // Picks alone come this way only from a screen that saw a comment open: its answer may change the pick.
      if (!text && openWords(item).length === 0) throw new PaneError(NOTIFY_CHANGED_CODE, 'This question changed: your comment is no longer waiting for an answer. Nothing was sent.', 'Read the latest reply, then submit again.');
      this.checkPicks(item, picks, true);
      // An older screen sends them so even when the agent can't answer: they are the answer, as from a newer one.
      if (picks.some(Boolean) && submitsAnswer(this.shownEntry(entry), text)) return void this.answer(command.id, { picks: [...picks] });
    } else if (!text) return;
    const said: NotifyTalkEntry = { id: randomUUID(), text, at: Date.now(), state: 'sending' };
    if (command.submit) said.submitted = true;
    if (command.submit && picks.some(Boolean)) said.picks = [...picks];
    item.talk = [...item.talk ?? [], said];
    if (command.submit) item.reply = submissionReply(item, said);
    item.readyAgain = undefined;
    item.quiet = undefined;
    item.staleSince = undefined;
    item.dismissedAt = undefined;
    this.hidden.delete(item.id);
    entry.talkStatus = undefined;
    endReminder(entry);
    this.sendWords(entry, said);
    this.save(entry);
    this.changed();
  }

  /** Words nobody has read yet go to a reader again: after a restart, or once a tab is back. */
  private sendUnread(entry: Entry): void {
    if (entry.item.state !== 'waiting') return;
    for (const said of openWords(entry.item)) {
      if (said.state === 'delivered' || this.tabMessages.some(message => message.words === said.id)) continue;
      entry.wordsTried?.delete(said.id);
      this.sendWords(entry, said);
    }
  }

  /** Offers the person's words to the first reader that can take them, as a reply goes (`firstReader`). */
  private sendWords(entry: Entry, said: NotifyTalkEntry): void {
    const { item } = entry;
    const tried = entry.wordsTried?.get(said.id) ?? new Set<string>();
    (entry.wordsTried ??= new Map()).set(said.id, tried);
    const reader = this.firstReader(entry, tried)
      // Asked from outside Pane, and between calls: its next --update takes them.
      ?? (item.source.panelId === undefined && entry.graceTimer ? { kind: 'asker' as const, name: askerName(item) } : undefined);
    if (!reader) {
      if (said.state === 'unread') return;
      this.setWords(entry, [said.id], { state: 'unread', reader: undefined });
      // Nobody has it, so the person does.
      if (item.reply?.id === said.id) item.reply = undefined;
      this.save(entry);
      return;
    }
    this.setWords(entry, [said.id], { state: 'sending', reader });
    if (said.submitted) item.reply = submissionReply(item, { ...said, reader });
    if (reader.panelId) {
      this.enqueueTabMessage(item, wordsLine(item, said), false, { panelId: reader.panelId, words: said.id });
      return;
    }
    const { waiter } = entry;
    if (!waiter) return;
    const continuation = randomUUID();
    entry.continuation = continuation;
    const { text, picks } = submissionReply(item, said);
    const result: NotifyResult = { reply: text, id: item.id, replyId: continuation, next: `${said.submitted ? 'The card stays open' : 'A comment'}: ${wordsNext(item, said, continuation)}.` };
    if (picks) Object.assign(result, { picks });
    if (!said.submitted) Object.assign(result, { comment: true });
    this.setWords(entry, [said.id], { state: 'delivered', deliveredAt: Date.now() });
    this.save(entry);
    waiter.resolve(result);
    // Outside a tab, only this call's agent can come back to the card. `noteAgent` settles the words first.
    if (!outlivesCall(item)) entry.graceTimer = setTimeout(() => this.callEnded(entry), NOTIFY_RESUME_CAP_MS + 10_000);
  }

  private wordsTyped(entry: Entry, message: TabMessage, outcome: 'delivered' | 'offline' | keyof typeof UNDELIVERED_REASONS): void {
    const said = openWords(entry.item).find(words => words.id === message.words);
    if (!said) return;
    if (outcome === 'delivered') {
      this.setWords(entry, [said.id], { state: 'delivered', deliveredAt: Date.now() });
      if (!this.wordsUnread(entry, said)) entry.talkStatus = { ...entry.talkStatus, kind: 'received' };
      if (entry.questionEnded) {
        entry.questionEnded = undefined;
        // The line went out as a submission's, which names the reader that has it now.
        if (said.submitted) return this.takeSubmission(entry, openWords(entry.item).find(words => words.id === said.id) ?? said);
      }
      this.save(entry);
    } else if (outcome === 'unconfirmed') {
      this.wordsUnconfirmed(entry, said);
    } else if (entry.questionEnded) {
      this.settleEnded(entry);
    } else if (!this.replyStillOwed(message)) {
      // A pick answered the card meanwhile. Undone, the sweep offers the words again.
      return;
    } else {
      entry.wordsTried?.get(said.id)?.add(message.panelId);
      this.sendWords(entry, said);
    }
    this.changed();
  }

  /** The remote tab may have the words already, so they are never sent twice: the person decides, unless the question ended with them as its answer. */
  private wordsUnconfirmed(entry: Entry, said: NotifyTalkEntry): void {
    const { item } = entry;
    const answer = entry.questionEnded && item.state === 'waiting' ? this.unreadAnswer(entry) : undefined;
    // On an answered card, `withStuckLine` reads this pair: the answer itself still goes.
    this.setWords(entry, [said.id], { ended: 'silent', ...(item.state === 'answered' && { state: 'unread' }) });
    if (answer) {
      entry.questionEnded = undefined;
      item.undelivered = { reason: UNDELIVERED_REASONS.unconfirmed, at: Date.now() };
      this.unreadAsAnswer(entry, answer);
      return;
    }
    if (item.reply?.id === said.id) item.reply = undefined;
    this.unannounced.add(item.id);
    this.save(entry);
    this.settleEnded(entry);
  }

  private setWords(entry: Entry, ids: readonly string[], change: Partial<NotifyTalkEntry>): void {
    entry.item.talk = entry.item.talk?.map(said => (ids.includes(said.id) ? { ...said, ...change } : said));
  }

  /** The agent's turn ended with the person's words unanswered: the card is theirs again, and says so. */
  private leftUnanswered(entry: Entry, ended: 'silent' | 'limit'): void {
    const { item } = entry;
    const left = openWords(item).filter(said => said.state === 'delivered');
    if (left.length === 0) return;
    this.setWords(entry, left.map(said => said.id), { ended });
    entry.talkStatus = undefined;
    if (item.reply && left.some(said => said.id === item.reply?.id)) item.reply = undefined;
    this.save(entry);
    this.changed();
  }

  /**
   * The agent stopped before it answered the person's comments: they wait for its tab to be back.
   * Each gets a new id, because a line already recorded as an event is never recorded twice.
   */
  private sendAgain(entry: Entry): void {
    const left = openWords(entry.item).filter(said => said.state === 'delivered' && !said.submitted);
    for (const said of left) {
      const id = randomUUID();
      this.setWords(entry, [said.id], { id, deliveredAt: undefined });
      this.sendWords(entry, { ...said, id });
    }
    const panelId = wordsPanel(entry.item);
    entry.talkStatus = panelId ? { kind: 'stopped', panelId } : { kind: 'stopped' };
    this.save(entry);
    this.changed();
  }

  /** The tabs whose agents hold words the person is waiting on, and whether each has read them. */
  wordsReaders(): Array<{ id: string; panelId?: string }> {
    return [...this.entries.values()].filter(({ item }) => item.state === 'waiting' && openWords(item).length > 0).map(({ item }) => ({ id: item.id, panelId: wordsPanel(item) }));
  }

  /** Recorded as an event isn't read: that is when `runpane next` prints it. */
  private wordsUnread({ item }: Entry, said: NotifyTalkEntry): boolean {
    return this.env.eventUnread?.(`${versionKey(item)}${said.id}`) === true;
  }

  /**
   * What the agent holding this card's words is doing now. A comment whose agent stopped is sent
   * again once its tab is back. Once its turn has ended with neither `--update` nor `--took`, a safe
   * pick that was the last thing said is done, unconfirmed, and anything else goes back to the person. Where Pane can't see the agent (`undefined`), 15 minutes after delivery stands for that.
   */
  noteAgent(id: string, state: NotifyAgentState | undefined): void {
    const entry = this.entries.get(id);
    const said = entry && entry.item.state === 'waiting' ? openWords(entry.item).at(-1) : undefined;
    if (!entry || !said) return;
    const { item } = entry;
    const now = Date.now();
    const read = said.state === 'delivered' && !this.wordsUnread(entry, said);
    if (read && state === 'stopped' && !said.submitted) return this.sendAgain(entry);
    const atRest = state === 'idle' || state === 'stopped' || state === 'limit';
    if (!read || !atRest) entry.resting = undefined;
    else if (entry.resting?.id !== said.id) entry.resting = { id: said.id, since: now };
    const over = read && (state === undefined ? now - (said.deliveredAt ?? now) >= NOTIFY_RESUME_CAP_MS : entry.resting !== undefined && now - entry.resting.since >= TURN_ENDED_MS);
    // At its usage limit it most likely never acted.
    const acted = said.submitted && said.picks && !isHardToUndo(item) && state !== 'limit';
    if (over && acted) {
      item.unconfirmed = true;
      return this.takeSubmission(entry, said);
    }
    // One that stopped didn't end its turn by itself: the card says it stopped until it is back.
    if (over && state !== 'stopped') return this.leftUnanswered(entry, state === 'limit' ? 'limit' : 'silent');
    if (state === undefined && !read && now - said.at >= NO_ANSWER_MS) {
      // Nothing is known about it for 15 minutes: the card is the person's again (`approvalHolder`).
      if (entry.talkStatus) { entry.talkStatus = undefined; this.changed(); }
      return;
    }
    const kind = state === undefined || state === 'idle' ? (read ? 'received' : 'sending') : state === 'working' ? (read ? 'working' : 'busy') : state;
    const panelId = wordsPanel(item);
    if (entry.talkStatus?.kind === kind && entry.talkStatus.panelId === panelId) return;
    entry.talkStatus = panelId ? { kind, panelId } : { kind };
    this.changed();
  }

  /** A typed reply no reader has got becomes the answer. With its asker gone it ends undelivered, so the words can be copied. */
  private unreadAsAnswer(entry: Entry, reply: NotifyReply): void {
    entry.item.reply = { ...reply, reader: undefined };
    this.takeAsAnswer(entry);
  }

  /** Records the reply (its picks and words) as the person's answer. */
  private takeAsAnswer(entry: Entry, callReply?: NotifyResult): void {
    const { item } = entry;
    const reply = item.reply;
    if (!reply) return;
    const summary = replySummary(reply);
    const before = { ...item };
    item.reply = { ...reply, state: 'answer' };
    item.state = 'answered';
    item.resolvedAt = Date.now();
    item.answerSummary = summary;
    item.answeredBy = { by: 'you' };
    item.readyAgain = undefined;
    item.quiet = undefined;
    // Its reader already has the words; the asker hears it here if someone else read it.
    const gone = reply.reader?.kind === 'asker' ? undefined : this.env.askerGone?.(item);
    if (gone) item.undelivered = { reason: TAB_GONE_REASONS.has(gone) ? UNDELIVERED_REASONS.gone : gone, at: Date.now() };
    if (reply.reader?.kind === 'asker') item.delivered = { via: reply.reader.panelId ? 'tab' : 'call', at: Date.now() };
    if (!this.claimRow(entry, before)) throw this.alreadyEnded(entry.item);
    this.queue = this.queue.filter(other => other !== item.id);
    this.hidden.delete(item.id);
    clearEntryTimers(entry);
    // The words are the answer, or a note on the picks: never both.
    const result: NotifyResult = reply.picks?.length ? { answer: picksText(reply.picks), answers: reply.picks, note: reply.text } : { answer: reply.text };
    // A call between resume rounds gets it on its next --resume, unless that call read the reply itself.
    const callRead = reply.reader !== undefined && !reply.reader.panelId;
    const called = entry.waiter !== undefined;
    const relayed = entry.waiter?.relay === true;
    if (entry.waiter) entry.waiter.resolve(callReply ?? result);
    // A tab's card keeps it for a later --resume too, as it does a picked answer (F-1).
    else if ((entry.resumeLoop || outlivesCall(item)) && !callRead) entry.pending = result;
    if (reply.reader?.kind !== 'orchestrator' && !keptUnread(item)) this.correctRelay(item, called, relayed);
    if (reply.reader?.kind !== 'asker' && item.source.panelId && !item.undelivered) this.enqueueTabMessage(item, answerLine(item), true);
    this.save(entry);
    this.trimHistory();
    this.changed();
  }

  /**
   * `runpane notify --update <id|Q-n>`: a new version that answers the person's question (D-246).
   * The current one is kept as an earlier version; the approval is ready again, quietly (D-244).
   */
  update(caller: NotifyReaderCaller, ref: string, update: NotifyUpdate, returnAfterMs?: number, signal?: AbortSignal): Promise<NotifyResult> {
    const entry = this.forReader(caller, ref, 'update');
    const { item } = entry;
    if (item.secretGroup) throw new PaneError('ERR_NOTIFY_INVALID', 'Pane words this approval itself, so it takes no update. Nothing was changed.', 'Wait for its answer, or withdraw it with runpane notify --close.');
    const answers = unansweredWords(item).filter(mayHaveArrived);
    const inWords = update.whatChanged.trim();
    const wordsOnly = !update.title?.trim() && update.context === undefined && !update.choices && !update.questions && !update.links && !update.compact && !update.summaryPage;
    // A text line already queued for a tab can finish. A pending call or pick belongs to this version.
    if (item.reply?.state === 'reading' && (!item.reply.reader?.panelId || item.reply.picks?.some(Boolean))) {
      throw new PaneError('ERR_NOTIFY_ANSWERED', `A reply to ${refOf(item)} is on its way. The question stayed unchanged.`, 'Read the reply before updating the question. If your notify call returned waiting, resume it first.');
    }
    if (wordsOnly) {
      // The same answer again (a retry): it is on the card already.
      if (answers.length === 0 && item.talk?.at(-1)?.by !== undefined && item.talk.at(-1)?.text === inWords) return this.afterUpdate(entry, item.talk, returnAfterMs, signal);
      if (answers.length > 0) {
        if (item.state !== 'waiting') this.reopenTakenReply(entry);
        this.setWords(entry, answers.map(said => said.id), { ended: 'answered' });
        item.talk = [...item.talk ?? [], { id: randomUUID(), text: inWords, at: Date.now(), by: answers.at(-1)?.reader?.name ?? askerName(item) }];
        this.comesBack(entry);
        const result = this.afterUpdate(entry, answers, returnAfterMs, signal);
        this.changed();
        return result;
      }
    }
    // Any other update makes a new version, and a submitted pick nobody has read belongs to this one.
    const pick = item.state === 'waiting' ? openWords(item).find(said => said.state !== 'delivered' && said.picks?.some(Boolean)) : undefined;
    if (pick) {
      // A line for a worker's own tab stays there: a call that waits isn't given it (`handUnread`).
      const next = item.originKind === 'worker' && pick.reader?.panelId !== undefined && pick.reader.panelId === item.source.panelId
        ? `It goes to ${pick.reader.name}'s tab at its next prompt. If that is your tab, end your turn to get it, then update the question if it still needs it.`
        : `Run runpane notify --resume ${item.id} to read it now, then update the question if it still needs it.`;
      throw new PaneError('ERR_NOTIFY_ANSWERED', `The person already submitted a pick on ${refOf(item)}, and no agent has read it yet. The question stayed unchanged.`, next);
    }
    // A version that answers the person's typed question quotes it; the asker's own update has none to quote.
    let asked = update.asked.trim() || joinedWords(answers);
    let quoted: string | undefined;
    if (item.reply && !asked && !isSubmission(item)) {
      const typed = item.reply.text.trim();
      // A caller that never read the reply (a loop's next run, after the run it went to exited) can't
      // quote it, so Pane does, and says so: the person's words reach the new version either way (#1464).
      if (typed && item.reply.state !== 'reading' && item.reply.state !== 'sent' && !this.readsReply(entry, caller, ref)) {
        asked = typed;
        const how = item.reply.reader ? `it went to ${item.reply.reader.name}` : 'no agent could read it when it came, such as after the run that asked had stopped';
        quoted = `This call never read the person's reply to ${refOf(item)} (${how}): "${typed}". Pane saved it as this version's --asked, so the card shows it as what they asked. If this version doesn't answer it, run runpane notify --update ${ref.trim()} --asked "<their question>" --what-changed "<one line per change>" again.`;
      } else {
        throw new PaneError('ERR_NOTIFY_INVALID', `${refOf(item)} has a question the person typed${typed ? `: "${typed}"` : ''}, and this update didn't say what it was. Nothing was changed.`, 'Run it again with --asked "<their question, as they typed it>", and answer it in the new version.');
      }
    }
    // A reply taken as the answer was a question after all: the new version waits on the person again.
    if (item.state !== 'waiting') this.reopenTakenReply(entry);
    const now = Date.now();
    const earlier: NotifyVersion = { version: item.version ?? 1, title: item.title, at: item.revision?.at ?? item.createdAt };
    if (item.context !== undefined) earlier.context = item.context;
    if (item.choices) earlier.choices = item.choices;
    if (item.questions) earlier.questions = item.questions;
    if (item.links) earlier.links = item.links;
    if (item.revision) earlier.revision = item.revision;
    const versions = [...item.versions ?? [], earlier];
    // At most 10 in all: the oldest stays, and the ones after it fold away.
    while (versions.length > NOTIFY_VERSIONS_MAX - 1) versions.splice(1, 1);
    item.versions = versions;
    const compact = updatedCompact(item, update);
    if (compact) item.compact = compact;
    if (update.title?.trim()) item.title = update.title.trim();
    if (update.context !== undefined) item.context = update.context;
    if (update.questions) {
      item.questions = update.questions;
      delete item.choices;
    } else if (update.choices) {
      item.choices = update.choices;
      delete item.questions;
    }
    if (update.links) item.links = withOrigins(item, keepingMainTab(item.links, update.links), this.updaterOtherThanAsker(item, caller));
    // The asker's new version replaces what Pane tidied: it's no longer "as sent".
    if (update.title?.trim() || update.questions || update.choices) delete item.asSent;
    item.version = (item.version ?? 1) + 1;
    const by = answers.at(-1)?.reader?.name ?? item.reply?.reader?.name ?? askerName(item);
    item.revision = { asked, whatChanged: update.whatChanged.split('\n').map(line => line.trim()).filter(Boolean), by, at: now };
    if (update.summaryPage && update.summaryPage !== item.summaryPage) item.revision.explainer = item.summaryPage ? 'Replaced' : 'Added';
    if (update.summaryPage) item.summaryPage = update.summaryPage;
    // A newer reply still on its way to the reader stays; the one this version answers is done, its words kept.
    if (item.reply?.state !== 'reading') {
      const replied = answers.length > 0 ? joinedWords(answers) : isSubmission(item) ? undefined : item.reply?.text.trim();
      if (replied) item.revision.replied = replied;
      this.setWords(entry, answers.map(said => said.id), { ended: 'answered', version: item.version });
      if (!isSubmission(item)) item.reply = undefined;
    }
    this.comesBack(entry);
    const result = this.afterUpdate(entry, answers, returnAfterMs, signal);
    this.changed();
    if (quoted === undefined) return result;
    const warning = quoted;
    return result.then(body => ({ ...body, warnings: [...body.warnings ?? [], warning] }));
  }

  /**
   * The updater's call waits for the answer. One that answered words typed into its tab returns at
   * once instead: what comes next is typed there too, and any call still open on the card keeps waiting.
   */
  private afterUpdate(entry: Entry, answers: readonly NotifyTalkEntry[], returnAfterMs: number | undefined, signal?: AbortSignal): Promise<NotifyResult> {
    const typed = answers.filter(said => said.by === undefined).at(-1)?.reader?.panelId !== undefined;
    return typed ? Promise.resolve({ waiting: true, id: entry.item.id, next: `The person sees it on ${refOf(entry.item)}, which stays open. Don't wait here: what they say next comes to this tab.` }) : this.wait(entry, returnAfterMs, signal);
  }

  /** The agent answered: the card waits on the person again, unless a submission it hasn't read is still on its way. */
  private comesBack(entry: Entry): void {
    const { item } = entry;
    const now = Date.now();
    if (isSubmission(item) && !openWords(item).some(said => said.id === item.reply?.id)) item.reply = undefined;
    item.unconfirmed = undefined;
    entry.talkStatus = undefined;
    item.readyAgain = now;
    this.unannounced.add(item.id);
    clearTimeout(entry.graceTimer);
    entry.resumeLoop = false;
    item.staleSince = undefined;
    item.dismissedAt = undefined;
    this.hidden.delete(item.id);
    // Its new version is the newest card: back on top (T-88).
    this.queue = this.queue.filter(other => other !== item.id);
    this.enqueue(item);
    this.save(entry);
    // Ready again is quiet: a notice where the person is, and no chime (D-244).
    const current = this.strip();
    // It never covers another question, a confirmation or an expiry.
    if (this.canShowStrip() && (current === null || current.kind === 'info' || current.kind === 'updated' || (current.kind === 'question' && current.itemId === item.id))) {
      const hideAfterMs = this.env.settings().updatesHideAfterSeconds * 1000;
      this.setTransient({ kind: 'updated', itemId: item.id, hideAt: now + hideAfterMs }, hideAfterMs);
    }
  }

  /** Who is updating a card when it isn't its asker: the orchestrator that relayed it. */
  private updaterOtherThanAsker(item: NotifyItem, caller: NotifyReaderCaller): string | undefined {
    if (caller.panelId) {
      if (caller.panelId === item.source.panelId) return undefined;
      if (caller.panelId === item.relayedBy?.panelId) return item.relayedBy.name;
    }
    const reader = readerOf(item);
    return reader && reader.kind !== 'asker' ? reader.name : undefined;
  }

  /**
   * Whether `caller` is the agent the reply went to: its reader's tab, or the open call it went
   * back to (the asker's or the relaying orchestrator's agent, from its tab or by continuation id).
   */
  private readsReply(entry: Entry, caller: NotifyReaderCaller, ref: string): boolean {
    const { item } = entry;
    const reader = item.reply?.reader;
    if (!reader) return false;
    if (reader.panelId) return reader.panelId === caller.panelId;
    if (entry.continuation !== undefined && entry.continuation === ref.trim()) return true;
    if (!caller.panelId) return false;
    if (reader.kind === 'orchestrator') return caller.panelId === item.relayedBy?.panelId;
    return caller.panelId === item.source.panelId;
  }

  /** A reply taken as the answer goes back to waiting: its reader is asking about it. */
  private reopenTakenReply(entry: Entry): void {
    const { item } = entry;
    item.state = 'waiting';
    item.resolvedAt = undefined;
    item.answerSummary = undefined;
    item.answeredBy = undefined;
    item.delivered = undefined;
    item.undelivered = undefined;
    this.tabMessages = this.tabMessages.filter(message => !message.answer || message.itemId !== item.id);
    // It asks again, so a Dismiss from before no longer holds (as Reopen and Undo).
    item.dismissedAt = undefined;
    // An answer still waiting for the next --resume is no longer the answer.
    entry.pending = undefined;
    this.queue = [item.id, ...this.queue.filter(other => other !== item.id)];
    this.skipped.delete(item.id);
    // The relay that returned the reply as the answer hears it doesn't stand; the new answer follows as a correction.
    const relay = item.relayedBy;
    if (item.originKind === 'worker' && relay && item.reply && item.reply.reader?.kind !== 'orchestrator') {
      this.enqueueTabMessage(item, `reopened: ${askerRef(item)} → ${askerName(item)} took "${item.reply.text}" as a question and is updating the card${idTag(item)} (by ${askerName(item)})`, false, { panelId: relay.panelId });
    }
  }

  /**
   * `runpane notify --close <id|Q-n>`: the asking tab withdraws a card it no longer needs. Ending
   * its call no longer closes a tab's card, so this is how an asker takes one back. Only the tab
   * that asked may: a relayed worker's card stays the worker's.
   */
  withdrawByAsker(caller: NotifyReaderCaller, ref: string): NotifyResult {
    const wanted = ref.trim();
    const open = [...this.entries.values()].filter(entry => isOpen(entry.item) && (entry.item.id === wanted || leadingQn(entry.item.title) === wanted));
    if (open.length === 0) {
      throw new PaneError('ERR_NOTIFY_GONE', `There's no waiting approval ${wanted} on ${this.machine()}: it was answered or closed. Nothing was changed.`, 'Nothing to withdraw. If it was answered, act on the answer you got.');
    }
    const own = open.filter(entry => caller.panelId !== undefined && entry.item.source.panelId === caller.panelId).sort((a, b) => b.item.createdAt - a.item.createdAt);
    if (own.length === 0) {
      throw new PaneError('ERR_NOTIFY_NOT_READER', `Only the tab that asked ${wanted} (${open[0].item.source.name}) can withdraw it, and this tab isn't it. Nothing was changed.`, 'Leave it open, or ask the person to close it.');
    }
    const [entry] = own;
    if (entry.item.agentPrompt) {
      throw new PaneError('ERR_NOTIFY_IN_TERMINAL', `"${entry.item.title}" is a permission prompt, so it can't be withdrawn. Nothing was changed.`, 'Answer it, on its card or in its terminal.');
    }
    if (entry.item.state === 'sent') {
      throw new PaneError('ERR_NOTIFY_ANSWERED', `${refOf(entry.item)} was just answered; the answer reaches you in a moment. Nothing was changed.`, 'Act on the answer when it comes.');
    }
    // A reply being typed into the tab right now can't be taken back: it becomes the answer once it lands.
    if ([...this.messagesTyping].some(message => message.itemId === entry.item.id && (message.reply || message.answer))) {
      throw new PaneError('ERR_NOTIFY_ANSWERED', `The person's reply to ${refOf(entry.item)} is being typed into your tab right now. Nothing was changed.`, 'Read the reply when it lands and act on it.');
    }
    // A reply still waiting for this busy tab never goes: the card it answers is gone.
    this.tabMessages = this.tabMessages.filter(message => message.itemId !== entry.item.id || !(message.reply || message.words));
    this.closeOpen(entry, { by: 'pane', reason: ASKER_WITHDREW }, closedResult('You withdrew this question.'));
    return { closed: true, id: entry.item.id };
  }

  /**
   * The item `ref` (an id or Q-n) names, for a reader's `--took` or `--update`. Only its reader may:
   * the asker or the orchestrator that relayed it (D-258).
   */
  private forReader(caller: NotifyReaderCaller, ref: string, what: 'took' | 'update'): Entry {
    const wanted = ref.trim();
    // An open call's continuation id names its approval too: it is how a reader with no Pane tab continues (D-294).
    // A reply taken as the answer still belongs to its reader, who may say it was a question.
    const candidates = [...this.entries.values()].filter(entry => (entry.item.state === 'waiting' || (entry.item.state === 'answered' && entry.item.reply?.state === 'answer' && entry.item.reply.fixed !== 'answer')) && (entry.item.id === wanted || (entry.continuation !== undefined && entry.continuation === wanted) || leadingQn(entry.item.title) === wanted));
    if (candidates.length === 0) {
      throw new PaneError('ERR_NOTIFY_GONE', `There's no waiting approval ${wanted} on ${this.machine()}: it was answered or closed. Nothing was changed.`, 'Check the id or Q-n in the reply: line, or read the answer you already have.');
    }
    const own = candidates.filter(entry => this.mayRead(entry, caller, wanted));
    if (own.length === 0) {
      const reader = readerOf(candidates[0].item)?.name ?? candidates[0].item.source.name;
      throw new PaneError('ERR_NOTIFY_NOT_READER', `Only the agent reading ${wanted}'s reply (${reader}) can run --${what} on it, and this tab isn't it. Nothing was changed.`, 'Leave it to its reader. To ask the person something else, call notify as usual.');
    }
    return pickNamed(own, caller, wanted, what);
  }

  private mayRead(entry: Entry, caller: NotifyReaderCaller, ref: string): boolean {
    const { item } = entry;
    const reader = readerOf(item);
    // The open call the reply went back to holds its continuation id, and nobody else was given it:
    // that call's agent continues with it, from a terminal outside Pane as from a tab (D-294).
    if (reader && !reader.panelId && entry.continuation !== undefined && entry.continuation === ref) return true;
    const panelId = caller.panelId;
    if (!panelId) return false;
    if (reader?.panelId) return reader.panelId === panelId || panelId === item.source.panelId;
    return panelId === item.source.panelId || panelId === item.relayedBy?.panelId;
  }

  /** Each pick must be one of its question's choices; `partial` allows unanswered questions (''). */
  private checkPicks(item: NotifyItem, picks: string[], partial: boolean): void {
    const questions = item.questions ?? (item.choices ? [{ title: item.title, choices: item.choices }] : item.ui === 'approve' ? [{ title: item.title, choices: [{ label: 'Approve' }, { label: 'Deny' }] }] : []);
    if (picks.length > questions.length) throw new Error(`That reply picks ${picks.length} options, but the approval asks ${questions.length} question${questions.length === 1 ? '' : 's'}.`);
    picks.forEach((pick, index) => {
      if (!pick && partial) return;
      if (!questions[index].choices.some(choice => choice.label === pick)) throw new Error(`"${pick}" isn't one of the choices for "${questions[index].title}".`);
    });
  }

  /** Close: the item ends with a reason, and an asker who can still hear is told (J24). */
  private closeBy(id: string, reason: string, device?: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (entry.item.state !== 'waiting' && entry.item.state !== 'sent') {
      if (entry.item.state === 'info') return;
      throw this.alreadyEnded(entry.item);
    }
    if (entry.item.agentPrompt) {
      throw new PaneError('ERR_NOTIFY_IN_TERMINAL', `"${entry.item.title}" is a permission prompt, so closing it wouldn't end it: ${askingAgent(entry.item)} still waits for its answer. Nothing was changed.`, 'Answer it, on its card or in its terminal.');
    }
    entry.item.answeredOn = device;
    // Between resume rounds a tab's asker may never call again, so its tab hears it too.
    const heardOnCall = entry.waiter !== undefined || (entry.resumeLoop && !outlivesCall(entry.item));
    this.closeOpen(entry, { by: 'you', reason }, closedResult(`The person closed this question${reason ? `: ${reason}` : ''}.`));
    if (!heardOnCall && entry.item.source.panelId) {
      const tail = closedTail(reason);
      this.enqueueTabMessage(entry.item, closedLine([askerRef(entry.item)], tail), false, undefined, { ref: askerRef(entry.item), tail });
    }
  }

  private closeOpen(entry: Entry, closed: { by: NotifyActor; reason: string; at?: number }, result: NotifyResult): void {
    this.close(entry.item.id, { state: 'expired', closed: { by: closed.by, reason: closed.reason, at: closed.at ?? Date.now() } }, result, false);
    // Its asker is gone, so its orchestrator has nothing left to act on either.
    if (closed.by === 'pane') this.workerGone(entry.item);
  }

  private workerGone(item: NotifyItem): void {
    if (item.originKind === 'worker') this.env.workerQuestionGone?.(item.rewrittenFrom?.id ?? item.id);
  }

  /** Reopen: it waits again, for a tab that can still take the answer. */
  private reopenClosed(id: string, device?: string): void {
    const entry = this.entries.get(id);
    if (!entry || !entry.item.closed) return;
    if (entry.item.rewrittenAs) {
      throw new PaneError('ERR_NOTIFY_REWRITTEN', `This question was rewritten as "${entry.item.rewrittenAs.title}", so reopening it would ask twice. Nothing was changed.`, 'Answer the rewrite, or close it.');
    }
    // Asked from outside Pane: its call ended when the item closed, so an answer would reach no one (F-5).
    if (entry.item.source.panelId === undefined) {
      throw new PaneError('ERR_NOTIFY_ASKER_GONE', 'Nobody can take an answer to this question any more: it was asked from outside Pane, and that call ended when it closed. Nothing was changed.', 'Ask again from where it came from if it still matters.');
    }
    const previous = entry.item.closed;
    entry.item.closed = undefined;
    const gone = this.env.askerGone?.(entry.item);
    if (gone) {
      entry.item.closed = previous;
      throw new PaneError('ERR_NOTIFY_ASKER_GONE', `Nobody can take an answer to this question any more: ${gone}. Nothing was changed.`, 'Ask again from a live Session if it still matters.');
    }
    entry.item.state = 'waiting';
    entry.item.resolvedAt = undefined;
    entry.item.answeredOn = undefined;
    entry.item.staleSince = undefined;
    entry.item.dismissedAt = undefined;
    entry.item.reopened = { by: 'you', at: Date.now(), closedBy: previous.by, closedReason: previous.reason };
    if (device) entry.item.reopened.device = device;
    entry.restored = true;
    this.queue = [id, ...this.queue];
    this.skipped.delete(id);
    // A close its busy tab hasn't heard of yet is taken back with it.
    this.dropLines(message => message.itemId === id && message.closed !== undefined);
    this.save(entry);
    this.changed();
  }

  /** Override: the person's answer goes to the asker as a correction, recorded on the item (D-150). */
  private override(id: string, answer: NotifyAnswer, by: NotifyActor): void {
    const entry = this.entries.get(id);
    if (!entry || entry.item.state !== 'answered') {
      throw new PaneError('ERR_NOTIFY_NOT_ANSWERED', "That question has no answer to correct. Nothing was sent.", 'Answer it instead.');
    }
    if (entry.item.secretGroup) throw new PaneError('ERR_NOTIFY_INVALID', 'This answer is already in effect, so it can\'t be corrected here. Nothing was changed.', 'Change where the secret works in Settings → Secrets.');
    const summary = summarize(entry.item, toResult(entry.item, answer));
    entry.item.corrections = [...entry.item.corrections ?? [], { summary, by, at: Date.now() }];
    this.save(entry);
    if (entry.item.source.panelId) this.enqueueTabMessage(entry.item, correctionLine(entry.item, summary), false);
    this.changed();
  }

  /**
   * The one handoff for every answer. A call waiting on it gets it. With
   * none waiting it is kept for a later `--resume`, and a card asked from a Pane tab is also typed into
   * that tab, since its asker may never call again (between resume rounds, or its call ended). A
   * worker's goes to its tab, since the call open on it is its orchestrator's relay. Delivery by call
   * is recorded only when a call takes the answer (here, or in `resume`). While the asking tab closes,
   * its call is let go without the answer, which goes the tab's way: "its tab closed", or typed if the close fails.
   */
  private handOverAnswer(entry: Entry, result: NotifyResult): void {
    const { item } = entry;
    if (item.summaryOf) {
      this.applySummary(item, result);
    }
    const ending = this.callIsEnding(item);
    const waiting = entry.waiter !== undefined && !ending;
    const relayed = entry.waiter?.relay === true;
    if (ending) entry.waiter?.resolve(closingResult());
    if (entry.waiter) entry.waiter.resolve(result);
    else entry.pending = result;
    if (outlivesCall(item) && (item.originKind === 'worker' || !waiting)) this.enqueueTabMessage(item, answerLine(item), true);
    else if (waiting) item.delivered = { via: 'call', at: Date.now() };
    this.correctRelay(item, waiting, relayed);
    this.save(entry);
  }

  /** The call on a tab's own question, while that tab closes. A worker's is its orchestrator's relay, in another tab. */
  private callIsEnding(item: NotifyItem): boolean {
    return outlivesCall(item) && item.originKind !== 'worker' && this.env.askerClosing?.(item) === true;
  }

  /**
   * A `--resume` took the kept answer: the call has it. Its line, if still waiting for a busy tab, is
   * dropped so the answer arrives once; a line already being typed still lands, and the tab records it.
   * A worker's card is resumed only by its orchestrator's relay, so its worker's line still goes.
   */
  private collectedByCall(entry: Entry): void {
    const { item } = entry;
    this.env.answerCollected?.(versionKey(item), openWords(item).map(said => `${versionKey(item)}${said.id}`));
    if (item.state !== 'answered' || item.delivered || item.originKind === 'worker') return;
    this.tabMessages = this.tabMessages.filter(message => message.itemId !== item.id || !message.answer || this.messagesTyping.has(message));
    if ([...this.messagesTyping].some(message => message.itemId === item.id && message.answer)) return;
    item.delivered = { via: 'call', at: Date.now() };
    this.save(entry);
    this.changed();
  }

  /**
   * A reply's line goes only while it is still the card's current reply and the card still waits. Words
   * still open on an answered card were on their way when it was answered, and go too (`noteUnreadWords`).
   */
  private replyStillOwed(message: TabMessage): boolean {
    const item = this.entries.get(message.itemId)?.item;
    if (item === undefined) return false;
    const wordsGo = message.words !== undefined && (item.state === 'answered' || (item.state === 'sent' && message.pending === 'staged'));
    if (item.state !== 'waiting' && !wordsGo) return false;
    return message.words ? openWords(item).some(said => said.id === message.words) : item.reply?.id === message.reply;
  }

  /**
   * A relayed worker card answered after the worker updated it: the relay had ended (the worker's
   * --update call took its place), so the orchestrator's recorded answer gets corrected. One relayed
   * with no call left open (`runpane ask --relays`) reaches an orchestrator that gets events as one.
   */
  private correctRelay(item: NotifyItem, called: boolean, relayed: boolean): void {
    // The orchestrator made the new version itself, so its own call gets the answer.
    if (item.originKind !== 'worker' || !item.relayedBy) return;
    if (!item.revision || item.revision.by === item.relayedBy.name) {
      if (!called && this.env.takesEvents?.(item.relayedBy.panelId)) this.enqueueTabMessage(item, answerLine(item), false, { panelId: item.relayedBy.panelId });
      return;
    }
    // Its relay call was still open, so it has the answer.
    if (relayed) return;
    this.enqueueTabMessage(item, correctedAnswerLine(item), false, { panelId: item.relayedBy.panelId });
  }

  /** Close all on the upgrade's summary card. */
  private applySummary(item: NotifyItem, result: NotifyResult): void {
    if (!('answer' in result) || result.answer !== 'Close all') return;
    for (const id of item.summaryOf ?? []) {
      const listed = this.entries.get(id);
      if (listed?.item.state === 'waiting') this.closeBy(id, 'closed from the upgrade summary');
    }
  }

  /** Types `text` into the asker's tab, or `to.panelId` (a reply's reader). */
  private enqueueTabMessage(item: NotifyItem, text: string, answer: boolean, to?: { panelId: string; reply?: string; words?: string }, closed?: TabMessage['closed']): void {
    const panelId = to?.panelId ?? item.source.panelId;
    if (!panelId || !this.env.typeIntoTab) return;
    // The same reply is never typed twice (D-258).
    if (to?.reply && this.tabMessages.some(message => message.reply === to.reply)) return;
    const message: TabMessage = { itemId: item.id, panelId, text: oneLine(text), answer, at: Date.now() };
    if (panelId === item.source.panelId && item.source.paneId) {
      message.paneId = item.source.paneId;
      message.remoteMember = item.source.remoteMember;
    }
    if (to?.reply) message.reply = to.reply;
    if (to?.words) message.words = to.words;
    if (closed) message.closed = closed;
    if (!answer && !to?.reply && !to?.words) message.savedId = randomUUID();
    this.tabMessages.push(message);
    this.saveLines();
    this.flushTabMessages();
  }

  /** Stop retrying before the inbox tells the relay to take over. Never interrupt a live write. */
  private handOffDelivery(message: TabMessage, acknowledged = false): boolean {
    if (!message.answer && !message.reply && !message.words) return false;
    const entry = this.entries.get(message.itemId);
    // After restart a worker's row may have had a relay outside a tab, with no saved panel id.
    if (entry?.item.originKind !== 'worker' || !(entry.item.relayedBy || entry.tablessRelay || entry.restored)) return false;
    // An orchestrator that gets events never reads the inbox, where a hand-off is recorded: Pane keeps trying the worker.
    if (entry.item.relayedBy && this.env.takesEvents?.(entry.item.relayedBy.panelId)) return false;
    // Ack can hand off an unwritten line immediately. A staged line may still be taken.
    const staged = message.pending === 'staged';
    if ((!acknowledged || staged) && Date.now() - message.at < WORKER_DELIVERY_MS) return false;
    // Unwritten words leave the worker's tab only for a relay that can read them now.
    if (message.words && !staged && (message.panelId !== entry.item.source.panelId || !this.relayReader(entry, new Set()))) return false;
    this.tabMessages = this.tabMessages.filter(other => other !== message);
    if (message.words) {
      this.wordsTyped(entry, message, staged ? 'unconfirmed' : 'unavailable');
    } else if (message.reply) {
      this.replyTyped(entry, message, staged ? 'unconfirmed' : 'unavailable');
    } else {
      const reason = staged ? 'unconfirmed' : message.pending === 'offline' ? 'disconnected' : 'unavailable';
      entry.item.undelivered = { reason: UNDELIVERED_REASONS[reason], at: Date.now() };
      this.save(entry);
      this.changed();
    }
    return true;
  }

  /** Types what's owed into each tab at its prompt, one at a time, once. Called when a tab goes idle and by the sweep. */
  flushTabMessages(): void {
    const type = this.env.typeIntoTab;
    if (!type) return;
    // Reopen couldn't take back a close that was being typed. If that try didn't get in, the line goes now.
    this.dropLines(message => message.closed !== undefined && this.entries.has(message.itemId) && !this.entries.get(message.itemId)?.item.closed);
    for (const message of [...this.tabMessages]) {
      if (this.tabsTyping.has(message.panelId)) {
        // A busy close or correction ahead of this answer must not hide it forever.
        if (!this.messagesTyping.has(message)) this.handOffDelivery(message);
        continue;
      }
      // Checked again before every try: the card may have been withdrawn or closed, or the reply replaced, since it was queued.
      if ((message.reply || message.words) && !this.replyStillOwed(message)) {
        this.tabMessages = this.tabMessages.filter(other => other !== message);
        continue;
      }
      this.tabsTyping.add(message.panelId);
      this.messagesTyping.add(message);
      // Archive all on one asker's cards: their closes reach its tab as one line, so one turn.
      const staged = message.pending === 'staged';
      const batch = message.closed ? this.tabMessages.filter(other => other.panelId === message.panelId
        && other.remoteMember?.machineId === message.remoteMember?.machineId
        && other.remoteMember?.sessionId === message.remoteMember?.sessionId
        && other.closed?.tail === message.closed?.tail && (other.pending === 'staged') === staged) : [message];
      const text = batch.length > 1 && message.closed ? closedLine(batch.map(other => other.closed?.ref ?? ''), message.closed.tail) : message.text;
      let again = false;
      const item = this.entries.get(message.itemId)?.item;
      void type(message.panelId, text, message.paneId, staged, item && `${versionKey(item)}${message.reply ?? message.words ?? ''}`, message.remoteMember).then((outcome) => {
        const entry = this.entries.get(message.itemId);
        // A reply or comment has other possible readers. An answer still belongs to the offline worker.
        const words = message.reply !== undefined || message.words !== undefined;
        // An update can take back an answer while the remote machine is responding.
        if (message.answer && !this.tabMessages.includes(message)) return;
        // An unstaged reply can still go to a different reader if this machine is offline.
        if (outcome === 'staged' || outcome === 'busy' || (outcome === 'offline' && (!words || staged))) {
          if (!staged) for (const line of batch) line.pending = outcome;
          again = this.handOffDelivery(message);
          if (!again && message.pending === 'staged') this.noteStaged(message);
          if (!again && words && entry && message.pending !== 'staged') this.settleEnded(entry);
          return;
        }
        if (staged && outcome !== 'delivered') outcome = 'unconfirmed';
        again = true;
        this.tabMessages = this.tabMessages.filter(other => !batch.includes(other));
        for (const { savedId } of batch) if (savedId) this.linesDone.add(savedId);
        this.saveLines();
        if (message.reply && entry) this.replyTyped(entry, message, outcome);
        if (message.words && entry) this.wordsTyped(entry, message, outcome);
        if (message.answer && entry && outcome !== 'offline') {
          // An answer that can never be typed says why, so the person or the orchestrator passes it on (F-3).
          if (outcome === 'delivered') entry.item.delivered = { via: 'tab', at: Date.now() };
          else entry.item.undelivered = { reason: UNDELIVERED_REASONS[outcome], at: Date.now() };
          this.save(entry);
          this.changed();
        }
      }).catch((error: Error) => {
        console.warn(`[Notify] Couldn't type into tab ${message.panelId}; the next sweep tries again:`, error);
      }).finally(() => {
        this.tabsTyping.delete(message.panelId);
        this.messagesTyping.delete(message);
        // Only after a message went: a busy tab waits for its next idle or the next sweep.
        if (again && this.tabMessages.some(other => other.panelId === message.panelId)) this.flushTabMessages();
      });
    }
  }

  /** A staged line is only watched, never typed again, so after 30 s only the person can send it. */
  private noteStaged(message: TabMessage): void {
    message.stagedCheck ??= { at: Date.now(), timer: setTimeout(() => this.flushTabMessages(), WORKER_DELIVERY_MS) };
    if (message.stuck || Date.now() - message.stagedCheck.at < WORKER_DELIVERY_MS) return;
    message.stuck = true;
    this.changed();
  }

  /**
   * A card whose line is stuck shows as one whose delivery was never confirmed. Only screens get this:
   * the saved card still owes the line, so the inbox never tells an orchestrator to send it again.
   */
  private withStuckLine(item: NotifyItem): NotifyItem {
    const line = this.tabMessages.find(message => message.stuck && message.itemId === item.id && (message.words ?? message.answer));
    if (item.state === 'answered') {
      // An answer waits behind words stuck in its tab's box, or went out after words that may be lost.
      const at = line?.at ?? item.talk?.find(said => said.state === 'unread' && said.ended === 'silent')?.at;
      return at === undefined ? item : { ...item, undelivered: { reason: UNDELIVERED_REASONS.unconfirmed, at } };
    }
    if (!line) return item;
    // Words said since wait behind the stuck line.
    const unsent = openWords(item).filter(said => said.state === 'sending');
    const shown: NotifyItem = { ...item, talk: item.talk?.map(said => (unsent.includes(said) ? { ...said, ended: 'silent' } : said)) };
    if (unsent.some(said => said.id === item.reply?.id)) shown.reply = undefined;
    return shown;
  }

  /** The person came back to or left this computer, or "Show cards on" moved: the strip and Settings follow (D-144). */
  pollInUse(): void {
    const now = JSON.stringify([this.inUse(), this.cardsOn()]);
    if (now === this.lastAlertState) return;
    this.lastAlertState = now;
    this.changed();
  }

  /** Whether in use and "Show cards on" change what shows: a strip, or a picked machine's status in Settings. */
  inUseMatters(): boolean {
    const picked = this.env.settings().cardsOn;
    return this.strip() !== null || (picked?.id !== undefined && picked.id !== this.env.machineId);
  }

  /** The phone push for this item went out, so a restart doesn't send it again. */
  markPushed(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.item.pushed) return;
    entry.item.pushed = true;
    this.save(entry);
  }

  private inUse(): boolean {
    return this.env.inUse?.() ?? true;
  }

  private cardsOn(): NotifyCardsOnStatus {
    return this.env.cardsOn?.() ?? { kind: 'any' };
  }

  /** Cards pop up and chime here while it's in use, unless "Show cards on" picked a machine that reads this one (D-6, D-7). */
  alertsHere(): boolean {
    return this.inUse() && this.cardsOn().kind !== 'elsewhere';
  }

  private chime(id: string): void {
    this.unannounced.add(id);
    const settings = this.env.settings();
    if (settings.enabled && settings.sound && !this.isPaused() && this.alertsHere()) this.emit('chime');
  }

  /**
   * What started waiting and needs a system notification: Pane is in the background and the round
   * isn't open. It waits while the person is away or Approvals is paused, and each is returned
   * once. A machine health card has its own alert, on the machine that raised it; a linked machine's
   * nearly full disk is announced here too, since nobody may be at that machine.
   */
  takeUnannounced(): NotifyItem[] {
    for (const id of this.unannounced) if (this.find(id)?.state !== 'waiting') this.unannounced.delete(id);
    const settings = this.env.settings();
    if (this.unannounced.size === 0 || !settings.enabled || this.isPaused() || !this.alertsHere()) return [];
    const ids = this.unannounced;
    this.unannounced = new Set();
    if (this.paneFocused || this.roundOpen) return [];
    const { items, hidden } = this.snapshot();
    return items.filter(item => ids.has(item.id) && item.state === 'waiting' && !hidden.includes(item.id)
      && (!item.machineHealth || (item.machineId !== undefined && item.machineId !== LOCAL_MACHINE && item.machineHealth.kind === 'disk' && item.machineHealth.level === 'critical')));
  }

  /**
   * Whether the card just came back to the person because its agent can't answer: once for each time
   * they spoke, and not for an agent that couldn't when they did, or that Pane reads for the first
   * time since it started. The caller alerts for it.
   */
  cameBackInTrouble(before: NotifyItem | undefined, item: NotifyItem): boolean {
    if (!before?.talkStatus || approvalHolder(before) !== 'agent' || approvalHolder(item) !== 'you' || !agentTrouble(item)) return false;
    const said = unansweredWords(item).at(-1)?.at;
    if (said === undefined || this.troubleTold.get(item.id) === said) return false;
    this.troubleTold.set(item.id, said);
    this.unannounced.add(item.id);
    return true;
  }

  /** What no surface should raise, whatever it's asked: quiet and stale items, and what's hidden. */
  private localHidden(): Set<string> {
    const hidden = new Set(this.hidden);
    for (const id of this.queue) {
      const item = this.shown(id);
      // With its agent: the strip and the pager move past it until it's back (J14).
      if (item?.quiet || item?.staleSince !== undefined || (item && approvalHolder(item) === 'agent')) hidden.add(id);
    }
    return hidden;
  }

  /** While Approvals is off, what's saved stays saved, but nothing shows (J1). */
  private localQueue(): string[] {
    return this.env.settings().enabled ? this.queue : [];
  }

  private localItems(): NotifyItem[] {
    const enabled = this.env.settings().enabled;
    const items = [...this.entries.values()].map(entry => this.shownEntry(entry)).filter(item => enabled || !isOpen(item));
    if (!this.env.todosOff?.()) return items;
    return items.filter(item => !isTodosOwnCard(item)).map(item => item.todo ? { ...item, todo: undefined } : item);
  }

  /** To-dos' own card can't be acted on now that To-dos is removed; it stays saved as it was. */
  private refuseWhileTodosOff(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || !this.env.todosOff?.() || !isTodosOwnCard(entry.item)) return;
    throw new PaneError('TODOS_DISABLED', `"${entry.item.title}" belongs to a to-do. To-dos is turned off: this version of Pane no longer has it, so nothing was changed.`, 'Tell the Session that did the work what you decided.');
  }

  /** What every connected screen and phone shares: the questions, their order and who answered. */
  sharedState(): NotifySharedState {
    this.pruneOld();
    const machine = this.machine();
    return {
      machine,
      epoch: this.epoch,
      revision: this.revision,
      enabled: this.env.settings().enabled,
      // A secret card is shared only while it waits: Pane versions before secrets can't read one,
      // so a finished card left in today's history would keep them from showing this machine's cards.
      items: this.localItems().filter(item => item.ui !== 'secret' || item.state === 'waiting').map(item => (
        item.state === 'sent' || item.state === 'answered' ? { ...item, answeredOn: item.answeredOn ?? machine } : { ...item }
      )),
      queue: [...this.localQueue()],
      // "When I switch to Pane" waits for this Pane only; other screens keep showing the question.
      hidden: [...this.localHidden()].filter(id => !this.entries.get(id)?.remindOnPaneFocus),
    };
  }

  /**
   * Which saved machine holds this card, and the id that machine knows it by; null for this
   * machine's own card. Its commands go to that machine.
   */
  remoteTarget(key: string): { machineId: string; machine: string; online: boolean; id: string; ownerOnly: boolean } | null {
    for (const remote of this.remotes.values()) {
      if (!remote.items.has(key)) continue;
      return { machineId: remote.machineId, machine: remote.machine, online: remote.online, id: key.slice(remote.machineId.length + 1), ownerOnly: remote.items.get(key)?.ui === 'secret' || remote.items.get(key)?.secretGroup !== undefined };
    }
    return null;
  }

  /** Each saved machine this screen follows, and whether it answers. */
  savedMachines(): Array<{ machineId: string; machine: string; online: boolean }> {
    return [...this.remotes.values()].map(({ machineId, machine, online }) => ({ machineId, machine, online }));
  }

  /** This screen is sending (or failed to send) an answer for another machine's question; its card reads "Sent to". */
  startSendingHere(key: string): void {
    const machineId = this.remoteTarget(key)?.machineId;
    const remote = machineId ? this.remotes.get(machineId) : undefined;
    this.sendingHere.set(key, { epoch: remote?.epoch ?? '', revision: remote?.revision ?? 0, delivered: false });
    this.answeredHere.add(key);
    // As a local answer does: the strip says "Sent" now, not when the machine's next state arrives.
    this.setTransient({ kind: 'sent', itemId: key }, NOTIFY_UNDO_MS);
    this.changed();
  }

  /**
   * The machine replied. Delivered, the card keeps reading "Sent to" until the machine's state says
   * so (its reply can land before its new state); refused or lost, the card is waiting again.
   */
  endSendingHere(key: string, delivered: boolean): void {
    const hold = this.sendingHere.get(key);
    if (delivered) {
      if (hold) hold.delivered = true;
      if (this.find(key)?.state !== 'waiting') this.sendingHere.delete(key);
    } else {
      this.sendingHere.delete(key);
      this.answeredHere.delete(key);
      if (this.transient?.view.itemId === key) this.clearTransient();
    }
    this.changed();
  }

  /** An answer from this screen to another machine's question is still on its way. */
  isSendingHere(key: string): boolean {
    return this.sendingHere.has(key);
  }

  /** "When I switch to Pane" for another machine's question: hidden here until this Pane comes to the front. */
  remindHere(key: string): void {
    if (![...this.remotes.values()].some(remote => remote.queue.includes(key))) return;
    this.remindedHere.add(key);
    this.changed();
  }

  /** The machine the app is on (`local` or a saved machine's id); other machines' cards offer no Open in Pane. */
  setActiveMachine(machineId: string): void {
    if (this.activeMachineId === machineId) return;
    this.activeMachineId = machineId;
    this.changed();
  }

  /** Another machine's card this screen can't see yet: that machine is saved, but its questions haven't been read since launch. */
  notReadYet(key: string): boolean {
    return (this.env.savedMachineIds?.() ?? []).some(machineId => !this.remotes.has(machineId) && key.startsWith(`${machineId}:`));
  }

  /**
   * One saved machine's shared state (null: no longer saved, so its cards go). `online: false`
   * keeps its questions showing but unanswerable. Each change plays out here as it does for this
   * machine's own questions: a chime, an update on the strip, a "Sent to" or "Answered on" hold,
   * an expiry.
   */
  setRemote(machineId: string, next: NotifyRemoteUpdate | null): void {
    const previous = this.remotes.get(machineId) ?? null;
    // A saved machine that is this computer (the same running Pane): its cards already show once.
    if (next?.state?.epoch === this.epoch) next = null;
    if (!next) {
      if (!previous) return;
      if (this.transient && previous.items.has(this.transient.view.itemId)) this.clearTransient();
      this.remotes.delete(machineId);
      for (const set of [this.answeredHere, this.remindedHere]) {
        for (const key of [...set]) if (previous.items.has(key)) set.delete(key);
      }
      this.changed();
      return;
    }
    if (!next.state) {
      if (!previous) return;
      this.remotes.set(machineId, { ...previous, machine: next.machine, online: next.online, items: withMachine(previous.items, next.machine) });
      this.changed();
      return;
    }
    const state = next.state;
    // A snapshot read can land after a newer event; the machine's revision says which is current.
    if (previous && previous.epoch === state.epoch && state.revision < previous.revision) {
      if (previous.online !== next.online) this.setRemote(machineId, { machine: previous.machine, online: next.online });
      return;
    }
    const machine = next.machine;
    // The card key, as the glasses key cards: `<machineId>:<id>`.
    const key = (id: string) => `${machineId}:${id}`;
    // A lease card shows the length and references this desktop will grant, not the asking host's (F-3).
    // Memory never alerts a person (D-175); only a machine on an older Pane still sends that card.
    const keyed = state.items.filter(item => item.machineHealth?.kind !== 'memory').map(item => this.asGranted({ ...item, id: key(item.id), machine, machineId }));
    const items = new Map(keyed.map(item => [item.id, item]));
    const queue = state.queue.map(key).filter(id => items.has(id));
    const stripId = this.strip()?.itemId;
    this.remotes.set(machineId, {
      machineId, machine, hostName: state.machine, online: next.online, epoch: state.epoch, revision: state.revision,
      items, queue, hidden: new Set(state.hidden.map(key)),
    });
    // The first state after connecting shows what is already there, without a chime per question.
    const announce = previous !== null;
    for (const item of keyed) {
      const before = previous?.items.get(item.id);
      if (!before) {
        if (!announce) continue;
        if (item.state === 'waiting') {
          if (this.transient?.view.kind === 'info') this.clearTransient();
          // The computer you're using rings for every machine's items (D-144), but not for what's quiet or stale.
          if (!item.quiet && item.staleSince === undefined && !item.relay) this.chime(item.id);
        } else if (item.state === 'info') {
          const current = this.strip();
          if (this.canShowStrip() && (current === null || current.kind === 'info')) this.showInfo(item.id);
        }
        continue;
      }
      // A snooze that ended there, or a new version: announced here as on its own machine.
      if (item.state === 'waiting' && ((before.snoozedUntil && !item.snoozedUntil) || (item.readyAgain && item.readyAgain !== before.readyAgain))) this.unannounced.add(item.id);
      this.cameBackInTrouble(before, item);
      if (before.quiet && !item.quiet && item.state === 'waiting' && item.staleSince === undefined) this.chime(item.id);
      if (before.state === 'waiting' && item.state === 'sent' && (this.answeredHere.has(item.id) || stripId === item.id)) {
        if (this.transient?.view.kind === 'sent' && this.transient.view.itemId === item.id) continue;
        this.setTransient({ kind: 'sent', itemId: item.id }, NOTIFY_UNDO_MS);
      } else if (before.state === 'sent' && item.state === 'waiting') {
        this.answeredHere.delete(item.id);
        if (this.transient?.view.itemId === item.id) this.clearTransient();
      } else if (before.state === 'sent' && item.state === 'answered') {
        // The host delivered it; Undo can no longer take it back here either.
        if (this.transient?.view.itemId === item.id) this.clearTransient();
      } else if (isOpen(before) && item.state === 'expired') {
        // Notify turned off on the host clears its questions quietly, as it does on the host's screen.
        if (stripId === item.id && state.enabled) this.setTransient({ kind: 'expired', itemId: item.id }, NOTIFY_EXPIRED_SHOW_MS);
        else if (this.transient?.view.itemId === item.id) this.clearTransient();
      }
    }
    const ours = (id: string) => id.startsWith(`${machineId}:`);
    for (const id of [...this.answeredHere]) if (ours(id) && (!items.has(id) || !isOpen(items.get(id)!))) this.answeredHere.delete(id);
    // The machine's state speaks for the card once it has moved it on (held, answered, gone), or shows
    // it waiting at a newer revision after taking the answer (undone there, or the machine restarted).
    for (const [id, hold] of [...this.sendingHere]) {
      if (ours(id) && (items.get(id)?.state !== 'waiting' || (hold.delivered && (state.epoch !== hold.epoch || state.revision > hold.revision)))) this.sendingHere.delete(id);
    }
    for (const id of [...this.remindedHere]) if (ours(id) && !queue.includes(id)) this.remindedHere.delete(id);
    if (this.transient && previous?.items.has(this.transient.view.itemId) && !items.has(this.transient.view.itemId)) this.clearTransient();
    this.changed();
  }

  setPaneFocused(focused: boolean): void {
    if (this.paneFocused === focused) return;
    this.paneFocused = focused;
    if (focused) {
      this.remindedHere.clear();
      for (const entry of this.entries.values()) {
        if (!entry.remindOnPaneFocus) continue;
        entry.remindOnPaneFocus = false;
        this.hidden.delete(entry.item.id);
      }
    }
    this.changed();
  }

  setRoundOpen(open: boolean): void {
    if (this.roundOpen === open) return;
    this.roundOpen = open;
    this.changed();
  }

  /** The panel's agent went idle at its prompt (or back to work) while it may have a call open. */
  panelStatus(panelId: string, idle: boolean): void {
    for (const entry of this.entries.values()) {
      // An idle worker says nothing about the orchestrator's relay call.
      if (entry.item.originKind === 'worker') continue;
      if (entry.item.source.panelId !== panelId || !isOpen(entry.item) || !entry.waiter || this.heldForMove(entry)) continue;
      clearTimeout(entry.idleTimer);
      entry.idleTimer = idle ? setTimeout(() => this.callEnded(entry), NOTIFY_IDLE_BACKSTOP_MS) : undefined;
    }
  }

  /**
   * These tabs were paused: their open cards are withdrawn and their agents get `unavailable`.
   * The agent that asked was stopped, so a card never comes back on resume; it asks again if it still needs to.
   */
  withdrawForPanels(panelIds: readonly string[]): void {
    let withdrawn = false;
    for (const entry of [...this.entries.values()]) {
      const panelId = entry.item.source.panelId;
      if (panelId && panelIds.includes(panelId) && isOpen(entry.item) && !this.heldForMove(entry)) {
        this.expire(entry.item.id, unavailable('Its tab was paused in Pane.'), false);
        // Hidden, not moved to Earlier today: a paused Pane leaves nothing behind in Notify.
        this.entries.delete(entry.item.id);
        withdrawn = true;
      }
    }
    if (withdrawn) this.changed();
  }

  /** Pane takes back a card it raised itself, as when the condition it asked about cleared: it moves to Earlier today, closed with `reason`. */
  withdraw(id: string, reason: string): void {
    this.close(id, { state: 'expired', closed: { by: 'pane', reason, at: Date.now() } }, unavailable(reason), false);
  }

  /**
   * These tabs were put away while their Session's loops keep running: each open call is let go and
   * its card keeps waiting, so the answer reaches the next run like any answer to a tab whose call ended.
   */
  letGoForPanels(panelIds: readonly string[]): void {
    for (const entry of [...this.entries.values()]) {
      const panelId = entry.item.source.panelId;
      if (panelId && panelIds.includes(panelId) && isOpen(entry.item) && entry.waiter && !this.heldForMove(entry)) this.callEnded(entry);
    }
  }

  /** Whether a move holds this card: by its id, or because its asking tab is one a move is stopping. */
  private heldForMove(entry: Entry): boolean {
    if (entry.moveHold) return true;
    const panelId = entry.item.source.panelId;
    return !!panelId && [...this.moveHoldPanels.values()].some(panels => panels.has(panelId));
  }

  /**
   * A Session starts moving (T-44): these waiting cards are held, and so is any card its tabs
   * (`panelIds`) post until the move packs, so stopping the tabs doesn't end them. Returns the ids held.
   */
  holdForMove(moveId: string, ids: readonly string[], panelIds: readonly string[]): string[] {
    this.moveHoldPanels.set(moveId, new Set(panelIds));
    const held: string[] = [];
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (!entry || entry.item.state !== 'waiting') continue;
      entry.moveHold = true;
      held.push(id);
    }
    return held;
  }

  /** The move didn't get as far as taking them: these cards are this machine's again, as before. */
  releaseMoveHold(moveId: string, ids: readonly string[]): void {
    this.moveHoldPanels.delete(moveId);
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (entry) entry.moveHold = undefined;
    }
  }

  /**
   * The move packs: each held card still waiting leaves this machine for `target` (one conditional
   * write, so an answer that got there first wins), and leaves nothing here: no card, no call. A card
   * answered meanwhile stays here with its answer (`stayed`), so no answer is ever lost.
   */
  takeForMove(moveId: string, ids: readonly string[], target: string): MoveTaken {
    this.moveHoldPanels.delete(moveId);
    const carried: NotifyItem[] = [];
    const stayed: MoveStayed[] = [];
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      entry.moveHold = undefined;
      if (entry.item.state !== 'waiting') {
        stayed.push({ id, title: entry.item.title, answer: entry.item.answerSummary });
        continue;
      }
      const before = { ...entry.item };
      const card: NotifyItem = JSON.parse(JSON.stringify(entry.item));
      clearEntryTimers(entry);
      entry.item.state = 'expired';
      entry.item.resolvedAt = Date.now();
      entry.item.quiet = undefined;
      entry.item.closed = { by: 'pane', reason: `it moved with its Session to ${target}`, at: Date.now() };
      if (!this.claimRow(entry, before)) {
        stayed.push({ id, title: entry.item.title, answer: entry.item.answerSummary });
        continue;
      }
      this.queue = this.queue.filter(other => other !== id);
      this.hidden.delete(id);
      if (this.transient?.view.itemId === id) this.clearTransient();
      entry.waiter?.resolve(unavailable(`This Session moved to ${target}. The answer will be typed into this tab there.`));
      // Hidden, not moved to Earlier today: it goes on waiting on the other machine.
      this.entries.delete(id);
      carried.push(card);
    }
    if (carried.length) this.changed();
    return { carried, stayed };
  }

  /**
   * Cards that arrived with a moved Session, or came back from a move that didn't happen: each waits
   * here again, and its answer goes to its tab, as after a restart. A card already here is left as it is.
   */
  takeIn(items: readonly NotifyItem[]): void {
    let added = false;
    for (const moved of items) {
      // One here already, waiting or answered (a commit resumed after a restart), stays as it is.
      const existing = this.entries.get(moved.id);
      if (existing && (isOpen(existing.item) || existing.item.state === 'answered')) continue;
      const item: NotifyItem = { ...JSON.parse(JSON.stringify(moved)), state: 'waiting', machine: this.env.machine };
      delete item.resolvedAt;
      delete item.closed;
      const entry: Entry = { item, resumeLoop: false, restored: true, talkStatus: talkBeforeRead(item) };
      this.entries.set(item.id, entry);
      this.save(entry);
      this.queue.push(item.id);
      if (item.dismissedAt !== undefined) this.hidden.add(item.id);
      if (item.quiet) this.armRing(entry);
      added = true;
    }
    if (added) this.changed();
  }

  /** Whether any of these tabs has a card still waiting on the person. */
  hasOpenFor(panelIds: readonly string[]): boolean {
    for (const entry of this.entries.values()) {
      const panelId = entry.item.source.panelId;
      if (panelId && panelIds.includes(panelId) && isOpen(entry.item)) return true;
    }
    return false;
  }

  /** Notify was turned off: every waiting agent gets `unavailable` and every surface clears. */
  turnOff(): void {
    for (const entry of [...this.entries.values()]) {
      // A saved item with no call stays saved, unseen, and comes back when Approvals does.
      if (isOpen(entry.item) && (entry.waiter || entry.resumeLoop)) this.close(entry.item.id, { state: 'expired', closed: { by: 'pane', reason: 'Approvals were turned off', at: Date.now() } }, unavailable('Approvals were turned off in Pane.'), false);
    }
    this.clearTransient();
    this.changed();
  }

  /**
   * An agent prompt's agent stopped waiting on Pane, but its terminal still asks: the question stays
   * waiting, without choices, until `settle` closes it. An answer still in its Undo hold never
   * reached the agent, so it is dropped and the question waits on the terminal again.
   */
  handOver(id: string): void {
    const entry = this.entries.get(id);
    if (!entry?.item.agentPrompt || !isOpen(entry.item) || entry.item.agentPrompt.inTerminal) return;
    if (entry.item.state === 'sent') this.reopen(entry);
    entry.item.agentPrompt = { ...entry.item.agentPrompt, inTerminal: true };
    this.changed();
  }

  /**
   * An agent prompt was answered where Pane can't see the choice (its terminal): it moves to
   * Earlier today with `summary`. An answer still in its Undo hold never reached the agent, so it
   * is dropped; one already delivered stands.
   */
  settle(id: string, summary: string, by?: NotifyActor): void {
    const entry = this.entries.get(id);
    if (!entry || !isOpen(entry.item)) return;
    entry.item.answeredOn = undefined;
    if (entry.item.agentPrompt && by === 'pane') {
      entry.item.answeredBy = undefined;
      this.close(id, { state: 'expired', closed: { by, reason: summary, at: Date.now() } }, unavailable(summary), false);
      return;
    }
    if (entry.item.agentPrompt) entry.item.answeredBy = by ? { by } : undefined;
    entry.item.delivered = { via: 'call', at: Date.now() };
    this.close(id, { state: 'answered', summary }, unavailable(summary), false);
  }

  /** Pane is about to end every call: from here on, one ending doesn't close its item. */
  prepareForQuit(): void {
    this.quitting = true;
  }

  /** Pane is quitting: release every open call. */
  dispose(): void {
    for (const entry of this.entries.values()) {
      // The item stays saved: its asker's tab takes the answer after the restart (J6).
      if (isOpen(entry.item)) entry.waiter?.resolve(unavailable('Pane quit.'));
      clearEntryTimers(entry);
    }
    for (const { stagedCheck } of this.tabMessages) clearTimeout(stagedCheck?.timer);
    clearTimeout(this.pauseTimer);
    this.clearTransient();
  }

  /** Whether the Answer-all round has anything to show: stale and quiet items never come up (F-6). */
  hasWaiting(): boolean {
    return this.roundQueue().length > 0;
  }

  waitingItems(): NotifyItem[] {
    return this.allQueued().flatMap(id => this.shown(id) ?? []);
  }

  snapshot(): NotifySnapshot {
    this.pruneOld();
    const strip = this.strip();
    const remotes = [...this.remotes.values()];
    const local = this.localItems();
    return {
      settings: this.env.settings(),
      items: remotes.length > 0
        ? [
          ...local.map(item => ({ ...withDeviceLabels(item, device => this.deviceLabel(device)), machine: this.machine(), machineId: LOCAL_MACHINE })),
          ...remotes.flatMap(remote => [...remote.items.values()].map(item => {
            const shown: NotifyItem = {
              ...withDeviceLabels(item, device => this.deviceLabel(device)),
              answeredOn: this.answeredHere.has(item.id) ? undefined : this.deviceLabel(item.answeredOn),
              unreachable: remote.online ? undefined : true,
              elsewhere: remote.machineId === this.activeMachineId ? undefined : true,
            };
            // Sent from here, before the machine says so: the card reads "Sent to" and can't be answered twice.
            if (this.sendingHere.has(item.id) && item.state === 'waiting') shown.state = 'sent';
            return shown;
          })),
        ]
        : local,
      queue: this.roundQueue(),
      hidden: [...this.allHidden()],
      strip,
      stripSurface: this.stripSurface(strip),
      pausedUntil: this.isPaused() ? this.pausedUntil : null,
      shortcutRegistered: this.env.shortcutRegistered(),
      showOutsideSupported: this.env.showOutsideSupported,
      instructionFiles: this.env.instructionFiles(),
      firstRun: strip?.kind === 'question' && (this.hintItemId === undefined || this.hintItemId === strip.itemId),
      importError: this.importError,
      cardsOn: this.cardsOn(),
      thisMachine: this.env.machineId ? { id: this.env.machineId, name: this.machine() } : null,
    };
  }

  /**
   * The snapshot's items, then this machine's ended ones the store still keeps (7 days). It is the one answer to
   * whose linked files a screen may list (`orchestration-sessions:files`) and read (`autopilot:read-doc`).
   */
  keptItems(): NotifyItem[] {
    const { items } = this.snapshot();
    const ended = this.env.store?.recentItems(Date.now() - APPROVAL_RETENTION_MS) ?? [];
    const todosOff = this.env.todosOff?.() === true;
    return [...items, ...ended.filter(item => !this.entries.has(item.id) && !(todosOff && isTodosOwnCard(item)))];
  }

  /** The saved approvals couldn't be imported on this start; Approvals says so. */
  setImportError(error: { code: string; message: string; next: string } | undefined): void {
    this.importError = error;
    this.changed();
  }

  /** A strip is on screen; the first question shown keeps the first-run hint. */
  noteStripShown(): void {
    const strip = this.strip();
    if (this.hintItemId === undefined && strip?.kind === 'question') this.hintItemId = strip.itemId;
  }

  private resume(id: string, returnAfterMs: number | undefined, signal?: AbortSignal): Promise<NotifyResult> {
    const entry = this.entries.get(id);
    if (entry && this.callIsEnding(entry.item)) return Promise.resolve(closingResult());
    if (entry?.pending) {
      const result = entry.pending;
      entry.pending = undefined;
      clearTimeout(entry.graceTimer);
      this.collectedByCall(entry);
      return Promise.resolve(result);
    }
    if (!entry || !isOpen(entry.item)) {
      return Promise.resolve(unavailable('That question is no longer waiting: it was answered, closed or expired.'));
    }
    return this.wait(entry, returnAfterMs, signal);
  }

  private wait(entry: Entry, returnAfterMs: number | undefined, signal?: AbortSignal): Promise<NotifyResult> {
    // One call waits per question: an overlapping resume takes over, and the older call returns.
    entry.waiter?.resolve(unavailable('Another notify call is now waiting on this question.'));
    if (this.callIsEnding(entry.item)) return Promise.resolve(closingResult());
    // `runpane ask` posts and returns: its answer is typed, or an event.
    if (returnAfterMs === 0) return Promise.resolve(waitingResult(entry.item));
    const result = new Promise<NotifyResult>((resolve) => {
      let returnTimer: Timer | undefined;
      const onAbort = () => {
        if (entry.waiter !== waiter) return;
        // A worker's question doesn't belong to the call relaying it: the worker still waits for
        // its answer in its tab, so an orchestrator's ended --relays call only lets go of it.
        // A card held for a move waits for its answer on the other machine, in the moved tab.
        if (entry.item.originKind === 'worker' || this.heldForMove(entry)) {
          waiter.detach();
          return;
        }
        // Pane stopping its server ends every call; that isn't the asker leaving (J6).
        if (!this.quitting) this.callEnded(entry);
      };
      const waiter: Waiter = {
        resolve: (result) => {
          waiter.detach();
          resolve(result);
        },
        detach: () => {
          clearTimeout(returnTimer);
          signal?.removeEventListener('abort', onAbort);
          if (entry.waiter === waiter) entry.waiter = undefined;
        },
      };
      entry.waiter = waiter;
      if (signal?.aborted) {
        onAbort();
        return;
      }
      clearTimeout(entry.graceTimer);
      entry.resumeLoop = false;
      signal?.addEventListener('abort', onAbort, { once: true });
      if (returnAfterMs !== undefined && returnAfterMs > 0) {
        // Each round has its own 15 minutes: an updated version counts from when it was posted. A
        // worker's question has no such limit, so each of its relay calls waits a full round.
        const remaining = Math.max(entry.item.revision?.at ?? entry.item.createdAt, entry.item.talk?.at(-1)?.at ?? 0) + NOTIFY_RESUME_CAP_MS - Date.now();
        // A worker's question, and one asked from a tab, outlive their calls: neither has the cap.
        const uncapped = entry.item.originKind === 'worker' || outlivesCall(entry.item);
        returnTimer = setTimeout(() => {
          if (remaining <= returnAfterMs && !uncapped) {
            // An answer in its Undo hold reaches this call when the hold ends.
            if (entry.item.state === 'sent') {
              waiter.pastCap = true;
              return;
            }
            this.expire(entry.item.id, unavailable('Nobody answered within 15 minutes.'));
            return;
          }
          entry.resumeLoop = true;
          waiter.resolve(waitingResult(entry.item));
          this.armGrace(entry);
        }, uncapped ? returnAfterMs : Math.min(returnAfterMs, Math.max(remaining, 0)));
      }
    });
    if (entry.waiter) this.handUnread(entry);
    return result;
  }

  /**
   * A call that starts to wait gets a reply or words nobody has read at once: its tab stays busy for as
   * long as it waits. A line being typed is left alone, and so is one on its way to a worker's own tab,
   * whose call is its orchestrator's relay.
   */
  private handUnread(entry: Entry): void {
    const { item } = entry;
    if (item.state !== 'waiting') return;
    const typing = new Set([...this.messagesTyping].map(message => message.reply ?? message.words));
    const free = (id: string, reader?: NotifyReplyReader) => !typing.has(id) && !(item.originKind === 'worker' && reader?.panelId !== undefined && reader.panelId === item.source.panelId);
    const { reply } = item;
    // After an update, a reply still queued is about the version before: its line goes out and answers nothing.
    if (reply && isUnread(reply) && item.readyAgain === undefined && free(reply.id, reply.reader)) {
      this.tabMessages = this.tabMessages.filter(message => message.reply !== reply.id);
      this.routeReply(entry);
      return;
    }
    const said = openWords(item).find(words => words.state !== 'delivered' && free(words.id, words.reader));
    if (!said) return;
    this.tabMessages = this.tabMessages.filter(message => message.words !== said.id);
    this.sendWords(entry, said);
  }

  /** A client on the resume loop has this long to call again before it counts as gone. */
  private armGrace(entry: Entry): void {
    clearTimeout(entry.graceTimer);
    entry.graceTimer = setTimeout(() => this.callEnded(entry), NOTIFY_RESUME_GRACE_MS);
  }

  private answer(id: string, given: NotifyAnswer, device?: string): void | Promise<void> {
    const entry = this.entries.get(id);
    if (!entry || entry.item.state !== 'waiting') return;
    const answer = withButtonLabels(entry.item, oneReply(entry.item, given));
    if (entry.item.agentPrompt?.inTerminal) {
      throw new PaneError('ERR_NOTIFY_IN_TERMINAL', `${askingAgent(entry.item)} stopped waiting on Pane and is asking in its terminal now. Nothing was sent.`, 'Open the tab and answer in the terminal.');
    }
    if (entry.item.ui === 'secret') return this.answerSecret(entry, answer, device);
    if (entry.item.lease) return this.answerLease(entry, answer, device);
    if (entry.item.secretGroup) return this.answerSecretGroup(entry, answer, device);
    const typed = 'picks' in answer ? answer.text?.trim() ?? '' : '';
    if ('picks' in answer && typed && entry.item.optionsOnly) {
      throw new Error('This question takes only one of its options: pick one, or answer in its chat.');
    }
    if ('picks' in answer && typed && !entry.item.replyIsAnswer) {
      if (entry.item.agentPrompt) throw new Error('A permission prompt takes one of its options, not a typed reply.');
      this.replyTo(entry, typed, answer.picks, device);
      return;
    }
    const result = toResult(entry.item, answer);
    // Pane asks this one itself, so nobody could answer the words before the pick is acted on.
    if ('note' in result && result.note && 'answer' in result && result.answer === entry.item.profileUpdate?.accept) {
      throw new PaneError('ERR_NOTIFY_INVALID', 'No agent reads a note on a profile update, so nothing was installed.', `Clear the note, then choose ${result.answer} again.`);
    }
    const before = { ...entry.item };
    // A pick replaces an in-flight reply. Undo must not send the old words a second time.
    if (entry.item.reply?.state === 'reading') entry.item.reply = undefined;
    // A built-in question in a chat tab: the paused turn resumes with the person's words (J12).
    if ('picks' in answer && typed && entry.item.replyIsAnswer) {
      entry.item.reply = { id: randomUUID(), text: typed, at: Date.now(), state: 'sent', reader: { kind: 'asker', name: askingAgent(entry.item) }, deliveredAt: Date.now() };
      if (answer.picks.some(Boolean)) entry.item.reply.picks = [...answer.picks];
    }
    entry.item.readyAgain = undefined;
    entry.item.state = 'sent';
    entry.item.answerSummary = summarize(entry.item, result);
    entry.item.answeredOn = device;
    entry.item.answeredBy = { by: 'you' };
    entry.item.quiet = undefined;
    if (!this.claimRow(entry, before)) throw this.alreadyEnded(entry.item);
    this.queue = this.queue.filter(other => other !== id);
    this.hidden.delete(id);
    endReminder(entry);
    // The answer is kept for its asker's next resume, so the grace no longer ends the question.
    clearTimeout(entry.graceTimer);
    entry.graceTimer = undefined;
    entry.holdTimer = setTimeout(() => this.deliver(entry, result), NOTIFY_UNDO_MS);
    this.setTransient({ kind: 'sent', itemId: id }, NOTIFY_UNDO_MS);
    this.changed();
  }

  /**
   * A secret card's value goes to the secret store and nowhere else: not the result, the
   * summary, the snapshot, history or the Undo hold. The agent gets `{status:'saved'}` at
   * once, since a saved value cannot be taken back by Undo. A failed save keeps the card
   * waiting, with the reason on it, so the person can try again.
   */
  private async answerSecret(entry: Entry, answer: NotifyAnswer, device?: string): Promise<void> {
    const target = entry.item.secret;
    if (!target || !this.env.secrets) throw new Error('This card has nowhere to save a secret.');
    // A value is being saved: the card ends as saved, so a Decline now would contradict it.
    if (entry.saving) return;
    if ('approved' in answer && !answer.approved) {
      this.finishSecret(entry, { status: 'declined' }, 'Declined', device);
      return;
    }
    if (!('text' in answer) || !answer.text) throw new Error('A secret card takes the secret value, or Decline.');
    entry.saving = true;
    try {
      await this.env.secrets.save(target.project, target.name, answer.text);
    } catch (error) {
      entry.saving = false;
      if (entry.item.state !== 'waiting') return;
      entry.item.secretError = error instanceof PaneError && error.next ? `${error.message} ${error.next}` : error instanceof Error ? error.message : String(error);
      this.changed();
      throw error;
    }
    entry.saving = false;
    if (entry.item.state !== 'waiting') return;
    this.finishSecret(entry, { status: 'saved', project: target.project, name: target.name }, `Saved as ${target.project}/${target.name}`, device);
  }

  /**
   * A lease card ends at once: Decline, or Approve from a desktop that already read 1Password and
   * pushed the lease (it sends the lease with the answer). A plain Approve, from a screen too old for
   * leases or from the phone, is refused with the next step: only a computer can show 1Password's prompt.
   */
  private answerLease(entry: Entry, answer: NotifyAnswer, device?: string): void {
    const target = entry.item.lease;
    if (!target) return;
    if (!('approved' in answer)) throw new Error('A lease card takes Start lease or Decline.');
    if (!answer.approved) {
      this.finishSecret(entry, { status: 'declined' }, 'Declined', device);
      return;
    }
    if (!answer.lease) {
      throw new PaneError(
        'SECRET_LEASE_NEEDS_DESKTOP',
        'Only Pane on a computer can start a lease, because 1Password asks for approval there. Nothing was leased.',
        'Press Start lease on the card in Pane on your Mac or PC.',
      );
    }
    const { id, expiresAt, machines, refused } = answer.lease;
    // The receipt names machines the lease could not reach, so a refusal is never lost.
    const missed = refused?.length ? `; not on ${refused.join('; ')}` : '';
    this.finishSecret(
      entry,
      { status: 'leased', project: target.project, names: [...target.names], leaseId: id, expiresAt, machines: [...machines] },
      `Leased until ${new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} on ${machines.join(', ')}${missed}`,
      device,
    );
  }

  /**
   * Whether a group may use a secret. A yes is made here, before the card ends, so a change that fails leaves
   * the card waiting; like a saved value it has no Undo, and Settings takes it back.
   */
  private async answerSecretGroup(entry: Entry, answer: NotifyAnswer, device?: string): Promise<void> {
    const target = entry.item.secretGroup;
    if (!target || !this.env.secrets) throw new Error('This Pane cannot change where a secret works.');
    if (entry.saving) return;
    const result = toResult(entry.item, answer);
    const allowed = 'answer' in result && result.answer === target.allow;
    if (allowed) {
      entry.saving = true;
      try {
        await this.env.secrets.allowGroup(target.project, target.name, target.groupId);
      } finally {
        entry.saving = false;
      }
      if (entry.item.state !== 'waiting') return;
    }
    this.finishSecret(entry, result, summarize(entry.item, result), device);
  }

  private finishSecret(entry: Entry, result: NotifyResult, summary: string, device?: string): void {
    const id = entry.item.id;
    delete entry.item.secretError;
    entry.item.answerSummary = summary;
    entry.item.answeredOn = device;
    entry.item.answeredBy = { by: 'you' };
    entry.item.quiet = undefined;
    entry.item.readyAgain = undefined;
    this.queue = this.queue.filter(other => other !== id);
    this.hidden.delete(id);
    endReminder(entry);
    this.deliver(entry, result);
  }

  private deliver(entry: Entry, result: NotifyResult): void {
    entry.holdTimer = undefined;
    entry.questionEnded = undefined;
    entry.item.state = 'answered';
    entry.item.resolvedAt = Date.now();
    clearTimeout(entry.idleTimer);
    clearTimeout(entry.graceTimer);
    entry.graceTimer = undefined;
    const words = this.noteUnreadWords(entry);
    if (words && ('answer' in result || 'approved' in result)) result = { ...result, note: result.note ? `${result.note}\n${words}` : words };
    this.handOverAnswer(entry, result);
    this.trimHistory();
    this.changed();
  }

  /**
   * What the person said that no agent has read goes with their answer, as its note. A line already in
   * a tab's box, or being typed, still arrives by itself (`replyStillOwed`), so nothing is said twice.
   */
  private noteUnreadWords(entry: Entry): string {
    const { item } = entry;
    const unread = openWords(item).filter(said => said.state !== 'delivered'
      && !this.tabMessages.some(message => message.words === said.id && (message.pending === 'staged' || this.messagesTyping.has(message))));
    const words = joinedWords(unread);
    if (words) item.answerSummary = `${item.answerSummary ?? ''} — "${words}"`;
    this.setWords(entry, unread.map(said => said.id), { ended: 'answered' });
    return words;
  }

  private undo(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.item.state !== 'sent') return;
    this.reopen(entry);
    if (entry.questionEnded) this.settleEnded(entry);
    // Its call already waited its 15 minutes: with the answer taken back, nobody answered in time.
    else if (entry.waiter?.pastCap) this.expire(id, unavailable('Nobody answered within 15 minutes.'));
    this.changed();
  }

  /** Cancels an answer in its Undo hold: the question waits again, first in line. */
  private reopen(entry: Entry): void {
    const id = entry.item.id;
    clearTimeout(entry.holdTimer);
    entry.holdTimer = undefined;
    entry.item.state = 'waiting';
    entry.item.answerSummary = undefined;
    entry.item.answeredOn = undefined;
    entry.item.answeredBy = undefined;
    entry.item.dismissedAt = undefined;
    // A chat tab question's typed answer rode along as a reply "Sent to" its agent: it never left.
    if (entry.item.reply?.state === 'sent') entry.item.reply = undefined;
    this.save(entry);
    this.queue = [id, ...this.queue];
    this.skipped.delete(id);
    if (this.transient?.view.itemId === id) this.clearTransient();
    // Its asker is between resume calls: the grace the answer stopped starts over.
    if (entry.resumeLoop && !entry.waiter) this.armGrace(entry);
  }

  /**
   * Its call ended (killed, cancelled, idle, or never resumed). A card asked from a Pane tab keeps
   * waiting: the tab takes its answer, so only an answer, a close, or the tab, Pane or Session going
   * ends it. A call from outside Pane, or a permission prompt's hook, can't be told later, so it expires.
   */
  private callEnded(entry: Entry): void {
    const { item } = entry;
    if (!outlivesCall(item) && item.originKind !== 'worker') {
      if (item.reply && isUnread(item.reply)) item.reply = { ...item.reply, state: 'unread', reader: undefined };
      this.expire(item.id);
      return;
    }
    clearTimeout(entry.graceTimer);
    clearTimeout(entry.idleTimer);
    entry.graceTimer = undefined;
    entry.idleTimer = undefined;
    entry.resumeLoop = false;
    // A call still holding on (an idle Codex tab's) returns now; a dropped one is let go.
    entry.waiter?.resolve(waitingResult(item));
    if (item.state === 'waiting' && item.reply?.state === 'reading' && !item.reply.reader?.panelId) {
      this.routeReply(entry);
      this.changed();
    }
    // Words kept for that call go to another reader too.
    if (openWords(item).some(said => said.state === 'sending' && !said.reader?.panelId)) {
      this.sendUnread(entry);
      this.changed();
    }
    // Answered between resume rounds and never collected, with no line already on its way: the tab gets it (a later --resume still does).
    const lineOwed = this.tabMessages.some(message => message.itemId === item.id && message.answer);
    if (entry.pending && item.state === 'answered' && !item.delivered && !item.undelivered && !lineOwed && !this.env.askerGone?.(item)) {
      this.enqueueTabMessage(item, answerLine(item), true);
    }
  }

  /** The caller stopped waiting: the card says so, then moves to Earlier today as Expired. */
  private expire(id: string, result?: NotifyResult, announce = true): void {
    this.close(id, { state: 'expired', closed: { by: 'pane', reason: ASKER_STOPPED, at: Date.now() } }, result ?? unavailable('The question expired.'), announce);
  }

  /** Ends an open question as `outcome` and returns `result` to its caller; `announce` shows an expiry on the strip. */
  private close(id: string, outcome: { state: 'expired' | 'answered'; summary?: string; closed?: NotifyClosed }, result: NotifyResult, announce: boolean): void {
    const entry = this.entries.get(id);
    if (!entry || !isOpen(entry.item)) return;
    const wasOnStrip = this.strip()?.itemId === id;
    clearEntryTimers(entry);
    entry.item.state = outcome.state;
    entry.item.resolvedAt = Date.now();
    entry.item.answerSummary = outcome.summary;
    entry.item.quiet = undefined;
    if (outcome.closed) entry.item.closed = outcome.closed;
    // Nothing is owed an answer any more, so a Reopen starts clean.
    if (isSubmission(entry.item)) entry.item.reply = undefined;
    this.setWords(entry, unansweredWords(entry.item).map(said => said.id), { ended: 'answered' });
    this.save(entry);
    this.queue = this.queue.filter(other => other !== id);
    this.hidden.delete(id);
    entry.waiter?.resolve(result);
    if (announce && wasOnStrip) this.setTransient({ kind: 'expired', itemId: id }, NOTIFY_EXPIRED_SHOW_MS);
    else if (this.transient?.view.itemId === id) this.clearTransient();
    this.trimHistory();
    this.changed();
  }

  private hide(id: string): void {
    if (!this.queue.includes(id)) {
      if (this.transient?.view.itemId === id) {
        this.clearTransient();
        this.changed();
      }
      return;
    }
    this.hidden.add(id);
    const entry = this.entries.get(id);
    if (entry) {
      endReminder(entry);
      entry.item.dismissedAt = Date.now();
      this.save(entry);
    }
    this.changed();
  }

  private remind(id: string, after: NotifyRemindAfter): void {
    const entry = this.entries.get(id);
    if (!entry || !this.queue.includes(id)) return;
    this.hidden.add(id);
    endReminder(entry);
    entry.remindOnPaneFocus = after === 'pane';
    if (after !== 'pane') {
      entry.item.snoozedUntil = Date.now() + REMIND_AFTER_MS[after];
      entry.remindTimer = setTimeout(() => {
        entry.item.snoozedUntil = undefined;
        this.hidden.delete(id);
        this.unannounced.add(id);
        this.changed();
      }, REMIND_AFTER_MS[after]);
    }
    this.changed();
  }

  private skip(id: string): void {
    if (!this.queue.includes(id)) return;
    this.queue = [...this.queue.filter(other => other !== id), id];
    this.skipped.add(id);
    this.changed();
  }

  private showInfo(id: string): void {
    const hideAfterMs = this.env.settings().updatesHideAfterSeconds * 1000;
    this.setTransient({ kind: 'info', itemId: id, hideAt: Date.now() + hideAfterMs }, hideAfterMs);
  }

  private hoverInfo(id: string, hovering: boolean): void {
    const view = this.transient?.view;
    if ((view?.kind !== 'info' && view?.kind !== 'updated') || view.itemId !== id) return;
    const hideAfterMs = this.env.settings().updatesHideAfterSeconds * 1000;
    if (hovering) this.setTransient({ kind: view.kind, itemId: id, hideAt: null });
    else if (view.kind === 'info') this.showInfo(id);
    else this.setTransient({ kind: 'updated', itemId: id, hideAt: Date.now() + hideAfterMs }, hideAfterMs);
    this.changed();
  }

  private pause(minutes: number): void {
    clearTimeout(this.pauseTimer);
    this.pausedUntil = Date.now() + minutes * 60_000;
    this.pauseTimer = setTimeout(() => this.unpause(), minutes * 60_000);
    this.changed();
  }

  private unpause(): void {
    clearTimeout(this.pauseTimer);
    this.pausedUntil = null;
    this.changed();
  }

  private isPaused(): boolean {
    return this.pausedUntil !== null && this.pausedUntil > Date.now();
  }

  private setTransient(view: NotifyStripView, ms?: number): void {
    clearTimeout(this.transient?.timer);
    const timer = ms === undefined ? undefined : setTimeout(() => {
      if (this.transient?.view !== view) return;
      this.transient = null;
      this.changed();
    }, ms);
    this.transient = { view, timer };
  }

  private clearTransient(): void {
    clearTimeout(this.transient?.timer);
    this.transient = null;
  }

  /** What the strip shows: a confirmation, expiry or update first, else the newest visible question (T-88). */
  private strip(): NotifyStripView | null {
    if (this.transient) return this.transient.view;
    const hidden = this.allHidden();
    const id = this.allQueued().find(other => !hidden.has(other));
    return id ? { kind: 'question', itemId: id } : null;
  }

  /** Files the item under its Pane's Session, unless the asker already named one, with the profile its tab runs. */
  private withSession(source: NotifySource): NotifySource {
    if (!source.paneId) return source;
    const project = source.project ?? this.env.projectOf?.(source.paneId);
    const session = source.session ?? this.env.sessionOf?.(source.paneId, source.panelId);
    const profile = source.profile ?? (source.panelId && this.env.profileOf?.(source.panelId));
    return { ...source, ...(session && { session }), ...(project && { project }), ...(profile && { profile }) };
  }

  /** The item as every screen gets it, with what its agent is doing. */
  private shown(id: string): NotifyItem | undefined {
    const entry = this.entries.get(id);
    return entry ? this.shownEntry(entry) : this.find(id);
  }

  private shownEntry(entry: Entry): NotifyItem {
    return this.withStuckLine(withTalkState(entry));
  }

  /** This machine's item, or another machine's this screen follows (keyed `<machineId>:<id>`). */
  find(id: string): NotifyItem | undefined {
    const local = this.entries.get(id)?.item;
    if (local) return local;
    for (const remote of this.remotes.values()) {
      const item = remote.items.get(id);
      if (item) return item;
    }
    return undefined;
  }

  /**
   * Puts a card in the queue where the shared comparator lists it (T-88): ahead of the first card
   * it sorts before, so cards of the same millisecond agree with every list. Cards skipped to the
   * back stay behind it.
   */
  private enqueue(item: NotifyItem): void {
    this.skipped.delete(item.id);
    const at = this.queue.findIndex(other => {
      const queued = this.find(other);
      return queued === undefined || this.skipped.has(other) || newestFirst(item, queued) < 0;
    });
    if (at === -1) this.queue.push(item.id);
    else this.queue.splice(at, 0, item.id);
  }

  /** These ids, newest first by `approvalListedAt` (T-88). */
  private byNewest(ids: readonly string[]): string[] {
    const items = ids.flatMap(id => this.find(id) ?? []);
    return items.sort(newestFirst).map(item => item.id);
  }

  /** Every machine's waiting questions, newest first (T-88); each machine keeps its own order (skip moves one back). */
  private allQueued(): string[] {
    const queues = [this.localQueue(), ...[...this.remotes.values()].map(remote => remote.queue.filter(id => !this.sendingHere.has(id)))].filter(queue => queue.length > 0);
    if (queues.length <= 1) return [...queues[0] ?? []];
    const heads = queues.map(() => 0);
    const merged: string[] = [];
    for (;;) {
      let pick = -1;
      let pickHead: NotifyItem | undefined;
      queues.forEach((queue, index) => {
        if (heads[index] >= queue.length) return;
        const head = this.find(queue[heads[index]]);
        // The shared comparator, so a tie goes the way the Approvals list shows it; unknown last.
        if (pick === -1 || (head && (!pickHead || newestFirst(head, pickHead) < 0))) { pick = index; pickHead = head; }
      });
      if (pick === -1) return merged;
      merged.push(queues[pick][heads[pick]++]);
    }
  }

  /** What the round and the strip's "1 of N" walk: every machine's waiting items, less stale and quiet ones, as the counts are. */
  private roundQueue(): string[] {
    return this.allQueued().filter((id) => {
      const item = this.shown(id);
      return item !== undefined && item.staleSince === undefined && !item.quiet && approvalHolder(item) !== 'agent';
    });
  }

  private allHidden(): Set<string> {
    if (this.remotes.size === 0) return this.localHidden();
    return new Set([...this.localHidden(), ...[...this.remotes.values()].flatMap(remote => [...remote.hidden]), ...this.remindedHere]);
  }

  /** The device on a receipt, as this screen's picker names it: this computer's is no label at all. */
  private deviceLabel(device: string | undefined): string | undefined {
    if (!device || device === this.machine()) return undefined;
    for (const remote of this.remotes.values()) if (remote.hostName === device) return remote.machine;
    return device;
  }

  private machine(): string {
    return this.env.machine ?? 'this computer';
  }

  private canShowStrip(): boolean {
    const settings = this.env.settings();
    if (!settings.enabled || this.isPaused() || this.roundOpen || !this.alertsHere()) return false;
    return this.paneFocused;
  }

  private stripSurface(strip: NotifyStripView | null): NotifySnapshot['stripSurface'] {
    return strip && this.canShowStrip() ? 'pane' : null;
  }

  private trimHistory(): void {
    const done = [...this.entries.values()].filter(entry => !isOpen(entry.item));
    for (const entry of done.slice(0, Math.max(0, done.length - HISTORY_LIMIT))) this.entries.delete(entry.item.id);
  }

  /** The Answered list and For your information hold the last 24 hours; the store keeps the record. */
  private pruneOld(): boolean {
    const since = Date.now() - HISTORY_MS;
    let pruned = false;
    for (const entry of [...this.entries.values()]) {
      const at = entry.item.resolvedAt ?? entry.item.createdAt;
      if (!isOpen(entry.item) && at < since && this.transient?.view.itemId !== entry.item.id) {
        this.entries.delete(entry.item.id);
        pruned = true;
      }
    }
    return pruned;
  }

  private changed(): void {
    this.revision += 1;
    this.emit('change');
  }
}

/** The item with what only this machine can say about its talk now. */
function withTalkState({ item, talkStatus }: Entry): NotifyItem {
  if (!canTakeComments(item)) return item;
  return { ...item, takesComments: true, ...(talkStatus && openWords(item).length > 0 && { talkStatus }) };
}

/** The person's typed words no reader has got yet. */
function isUnread(reply: NotifyReply): boolean {
  return reply.state === 'unread' || (reply.state === 'reading' && reply.deliveredAt === undefined);
}

/** Whether a reply or pick nobody has read ties the card to the version the person saw. */
function holdsVersion(item: NotifyItem): boolean {
  return (item.reply !== undefined && isUnread(item.reply)) || openWords(item).some(said => said.state !== 'delivered' && said.picks?.some(Boolean));
}

/** Delivered, or typed on another machine with the confirmation lost (`wordsUnconfirmed`). */
function mayHaveArrived(said: NotifyTalkEntry): boolean {
  return said.state === 'delivered' || said.ended === 'silent';
}

/** An item's receipts naming devices as this screen's picker does. */
function withDeviceLabels(item: NotifyItem, label: (device: string | undefined) => string | undefined): NotifyItem {
  const labelled = { ...item, answeredOn: label(item.answeredOn) };
  if (item.reopened) labelled.reopened = { ...item.reopened, device: label(item.reopened.device) };
  return labelled;
}

/** A machine's items under its current name, after a rename. */
function withMachine(items: Map<string, NotifyItem>, machine: string): Map<string, NotifyItem> {
  return new Map([...items].map(([key, item]) => [key, item.machine === machine ? item : { ...item, machine }]));
}

/**
 * A card asked from a Pane tab outlives the call waiting on it: the answer can still be typed into
 * that tab. A permission prompt belongs to its hook, which has its own way to end.
 */
function outlivesCall(item: NotifyItem): boolean {
  return item.source.panelId !== undefined && !item.agentPrompt;
}

/** A call that returns before the answer: `--resume` keeps waiting; a tab's card can also be left to its tab. */
function waitingResult(item: NotifyItem): NotifyResult {
  const resume = `Call \`runpane notify --resume ${item.id}\` now to keep waiting for the answer`;
  return {
    waiting: true,
    id: item.id,
    next: outlivesCall(item) ? `${resume}, or stop waiting: the card stays open, and its answer is typed into this tab as an answer: line.` : `${resume}.`,
  };
}

/**
 * New links for a card that names the tab the person must act in (a worker's --act-in): that tab
 * stays the card's main action unless the new links name one of their own.
 */
function keepingMainTab(stored: NotifyQuestion['links'], next: NonNullable<NotifyQuestion['links']>): NonNullable<NotifyQuestion['links']> {
  const main = mainTabLink(stored);
  if (!main || mainTabLink(next)) return next;
  return [main, ...next.filter(link => !('panel' in link) || link.panel !== main.panel)].slice(0, NOTIFY_LINKS_MAX);
}

function isOpen(item: NotifyItem): boolean {
  return item.state === 'waiting' || item.state === 'sent';
}

function clearEntryTimers(entry: Entry): void {
  clearTimeout(entry.holdTimer);
  clearTimeout(entry.graceTimer);
  clearTimeout(entry.idleTimer);
  clearTimeout(entry.ringTimer);
  endReminder(entry);
}

/** Cancels a snooze or reminder; the question stays where it is. */
function endReminder(entry: Entry): void {
  clearTimeout(entry.remindTimer);
  entry.remindOnPaneFocus = false;
  entry.item.snoozedUntil = undefined;
}

/** A question that was closed: asking it somewhere else is the one thing not to do. */
function closedResult(reason: string): NotifyResult {
  return { unavailable: reason, next: "Carry on without it. Ask again only if something has changed." };
}

/** What a call gets while its own tab closes: the answer goes to the tab, so asking again would only repeat the question. */
function closingResult(): NotifyResult {
  return { unavailable: "This tab is closing, so this call can't take an answer.", next: "Stop here and don't ask again: if the tab stays open, Pane types the answer into it." };
}

function unavailable(reason: string): NotifyResult {
  return { unavailable: reason, next: ASK_IN_TERMINAL };
}

/** Who asked, as a person reads it: "the Doozy orchestrator", or the asking Pane's name. */
function askerName(item: NotifyItem): string {
  return item.source.session?.orchestrator ? `the ${item.source.session.name} orchestrator` : item.source.name;
}

/** How an approval is named in an error: its Q-n, else its title. */
function refOf(item: NotifyItem): string {
  return leadingQn(item.title) ?? `"${item.title}"`;
}

/** What a reply recorded as the answer reads as: its picks, then the person's words. */
function replySummary(reply: NotifyReply): string {
  return reply.picks?.length ? `${picksText(reply.picks)} — "${reply.text}"` : reply.text;
}

/** What a reader with an open call does if the reply was a question: it names the reply's id, which only this call was given. */
function replyNext(item: NotifyItem, replyId: string): string {
  return `The person replied, and Pane recorded the reply as the answer to ${refOf(item)}. If it asks about it instead, find out, then \`runpane notify --update ${replyId} --asked "<their question>" --what-changed "<one line per change>"\`, which reopens it. Use this reply id, not the Q-n: it is what lets this call continue.`;
}

/**
 * The card `wanted` names among those the caller reads: by id or continuation exactly; by Q-n, one
 * asker's card about one Session (`pickOwn`). Cards from two askers or about two Sessions share a
 * Q-n when a reader reads or asks about several Sessions: the one whose reply came to
 * the caller wins, and if that leaves two, Pane refuses with their ids rather than guess.
 */
function pickNamed(own: Entry[], caller: NotifyReaderCaller, wanted: string, what: 'took' | 'update'): Entry {
  const exact = own.find(entry => entry.item.id === wanted || (entry.continuation !== undefined && entry.continuation === wanted));
  if (exact) return exact;
  if (askerCount(own) <= 1) return pickOwn(own);
  const toCaller = caller.panelId ? own.filter(entry => readerOf(entry.item)?.panelId === caller.panelId) : [];
  if (toCaller.length > 0 && askerCount(toCaller) <= 1) return pickOwn(toCaller);
  const left = toCaller.length > 0 ? toCaller : own;
  const named = left.map(entry => `${entry.item.id} (${entry.item.connected?.name ?? entry.item.source.session?.name ?? entry.item.source.name})`).join(', ');
  throw new PaneError(
    'ERR_NOTIFY_AMBIGUOUS',
    `${wanted} names ${left.length} approvals this tab reads, from different askers or Sessions: ${named}. Nothing was changed.`,
    `Run --${what} again with the id of the one you mean, for example \`runpane notify --${what} ${left[0].item.id} …\`.`,
  );
}

/**
 * How many askers, each in one Session (or Pane), these cards have: one asker's cards about one
 * Session share a Q-n only when it asked again. A card's `connected` Session counts as well as its tab.
 */
function askerCount(entries: readonly Entry[]): number {
  return new Set(entries.map(({ item }) => {
    const asker = item.source.panelId ?? item.source.paneId ?? item.id;
    const about = item.connected ? `${item.connected.kind}:${item.connected.id}` : item.source.session?.id ?? '';
    return `${asker}\u0000${about}`;
  })).size;
}

/**
 * The caller's own card for a Q-n: a waiting one (the one with a reply first), else the newest
 * answered one, since a tab that asks the same Q-n again means the card it just read.
 */
function pickOwn(own: Entry[]): Entry {
  const waiting = own.filter(entry => entry.item.state === 'waiting');
  if (waiting.length) return waiting.find(entry => entry.item.reply || openWords(entry.item).length > 0) ?? waiting[0];
  return own.reduce((newest, entry) => ((entry.item.resolvedAt ?? 0) > (newest.item.resolvedAt ?? 0) ? entry : newest));
}

/** Who reads what the person typed last: a reply, or words on a card that stays open. */
function readerOf(item: NotifyItem): NotifyReplyReader | undefined {
  return item.reply?.reader ?? unansweredWords(item).filter(said => said.reader).at(-1)?.reader;
}

/** After a restart, until its agent is read again: a card with words it hasn't answered stays with it. */
function talkBeforeRead(item: NotifyItem): NotifyItem['talkStatus'] {
  const said = openWords(item).at(-1);
  return said && { kind: said.state === 'delivered' ? 'received' : 'sending' };
}

/** The tab whose agent holds the card's words, also when they went back to its open call. */
function wordsPanel(item: NotifyItem): string | undefined {
  const reader = openWords(item).at(-1)?.reader;
  return reader?.panelId ?? (reader?.kind === 'orchestrator' ? item.relayedBy?.panelId : item.source.panelId);
}

/**
 * S-4: a phone alert's button answers with its own text, which may be the choice's short word
 * (shared/approvalCompact.ts); it answers for that choice, recorded and sent by its full label.
 */
function withButtonLabels<A extends NotifyAnswer>(item: NotifyItem, answer: A): A {
  if (item.ui !== 'options' || !item.choices?.length) return answer;
  if ('choice' in answer) {
    const label = choiceForButton(item, answer.choice);
    return label && label !== answer.choice ? { ...answer, choice: label } : answer;
  }
  if ('picks' in answer && answer.picks.length === 1 && answer.picks[0]) {
    const label = choiceForButton(item, answer.picks[0]);
    return label && label !== answer.picks[0] ? { ...answer, picks: [label] } : answer;
  }
  return answer;
}

/**
 * Typed words for each question, from a phone before D-653: one reply that names each question, as
 * every screen now sends. Accepted for one release; picks alone stay an answer.
 */
function oneReply(item: NotifyItem, given: NotifyAnswer): Exclude<NotifyAnswer, { answers: unknown }> {
  if (!('answers' in given)) return given;
  const questions = item.questions ?? [];
  if (given.answers.length !== questions.length) throw new Error(`That answers ${given.answers.length} questions, but the approval asks ${questions.length}.`);
  const picks = given.answers.map(one => one.pick ?? '');
  const text = given.answers.flatMap(({ pick, words }, at) => {
    const typed = words?.trim();
    return typed ? [`${questions[at].title} → ${pick ? `${pick}: ` : ''}${typed}`] : [];
  }).join('\n');
  return text ? { picks, text } : { picks };
}

function toResult(item: NotifyItem, given: NotifyAnswer): NotifyResult {
  const answer = withButtonLabels(item, oneReply(item, given));
  if ('picks' in answer) {
    const text = answer.text?.trim();
    // A built-in question's typed reply is the answer itself (J12); typed beside a pick, it is the pick's note.
    if (text && item.replyIsAnswer) {
      const [pick] = answer.picks;
      return pick ? { answer: pick, note: text } : { answer: text };
    }
    if (item.ui === 'approve' && answer.picks.length === 1 && (answer.picks[0] === 'Approve' || answer.picks[0] === 'Deny')) return { approved: answer.picks[0] === 'Approve' };
    const questions = item.questions ?? (item.choices ? [{ title: item.title, choices: item.choices }] : []);
    if (questions.length > 0 && answer.picks.length === questions.length && answer.picks.every((pick, index) => questions[index].choices.some(choice => choice.label === pick))) {
      return questions.length > 1 ? { answer: answer.picks.join(' · '), answers: answer.picks } : { answer: answer.picks[0] };
    }
    // Several questions, some left unpicked: the asker reads each of those as not answered, and can ask again.
    const picks = questions.map((_, index) => answer.picks[index] ?? '');
    const fits = (pick: string, index: number) => !pick || questions[index].choices.some(choice => choice.label === pick);
    if (questions.length > 1 && answer.picks.length <= questions.length && picks.some(Boolean) && picks.every(fits)) {
      const answers = picks.map(pick => pick || NOT_ANSWERED);
      return { answer: answers.join(' · '), answers };
    }
    throw new Error(questions.length > 1 ? `Pick one of its options on at least one of the ${questions.length} questions, or type a reply.` : `That answer doesn't fit this ${item.ui} question.`);
  }
  const note = 'note' in answer && answer.note?.trim() ? answer.note.trim() : undefined;
  if (item.ui === 'approve' && 'approved' in answer) return note ? { approved: answer.approved, note } : { approved: answer.approved };
  if (item.ui === 'options' && 'choice' in answer && item.choices?.some(choice => choice.label === answer.choice)) {
    return note ? { answer: answer.choice, note } : { answer: answer.choice };
  }
  if ((item.ui === 'ask' || item.ui === 'options') && 'text' in answer && answer.text?.trim()) {
    // A spoken or typed reply to an options question names a choice, or answers in its own words.
    const text = answer.text.trim();
    const choice = item.choices?.find(candidate => spokenForm(candidate.label) === spokenForm(text));
    const word = choice ? undefined : compactText(item).words.findIndex(candidate => spokenForm(candidate.text) === spokenForm(text));
    const named = choice?.label ?? (word !== undefined && word >= 0 ? item.choices?.[word]?.label : undefined);
    return { answer: named ?? text };
  }
  throw new Error(`That answer doesn't fit this ${item.ui} question.`);
}

/** Dictation capitalizes and ends with a period: "Keep redis." names "Keep Redis". */
function spokenForm(text: string): string {
  return text.trim().replace(/[.!?]+$/, '').toLowerCase();
}

/** What was sent, in a few words; a note goes with it, never dropped. */
function summarize(item: NotifyItem, result: NotifyResult): string {
  const note = 'note' in result && result.note ? ` — "${result.note}"` : '';
  if ('approved' in result) return `${result.approved ? 'Approved' : 'Denied'}${note}`;
  if ('answer' in result) return `${result.answer}${note}`;
  return item.title;
}

/** The host's side of a lease card: its references, length and storage, and a title the agent can't word. */
function leaseCard(
  lease: NotifyLeaseTarget,
  leases: NonNullable<NotifyQueueEnvironment['leases']>,
  machine: string,
): Pick<NotifyItem, 'lease' | 'title'> {
  const names = [...new Set(lease.names)];
  const described = leases.describe(lease.project, names);
  const what = names.length === 1 ? `${lease.project}/${names[0]}` : `${names.length} ${lease.project} secrets`;
  const card: NotifyLeaseTarget = { project: lease.project, names, references: described.references, machine, memoryOnly: described.memoryOnly };
  if (lease.renews) card.renews = lease.renews;
  const lengthMs = described.lengthMs;
  if (lengthMs === null) return { title: lease.renews ? `Extend the lease on ${what}?` : `Lease ${what}?`, lease: card };
  card.lengthMs = lengthMs;
  const length = leaseLengthText(lengthMs);
  return { title: lease.renews ? `Extend the lease on ${what} for ${length}?` : `Lease ${what} for ${length}?`, lease: card };
}

/** "24 hours", "3 days", "30 minutes". */
function leaseLengthText(lengthMs: number): string {
  const hours = lengthMs / 3_600_000;
  if (hours >= 48 && Number.isInteger(hours / 24)) return `${hours / 24} days`;
  return hours >= 1 ? `${Math.round(hours * 10) / 10} hours` : `${Math.round(lengthMs / 60_000)} minutes`;
}

