import type { CompactText } from '../approvalCompact';
import type { MachineHealthCard } from './machineHealth';
/**
 * Pane Notify: agents call the `notify` MCP tool (or `runpane notify`) and Pane shows the
 * question wherever the person is, then returns the answer as the tool result.
 *
 * Each machine keeps its approvals in one table of its sessions.db (ApprovalStore), and the queue
 * (main/src/services/notify/notifyQueue.ts) works from it and pushes a {@link NotifySnapshot} to
 * every surface: the main window, the floating strip and the round. Surfaces send commands back;
 * the first answer wins and every surface clears together. An item exists only while someone can
 * act on it and someone can take the answer (D-147): it outlives a call, but not its asker.
 */

export type NotifyUi = 'options' | 'approve' | 'ask' | 'secret' | 'info';

/**
 * secret only: where the typed value is saved. The host writes it to its Pane secret
 * store when the card is answered and replaces it with `{status:'saved'}`; the value
 * never reaches the agent, the snapshot, history or any other surface.
 */
export interface NotifySecretTarget {
  project: string;
  name: string;
  /** Set by the host: a secret with this address already exists, so saving replaces it. */
  replaces?: boolean;
}

/**
 * A lease card (ui `approve` with this set): an agent asks to lease 1Password references.
 * Only a desktop starts the lease, since only it can show 1Password's prompt: it reads 1Password,
 * pushes the lease, then answers `{ approved: true, lease }`. An older screen shows a plain
 * approve card, and the host refuses its Approve with the next step.
 */
export interface NotifyLeaseTarget {
  project: string;
  names: string[];
  /** Set by the host: each name's 1Password reference, as its synced index has it. */
  references?: Record<string, string>;
  /** Set by the host: lease length in ms for the project. */
  lengthMs?: number;
  /** Set by the host: its own machine name, where the asking agent runs. */
  machine?: string;
  /** Set by the host: it can't encrypt at rest, so its copy is held in memory only. */
  memoryOnly?: boolean;
  /** A renewal: the lease being extended. */
  renews?: string;
}

/** The lease a desktop started for a lease card, sent with its Approve. */
export interface NotifyLeaseGranted {
  id: string;
  expiresAt: string;
  machines: string[];
  /** Machines it could not reach, each as "<machine>: <why>"; a renewal reaches them when they reconnect. */
  refused?: string[];
}

export interface NotifyChoice {
  label: string;
  detail?: string;
  recommended?: boolean;
  /**
   * The choice's button word on small surfaces (a phone alert, the Watch), up to 12 characters.
   * Absent: Pane cuts one down from the label (shared/approvalCompact.ts). Older machines ignore it.
   */
  short?: string;
  /**
   * Deprecated, still accepted: picking it moves to the reply box and holds Send until the box has
   * words, which come back as the reply's text beside the pick. Alerts and the Watch leave its
   * button out. Agents now say in `detail` that a choice needs words instead.
   */
  needsText?: boolean;
  /**
   * A picture of this choice: an image file on the asking machine, shown with it and opened full screen.
   * Older machines and phones ignore it.
   */
  image?: string;
  /**
   * `--update` only: the label this choice had in the version before, when it was reworded. A
   * choice whose label is unchanged but whose detail changed is reworded too; Pane marks both.
   */
  was?: string;
}

/** One question of an options approval that asks several at once (Q-20's "Question 1 of 2"). */
/** A heading and its plain text, shown in full on the Explainer Pane writes. */
export interface NotifySummarySection {
  heading: string;
  text: string;
}

export interface NotifySubQuestion {
  title: string;
  choices: NotifyChoice[];
  /** Why this question matters, shown under it. Older machines ignore it. */
  why?: string;
}

/** An options approval asks 2 to this many questions at once; each takes one pick. */
export const NOTIFY_QUESTIONS_MAX = 4;

export interface NotifyAction {
  label: string;
  url: string;
}

/**
 * A related link on a card (Approvals): a file on the asking machine, or an http(s) URL. A file
 * opens as a tab of the item's Pane; a URL opens as a browser tab there. Older agents send none.
 */
export type NotifyLink = ({ label: string; path: string; machine?: string } & NotifyLinkAdded) | ({ label: string; url: string } & NotifyLinkAdded) | { label: string; approval: string } | NotifyTabLink;

/**
 * Who added a link and when, saved by Pane when that isn't the asker: an orchestrator that relayed the card, say.
 * `addedAt` alone is the asker's own link on a card Autopilot rewrote, which has a later date of its own.
 * A path's `machine` is the one that holds the file, saved when that isn't the one that holds the card (a worker on
 * another machine linked it): the same path on the card's machine is another file. Absent on older cards.
 */
interface NotifyLinkAdded {
  addedBy?: string;
  /** Epoch ms. */
  addedAt?: number;
}

/**
 * A link to a tab of a Pane on the asking machine (#1975): the browser tab the person signs in on,
 * a terminal, any tool tab. It opens that tab, live, beside the card.
 */
