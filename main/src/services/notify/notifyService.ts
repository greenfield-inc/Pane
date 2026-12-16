import fs from 'fs';
import { app, BrowserWindow, globalShortcut } from 'electron';
import { AUTOPILOT_OWNER_PANE_PREFIX } from '../../../../shared/types/autopilot';
import type { LinksOpenIn } from '../../../../shared/types/browser';
import { randomUUID } from 'crypto';
import path from 'path';
import { pathToFileURL } from 'url';
import type { ConfigManager } from '../configManager';
import type { AppConfig } from '../../types/config';
import {
  countsAsWaiting,
  DEFAULT_NOTIFY_SETTINGS,
  isTabLink,
  type NotifyCaller,
  type NotifyAgentAction,
  type NotifyCommand,
  type NotifyConnected,
  type NotifyInstructionsFile,
  type NotifyItem,
  type NotifyLeaseGranted,
  type NotifyLink,
  type NotifyNavigateTarget,
  type NotifyRemoteCommand,
  type NotifyRequest,
  type NotifyResult,
  type NotifySession,
  type NotifySettings,
  type NotifySharedState,
  type NotifySnapshot,
  type NotifySource,
  type NotifyShelfOpen,
  type NotifyShelfRect,
  type NotifyWindowSize,
  type NotifyTodoLink,
} from '../../../../shared/types/notify';
import type { CardFields } from './cardCheck';
import { type NotifyQueueEnvironment, NotifyQueue, type NotifyAgentActed, type MoveStayed } from './notifyQueue';
import { PaneError, paneErrorText, reasonOf } from '../../../../shared/paneError';
import { teammateSecretRefusal } from '../../../../shared/types/paneSecrets';
import { canFloatOverOtherApps, NotifyWindows } from './notifyWindows';
import { NotifyTray, taskbarDot, type PaneTrayApp } from './notifyTray';
import { syncNotifyInstructions, syncWslNotifyInstructions } from './notifyInstructions';
import { isPaneHomeSkillEnabled } from '../paneHomeSkill';
import type { RunpaneInboxItem } from '../../../../shared/types/runpaneOrchestration';
import type { ApprovalStore } from '../approvals/approvalStore';
import type { JsonStoreImportOutcome } from '../../database/jsonStoreImport';
import type { SessionInboxEnded } from '../sessionInbox';
import { workerCard } from './workerContext';
import { agentConfig } from '../../../../shared/agents';
import { todosEnabled } from '../todos/todosFeature';

const agentName = (agentType: string | undefined): string => (agentType ? agentConfig(agentType)?.label : undefined) ?? 'Agent';

/** An approval moving with its Session: the card, and for a worker's question its inbox item. */
export interface MovedApproval {
  item: NotifyItem;
  report?: RunpaneInboxItem;
}

/** What a move took from this machine, and the cards answered meanwhile, which stayed. */
export interface MovedApprovalsTaken {
  carried: MovedApproval[];
  stayed: MoveStayed[];
}

export interface NotifyServiceDependencies {
  configManager: ConfigManager;
  getMainWindow: () => BrowserWindow | null;
  /** The Pane and panel a call came from, when its PANE_SESSION_ID / PANE_PANEL_ID check out. */
  findPane: (caller: NotifyCaller) => { paneId: string; panelId?: string; name: string; agentType?: string } | undefined;
  /** Opens a related link as a tab of a Pane (`runpane panels open`); rejects when the Pane can't show it. */
  openLink?: (paneId: string, link: NotifyLink) => Promise<void>;
  /** Settings > Links: where links from your work open. */
  linksOpenIn?: () => LinksOpenIn;
  /** Opens a link in the system browser. */
  openExternal?: (url: string) => Promise<void>;
  /** Arguments the main window's renderer reads before its first paint (theme). */
  rendererArguments: () => string[];
  /** A headless host has no screen: no floating windows, tray or shortcut; connected screens show its questions. */
  headless: boolean;
  /** This machine's name, as connected screens and phones show it. */
  machine: string;
  /** This host's Pane secret store, where secret cards save their answer. */
  secrets?: NotifyQueueEnvironment['secrets'];
  leases?: NotifyQueueEnvironment['leases'];
  /** Sends the shared state to every connected screen and phone (`notify:shared-changed`). */
  publish: (state: NotifySharedState) => void;
  /** Sends a command for a saved machine's question to that machine, under the id it knows the question by. */
  sendToMachine: (machineId: string, command: NotifyRemoteCommand) => Promise<void>;
  /**
   * Start lease on a lease card, on this desktop: reads 1Password (one prompt), stores and pushes the
   * lease. `machineId` is the saved machine the card came from, or null for this computer's own card.
   */
  startLease?: (item: NotifyItem, machineId: string | null) => Promise<NotifyLeaseGranted>;
  /** Reads a saved machine's state again, after it refused or missed a command. */
  refreshMachine: (machineId: string) => Promise<void>;
  /** The phone alert: sent about 90 s after a question starts ringing if it's still waiting, cleared when it stops (D-144). */
  onQuestion?: (event: { item: NotifyItem; open: boolean }) => void;
  /** WSL distros Pane runs agents in (its WSL projects'), whose homes get the instructions too. */
  wslDistros?: () => string[];
  /** The Session a Pane (and tab) works in; Approvals files each item under it. */
  sessionOf?: (paneId: string, panelId?: string) => NotifySession | undefined;
  /** Both Panes run for the same loop: a later run may --update or --took an earlier run's card. */
  sameLoop?: (callerPaneId: string, askerPaneId: string) => boolean;
  /** The project a Pane belongs to. */
  projectOf?: (paneId: string) => string | undefined;
  /** Every open Session by id, read once per fallback refresh. */
  sessionsById?: () => Map<string, NotifySession>;
  /** A Session's name and state, archived too; undefined once it's gone. */
  sessionRecord?: (sessionId: string) => { name: string; paneId: string; archived: boolean } | undefined;
  /** The saved machine a Session member's Pane runs on, when it isn't this computer. */
  memberMachine?: (paneId: string) => string | undefined;
  /**
   * To-dos (D-408): the to-do a question is about: `--todo T-n` when given (an unknown one throws),
   * else the one open to-do the asking tab is assigned to, if exactly one.
   */
  todoOf?: (panelId: string | undefined, explicit: string | undefined) => NotifyTodoLink | undefined;
  /** Hears Session changes, which can end their items. */
  onSessionsChanged?: (listener: () => void) => () => void;
  /** Every Session's unacknowledged worker reports; a blocked one's question is a card. */
  inbox?: {
    all(): RunpaneInboxItem[]; subscribe(listener: () => void): () => void; subscribeEnded(listener: (ended: SessionInboxEnded) => void): () => void; ack?(ids: readonly string[]): void;
    /** A moved Session's items leave, or arrive (T-44). */
    release?(ids: readonly string[]): RunpaneInboxItem[];
    takeIn?(items: readonly RunpaneInboxItem[]): void;
  };
  /** This machine's approvals table. */
  store?: ApprovalStore;
  /** How moving the saved inbox into the table went on this start. */
  importOutcome?: JsonStoreImportOutcome;
  /** Why this item's Pane or tab can no longer take an answer. */
  askerPaneGone?: (item: NotifyItem) => string | undefined;
  /** See NotifyQueueEnvironment. */
  askerClosing?: NotifyQueueEnvironment['askerClosing'];
  /** Hears Panes and tabs closing, which can end their items. */
  onAskersChanged?: (listener: () => void) => () => void;
  /** Types into an asker's tab once an agent is at its prompt; outcomes as NotifyQueueEnvironment's. */
  typeIntoTab?: NotifyQueueEnvironment['typeIntoTab'];
  /** Seconds since the person last used this computer; Infinity while its screen is locked. Absent: in use. */
  idleSeconds?: () => number;
  /**
   * Whether Dictate shows this computer's blocked tabs right now; a prompt asked in one of them
   * (`isTabPrompt`) then has its notice there.
   */
  dictateShowsTabs?: () => boolean;
  /** A chat tab on this computer: its questions block the tab, as a Claude prompt does. */
  isChatTab?: (panelId: string) => boolean;
  /** Shows a system notification under the person's desktop notification rules. */
  alert?: (title: string, body: string, onClick: () => void) => void;
  /** Where "Show cards on" leaves this machine (`cardsOnStatus`). Absent: whichever computer is in use. */
  cardsOn?: NotifyQueueEnvironment['cardsOn'];
  /** Whether a tab still exists. */
  tabAlive?: (panelId: string) => boolean;
}

