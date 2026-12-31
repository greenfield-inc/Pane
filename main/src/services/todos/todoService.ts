import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import { PaneError } from '../../../../shared/paneError';
import { keptUnread } from '../../../../shared/approvalTalk';
import type { NotifyChoice, NotifyItem, NotifyLink, NotifyResult, NotifySubQuestion, NotifySummarySection, NotifyTodoLink } from '../../../../shared/types/notify';
import {
  MOVING_TODO_STATES, TODO_AGENT_REPLY_MAX, TODO_ATTACHMENT_KINDS, TODO_SNOOZE_MAX_MS, TODO_SNOOZE_OVERDUE_MS, isOpenTodoState, parseTodoRef, todoRef,
  type LoadGateSnapshot, type TodoActivity, type TodoAttachment, type TodoAttachmentGroup, type TodoAttachmentKind,
  type TodoAttachmentSource, type TodoCreateInput, type TodoDetail, type TodoListRow, type TodoRecord, type TodoSnooze, type TodoState, type TodoStatus,
  type TodoQuestionCard, type TodoWakeAction, type TodosSnapshot,
} from '../../../../shared/types/todos';
import { sessionTodos } from '../../../../shared/sessionTodos';
import { LOAD_GATE, LoadGate, pickShedTarget, type LoadSample } from './loadGate';
import {
  acceptedText, assignedText, capacityBackText, changesText, orchestratorStartText, personChatText, personMessageText, requesterQuestionText,
  requesterReplyText, requesterUpdateText, restartText, resumeText, shedText, snoozeText, stopText, subTodoAddedText, wakeText,
  type HandOver, type RequesterUpdate, type WakeLine,
} from './todoMessages';
import { clockText, durationText, isKnownZone, nextMorning, snoozeWhen } from './snoozeClock';
import { linkAdded, linkTarget } from '../notify/linkOrigin';
import { reviewLinks } from './reviewLinks';
import { checkReviewSummary } from './reviewSummary';
import { SUPERVISOR, dayOf, decideSupervisorAction, lastMovedAt, reminderText, attachReminderText, stuckCardText, type SupervisorInputs } from './supervisorRules';
import { STATUS_ORDER, deriveTodoStatus, workingTabOf } from './todoStatus';
import { NO_WAKE, type LinkedApproval, type StoredWake, type TodoPatch, type TodoStore } from './todoStore';
import { hasCardFields, todoQuestionCard, type TodoQuestionCardResult } from './todoQuestionCard';

/** Who acts: the person (Pane's own UI), or an agent through runpane or the MCP. */
export type TodoActor =
  | { kind: 'person' }
  | { kind: 'agent'; panelId?: string; paneId?: string };

export interface TodoPanelInfo {
  name: string;
  sessionId: string | null;
  sessionName?: string;
  /** The tab is its Session's orchestrator. */
  orchestrator: boolean;
  agentId?: string;
  paneId?: string;
}

export interface TodoSessionInfo {
  id: string;
  name: string;
  orchestratorPanelId: string | null;
  archived: boolean;
  paneIds: string[];
  agentId?: string;
}

export interface CreatedTodoSession {
  sessionId: string;
  orchestratorPanelId: string | null;
  prompted: boolean;
}

export type TypeResult = 'delivered' | 'busy' | 'gone' | 'unsupported' | 'outdated';

/** A review card's References chips (T-157): the five most useful, then "+N more". */
const REVIEW_REFERENCES_MAX = 5;

export interface TodoCard {
  id: string;
  title: string;
  context?: string;
  choices: string[];
  /** A question's own buttons (T-147), as notify takes them: used in place of `choices`. */
  options?: NotifyChoice[];
  /** Several questions, each with its own buttons, in place of `choices`. */
  questions?: NotifySubQuestion[];
  /** Text the title and subtitle sum up, shown in full on the Explainer. */
  summarySections?: NotifySummarySection[];
  links?: NotifyLink[];
  /** A review card's attachments left off its References (T-154): its "+N more" opens the to-do. */
  moreAttachments?: number;
  todo: TodoRecord;
  kind: 'review' | 'stuck' | 'question' | 'reminder';
  /** The tab whose question this is; its answer is typed there. Absent: Pane's own card. */
  askerPanelId?: string;
}

/** What TodoService needs from the rest of Pane. The adapter in todoHost.ts wires the real services. */
export interface TodoHost {
  machineName(): string;
  /** Creates the to-do's own hidden Session; `prompted` says the opening prompt rode on its launch (else Pane types it once ready). */
  createSession(input: { name: string; projectId: number | null; agent: string | null; openingPrompt: string; todoNumber: number }): Promise<CreatedTodoSession>;
  session(sessionId: string): TodoSessionInfo | null;
  /** `session` for many Sessions in one read. One that is gone has no entry. */
  sessionsById(sessionIds: readonly string[]): ReadonlyMap<string, TodoSessionInfo>;
  /** The agent of each of these tabs that exists and is its Session's orchestrator (`panel().agentId`), in one read. */
  orchestratorAgents(panelIds: readonly string[]): ReadonlyMap<string, string>;
  panel(panelId: string): TodoPanelInfo | null;
  projectName(projectId: number): string | null;
  /** The tab's agent is mid-turn now (raw; TodoService settles it). */
  isMidTurn(panelId: string): boolean;
  hasUnsentText(panelId: string): Promise<boolean>;
  /** The tab's process stopped or its tab is gone. */
  isPanelDown(panelId: string): Promise<boolean>;
  typeIntoTab(panelId: string, text: string, staged: boolean): Promise<TypeResult | 'staged' | 'unconfirmed'>;
  resumePanel(panelId: string): Promise<boolean>;
  /** Stops a running tab's agent and starts it again in its same conversation; true only when it really started again. */
  restartPanel(panelId: string): Promise<boolean>;
  /** Pauses the tabs' processes, keeping their conversations. */
  pausePanels(panelIds: string[]): Promise<void>;
  /** A pinned or focused Pane holds the tab. */
  isPanelProtected(panelId: string): boolean;
  usageLimitUntil(panelId: string): number | null;
  /** Raises an approval; resolves with its answer (or never, if Pane quits first). */
  ask(card: TodoCard): Promise<NotifyResult>;
  /** Ends one of Pane's own cards that no longer applies (a stuck card on a snoozed to-do), with why. */
  closeCard(id: string, summary: string): void;
  archiveSessionPanes(sessionId: string): Promise<{ archived: string[]; kept: Array<{ name: string; reason: string }>; sessionArchived: boolean }>;
  restoreSession(sessionId: string): Promise<void>;
  sampleLoad(): Promise<Omit<LoadSample, 'at'>>;
  loadGateEnabled(): boolean;
  /** T-39: Settings › Advanced › Experimental › To-dos. Off, nothing here acts. Absent: on. */
  todosOn?(): boolean;
  /** The PR on any of these Panes: "#1390 · CI running". */
  prOf(paneIds: string[]): TodoListRow['pr'] | undefined;
  log(message: string, error?: Error | string): void;
  /** T-51: this machine's install id, carried on to-do links and the snapshot. Absent: none sent. */
  installId?(): string | undefined;
}

/** What a `runpane report --todo` came to on this machine (T-51, D-4). Checking it writes nothing. */
export interface ReportTodoCheck {
  /** This machine's own open to-do the report is about: `recordReportTodo` records progress on it once the report is accepted. */
  todoNumber?: number;
  /** Set when this machine left the number to the Session's machine: nothing is recorded here. */
  warning?: string;
}

/** What a list of to-dos reads from the rest of Pane, once for all of them. */
interface ListReads {
  sessions: ReadonlyMap<string, TodoSessionInfo>;
  agents: ReadonlyMap<string, string>;
  projectNames: ReadonlyMap<number, string | null>;
}