export interface NotifyTabLink {
  label: string;
  /** The tab's panel id. */
  panel: string;
  /** The Pane the tab is in. */
  pane: string;
  /**
   * The same tab as a `pane://open` link. A Pane or phone from before tab links reads only this
   * field, as a page it refuses to load, so the card still shows there; this build never opens it.
   */
  url: string;
  /** The tab the person must act in (`runpane report --act-in`): the card's main action, not only a reference. */
  main?: boolean;
}

/** Whether a link names a Pane tab. Checked before `'url' in link`: a tab link carries a url too. */
export function isTabLink(link: NotifyLink): link is NotifyTabLink {
  return 'panel' in link;
}

/** The tab link for a tab, as cards store it. */
export function tabLink(label: string, pane: string, panel: string, main = false): NotifyTabLink {
  const link: NotifyTabLink = { label, panel, pane, url: `pane://open?${new URLSearchParams({ pane, panel })}` };
  if (main) link.main = true;
  return link;
}

/** The tab the person must act in, when the card names one. */
export function mainTabLink(links: readonly NotifyLink[] | undefined): NotifyTabLink | undefined {
  return links?.find((link): link is NotifyTabLink => isTabLink(link) && link.main === true);
}

/** The to-do a card is about: its number on the asking machine, and its title for the label. */
export interface NotifyTodoLink {
  number: number;
  title: string;
  /** Pane's own card about the to-do: its review, the supervisor's stuck card, or a snooze's reminder (round 9). */
  kind?: 'review' | 'stuck' | 'question' | 'reminder';
  /**
   * T-51: the install id (`AppConfig.machineId`) of the machine whose to-do this is. Only for checks between
   * machines; on screen a link is matched with the card's `machineId`. Absent from older machines.
   */
  installId?: string;
  /**
   * A review card's attachments left off its References (T-154), shown as "+N more", which opens
   * the to-do's page. Absent or 0: every attachment is a reference.
   */
  moreAttachments?: number;
}

/** A card To-dos raised itself (a review, a stuck card, a requester question, a reminder), not a worker's linked question. */
export function isTodosOwnCard(item: { todo?: NotifyTodoLink }): boolean {
  return item.todo?.kind !== undefined;
}

/** Up to this many links per card; a label takes up to NOTIFY_LINK_LABEL_MAX characters. */
export const NOTIFY_LINKS_MAX = 6;
export const NOTIFY_LINK_LABEL_MAX = 80;

/**
 * The small text an agent writes once per card (D-28): what phones, widgets, the Watch and the Live
 * Activity show in place of the whole title and subtitle. Either part may be absent: Pane cuts that
 * part down from the card (shared/approvalCompact.ts). Older machines ignore it.
 */
export interface NotifyCompact {
  /** Up to 40 characters, one line: what is asked, starting with the verb. */
  headline?: string;
  /** Up to 80 characters, one line: why it matters. */
  subhead?: string;
}

/** What the agent asks for; the tool's input minus `resume`. */
export interface NotifyQuestion {
  ui: NotifyUi;
  title: string;
  context?: string;
  /** options only: 1 to 9. Absent when `questions` asks several. */
  choices?: NotifyChoice[];
  /** options only, instead of `choices`: 2 to NOTIFY_QUESTIONS_MAX questions, each picked once. */
  questions?: NotifySubQuestion[];
  /** approve only: preformatted block behind a "Show the …" disclosure. */
  detail?: string;
  /** approve only, with detail: the disclosure's label, such as "Show the SQL". Default "Show details". */
  detailLabel?: string;
  /** ask only: chips above the text field. */
  suggestions?: string[];
  /** info only: one button. */
  action?: NotifyAction;
  /** Any ui: related files and pages, shown as chips on the card. */
  links?: NotifyLink[];
  /** Any ui but info and secret: the agent's small text. Kept through an --update unless it gives new text. */
  compact?: NotifyCompact;
  /** secret only: the Pane secret the answer is saved as. The card's title and context are the agent's label and reason. */
  secret?: NotifySecretTarget;
  /** secret only, set by the host: why the last save failed (never contains the value). The card stays waiting for another try. */
  secretError?: string;
  /**
   * Set by Pane on its card that asks whether a Session Group may use a secret (docs/PANE_SECRETS.md). `allow` is
   * the choice that lets it; Pane makes the change itself, and only for the computer's owner.
   */
  secretGroup?: { project: string; name: string; groupId: string; allow: string };
  /** approve only: this card asks to lease 1Password references. */
  lease?: NotifyLeaseTarget;
  /** lease only, set by the desktop that tried: why the lease could not start. The card stays waiting. */
  leaseError?: string;
  /** lease only, set by the desktop: rises with each finished Start lease attempt, so a screen can end its busy state even when the same error repeats. */
  leaseAttempt?: number;
  /** Set when the question mirrors a prompt in an agent's terminal (Claude's permission and plan prompts). */
  agentPrompt?: NotifyAgentPrompt;
  /**
   * Set by the chat tab bridge for a built-in question (AskUserQuestion): a typed reply is the
   * answer itself, since the paused turn resumes with it. It reads "Sent to <agent>", with no fix.
   */
  replyIsAnswer?: boolean;
  /**
   * Set by the host when it tidied an old paragraph card by rule (P8): the title and context
   * exactly as they were sent, for Show as sent. The card reads "Tidied by Pane".
   */
  asSent?: { title: string; context?: string };
  /**
   * Set by the host: the asker's own Explainer page (an .html passed as a worker's --summary-file,
   * or `summary` in its needs_you). Absent: Pane writes the Explainer from the card (P4).
   */
  summaryPage?: string;
  /** Set by Pane for its own machine health cards: the data their dialog shows. */
  machineHealth?: MachineHealthCard;
  /** Set by the host for a worker's card: its status file, read for "where it stands" on the Explainer. */
  statusFile?: string;
  /**
   * Set by the host (T-147): text the card's title and subtitle only sum up, such as a to-do question
   * as it was asked and why its requester couldn't settle it. Pane's own Explainer shows each in full.
   */
  summarySections?: NotifySummarySection[];
  /**
   * Set by the chat tab bridge for a built-in question that takes only its own choices: typed text
   * can't answer it and nobody could read it as a reply, so it has no reply box.
   */
  optionsOnly?: boolean;
  /**
   * Set by Pane on its card for a profile update that waits (galleryCards.ts). `accept` is the choice that
   * lets the update do more: only a Pane window can pick it, on this computer or another of the owner's.
   */
  profileUpdate?: { accept?: string };
  /**
   * To-dos (D-408): the to-do this question is about, from `--todo T-n` or set by Pane for a review,
   * a stuck card or a requester question. Approvals labels the card with it, and the to-do reads
   * Waiting on you while it waits.
   */
  todo?: NotifyTodoLink;
  /** `--hard-to-undo`: a pick sent with words is not acted on until the agent has answered them. */
  hardToUndo?: boolean;
}