/** A computer rings only if used in the last 2 minutes (D-144). */
const IN_USE_SECONDS = 120;
/** How often Pane re-reads that, while it matters (`inUseMatters`). */
const IN_USE_POLL_MS = 5_000;
const SWEEP_MS = 60_000;
/** How long the shelf's page takes to end on All clear (the last card leaving, the pill, its fade). */
const SHELF_ALL_CLEAR_MS = 4_200;
/** Bursts of Pane and Session events settle before one sweep. */
const SWEEP_SETTLE_MS = 500;

/** The phone is pushed for what's still waiting after this long (D-144; tests shorten it). */
function pushAfterMs(): number {
  const configured = Number(process.env.PANE_APPROVALS_PUSH_AFTER_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 90_000;
}

/**
 * Pane Notify in the main process: the queue plus every surface that shows it (the floating
 * strip and round, the tray icon, the main window) and the answer-all shortcut.
 */
export class NotifyService {
  readonly queue: NotifyQueue;
  private readonly windows: NotifyWindows;
  private readonly tray: NotifyTray;
  private shortcut: string | null = null;
  private shortcutRegistered = true;
  private broadcastPending = false;
  private lastSettings: NotifySettings;
  private lastAppearance: string;
  private instructionFiles: NotifyInstructionsFile[] = [];
  private homeSkill: boolean;
  /** One WSL sync at a time, in the order the settings changed. */
  private wslSync: Promise<void> = Promise.resolve();
  private lastShared = '';
  private lastStates = new Map<string, boolean>();
  private readonly pushTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pushed = new Set<string>();
  private mainWindowFocused = false;
  private readonly stoppers: Array<() => void> = [];
  private readonly timers: Array<ReturnType<typeof setInterval>> = [];
  private sweepTimer?: ReturnType<typeof setTimeout>;
  private inUseTimer?: ReturnType<typeof setInterval>;
  /** Autopilot's chat tab while it's on (set once Autopilot starts): it reads replies no one else can. */
  private autopilotReader?: () => { panelId: string } | undefined;
  /** When each item last came back ready again, as the phone was last told. */
  private readyAgainSeen = new Map<string, number>();

  constructor(private readonly deps: NotifyServiceDependencies) {
    this.lastSettings = this.settings();
    this.homeSkill = isPaneHomeSkillEnabled(deps.configManager.getConfig());
    this.lastAppearance = appearanceKey(deps.configManager.getConfig());
    this.queue = new NotifyQueue({
      settings: () => this.settings(),
      showOutsideSupported: !deps.headless && canFloatOverOtherApps(),
      shortcutRegistered: () => this.shortcutRegistered,
      instructionFiles: () => this.instructionFiles,
      machine: deps.machine,
      machineId: deps.configManager.getConfig().machineId,
      secrets: deps.secrets,
      leases: deps.leases,
      sessionOf: deps.sessionOf,
      sameLoop: deps.sameLoop,
      savedMachineIds: () => (deps.configManager.getConfig().remoteDaemon?.client.computers ?? []).map(computer => computer.id),
      projectOf: deps.projectOf,
      store: deps.store,
      askerGone: (item) => this.askerGone(item),
      askerClosing: deps.askerClosing,
      todosOff: () => !todosEnabled(deps.configManager.getConfig()),
      inUse: deps.idleSeconds ? () => (deps.idleSeconds?.() ?? 0) < IN_USE_SECONDS : undefined,
      screenReader: deps.headless ? undefined : () => app.accessibilitySupportEnabled,
      cardsOn: deps.cardsOn,
      typeIntoTab: deps.typeIntoTab,
      tabAlive: deps.tabAlive,
      autopilotReader: () => this.autopilotReader?.(),
      workerQuestionGone: (inboxId) => {
        try {
          deps.inbox?.ack?.([inboxId]);
        } catch (error) {
          console.warn('[Notify] Could not clear a closed question from its inbox; the orchestrator can still ack it:', error);
        }
      },
    });
    this.windows = new NotifyWindows({
      rendererArguments: deps.rendererArguments,
      onRoundClosed: () => this.queue.setRoundOpen(false),
    });
    this.tray = new NotifyTray({
      openRound: (itemId) => this.openRound(itemId),
      setShowOutsidePane: (show) => {
        this.updateSettings({ showOutsidePane: show }).catch((error: Error) => {
          // The menu flipped its checkbox; redraw it from the setting that is still saved.
          console.error(`[Notify] Show outside Pane was not saved because Pane could not write its config (${error.message}). The setting is unchanged. Free disk space or fix the config folder's permissions, then try again in Settings → Approvals.`);
          this.scheduleBroadcast();
        });
      },
      pause: () => this.queue.run({ type: 'pause', minutes: 60 }),
      resume: () => this.queue.run({ type: 'resume' }),
      openInbox: () => this.navigate('inbox'),
      openSettings: () => this.navigate('settings'),
    });
    this.queue.on('change', () => {
      this.scheduleBroadcast();
      this.syncInUsePoll();
    });
    this.queue.on('chime', () => this.sendToMainWindow('notify:chime'));
    deps.configManager.on('config-updated', (config: AppConfig) => {
      const homeSkill = isPaneHomeSkillEnabled(config);
      const homeSkillChanged = homeSkill !== this.homeSkill;
      this.homeSkill = homeSkill;
      const instructionsChanged = this.applySettings(notifySettings(config));
      // "Show cards on" moves the strip and the chime at once, not on the next poll.
      this.queue.pollInUse();
      // Turning Approvals back on can bring back a saved card with no queue change.
      this.syncInUsePoll();
      // The block names the `pane` skill only while it is installed.
      if (homeSkillChanged && !instructionsChanged && this.lastSettings.enabled) this.syncInstructions(true);
      // The floating windows read the palette when they load, so a new palette recreates them.
      const appearance = appearanceKey(config);
      if (appearance === this.lastAppearance) return;
      this.lastAppearance = appearance;
      this.windows.destroy();
      this.scheduleBroadcast();
    });
    this.applyShortcut(this.lastSettings);
    this.syncInstructions(this.lastSettings.enabled);
    if (deps.inbox) {
      this.stoppers.push(deps.inbox.subscribe(() => this.addWorkerQuestions()));
      this.stoppers.push(deps.inbox.subscribeEnded((ended) => this.workerQuestionEnded(ended)));
    }
    this.addWorkerQuestions();
    const outcome = deps.importOutcome;
    if (outcome?.status === 'failed') this.queue.setImportError({ code: outcome.error.code ?? 'ERR_JSON_STORE_IMPORT', message: outcome.error.message, next: outcome.error.next ?? 'Restart Pane to retry.' });
    // Today's backlog, once, on the first start of this build (J25).
    if (outcome?.status === 'imported') this.queue.upgradeCleanup();
    for (const subscribe of [deps.onSessionsChanged, deps.onAskersChanged]) {
      const stop = subscribe?.(() => this.scheduleSweep());
      if (stop) this.stoppers.push(stop);
    }
    this.timers.push(setInterval(() => this.queue.sweep(), SWEEP_MS));
    for (const timer of this.timers) timer.unref?.();
    this.queue.sweep();
    this.scheduleBroadcast();
  }

  /** Each worker's blocked question is a card from the start (J7). */
  /**
   * A worker's question's to-do; a `--todo` that no longer resolves leaves the card unlinked rather than lost.
   * T-51 (D-1 C): a member on another machine (`machine`) means this machine's to-do, since the Session is
   * here; its machine checked nothing (D-4), so a miss is said in the log instead of passing silently.
   */
  private workerTodo(panelId: string, explicit: string | undefined, machine: string | undefined): NotifyTodoLink | undefined {
    try {
      return this.deps.todoOf?.(panelId, explicit);
    } catch (error) {
      if (machine && explicit) console.warn(`[Notify] A worker on ${machine} asked about ${explicit}, which is no open to-do on this machine (the Session's), so its card is not linked to a to-do: ${reasonOf(error)}`);
      return undefined;
    }
  }

  private addWorkerQuestions(): void {
    const inbox = this.deps.inbox;
    if (!inbox) return;
    const carded = new Set<string>();
    for (const entry of inbox.all()) {
      const question = entry.kind === 'report' && entry.report?.state === 'blocked' ? entry.report.question?.trim() : undefined;
      const at = Date.parse(entry.at);
      if (!question || !Number.isFinite(at)) continue;
      // One card per tab's question, however many Sessions the worker's Pane is in.
      const once = `${entry.panelId}:${entry.at}`;
      if (carded.has(once)) continue;
      carded.add(once);
      // Carded already: its status file isn't read again on every inbox change.
      if (this.queue.holdsWorkerQuestion(entry.id)) continue;
      // A worker on another machine names it: the card says where to go to see its tab.
      const machine = this.deps.memberMachine?.(entry.paneId);
      const session = this.deps.sessionRecord?.(entry.sessionId);
      // The status file's needs_you, never its JSON: the question's why, its options and files.
      // Tidied when the question is an old paragraph (P8); a report recorded before the check stays as sent.
      // D-81: the worker's status file, which its report named, opens beside the card. Only this
      // machine's own file is read: another machine's path names a file over there.
      const card = workerCard(entry.report?.summary, question, {
        quietly: true,
        summaryPath: entry.report?.summaryPath,
        readStatusFile: entry.report?.summaryTruncated === true && !machine,
        statusLabel: `${entry.paneName} status`,
        choices: entry.report?.choices,
        questions: entry.report?.questions,
        compact: entry.report?.compact,
        actIn: entry.report?.actIn ? { pane: entry.paneId, ...entry.report.actIn } : undefined,
      });
      const source: NotifySource = { paneId: entry.paneId, panelId: entry.panelId, name: machine ? `${entry.paneName} on ${machine}` : entry.paneName, agent: agentName(entry.agentType) };
      if (session) source.session = { id: entry.sessionId, name: session.name, paneId: session.paneId };
      this.queue.addWorkerQuestion({
        id: entry.id,
        question: card.title,
        source,
        at,
        // The Session it was filed in, even after the worker has moved or the Session closed.
        connected: { kind: 'session', id: entry.sessionId, name: session?.name ?? 'Closed Session', paneId: session?.paneId ?? '' },
        // Its files are over there: the same path here is another file.
        links: machine ? card.links?.map(link => ('path' in link ? { ...link, machine } : link)) : card.links,
        context: card.context,
        choices: card.choices,
        questions: card.questions,
        compact: card.compact,
        asSent: card.asSent,
        todo: this.workerTodo(entry.panelId, entry.report?.todo, machine),
        ...summaryFiles(entry.report?.summaryPath, card.summaryPage),
      });
    }
  }

  // ── A Session moving to another machine (T-44) ─────────────────────────

  /**
   * Before the move stops the Session's tabs: its waiting cards are held, and any its tabs post
   * until the pack, so stopping them doesn't end them.
   */
  holdMovingApprovals(moveId: string, ids: readonly string[], panelIds: readonly string[]): string[] {
    return this.queue.holdForMove(moveId, ids, panelIds);
  }

  /** The move ended before it took them: they are this machine's again. */
  releaseMovingApprovals(moveId: string, ids: readonly string[]): void {
    this.queue.releaseMoveHold(moveId, ids);
  }

  /** What the move would take, changing nothing: each waiting card, with a worker question's inbox item. Saved before anything is taken. */
  movingApprovals(ids: readonly string[]): MovedApproval[] {
    const wanted = new Set(ids);
    const reports = new Map((this.deps.inbox?.all() ?? []).map(report => [report.id, report]));
    return this.queue.snapshot().items.filter(item => wanted.has(item.id) && item.state === 'waiting' && (item.machineId ?? 'local') === 'local').map(item => {
      const approval: MovedApproval = { item: JSON.parse(JSON.stringify(item)) };
      const report = item.originKind === 'worker' ? reports.get(item.id) : undefined;
      if (report) approval.report = report;
      return approval;
    });
  }

  /**
   * The move packs: the held cards leave this machine, each worker question with its inbox item
   * (which the orchestrator acks), and those answered meanwhile stay here with their answer.
   */
  takeMovingApprovals(moveId: string, ids: readonly string[], target: string): MovedApprovalsTaken {
    const { carried, stayed } = this.queue.takeForMove(moveId, ids, target);
    const reports = new Map((this.deps.inbox?.release?.(carried.filter(item => item.originKind === 'worker').map(item => item.id)) ?? []).map(report => [report.id, report]));
    const approvals = carried.map(item => {
      const approval: MovedApproval = { item };
      const report = reports.get(item.id);
      if (report) approval.report = report;
      return approval;
    });
    return { carried: approvals, stayed };
  }

  /** Approvals that arrived with a moved Session, or came back from a move that didn't happen: each card first, so its worker question isn't carded twice. */
  adoptMovedApprovals(approvals: readonly MovedApproval[]): void {
    this.queue.takeIn(approvals.map(approval => approval.item));
    const reports = approvals.flatMap(approval => approval.report ? [approval.report] : []);
    if (reports.length) this.deps.inbox?.takeIn?.(reports);
  }

  private workerQuestionEnded({ id, how, decision }: SessionInboxEnded): void {
    if (decision) this.queue.recordDecision(id, decision);
    if (how === 'moved-on') this.queue.endWorkerQuestion(id, 'the worker moved on');
    // An ack records what the relay returned; a card the worker since reopened stays open.
    else this.queue.endWorkerQuestion(id, 'its orchestrator dealt with it', true);
  }

  /** The liveness rule (D-147): connected Session first, then the Pane and the tab that asked. */
  private askerGone(item: NotifyItem): string | undefined {
    const connected = item.connected;
    if (connected?.kind === 'session' && this.deps.sessionRecord) {
      const session = this.deps.sessionRecord(connected.id);
      if (!session) return 'Session closed';
      if (session.archived) return 'Session archived';
    }
    return this.deps.askerPaneGone?.(item);
  }

  /** Polls in use only while it changes what shows, starting from the state as it is now. */
  private syncInUsePoll(): void {
    const wanted = this.queue.inUseMatters();
    if (wanted === (this.inUseTimer !== undefined)) return;
    if (!wanted) {
      clearInterval(this.inUseTimer);
      this.inUseTimer = undefined;
      return;
    }
    this.inUseTimer = setInterval(() => this.queue.pollInUse(), IN_USE_POLL_MS);
    this.inUseTimer.unref?.();
    // The person may have come or gone while nothing polled.
    this.queue.pollInUse();
  }

  private scheduleSweep(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = undefined;
      this.queue.sweep();
    }, SWEEP_SETTLE_MS);
    this.sweepTimer.unref?.();
  }

  settings(): NotifySettings {
    return notifySettings(this.deps.configManager.getConfig());
  }

  /** Autopilot tells Notify where it reads replies, once it's set up. */
  setAutopilotReader(reader: () => { panelId: string } | undefined): void {
    this.autopilotReader = reader;
  }

  /** The `runpane:notify` daemon command. */
  ask(request: NotifyRequest, signal?: AbortSignal): Promise<NotifyResult> {
    const { resume, relays, aboutSession, returnAfterMs, caller, took, tookAs, close, status, update, asked, whatChanged, todoRef, ...question } = request;
    const source = this.describeSource(caller);
    if (!resume && took === undefined && update === undefined && close === undefined) {
      const todo = this.deps.todoOf?.(source.panelId, todoRef);
      if (todo) question.todo = todo;
    }
    // A reader saying how it took a reply, or updating the approval: not a new ask, so a worker may too.
    const reader = { paneId: source.paneId, panelId: source.panelId };
    if (took !== undefined) return Promise.resolve(this.queue.took(reader, took, tookAs ?? 'answer', status));
    if (close !== undefined) return Promise.resolve(this.queue.withdrawByAsker(reader, close));
    if (update !== undefined) {
      return this.queue.update(reader, update, {
        asked: asked ?? '', whatChanged: whatChanged ?? '',
        title: question.title, context: question.context, choices: question.choices, questions: question.questions, links: question.links, compact: question.compact,
      }, returnAfterMs, signal);
    }
    // D-79: in a Pane Session only the orchestrator asks the person; a worker asks its orchestrator.
    // Claude's and chat tabs' own prompts (the tool asking) don't come through here, so they still reach you.
    const session = !resume && source.paneId ? this.deps.sessionOf?.(source.paneId, source.panelId) : undefined;
    if (session && !session.orchestrator && !relays && this.settings().enabled) {
      return Promise.resolve({
        unavailable: 'Not shown to the person: in a Pane Session, only the orchestrator asks the person.',
        next: `Ask the ${session.name} orchestrator instead: run runpane report --state blocked --question "<your question>", then wait for its answer or carry on with anything that doesn't depend on it.`,
      });
    }
    return this.queue.ask({
      question: question.ui && question.title !== undefined ? { ...question, ui: question.ui, title: question.title } : undefined,
      resume,
      relays,
      returnAfterMs,
      source,
      connected: source.autopilot ? this.aboutSession(aboutSession) : undefined,
    }, signal);
  }

  /** The card an --update or --relays request changes, as it stands; undefined for a new card. */
  storedCard(request: NotifyRequest): CardFields | undefined {
    if (request.update !== undefined) {
      const source = this.describeSource(request.caller);
      return this.queue.storedCard({ update: request.update, reader: { paneId: source.paneId, panelId: source.panelId } });
    }
    return request.relays ? this.queue.storedCard({ relays: request.relays }) : undefined;
  }

  /**
   * Where the item this request leaves serving came from: the stored item an --update or --relays
   * changes (it keeps its source), else the new card's source as the queue files it. Its scope is
   * what the item's pages load from when served, so the post-time check uses the same (T-181).
   */
  servedFrom(request: NotifyRequest): Pick<NotifyItem, 'source' | 'connected'> {
    const source = this.describeSource(request.caller);
    const stored = request.update !== undefined
      ? this.queue.storedItem({ update: request.update, reader: { paneId: source.paneId, panelId: source.panelId } })
      : request.relays ? this.queue.storedItem({ relays: request.relays }) : undefined;
    if (stored) return stored;
    return { source: this.queue.filedSource(source), connected: source.autopilot ? this.aboutSession(request.aboutSession) : undefined };
  }

  /** Autopilot's own item links to the Session it's about, or to its chat (D-168). */
  private aboutSession(about: string | undefined): NotifyConnected | undefined {
    const wanted = about?.trim();
    if (!wanted) return undefined;
    for (const session of this.deps.sessionsById?.().values() ?? []) {
      if (session.id === wanted || session.name === wanted) return { kind: 'session', id: session.id, name: session.name, paneId: session.paneId };
    }
    throw new PaneError('ERR_NOTIFY_INVALID', `Pane can't link this notify call to the Session "${wanted}": no open Session has that id or name. Nothing was shown.`, 'Pass a Session from runpane sessions list, or leave aboutSession out.');
  }

  snapshot(): NotifySnapshot {
    return this.queue.snapshot();
  }

  /**
   * Autopilot acts on an item, wherever it lives (D-165): this machine's it applies here; another
   * machine's goes there, which applies it and records "by Autopilot". Nothing is queued.
   */
  async agentAct(action: NotifyAgentAction): Promise<NotifyAgentActed & { machine?: string }> {
    const target = this.queue.remoteTarget(action.id);
    if (!target) return this.queue.agentAct({ ...action, machine: this.deps.machine });
    if (!target.online) {
      throw new PaneError('ERR_APPROVALS_MACHINE_OFFLINE', `${target.machine} is offline, so Autopilot can't change its items. Nothing was sent.`, `Try again when ${target.machine} is back; its items return by themselves.`);
    }
    const sent: NotifyAgentAction = action.type === 'agent-rewrite' ? { ...action, newId: randomUUID() } : action;
    try {
      await this.deps.sendToMachine(target.machineId, { ...sent, id: target.id, machine: this.deps.machine });
    } catch (error) {
      void this.deps.refreshMachine(target.machineId);
      const code = error instanceof Error && 'code' in error ? String(error.code) : '';
      if (code.startsWith('ERR_NOTIFY') || code.startsWith('AUTOPILOT') || UNREACHABLE_CODES.has(code)) throw error;
      // A machine too old for these commands refuses them when it decodes them.
      throw new PaneError('ERR_APPROVALS_OWNER_TOO_OLD', `${target.machine} refused this (${error instanceof Error ? error.message : String(error)}). It may run an older Pane that can't take Autopilot's answers. Nothing was changed there.`, `Update Pane on ${target.machine}.`);
    }
    return { id: sent.type === 'agent-rewrite' && sent.newId ? `${target.machineId}:${sent.newId}` : action.id, machine: target.machine };
  }

  /** Lease cards whose Start lease is waiting on 1Password here. */
  private readonly leasesStarting = new Set<string>();

  async run(command: NotifyCommand): Promise<void> {
    switch (command.type) {
      case 'open-round': this.openRound(command.id); return;
      case 'close-round': this.windows.closeRound(); return;
      case 'open-inbox': this.navigate('inbox'); return;
      case 'show-details': await this.updateSettings({ showDetails: command.shown }); return;
      case 'open-in-pane': await this.openInPane(command.id); return;
      case 'ask-agent': this.askAgentInMainWindow(command.id); return;
      case 'open-resources': this.openResourcesFor(command.id); return;
      case 'open-link': await this.openLink(command.id, command.index, command.paneId); return;
      case 'open-url': await this.openUrl(command.id, command.url); return;
      default: {
        const remote = 'id' in command && command.id ? this.queue.remoteTarget(command.id) : null;
        const sent = command.type === 'answer' ? await this.withLease(command, remote?.machineId ?? null) : command;
        if (remote && 'id' in sent) await this.runOnMachine(sent);
        else await this.queue.run(sent);
      }
    }
  }

  /**
   * Start lease pressed on a lease card here: this desktop reads 1Password and pushes the lease first,
   * then the Approve carries it to the machine that holds the card. A failure keeps the card waiting.
   */
  private async withLease<Command extends Extract<NotifyCommand, { type: 'answer' }>>(command: Command, machineId: string | null): Promise<Command> {
    const { answer } = command;
    if (!('approved' in answer) || !answer.approved || answer.lease) return command;
    const item = this.queue.find(command.id);
    if (!item?.lease) return command;
    if (!this.deps.startLease) {
      throw new PaneError('SECRET_LEASE_NEEDS_DESKTOP', 'This Pane can\'t start leases, because it has no 1Password access here. Nothing was leased.', 'Press Start lease in Pane on your Mac or PC.');
    }
    // One Start lease at a time per card: a second press while 1Password asks would read it twice.
    if (this.leasesStarting.has(command.id)) {
      throw new PaneError('SECRET_LEASE_STARTING', 'This lease is already starting: 1Password is asking. Nothing else was sent.', 'Approve or dismiss the 1Password prompt.');
    }
    this.leasesStarting.add(command.id);
    this.queue.noteLeaseError(command.id, null);
    try {
      return { ...command, answer: { ...answer, lease: await this.deps.startLease(item, machineId) } };
    } catch (error) {
      this.queue.noteLeaseError(command.id, error instanceof PaneError ? paneErrorText(error) : error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      this.leasesStarting.delete(command.id);
    }
  }

  /** The `notify:remote-command` daemon command: another screen or a phone acts on this machine's question. */
  async runRemote(command: NotifyRemoteCommand, device: string, teammate: string | null): Promise<void> {
    if (command.type === 'open-link') {
      await this.openLink(command.id, command.index, command.paneId);
      return;
    }
    // A phone on Autopilot's machine answers an item another machine holds (D-165): this machine passes it on.
    const target = this.queue.remoteTarget(command.id);
    if (target) {
      // The other machine sees this one as the sender, so a teammate's answer to a secret card stops here,
      // and so does a teammate acting as Autopilot, which it would record as Autopilot's (F-8).
      if (teammate && command.type.startsWith('agent-')) {
        throw new PaneError('ERR_NOTIFY_NOT_AUTOPILOT', `${teammate} can't act as Autopilot on ${target.machine}. Nothing was sent.`, 'Answer or close it as yourself instead.');
      }
      if (teammate && target.ui === 'secret') throw teammateSecretRefusal(teammate, 'answer a secret card');
      if (!target.online) throw new PaneError('ERR_APPROVALS_MACHINE_OFFLINE', `${target.machine} is offline, so this item can't change. Nothing was sent.`, `Try again when ${target.machine} is back.`);
      await this.deps.sendToMachine(target.machineId, { ...command, id: target.id });
      return;
    }
    await this.queue.runRemote(command, device, teammate);
  }

  sharedState(): NotifySharedState {
    return this.queue.sharedState();
  }

  /**
   * A command for a saved machine's question: it goes to that machine only, under the id the
   * machine knows the question by. What stays on this screen runs here.
   */
  private async runOnMachine(command: Exclude<Extract<NotifyCommand, { id: string }>, { type: 'open-in-pane' | 'open-link' | 'open-url' | 'ask-agent' | 'open-resources' }>): Promise<void> {
    const target = this.queue.remoteTarget(command.id);
    if (!target) return;
    if (command.type === 'close' || command.type === 'reopen' || command.type === 'override') {
      if (!target.online) {
        throw new PaneError('ERR_APPROVALS_MACHINE_OFFLINE', `${target.machine} is offline, so this item can't change. Nothing was sent.`, `Try again when ${target.machine} is back.`);
      }
      try {
        await this.deps.sendToMachine(target.machineId, { ...command, id: target.id });
      } finally {
        void this.deps.refreshMachine(target.machineId);
      }
      return;
    }
    if (command.type === 'hover-info') {
      this.queue.run(command);
      return;
    }
    let machineCommand: NotifyRemoteCommand;
    if (command.type === 'remind') {
      const { after } = command;
      // "When I switch to Pane" waits for this Pane only.
      if (after === 'pane') {
        this.queue.remindHere(command.id);
        return;
      }
      machineCommand = { ...command, id: target.id, after };
    } else {
      machineCommand = { ...command, id: target.id };
    }
    // ✕ on a "Sent to" or "Stopped waiting" card only clears this screen's strip.
    if (command.type === 'dismiss' && !this.queue.snapshot().queue.includes(command.id)) {
      this.queue.run(command);
      return;
    }
    if (!target.online) {
      // The person typed an answer: say it went nowhere, rather than let the card fold away (F-2).
      if (command.type === 'answer') throw new PaneError('ERR_APPROVALS_MACHINE_OFFLINE', `Not sent: ${target.machine} is offline, so your answer didn't reach it.`, `Answer again when ${target.machine} is back.`);
      // An Undo that went nowhere must say so too: the answer is still on its way to the agent.
      if (command.type === 'undo') throw new PaneError('ERR_APPROVALS_MACHINE_OFFLINE', `Not undone: ${target.machine} is offline, so your answer stands.`, `Reopen the approval when ${target.machine} is back.`);
      return;
    }
    if (command.type === 'answer') {
      // A second press before the machine replies: the first answer is already on its way.
      if (this.queue.isSendingHere(command.id)) return;
      // Before the send: the machine's next state can arrive before its reply does.
      this.queue.startSendingHere(command.id);
    }
    try {
      await this.deps.sendToMachine(target.machineId, machineCommand);
      if (command.type === 'answer') {
        this.queue.endSendingHere(command.id, true);
        // Its reply can land before its new state, which may never come if the stream dropped: read it.
        void this.deps.refreshMachine(target.machineId);
      }
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : '';
      console.warn(`[Notify] ${command.type} was not sent to ${target.machine}:`, error);
      if (command.type === 'answer' && code === DELIVERY_UNKNOWN_CODE) {
        // The machine may have taken the answer: the card keeps reading "Sent to" until its state says.
        await this.deps.refreshMachine(target.machineId);
        // Its state moved the card on, so the answer landed, and Undo works from here.
        if (!this.queue.isSendingHere(command.id)) return;
      }
      if (command.type === 'answer') this.queue.endSendingHere(command.id, false);
      // The cards say so until a read of the machine succeeds: now, if the link is back, or on reconnect.
      if (UNREACHABLE_CODES.has(code)) this.queue.setRemote(target.machineId, { machine: target.machine, online: false });
      // Refused (another screen got there first, or the hold ended): the machine's state says how.
      const refreshed = this.deps.refreshMachine(target.machineId);
      if (command.type === 'answer') {
        throw UNREACHABLE_CODES.has(code)
          ? new PaneError('ERR_APPROVALS_MACHINE_OFFLINE', `Not sent: ${target.machine} went offline, so your answer didn't reach it.`, `Answer again when ${target.machine} is back.`)
          : error;
      }
      if (command.type === 'undo') {
        // Its reply may be all that was lost: the machine's state says whether the answer came back.
        await refreshed;
        if (this.queue.snapshot().items.find(item => item.id === command.id)?.state === 'sent') {
          throw UNREACHABLE_CODES.has(code)
            ? new PaneError('ERR_APPROVALS_MACHINE_OFFLINE', `Not undone: ${target.machine} went offline, so your answer stands.`, `Reopen the approval when ${target.machine} is back.`)
            : error;
        }
      }
    }
  }

  setMainWindowFocused(focused: boolean): void {
    this.mainWindowFocused = focused;
    this.queue.setPaneFocused(focused);
  }

  resizeWindow(sender: Electron.WebContents, size: NotifyWindowSize): void {
    this.windows.resize(sender, size);
  }

  /** The shelf's page asks for the keyboard: a click on a card, or a text field. */
  focusWindow(sender: Electron.WebContents): void {
    if (this.windows.isShelf(sender)) this.windows.focusShelf();
  }

  /** The shelf's page gives the keyboard back to the app you were in. */
  releaseWindow(sender: Electron.WebContents): void {
    this.windows.releaseShelf(sender);
  }

  setShelfMouse(sender: Electron.WebContents, interactive: boolean): void {
    this.windows.setShelfMouse(sender, interactive);
  }

  setShelfHitAreas(sender: Electron.WebContents, rects: NotifyShelfRect[]): void {
    this.windows.setShelfHitAreas(sender, rects);
  }

  takeShelfOpen(sender: Electron.WebContents): NotifyShelfOpen | null {
    return this.windows.takePendingOpen(sender);
  }

  /**
   * Windows and Linux quit when the last window closes. Hidden floating windows still count, so
   * once only they are left they close too, and Pane quits as it did before Notify.
   */
  closeFloatingWindowsIfAlone(): void {
    if (process.platform === 'darwin') return;
    const others = BrowserWindow.getAllWindows().filter(window => !window.isDestroyed() && !this.windows.isNotifyWindow(window.webContents));
    if (others.length === 0) this.windows.destroy();
  }

  dispose(): void {
    for (const stop of this.stoppers) stop();
    for (const timer of this.timers) clearInterval(timer);
    clearTimeout(this.sweepTimer);
    clearInterval(this.inUseTimer);
    for (const timer of this.pushTimers.values()) clearTimeout(timer);
    this.queue.dispose();
    if (this.shortcut) globalShortcut.unregister(this.shortcut);
    if (!this.deps.headless) this.showBadge(0);
    this.tray.destroy();
    this.windows.destroy();
  }

  /** Puts Pane itself in the tray menu: agents running, Open Pane, Quit and stop agents. */
  showAppInTray(app: PaneTrayApp): void {
    this.tray.setApp(app);
  }

  /** Pane runs without its window, so the tray icon shows even while Approvals is off. */
  setRunningInBackground(background: boolean): void {
    this.tray.setBackground(background);
  }

  /**
   * Answer all (the shortcut over another app, or the tray): while the shelf floats, it opens the
   * shelf's card with the keyboard (D-49); otherwise the round.
   */
  private openRound(itemId?: string): void {
    if (!this.settings().enabled || !this.queue.hasWaiting()) return;
    if (this.queue.snapshot().stripSurface === 'window') {
      this.windows.openShelfCard(itemId ? { id: itemId } : {});
      return;
    }
    this.queue.setRoundOpen(true);
    this.windows.openRound(itemId);
  }

  /** A pane:// link to a tab: Open in Pane for the tab's oldest waiting question, if one waits. */
  async showWaitingCard(paneId: string, panelId: string): Promise<void> {
    const itemId = this.queue.waitingCardFrom(paneId, panelId);
    if (itemId) await this.openInPane(itemId);
  }

  /** Open in Pane: Pane comes to the front on Approvals, with this item selected beside its Session or Pane. */
  private async openInPane(itemId: string): Promise<void> {
    if (!this.queue.snapshot().items.some(candidate => candidate.id === itemId)) return;
    this.windows.closeRound();
    this.navigate({ approval: itemId });
  }

  /**
   * A link in a card's text. The floating card's window has no Settings, so main decides: a web link
   * from a Pane opens beside that Pane in the main window, raised and showing it (the window opens
   * the tab, as any link from your work); anything else, or System browser in Settings > Links,
   * opens in the system browser.
   */
  private async openUrl(itemId: string, url: string): Promise<void> {
    const item = this.queue.snapshot().items.find(candidate => candidate.id === itemId);
    const paneId = item?.source.paneId;
    const window = this.deps.getMainWindow();
    const web = /^https?:\/\//i.test(url);
    if (paneId && web && window && !window.isDestroyed() && this.deps.linksOpenIn?.() !== 'system') {
      this.navigate({ link: url, paneId });
      return;
    }
    if (!this.deps.openExternal) throw new PaneError('ERR_NOTIFY_LINK_OPEN', 'Pane has no way to open links here, so nothing was opened.', 'Copy the link and open it yourself.');
    await this.deps.openExternal(url);
  }

  /**
   * Approvals: a related link opens as a tab of the Pane shown beside the card. A file outside
   * that Pane's worktree opens in the asking Pane instead.
   */
  private async openLink(itemId: string, index: number, shownPaneId: string | undefined): Promise<void> {
    const item = this.queue.snapshot().items.find(candidate => candidate.id === itemId);
    const link = item?.links?.[index];
    if (!item || !link || !this.deps.openLink) {
      throw new PaneError('ERR_APPROVALS_LINK_GONE', 'That link is no longer on the card, so nothing was opened.', 'Open the link from the card again.');
    }
    const openLink = this.deps.openLink;
    // A tab opens in its own Pane, whichever Pane shows beside the card.
    if (isTabLink(link)) {
      try {
        await openLink(link.pane, link);
        return;
      } catch (error) {
        throw new PaneError('ERR_APPROVALS_LINK_OPEN',
          `Pane couldn't open the tab ${link.label} (${error instanceof Error ? error.message : String(error)}). Nothing was opened.`,
          'The tab may be closed, or on another machine: open its Pane from the card.');
      }
    }
    // A Session's workspace Pane holds no checkout, so a file outside the shown Pane's worktree
    // opens there as a page (file://), as orchestrators show pages; only then the asking Pane.
    const attempts: Array<[string, NotifyLink]> = [];
    if (shownPaneId) {
      attempts.push([shownPaneId, link]);
      if ('path' in link) attempts.push([shownPaneId, { label: link.label, url: pathToFileURL(link.path).href }]);
    }
    if (item.source.paneId && item.source.paneId !== shownPaneId) attempts.push([item.source.paneId, link]);
    let failure: unknown;
    for (const [paneId, target] of attempts) {
      try {
        await openLink(paneId, target);
        return;
      } catch (error) {
        failure = error;
      }
    }
    throw new PaneError('ERR_APPROVALS_LINK_OPEN',
      `Pane couldn't open ${link.label} as a tab (${failure instanceof Error ? failure.message : 'the card names no Pane'}). Nothing was opened.`,
      !isTabLink(link) && 'url' in link ? 'Open the address in your browser.' : 'Check the file still exists inside the asking Pane\'s folder.');
  }

  /**
   * A health card's Ask an agent clicked in a floating window: the main window comes forward and
   * asks there, where the active machine and the Session it opens are.
   */
  private askAgentInMainWindow(itemId: string): void {
    if (!this.queue.snapshot().items.some(candidate => candidate.id === itemId && candidate.machineHealth)) return;
    this.windows.closeRound();
    this.navigate({ askAgent: itemId });
  }

  /** A health card's Open Resources clicked in a floating window, about the machine that raised it. */
  private openResourcesFor(itemId: string): void {
    const item = this.queue.find(itemId);
    if (!item?.machineHealth) return;
    this.windows.closeRound();
    this.navigate({ resources: item.machineId ?? 'local' });
  }

  private navigate(target: NotifyNavigateTarget): void {
    const window = this.deps.getMainWindow();
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    if (process.platform === 'darwin') app.focus({ steal: true });
    window.webContents.send('notify:navigate', target);
  }

  private async updateSettings(update: Partial<NotifySettings>): Promise<void> {
    await this.deps.configManager.updateConfig({ notify: update });
  }

  /** Returns whether it synced the instruction files. */
  private applySettings(next: NotifySettings): boolean {
    const previous = this.lastSettings;
    this.lastSettings = next;
    if (previous.enabled && !next.enabled) this.queue.turnOff();
    if (previous.shortcut !== next.shortcut || previous.enabled !== next.enabled) this.applyShortcut(next);
    if (previous.enabled !== next.enabled) this.syncInstructions(next.enabled);
    this.scheduleBroadcast();
    return previous.enabled !== next.enabled;
  }

  /**
   * Keeps Pane's block in the agents' user-level instruction files while Notify is on: this
   * machine's home now, and on Windows each WSL project's distro home once it answers.
   */
  private syncInstructions(enabled: boolean): void {
    // PANE_DIR isolates app data, not the person's agent configuration: isolated runtimes leave it alone.
    if (process.env.PANE_DISABLE_OS_INTEGRATION === '1') return;
    const options = { homeSkill: this.homeSkill };
    const local = syncNotifyInstructions(enabled, options);
    this.instructionFiles = local;
    const distros = process.platform === 'win32' ? [...new Set(this.deps.wslDistros?.() ?? [])] : [];
    if (distros.length === 0) return;
    this.wslSync = this.wslSync
      .then(() => syncWslNotifyInstructions(enabled, options, distros))
      .then(wsl => {
        // A later sync already replaced this one's local results.
        if (this.instructionFiles !== local) return;
        this.instructionFiles = [...local, ...wsl];
        this.scheduleBroadcast();
      })
      .catch((error: Error) => console.warn('[Notify] Pane could not update the instructions in WSL homes:', error));
  }

  private applyShortcut(settings: NotifySettings): void {
    if (this.shortcut) globalShortcut.unregister(this.shortcut);
    this.shortcut = null;
    this.shortcutRegistered = true;
    if (this.deps.headless || !settings.enabled || !settings.shortcut) return;
    try {
      // register() returns false when another app already holds the shortcut.
      // While Pane is in front the shortcut goes to Approvals and back (D-251); over other apps it opens the round.
      this.shortcutRegistered = globalShortcut.register(settings.shortcut, () => {
        if (this.mainWindowFocused) this.navigate('toggle-inbox');
        else this.openRound();
      });
    } catch (error) {
      console.warn(`[Notify] ${settings.shortcut} is not a shortcut Pane can register:`, error);
      this.shortcutRegistered = false;
    }
    if (this.shortcutRegistered) this.shortcut = settings.shortcut;
  }

  private describeSource(caller: NotifyCaller): NotifySource {
    const pane = this.deps.findPane(caller);
    const agent = caller.agent?.trim() || (pane?.agentType ? agentConfig(pane.agentType)?.label : undefined) || 'Agent';
    if (pane) {
      const source: NotifySource = { paneId: pane.paneId, name: pane.name, agent };
      if (pane.panelId) source.panelId = pane.panelId;
      if (pane.paneId.startsWith(AUTOPILOT_OWNER_PANE_PREFIX)) { source.autopilot = true; source.name = 'Autopilot'; }
      return source;
    }
    return { name: caller.cwd ? path.basename(caller.cwd) : 'Outside Pane', agent };
  }

  /**
   * Coalesces a burst of queue changes into one snapshot per tick. Deferred, so a card command's
   * `notify:run` reply reaches the renderer before the snapshot it causes: a closed card's column
   * moves on to the next card from the reply, before the card leaves Waiting (D-121). Keep it so.
   */
  private scheduleBroadcast(): void {
    if (this.broadcastPending) return;
    this.broadcastPending = true;
    setImmediate(() => {
      this.broadcastPending = false;
      this.broadcast();
    });
  }

  private broadcast(): void {
    this.publishShared();
    const unannounced = this.queue.takeUnannounced();
    if (this.deps.headless) return;
    const snapshot = this.queue.snapshot();
    if (snapshot.stripSurface === 'window') {
      this.windows.showShelf();
      this.queue.noteStripShown();
    } else {
      // The last approval answered over another app: the shelf ends on All clear before it hides.
      const allClear = snapshot.strip === null && !this.mainWindowFocused && snapshot.settings.enabled && snapshot.pausedUntil === null;
      this.windows.hideShelf(allClear ? SHELF_ALL_CLEAR_MS : 0);
      if (snapshot.stripSurface === 'pane') this.queue.noteStripShown();
    }
    if (!this.windows.isRoundOpen()) this.queue.setRoundOpen(false);
    this.tray.update({
      settings: snapshot.settings,
      waiting: this.queue.waitingItems().filter(item => item.staleSince === undefined && !item.quiet),
      paused: snapshot.pausedUntil !== null,
      showOutsideSupported: snapshot.showOutsideSupported,
    });
    this.showBadge(snapshot.settings.enabled ? snapshot.items.filter(item => countsAsWaiting(item) && !item.quiet).length : 0);
    this.announce(unannounced);
    this.sendToMainWindow('notify:snapshot', snapshot);
    for (const contents of this.windows.webContents()) contents.send('notify:snapshot', snapshot);
  }

  /** The count on Pane's Dock icon or launcher; on Windows, which has no count, a dot on the taskbar button. */
  private showBadge(count: number): void {
    if (process.platform === 'win32') {
      const window = this.deps.getMainWindow();
      if (window && !window.isDestroyed()) window.setOverlayIcon(count > 0 ? taskbarDot() : null, count > 0 ? `${count} waiting in Approvals` : '');
    } else {
      app.setBadgeCount(count);
    }
  }

  /** One system notification for what started waiting while Pane is in the background. */
  private announce(announced: NotifyItem[]): void {
    const items = this.deps.dictateShowsTabs?.() ? announced.filter(item => !this.isTabPrompt(item)) : announced;
    const [first] = items;
    if (!first) return;
    const open = () => { void this.openInPane(first.id); };
    if (items.length === 1 && first.machineHealth) this.deps.alert?.(`${first.machine}: ${first.title}`, first.context ?? '', open);
    else if (items.length === 1) this.deps.alert?.(`${first.source.name} ${first.readyAgain ? 'updated its question' : 'needs your answer'}`, first.title, open);
    else this.deps.alert?.(`${items.length} approvals are waiting`, first.title, () => this.navigate('inbox'));
  }

  /** A prompt asked in one of this computer's tabs, which reads blocked while it waits. */
  private isTabPrompt(item: NotifyItem): boolean {
    if ((item.machineId ?? 'local') !== 'local') return false;
    return item.originKind === 'claude-prompt' || (item.source.panelId !== undefined && this.deps.isChatTab?.(item.source.panelId) === true);
  }

  /** The disk alert's click: Pane comes to the front on this computer's Resources. */
  openResources(): void {
    this.navigate({ resources: 'local' });
  }

  /** Connected screens and phones get the shared state when it changes, not on this screen's own moves. */
  private publishShared(): void {
    const state = this.queue.sharedState();
    // The revision also rises on changes that never reach the shared state, such as another
    // machine's questions arriving; publishing those would echo between two machines forever.
    const key = JSON.stringify({ ...state, revision: undefined });
    if (key === this.lastShared) return;
    const previous = this.lastStates;
    this.lastShared = key;
    this.lastStates = new Map(state.items.map(item => [item.id, ringing(item)]));
    this.deps.publish(state);
    this.followPush(state, previous);
  }

  /**
   * The machine holding an item pushes the phone (it can't wake itself), about 90 s after the item
   * starts ringing and only if it's still waiting (D-144). Quiet and stale items never push.
   */
  private followPush(state: NotifySharedState, previous: Map<string, boolean>): void {
    if (!this.deps.onQuestion) return;
    const onQuestion = this.deps.onQuestion;
    for (const item of state.items) {
      if (item.state === 'info') continue;
      // Ready again is a follow-up the person started: the phone hears only when no computer is in use (D-244).
      if (item.readyAgain !== undefined && item.state === 'waiting' && this.readyAgainSeen.get(item.id) !== item.readyAgain) {
        this.readyAgainSeen.set(item.id, item.readyAgain);
        // An item first seen on this start was already told about before it.
        if (previous.has(item.id) && !this.inUse()) onQuestion({ item, open: true });
      }
      const open = ringing(item);
      if (open === previous.get(item.id)) continue;
      if (open) {
        if (item.pushed || this.pushTimers.has(item.id)) continue;
        const left = Math.max(0, item.createdAt + pushAfterMs() - Date.now());
        const timer = setTimeout(() => {
          this.pushTimers.delete(item.id);
          this.pushed.add(item.id);
          this.queue.markPushed(item.id);
          onQuestion({ item, open: true });
          // A question that just started ringing (out of its orchestrator's first call) gets the whole wait.
        }, previous.has(item.id) ? pushAfterMs() : left);
        timer.unref?.();
        this.pushTimers.set(item.id, timer);
        continue;
      }
      const timer = this.pushTimers.get(item.id);
      if (timer) {
        clearTimeout(timer);
        this.pushTimers.delete(item.id);
      }
      // Only an alert that went out needs taking back.
      if (this.pushed.delete(item.id) || item.pushed) onQuestion({ item, open: false });
    }
    for (const [id, timer] of this.pushTimers) {
      if (state.items.some(item => item.id === id)) continue;
      clearTimeout(timer);
      this.pushTimers.delete(id);
    }
  }

  private inUse(): boolean {
    const idle = this.deps.idleSeconds?.();
    return idle === undefined || idle < IN_USE_SECONDS;
  }

  private sendToMainWindow(channel: string, ...args: unknown[]): void {
    const window = this.deps.getMainWindow();
    if (window && !window.isDestroyed()) window.webContents.send(channel, ...args);
  }
}