interface OutboxEntry {
  panelId: string;
  text: string;
  staged?: boolean;
  todoNumber: number;
  /** The chat row to mark Delivered. */
  activityId?: number;
  /** Comments held while the to-do was snoozed, delivered inside this wake message (round 9). */
  heldIds?: number[];
  /** Resume the tab first when it is down (an answer, a comment). */
  resumeIfDown: boolean;
  unsupported?: { tries: number; retryAt: number };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SETTLE_MS = 10_000;
/** Restart tries for a down tab with a message waiting, before the to-do says it couldn't reach it. */
const RESUME_TRIES = 3;
/** Tries for a queued first start that fails, before the to-do goes back to To do. */
const START_TRIES = 3;
/** Round 9: agents a wake check starts per tick, as launch resume restarts three at a time. */
const WAKES_PER_TICK = 3;
/** A gap this long between wake checks means the Mac slept through it. */
const SLEPT_MS = 60_000;
const REMINDER_CHOICES = ['Done', 'Hand to an agent', 'Snooze 1 hour', 'Snooze to the next morning'];

/** What snoozing takes: the instant, the zone it was set in, the note, and what waking does. */
export interface TodoSnoozeInput {
  until: number;
  zone: string;
  note?: string;
  action?: TodoWakeAction;
}

function snoozeStateError(todo: TodoRecord): PaneError | null {
  if (todo.parentNumber !== null) {
    const parent = todoRef(todo.parentNumber);
    return new PaneError('todo_snooze_state', `${todo.ref} is a sub-to-do, and only top-level to-dos can be snoozed. Nothing changed.`, `To pause it, snooze its parent ${parent} instead: runpane todos snooze ${parent} --until "…".`);
  }
  switch (todo.state) {
    case 'in_review': return new PaneError('todo_snooze_state', `${todo.ref} is waiting for your review, so it can't be snoozed. Nothing changed.`, 'Accept it or ask for changes first, then snooze it.');
    case 'accepted': return new PaneError('todo_snooze_state', `${todo.ref} is accepted and its orchestrator is wrapping it up, so it can't be snoozed. Nothing changed.`, `Let it finish and mark it done, or stop it with runpane todos stop ${todo.ref}.`);
    case 'done':
    case 'dropped': return new PaneError('todo_snooze_state', `${todo.ref} is ${todo.state}, so it can't be snoozed. Nothing changed.`, 'Reopen it from the To-dos page first, then snooze it.');
    default: return null;
  }
}

function notFound(ref: string): PaneError {
  return new PaneError('ERR_TODO_NOT_FOUND', `There is no to-do ${ref} on this machine.`, 'Run runpane todos list to see the to-dos here.');
}

function attachmentKindOf(target: string, kind?: string): TodoAttachmentKind {
  const known = TODO_ATTACHMENT_KINDS.find(candidate => candidate === kind);
  if (known) return known;
  if (/\/pull\/\d+/.test(target)) return 'pr';
  if (/\.(png|jpe?g|gif|webp|svg)$/i.test(target)) return 'image';
  if (/^https?:\/\//.test(target)) return 'link';
  // plan.md, plan.html, plan-v2.md: agents often attach their plan without --kind; it opens as the Plan tab.
  if (/(^|\/)plan([-_.][^/]*)?$/i.test(target)) return 'plan';
  return 'doc';
}

function labelOf(target: string): string {
  const pr = /\/pull\/(\d+)/.exec(target);
  if (pr) return `PR #${pr[1]}`;
  const trimmed = target.replace(/[?#].*$/, '').replace(/\/+$/, '');
  // A Windows path names its file after the last backslash.
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1) || target;
}

/**
 * To-dos (D-408, D-409): the store's rules, statuses, delivery, the supervisor and the load gate on
 * one machine. Runs on the machine that hosts the Sessions; other machines read it.
 */
/** The event row that records an orchestrator's question to its requester; an escalation reads the question back from it. */
const ASKED_REQUESTER = 'Asked the requester: ';

export interface TodoCommentOptions {
  toOrchestrator?: boolean;
  escalate?: boolean;
  /** With `escalate`: the card's fields, as `runpane notify` takes them (T-147). */
  card?: TodoQuestionCard;
  /** With `escalate`: the card check's warnings land here. */
  warnings?: string[];
  chatRef?: { panelId: string; messageId?: string };
  /** The activity row this answers (round 7): typed to that card's author. */
  replyTo?: number;
}

interface ReplyTarget {
  target: TodoDetail['chatTarget'];
  /** The closed tab's name, when the reply fell back to the orchestrator. */
  gone?: string;
}

/**
 * The person's whole answer to a to-do question, as the asker reads it: their picks and their note
 * together (review F-1), never the note alone. Several questions keep their order, joined with " · "
 * as an answer's own picks are, with "(no pick)" where a question has none.
 */
function questionAnswerText(result: NotifyResult): string | null {
  const withNote = (decision: string, note: string | undefined) => (note?.trim() ? `${decision} (note: ${note.trim()})` : decision);
  if ('answer' in result) return withNote(result.answer, result.note);
  if ('reply' in result) {
    const picks = result.picks ?? [];
    if (!picks.some(Boolean)) return result.reply;
    return withNote(picks.length > 1 ? picks.map(pick => pick || '(no pick)').join(' · ') : picks[0], result.reply);
  }
  if ('approved' in result) return withNote(result.approved ? 'Approved' : 'Denied', result.note);
  return null;
}

export class TodoService extends EventEmitter {
  readonly gate: LoadGate;
  private readonly outbox: OutboxEntry[] = [];
  private flushing: Promise<void> | null = null;
  private flushAgain: Promise<void> | null = null;
  private readonly resumeFailures = new Map<string, number>();
  private readonly startFailures = new Map<number, number>();
  /**
   * Supervisor restarts held by the load gate, keyed by to-do, valued by the hold's loadHoldSince: the gate's
   * release of that same hold restarts the agent rather than resuming it (F-7). Any re-queue changes the time.
   */
  private readonly queuedRestarts = new Map<number, number>();
  /** Raw mid-turn since, and last seen mid-turn, per tab: settled into Working after 10 s. */
  private readonly activity = new Map<string, { since: number | null; lastSeen: number | null }>();
  private readonly settled = new Set<string>();
  private readonly pendingWork = new Map<number, number>();
  private readonly lastRestartAt = new Map<number, number>();
  private readonly usageLimited = new Set<number>();
  private readonly busyRefused = new Set<string>();
  private readonly ladderLog: Array<{ at: number; kind: 'reminder' | 'restart' }> = [];
  private readonly shedAsked = new Map<number, number>();
  private lastFastTick = 0;
  private readonly answered = new Set<string>();
  private readonly startedAt: number;
  private lastSupervisorPass = 0;
  private lastSampleAt = 0;
  private statusDigest = '';
  /** Round 9: no wake check runs until launch resume has, so nothing is restarted twice on launch. */
  private launchResumed = false;
  private lastWakeCheck = 0;
  /** "snoozed until Wed 9:00 AM, overdue by 3h", for a wake the load gate queued: its message goes when it starts. */
  private readonly wakeLines = new Map<number, WakeLine>();

  constructor(private readonly store: TodoStore, private readonly host: TodoHost, private readonly now: () => number = Date.now) {
    super();
    this.startedAt = now();
    this.gate = new LoadGate(() => host.loadGateEnabled());
    for (const message of store.undelivered()) {
      // A comment held while snoozed goes with the wake message instead (round 9).
      if (message.toTab && !this.holdsComments(message.todoNumber)) this.outbox.push({ panelId: message.toTab, text: personChatText(this.require(message.todoNumber), message.body), todoNumber: message.todoNumber, activityId: message.id, resumeIfDown: true });
    }
  }

  private changed(): void {
    this.emit('changed');
  }

  /** T-39: checked at every tick and again right before Pane types into, resumes or restarts a tab, so a switch flipped mid-tick stops it. */
  private active(): boolean {
    return this.host.todosOn?.() ?? true;
  }

  /** Whether launch resume has run since Pane started (it waits while To-dos is off). */
  get launchHasResumed(): boolean {
    return this.launchResumed;
  }

  // ── Reading ─────────────────────────────────────────────────────────────

  get(number: number): TodoRecord | undefined {
    return this.store.get(number);
  }

  require(number: number): TodoRecord {
    const todo = this.store.get(number);
    if (!todo) throw notFound(todoRef(number));
    return todo;
  }

  /** The tab that orchestrates a to-do: its Session's orchestrator. */
  orchestratorOf(todo: TodoRecord, sessions?: ReadonlyMap<string, TodoSessionInfo>): string | null {
    if (!todo.sessionId) return null;
    return (sessions ? sessions.get(todo.sessionId) : this.host.session(todo.sessionId))?.orchestratorPanelId ?? null;
  }

  /** These to-dos by number, with the parents they lack: a sub-to-do can stay open after its parent closed. */
  private withParents(todos: readonly TodoRecord[]): Map<number, TodoRecord> {
    const byNumber = new Map(todos.map(todo => [todo.number, todo]));
    for (const { parentNumber } of todos) {
      if (parentNumber === null || byNumber.has(parentNumber)) continue;
      const parent = this.store.get(parentNumber);
      if (parent) byNumber.set(parentNumber, parent);
    }
    return byNumber;
  }

  private readsFor(todos: readonly TodoRecord[]): ListReads {
    const present = <Value>(values: Array<Value | null | undefined>) => [...new Set(values)].filter(value => value !== null && value !== undefined);
    const sessions = this.host.sessionsById(present(todos.flatMap(todo => [todo.sessionId, todo.requester.sessionId])));
    return {
      sessions,
      agents: this.host.orchestratorAgents(present(todos.map(todo => workingTabOf(todo, this.orchestratorOf(todo, sessions))))),
      projectNames: new Map(present(todos.map(todo => todo.projectId)).map(projectId => [projectId, this.host.projectName(projectId)])),
    };
  }

  /** Mid-turn, settled for 10 s like the Session spinner, in both directions. */
  isWorkingTab(panelId: string): boolean {
    return this.settled.has(panelId);
  }

  private waitingByTodo(): Map<number, LinkedApproval[]> {
    const byTodo = new Map<number, LinkedApproval[]>();
    // oxlint-disable-next-line pane/no-bare-todo-number -- main's to-do service reads only this machine's database, so every to-do number here is this machine's.
    for (const approval of this.store.waitingApprovals()) byTodo.set(approval.todoNumber, [...(byTodo.get(approval.todoNumber) ?? []), approval]);
    return byTodo;
  }

  private statusOf(todo: TodoRecord, all: Map<number, TodoRecord[]>, waiting: Map<number, LinkedApproval[]>, { sessions }: ListReads): TodoStatus {
    const openChildren = (all.get(todo.number) ?? []).filter(child => isOpenTodoState(child.state));
    const linked = [...(waiting.get(todo.number) ?? []), ...openChildren.flatMap(child => waiting.get(child.number) ?? [])].sort((a, b) => a.createdAt - b.createdAt);
    const orchestrator = this.orchestratorOf(todo, sessions);
    const tab = workingTabOf(todo, orchestrator);
    return deriveTodoStatus({
      todo, openChildren, waiting: linked, orchestratorPanelId: orchestrator, isMidTurn: panelId => this.isWorkingTab(panelId),
      machineName: this.host.machineName(), usageLimitUntil: tab ? this.host.usageLimitUntil(tab) : null, now: this.now(),
    });
  }

  private childrenIndex(todos: readonly TodoRecord[]): Map<number, TodoRecord[]> {
    const index = new Map<number, TodoRecord[]>();
    for (const todo of todos) if (todo.parentNumber !== null) index.set(todo.parentNumber, [...(index.get(todo.parentNumber) ?? []), todo]);
    return index;
  }

  private rowOf(todo: TodoRecord, children: Map<number, TodoRecord[]>, waiting: Map<number, LinkedApproval[]>, byNumber: Map<number, TodoRecord>, reads: ListReads): TodoListRow {
    const { sessions, agents, projectNames } = reads;
    const owner = todo.parentNumber !== null ? byNumber.get(todo.parentNumber) : todo;
    const session = owner?.sessionId ? sessions.get(owner.sessionId) : undefined;
    const subs = children.get(todo.number) ?? [];
    const tab = workingTabOf(todo, this.orchestratorOf(todo, sessions));
    const projectId = todo.projectId ?? owner?.projectId ?? null;
    const agentId = (tab ? agents.get(tab) : undefined) ?? todo.agent ?? session?.agentId;
    const pr = session ? this.host.prOf(todo.assignee?.paneId ? [todo.assignee.paneId] : session.paneIds) : undefined;
    const requesterId = todo.requester.kind === 'orchestrator' ? todo.requester.sessionId : undefined;
    const requesterGone = !!requesterId && sessions.get(requesterId)?.archived !== false;
    const shown = requesterGone ? { ...todo, requester: { ...todo.requester, gone: true } } : todo;
    return {
      todo: shown, status: this.statusOf(todo, children, waiting, reads), machine: this.host.machineName(),
      sessionName: session?.name,
      projectName: projectId !== null ? projectNames.get(projectId) ?? undefined : undefined,
      subCounts: subs.length > 0 ? { done: subs.filter(sub => sub.state === 'done').length, total: subs.filter(sub => sub.state !== 'dropped').length } : undefined,
      pr,
      agentId: agentId ?? undefined,
    };
  }

  gateSnapshot(): LoadGateSnapshot {
    const latest = this.gate.latest;
    return {
      state: this.gate.state, enabled: this.host.loadGateEnabled(), since: this.gate.since,
      line: this.gate.line(this.host.machineName(), this.now()),
      cpuPercent: latest?.cpuPercent ?? undefined,
      memoryPressure: latest?.memory,
    };
  }

  /** Each top-level to-do's own Session (T-7: startup marks those Sessions). */
  sessionLinks(): Array<{ sessionId: string; todoNumber: number }> {
    return this.store.sessionLinks();
  }

  snapshot(options: { closedSince?: number } = {}): TodosSnapshot {
    const todos = this.store.list({ closedSince: options.closedSince ?? this.now() - 7 * 24 * HOUR });
    const children = this.childrenIndex(todos);
    const waiting = this.waitingByTodo();
    const byNumber = this.withParents(todos);
    const reads = this.readsFor([...byNumber.values()]);
    const rows = todos.map(todo => this.rowOf(todo, children, waiting, byNumber, reads));
    // Snoozed: soonest first.
    const wakesAt = (row: TodoListRow) => row.status.status === 'snoozed' ? row.todo.snooze?.until ?? 0 : 0;
    rows.sort((a, b) => STATUS_ORDER[a.status.status] - STATUS_ORDER[b.status.status] || wakesAt(a) - wakesAt(b) || b.todo.updatedAt - a.todo.updatedAt);
    const snapshot: TodosSnapshot = { rows, gate: this.gateSnapshot(), machine: this.host.machineName(), ownSessionIds: this.store.ownSessionIds() };
    const installId = this.host.installId?.();
    if (installId) snapshot.installId = installId;
    return snapshot;
  }

  /** Own attachments, then the parent's (for a sub-to-do) or each sub-to-do's (for a parent). Read, never copied. */
  attachmentGroups(todo: TodoRecord): TodoAttachmentGroup[] {
    const groups: TodoAttachmentGroup[] = [{ attachments: this.store.attachments(todo.number) }];
    if (todo.parentNumber !== null) {
      const parentAttachments = this.store.attachments(todo.parentNumber);
      if (parentAttachments.length > 0) groups.push({ from: { number: todo.parentNumber, relation: 'parent' }, attachments: parentAttachments });
    } else {
      for (const child of this.store.children(todo.number)) {
        const childAttachments = this.store.attachments(child.number);
        if (childAttachments.length > 0) groups.push({ from: { number: child.number, relation: 'sub' }, attachments: childAttachments });
      }
    }
    return groups;
  }

  /** Files attached to this machine's to-dos: another machine may read these to show them in a to-do's split. */
  attachedFiles(): string[] {
    return this.store.attachedFiles();
  }

  /** A Session's to-dos, finished ones too, and their sub-to-dos, with everything attached to them. */
  sessionFamily(sessionId: string) {
    const todos = sessionTodos(this.store.list().map(todo => ({ todo })), sessionId)
      .flatMap(({ todo }) => [todo, ...this.store.children(todo.number)]);
    return { todos, attachments: todos.flatMap(todo => this.store.attachments(todo.number)) };
  }

  /** Each to-do's attachments, own and from its sub-to-dos, as the list counts them. */
  attachmentCounts(): Map<number, number> {
    const own = this.store.attachmentCounts();
    const counts = new Map(own);
    for (const todo of this.store.list()) {
      if (todo.parentNumber !== null) counts.set(todo.parentNumber, (counts.get(todo.parentNumber) ?? 0) + (own.get(todo.number) ?? 0));
    }
    return counts;
  }

  private attachmentCount(todo: TodoRecord): number {
    return this.store.attachments(todo.number).length + this.store.children(todo.number).reduce((sum, child) => sum + this.store.attachments(child.number).length, 0);
  }

  detail(number: number): TodoDetail {
    const todo = this.require(number);
    const family = [todo, ...this.store.children(todo.number)];
    const parent = todo.parentNumber !== null ? this.store.get(todo.parentNumber) : undefined;
    if (parent) family.push(parent, ...this.store.children(parent.number).filter(sibling => sibling.number !== todo.number));
    const children = this.childrenIndex(family);
    const waiting = this.waitingByTodo();
    const byNumber = this.withParents(family);
    const reads = this.readsFor([...byNumber.values()]);
    const row = this.rowOf(todo, children, waiting, byNumber, reads);
    const orchestratorPanelId = this.orchestratorOf(todo);
    const orchestratorInfo = orchestratorPanelId ? this.host.panel(orchestratorPanelId) : null;
    const target = this.chatTarget(todo);
    const canPause = todo.loadOverride !== 'never_pause';
    const lastMoved = lastMovedAt(todo, null);
    const quietMinutes = Math.max(0, Math.round((this.now() - lastMoved) / MINUTE));
    return {
      ...row,
      subTodos: (children.get(todo.number) ?? []).map(child => this.rowOf(child, children, waiting, byNumber, reads)),
      parent: parent ? this.rowOf(parent, children, waiting, byNumber, reads) : undefined,
      attachments: this.attachmentGroups(todo),
      activity: this.store.activity(todo.number),
      approvalIds: this.store.approvalIds(family.filter(item => item.number === todo.number || item.parentNumber === todo.number).map(item => item.number)),
      chatTarget: target,
      orchestrator: orchestratorPanelId && orchestratorInfo ? { panelId: orchestratorPanelId, name: orchestratorInfo.name, agentId: orchestratorInfo.agentId } : undefined,
      load: { gate: this.gate.state, canPause, reason: this.gate.line(this.host.machineName(), this.now()) },
      keepMoving: MOVING_TODO_STATES.includes(todo.state)
        ? `quiet ${quietMinutes}m · ${todo.episodeReminders} reminder${todo.episodeReminders === 1 ? '' : 's'}${todo.episodeRestarts > 0 ? ` · restarted ${todo.episodeRestarts}×` : ''}`
        : '–',
    };
  }

  /** Where the to-do's chat goes: a parent's orchestrator; a sub-to-do's assignee, or the orchestrator. */
  chatTarget(todo: TodoRecord, toOrchestrator = false): TodoDetail['chatTarget'] {
    const orchestrator = this.orchestratorOf(todo);
    if (!toOrchestrator && todo.parentNumber !== null && todo.assignee) {
      return { panelId: todo.assignee.panelId, name: todo.assignee.name ?? this.host.panel(todo.assignee.panelId)?.name ?? 'its agent', kind: 'assignee' };
    }
    return { panelId: orchestrator, name: 'orchestrator', kind: 'orchestrator' };
  }

  /** Session ids kept out of the sidebar: every top-level to-do's own Session. */
  ownSessionIds(): string[] {
    return this.store.ownSessionIds();
  }

  // ── Who is acting ───────────────────────────────────────────────────────

  private actorName(actor: TodoActor): string {
    if (actor.kind === 'person') return 'you';
    const info = actor.panelId ? this.host.panel(actor.panelId) : null;
    if (!info) return 'an agent';
    return info.orchestrator && info.sessionName ? `${info.sessionName} orchestrator` : info.name;
  }

  private event(todo: TodoRecord, body: string, authorKind: TodoActivity['authorKind'] = 'pane', authorName = 'Pane'): TodoActivity {
    return this.store.addActivity({ todoNumber: todo.number, kind: 'event', authorKind, authorName, body, now: this.now() });
  }

  /** Something moved the work: the supervisor's clock and ladder start again. */
  private progress(todo: TodoRecord, extra: TodoPatch = {}): TodoRecord {
    const updated = this.store.update(todo.number, { lastProgressAt: this.now(), stuckSince: null, episodeReminders: 0, episodeRestarts: 0, ...extra }, this.now());
    this.lastRestartAt.delete(todo.number);
    if (updated.parentNumber !== null) {
      const parent = this.store.get(updated.parentNumber);
      if (parent && MOVING_TODO_STATES.includes(parent.state)) this.store.update(parent.number, { lastProgressAt: this.now(), stuckSince: null, episodeReminders: 0, episodeRestarts: 0 }, this.now());
    }
    return updated;
  }

  private requireOpen(todo: TodoRecord, doing: string): void {
    if (!isOpenTodoState(todo.state)) {
      throw new PaneError('ERR_TODO_CLOSED', `${todo.ref} is ${todo.state === 'done' ? 'done' : 'dropped'}, so it can't be ${doing}. Nothing changed.`, `Reopen it from the To-dos page first, or create a new to-do.`);
    }
  }

  // ── Creating ────────────────────────────────────────────────────────────

  async create(input: TodoCreateInput, actor: TodoActor): Promise<TodoRecord> {
    const title = input.title.trim();
    if (!title) throw new PaneError('ERR_TODO_TITLE', 'A to-do needs a title. Nothing was created.', 'Pass a title, e.g. runpane todos create "Fix the invoice PDFs".');
    const now = this.now();
    const parent = input.parentNumber ? this.require(input.parentNumber) : undefined;
    if (parent && parent.parentNumber !== null) {
      throw new PaneError('ERR_TODO_TOO_DEEP', `${parent.ref} is already a sub-to-do; sub-to-dos go one level deep. Nothing was created.`, `Add it under ${todoRef(parent.parentNumber)} instead: --parent ${todoRef(parent.parentNumber)}.`);
    }
    if (parent) this.requireOpen(parent, 'given sub-to-dos');
    // Remind me… (round 9): the time is checked before anything is written.
    if (input.snooze && parent) throw new PaneError('todo_snooze_state', 'A sub-to-do can\'t be created snoozed: only top-level to-dos can be snoozed. Nothing was created.', `Create it without a reminder, or snooze its parent ${parent.ref}.`);
    if (input.snooze) this.checkSnoozeTime(input.snooze.until, input.snooze.zone);
    const requesterPanel = actor.kind === 'agent' && actor.panelId ? this.host.panel(actor.panelId) : null;
    const requester = parent
      ? parent.requester
      // From a terminal outside any Pane tab, it is the person at their own shell.
      : actor.kind === 'person' || !actor.panelId
        ? { kind: 'person' as const, name: 'you' }
        : { kind: 'orchestrator' as const, name: this.actorName(actor), sessionId: requesterPanel?.sessionId ?? undefined, panelId: actor.panelId };
    const todo = this.store.transaction(() => {
      const created = this.store.create({
        title, summary: input.summary ?? '', doneWhen: (input.doneWhen ?? []).map(text => text.trim()).filter(Boolean).map(text => ({ text, met: false })),
        parentNumber: parent?.number ?? null, sessionId: parent?.sessionId ?? null, state: parent && MOVING_TODO_STATES.includes(parent.state) ? 'in_progress' : 'todo',
        requester, projectId: input.projectId ?? parent?.projectId ?? null, agent: input.agent ?? null, createdBy: this.actorName(actor), now,
      });
      this.event(created, parent
        ? `Sub-to-do of ${parent.ref}, created by ${actor.kind === 'person' ? 'you' : this.actorName(actor)}`
        : actor.kind === 'person' ? 'Created by you' : `Created by ${this.actorName(actor)}`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
      for (const attach of input.attach ?? []) {
        this.store.attach({ todoNumber: created.number, kind: attachmentKindOf(attach.target, attach.kind), target: attach.target, machine: /^https?:/.test(attach.target) ? undefined : this.host.machineName(), label: attach.label ?? labelOf(attach.target), note: attach.note, addedBy: this.actorName(actor), addedByTab: actor.kind === 'agent' ? actor.panelId : undefined, source: 'attached', now });
      }
      for (const subTitle of (input.subTodos ?? []).map(text => text.trim()).filter(Boolean)) {
        const sub = this.store.create({ title: subTitle, parentNumber: created.number, state: 'todo', requester, projectId: created.projectId, createdBy: this.actorName(actor), now });
        this.event(sub, `Sub-to-do of ${created.ref}, created by ${this.actorName(actor)}`);
      }
      return created;
    });
    if (parent) {
      this.event(parent, `Sub-to-do ${todo.ref} added: ${todo.title}`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
      const orchestrator = this.orchestratorOf(parent);
      if (actor.kind === 'person' && orchestrator) this.enqueue({ panelId: orchestrator, text: subTodoAddedText(parent, todo, this.attachmentGroups(todo)), todoNumber: parent.number, resumeIfDown: false });
      if (parent.state === 'todo') this.store.update(todo.number, { state: 'todo' }, now);
      this.progress(parent);
    } else if (input.snooze) {
      // Created, not started: snoozed until its time, which raises a reminder card by default.
      this.snooze(todo.number, { ...input.snooze, action: input.snooze.action ?? 'remind' }, actor);
    } else if (input.startNow !== false) {
      await this.start(todo.number, actor);
    }
    this.changed();
    return this.require(todo.number);
  }

  // ── Starting, stopping, resuming ────────────────────────────────────────

  /** Start: create the to-do's own Session and orchestrator, through the load gate. */
  async start(number: number, actor: TodoActor, options: { anyway?: boolean } = {}): Promise<{ todo: TodoRecord; queued: boolean }> {
    const todo = this.require(number);
    this.requireOpen(todo, 'started');
    if (todo.parentNumber !== null) {
      const updated = this.store.update(number, { state: 'in_progress', startedAt: todo.startedAt ?? this.now(), lastProgressAt: this.now() }, this.now());
      this.event(updated, `Started by ${this.actorName(actor)}`);
      this.changed();
      return { todo: updated, queued: false };
    }
    if (options.anyway) {
      this.store.update(number, { loadOverride: 'never_pause' }, this.now());
      this.event(todo, `Start anyway by ${this.actorName(actor)}: starts now and won't be paused for load`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    }
    // Round 9: Start on a snoozed to-do wakes its agents now.
    if (todo.snooze) {
      const woke = await this.wakeNow(this.require(number), { early: actor }, 'agents');
      this.changed();
      return { todo: this.require(number), queued: woke === 'queued' };
    }
    if (!options.anyway && !this.gate.allowsStart()) {
      const queued = this.store.update(number, { state: 'in_progress', loadHold: 'queued', loadHoldSince: this.now() }, this.now());
      this.event(queued, `Queued: ${this.gate.line(this.host.machineName(), this.now()) ?? 'the machine is busy'} · starts when load comes down`);
      this.changed();
      return { todo: queued, queued: true };
    }
    await this.launch(number, actor);
    this.changed();
    return { todo: this.require(number), queued: false };
  }

  /** Creates the Session (first start) or resumes its orchestrator, and marks the to-do in progress. */
  private async launch(number: number, actor: TodoActor | null): Promise<void> {
    const todo = this.require(number);
    const now = this.now();
    // A wake waiting to start (round 9): its message replaces the plain Resume.
    const wake = this.takeWake(number);
    if (!todo.sessionId) {
      const subs = this.store.children(number);
      const handOver: HandOver | undefined = wake ? { note: wake.note, held: wake.held.map(row => row.body) } : undefined;
      const openingPrompt = orchestratorStartText({ ...todo, state: 'in_progress' }, this.attachmentGroups(todo), subs, todo.projectId !== null ? this.host.projectName(todo.projectId) : null, handOver);
      const { sessionId, orchestratorPanelId, prompted } = await this.host.createSession({
        name: `${todo.ref} · ${todo.title}`.slice(0, 120), projectId: todo.projectId, agent: todo.agent, openingPrompt, todoNumber: number,
      });
      if (!prompted && orchestratorPanelId) this.enqueue({ panelId: orchestratorPanelId, text: openingPrompt, todoNumber: number, resumeIfDown: false });
      this.store.transaction(() => {
        this.store.update(number, { sessionId, state: 'in_progress', startedAt: now, lastProgressAt: now, loadHold: null, loadHoldSince: null }, now);
        for (const sub of subs) this.store.update(sub.number, { sessionId }, now);
      });
      this.event(todo, `Started${actor ? ` by ${this.actorName(actor)}` : ''}: its own Session and orchestrator`);
      return;
    }
    const orchestrator = this.orchestratorOf(todo);
    if (orchestrator && await this.host.isPanelDown(orchestrator)) await this.host.resumePanel(orchestrator);
    this.store.update(number, { state: 'in_progress', startedAt: todo.startedAt ?? now, lastProgressAt: now, loadHold: null, loadHoldSince: null }, now);
    if (!orchestrator) return;
    if (!wake) {
      this.enqueue({ panelId: orchestrator, text: resumeText(todo), todoNumber: number, resumeIfDown: true });
      return;
    }
    const held = wake.held.map(row => row.body);
    const text = wake.line ? wakeText(todo, wake.line, wake.note, held, this.attachmentGroups(todo)) : resumeText(todo, { note: wake.note, held });
    this.enqueue({ panelId: orchestrator, text, todoNumber: number, heldIds: wake.held.map(row => row.id), resumeIfDown: true });
  }

  stop(number: number, actor: TodoActor): TodoRecord {
    const todo = this.require(number);
    this.requireOpen(todo, 'stopped');
    const orchestrator = this.orchestratorOf(todo);
    if (orchestrator && MOVING_TODO_STATES.includes(todo.state)) this.enqueue({ panelId: orchestrator, text: stopText(todo), todoNumber: number, resumeIfDown: false });
    const stopped = this.store.update(number, { state: 'stopped', loadHold: null, loadHoldSince: null, ...this.endWake(number, `Stopped by ${this.actorName(actor)}`) }, this.now());
    this.event(stopped, `Stopped by ${this.actorName(actor)}${todo.snooze ? ' (no longer snoozed)' : ''}`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    this.changed();
    return stopped;
  }

  async resume(number: number, actor: TodoActor): Promise<{ todo: TodoRecord; queued: boolean }> {
    const todo = this.require(number);
    this.requireOpen(todo, 'resumed');
    // Round 9: Resume on a snoozed to-do wakes its agents now.
    if (todo.snooze) {
      const woke = await this.wakeNow(todo, { early: actor }, 'agents');
      this.changed();
      return { todo: this.require(number), queued: woke === 'queued' };
    }
    if (!todo.sessionId) return this.start(number, actor);
    if (!this.gate.allowsStart()) {
      const queued = this.store.update(number, { state: 'in_progress', loadHold: 'queued', loadHoldSince: this.now() }, this.now());
      this.event(queued, 'Resume queued: the machine is busy · starts when load comes down');
      this.changed();
      return { todo: queued, queued: true };
    }
    await this.launch(number, actor);
    this.event(todo, `Resumed by ${this.actorName(actor)}`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    this.changed();
    return { todo: this.require(number), queued: false };
  }

  setNeverPause(number: number, on: boolean, actor: TodoActor): TodoRecord {
    const updated = this.store.update(number, { loadOverride: on ? 'never_pause' : null }, this.now());
    this.event(updated, on ? `Never pause turned on by ${this.actorName(actor)}` : `Never pause turned off by ${this.actorName(actor)}`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    this.changed();
    return updated;
  }

  // ── Editing ─────────────────────────────────────────────────────────────

  update(number: number, patch: { title?: string; summary?: string; doneWhen?: string[]; check?: number[]; uncheck?: number[] }, actor: TodoActor): TodoRecord {
    const todo = this.require(number);
    this.requireOpen(todo, 'edited');
    const doneWhen = patch.doneWhen ? patch.doneWhen.map(text => text.trim()).filter(Boolean).map(text => ({ text, met: todo.doneWhen.find(item => item.text === text)?.met ?? false })) : [...todo.doneWhen];
    for (const index of patch.check ?? []) if (doneWhen[index - 1]) doneWhen[index - 1] = { ...doneWhen[index - 1], met: true };
    for (const index of patch.uncheck ?? []) if (doneWhen[index - 1]) doneWhen[index - 1] = { ...doneWhen[index - 1], met: false };
    const title = patch.title?.trim();
    const updated = this.progress(todo, { title: title || undefined, summary: patch.summary, doneWhen });
    const what = [title && title !== todo.title ? `renamed to “${title}”` : '', patch.summary !== undefined ? 'summary edited' : '', patch.doneWhen ? 'done-when edited' : '',
      ...(patch.check ?? []).map(index => doneWhen[index - 1] ? `checked “${doneWhen[index - 1].text}”` : ''), ...(patch.uncheck ?? []).map(index => doneWhen[index - 1] ? `unchecked “${doneWhen[index - 1].text}”` : '')].filter(Boolean);
    if (what.length > 0) this.event(updated, `${what.join(', ')} by ${this.actorName(actor)}`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    this.changed();
    return updated;
  }

  // ── Attachments ─────────────────────────────────────────────────────────

  /** `machine`: another machine, which holds the file. `addedBy`: who linked what Pane attaches here. */
  attach(number: number, input: { target: string; kind?: string; label?: string; note?: string; machine?: string; source?: TodoAttachmentSource; addedBy?: string }, actor: TodoActor): TodoAttachment {
    const todo = this.require(number);
    const target = input.target.trim();
    if (!target) throw new PaneError('ERR_TODO_ATTACH_TARGET', 'Nothing to attach: the file or URL is empty. Nothing changed.', `Pass a file path or URL: runpane todos attach ${todo.ref} <file|url>.`);
    const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(target) && !target.startsWith('file://');
    const path = target.startsWith('file://') ? decodeURIComponent(target.slice('file://'.length)) : target;
    const pane = input.source && input.source !== 'attached' ? 'Pane' : undefined;
    const attachment = this.store.attach({
      todoNumber: number, kind: attachmentKindOf(path, input.kind), target: isUrl ? target : path, machine: isUrl ? undefined : input.machine ?? this.host.machineName(), elsewhere: !isUrl && input.machine !== undefined,
      label: input.label?.trim() || labelOf(path), note: input.note?.trim() || undefined, addedBy: input.addedBy ?? pane ?? this.actorName(actor),
      addedByTab: actor.kind === 'agent' ? actor.panelId : undefined, source: input.source ?? 'attached', now: this.now(),
    });
    this.progress(todo);
    const how = { attached: '', pr: ' (its PR)', approval: ' (from an approval)', opened: ' (opened beside you)' }[attachment.source];
    const by = pane ?? attachment.addedBy;
    this.event(todo, `${by === 'you' ? 'You' : by} attached ${attachment.kind}: ${attachment.label}${how}`, actor.kind === 'person' ? 'person' : attachment.source === 'attached' ? 'agent' : 'pane', by);
    this.changed();
    return attachment;
  }

  detach(number: number, attachmentId: number, actor: TodoActor): void {
    const todo = this.require(number);
    const attachment = this.store.attachment(attachmentId);
    // oxlint-disable-next-line pane/no-bare-todo-number -- main's to-do service reads only this machine's database, so every to-do number here is this machine's.
    if (!attachment || attachment.todoNumber !== number || !this.store.detach(attachmentId, this.now())) {
      throw new PaneError('ERR_TODO_ATTACHMENT', `${todo.ref} has no attachment ${attachmentId}. Nothing changed.`, `Run runpane todos show ${todo.ref} to see its attachments and their ids.`);
    }
    this.progress(todo);
    this.event(todo, `${this.actorName(actor)} detached ${attachment.label}`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    this.changed();
  }

  /** Pane attaches what it can see: a PR, an approval's files, a page opened beside you. Repeats are skipped. */
  autoAttach(number: number, target: string, source: Exclude<TodoAttachmentSource, 'attached'>, label?: string, origin: { addedBy?: string; machine?: string } = {}): void {
    const todo = this.store.get(number);
    if (!todo || !isOpenTodoState(todo.state) || this.store.hasTarget(number, target, origin.machine !== undefined)) return;
    this.attach(number, { target, source, label, ...origin, kind: source === 'pr' ? 'pr' : undefined }, { kind: 'agent' });
  }

  /** The open to-dos a tab works on: assigned to it, or orchestrated by it. */
  todosOfPanel(panelId: string): TodoRecord[] {
    return this.store.listOpen().filter(todo => todo.assignee?.panelId === panelId || (todo.parentNumber === null && this.orchestratorOf(todo) === panelId));
  }

  /**
   * The to-do a question is about (D-408): `--todo T-n` when given, which must exist and be open;
   * else the one open to-do the asking tab is assigned to, if exactly one.
   */
  todoLinkFor(panelId: string | undefined, explicit: string | undefined): NotifyTodoLink | undefined {
    let todo: TodoRecord | undefined;
    if (explicit) {
      const number = parseTodoRef(explicit);
      todo = number === null ? undefined : this.store.get(number);
      if (!todo) throw notFound(explicit);
      this.requireOpen(todo, 'asked about');
    } else if (panelId) {
      todo = this.soleTodoOfPanel(panelId);
    }
    if (!todo) return undefined;
    this.progress(todo);
    this.changed();
    return this.linkOf(todo);
  }

  /** A to-do's link on a card: its number here, with this machine's install id (T-51). */
  linkOf(todo: Pick<TodoRecord, 'number' | 'title'>, kind?: NotifyTodoLink['kind']): NotifyTodoLink {
    const link: NotifyTodoLink = { number: todo.number, title: todo.title };
    if (kind) link.kind = kind;
    const installId = this.host.installId?.();
    if (installId) link.installId = installId;
    return link;
  }

  /**
   * `runpane report --todo T-n` on the machine the reporting tab runs on (T-51, D-4). This machine
   * can't tell whether the tab's Pane belongs to a Session on another machine: that membership is
   * recorded only there. So it checks the to-do only when it can tell the report is its own: the Pane
   * is in a Session here (`inLocalSession`), or the to-do is assigned to this tab. Then a number with no
   * open to-do is refused, as before (D-408), and `recordReportTodo` records progress once the report is
   * accepted. Otherwise nothing is recorded on its own to-dos, and the Session's machine resolves the
   * number against its to-dos (D-1 C). Checking writes nothing either way.
   */
  checkReportTodo(panelId: string, explicit: string, inLocalSession: boolean): ReportTodoCheck {
    const number = parseTodoRef(explicit);
    if (number === null) throw notFound(explicit);
    const own = this.store.get(number);
    if (inLocalSession || own?.assignee?.panelId === panelId) {
      if (!own) throw notFound(explicit);
      this.requireOpen(own, 'asked about');
      return { todoNumber: own.number };
    }
    return {
      warning: `${todoRef(number)} was not checked on this machine: this tab's Pane is in no Session here, so the machine whose Session it is in reads ${todoRef(number)} as its own to-do. Nothing was recorded on this machine's to-dos.`,
    };
  }
  /**
   * The report passed every check and was stored: progress on the to-do `checkReportTodo` found (T-51 review F-2).
   * A refused report never gets here, so it never resets the supervisor's clock.
   */
  recordReportTodo(check: ReportTodoCheck): void {
    // oxlint-disable-next-line pane/no-bare-todo-number -- main's to-do service reads only this machine's database, so every to-do number here is this machine's.
    const todo = check.todoNumber === undefined ? undefined : this.store.get(check.todoNumber);
    if (!todo || !isOpenTodoState(todo.state)) return;
    this.progress(todo);
    this.changed();
  }


  /** The one open to-do a tab is assigned to, if exactly one (unlinked questions link to it). */
  soleTodoOfPanel(panelId: string): TodoRecord | undefined {
    const assigned = this.store.listOpen().filter(todo => todo.assignee?.panelId === panelId);
    if (assigned.length === 1) return assigned[0];
    if (assigned.length > 1) return undefined;
    const orchestrated = this.todosOfPanel(panelId).filter(todo => todo.parentNumber === null);
    return orchestrated.length === 1 ? orchestrated[0] : undefined;
  }

  /** A commit or push landed in a Pane: progress for the to-dos working there. */
  noteProgressForPane(paneId: string): void {
    for (const todo of this.store.listOpen()) {
      if (!MOVING_TODO_STATES.includes(todo.state)) continue;
      const owner = todo.parentNumber === null ? todo : this.store.get(todo.parentNumber);
      const session = owner?.sessionId ? this.host.session(owner.sessionId) : null;
      if (todo.assignee?.paneId === paneId || session?.paneIds.includes(paneId)) this.progress(todo);
    }
  }

  onPanelOpened(panelId: string, target: string): void {
    for (const todo of this.todosOfPanel(panelId)) this.autoAttach(todo.number, target, 'opened');
  }

  onPr(paneId: string, pr: { url: string; number: number; title?: string }): void {
    for (const todo of this.store.listOpen()) {
      const owner = todo.parentNumber === null ? todo : this.store.get(todo.parentNumber);
      const assigned = todo.assignee?.paneId === paneId;
      const inSession = todo.parentNumber === null && owner?.sessionId && this.host.session(owner.sessionId)?.paneIds.includes(paneId);
      if (assigned || inSession) this.autoAttach(todo.number, pr.url, 'pr', `#${pr.number}${pr.title ? ` ${pr.title}` : ''}`);
    }
  }

  // ── Assigning ───────────────────────────────────────────────────────────

  assign(number: number, panelId: string | null, actor: TodoActor): TodoRecord {
    const todo = this.require(number);
    this.requireOpen(todo, 'assigned');
    const info = panelId ? this.host.panel(panelId) : null;
    if (panelId && !info) throw new PaneError('ERR_TODO_ASSIGN_TAB', `There is no tab ${panelId} in Pane. ${todo.ref} was not assigned.`, 'Pass a tab id from runpane panels list --json.');
    const startsSub = todo.state === 'todo' && todo.parentNumber !== null;
    const updated = this.progress(todo, {
      assignee: panelId ? { panelId, paneId: info?.paneId, name: info?.name ?? 'agent' } : null,
      state: startsSub ? 'in_progress' : undefined, startedAt: startsSub ? this.now() : undefined,
    });
    this.event(updated, panelId ? `Assigned to ${info?.name ?? panelId} by ${this.actorName(actor)}` : `Back with the orchestrator (${this.actorName(actor)})`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    if (panelId && panelId !== this.orchestratorOf(todo)) {
      const parent = todo.parentNumber !== null ? this.store.get(todo.parentNumber) : undefined;
      this.enqueue({ panelId, text: assignedText(updated, parent, this.attachmentGroups(updated)), todoNumber: number, resumeIfDown: false });
    }
    this.changed();
    return updated;
  }

  // ── The chat ────────────────────────────────────────────────────────────

  /**
   * A message on a to-do. From you, it is typed into the agent working it when that tab is idle.
   * From an agent, it is a short reply (at most 2,000 characters); from the requester's tab it is a
   * reply to the to-do's orchestrator; with `escalate`, the requester passes the question to you.
   */
  async comment(number: number, body: string, actor: TodoActor, options: TodoCommentOptions = {}): Promise<TodoActivity> {
    const todo = this.require(number);
    const text = body.trim();
    if (!text) throw new PaneError('ERR_TODO_COMMENT_EMPTY', 'The message is empty. Nothing was sent.', `Pass the text: runpane todos comment ${todo.ref} "…".`);
    if (actor.kind === 'person') {
      const reply = options.replyTo === undefined ? null : this.replyTarget(todo, options.replyTo);
      const target = reply?.target ?? this.chatTarget(todo, options.toOrchestrator);
      const message = this.store.addActivity({
        todoNumber: number, kind: 'message', authorKind: 'person', authorName: 'you', body: text, toTab: target.panelId ?? undefined,
        toName: target.panelId ? target.name : undefined, replyTo: options.replyTo, now: this.now(),
      });
      if (reply?.gone) this.event(todo, `${reply.gone}’s tab is closed; sent to the orchestrator`);
      // Snoozed (round 9): held, undelivered, until it wakes; then it goes inside the wake message.
      if (target.panelId && !this.holdsComments(number)) this.enqueue({ panelId: target.panelId, text: personChatText(todo, text), todoNumber: number, activityId: message.id, resumeIfDown: true });
      const moving = this.holdsComments(number) ? todo : this.commentAnswersWaiting(todo, text);
      this.progress(moving);
      this.changed();
      void this.flush();
      return message;
    }
    if (text.length > TODO_AGENT_REPLY_MAX) {
      throw new PaneError('ERR_TODO_REPLY_TOO_LONG', `That reply is ${text.length} characters; a to-do's chat takes at most ${TODO_AGENT_REPLY_MAX}. Nothing was posted.`, 'Summarise it in a few sentences: the person reads the full turn in the Session chat.');
    }
    const name = this.actorName(actor);
    const orchestrator = this.orchestratorOf(todo.parentNumber !== null ? this.store.get(todo.parentNumber) ?? todo : todo);
    const fromRequester = todo.requester.kind === 'orchestrator' && actor.panelId !== undefined && actor.panelId === todo.requester.panelId;
    if (options.escalate && options.card && !fromRequester) {
      // Card fields only shape a card for the person, which only the requester's tab raises (review F-2).
      throw new PaneError(
        'ERR_TODO_ESCALATE_NOT_REQUESTER',
        `Only the tab that asked for ${todo.ref} (${todo.requester.kind === 'orchestrator' ? todo.requester.name : 'the person'}) can escalate it to the person with a card, so nothing was posted and no card was raised.`,
        `From the requester's tab, run runpane todos comment ${todo.ref} "<why>" --escalate with the card flags; from here, post it without --escalate and the card flags: runpane todos comment ${todo.ref} "<text>".`,
      );
    }
    if (fromRequester && options.escalate) {
      const asked = this.store.activity(number).reverse().find(row => row.kind === 'event' && row.body.startsWith(ASKED_REQUESTER));
      // Checked before anything is stored: a refused card leaves no message behind.
      const card = todoQuestionCard({
        question: asked?.body.slice(ASKED_REQUESTER.length) ?? text, card: options.card,
        escalation: { by: todo.requester.name, text },
      });
      options.warnings?.push(...card.warnings);
      const message = this.store.addActivity({ todoNumber: number, kind: 'message', authorKind: 'requester', authorName: todo.requester.name, authorTab: actor.panelId, body: text, now: this.now() });
      this.raiseQuestion(todo, card, orchestrator ?? undefined);
      this.progress(todo);
      this.changed();
      return message;
    }
    const message = this.store.addActivity({
      todoNumber: number, kind: 'message', authorKind: fromRequester ? 'requester' : 'agent', authorName: fromRequester ? todo.requester.name : name,
      authorTab: actor.panelId, body: text, chatRef: options.chatRef ?? (actor.panelId ? { panelId: actor.panelId } : undefined),
      // The agent's answer threads under your newest reply to it, while that reply is unanswered.
      replyTo: actor.panelId ? this.store.openReplyTo(number, actor.panelId) ?? undefined : undefined, now: this.now(),
    });
    // From any tab other than the to-do's own orchestrator, the reply reaches that orchestrator.
    if (orchestrator && actor.panelId !== orchestrator) {
      this.enqueue({ panelId: orchestrator, text: requesterReplyText(todo, fromRequester ? todo.requester.name : name, text), todoNumber: number, resumeIfDown: true });
    }
    this.progress(todo);
    this.changed();
    return message;
  }

  /**
   * Your comment on a to-do waiting on you is your answer (T-20): a review goes back to In progress (as Ask for
   * changes would), and its own waiting cards (the review, a stuck card, its orchestrator's question) close with your
   * words, so it reads Working again. Sub-to-dos' cards and a reminder card are left to be answered themselves.
   */
  private commentAnswersWaiting(todo: TodoRecord, text: string): TodoRecord {
    const reminderCard = this.store.wake(todo.number)?.reminderCardId ?? null;
    // Only cards linked to the to-do: a permission prompt asked in its Session waits for the person's own answer.
    // oxlint-disable-next-line pane/no-bare-todo-number -- main's to-do service reads only this machine's database, so every to-do number here is this machine's.
    const cards = this.store.waitingApprovals().filter(approval => approval.linked && approval.todoNumber === todo.number && approval.id !== reminderCard);
    if (todo.state !== 'in_review' && cards.length === 0 && todo.stuckCardId === null) return todo;
    const words = text.length > 300 ? `${text.slice(0, 299)}…` : text;
    // An agent waiting on its question gets this line as its answer; the comment itself also reaches the orchestrator's tab.
    const why = `Answered by your comment in the to-do's chat: ${words}`;
    for (const card of cards) this.host.closeCard(card.id, why);
    if (todo.stuckCardId && !cards.some(card => card.id === todo.stuckCardId)) this.host.closeCard(todo.stuckCardId, why);
    const reopened = todo.state === 'in_review';
    const patch: TodoPatch = { stuckCardId: null };
    if (reopened) patch.state = 'in_progress';
    const moved = this.store.update(todo.number, patch, this.now());
    if (reopened) this.event(moved, 'You commented, so the review is reopened: back to In progress', 'person', 'you');
    return moved;
  }

  /**
   * Who a reply under activity row `replyTo` goes to: the agent that wrote the card, typed into its own tab; on your own
   * card, whoever that card went to; on the requester's, the orchestrator. A closed tab falls back to the orchestrator.
   * Only a tab in the to-do's own Session, or a sub-to-do's assignee, can receive one.
   */
  private replyTarget(todo: TodoRecord, replyTo: number): ReplyTarget {
    const row = this.store.activityRow(replyTo);
    const refuse = (why: string) => new PaneError('ERR_TODO_REPLY_TARGET', `That reply can’t be sent: ${why}. Nothing was sent.`, `Reply under a card on ${todo.ref}’s own page, or leave a comment instead.`);
    // oxlint-disable-next-line pane/no-bare-todo-number -- main's to-do service reads only this machine's database, so every to-do number here is this machine's.
    if (!row || row.todoNumber !== todo.number) throw refuse(`the card it answers isn’t on ${todo.ref}`);
    const orchestrator: ReplyTarget = { target: this.chatTarget(todo, true) };
    const tab = row.authorKind === 'agent' ? row.authorTab : row.authorKind === 'person' ? row.toTab : undefined;
    if (!tab) return row.authorKind === 'person' ? { target: this.chatTarget(todo) } : orchestrator;
    const info = this.host.panel(tab);
    if (!info) return { target: orchestrator.target, gone: row.authorKind === 'agent' ? row.authorName : row.toName ?? 'its agent' };
    const owner = todo.parentNumber !== null ? this.store.get(todo.parentNumber) ?? todo : todo;
    const inSession = owner.sessionId !== null && info.sessionId === owner.sessionId;
    if (!inSession && tab !== todo.assignee?.panelId) throw refuse(`${info.name}’s tab isn’t in ${todo.ref}’s Session`);
    return { target: { panelId: tab, name: row.authorKind === 'agent' ? row.authorName : row.toName ?? info.name, kind: tab === orchestrator.target.panelId ? 'orchestrator' : 'assignee' } };
  }

  /**
   * The orchestrator asks: its requester first, or you when the requester is you or gone. Asking an agent
   * requester is plain text typed into its tab, never an approval: Approvals are only for asking a person.
   * `card` is the approval card's fields (T-147), checked as notify checks them, used only when the question
   * comes to you; given for an agent requester, they are ignored with a warning.
   */
  async ask(number: number, question: string, actor: TodoActor, card: TodoQuestionCard = {}): Promise<{ routedTo: 'requester' | 'person'; approvalId?: string; warnings: string[] }> {
    const todo = this.require(number);
    const text = question.trim();
    if (!text) throw new PaneError('ERR_TODO_ASK_EMPTY', 'The question is empty. Nothing was asked.', `Pass it: runpane todos ask ${todo.ref} "…".`);
    const owner = todo.parentNumber !== null ? this.store.get(todo.parentNumber) ?? todo : todo;
    const requester = owner.requester;
    const requesterSession = requester.sessionId ? this.host.session(requester.sessionId) : null;
    const requesterTab = requester.kind === 'orchestrator' && requesterSession && !requesterSession.archived ? requester.panelId ?? requesterSession.orchestratorPanelId : null;
    if (requesterTab) {
      const warnings = hasCardFields(card)
        ? [`The question goes to ${requester.name} as text in its tab, not as an approval, so --title, --context, --choices and --questions were ignored. Card fields apply only when a question reaches the person: on todos comment --escalate, or todos ask when the requester is the person.`]
        : [];
      this.progress(todo);
      this.store.addActivity({ todoNumber: number, kind: 'event', authorKind: 'agent', authorName: this.actorName(actor), body: `${ASKED_REQUESTER}${text}`, now: this.now() });
      this.enqueue({ panelId: requesterTab, text: requesterQuestionText(todo, text), todoNumber: number, resumeIfDown: true });
      this.changed();
      return { routedTo: 'requester', warnings };
    }
    const built = todoQuestionCard({ question: text, card, fallbackContext: requester.kind === 'orchestrator' ? `${requester.name} is gone, so this comes to you.` : undefined });
    this.progress(todo);
    const id = this.raiseQuestion(todo, built, actor.kind === 'agent' ? actor.panelId : undefined);
    this.changed();
    return { routedTo: 'person', approvalId: id, warnings: built.warnings };
  }

  private raiseQuestion(todo: TodoRecord, card: TodoQuestionCardResult, askerPanelId: string | undefined): string {
    const id = randomUUID();
    const question = card.summarySections.find(section => section.heading === 'The question')?.text ?? card.title;
    this.event(todo, `Asked you: ${question}`);
    void this.host.ask({
      id, title: card.title, context: card.context, choices: [], options: card.choices, questions: card.questions, links: card.links,
      summarySections: card.summarySections.length ? card.summarySections : undefined, todo, kind: 'question', askerPanelId,
    })
      .then(result => this.onQuestionAnswered(todo.number, result, askerPanelId))
      .catch(error => this.host.log(`[Todos] ${todo.ref} question failed`, error));
    return id;
  }

  /**
   * The person answered a to-do question. Pane's own waiter took the answer, so the queue types it
   * nowhere: send it to the tab that asked, or, when no tab asked (the CLI), to the to-do's orchestrator.
   */
  private onQuestionAnswered(number: number, result: NotifyResult, askerPanelId: string | undefined): void {
    const todo = this.store.get(number);
    if (!todo) return;
    const answer = questionAnswerText(result);
    if (answer === null) return;
    this.progress(todo);
    this.event(todo, `You answered: ${answer}`, 'person', 'you');
    const to = askerPanelId ?? this.orchestratorOf(todo.parentNumber !== null ? this.store.get(todo.parentNumber) ?? todo : todo);
    if (to) this.enqueue({ panelId: to, text: personMessageText(todo, `Answer to your question: ${answer}`), todoNumber: number, resumeIfDown: true });
    this.changed();
  }

  /** Approvals changed: attach linked approvals' files, log answers, and refresh statuses. */
  onApprovalsChanged(items: readonly NotifyItem[]): void {
    for (const item of items) {
      // Only this machine's cards: another machine's to-dos are its own.
      if (item.machineId !== undefined && item.machineId !== 'local') continue;
      if (item.todo) this.onApprovalItem(item);
    }
    this.changed();
  }

  /** An approval linked to a to-do changed (asked by an agent with --todo, or answered anywhere). */
  onApprovalItem(item: NotifyItem): void {
    const number = item.todo?.number;
    if (number === undefined) return;
    const todo = this.store.get(number);
    if (!todo) return;
    // An answer is progress; Pane's own cards log theirs where they're handled.
    if (item.state === 'answered' && !keptUnread(item) && !this.answered.has(item.id) && (item.resolvedAt ?? 0) >= this.startedAt && item.todo?.kind === undefined) {
      this.answered.add(item.id);
      this.progress(todo);
      const qn = /^Q-\d+/.exec(item.title)?.[0];
      this.event(todo, `You answered ${qn ?? 'its question'}: ${item.answerSummary ?? 'answered'}`, 'person', 'you');
    }
    // Pane attaches the files on an approval linked to the to-do.
    for (const link of item.links ?? []) {
      const target = linkTarget(link);
      if (target === undefined) continue;
      this.autoAttach(number, target, 'approval', link.label, { addedBy: linkAdded(item, link).by, machine: 'path' in link ? link.machine : undefined });
    }
    this.changed();
  }

  // ── Review, done, drop ──────────────────────────────────────────────────

  async review(number: number, options: { summary?: string; noAttachments?: string }, actor: TodoActor): Promise<{ todo: TodoRecord; approvalId: string; warnings?: string[] }> {
    const todo = this.require(number);
    this.requireOpen(todo, 'sent for review');
    const count = this.attachmentCount(todo);
    if (count === 0 && !options.noAttachments?.trim()) {
      throw new PaneError('ERR_TODO_REVIEW_NO_ATTACHMENTS', `${todo.ref} has no attachments, so there is nothing for the person to review. Nothing was sent.`,
        `Attach what you are asking them to review (runpane todos attach ${todo.ref} <file|url>), or pass --no-attachments "<why>".`);
    }
    // References only (T-154): each file once, the plan, PR and explainer first, at most five (T-157); "+N more" opens the to-do.
    const { links, more } = reviewLinks(this.attachmentGroups(todo), REVIEW_REFERENCES_MAX);
    // Asking again replaces the open review card, so one waits (T-19).
    const reviewTitle = `Review ${todo.ref}: `;
    for (const open of this.store.waitingApprovals()) {
      // oxlint-disable-next-line pane/no-bare-todo-number -- main's to-do service reads only this machine's database, so every to-do number here is this machine's.
      if (open.linked && open.todoNumber === number && open.title.startsWith(reviewTitle)) this.host.closeCard(open.id, 'Replaced by a newer review request');
    }
    const id = randomUUID();
    // The subtitle is the agent's summary; the attachments show as References, never listed in it.
    const context = [options.summary?.trim(), count === 0 ? `No attachments: ${options.noAttachments?.trim()}` : undefined].filter(Boolean).join('\n\n') || undefined;
    const updated = this.progress(todo, { state: 'in_review', ...this.endWake(number, `${this.actorName(actor)} asked for your review`) });
    this.event(updated, `${this.actorName(actor)} asked for your review${options.summary ? `: ${options.summary.trim()}` : ''}`, 'agent', this.actorName(actor));
    this.notifyRequester(updated, 'review');
    void this.host.ask({ id, title: `Review ${todo.ref}: ${todo.title}`, context, choices: ['Accept', 'Ask for changes'], links, moreAttachments: more, todo: updated, kind: 'review' })
      .then(result => this.onReviewAnswered(number, result))
      .catch(error => this.host.log(`[Todos] ${todo.ref} review failed`, error));
    this.changed();
    // Posted anyway; the agent hears what would make the card decidable on its own (T-157).
    const warnings = checkReviewSummary(options.summary);
    return warnings.length ? { todo: updated, approvalId: id, warnings } : { todo: updated, approvalId: id };
  }

  private onReviewAnswered(number: number, result: NotifyResult): void {
    const todo = this.store.get(number);
    if (!todo || todo.state !== 'in_review') return;
    const pick = 'answer' in result ? result.answer : 'reply' in result ? result.picks?.[0] ?? null : null;
    const note = 'answer' in result ? result.note ?? '' : 'reply' in result ? result.reply : '';
    const orchestrator = this.orchestratorOf(todo.parentNumber !== null ? this.store.get(todo.parentNumber) ?? todo : todo);
    if (pick === 'Accept') {
      const accepted = this.progress(todo, { state: 'accepted', acceptedAt: this.now() });
      this.event(accepted, 'You accepted it. The orchestrator wraps up, then marks it done.', 'person', 'you');
      if (orchestrator) this.enqueue({ panelId: orchestrator, text: acceptedText(accepted), todoNumber: number, resumeIfDown: true });
    } else if (pick === 'Ask for changes' || 'reply' in result) {
      const back = this.progress(todo, { state: 'in_progress' });
      this.event(back, `You asked for changes${note ? `: ${note}` : ''}`, 'person', 'you');
      if (orchestrator) this.enqueue({ panelId: orchestrator, text: changesText(back, note), todoNumber: number, resumeIfDown: true });
    } else {
      return;
    }
    this.changed();
    void this.flush();
  }

  /**
   * Marks a to-do done. A sub-to-do: any time. A top-level to-do by an agent: only after your
   * Accept, or with --person-said quoting you. You can always mark one done.
   */
  done(number: number, options: { personSaid?: string }, actor: TodoActor): TodoRecord {
    const todo = this.require(number);
    this.requireOpen(todo, 'marked done');
    const personSaid = options.personSaid?.trim();
    if (actor.kind === 'agent' && todo.parentNumber === null && todo.state !== 'accepted' && !personSaid) {
      throw new PaneError('ERR_TODO_DONE_NEEDS_REVIEW', `${todo.ref} is a top-level to-do the person hasn't accepted, so an agent can't mark it done. Nothing changed.`,
        `Ask for review with runpane todos review ${todo.ref}; after they Accept, wrap up and run runpane todos done ${todo.ref}. If they told you to close it, pass --person-said "<their words>".`);
    }
    const done = this.store.update(number, { state: 'done', closedAt: this.now(), loadHold: null, loadHoldSince: null, stuckSince: null, ...this.endWake(number, `Done · marked by ${this.actorName(actor)}`) }, this.now());
    if (personSaid) this.store.addActivity({ todoNumber: number, kind: 'message', authorKind: 'agent', authorName: this.actorName(actor), body: `Marked done because you said: “${personSaid}”`, now: this.now() });
    this.event(done, `Done · marked by ${this.actorName(actor)}`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    if (todo.parentNumber !== null) {
      const parent = this.store.get(todo.parentNumber);
      if (parent) {
        this.event(parent, `Sub-to-do ${todo.ref} done: ${todo.title}`);
        this.progress(parent);
      }
    } else {
      this.notifyRequester(done, 'done');
    }
    this.changed();
    return done;
  }

  drop(number: number, options: { reason?: string }, actor: TodoActor): TodoRecord {
    const todo = this.require(number);
    this.requireOpen(todo, 'dropped');
    const dropped = this.store.update(number, { state: 'dropped', closedAt: this.now(), loadHold: null, loadHoldSince: null, ...this.endWake(number, `Dropped by ${this.actorName(actor)}`) }, this.now());
    this.event(dropped, `Dropped by ${this.actorName(actor)}${options.reason ? `: ${options.reason}` : ''}`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    if (todo.parentNumber === null) {
      this.notifyRequester(dropped, 'dropped');
      const orchestrator = this.orchestratorOf(todo);
      if (orchestrator && MOVING_TODO_STATES.includes(todo.state) && actor.kind === 'person') this.enqueue({ panelId: orchestrator, text: personMessageText(todo, `Dropped ${todo.ref}${options.reason ? `: ${options.reason}` : ''}. Stop work on it after your current step.`), todoNumber: number, resumeIfDown: false });
    } else {
      const parent = this.store.get(todo.parentNumber);
      if (parent) this.event(parent, `Sub-to-do ${todo.ref} dropped`);
    }
    this.changed();
    return dropped;
  }

  /** Archive: the to-do's own Session's Panes, with Pane archive's checks. Skips and names what's at risk. */
  async archive(number: number, actor: TodoActor): Promise<{ archived: string[]; kept: Array<{ name: string; reason: string }>; sessionArchived: boolean }> {
    const todo = this.require(number);
    if (isOpenTodoState(todo.state) && todo.state !== 'accepted') {
      throw new PaneError('ERR_TODO_ARCHIVE_OPEN', `${todo.ref} is still open, so its Panes weren't archived.`, `Mark it done or drop it first (runpane todos done ${todo.ref} or drop ${todo.ref}).`);
    }
    if (todo.parentNumber !== null || !todo.sessionId) {
      this.event(todo, 'Nothing to archive: a sub-to-do’s Panes belong to its parent’s Session.');
      return { archived: [], kept: [], sessionArchived: false };
    }
    const result = await this.host.archiveSessionPanes(todo.sessionId);
    const kept = result.kept.map(pane => `${pane.name}: ${pane.reason}`).join('; ');
    this.event(todo, `Archived ${result.archived.length} Pane${result.archived.length === 1 ? '' : 's'}.${kept ? ` Kept ${kept}.` : ''}${result.sessionArchived ? ' The Session is archived.' : ''}`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    this.changed();
    return result;
  }

  async reopen(number: number, actor: TodoActor): Promise<TodoRecord> {
    const todo = this.require(number);
    if (todo.sessionId && todo.parentNumber === null) await this.host.restoreSession(todo.sessionId);
    const reopened = this.store.update(number, { state: 'stopped', closedAt: null }, this.now());
    this.event(reopened, `Reopened by ${this.actorName(actor)}. Press Resume to carry it on.`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    this.changed();
    return reopened;
  }

  private notifyRequester(todo: TodoRecord, update: RequesterUpdate): void {
    if (todo.parentNumber !== null || todo.requester.kind !== 'orchestrator') return;
    const session = todo.requester.sessionId ? this.host.session(todo.requester.sessionId) : null;
    if (!session || session.archived) return;
    const tab = todo.requester.panelId ?? session.orchestratorPanelId;
    if (tab) this.enqueue({ panelId: tab, text: requesterUpdateText(todo, update), todoNumber: todo.number, resumeIfDown: false });
  }

  /**
   * Before an agent start (panes create, panels create, agents start): refused with machine_busy
   * while the gate holds when the caller works in a to-do's Session or names a to-do. Returns how
   * to assign the new tab to the named to-do once it exists.
   */
  beforeAgentStart(callerPanelId: string | undefined, todoArg: string | undefined): { assign: (panelId: string) => void } | undefined {
    const number = todoArg ? parseTodoRef(todoArg) : null;
    if (todoArg && (number === null || !this.store.get(number))) throw notFound(todoArg);
    const sessionId = callerPanelId ? this.host.panel(callerPanelId)?.sessionId ?? null : null;
    this.checkAgentStart(sessionId, number, callerPanelId ?? null);
    if (number === null) return undefined;
    return {
      assign: panelId => {
        try {
          this.assign(number, panelId, { kind: 'agent', panelId: callerPanelId });
        } catch (error) {
          this.host.log(`[Todos] assigning ${todoRef(number)} failed`, error instanceof Error ? error : String(error));
        }
      },
    };
  }

  /** `agents start --todo T-n` and agent starts from a to-do's Session: refused while the gate holds. */
  checkAgentStart(sessionId: string | null, todoNumber: number | null, callerPanelId: string | null): void {
    const inTodoSession = sessionId !== null && this.store.inSession(sessionId).some(todo => isOpenTodoState(todo.state));
    if (!inTodoSession && todoNumber === null) return;
    if (this.gate.allowsStart()) return;
    if (todoNumber !== null) {
      const todo = this.store.get(todoNumber);
      if (todo && isOpenTodoState(todo.state)) this.store.update(todoNumber, { loadHold: 'queued', loadHoldSince: this.now(), state: todo.state === 'todo' ? 'in_progress' : todo.state }, this.now());
      this.changed();
    }
    if (callerPanelId) this.busyRefused.add(callerPanelId);
    const line = this.gate.line(this.host.machineName(), this.now()) ?? `${this.host.machineName()} is busy`;
    throw new PaneError('ERR_MACHINE_BUSY', `machine_busy: ${line}, so Pane is holding new agents for to-dos. No agent was started.`, 'Wait: Pane types "Capacity is back" into your tab when load comes down, then start it again.');
  }

  // ── Delivery ────────────────────────────────────────────────────────────

  private enqueue(entry: OutboxEntry): void {
    this.outbox.push(entry);
  }

  /** Types queued messages into tabs that are idle with no unsent text; leaves the rest queued. */
  async flush(): Promise<void> {
    if (this.flushing) {
      // A flush asked for while one runs waits for it, then runs once more.
      this.flushAgain ??= this.flushing.then(() => {
        this.flushAgain = null;
        return this.flush();
      });
      return this.flushAgain;
    }
    this.flushing = this.flushOnce();
    try {
      await this.flushing;
    } finally {
      this.flushing = null;
    }
  }

  private async flushOnce(): Promise<void> {
    const tried = new Set<string>();
    for (const entry of [...this.outbox]) {
      if (!this.active()) return;
      // A comment queued before a snooze waits for the wake message too (round 9).
      if (entry.activityId !== undefined && this.holdsComments(entry.todoNumber)) continue;
      if (tried.has(entry.panelId)) continue;
      tried.add(entry.panelId);
      // One tab that can't take a message never stops the others, or the ticks after delivery (F-4).
      try {
        await this.deliver(entry);
      } catch (error) {
        this.host.log(`[Todos] delivery to ${entry.panelId} failed`, error instanceof Error ? error : String(error));
        this.resumeFailed(entry, 'it failed to restart');
      }
    }
  }

  private async deliver(entry: OutboxEntry): Promise<void> {
    if (!this.host.panel(entry.panelId)) {
      this.settleUndelivered(entry, 'its tab closed');
      return;
    }
    if (entry.unsupported && this.now() < entry.unsupported.retryAt) return;
    if (await this.host.isPanelDown(entry.panelId)) {
      if (entry.staged) return this.settleUndelivered(entry, 'the agent exited before confirming delivery');
      if (!entry.resumeIfDown || !this.gate.allowsStart() || !this.active()) return;
      // Resume before delivery: the asker's tab is down after a restart.
      if (await this.host.resumePanel(entry.panelId)) this.resumeFailures.delete(entry.panelId);
      else this.resumeFailed(entry, 'it would not restart');
      return;
    }
    if (!entry.staged && (this.host.isMidTurn(entry.panelId) || await this.host.hasUnsentText(entry.panelId))) return;
    if (!this.active()) return;
    const result = await this.host.typeIntoTab(entry.panelId, entry.text, entry.staged ?? false);
    if (result === 'staged') {
      entry.staged = true;
      return;
    }
    if (result === 'busy') return;
    if (result === 'unconfirmed') return this.settleUndelivered(entry, 'check the tab before sending again');
    if (result === 'unsupported') {
      // A starting agent may need time to draw its first prompt.
      const tries = (entry.unsupported?.tries ?? 0) + 1;
      if (tries < 3) {
        entry.unsupported = { tries, retryAt: this.now() + tries * SETTLE_MS };
        return;
      }
    }
    if (result !== 'delivered') {
      this.settleUndelivered(entry, result === 'gone' ? 'its tab closed' : 'it takes no typed messages');
      return;
    }
    this.outbox.splice(this.outbox.indexOf(entry), 1);
    if (entry.activityId !== undefined) this.store.markDelivered(entry.activityId, this.now());
    for (const id of entry.heldIds ?? []) this.store.markDelivered(id, this.now());
    if (entry.activityId !== undefined || entry.heldIds !== undefined) this.changed();
  }

  /** A tab that fails to restart keeps its message for a few tries, then the to-do says it couldn't reach it. */
  private resumeFailed(entry: OutboxEntry, why: string): void {
    const failures = (this.resumeFailures.get(entry.panelId) ?? 0) + 1;
    this.resumeFailures.set(entry.panelId, failures);
    if (failures < RESUME_TRIES) return;
    this.resumeFailures.delete(entry.panelId);
    this.settleUndelivered(entry, why);
  }

  /** Takes a message Pane can't deliver off the queue and says so on its to-do, once (a relaunch rebuilds it from the chat). */
  private settleUndelivered(entry: OutboxEntry, why: string): void {
    const index = this.outbox.indexOf(entry);
    if (index >= 0) this.outbox.splice(index, 1);
    // oxlint-disable-next-line pane/no-bare-todo-number -- main's to-do service reads only this machine's database, so every to-do number here is this machine's.
    const todo = this.store.get(entry.todoNumber);
    if (!todo) return;
    const line = `Couldn't reach ${this.host.panel(entry.panelId)?.name ?? 'the tab'}: ${why}`;
    if (this.store.activity(todo.number).at(-1)?.body !== line) this.event(todo, line);
    this.changed();
  }

  /** Undelivered messages waiting on a tab, for tests and the page. */
  queuedFor(panelId: string): string[] {
    return this.outbox.filter(entry => entry.panelId === panelId).map(entry => entry.text);
  }

  // ── Timers ──────────────────────────────────────────────────────────────

  /** The tab working on each open to-do, and every tab whose turns count: those and the to-dos' orchestrators. */
  private trackedTabs(open: readonly TodoRecord[]) {
    const byNumber = this.withParents(open);
    const sessions = this.host.sessionsById([...new Set([...byNumber.values()].flatMap(todo => todo.sessionId ?? []))]);
    const working = new Map<TodoRecord, string>();
    const tabs = new Set<string>();
    for (const todo of open) {
      const owner = todo.parentNumber !== null ? byNumber.get(todo.parentNumber) ?? todo : todo;
      const tab = workingTabOf(todo, this.orchestratorOf(owner, sessions));
      if (tab) {
        tabs.add(tab);
        working.set(todo, tab);
      }
      const orchestrator = this.orchestratorOf(todo, sessions);
      if (orchestrator) tabs.add(orchestrator);
    }
    return { tabs, working };
  }

  /** Every 2 s: settle mid-turn into Working, count work time, deliver, and announce status changes. */
  async fastTick(): Promise<void> {
    if (!this.active()) return;
    const now = this.now();
    const elapsed = this.lastFastTick === 0 ? 0 : Math.min(now - this.lastFastTick, 10_000);
    this.lastFastTick = now;
    const open = this.store.listOpen();
    const { tabs, working } = this.trackedTabs(open);
    for (const tab of tabs) {
      const raw = this.host.isMidTurn(tab);
      const seen = this.activity.get(tab) ?? { since: null, lastSeen: null };
      if (raw) {
        seen.since ??= now;
        seen.lastSeen = now;
        if (now - seen.since >= SETTLE_MS) this.settled.add(tab);
      } else {
        seen.since = null;
        if (seen.lastSeen === null || now - seen.lastSeen >= SETTLE_MS) this.settled.delete(tab);
      }
      this.activity.set(tab, seen);
    }
    for (const tab of [...this.activity.keys()]) if (!tabs.has(tab)) { this.activity.delete(tab); this.settled.delete(tab); }
    for (const todo of open) {
      if (todo.state !== 'in_progress' || elapsed === 0) continue;
      const tab = working.get(todo);
      if (tab && this.host.isMidTurn(tab)) this.pendingWork.set(todo.number, (this.pendingWork.get(todo.number) ?? 0) + elapsed);
    }
    await this.flush();
    // Waiting approvals too: an answer leaves them (sent → answered after Undo) without any event of its own.
    const waiting = this.store.waitingApprovals().map(approval => approval.id).join(',');
    const digest = open.map(todo => `${todo.number}:${todo.updatedAt}`).join(',') + '|' + [...this.settled].sort().join(',') + '|' + this.gate.state + '|' + waiting;
    if (digest !== this.statusDigest) {
      this.statusDigest = digest;
      this.changed();
    }
  }

  /** Every 10 s while a to-do is in progress or queued: read load and act on the gate. */
  async loadTick(): Promise<void> {
    if (!this.active()) return;
    const open = this.store.listOpen();
    const active = open.some(todo => MOVING_TODO_STATES.includes(todo.state) || todo.loadHold !== null);
    const now = this.now();
    if (!active) {
      this.gate.forgetSamples();
      return;
    }
    if (now - this.lastSampleAt < LOAD_GATE.sampleEveryMs - 500) return;
    this.lastSampleAt = now;
    const sample = await this.host.sampleLoad();
    const change = this.gate.record({ at: now, ...sample });
    if (change) {
      this.host.log(`[Todos] load gate ${change.from} → ${change.to}: ${change.why}`);
      if (change.to === 'normal') {
        for (const tab of this.busyRefused) this.enqueue({ panelId: tab, text: capacityBackText(this.host.machineName()), todoNumber: 0, resumeIfDown: false });
        this.busyRefused.clear();
      }
      this.changed();
    }
    await this.applyGate(open, now);
  }

  private async applyGate(open: readonly TodoRecord[], now: number): Promise<void> {
    // Paused ones resume first, oldest paused first; then queued starts, first in first out.
    const paused = open.filter(todo => todo.loadHold === 'paused').sort((a, b) => (a.loadHoldSince ?? 0) - (b.loadHoldSince ?? 0));
    const queued = open.filter(todo => todo.loadHold === 'queued').sort((a, b) => (a.loadHoldSince ?? 0) - (b.loadHoldSince ?? 0));
    if (paused.length > 0 && this.gate.mayResumePaused(now)) {
      this.gate.noteResume(now);
      await this.resumeFromLoad(paused[0]);
    } else if (paused.length === 0 && queued.length > 0 && this.gate.mayStartQueued(now)) {
      this.gate.noteQueuedStart(now);
      const next = queued[0];
      // The hold stays until the launch succeeds (launch clears it), so a failed start is never left untracked (F-5).
      if (!await this.releaseQueuedRestart(next, now)) {
        try {
          await this.launch(next.number, null);
          this.startFailures.delete(next.number);
          this.event(next, 'Load came down: started');
        } catch (error) {
          this.host.log(`[Todos] ${next.ref} start failed`, error instanceof Error ? error : String(error));
          this.queuedStartFailed(next, error instanceof Error ? error.message : String(error), now);
        }
      }
      this.changed();
    }
    if (this.gate.mayShed(now)) await this.shedOne(open, now);
    await this.finishShedding(now);
  }

  /** A queued start that failed goes to the back of the queue; after a few tries it returns to To do, saying why. */
  private queuedStartFailed(todo: TodoRecord, why: string, now: number): void {
    const failures = (this.startFailures.get(todo.number) ?? 0) + 1;
    if (failures < START_TRIES && !todo.sessionId) {
      this.startFailures.set(todo.number, failures);
      this.store.update(todo.number, { loadHold: 'queued', loadHoldSince: now }, now);
      this.event(todo, `Couldn't start: ${why} · Pane tries again when load allows`);
      return;
    }
    this.startFailures.delete(todo.number);
    const back: TodoPatch = todo.sessionId ? { state: 'stopped', loadHold: null, loadHoldSince: null } : { state: 'todo', startedAt: null, loadHold: null, loadHoldSince: null };
    this.store.update(todo.number, back, now);
    this.event(todo, `Couldn't start after ${failures} ${failures === 1 ? 'try' : 'tries'}: ${why} · Start it again when ready`);
  }

  private async resumeFromLoad(todo: TodoRecord): Promise<void> {
    const tabs = this.tabsOf(todo);
    for (const tab of tabs) if (await this.host.isPanelDown(tab)) await this.host.resumePanel(tab);
    this.store.update(todo.number, { loadHold: null, loadHoldSince: null, lastProgressAt: this.now() }, this.now());
    const orchestrator = this.orchestratorOf(todo);
    if (orchestrator) this.enqueue({ panelId: orchestrator, text: restartText([{ todo, groups: this.attachmentGroups(todo) }], 'load'), todoNumber: todo.number, resumeIfDown: true });
    this.event(todo, 'Load came down: resumed in the same conversations');
    this.changed();
  }

  private async liveTabs(tabs: readonly string[]): Promise<string[]> {
    const down = await Promise.all(tabs.map(tab => this.host.isPanelDown(tab)));
    return tabs.filter((_, index) => !down[index]);
  }

  /** The tabs a to-do runs: its orchestrator (top-level), its assignee, and its open sub-to-dos' assignees. */
  private tabsOf(todo: TodoRecord): string[] {
    const tabs = new Set<string>();
    if (todo.parentNumber === null) {
      const orchestrator = this.orchestratorOf(todo);
      if (orchestrator) tabs.add(orchestrator);
    }
    if (todo.assignee) tabs.add(todo.assignee.panelId);
    for (const child of this.store.children(todo.number)) if (isOpenTodoState(child.state) && child.assignee) tabs.add(child.assignee.panelId);
    return [...tabs];
  }

  private async shedOne(open: readonly TodoRecord[], now: number): Promise<void> {
    const waiting = this.waitingByTodo();
    const running = open.filter(todo => todo.parentNumber === null && MOVING_TODO_STATES.includes(todo.state) && todo.loadHold === null && todo.sessionId !== null);
    const candidates = await Promise.all(running.map(async todo => {
      const tabs = this.tabsOf(todo);
      const unsent = (await Promise.all(tabs.map(tab => this.host.hasUnsentText(tab)))).some(Boolean);
      const children = this.store.children(todo.number);
      return {
        number: todo.number, startedAt: todo.startedAt ?? 0, neverPause: todo.loadOverride === 'never_pause',
        waitingOnYou: (waiting.get(todo.number)?.length ?? 0) > 0 || children.some(child => (waiting.get(child.number)?.length ?? 0) > 0),
        protectedTab: unsent || tabs.some(tab => this.host.isPanelProtected(tab)),
      };
    }));
    const target = pickShedTarget(candidates);
    if (target === null) return;
    this.gate.noteShed(now);
    const todo = this.require(target);
    const orchestrator = this.orchestratorOf(todo);
    if (orchestrator) this.enqueue({ panelId: orchestrator, text: shedText(todo), todoNumber: target, resumeIfDown: false });
    this.shedAsked.set(target, now);
    this.store.update(target, { loadHold: 'paused', loadHoldSince: now }, now);
    this.event(todo, 'Pausing for machine load: the orchestrator finishes its step, then its tabs pause with their conversations kept');
    this.changed();
  }

  /** Pauses a shed to-do's tabs once they are idle, or after 10 minutes at most. */
  private async finishShedding(now: number): Promise<void> {
    for (const [number] of [...this.shedAsked]) {
      const todo = this.store.get(number);
      if (!todo) {
        this.shedAsked.delete(number);
        continue;
      }
      const askedAt = this.shedAsked.get(todo.number);
      if (askedAt === undefined || todo.loadHold !== 'paused') {
        this.shedAsked.delete(todo.number);
        continue;
      }
      const tabs = await this.liveTabs(this.tabsOf(todo));
      const idle = tabs.every(tab => !this.host.isMidTurn(tab)) && this.queuedFor(this.orchestratorOf(todo) ?? '').length === 0;
      const unsent = (await Promise.all(tabs.map(tab => this.host.hasUnsentText(tab)))).some(Boolean);
      if (unsent) continue;
      if (idle || now - askedAt >= LOAD_GATE.shedGraceMs) {
        await this.host.pausePanels(tabs);
        this.shedAsked.delete(todo.number);
        this.event(todo, 'Paused for load · resumes when load comes down');
        this.changed();
      }
    }
  }

  // ── The supervisor ──────────────────────────────────────────────────────

  private machineCounts(now: number): SupervisorInputs['machine'] {
    while (this.ladderLog.length > 0 && this.ladderLog[0].at < now - HOUR) this.ladderLog.shift();
    return { remindersLastHour: this.ladderLog.filter(entry => entry.kind === 'reminder').length, restartsLastHour: this.ladderLog.filter(entry => entry.kind === 'restart').length };
  }

  /** Once a minute: keep every in-progress and accepted to-do moving (P6). */
  async supervisorPass(): Promise<void> {
    if (!this.active()) return;
    const now = this.now();
    if (now - this.lastSupervisorPass < SUPERVISOR.passEveryMs - 1000) return;
    this.lastSupervisorPass = now;
    for (const [number, ms] of this.pendingWork) {
      const todo = this.store.get(number);
      if (todo) this.store.update(number, { workMs: todo.workMs + ms }, todo.updatedAt);
    }
    this.pendingWork.clear();
    const waiting = this.waitingByTodo();
    const open = this.store.listOpen();
    const children = this.childrenIndex(open);
    // oxlint-disable-next-line pane/no-bare-todo-number -- main's to-do service reads only this machine's database, so every to-do number here is this machine's.
    const reminding = new Set(this.store.reminders().map(entry => entry.todo.number));
    let moving = false;
    for (const todo of open) {
      if (todo.parentNumber !== null) continue;
      moving ||= MOVING_TODO_STATES.includes(todo.state);
      try {
        await this.superviseOne(todo, (children.get(todo.number) ?? []).filter(child => isOpenTodoState(child.state)), waiting, reminding, now);
      } catch (error) {
        this.host.log(`[Todos] supervisor failed on ${todo.ref}`, error instanceof Error ? error : String(error));
      }
    }
    // "quiet 12m" moves on every minute.
    if (moving) this.changed();
  }

  private async superviseOne(todo: TodoRecord, children: readonly TodoRecord[], waiting: Map<number, LinkedApproval[]>, reminding: ReadonlySet<number>, now: number): Promise<void> {
    // Cheap checks first: most to-dos are skipped here without reading a tab.
    if (!MOVING_TODO_STATES.includes(todo.state) || todo.loadHold !== null || todo.stuckCardId !== null || !todo.sessionId) return;
    // A Just-remind-me card is out (or about to be raised again after a restart): it is the person's turn.
    if (reminding.has(todo.number)) return;
    const waitingOnYou = (waiting.get(todo.number)?.length ?? 0) > 0 || children.some(child => (waiting.get(child.number)?.length ?? 0) > 0);
    if (waitingOnYou) return;
    const orchestrator = this.orchestratorOf(todo);
    if (!orchestrator) return;
    const tabs = [orchestrator, ...(todo.assignee ? [todo.assignee.panelId] : []), ...children.flatMap(child => (child.assignee ? [child.assignee.panelId] : []))];
    if (tabs.some(tab => this.host.isMidTurn(tab))) return;
    const usage = this.host.usageLimitUntil(orchestrator);
    if (usage !== null && usage > now) {
      this.usageLimited.add(todo.number);
      return;
    }
    if (this.usageLimited.delete(todo.number)) {
      // At the reset, one reminder.
      this.enqueue({ panelId: orchestrator, text: reminderText(todo, Math.round((now - lastMovedAt(todo, null)) / MINUTE)), todoNumber: todo.number, resumeIfDown: true });
      this.store.update(todo.number, { lastProgressAt: now }, now);
      this.event(todo, 'Usage limit reset: Pane reminded the orchestrator');
      return;
    }
    const quietFor = now - lastMovedAt(todo, null);
    const mayRemindToAttach = todo.state === 'in_progress' && todo.attachRemindedAt === null && todo.workMs >= SUPERVISOR.attachReminderWorkMs;
    const inputs: SupervisorInputs = {
      todo, now, waitingOnYou: false, anyMidTurn: false, unsentText: false, usageLimitUntil: usage, offline: false,
      // A dead or hung tab is looked for only once it has been quiet for the hung window.
      orchestratorDown: quietFor >= SUPERVISOR.hungMs ? await this.host.isPanelDown(orchestrator) : false,
      externalProgressAt: null, lastRestartAt: this.lastRestartAt.get(todo.number) ?? null,
      machine: this.machineCounts(now), gateAllowsStart: this.gate.allowsStart(), hasAttachments: mayRemindToAttach ? this.attachmentCount(todo) > 0 : true,
    };
    let action = decideSupervisorAction(inputs);
    // Your unsent text is read only when Pane would type: it then waits.
    if ((action.kind === 'remind' || action.kind === 'restart' || action.kind === 'attach_reminder') && await this.host.hasUnsentText(orchestrator)) {
      action = decideSupervisorAction({ ...inputs, unsentText: true });
    }
    const quietMinutes = Math.round((now - lastMovedAt(todo, null)) / MINUTE);
    const newEpisode = todo.stuckSince === null && action.kind !== 'none' && action.kind !== 'attach_reminder';
    const day = dayOf(now);
    const stalls: TodoPatch = newEpisode ? { stuckSince: now, stallsToday: todo.stallsDay === day ? todo.stallsToday + 1 : 1, stallsDay: day } : {};
    switch (action.kind) {
      case 'none':
        return;
      case 'attach_reminder':
        this.ladderLog.push({ at: now, kind: 'reminder' });
        this.enqueue({ panelId: orchestrator, text: attachReminderText(todo), todoNumber: todo.number, resumeIfDown: false });
        this.store.update(todo.number, { attachRemindedAt: now }, todo.updatedAt);
        this.event(todo, 'Pane reminded the orchestrator to attach its plan, PR, findings or decision pages');
        break;
      case 'remind':
        this.ladderLog.push({ at: now, kind: 'reminder' });
        this.enqueue({ panelId: orchestrator, text: reminderText(todo, quietMinutes), todoNumber: todo.number, resumeIfDown: false });
        this.store.update(todo.number, { ...stalls, episodeReminders: todo.episodeReminders + 1 }, todo.updatedAt);
        this.event(todo, `Quiet ${quietMinutes}m: Pane reminded the orchestrator (${action.rung} of 2)`);
        break;
      case 'restart':
        // Never over the person's draft or a turn that just started: the next pass looks again.
        if (this.host.isMidTurn(orchestrator) || await this.host.hasUnsentText(orchestrator)) return;
        await this.restartOrchestrator(todo, orchestrator, stalls, now, action.why);
        break;
      case 'queue_restart':
        // Reads Queued while the gate holds; its release restarts the agent (applyGate), keeping the quiet time.
        this.store.update(todo.number, { ...stalls, loadHold: 'queued', loadHoldSince: now }, todo.updatedAt);
        this.queuedRestarts.set(todo.number, now);
        this.event(todo, 'Restart queued: the machine is busy');
        break;
      case 'card': {
        const id = randomUUID();
        this.store.update(todo.number, { ...stalls, stuckCardId: id }, todo.updatedAt);
        const title = stuckCardText(todo, quietMinutes);
        this.event(todo, `Stuck: Pane asked you what to do${action.why === 'repeat' ? ' (stuck 3 times today)' : action.why !== 'ladder' ? ' (machine limit reached)' : ''}`);
        this.notifyRequester(todo, 'stuck');
        void this.host.ask({ id, title, choices: ['Restart its agents', 'Stop it', "I'll look"], todo, kind: 'stuck' })
          .then(result => this.onStuckAnswered(todo.number, result))
          .catch(error => this.host.log(`[Todos] ${todo.ref} stuck card failed`, error));
        break;
      }
    }
    this.changed();
  }

  /** The ladder's restart rung: stop and start the orchestrator in its same conversation, and say so. */
  private async restartOrchestrator(todo: TodoRecord, orchestrator: string, patch: TodoPatch, now: number, why: 'quiet' | 'down'): Promise<void> {
    const quietMinutes = Math.round((now - lastMovedAt(todo, null)) / MINUTE);
    this.ladderLog.push({ at: now, kind: 'restart' });
    this.lastRestartAt.set(todo.number, now);
    // Not progress: the stored time stays, so the ladder goes on to the card if the restart doesn't help.
    this.store.update(todo.number, { ...patch, episodeRestarts: todo.episodeRestarts + 1 }, todo.updatedAt);
    // A live but quiet agent is stopped and started again; Resume alone leaves it running (F-7).
    if (!await this.restartTab(orchestrator)) {
      this.event(todo, `Quiet ${quietMinutes}m: Pane couldn't restart the orchestrator`);
      return;
    }
    this.enqueue({ panelId: orchestrator, text: reminderText(todo, quietMinutes, true), todoNumber: todo.number, resumeIfDown: true });
    this.event(todo, why === 'down' ? 'The orchestrator was down or hung: Pane restarted it in its same conversation' : `Quiet ${quietMinutes}m: Pane restarted the orchestrator in its same conversation`);
  }

  /** A held supervisor restart the gate now lets go: true when it was one (handled here), false for a plain start. */
  private async releaseQueuedRestart(todo: TodoRecord, now: number): Promise<boolean> {
    const heldAt = this.queuedRestarts.get(todo.number);
    if (heldAt === undefined) return false;
    this.queuedRestarts.delete(todo.number);
    const orchestrator = this.orchestratorOf(todo);
    if (heldAt !== todo.loadHoldSince || !todo.sessionId || !orchestrator) return false;
    // A draft or a turn under way: back of the queue, still a restart, so other queued starts aren't held up.
    if (this.host.isMidTurn(orchestrator) || await this.host.hasUnsentText(orchestrator)) {
      this.store.update(todo.number, { loadHoldSince: now }, todo.updatedAt);
      this.queuedRestarts.set(todo.number, now);
      return true;
    }
    await this.restartOrchestrator(todo, orchestrator, { loadHold: null, loadHoldSince: null }, now, 'quiet');
    return true;
  }

  /** Starts a down tab again, or stops and starts a running one, in its same conversation. */
  private async restartTab(panelId: string): Promise<boolean> {
    try {
      return await this.host.isPanelDown(panelId) ? await this.host.resumePanel(panelId) : await this.host.restartPanel(panelId);
    } catch (error) {
      this.host.log(`[Todos] restart of ${panelId} failed`, error instanceof Error ? error : String(error));
      return false;
    }
  }

  private async onStuckAnswered(number: number, result: NotifyResult): Promise<void> {
    const todo = this.store.get(number);
    if (!todo) return;
    const pick = 'answer' in result ? result.answer : 'reply' in result ? result.picks?.[0] ?? result.reply : null;
    this.progress(todo, { stuckCardId: null });
    if (pick === 'Stop it') {
      this.stop(number, { kind: 'person' });
      return;
    }
    if (pick === 'Restart its agents') {
      for (const tab of this.tabsOf(todo)) await this.restartTab(tab);
      const orchestrator = this.orchestratorOf(todo);
      if (orchestrator) this.enqueue({ panelId: orchestrator, text: restartText([{ todo, groups: this.attachmentGroups(todo) }], 'supervisor'), todoNumber: number, resumeIfDown: true });
      this.event(todo, 'You restarted its agents', 'person', 'you');
    } else if (pick) {
      this.event(todo, `You answered the stuck card: ${pick}`, 'person', 'you');
    }
    this.changed();
  }

  // ── Snoozing and reminders (round 9, T-17) ──────────────────────────────

  /** Who set a snooze, for the chip: "you", "orchestrator" (the to-do's own), or the agent's name. */
  private snoozerName(todo: TodoRecord, actor: TodoActor): string {
    if (actor.kind === 'person') return 'you';
    if (actor.panelId && actor.panelId === this.orchestratorOf(todo)) return 'orchestrator';
    return this.actorName(actor);
  }

  private checkSnoozeTime(until: number, zone: string): void {
    const now = this.now();
    if (!Number.isFinite(until)) {
      throw new PaneError('todo_snooze_time', 'That wake time is not a time Pane can read, so nothing was snoozed.', 'Pass the time as ms since the epoch, or use runpane todos snooze T-n --until "tomorrow 9:00".');
    }
    if (!isKnownZone(zone)) {
      throw new PaneError('todo_snooze_time', `"${zone}" is not a time zone Pane knows, so nothing was snoozed.`, 'Pass an IANA zone such as Europe/London, or leave it out to use this machine’s.');
    }
    if (until <= now) {
      throw new PaneError('todo_snooze_past', `${snoozeWhen(until, now, zone, { full: true })} has already passed, so nothing was snoozed.`, 'Pick a time in the future, such as tomorrow morning or in 2 hours.');
    }
    if (until - now > TODO_SNOOZE_MAX_MS) {
      throw new PaneError('todo_snooze_time', `${snoozeWhen(until, now, zone, { full: true })} is more than a year away, and a snooze can run a year at most. Nothing was snoozed.`, 'Pick a time within a year; to wait longer, snooze it again when it wakes.');
    }
  }

  /** Its comments wait for the wake message: while snoozed, or while a wake waits on the load gate. */
  private holdsComments(number: number): boolean {
    const wake = this.store.wake(number);
    if (!wake) return false;
    if (wake.until !== null) return this.store.get(number)?.snooze !== undefined;
    return wake.action === 'agents' && wake.reminderCardId === null;
  }

  /** Comments written to its agents and not yet typed: they go inside the wake message. */
  private heldComments(number: number): TodoActivity[] {
    // oxlint-disable-next-line pane/no-bare-todo-number -- main's to-do service reads only this machine's database, so every to-do number here is this machine's.
    const held = this.store.undelivered().filter(row => row.todoNumber === number && row.authorKind === 'person');
    const ids = new Set(held.map(row => row.id));
    for (let index = this.outbox.length - 1; index >= 0; index -= 1) {
      const id = this.outbox[index].activityId;
      if (id !== undefined && ids.has(id)) this.outbox.splice(index, 1);
    }
    return held;
  }

  /** The wake a start is waiting on, taken (and cleared) as the agents start. */
  private takeWake(number: number): { note: string; line?: WakeLine; held: TodoActivity[] } | null {
    const wake = this.store.wake(number);
    if (!wake || wake.until !== null || wake.action !== 'agents' || wake.reminderCardId !== null) return null;
    const held = this.heldComments(number);
    this.store.update(number, NO_WAKE, this.now());
    const line = this.wakeLines.get(number);
    this.wakeLines.delete(number);
    return line ? { note: wake.note, line, held } : { note: wake.note, held };
  }

  /** Ends a snooze, a waiting reminder card and a wake queued on the load gate: Stop, Done, Drop, review. */
  private endWake(number: number, why: string): TodoPatch {
    const wake = this.store.wake(number);
    if (!wake) return {};
    if (wake.reminderCardId) this.host.closeCard(wake.reminderCardId, why);
    this.wakeLines.delete(number);
    return NO_WAKE;
  }

  /**
   * Snoozes a top-level to-do until `until`, or changes its snooze. Its agents are told to stop after
   * their step (never the tab that asked), its ladder and stuck card are cleared, and it is stored as
   * stopped, so the supervisor, launch resume and the load gate leave it alone until it wakes.
   */
  snooze(number: number, input: TodoSnoozeInput, actor: TodoActor): TodoRecord {
    const todo = this.require(number);
    const refused = snoozeStateError(todo);
    if (refused) throw refused;
    this.checkSnoozeTime(input.until, input.zone);
    const now = this.now();
    const current: TodoSnooze | undefined = todo.snooze;
    const note = (input.note ?? current?.note ?? '').trim();
    const action: TodoWakeAction = input.action ?? current?.action ?? (todo.sessionId ? 'agents' : 'remind');
    const from: TodoState = current?.from ?? todo.state;
    const by = this.snoozerName(todo, actor);
    const when = snoozeWhen(input.until, now);
    const stored = this.store.wake(number);
    if (stored?.reminderCardId) this.host.closeCard(stored.reminderCardId, `Snoozed again until ${when}`);
    if (todo.stuckCardId) this.host.closeCard(todo.stuckCardId, `Snoozed until ${when}`);
    this.wakeLines.delete(number);
    this.lastRestartAt.delete(number);
    this.usageLimited.delete(number);
    this.shedAsked.delete(number);
    const updated = this.store.update(number, {
      ...NO_WAKE, state: 'stopped', loadHold: null, loadHoldSince: null, stuckSince: null, episodeReminders: 0, episodeRestarts: 0, stuckCardId: null,
      snoozedUntil: input.until, snoozeZone: input.zone, wakeNote: note, wakeAction: action, snoozedBy: by, snoozedFrom: from,
    }, now);
    // Its agents were working: they finish their step and wait. The tab that asked already knows.
    if (!current && MOVING_TODO_STATES.includes(todo.state) && todo.loadHold === null) {
      const caller = actor.kind === 'agent' ? actor.panelId : undefined;
      const orchestrator = this.orchestratorOf(todo);
      const full = snoozeWhen(input.until, now, undefined, { full: true });
      if (orchestrator && orchestrator !== caller) {
        this.enqueue({ panelId: orchestrator, text: snoozeText(todo, full, note, 'orchestrator'), todoNumber: number, resumeIfDown: false });
      } else if (orchestrator) {
        for (const tab of this.tabsOf(todo)) if (tab !== orchestrator) this.enqueue({ panelId: tab, text: snoozeText(todo, full, note, 'worker'), todoNumber: number, resumeIfDown: false });
      }
    }
    const who = by === 'orchestrator' ? 'the orchestrator' : by;
    this.event(updated, `${current ? 'Snooze changed to' : 'Snoozed until'} ${when} by ${who}${note ? `: ${note}` : ''}`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    this.changed();
    return updated;
  }

  /** Takes the snooze off without waking anything: it reads Stopped. */
  clearSnooze(number: number, actor: TodoActor): TodoRecord {
    const todo = this.require(number);
    if (!this.store.wake(number)) return todo;
    const cleared = this.store.update(number, this.endWake(number, `Snooze cleared by ${this.actorName(actor)}`), this.now());
    this.event(cleared, `Snooze cleared by ${this.actorName(actor)}`, actor.kind === 'person' ? 'person' : 'agent', this.actorName(actor));
    this.changed();
    return cleared;
  }

  /** Wake now (the button, R, runpane todos wake): as its time arriving would, with "woken early" in the message. */
  async wake(number: number, actor: TodoActor): Promise<TodoRecord> {
    const todo = this.require(number);
    if (!todo.snooze) {
      throw new PaneError('todo_snooze_state', `${todo.ref} isn't snoozed, so there was nothing to wake. Nothing changed.`, `To start its agents, run runpane todos start ${todo.ref}.`);
    }
    await this.wakeNow(todo, { early: actor }, 'as-due');
    this.changed();
    return this.require(number);
  }

  /** "overdue by 3h: Pane was closed", when it wakes more than 2 minutes late. */
  private lateness(until: number, now: number, lastCheck: number): string | undefined {
    const over = now - until;
    if (over <= TODO_SNOOZE_OVERDUE_MS) return undefined;
    const why = this.startedAt > until ? 'Pane was closed' : lastCheck > 0 && now - lastCheck > SLEPT_MS ? 'the Mac was asleep' : '';
    return `overdue by ${durationText(over)}${why ? `: ${why}` : ''}`;
  }

  /**
   * Wakes one snoozed to-do. `as-due`: what its time does (its agents, or a reminder card when it
   * says remind or has no Session). `agents`: Resume and Start, which always start its agents.
   */
  private async wakeNow(todo: TodoRecord, how: { early?: TodoActor; lastCheck?: number }, mode: 'as-due' | 'agents'): Promise<'woke' | 'queued' | 'reminded'> {
    const snooze = todo.snooze;
    if (!snooze) return 'woke';
    const number = todo.number;
    const now = this.now();
    const early = how.early ? this.actorName(how.early) : undefined;
    const late = early ? `woken early by ${early}` : this.lateness(snooze.until, now, how.lastCheck ?? 0);
    const line: WakeLine = late ? { until: snoozeWhen(snooze.until, now), late } : { until: snoozeWhen(snooze.until, now) };
    if (early && how.early) this.event(todo, `Woken early by ${early}`, how.early.kind === 'person' ? 'person' : 'agent', early);
    else this.event(todo, late ? `Woke at ${clockText(now)}, ${late}` : `Woke at ${clockText(snooze.until)}`);

    if (mode === 'as-due' && (snooze.action === 'remind' || !todo.sessionId)) {
      this.raiseReminder(todo, { note: snooze.note, zone: snooze.zone }, line, snooze.from);
      return 'reminded';
    }
    // From here the to-do isn't snoozed: what it still needs to wake is kept until its agents start.
    this.store.update(number, { snoozedUntil: null, wakeAction: 'agents', reminderCardId: null }, now);
    this.wakeLines.set(number, line);
    if (!todo.sessionId) {
      // A reminder you start: its Session and orchestrator, as Start makes them, with the note in the first message.
      const started = await this.start(number, how.early ?? { kind: 'person' });
      return started.queued ? 'queued' : 'woke';
    }
    // A new episode: the ladder counts again from now.
    const woke = this.progress(todo, { state: 'in_progress' });
    if (!this.gate.allowsStart() && todo.loadOverride !== 'never_pause') {
      this.store.update(number, { loadHold: 'queued', loadHoldSince: now }, now);
      this.event(woke, `Wake queued: ${this.gate.line(this.host.machineName(), now) ?? `${this.host.machineName()} is busy`} · wakes when load comes down`);
      return 'queued';
    }
    for (const tab of this.tabsOf(woke)) if (await this.host.isPanelDown(tab)) await this.host.resumePanel(tab);
    await this.launch(number, null);
    return 'woke';
  }

  /**
   * On the 2 s housekeeping tick, once launch resume has run: wakes every to-do whose time has come,
   * against the wall clock (no timer per to-do, so sleep, a restart or a clock change can't lose one).
   * At most three start agents per tick; the rest wake on later ticks. Reminder cards aren't limited.
   */
  async wakeTick(): Promise<void> {
    if (!this.launchResumed || !this.active()) return;
    const now = this.now();
    const lastCheck = this.lastWakeCheck;
    this.lastWakeCheck = now;
    const due = this.store.listDueSnoozes(now);
    if (due.length === 0) return;
    let started = 0;
    for (const todo of due) {
      const startsAgents = todo.snooze?.action === 'agents' && todo.sessionId !== null && (this.gate.allowsStart() || todo.loadOverride === 'never_pause');
      if (startsAgents && started >= WAKES_PER_TICK) continue;
      try {
        if (await this.wakeNow(todo, { lastCheck }, 'as-due') === 'woke') started += 1;
      } catch (error) {
        this.host.log(`[Todos] waking ${todo.ref} failed`, error instanceof Error ? error : String(error));
      }
    }
    this.changed();
  }

  /** The reminder card: Done / Hand to an agent / Snooze 1 hour / Snooze to the next morning. The to-do goes back to `returnTo`. */
  private raiseReminder(todo: TodoRecord, wake: { note: string; zone: string }, line: WakeLine | null, returnTo?: TodoState): void {
    const id = randomUUID();
    const now = this.now();
    const patch: TodoPatch = { snoozedUntil: null, reminderCardId: id };
    if (returnTo) patch.state = returnTo;
    const updated = this.store.update(todo.number, patch, now);
    const due = line ? `Due ${line.until}${line.late ? `, ${line.late}` : ''}.` : 'Raised again: Pane restarted before you answered it.';
    this.event(updated, line ? `Reminder at ${clockText(now)}${line.late ? `, ${line.late}` : ''}: Pane asked you` : 'Reminder raised again after Pane restarted');
    void this.host.ask({ id, title: `Reminder: ${todo.ref} ${todo.title}`, context: [due, wake.note].filter(Boolean).join('\n\n'), choices: REMINDER_CHOICES, todo: updated, kind: 'reminder' })
      .then(result => this.onReminderAnswered(todo.number, id, result))
      .catch(error => this.host.log(`[Todos] ${todo.ref} reminder failed`, error));
  }

  /** Launch: a reminder whose card didn't survive the restart (Pane's own cards end when it quits) is raised again. */
  private reraiseReminders(): void {
    for (const { todo, wake } of this.store.reminders()) {
      if (!wake.reminderCardId) continue;
      const card = this.store.approvalState(wake.reminderCardId);
      if (card && (card.state === 'waiting' || card.state === 'sent')) continue;
      if (card?.closedBy === 'you') {
        this.store.update(todo.number, NO_WAKE, this.now());
        continue;
      }
      this.raiseReminder(todo, wake, null);
    }
  }

  private async onReminderAnswered(number: number, cardId: string, result: NotifyResult): Promise<void> {
    const todo = this.store.get(number);
    const wake: StoredWake | null = this.store.wake(number);
    // A newer card, or the reminder was ended (Stop, Done, a new snooze).
    if (!todo || !wake || wake.reminderCardId !== cardId) return;
    const pick = 'answer' in result ? result.answer : 'reply' in result ? result.picks?.[0] ?? null : null;
    const said = ('answer' in result ? result.note ?? '' : 'reply' in result ? result.reply : '').trim();
    const now = this.now();
    if (pick === null && !('reply' in result)) {
      // Not answered: closed by you ends the reminder; one lost as Pane quit is raised again on launch.
      if (this.store.approvalState(cardId)?.closedBy === 'you') {
        this.store.update(number, NO_WAKE, now);
        this.event(todo, 'You closed the reminder', 'person', 'you');
        this.changed();
      }
      return;
    }
    const person: TodoActor = { kind: 'person' };
    this.store.update(number, NO_WAKE, now);
    try {
      switch (pick) {
        case 'Done':
          this.done(number, {}, person);
          break;
        case 'Snooze 1 hour':
          this.snooze(number, { until: now + HOUR, zone: wake.zone, note: wake.note, action: wake.action }, person);
          break;
        case 'Snooze to the next morning':
          this.snooze(number, { until: nextMorning(now, isKnownZone(wake.zone) ? wake.zone : undefined), zone: wake.zone, note: wake.note, action: wake.action }, person);
          break;
        case 'Hand to an agent': {
          // Started as Start does, with the note and your words in its first message.
          const note = [wake.note, said ? `They added: ${said}` : ''].filter(Boolean).join('\n');
          this.store.update(number, { wakeNote: note, wakeAction: 'agents', snoozeZone: wake.zone, snoozedBy: wake.by, snoozedFrom: wake.from }, now);
          this.event(todo, 'You handed the reminder to an agent', 'person', 'you');
          if (todo.sessionId) await this.resume(number, person);
          else await this.start(number, person);
          break;
        }
        default:
          this.event(todo, `You answered the reminder: ${pick ?? said}`, 'person', 'you');
      }
    } catch (error) {
      this.event(todo, `Pane couldn't act on your answer (${pick ?? said}): ${error instanceof Error ? error.message : String(error)}`);
    }
    this.changed();
    void this.flush();
  }

  // ── Launch resume ───────────────────────────────────────────────────────

  /**
   * When Pane starts (or wakes): restart the orchestrators and assigned tabs of every in-progress or
   * accepted to-do, in their same conversations, three at a time and only as the gate allows.
   * Waiting, stopped (and so snoozed) and to-do items stay down. Re-raises a review or reminder that lost its card.
   * Wake checks start only once this has run (round 9), so a to-do due at launch is restarted once.
   */
  async resumeOnLaunch(why: 'launch' | 'wake' = 'launch'): Promise<{ restarted: number; queued: number }> {
    // Off, it waits for To-dos to be turned on, which runs it then (bootstrap).
    if (!this.active()) return { restarted: 0, queued: 0 };
    try {
      return await this.resumeOnLaunchOnce(why);
    } finally {
      this.launchResumed = true;
    }
  }

  private async resumeOnLaunchOnce(why: 'launch' | 'wake'): Promise<{ restarted: number; queued: number }> {
    const now = this.now();
    if (why === 'launch') this.reraiseReminders();
    // oxlint-disable-next-line pane/no-bare-todo-number -- main's to-do service reads only this machine's database, so every to-do number here is this machine's.
    const reminding = new Set(this.store.reminders().map(entry => entry.todo.number));
    const waiting = this.waitingByTodo();
    const top = this.store.listOpen().filter(todo => todo.parentNumber === null && todo.sessionId !== null);
    for (const todo of top) {
      if (todo.stuckCardId && !(waiting.get(todo.number) ?? []).some(approval => approval.id === todo.stuckCardId)) this.store.update(todo.number, { stuckCardId: null }, todo.updatedAt);
      if (todo.state === 'in_review' && (waiting.get(todo.number)?.length ?? 0) === 0 && why === 'launch') {
        this.store.update(todo.number, { state: 'in_progress' }, now);
        await this.review(todo.number, { noAttachments: 're-raised after Pane restarted' }, { kind: 'agent' }).catch(error => this.host.log('[Todos] review re-raise failed', error));
      }
    }
    const due = this.store.listOpen().filter(todo => todo.parentNumber === null && todo.sessionId !== null && MOVING_TODO_STATES.includes(todo.state) && todo.loadHold === null
      && !reminding.has(todo.number) && (waiting.get(todo.number)?.length ?? 0) === 0 && !this.store.children(todo.number).some(child => (waiting.get(child.number)?.length ?? 0) > 0));
    const bySession = new Map<string, TodoRecord[]>();
    for (const todo of due) if (todo.sessionId) bySession.set(todo.sessionId, [...(bySession.get(todo.sessionId) ?? []), todo]);
    let restarted = 0;
    let queued = 0;
    const jobs: Array<() => Promise<void>> = [];
    for (const [, todos] of bySession) {
      const orchestrator = this.orchestratorOf(todos[0]);
      if (!orchestrator) continue;
      const all = [orchestrator, ...todos.flatMap(todo => this.tabsOf(todo))].filter((tab, index, list) => list.indexOf(tab) === index);
      const live = new Set(await this.liveTabs(all));
      const needed = all.filter(tab => !live.has(tab));
      if (needed.length === 0) continue;
      if (!this.gate.allowsStart()) {
        for (const todo of todos) this.store.update(todo.number, { loadHold: 'queued', loadHoldSince: now }, todo.updatedAt);
        queued += todos.length;
        continue;
      }
      if (this.machineCounts(now).restartsLastHour >= SUPERVISOR.perMachineHour.restarts) {
        for (const todo of todos) this.event(todo, 'Not restarted: Pane already restarted 4 agents this hour');
        continue;
      }
      for (const tab of needed) {
        jobs.push(async () => {
          await this.host.resumePanel(tab);
          restarted += 1;
        });
      }
      this.ladderLog.push({ at: now, kind: 'restart' });
      this.enqueue({ panelId: orchestrator, text: restartText(todos.map(todo => ({ todo, groups: this.attachmentGroups(todo) })), 'launch'), todoNumber: todos[0].number, resumeIfDown: true });
      for (const todo of todos) {
        this.store.update(todo.number, { lastProgressAt: now }, todo.updatedAt);
        this.event(todo, why === 'launch' ? 'Pane restarted: its agents were restarted in their same conversations' : 'Pane woke: its stopped agents were restarted');
      }
    }
    // Three at a time.
    for (let index = 0; index < jobs.length; index += 3) {
      await Promise.all(jobs.slice(index, index + 3).map(job => job().catch(error => this.host.log('[Todos] launch resume failed', error))));
    }
    this.changed();
    return { restarted, queued };
  }

  /** Retention: closed to-dos go 30 days after closing. */
  /**
   * T-39: To-dos was off and is on again. The time it was off isn't time a to-do sat quiet, so every
   * moving to-do's quiet clock starts now and the supervisor's ladder begins again from its first rung.
   */
  restartClocksAfterTurnedOn(): void {
    const now = this.now();
    for (const todo of this.store.listOpen()) {
      if (!MOVING_TODO_STATES.includes(todo.state)) continue;
      // The whole quiet episode starts over: its age, its reminders and restarts, and its stuck card.
      if (todo.stuckCardId) this.host.closeCard(todo.stuckCardId, 'To-dos was turned back on, so its quiet time starts again');
      this.store.update(todo.number, { lastProgressAt: now, stuckSince: null, episodeReminders: 0, episodeRestarts: 0, stuckCardId: null }, todo.updatedAt);
      if (todo.parentNumber === null) this.event(todo, 'To-dos was turned back on: its quiet time starts again now');
    }
    this.changed();
  }

  prune(): void {
    this.store.pruneClosed(this.now());
  }
}