/** A prompt an agent shows in its terminal, asked here too; the first answer from either place wins. */
export interface NotifyAgentPrompt {
  /** The phone list's Yes and No buttons: each is one of the question's choices. */
  yes: string;
  no: string;
  /** The agent stopped waiting on Pane (its hook timed out): only its terminal can answer now. */
  inTerminal?: boolean;
}

/** The daemon request `runpane:notify` takes from the CLI. */
export interface NotifyRequest extends Partial<NotifyQuestion> {
  /** Keep waiting on a question an earlier call returned `waiting` for. */
  resume?: string;
  /**
   * `runpane notify --took <id|Q-n> answer`: the agent acted on what the person submitted with words,
   * so the card is done. Anything else (`question`, a reply already taken as the answer) changes nothing.
   */
  took?: string;
  tookAs?: 'answer' | 'question';
  /** `runpane notify --close <id|Q-n>`: the asker withdraws a card it asked that still waits. */
  close?: string;
  /** --took: deprecated, accepted and ignored. */
  status?: string;
  /**
   * `runpane notify --update <id|Q-n> --asked … --what-changed …`: saves a new version of the
   * approval (any question field it passes replaces that field), then waits on it like a notify call.
   */
  update?: string;
  /** --update: the person's question the new version answers, as they asked it. */
  asked?: string;
  /** --update: what changed, one line per change. */
  whatChanged?: string;
  /** A Session orchestrator improves this waiting item (a worker's question) instead of posting a second card. */
  relays?: string;
  /** Return `waiting` after this long, for clients whose tool calls time out (Cursor's CLI). */
  returnAfterMs?: number;
  /** To-dos (D-408): `--todo T-n`, as typed; Pane resolves it to `todo` on the question. */
  todoRef?: string;
  caller: NotifyCaller;
}

export interface NotifyCaller {
  /** PANE_SESSION_ID of the calling terminal, when it runs inside Pane. */
  paneId?: string;
  /** PANE_PANEL_ID of the calling terminal, when it runs inside Pane. */
  panelId?: string;
  /** The caller's working directory; names the card when the caller is outside Pane. */
  cwd?: string;
  /** The MCP client's name (Claude, Codex, Cursor), when the call came through `runpane mcp`. */
  agent?: string;
}

/** Each notify result may carry the card check's warnings (a long title, no subtitle, …): the card was posted anyway. */
export type NotifyResult = NotifyResultBody & { warnings?: string[] };

/**
 * `runpane:notify:check` (`runpane notify --check`, and the CLIs' own check before a card waits):
 * the card as Pane would post it, and its warnings. Nothing is posted.
 */
export interface NotifyCheckResult {
  check: true;
  card: Omit<NotifyRequest, 'caller' | 'returnAfterMs'>;
  warnings: string[];
  /** The card's small text, each part marked as the agent's or cut down. Absent for a call that asks nothing. Older machines send none. */
  small?: CompactText;
}