/** The command left, and its reply was lost: the machine may or may not have run it. */
const DELIVERY_UNKNOWN_CODE = 'ERR_REMOTE_DELIVERY_UNKNOWN';

/** Failures that mean the machine wasn't reached, as opposed to the machine refusing the command. */
const UNREACHABLE_CODES = new Set(['ERR_REMOTE_OFFLINE', 'ERR_REMOTE_TRANSPORT', 'ERR_MACHINE_OFFLINE', 'ERR_MACHINE_UNKNOWN']);

/** Waiting on the person, and allowed to interrupt them. */
function ringing(item: NotifyItem): boolean {
  return item.state === 'waiting' && !item.quiet && item.staleSince === undefined;
}

function notifySettings(config: AppConfig): NotifySettings {
  return { ...DEFAULT_NOTIFY_SETTINGS, ...config.notify };
}

function appearanceKey(config: AppConfig): string {
  return JSON.stringify([config.appearanceMode, config.theme, config.systemLightTheme, config.systemDarkTheme, config.highContrast]);
}

/**
 * A worker card's Explainer page and status file (P4): an .html passed as --summary-file is its
 * Explainer; any other file is its status file, whose needs_you may name an Explainer page beside it.
 */
export interface WorkerSummaryFiles {
  summaryPage?: string;
  statusFile?: string;
}