export type NotifyResultBody =
  /**
   * `answers`: one per question, in order, when the approval asks several: the pick, the person's own
   * words, `<pick> — "<words>"`, or "Not answered" for one the person sent their answer without.
   * `answer` joins them with " · ", with words of their own in quotes.
   */
  | { answer: string; note?: string; answers?: string[] }
  /**
   * The person typed a reply, and Pane recorded it as the answer. The call ends; when the reply
   * asks a question instead, run `runpane notify --update <replyId>` (see `next`), which reopens
   * the approval. `replyId` is given only to this call, so it lets its agent continue with --update
   * even from outside a Pane tab (D-294).
   */
  | { reply: string; picks?: string[]; id: string; replyId: string; next: string; /** Not an answer: the card stays open. Absent from older machines. */ comment?: true }
  /** --took: the word it was given back; `next` says what it did, when it did something. */
  | { took: 'answer' | 'question'; id: string; next?: string }
  /** --close: the asker withdrew its own card; nothing was sent. */
  | { closed: true; id: string }
  | { approved: boolean; note?: string }
  | { delivered: 'screen' | 'inbox' }
  /** secret: the value was saved as `project/name`; it is never returned. */
  | { status: 'saved'; project: string; name: string }
  | { status: 'declined' }
  /** lease: the person approved and the desktop leased the secrets; never a value. */
  | { status: 'leased'; project: string; names: string[]; leaseId: string; expiresAt: string; machines: string[] }
  | { waiting: true; id: string; next: string }
  | { unavailable: string; next: string };

export type NotifyPosition = 'bottom-center' | 'top-right' | 'bottom-right';

export interface NotifySettings {
  enabled: boolean;
  position: NotifyPosition;
  /** An Electron accelerator, such as `Control+Shift+Space`. */
  shortcut: string;
  updatesHideAfterSeconds: number;
  sound: boolean;
  /** Whether pop-up cards open with details shown. Showing or hiding details on a card sets it. */
  showDetails: boolean;
  /** "Show cards on": the one machine where cards pop up and chime, synced to every machine; null: whichever computer is in use. */
  cardsOn: NotifyCardsOn | null;
}

/** A machine that "Show cards on" picks: its install id (`AppConfig.machineId`), and its name for display. */
export interface NotifyCardsOn {
  id: string;
  name: string;
}

export const DEFAULT_NOTIFY_SETTINGS: NotifySettings = {
  enabled: true,
  position: 'bottom-center',
  shortcut: 'Control+Shift+Space',
  updatesHideAfterSeconds: 6,
  sound: true,
  showDetails: false,
  cardsOn: null,
};

export const NOTIFY_UPDATES_HIDE_AFTER_CHOICES = [4, 6, 10, 20] as const;

/**
 * waiting: the agent's call is open and nobody has answered.
 * sent: answered, held for Undo before the agent gets it.
 * answered / expired: done; listed under Earlier today.
 * info: an update; listed under For your information.
 */
export type NotifyItemState = 'waiting' | 'sent' | 'answered' | 'expired' | 'info';

/** Who answered or closed an item, on every device's receipt. */
export type NotifyActor = 'you' | 'autopilot' | 'orchestrator' | 'pane';

/** Where an item came from. */
export type NotifyOriginKind = 'orchestrator' | 'worker' | 'autopilot' | 'claude-prompt' | 'pane' | 'agent';

/**
 * What every item is connected to (D-168): the Session it came from. Outside a Session, it links
 * to its Pane, to Autopilot's chat, or, for a caller outside Pane and Pane itself, to the machine.
 */
export type NotifyConnected =
  | { kind: 'session'; id: string; name: string; paneId: string }
  | { kind: 'pane'; id: string; name: string }
  | { kind: 'autopilot'; id: 'autopilot'; name: 'Autopilot' }
  | { kind: 'machine'; id: string; name: string };

/** Who answered, and why when it wasn't the person. */
export interface NotifyAnswerReceipt {
  by: NotifyActor;
  /** Autopilot's reason: a D-n, a document or the person's words. */
  because?: string;
}

/** Why an item closed without an answer: "Session archived", "the asking tab was closed". */
export interface NotifyClosed {
  by: NotifyActor;
  reason: string;
  /** Epoch ms. */
  at: number;
}

/** How an answer reached its asker: its open call, or typed into its tab. */
export interface NotifyDelivered {
  via: 'call' | 'tab';
  /** Epoch ms. */
  at: number;
}

/** Who reopened a closed item, from where, and which close that reversed. */
export interface NotifyReopened {
  by: NotifyActor;
  /** The device that reopened it, when another screen did. */
  device?: string;
  /** Epoch ms. */
  at: number;
  closedBy: NotifyActor;
  closedReason: string;
}

/** The person's Override of an answer, sent to the asker as a correction. */
export interface NotifyCorrection {
  summary: string;
  by: NotifyActor;
  /** Epoch ms. */
  at: number;
}
export interface NotifySource {
  /** The saved machine of a remote worker when it asked, retained across detach and restart. */
  remoteMember?: { machineId: string; sessionId: string };
  /** The Pane the call came from, when it was linked to one. */
  paneId?: string;
  panelId?: string;
  /** The Pane's name, or the caller's folder name outside Pane. */
  name: string;
  /** Claude, Codex, Cursor, or the client's own name. */
  agent: string;
  /** The named Agent Farm profile the asking tab runs (`plugin/profile[:variant]`), as its chat shows it. Absent for an agent on its own, with Profiles off, or from an older machine. */
  profile?: string;
  /** The Session the asking Pane works in, resolved by the host when the item is made. Absent: "Not in a Session". */
  session?: NotifySession;
  /** The asking Pane's project, for Approvals' By project sort (D-176). Absent outside a project or from an older machine. */
  project?: string;
  /** Autopilot asked (its own approval, D-60): Approvals files it under "Autopilot", shown violet. */
  autopilot?: boolean;
}

/** The Session an item belongs to (Approvals groups by it). */
export interface NotifySession {
  id: string;
  name: string;
  /** The Session's own workspace Pane, which holds its orchestrator tabs. */
  paneId: string;
  /** The asking tab is one of the Session's orchestrator tabs (not a worker Pane's). */
  orchestrator?: boolean;
}

/**
 * A read-only mirror of a worker's question, sent only by an older machine: this build makes the
 * question itself an answerable item.
 */
export interface NotifyRelay {
  /** The Session inbox item it mirrors. */
  inboxItemId: string;
  /** The worker Pane's name. */
  worker: string;
  question: string;
}

export interface NotifyItem extends NotifyQuestion {
  id: string;
  source: NotifySource;
  state: NotifyItemState;
  /** Epoch ms. */
  createdAt: number;
  /** Epoch ms when it was answered or expired. */
  resolvedAt?: number;
  /** What was sent, in a few words: the choice, Approved, Denied, or the typed answer. */
  answerSummary?: string;
  /** The device that answered, when another screen did; absent when this screen answered. */
  answeredOn?: string;
  /** The machine whose agent asked; set while a screen shows more than one machine's questions. */
  machine?: string;
  /** Epoch ms when a snoozed question comes back to the strip. */
  snoozedUntil?: number;
  /**
   * Epoch ms the person dismissed it (Dismiss on a card). It still waits in Approvals, but no longer
   * counts as open for its Session (`isOpenForSession`) until it changes: a new version, Undo or a reopen.
   */
  dismissedAt?: number;
  /**
   * Snapshot only, with `machine`: `local` (this computer) or the saved machine's id. A saved
   * machine's card has the id `<machineId>:<its id there>`, as the glasses key cards.
   */
  machineId?: string;
  /** Snapshot only: its machine can't be reached right now, so an answer can't be sent. */
  unreachable?: boolean;
  /** Snapshot only: from a saved machine the app isn't on, so it offers no Open in Pane. */
  elsewhere?: boolean;
  /** From an older machine only (state `waiting`, never in `queue`): it takes no answer. */
  relay?: NotifyRelay;
  /** Where it came from. Absent from an older machine. */
  originKind?: NotifyOriginKind;
  /** The Session (or Pane, Autopilot, machine) it belongs to; every item has one. Absent from an older machine. */
  connected?: NotifyConnected;
  /** Who answered it, for the receipt. */
  answeredBy?: NotifyAnswerReceipt;
  /** Set when it closed without an answer; its state reads `expired` so older machines show it as ended. */
  closed?: NotifyClosed;
  /** Epoch ms when it went stale (3 days unanswered): grouped, never rings or pushes again. */
  staleSince?: number;
  /** A worker's question its orchestrator still has first call on: it shows, but doesn't ring yet. */
  quiet?: boolean;
  /** Autopilot rewrote an unclear item: this item is the rewrite of that one. */
  rewrittenFrom?: { id: string; title: string; qn?: string };
  /** Autopilot rewrote this item: it closed in favour of that one. */
  rewrittenAs?: { id: string; title: string };
  /** The answer reached the asker. */
  delivered?: NotifyDelivered;
  /** The answer can never be typed into the asking tab: why, and since when. Its owner stops trying. */
  undelivered?: { reason: string; at: number };
  /** Its worker moved on, or its orchestrator dealt with it, before its answer reached the tab: a line about it names it in full. */
  askedEarlier?: boolean;
  /** The orchestrator recorded the answer as this D-n. */
  decision?: string;
  /** The person's Overrides, oldest first. */
  corrections?: NotifyCorrection[];
  /** The person brought it back after it closed: only they do, so it isn't to be closed again unasked. */
  reopened?: NotifyReopened;
  /** The phone was pushed for it; a restart doesn't push again. */
  pushed?: boolean;
  /** The one-time summary card after an upgrade: the items it offers to close, oldest first. */
  summaryOf?: string[];
  /** The person's latest typed reply and how it was taken. */
  reply?: NotifyReply;
  /** The current version: 1 (or absent) until the asker updates it. */
  version?: number;
  /** How the current version came to be (v2 and later). */
  revision?: NotifyRevision;
  /** Earlier versions, oldest first. */
  versions?: NotifyVersion[];
  /** Epoch ms when it came back updated after the person's question: "Updated · ready again" until answered or replied to. */
  readyAgain?: number;
  /** The orchestrator tab that relayed this worker's question: it reads a reply when the worker can't. */
  relayedBy?: { panelId: string; name: string };
  /**
   * The person's comments and submissions, and the agent's answers in words alone, oldest first. An
   * answer that changes the card is a version instead, which takes the words it answers with it.
   */
  talk?: NotifyTalkEntry[];
  /** Done because the agent's turn ended after it read the pick and words, without saying so. */
  unconfirmed?: true;
  /** Snapshot only: this machine takes comments on this card. Absent from an older machine. */
  takesComments?: true;
  /** Snapshot only: what the agent is doing about the person's latest unanswered words. */
  talkStatus?: NotifyTalkStatus;
}