export function summaryFiles(summaryPath: string | undefined, needsYouPage: string | undefined): WorkerSummaryFiles {
  if (summaryPath && /\.html?$/iu.test(summaryPath)) return { summaryPage: summaryPath };
  const files: WorkerSummaryFiles = {};
  if (summaryPath) files.statusFile = summaryPath;
  if (needsYouPage) files.summaryPage = path.isAbsolute(needsYouPage) || !summaryPath ? needsYouPage : besideStatusFile(summaryPath, needsYouPage);
  return files;
}

/**
 * A relative `summary` path, as a worker wrote it: from its working folder (usually the worktree,
 * an ancestor of its status file) or from the status file's own folder. The nearest folder up from
 * the status file that holds it wins; when none does, it reads from the status file's folder.
 */
function besideStatusFile(statusFile: string, page: string): string {
  let folder = path.dirname(statusFile);
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = path.resolve(folder, page);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  // Found nowhere: name it where the worker most likely meant. "tmp/x.html" beside a status file in
  // tmp/ was written from the folder above, so the message names that path.
  const folderName = path.basename(path.dirname(statusFile));
  const first = page.split(/[\\/]/u)[0];
  return path.resolve(first === folderName ? path.dirname(path.dirname(statusFile)) : path.dirname(statusFile), page);
}