/** One thing said on a card: the person's words, or (with `by`) the agent's answer in words alone. */
export interface NotifyTalkEntry {
  /** Each is delivered once, by id. */
  id: string;
  /** Empty for a submission that only sends picks after a comment. */
  text: string;
  /** Epoch ms. */
  at: number;
  /** The agent that said it; absent for the person. */
  by?: string;
  /** Sent with Submit: the card is with the agent. */
  submitted?: true;
  /** Submitted picks, one label per question, in order. */
  picks?: string[];
  /** The person's words: on their way, with the agent, or nobody can read them now. */
  state?: 'sending' | 'delivered' | 'unread';
  reader?: NotifyReplyReader;
  deliveredAt?: number;
  /** answered: the agent replied. silent, limit: its turn ended (at its usage limit) without a reply. */
  ended?: 'answered' | 'silent' | 'limit';
  /** The version that answered it, which shows these words itself (`NotifyRevision.replied`). */
  version?: number;
}

/** What an agent's tab is doing, as far as Pane can see. */
export type NotifyAgentState = 'working' | 'idle' | 'prompt' | 'stopped' | 'limit';

/**
 * sending: on its way. busy: the agent has other work first. received, working: it has the words.
 * prompt: it waits on a question in its tab. stopped, limit: it can't get to them now.
 */
export interface NotifyTalkStatus {
  kind: 'sending' | 'busy' | 'received' | 'working' | 'prompt' | 'stopped' | 'limit';
  /** The agent's tab, when it is on this machine. */
  panelId?: string;
}

/**
 * The person's typed reply on an approval (P1 of the approval card): it becomes the answer once
 * the asker's agent (or the next reader) gets it, and the reader reopens it with `--update`.
 */
export interface NotifyReply {
  /** Each reply is delivered once, by id. */
  id: string;
  text: string;
  /** What was picked with it, one label per question, in order. */
  picks?: string[];
  /** Epoch ms. */
  at: number;
  /**
   * reading: on its way to its reader (or waiting for a busy one). answer: delivered, so taken as
   * the answer. question: set only by Pane before D-653. unread: no agent can read replies right now. sent: a built-in question's
   * answer, typed into the chat tab's paused turn.
   */
  state: 'reading' | 'answer' | 'question' | 'unread' | 'sent';
  /** Who reads it: the asker, the orchestrator that relayed it, or Autopilot. */
  reader?: NotifyReplyReader;
  /** Epoch ms when its line was typed into the reader's tab or returned to its call. */
  deliveredAt?: number;
  /** Before D-653, --took question: what the reader was doing ("Getting more context…"). */
  status?: string;
  /** Before D-653, the person's fix of how it was taken. */
  fixed?: 'answer' | 'question';
}

export interface NotifyReplyReader {
  kind: 'asker' | 'orchestrator' | 'autopilot';
  /** The tab that reads it; absent when it went back to the asker's open call. */
  panelId?: string;
  /** Who, as the approval names it: "doozy-overhaul", "the Doozy orchestrator", "Autopilot". */
  name: string;
}

/** An earlier version of an approval, kept on it (at most NOTIFY_VERSIONS_MAX in all, current included). */
export interface NotifyVersion {
  /** 1 for the first version. */
  version: number;
  title: string;
  context?: string;
  choices?: NotifyChoice[];
  questions?: NotifySubQuestion[];
  links?: NotifyLink[];
  /** Epoch ms when this version was asked. */
  at: number;
  /** How this version came to be, for v2 and later. */
  revision?: NotifyRevision;
}

/** Why a version exists: the person's question, and what the asker changed for it. */
export interface NotifyRevision {
  /** The person's question, as the asker put it (`--asked`): not always their words. */
  asked: string;
  /** What the person typed, as they typed it. Absent when they typed nothing, and on older cards. */
  replied?: string;
  /** The asker's own lines, one per change. */
  whatChanged: string[];
  /**
   * The update brought an Explainer page from another path. Absent when it sent the same path: its words may
   * or may not differ, and Pane keeps no copy to tell. Absent too on versions saved before Pane noted it.
   */
  explainer?: 'Added' | 'Replaced';
  /** Who changed it: the reader's name. */
  by: string;
  /** Epoch ms. */
  at: number;
}

/** An approval keeps at most this many versions, the current one included; older ones fold into the oldest. */
export const NOTIFY_VERSIONS_MAX = 10;

/** What the strip shows. Main decides; every surface renders the same thing. */
export type NotifyStripView =
  | { kind: 'question'; itemId: string }
  /** A quiet notice: an approval came back after the person's question (no chime). */
  | { kind: 'updated'; itemId: string; hideAt: number | null }
  | { kind: 'sent'; itemId: string }
  | { kind: 'expired'; itemId: string }
  | { kind: 'info'; itemId: string; hideAt: number | null };

export interface NotifySnapshot {
  settings: NotifySettings;
  /** Items keyed by id: every waiting question, today's updates and today's history. */
  items: NotifyItem[];
  /** Waiting question ids, oldest first (skip moves one to the back). Excludes `sent`. */
  queue: string[];
  /** Question ids the person closed or snoozed; still waiting, but not on the strip. */
  hidden: string[];
  strip: NotifyStripView | null;
  /** Where the strip shows right now. `pane`: inside Pane's main window. */
  stripSurface: 'pane' | null;
  /** Epoch ms; strips and sound are off until then. */
  pausedUntil: number | null;
  /** False when another app holds the answer-all shortcut. */
  shortcutRegistered: boolean;
  /** False where Pane can't float a window over other apps (native Wayland). */
  showOutsideSupported: boolean;
  /** Shown once: the first strip ever carries the "Click to answer" hint. */
  firstRun: boolean;
  /** Pane's Notify block in each agent's user-level instruction file. */
  instructionFiles: NotifyInstructionsFile[];
  /** Saved approvals couldn't be imported on this start: nothing was lost and it retries on the next. */
  importError?: { code: string; message: string; next: string };
  /** Where "Show cards on" leaves this machine; Settings › Approvals says why. */
  cardsOn: NotifyCardsOnStatus;
  /** This machine as "Show cards on" names it; null before it has an install id. */
  thisMachine: NotifyCardsOn | null;
}

/**
 * What "Show cards on" means for this machine. any: whichever computer is in use alerts. here: this
 * machine is the picked one. elsewhere: the picked machine reads this one, so this one stays quiet.
 * not-added and not-connected: the picked machine can't read this one, so this one alerts as under any;
 * not-added when it answers this machine (so it hasn't saved this one), not-connected otherwise.
 */
export type NotifyCardsOnStatus =
  | { kind: 'any' | 'here' }
  | { kind: 'elsewhere' | 'not-added' | 'not-connected'; name: string };

/**
 * What a host shares with every connected screen and phone (`notify:remote-snapshot`, and the
 * `notify:shared-changed` event). Where the strip shows, focus and the round stay per screen.
 */
export interface NotifySharedState {
  /** The host's machine name, for the cards. */
  machine: string;
  /** Changes each time the host's Pane starts; with `revision`, orders a snapshot read against events. */
  epoch: string;
  /** Rises with every change; a screen ignores a state older than one it already applied. */
  revision: number;
  enabled: boolean;
  /** Each item's `answeredOn` names the device that answered it, the host's own screen included. */
  items: NotifyItem[];
  queue: string[];
  hidden: string[];
}

/** Commands a connected screen or phone sends the host (`notify:remote-command`). */
export type NotifyRemoteCommand =
  | NotifyAnswerCommand
  | NotifyCommentCommand
  | { type: 'undo' | 'dismiss' | 'skip'; id: string }
  | { type: 'remind'; id: string; after: Exclude<NotifyRemindAfter, 'pane'> }
  /** A phone opens an item's link `index` beside its card, with the host's fallbacks (`paneId` is the Pane shown there). */
  | NotifyRemoteOpenLink
  /** The person closes an item, or undoes a close. A machine too old for these refuses them. */
  | { type: 'close'; id: string; reason?: string }
  | { type: 'reopen'; id: string }
  /** The person corrects an answer already sent. */
  | { type: 'override'; id: string; answer: NotifyAnswer }
  /** The person fixes how a reply was taken. A machine too old for it refuses it. */
  | NotifyFixCommand;

export interface NotifyRemoteOpenLink {
  type: 'open-link';
  id: string;
  index: number;
  paneId?: string;
}

/** Pane's Notify block in one agent's user-level instruction file (~/.claude/CLAUDE.md, ~/.codex/AGENTS.md). */
export interface NotifyInstructionsFile {
  agent: 'Claude Code' | 'Codex';
  file: string;
  /**
   * written: holds the current block. absent: holds none (Notify is off). not-found: the agent's
   * config folder doesn't exist. skipped: left as it was, for `reason`.
   */
  state: 'written' | 'absent' | 'not-found' | 'skipped';
  reason?: string;
}

/** Snooze takes 3m, 5m or 15m; the ✕ menu's reminders take 10m, 1h or pane. */
export type NotifyRemindAfter = '3m' | '5m' | '15m' | '10m' | '1h' | 'pane';

/**
 * A secret card is answered with `{ text }` (the value, saved on the host and dropped)
 * or declined with `{ approved: false }`.
 */
export type NotifyAnswer =
  /**
   * The approval column's one reply box: one pick per question (an empty string for none) and
   * anything typed. Picks alone are an answer; typed text is a reply its reader takes either way.
   */
  | { picks: string[]; text?: string }
  /**
   * Deprecated (D-653): typed words for each question, from a phone before one reply box per card.
   * The machine turns it into one reply that names each question. Only in an answer command that
   * names its `version`. Accepted for one release; nothing sends it now.
   */
  | { answers: NotifyQuestionAnswer[] }
  | { choice: string; note?: string }
  | { approved: boolean; note?: string; lease?: NotifyLeaseGranted }
  | { text: string };

/** The answer to one question: at least one of the two. */
export interface NotifyQuestionAnswer {
  pick?: string;
  words?: string;
}

/**
 * The person's answer to a waiting item. `version` is the item's version on the screen that sent
 * it: the machine holding the item refuses the answer when the asker has updated the item since
 * (`NOTIFY_CHANGED_CODE`). A sender from before versions were sent leaves it out, and is not
 * checked; `{ answers }` is refused without it.
 */
export interface NotifyAnswerCommand {
  type: 'answer';
  id: string;
  answer: NotifyAnswer;
  version?: number;
  /** Set by the Pane window that sends an answer on to another computer; absent from a phone's or an agent's. */
  inWindow?: boolean;
}

/**
 * The person's words on a card that `takesComments`. A comment leaves the card with them. With `submit`
 * the picks go too, and the card waits on the agent: they come without words only over a comment still
 * open, and are refused as changed once none is. Picks that are the answer go as `NotifyAnswerCommand`.
 */
export interface NotifyCommentCommand {
  type: 'comment';
  id: string;
  text: string;
  /** One label per question, '' for none. */
  picks?: string[];
  submit?: true;
  /** The version on the screen that sent it; a submission for an earlier one is refused. */
  version: number;
}

/** The error code of an answer refused because it was given to an earlier version of its item. */
export const NOTIFY_CHANGED_CODE = 'ERR_NOTIFY_CHANGED';

/** The answer command for `item` as a screen shows it: it names the version shown. */
export function notifyAnswerCommand(item: Pick<NotifyItem, 'id' | 'version'>, answer: NotifyAnswer): NotifyAnswerCommand {
  return { type: 'answer', id: item.id, answer, version: item.version ?? 1 };
}

export type NotifyCommand =
  | NotifyAnswerCommand
  | NotifyCommentCommand
  | { type: 'undo'; id: string }
  /** ✕: hide from the strip; it keeps waiting in the inbox. */
  | { type: 'dismiss'; id: string }
  | { type: 'remind'; id: string; after: NotifyRemindAfter }
  /** Round →: move to the back of the queue. */
  | { type: 'skip'; id: string }
  | { type: 'open-in-pane'; id: string }
  /** A machine health card's Ask an agent from a floating window: the main window runs it. */
  | { type: 'ask-agent'; id: string }
  /** A machine health card's Open Resources from a floating window: the main window opens it. */
  | { type: 'open-resources'; id: string }
  /** Approvals: open the item's link `index` as a tab of `paneId` (the Pane shown beside it), else of the asking Pane. */
  | { type: 'open-link'; id: string; index: number; paneId?: string }
  /** A link in a card's text: opens where Settings > Links says, beside the asking Pane by default. */
  | { type: 'open-url'; id: string; url: string }
  | { type: 'hover-info'; id: string; hovering: boolean }
  | { type: 'pause'; minutes: number }
  | { type: 'resume' }
  | { type: 'open-round'; id?: string }
  | { type: 'close-round' }
  | { type: 'open-inbox' }
  /** Show or Hide details on a pop-up card: the next card opens the same way. */
  | { type: 'show-details'; shown: boolean }
  /** Close: the item ends, and its asker is told. */
  | { type: 'close'; id: string; reason?: string }
  /** Reopen a closed item: it waits again. */
  | { type: 'reopen'; id: string }
  /** Override: the person's answer goes to the asker as a correction. */
  | { type: 'override'; id: string; answer: NotifyAnswer }
  /** The one-click fix of how a reply was taken: it was a question, or it was the answer. */
  | NotifyFixCommand;

/** "It was a question" / "It was my answer" from a screen before D-653: accepted and ignored. */
export interface NotifyFixCommand {
  type: 'fix-reply';
  id: string;
  as: 'answer' | 'question';
}

/** Where main sends the main window: Approvals (optionally on one item) or its settings. */
/**
 * An item the person can answer now: what every count counts. A stale item waits in its own group,
 * an offline machine's collapses to one row, and a mirror from an older machine takes no answer.
 */
export function countsAsWaiting(item: NotifyItem): boolean {
  return item.state === 'waiting' && !item.unreachable && item.staleSince === undefined && !item.relay;
}

/**
 * Where main asks the window to go. `toggle-inbox` is the Notify shortcut
 * pressed while Pane is in front: Approvals, or back to where you were (D-251).
 */
export type NotifyNavigateTarget = 'inbox' | 'toggle-inbox' | 'settings' | { approval: string } | { askAgent: string } | { resources: string } | { link: string; paneId: string };

/** The round reports its card's size so main can fit and place it. */
export interface NotifyWindowSize {
  width: number;
  height: number;
}

/**
 * `notify:summary-page <id> [{ theme }]`: an approval's Explainer as one HTML page, the same on the
 * Mac, from another machine and on the phone. `page` is the asker's own page; `template` is the
 * one Pane writes from the card and the worker's status file. The html carries a
 * Content-Security-Policy that allows no scripts and no network; the desktop replaces it with its
 * walled-off page's (inline scripts, still no network; D-680), and the web app and phone keep
 * scripts off. `missing` says why there is no page (the file was removed, say).
 */
export type NotifySummaryPage =
  | { kind: 'page'; path: string; html: string }
  | { kind: 'template'; html: string }
  | { kind: 'missing'; path?: string; message: string };

/** The policy every Explainer page is served with: no scripts, no network, inline styles and data: images only. */
export const NOTIFY_SUMMARY_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none'";

/**
 * The largest HTML page a card's link or Explainer sends whole, to another machine or the phone. A
 * review or plan page inlines its screenshots as data: images (the only images the policy above
 * allows), so a real one runs to several MiB; a text file keeps its own, smaller limit.
 */
export const NOTIFY_PAGE_LIMIT_BYTES = 16 * 1024 * 1024;
