import { ChatTabNotifyBridge } from '../services/chatTabs/notifyBridge';
import { COMMENT_IMAGE_CHANNEL, LINKED_PAGE_CHANNEL, PAGE_IMAGE_CHANNEL, type CommentImageRead, type LinkedPageRead, type PageImageRead, type PageImageSource } from '../../../shared/types/approvalPage';
import { readLinkedPage } from '../services/pageAssets/linkedPage';
import { readOriginalImage } from '../services/pageAssets/originalImage';
import { readCommentImage } from '../services/commentImage';
import { getAppSubdirectory } from '../utils/appDirectory';
import { getChatTabManager, setChatTabNotify } from '../services/chatTabs';
import { panelProfileRef } from '../services/chatTabs/launch';
import { profilesOn } from '../services/agentFarm/profilesFeature';
import { app, BrowserWindow, powerMonitor, type IpcMain } from 'electron';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isDesktopAlertHandedOff, showDesktopAlert } from './desktopAlerts';
import type { AppServices } from './types';
import type { PaneCommandRegistry, PaneCommandValue } from '../daemon/commandRegistry';
import { isProgrammaticPaneCommand, ownerDevicePaneCaller, paneCommandSignal, teammatePaneCaller } from '../daemon/commandRegistry';
import { remotePaneClientController } from '../daemon/client/remotePaneClient';
import { getPaneEventSink } from '../core/runtime';
import { hasHeadlessDaemonLaunchArg } from '../utils/runtimeMode';
import { getMobilePushSender } from '../daemon/mobilePushSender';
import { databaseService } from '../services/database';
import { panelManager } from '../services/panelManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { composerFor, submitOnlyToAgent } from './runpane';
import { NotifyService } from '../services/notify/notifyService';
import { ASKING_TAB_CLOSED, cardsOnStatus } from '../services/notify/notifyQueue';
import { readingMachines } from '../daemon/readingMachines';
import { ClaudePromptBridge } from '../services/claudePrompts/claudePromptBridge';
import { setClaudePromptBridge } from '../services/claudePrompts';
import type { MachineConnections } from '../services/machineConnections';
import { LOCAL_MACHINE_ID, type MachineState } from '../../../shared/types/machineConnections';
import { buildWindowAppearanceOptions } from '../services/appearanceService';
import { normalizeAppearance } from '../../../shared/types/appearance';
import { paneSendId } from '../../../shared/paneNotice';
import { PaneError, paneErrorText } from '../../../shared/paneError';
import { statusCard } from '../services/notify/workerContext';
import { admitCard } from '../services/notify/cardAdmit';
import { assertCompact, compactWarnings, updatedCompact } from '../services/notify/compactCheck';
import { compactText, keepShorts, type CompactText } from '../../../shared/approvalCompact';
import { checkCard, fitLinks, type CardFields } from '../services/notify/cardCheck';
import { summaryPage } from '../services/notify/summaryPage';
import { approvalScopes, type ScopeLookup } from '../services/pageAssets/scopes';
import { cardPageWarnings } from '../services/pageAssets/warnings';
import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema } from '../../../shared/validation/boundaryDecoder';
import type { MachineHealthCard } from '../../../shared/types/machineHealth';
import type { WorkerState } from '../../../shared/types/orchestrationSession';
import { isTabLink, mainTabLink, NOTIFY_LINK_LABEL_MAX, NOTIFY_LINKS_MAX, NOTIFY_QUESTIONS_MAX, type NotifyAgentState, type NotifyCheckResult, type NotifyCommand, type NotifyItem, type NotifyLink, type NotifyRemoteCommand, type NotifyRequest, type NotifyResult, type NotifySession, type NotifySharedState, type NotifySummaryPage, type NotifyTodoLink } from '../../../shared/types/notify';
import { withPicturePaths } from '../services/notify/choicePictures';
import { checkedFileTabLinks, checkedTabLink, TAB_LINK_FORM } from '../services/notify/tabLinks';
import type { RunpaneInboxItem } from '../../../shared/types/runpaneOrchestration';
import type { SessionEvents } from '../services/sessionEvents/sessionEvents';
import type { SessionInboxEnded } from '../services/sessionInbox';
import { thisMachineName, type ApprovalStore } from '../services/approvals/approvalStore';
import type { JsonStoreImportOutcome } from '../database/jsonStoreImport';
import { CODEX_MANIFEST } from '../services/agentStatus/manifests';
import { CodexPromptBridge } from '../services/codexPrompts';
import { panelTranscriptLocator } from '../services/agentTranscript/panelLocator';
import type { AgentState, PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import { leaseReferenceText, paneSecretNameProblem, paneSecretProjectProblem, teammateSecretRefusal } from '../../../shared/types/paneSecrets';
import { paneSecretStore, secretLeaseStore } from '../services/paneSecrets';
import { allowSecretInGroup, secretsFor, type SecretGroupAsk } from '../services/secretUse';
import { secretLeaseService } from '../services/secretLeaseRuntime';
import type { SecretLeaseStart } from '../services/secretLeaseService';
import { agentLabel } from '../../../shared/agents';
import { plainProfileAgent } from '../../../shared/agentProfiles';
import { openExternalUrl } from '../utils/openExternalUrl';
import { DEFAULT_BROWSER_SETTINGS } from '../../../shared/types/browser';
import { activeTodoService } from '../services/todos/todosFeature';

const MAX_CHOICES = 9;
const MAX_TEXT = 4_000;
const MAX_DETAIL = 20_000;
const MAX_DETAIL_LABEL = 40;

/** A related link as an agent sends it: checked further in parseLinks. */
/** Which of an approval's pages an image or a link is in (PAGE_IMAGE_CHANNEL, LINKED_PAGE_CHANNEL). */
const pageImageSourceSchema = boundary.union(
  boundary.object({ kind: boundary.literal('summary') }),
  boundary.object({ kind: boundary.literal('link'), path: boundary.nonEmptyString }),
);

const pageLinkSchema = boundary.object({ href: boundary.string, from: boundary.optional(boundary.nonEmptyString) });

const linkInputSchema = boundary.object({
  label: boundary.string,
  path: boundary.optional(boundary.string),
  url: boundary.optional(boundary.string),
  approval: boundary.optional(boundary.string),
  panel: boundary.optional(boundary.string),
  pane: boundary.optional(boundary.string),
});
const linkAddedFields = { addedBy: boundary.optional(boundary.string), addedAt: boundary.optional(boundary.number) };
const linkSchema = boundary.union(
  // First: a tab link carries a url too, which is all an older Pane reads of it.
  boundary.object({ label: boundary.nonEmptyString, panel: boundary.nonEmptyString, pane: boundary.nonEmptyString, url: boundary.nonEmptyString, main: boundary.optional(boundary.boolean) }),
  boundary.object({ label: boundary.nonEmptyString, path: boundary.nonEmptyString, machine: boundary.optional(boundary.string), ...linkAddedFields }),
  boundary.object({ label: boundary.nonEmptyString, url: boundary.nonEmptyString, ...linkAddedFields }),
  boundary.object({ label: boundary.nonEmptyString, approval: boundary.nonEmptyString }),
);
const choiceSchema = boundary.object({
  label: boundary.nonEmptyString,
  detail: boundary.optional(boundary.string),
  recommended: boundary.optional(boundary.boolean),
  short: boundary.optional(boundary.string),
  needsText: boundary.optional(boundary.boolean),
  image: boundary.optional(boundary.string),
  was: boundary.optional(boundary.string),
});
/** The agent's small text (D-28); its limits are checked in compactCheck.ts, with the reason. */
const compactSchema = boundary.object({ headline: boundary.optional(boundary.string), subhead: boundary.optional(boundary.string) });
const subQuestionSchema = boundary.object({ title: boundary.string, choices: boundary.array(choiceSchema), why: boundary.optional(boundary.string) });
const sessionSchema = boundary.object({
  id: boundary.nonEmptyString,
  name: boundary.string,
  paneId: boundary.string,
  orchestrator: boundary.optional(boundary.boolean),
});

const notifyRequestSchema = boundary.object({
  ui: boundary.optional(boundary.enumeration('options', 'approve', 'ask', 'secret', 'info')),
  title: boundary.optional(boundary.string),
  context: boundary.optional(boundary.string),
  choices: boundary.optional(boundary.array(choiceSchema)),
  questions: boundary.optional(boundary.array(subQuestionSchema)),
  detail: boundary.optional(boundary.string),
  detailLabel: boundary.optional(boundary.string),
  suggestions: boundary.optional(boundary.array(boundary.string)),
  action: boundary.optional(boundary.object({ label: boundary.nonEmptyString, url: boundary.nonEmptyString })),
  secret: boundary.optional(boundary.object({ project: boundary.string, name: boundary.string })),
  lease: boundary.optional(boundary.object({ project: boundary.string, names: boundary.array(boundary.string) })),
  links: boundary.optional(boundary.array(linkInputSchema)),
  compact: boundary.optional(compactSchema),
  resume: boundary.optional(boundary.nonEmptyString),
  took: boundary.optional(boundary.string),
  tookAs: boundary.optional(boundary.enumeration('answer', 'question')),
  close: boundary.optional(boundary.string),
  status: boundary.optional(boundary.string),
  update: boundary.optional(boundary.string),
  asked: boundary.optional(boundary.string),
  whatChanged: boundary.optional(boundary.string),
  hardToUndo: boundary.optional(boundary.boolean),
  relays: boundary.optional(boundary.nonEmptyString),
  returnAfterMs: boundary.optional(boundary.number),
  caller: boundary.object({
    paneId: boundary.optional(boundary.string),
    panelId: boundary.optional(boundary.string),
    cwd: boundary.optional(boundary.string),
    agent: boundary.optional(boundary.string),
  }),
});

const MAX_LEASE_NAMES = 20;

const answerSchema = boundary.union(
  boundary.object({ picks: boundary.array(boundary.string), text: boundary.optional(boundary.string) }),
  boundary.object({ choice: boundary.nonEmptyString, note: boundary.optional(boundary.string) }),
  boundary.object({
    approved: boundary.boolean,
    note: boundary.optional(boundary.string),
    // Set only by the desktop that started the lease a lease card asks for.
    lease: boundary.optional(boundary.object({
      id: boundary.nonEmptyString,
      expiresAt: boundary.string,
      machines: boundary.array(boundary.string),
      refused: boundary.optional(boundary.array(boundary.string)),
    })),
  }),
  boundary.object({ text: boundary.string }),
);
/** A pick or typed words for each question: only as an answer, which names the version they were typed on. */
const questionAnswersSchema = boundary.object({ answers: boundary.array(boundary.object({ pick: boundary.optional(boundary.string), words: boundary.optional(boundary.string) })) });
/** `version`: the item's version on the screen that answered; absent from a sender that predates it. */
const answerCommandSchema = boundary.object({ type: boundary.literal('answer'), id: boundary.nonEmptyString, answer: boundary.union(answerSchema, questionAnswersSchema), version: boundary.optional(boundary.number), inWindow: boundary.optional(boundary.boolean) });
const commentCommandSchema = boundary.object({
  type: boundary.literal('comment'), id: boundary.nonEmptyString, text: boundary.string,
  picks: boundary.optional(boundary.array(boundary.string)), submit: boundary.optional(boundary.literal(true)), version: boundary.number,
});
const idCommand = <const T extends string>(type: T) => boundary.object({ type: boundary.literal(type), id: boundary.nonEmptyString });
const notifyCommandSchema = boundary.union(
  answerCommandSchema,
  commentCommandSchema,
  idCommand('undo'),
  idCommand('dismiss'),
  idCommand('skip'),
  idCommand('open-in-pane'),
  idCommand('ask-agent'),
  idCommand('open-resources'),
  boundary.object({ type: boundary.literal('open-link'), id: boundary.nonEmptyString, index: boundary.number, paneId: boundary.optional(boundary.nonEmptyString) }),
  boundary.object({ type: boundary.literal('open-url'), id: boundary.nonEmptyString, url: boundary.nonEmptyString }),
  boundary.object({ type: boundary.literal('remind'), id: boundary.nonEmptyString, after: boundary.enumeration('3m', '5m', '15m', '10m', '1h', 'pane') }),
  boundary.object({ type: boundary.literal('hover-info'), id: boundary.nonEmptyString, hovering: boundary.boolean }),
  boundary.object({ type: boundary.literal('pause'), minutes: boundary.number }),
  boundary.object({ type: boundary.literal('resume') }),
  boundary.object({ type: boundary.literal('open-round'), id: boundary.optional(boundary.nonEmptyString) }),
  boundary.object({ type: boundary.literal('close-round') }),
  boundary.object({ type: boundary.literal('open-inbox') }),
  boundary.object({ type: boundary.literal('show-details'), shown: boundary.boolean }),
  boundary.object({ type: boundary.literal('close'), id: boundary.nonEmptyString, reason: boundary.optional(boundary.string) }),
  idCommand('reopen'),
  boundary.object({ type: boundary.literal('override'), id: boundary.nonEmptyString, answer: answerSchema }),
  boundary.object({ type: boundary.literal('fix-reply'), id: boundary.nonEmptyString, as: boundary.enumeration('answer', 'question') }),
);
const notifyRemoteCommandSchema = boundary.union(
  answerCommandSchema,
  commentCommandSchema,
  boundary.object({ type: boundary.literal('open-link'), id: boundary.nonEmptyString, index: boundary.number, paneId: boundary.optional(boundary.nonEmptyString) }),
  idCommand('undo'),
  idCommand('dismiss'),
  idCommand('skip'),
  boundary.object({ type: boundary.literal('remind'), id: boundary.nonEmptyString, after: boundary.enumeration('3m', '5m', '15m', '10m', '1h') }),
  boundary.object({ type: boundary.literal('close'), id: boundary.nonEmptyString, reason: boundary.optional(boundary.string) }),
  idCommand('reopen'),
  boundary.object({ type: boundary.literal('override'), id: boundary.nonEmptyString, answer: answerSchema }),
  boundary.object({ type: boundary.literal('fix-reply'), id: boundary.nonEmptyString, as: boundary.enumeration('answer', 'question') }),
);
/** The server's name for the sender (httpApiServer fills it in), never the caller's own claim. */
const remoteSenderSchema = boundary.object({ device: boundary.nonEmptyString });
const actorSchema = boundary.enumeration('you', 'autopilot', 'orchestrator', 'pane');
const readerSchema = boundary.object({ kind: boundary.enumeration('asker', 'orchestrator', 'autopilot'), panelId: boundary.optional(boundary.string), name: boundary.string });
const replySchema = boundary.object({
  id: boundary.nonEmptyString,
  text: boundary.string,
  picks: boundary.optional(boundary.array(boundary.string)),
  at: boundary.number,
  state: boundary.enumeration('reading', 'answer', 'question', 'unread', 'sent'),
  reader: boundary.optional(readerSchema),
  deliveredAt: boundary.optional(boundary.number),
  status: boundary.optional(boundary.string),
  fixed: boundary.optional(boundary.enumeration('answer', 'question')),
});
const talkEntrySchema = boundary.object({
  id: boundary.nonEmptyString,
  text: boundary.string,
  at: boundary.number,
  by: boundary.optional(boundary.string),
  submitted: boundary.optional(boundary.literal(true)),
  picks: boundary.optional(boundary.array(boundary.string)),
  state: boundary.optional(boundary.enumeration('sending', 'delivered', 'unread')),
  reader: boundary.optional(readerSchema),
  deliveredAt: boundary.optional(boundary.number),
  ended: boundary.optional(boundary.enumeration('answered', 'silent', 'limit')),
  version: boundary.optional(boundary.number),
});
const talkStatusSchema = boundary.object({ kind: boundary.enumeration('sending', 'busy', 'received', 'working', 'prompt', 'stopped', 'limit'), panelId: boundary.optional(boundary.string) });
const revisionSchema = boundary.object({ asked: boundary.string, replied: boundary.optional(boundary.string), whatChanged: boundary.array(boundary.string), explainer: boundary.optional(boundary.enumeration('Added', 'Replaced')), by: boundary.string, at: boundary.number });
const healthCardRowSchema = boundary.object({
  label: boundary.string, detail: boundary.string, bytes: boundary.number,
  note: boundary.optional(boundary.string), skipped: boundary.optional(boundary.boolean), command: boundary.optional(boundary.string),
});
const machineHealthCardSchema = boundary.object({
  kind: boundary.enumeration('disk', 'memory', 'leak', 'finished', 'leftovers'),
  level: boundary.enumeration('ok', 'warning', 'critical'),
  hostname: boundary.string,
  freeBytes: boundary.optional(boundary.number),
  totalBytes: boundary.optional(boundary.number),
  usedBytes: boundary.optional(boundary.number),
  swapUsedBytes: boundary.optional(boundary.nullable(boundary.number)),
  rows: boundary.array(healthCardRowSchema),
  pauseOffer: boundary.optional(boundary.object({ paneCount: boundary.number, memoryMB: boundary.number, hours: boundary.number })),
  leak: boundary.optional(boundary.object({
    pid: boundary.number, started: boundary.string, growthMB: boundary.number, windowMs: boundary.number,
    series: boundary.array(boundary.number), canRestart: boundary.boolean,
  })),
  freesBytes: boundary.optional(boundary.number),
  agentPrompt: boundary.string,
});
/**
 * A machine health card's dialog data, decoded on its own: one this Pane cannot read (a newer
 * kind, a changed field) is dropped, and the item shows as a plain card whose choices still answer it.
 */
const machineHealthField: BoundarySchema<MachineHealthCard | undefined> = { decode: current => decodeOptionalBoundary(current.value, machineHealthCardSchema) };
const todoLinkSchema = boundary.object({
  number: boundary.number,
  title: boundary.string,
  kind: boundary.optional(boundary.enumeration('review', 'stuck', 'question', 'reminder')),
  installId: boundary.optional(boundary.string),
  moreAttachments: boundary.optional(boundary.number),
});
/**
 * A card's to-do link, read on its own (T-51): one this Pane can't read (a newer machine's kind, say) leaves the
 * card unlinked, rather than refusing the card and with it every card that machine shares.
 */
const tolerantTodoLinkSchema: BoundarySchema<NotifyTodoLink | undefined> = {
  decode: (cursor) => decodeOptionalBoundary(cursor.value, todoLinkSchema),
};
const notifyItemSchema = boundary.object({
  id: boundary.nonEmptyString,
  ui: boundary.enumeration('options', 'approve', 'ask', 'secret', 'info'),
  title: boundary.string,
  context: boundary.optional(boundary.string),
  choices: boundary.optional(boundary.array(choiceSchema)),
  questions: boundary.optional(boundary.array(subQuestionSchema)),
  replyIsAnswer: boundary.optional(boundary.boolean),
  asSent: boundary.optional(boundary.object({ title: boundary.string, context: boundary.optional(boundary.string) })),
  summaryPage: boundary.optional(boundary.string),
  machineHealth: machineHealthField,
  statusFile: boundary.optional(boundary.string),
  summarySections: boundary.optional(boundary.array(boundary.object({ heading: boundary.string, text: boundary.string }))),
  optionsOnly: boundary.optional(boundary.boolean),
  profileUpdate: boundary.optional(boundary.object({ accept: boundary.optional(boundary.string) })),
  detail: boundary.optional(boundary.string),
  detailLabel: boundary.optional(boundary.string),
  suggestions: boundary.optional(boundary.array(boundary.string)),
  action: boundary.optional(boundary.object({ label: boundary.nonEmptyString, url: boundary.nonEmptyString })),
  agentPrompt: boundary.optional(boundary.object({ yes: boundary.string, no: boundary.string, inTerminal: boundary.optional(boundary.boolean) })),
  secret: boundary.optional(boundary.object({ project: boundary.string, name: boundary.string, replaces: boundary.optional(boundary.boolean) })),
  secretError: boundary.optional(boundary.string),
  secretGroup: boundary.optional(boundary.object({ project: boundary.string, name: boundary.string, groupId: boundary.string, allow: boundary.string })),
  lease: boundary.optional(boundary.object({
    project: boundary.string,
    names: boundary.array(boundary.string),
    references: boundary.optional(boundary.record(boundary.string)),
    lengthMs: boundary.optional(boundary.number),
    machine: boundary.optional(boundary.string),
    memoryOnly: boundary.optional(boundary.boolean),
    renews: boundary.optional(boundary.string),
  })),
  leaseError: boundary.optional(boundary.string),
  leaseAttempt: boundary.optional(boundary.number),
  links: boundary.optional(boundary.array(linkSchema)),
  compact: boundary.optional(compactSchema),
  source: boundary.object({
    paneId: boundary.optional(boundary.string),
    panelId: boundary.optional(boundary.string),
    name: boundary.string,
    agent: boundary.string,
    profile: boundary.optional(boundary.nonEmptyString),
    project: boundary.optional(boundary.string),
    session: boundary.optional(sessionSchema),
    autopilot: boundary.optional(boundary.boolean),
  }),
  relay: boundary.optional(boundary.object({ inboxItemId: boundary.nonEmptyString, worker: boundary.string, question: boundary.string })),
  state: boundary.enumeration('waiting', 'sent', 'answered', 'expired', 'info'),
  createdAt: boundary.number,
  resolvedAt: boundary.optional(boundary.number),
  answerSummary: boundary.optional(boundary.string),
  answeredOn: boundary.optional(boundary.string),
  snoozedUntil: boundary.optional(boundary.number),
  dismissedAt: boundary.optional(boundary.number),
  originKind: boundary.optional(boundary.enumeration('orchestrator', 'worker', 'autopilot', 'claude-prompt', 'pane', 'agent')),
  connected: boundary.optional(boundary.union(
    boundary.object({ kind: boundary.literal('session'), id: boundary.string, name: boundary.string, paneId: boundary.string }),
    boundary.object({ kind: boundary.literal('pane'), id: boundary.string, name: boundary.string }),
    boundary.object({ kind: boundary.literal('autopilot'), id: boundary.literal('autopilot'), name: boundary.literal('Autopilot') }),
    boundary.object({ kind: boundary.literal('machine'), id: boundary.string, name: boundary.string }),
  )),
  answeredBy: boundary.optional(boundary.object({ by: actorSchema, because: boundary.optional(boundary.string) })),
  closed: boundary.optional(boundary.object({ by: actorSchema, reason: boundary.string, at: boundary.number })),
  staleSince: boundary.optional(boundary.number),
  quiet: boundary.optional(boundary.boolean),
  rewrittenFrom: boundary.optional(boundary.object({ id: boundary.string, title: boundary.string, qn: boundary.optional(boundary.string) })),
  rewrittenAs: boundary.optional(boundary.object({ id: boundary.string, title: boundary.string })),
  delivered: boundary.optional(boundary.object({ via: boundary.enumeration('call', 'tab'), at: boundary.number })),
  undelivered: boundary.optional(boundary.object({ reason: boundary.string, at: boundary.number })),
  askedEarlier: boundary.optional(boundary.boolean),
  decision: boundary.optional(boundary.string),
  corrections: boundary.optional(boundary.array(boundary.object({ summary: boundary.string, by: actorSchema, at: boundary.number }))),
  reopened: boundary.optional(boundary.object({ by: actorSchema, device: boundary.optional(boundary.string), at: boundary.number, closedBy: actorSchema, closedReason: boundary.string })),
  pushed: boundary.optional(boundary.boolean),
  summaryOf: boundary.optional(boundary.array(boundary.string)),
  reply: boundary.optional(replySchema),
  version: boundary.optional(boundary.number),
  revision: boundary.optional(revisionSchema),
  versions: boundary.optional(boundary.array(boundary.object({
    version: boundary.number,
    title: boundary.string,
    context: boundary.optional(boundary.string),
    choices: boundary.optional(boundary.array(choiceSchema)),
    questions: boundary.optional(boundary.array(subQuestionSchema)),
    links: boundary.optional(boundary.array(linkSchema)),
    at: boundary.number,
    revision: boundary.optional(revisionSchema),
  }))),
  readyAgain: boundary.optional(boundary.number),
  relayedBy: boundary.optional(boundary.object({ panelId: boundary.string, name: boundary.string })),
  hardToUndo: boundary.optional(boundary.boolean),
  talk: boundary.optional(boundary.array(talkEntrySchema)),
  unconfirmed: boundary.optional(boundary.literal(true)),
  takesComments: boundary.optional(boundary.literal(true)),
  talkStatus: boundary.optional(talkStatusSchema),
  // The to-do it is linked to, by its number on the asking machine (T-51): the renderer reads it with the card's
  // machineId, so another machine's T-28 names that machine and never matches this one's. Absent from older machines.
  todo: tolerantTodoLinkSchema,
});
const notifySharedStateSchema = boundary.object({
  machine: boundary.string,
  epoch: boundary.string,
  revision: boundary.number,
  enabled: boundary.boolean,
  items: boundary.array(notifyItemSchema),
  queue: boundary.array(boundary.string),
  hidden: boundary.array(boundary.string),
});
const windowSizeSchema = boundary.object({ width: boundary.number, height: boundary.number });
/** A terminal tab saves its agent as `agentType`, a chat tab as `agent`. */
const panelAgentSchema = boundary.object({ agentType: boundary.optional(boundary.string), agent: boundary.optional(boundary.string) });

/** What Notify reads from the app's services: the config, Panes by id, and the main window. */
type NotifyServices = Pick<AppServices, 'configManager' | 'getMainWindow' | 'workspaceWatchLeases'> & Partial<Pick<AppServices, 'todoService'>> & {
  sessionManager: Pick<AppServices['sessionManager'], 'getSession'> & Partial<Pick<AppServices['sessionManager'], 'on' | 'off'>>;
  databaseService?: Pick<AppServices['databaseService'], 'getAllProjects'> & Partial<Pick<AppServices['databaseService'], 'getSession' | 'getPanel'>>;
  /** Files each Approvals item under its Session. */
  orchestrationSessionManager?: {
    agentTabStatus?(panelId: string): Promise<{ state: WorkerState } | undefined>;
    /** A Session member on another saved machine; its Pane and tabs are not in this computer's database. */
    remoteMember?(paneId: string): { sessionId: string; machine: { id: string; label: string } } | undefined;
    approvalSession(paneId: string, panelId?: string): NotifySession | undefined;
    approvalSessionRecord(sessionId: string): { name: string; paneId: string; archived: boolean } | undefined;
    triggers?(): Array<{ id: string; triggers: Array<{ enabled: boolean; cron?: string }> }>;
    on(event: 'changed', listener: () => void): void;
    off(event: 'changed', listener: () => void): void;
  };
  /** A worker's blocked report's question is an item. */
  sessionInbox?: { all(): RunpaneInboxItem[]; subscribe(listener: () => void): () => void; subscribeEnded(listener: (ended: SessionInboxEnded) => void): () => void; ack?(ids: readonly string[]): void };
  sessionEvents?: SessionEvents;
  approvalStore?: ApprovalStore;
  approvalImport?: JsonStoreImportOutcome;
};

/** Seconds since this computer was used (D-144), or `unknown` when the OS won't say; QA's profiles on one Mac read theirs from a file (J33). */
export function idleSeconds(unknown = 0): number {
  const testFile = process.env.PANE_TEST_IDLE_SECONDS_FILE;
  if (testFile) {
    const seconds = Number(fs.readFileSync(testFile, 'utf8'));
    return Number.isFinite(seconds) ? seconds : 0;
  }
  try {
    return powerMonitor.getSystemIdleState(1) === 'locked' ? Infinity : powerMonitor.getSystemIdleTime();
  } catch {
    // Before the app is ready, or where the OS won't say: 0 silences no card.
    return unknown;
  }
}

/** Where the foreground is readable, only an idle agent in that process group takes an answer. */
export function tabTakesText(status: AgentState | undefined, agentInForeground: boolean): boolean {
  return status === 'idle' && agentInForeground;
}

/** Why an item's Pane or tab can no longer take an answer. Read from the database, which is whole from the first moment of a start. */
function askerPaneGone(database: NotifyServices['databaseService'], item: NotifyItem): string | undefined {
  const { paneId, panelId } = item.source;
  if (paneId && database?.getSession) {
    const pane = database.getSession(paneId);
    if (!pane) return 'Pane deleted';
    if (pane.archived) return 'Pane archived';
  }
  if (panelId && database?.getPanel && !database.getPanel(panelId)) return ASKING_TAB_CLOSED;
  // Autopilot asked it, and its old tab will never read a reply again (D-770).
  if (panelId && getChatTabManager().isRemovedAutopilotTab(panelId)) return 'Autopilot was removed';
  return undefined;
}

/** How long a chat agent that can't take a message has to say so. */
const CHAT_START_MS = 1_500;
const CHAT_POLL_MS = 100;
/** How long an agent has to show it is working on text Pane typed without seeing what runs in the tab. */
const TURN_START_MS = 10_000;

/**
 * Types replies, owed answers, to-do messages and Session updates only at a live agent's prompt.
 * A command left running in the background can keep the agent's status at working after its turn
 * ends. `busy` means try again later. Pane checks `wanted` again right before the send
 * and before each Enter (submitOnlyToAgent). With it, a chat send the agent
 * refuses at once is `busy` too.
 *
 * Replies and triggers defer to their own readiness checks when the foreground is unreadable.
 * On their second pass they verify acceptance so they never retry an unconfirmed write.
 */
export async function typeIntoLocalTab(commandRegistry: PaneCommandRegistry, panelId: string, text: string, options?: { wanted?: () => boolean; foregroundUnread?: 'defer' }): Promise<TabTypeOutcome>;
export async function typeIntoLocalTab(commandRegistry: PaneCommandRegistry, panelId: string, text: string, options: { staged: boolean; wanted?: () => boolean; foregroundUnread?: 'defer' } | { staged: false; wanted: () => boolean; foregroundUnread: 'verify' }): Promise<TabTypeOutcome | 'staged' | 'unconfirmed'>;
export async function typeIntoLocalTab(commandRegistry: PaneCommandRegistry, panelId: string, text: string, options: { wanted: () => boolean; foregroundUnread: 'verify' }): Promise<TabTypeOutcome | 'unconfirmed'>;
export async function typeIntoLocalTab(commandRegistry: PaneCommandRegistry, panelId: string, text: string, { wanted, foregroundUnread, staged }: { wanted?: () => boolean; foregroundUnread?: 'defer' | 'verify'; staged?: boolean } = {}): Promise<TabTypeOutcome | 'unconfirmed' | 'staged'> {
  const panel = panelManager.getPanel(panelId);
  // An archived Pane keeps its tabs' records for Restore, but their agents ended or are ending: no tab there takes an answer.
  if (!panel || databaseService.getSession(panel.sessionId)?.archived) return 'gone';
  // Submit already tried Enter. A late take can clear the prompt and start a long turn.
  // Check it even while working, without typing or pressing another key.
  if (staged) {
    if (panel.type === 'chat' || composerFor(panelId, text) !== 'empty') return 'busy';
    const foreground = await terminalPanelManager.readForegroundAgent(panelId);
    return (foreground ?? terminalPanelManager.readAgentInputBox(panelId) === 'ready') ? 'delivered' : 'busy';
  }
  let alreadyWorking = false;
  let checkInputBox = false;
  if (panel.type === 'chat') {
    if (getChatTabManager().isRemovedAutopilotTab(panelId)) return 'gone';
    if (getChatTabManager().agentState(panelId) !== 'idle') return 'busy';
  } else {
    // The status is free to read; the process group costs a `ps`, so only an idle tab pays for it.
    const reported = terminalPanelManager.getAgentStatus(panelId);
    alreadyWorking = reported === 'working';
    const status = alreadyWorking && terminalPanelManager.restsWithBackgroundWork(panelId) ? 'idle' : reported;
    if (status !== 'idle') return 'busy';
    const agentInForeground = await terminalPanelManager.readForegroundAgent(panelId);
    if (agentInForeground === undefined) {
      if (foregroundUnread === 'defer') return 'unsupported';
      const box = terminalPanelManager.readAgentInputBox(panelId);
      if (box === 'none') return 'unsupported';
      if (box === 'waiting') return 'busy';
      checkInputBox = true;
    } else if (!tabTakesText(status, agentInForeground)) return 'busy';
    // The Session waker checks its own staged text. Other messages need an empty prompt.
    if (alreadyWorking && !wanted && composerFor(panelId, undefined) !== 'empty') return 'busy';
  }
  try {
    const submit = () => commandRegistry.invoke('runpane:panels:submit', [{ panelId, input: text, expectReport: false, fromPane: true, agentOnly: checkInputBox, ...(panel.type === 'chat' && { operationId: paneSendId(randomUUID()) }) }]);
    if (wanted?.() === false) return 'busy';
    // Text an earlier try left in the input box, as when a question opened, is sent from there and never typed twice.
    const left = !wanted && panel.type !== 'chat' && composerFor(panelId, text) === 'holds';
    // A long text shows there only as the agent's paste marker, which can be an earlier try or the person's own paste: it is theirs to send.
    if (!wanted && !left && panel.type !== 'chat' && composerFor(panelId, text, true) === 'holds') return 'busy';
    // Without a foreground reading, require the composer to echo this message before Enter.
    const stillWanted = wanted ?? (left || checkInputBox ? () => true : undefined);
    const result = decodeOptionalBoundary(await (panel.type === 'chat' ? submit() : submitOnlyToAgent(panelId, submit, stillWanted)),
      boundary.object({
        ok: boundary.optional(boundary.boolean), operationId: boundary.optional(boundary.string),
        inputBytes: boundary.optional(boundary.number), verifiedSubmitted: boundary.optional(boundary.boolean),
        delivery: boundary.optional(boundary.object({ state: boundary.string })),
      }));
    if (staged === false && result?.ok === false) {
      if (result.delivery?.state === 'in-composer') return 'staged';
      // Pane may have pasted the text before a menu appeared and prevented Enter.
      if (result.inputBytes) return 'unconfirmed';
    }
    if (foregroundUnread === 'verify' && result?.inputBytes) {
      // Without Enter, or with background work already showing, an agent seen working says nothing about this text.
      const took = result.verifiedSubmitted || (result.ok !== false && !alreadyWorking && await startsTurn(panelId));
      return took ? 'delivered' : 'unconfirmed';
    }
    if (result?.ok === false) return 'busy';
    return wanted && panel.type === 'chat' && result?.operationId && await chatRefused(panelId, result.operationId) ? 'busy' : 'delivered';
  } catch (error) {
    // Not started yet, say: the next time it's at its prompt, or the next sweep, tries again.
    console.warn(`[Notify] Couldn't type into tab ${panelId} yet:`, error);
    return foregroundUnread === 'verify' ? 'unconfirmed' : 'busy';
  }
}

/** Whether the tab's agent is seen working within a few seconds, for text its prompt didn't show leaving: Cursor's prompt can't be read at all. */
async function startsTurn(panelId: string): Promise<boolean> {
  for (let waited = 0; waited < TURN_START_MS; waited += CHAT_POLL_MS) {
    if (terminalPanelManager.isMidTurn(panelId)) return true;
    await new Promise(resolve => setTimeout(resolve, CHAT_POLL_MS));
  }
  return false;
}

/** Whether the chat's agent failed or exited right after it was given this message. */
export async function chatRefused(panelId: string, operationId: string): Promise<boolean> {
  for (let waited = 0; waited < CHAT_START_MS; waited += CHAT_POLL_MS) {
    const state = getChatTabManager().receipt(panelId, operationId)?.state;
    if (state !== 'accepted') return state === 'failed';
    await new Promise(resolve => setTimeout(resolve, CHAT_POLL_MS));
  }
  return false;
}

export function registerNotifyHandlers(ipcMain: IpcMain, services: NotifyServices, commandRegistry: PaneCommandRegistry): NotifyService {
  /** Every machine's state, once the machine connections start; "Show cards on" reads it from the first snapshot. */
  let machineList: (() => MachineState[]) | null = null;
  /** Types an owed answer into this computer's tab, only at a live agent's prompt. */
  const typeHere = (panelId: string, text: string, staged: boolean) => typeIntoLocalTab(commandRegistry, panelId, text, { staged });

  // Another computer whose Session holds one of this computer's Panes types its answers through here.
  commandRegistry.register(NOTIFY_TYPE_INTO_TAB, (request: PaneCommandValue) => {
    const { panelId, text, staged } = decodeBoundary(request, boundary.object({ panelId: boundary.nonEmptyString, text: boundary.string, staged: boundary.optional(boundary.boolean) }));
    return typeHere(panelId, text, staged ?? false);
  });
  const notify = new NotifyService({
    configManager: services.configManager,
    getMainWindow: services.getMainWindow,
    findPane: (caller) => {
      const panel = caller.panelId ? panelManager.getPanel(caller.panelId) : undefined;
      const paneId = caller.paneId || panel?.sessionId;
      const pane = paneId ? services.sessionManager.getSession(paneId) : undefined;
      // The same ownership rule as `runpane report` and locks: the panel must belong to the Pane.
      if (!pane || pane.archived || (panel && panel.sessionId !== pane.id)) return undefined;
      const saved = decodeOptionalBoundary(panel?.state.customState, panelAgentSchema);
      const agentType = saved?.agentType ?? (panel?.type === 'chat' ? saved?.agent : undefined);
      return { paneId: pane.id, panelId: panel?.id, name: pane.name, agentType };
    },
    openLink: async (paneId, link) => {
      // Another approval opens in place on the card, never as a tab.
      if ('approval' in link) throw new PaneError('ERR_APPROVALS_LINK_OPEN', `${link.label} is another approval, which opens on the card itself. Nothing was opened.`, 'Open it from its tab on the approval.');
      // A tab opens where it is: its own Pane comes forward on it, as a pane:// link to the tab does.
      if (isTabLink(link)) {
        await commandRegistry.invoke('runpane:panes:focus', [{ paneId: link.pane, panelId: link.panel, source: 'user' }]);
        return;
      }
      // A file page is titled by its label, as the card shows it.
      const target = 'path' in link ? { filePath: link.path } : link.url.startsWith('file:') ? { url: link.url, title: link.label } : { url: link.url };
      await commandRegistry.invoke('runpane:panels:open', [{ paneId, ...target, placement: 'tab', source: 'user' }]);
    },
    linksOpenIn: () => services.configManager.getConfig().browser?.openLinksIn ?? DEFAULT_BROWSER_SETTINGS.openLinksIn,
    openExternal: (url) => openExternalUrl(url),
    rendererArguments: () => buildWindowAppearanceOptions(normalizeAppearance(services.configManager.getConfig()).appearance, false, {}).additionalArguments,
    headless: hasHeadlessDaemonLaunchArg(),
    machine: thisMachineName(),
    secrets: {
      exists: (project, name) => paneSecretStore().has(project, name),
      save: async (project, name, value) => { await paneSecretStore().replaceValue(project, name, value); },
      allowGroup: allowSecretInGroup,
    },
    leases: {
      describe: (project, names) => {
        const store = paneSecretStore();
        const references: Record<string, string> = {};
        for (const name of names) {
          const reference = store.referenceOf(project, name);
          if (!reference) continue;
          references[name] = leaseReferenceText(reference, store.sitesOf(project, name));
        }
        // Only a desktop knows the length it will grant; a headless host's card shows none until a desktop shows it.
        const lengthMs = secretLeaseService()?.lengthFor(project) ?? null;
        return { references, lengthMs, memoryOnly: secretLeaseStore().memoryOnly() };
      },
    },
    startLease: async (item, machineId) => {
      const service = secretLeaseService();
      const lease = item.lease;
      if (!service || !lease) throw new PaneError('SECRET_LEASE_NEEDS_DESKTOP', 'This Pane can\'t start leases. Nothing was leased.', 'Press Start lease in Pane on your Mac or PC.');
      const request: SecretLeaseStart = {
        project: lease.project,
        names: lease.names,
        approved: lease.references ?? {},
        machines: machineId ? [machineId] : [],
        requestedBy: `${item.source.agent} in "${item.source.name}"`,
      };
      // The length the person approved: this desktop wrote it on the card it showed.
      if (lease.lengthMs) request.lengthMs = lease.lengthMs;
      if (lease.renews) {
        request.renews = lease.renews;
        request.fromReminder = true;
      }
      const started = await service.start(request);
      const refused = started.refused.map(entry => `${entry.machine}: ${entry.reason}`);
      // The machine that asked must hold it, or its agent can't use it.
      if (machineId && refused.length > 0 && !lease.renews) {
        await service.end(started.leaseId);
        throw new PaneError('SECRET_LEASE_REFUSED', `The lease could not reach the machine that asked (${refused.join('; ')}). It was ended everywhere.`, 'Fix that machine, then press Start lease again.');
      }
      return { id: started.leaseId, expiresAt: started.expiresAt, machines: started.machines, refused };
    },
    // The queue already held it until this computer is where alerts go. Approvals' own Sound setting
    // chimes. Dictate shows blocked tabs, so a tab's prompt is left to it (dictateShowsTabs); it shows
    // no other approval, so those still notify while it runs.
    dictateShowsTabs: () => isDesktopAlertHandedOff(services.workspaceWatchLeases),
    isChatTab: (panelId) => panelManager.getPanel(panelId)?.type === 'chat',
    alert: (title, body, onClick) => { showDesktopAlert(services, true, title, body, { onClick, silent: true, keepFromDictate: true }); },
    publish: (state) => getPaneEventSink().send('notify:shared-changed', state),
    sendToMachine: async (machineId, command) => {
      if (!saved) throw new PaneError('ERR_MACHINE_UNKNOWN', 'Pane is still starting its machine connections. Nothing was sent.', 'Answer again in a moment.');
      const { machines } = saved;
      const send = () => machines.run(machineId, { type: 'notify', command });
      try {
        await send();
      } catch (error) {
        // While a machine connects, its questions already show but commands wait.
        // ERR_MACHINE_OFFLINE means nothing was sent, so the answer goes once it is connected.
        if (!(error instanceof PaneError && error.code === 'ERR_MACHINE_OFFLINE') || !(await saved.onlineSoon(machineId))) throw error;
        await send();
      }
    },
    refreshMachine: (machineId) => saved?.read(machineId) ?? Promise.resolve(),
    // Every question buzzes each phone with Needs Input on (D-7), on a desktop or a headless host.
    onQuestion: (event) => {
      // Optional delivery: a failed send or config write must never take the host down.
      getMobilePushSender(services.configManager).observeQuestion(event).catch((error: Error) => {
        console.warn('[Notify] The phone alert for a question was not sent:', error);
      });
    },
    wslDistros: () => (services.databaseService?.getAllProjects() ?? [])
      .flatMap(project => project.wsl_enabled && project.wsl_distribution ? [project.wsl_distribution] : []),
    sessionOf: (paneId, panelId) => services.orchestrationSessionManager?.approvalSession(paneId, panelId),
    profileOf: (panelId) => {
      // With Profiles off a chat shows its agent alone, even where the tab runs a profile.
      const ref = profilesOn() ? panelProfileRef(panelManager.getPanel(panelId)) : undefined;
      return ref && !plainProfileAgent(ref) ? ref : undefined;
    },
    projectOf: (paneId) => {
      const projectId = services.databaseService?.getSession?.(paneId)?.project_id;
      return projectId === undefined || projectId === null ? undefined : services.databaseService?.getAllProjects().find(project => project.id === projectId)?.name;
    },
    sessionRecord: services.orchestrationSessionManager ? (sessionId) => services.orchestrationSessionManager?.approvalSessionRecord(sessionId) : undefined,
    memberMachine: (paneId) => services.orchestrationSessionManager?.remoteMember?.(paneId)?.machine,
    todoOf: (panelId, explicit) => activeTodoService(services)?.todoLinkFor(panelId, explicit),
    onSessionsChanged: (listener) => {
      const sessions = services.orchestrationSessionManager;
      sessions?.on('changed', listener);
      return () => { sessions?.off('changed', listener); };
    },
    inbox: services.sessionInbox,
    store: services.approvalStore,
    importOutcome: services.approvalImport,
    askerPaneGone: (item) => {
      const { paneId, remoteMember } = item.source;
      const sessions = services.orchestrationSessionManager;
      if (item.originKind === 'worker' && paneId && sessions?.remoteMember) {
        const member = sessions.remoteMember(paneId);
        if (remoteMember) {
          // Offline members still belong. A different worker with the same Pane id cannot take this answer.
          return member?.machine.id === remoteMember.machineId && member.sessionId === remoteMember.sessionId
            ? undefined : 'Remote Pane detached';
        }
        if (member) return undefined;
      }
      return askerPaneGone(services.databaseService, item);
    },
    askerClosing: ({ source }) => {
      const panel = source.panelId ? panelManager.getPanel(source.panelId) : undefined;
      if (!panel) return false;
      return (panel.type === 'chat' && getChatTabManager().isClosing(panel.id)) || !!databaseService.getSession(panel.sessionId)?.archived;
    },
    onAskersChanged: (listener) => {
      const stopPanels = panelManager.onPanelDeleted?.(listener);
      const manager = services.sessionManager;
      manager.on?.('session-deleted', listener);
      manager.on?.('session-updated', listener);
      return () => {
        stopPanels?.();
        manager.off?.('session-deleted', listener);
        manager.off?.('session-updated', listener);
      };
    },
    typeIntoTab: async (panelId, text, paneId, staged, cardKey, remoteMember) => {
      // A staged line is already in the tab's input box: recording it as an event too would say it twice.
      // A tab here can have the same id as a worker's on another computer.
      if (!staged && cardKey && !remoteMember && services.sessionEvents?.recordCardLine(panelId, cardKey, text)) return 'delivered';
      // Recheck each attempt, including an answer queued while the original worker was offline.
      const member = paneId ? services.orchestrationSessionManager?.remoteMember?.(paneId) : undefined;
      if (remoteMember) {
        if (member?.machine.id !== remoteMember.machineId || member.sessionId !== remoteMember.sessionId) return 'gone';
      } else if (!member || panelManager.getPanel(panelId)) return typeHere(panelId, text, staged);
      // Pane is still starting: the machine connections come after Notify, and the next sweep tries again.
      return memberMachines ? typeIntoMemberTab(memberMachines, member.machine.id, panelId, text, staged) : 'busy';
    },
    takesEvents: (panelId) => services.sessionEvents?.takesTab(panelId) === true,
    answerCollected: (versionKey, keep) => { services.sessionEvents?.dropAnswer(versionKey, keep); },
    eventUnread: (cardKey) => services.sessionEvents?.isUnread(cardKey) === true,
    agentState: async (panelId) => AGENT_STATES[(await services.orchestrationSessionManager?.agentTabStatus?.(panelId))?.state ?? 'unknown'],
    idleSeconds: () => (hasHeadlessDaemonLaunchArg() ? Infinity : idleSeconds()),
    cardsOn: () => cardsOnStatus(services.configManager.getConfig(), readingMachines.has, machineList?.() ?? []),
    tabAlive: (panelId) => panelManager.getPanel(panelId) !== undefined,
  });

  notifyBeforeQuit = () => notify.queue.prepareForQuit();

  /** Set once the machine connections start: every saved machine's questions then show here. */
  let saved: SavedMachinesLink | null = null;
  followMachines = (machines) => {
    saved = linkSavedMachines(notify, machines);
    machineList = () => machines.list();
  };

  // Open in Pane works for the machine the app is on; another machine's card would need a switch.
  const showActiveMachine = () => {
    const state = remotePaneClientController.getConnectionState();
    notify.queue.setActiveMachine(state.mode === 'remote' && state.activeProfileId ? state.activeProfileId : LOCAL_MACHINE_ID);
  };
  remotePaneClientController.on('state-changed', showActiveMachine);
  showActiveMachine();

  // The folders an approval's pages may load files from (D-1): its Pane's worktree and its Session's folder.
  const scopeLookup: ScopeLookup = { paneWorktree: (paneId) => services.sessionManager.getSession(paneId)?.worktreePath };
  // C (T-181): a card's .html links and Explainer page, checked for references that won't show on another machine.
  const pageWarningsFor = async (request: NotifyRequest, stored: CardFields | undefined): Promise<string[]> => {
    if (request.resume || request.took !== undefined || request.close !== undefined) return [];
    if (!request.links?.length && !request.summaryPage) return [];
    // The scope of the item that will be served: the card an --update or --relays changes, else the new card as it is filed.
    const scopes = approvalScopes(notify.servedFrom(request), scopeLookup);
    // A check that fails says nothing: it is advice, never a reason to refuse the card.
    return cardPageWarnings({ links: request.links }, { known: stored, summaryPage: request.summaryPage, scopes }).catch(() => []);
  };

  // `runpane ask` passes `returnAtOnce`: the card is posted, and its answer comes as an event.
  commandRegistry.register('runpane:notify', async (request: PaneCommandValue, returnAtOnce?: PaneCommandValue): Promise<NotifyResult> => {
    let parsed = parseNotifyRequest(request);
    if (returnAtOnce === true) parsed.returnAfterMs = 0;
    const todoRef = decodeOptionalBoundary(request, boundary.object({ todo: boundary.optional(boundary.string) }))?.todo?.trim();
    if (todoRef) parsed.todoRef = todoRef;
    const teammate = teammatePaneCaller();
    // A secret card writes the owner's secret store, so a teammate cannot post one.
    if (teammate && parsed.ui === 'secret') throw teammateSecretRefusal(teammate, 'ask for a secret');
    if (teammate && parsed.lease) throw teammateSecretRefusal(teammate, 'ask for a lease');
    if (parsed.lease) secretsFor(parsed.caller).check(parsed.lease.project, parsed.lease.names);
    const groupAsk = parsed.secret && secretsFor(parsed.caller).askFor(parsed.secret.project, parsed.secret.name);
    if (groupAsk) parsed = secretGroupCard(groupAsk, parsed);
    const stored = notify.storedCard(parsed);
    const warnings = parsed.secretGroup ? [] : [...admitNotifyCard(parsed, stored)];
    // The CLIs print these from runpane:notify:check before the card waits; here they ride with the
    // result, so the card posts at once (in the order cards were sent) while its pages are read.
    const pages = pageWarningsFor(parsed, stored);
    const result = await notify.ask(parsed, paneCommandSignal());
    warnings.push(...await pages);
    // A card that wasn't shown (a worker's, sent back to its orchestrator) has nothing to warn about.
    // The queue's own warnings (an --update that quoted an unread reply, say) stay with them.
    return warnings.length && !('unavailable' in result) ? { ...result, warnings: [...result.warnings ?? [], ...warnings] } : result;
  });

  // The same checks as a card that is posted, and nothing posted: the CLIs run it before a card waits.
  commandRegistry.register('runpane:notify:check', async (request: PaneCommandValue): Promise<NotifyCheckResult> => {
    const parsed = parseNotifyRequest(request);
    const teammate = teammatePaneCaller();
    if (teammate && parsed.ui === 'secret') throw teammateSecretRefusal(teammate, 'ask for a secret');
    if (teammate && parsed.lease) throw teammateSecretRefusal(teammate, 'ask for a lease');
    const stored = notify.storedCard(parsed);
    const warnings = [...admitNotifyCard(parsed, stored), ...await pageWarningsFor(parsed, stored)];
    const { caller: _caller, returnAfterMs: _after, ...card } = parsed;
    const small = smallTextOf(parsed, stored);
    return small ? { check: true, card, warnings, small } : { check: true, card, warnings };
  });

  commandRegistry.register('notify:remote-snapshot', async () => notify.sharedState());
  // An approval's Explainer (P4): the asker's page or Pane's template, served with no scripts or network.
  commandRegistry.register('notify:summary-page', async (id: PaneCommandValue, options?: PaneCommandValue): Promise<NotifySummaryPage> => {
    const wanted = decodeBoundary(id, boundary.nonEmptyString);
    const theme = decodeOptionalBoundary(options ?? {}, boundary.object({ theme: boundary.optional(boundary.enumeration('light', 'dark')) }))?.theme ?? 'light';
    const item = notify.queue.snapshot().items.find(candidate => candidate.id === wanted && (candidate.machineId ?? 'local') === 'local');
    if (!item) throw new PaneError('ERR_NOTIFY_GONE', `There's no approval ${wanted} on this machine any more, so it has no Explainer to show. Nothing was changed.`, 'Open the approval again from Approvals.');
    return summaryPage(item, theme, approvalScopes(item, scopeLookup));
  });
  // A picture the person sent with a comment: only one that approval's comments name, in the folders sent files land in.
  commandRegistry.register(COMMENT_IMAGE_CHANNEL, async (id: PaneCommandValue, file: PaneCommandValue, options?: PaneCommandValue): Promise<CommentImageRead> => {
    const wanted = decodeBoundary(id, boundary.nonEmptyString);
    const { small } = decodeBoundary(options ?? {}, boundary.object({ small: boundary.optional(boundary.boolean) }));
    const item = notify.queue.keptItems().find(candidate => candidate.id === wanted && (candidate.machineId ?? 'local') === 'local');
    return readCommentImage(item, decodeBoundary(file, boundary.nonEmptyString), [getAppSubdirectory('files'), getAppSubdirectory('images')], small === true);
  });
  /** One of an approval's own pages here, with the approval it belongs to. */
  const approvalPage = (id: PaneCommandValue, source: PaneCommandValue): { item: NotifyItem; page: string } | { missing: string } => {
    const wanted = decodeBoundary(id, boundary.nonEmptyString);
    const from: PageImageSource = decodeBoundary(source, pageImageSourceSchema);
    const item = notify.queue.keptItems().find(candidate => candidate.id === wanted && (candidate.machineId ?? 'local') === 'local');
    if (!item) return { missing: `There's no approval ${wanted} on this machine any more.` };
    const page = from.kind === 'summary'
      ? item.summaryPage
      : item.links?.find(link => 'path' in link && link.path === from.path && !link.machine) && from.path;
    return page ? { item, page } : { missing: 'That page is not one of this approval\'s.' };
  };
  // The original of an image an approval's page shows shrunk to send (D-680): only from that approval's own pages.
  commandRegistry.register(PAGE_IMAGE_CHANNEL, async (id: PaneCommandValue, source: PaneCommandValue, ref: PaneCommandValue): Promise<PageImageRead> => {
    const found = approvalPage(id, source);
    if ('missing' in found) return { kind: 'missing', message: found.missing };
    return readOriginalImage(found.page, decodeBoundary(ref, boundary.nonEmptyString), approvalScopes(found.item, scopeLookup));
  });
  // Another local page a link in an approval's page names: only from the folders that approval's own pages load from.
  commandRegistry.register(LINKED_PAGE_CHANNEL, async (id: PaneCommandValue, source: PaneCommandValue, link: PaneCommandValue): Promise<LinkedPageRead> => {
    const { href, from } = decodeBoundary(link, pageLinkSchema);
    const found = approvalPage(id, source);
    if ('missing' in found) return { kind: 'refused', message: found.missing };
    return readLinkedPage(found.page, { href, from }, approvalScopes(found.item, scopeLookup));
  });
  commandRegistry.register('notify:remote-command', async (command: PaneCommandValue, sender: PaneCommandValue) => {
    // A Mac names itself "studio.local" on its event stream; cards call it "studio".
    const device = decodeBoundary(sender, remoteSenderSchema).device.replace(/\.(local|lan|home|internal)$/i, '');
    const decoded: NotifyRemoteCommand = decodeBoundary(command, notifyRemoteCommandSchema);
    if (isProgrammaticPaneCommand() && decoded.type === 'answer' && notify.snapshot().items.some(item => item.id === decoded.id && item.agentPrompt)) {
      throw new PaneError('ERR_PANEL_PERMISSION_REQUIRED', 'An agent cannot answer an approval on behalf of a person.', 'Ask the person to answer in Approvals.');
    }
    await notify.runRemote(decoded, device, teammatePaneCaller(), ownerDevicePaneCaller());
    return null;
  });

  ipcMain.handle('notify:snapshot', () => notify.snapshot());
  ipcMain.handle('notify:command', async (_event, command: PaneCommandValue) => {
    try {
      await notify.run(decodeBoundary(command, notifyCommandSchema) satisfies NotifyCommand);
    } catch (error) {
      // Electron passes only "PaneError: <message>" to the renderer: keep the next step in the text it shows.
      throw error instanceof PaneError ? new Error(paneErrorText(error)) : error;
    }
  });
  ipcMain.on('notify:window-size', (event, size: PaneCommandValue) => notify.resizeWindow(event.sender, decodeBoundary(size, windowSizeSchema)));

  app.on('browser-window-focus', (_event, window: BrowserWindow) => {
    if (window === services.getMainWindow()) notify.setMainWindowFocused(true);
  });
  app.on('browser-window-blur', (_event, window: BrowserWindow) => {
    if (window === services.getMainWindow()) notify.setMainWindowFocused(false);
  });
  // Codex 0.164's Esc drops the call without telling the server: a Codex panel idle at its prompt
  // with a call still open has stopped waiting. Other clients cancel the call themselves, and a
  // shell running `runpane notify` reads as idle while it waits, so only Codex panels count.
  terminalPanelManager.on('agent-status', (change: { panelId: string; state: AgentState }) => {
    const agentType = decodeOptionalBoundary(panelManager.getPanel(change.panelId)?.state.customState, panelAgentSchema)?.agentType;
    if (agentType === 'codex') notify.queue.panelStatus(change.panelId, change.state === 'idle');
    // A tab back at its prompt can take what's owed to it.
    if (change.state === 'idle') notify.queue.flushTabMessages();
  });
  terminalPanelManager.on('pause-changed', (change: { panelIds: string[]; paused: boolean }) => {
    if (!change.paused) return;
    // A Session put away with a repeating trigger on keeps its cards: its next run reads the answers.
    const repeating = new Set(services.orchestrationSessionManager?.triggers?.()
      .filter(session => session.triggers.some(trigger => trigger.enabled && trigger.cron !== undefined)).map(session => session.id));
    const triggersOn = (panelId: string) => {
      const paneId = panelManager.getPanel(panelId)?.sessionId;
      const sessionId = paneId && services.orchestrationSessionManager?.approvalSession(paneId)?.id;
      return !!sessionId && repeating.has(sessionId);
    };
    const kept = new Set(change.panelIds.filter(triggersOn));
    notify.queue.letGoForPanels([...kept]);
    notify.queue.withdrawForPanels(change.panelIds.filter(panelId => !kept.has(panelId)));
  });
  app.on('browser-window-created', (_event, window: BrowserWindow) => {
    window.on('closed', () => notify.closeFloatingWindowsIfAlone());
  });
  for (const window of BrowserWindow.getAllWindows()) window.on('closed', () => notify.closeFloatingWindowsIfAlone());
  app.on('will-quit', () => notify.dispose());
  startCodexPrompts(notify, services);
  startClaudePrompts(notify, services);
  startChatTabPrompts(notify, services);
  return notify;
}

/** Chat tabs ask their approvals and single-choice questions in Notify too; the first answer wins. */
function startChatTabPrompts(notify: NotifyService, services: NotifyServices): void {
  const { configManager } = services;
  const bridge = new ChatTabNotifyBridge({
    queue: notify.queue,
    source: panelId => {
      const panel = panelManager.getPanel(panelId);
      const pane = panel ? services.sessionManager.getSession(panel.sessionId) : undefined;
      if (!panel || panel.type !== 'chat' || !pane || pane.archived) return undefined;
      const agent = getChatTabManager().view(panelId, 0, false).agent;
      return { paneId: pane.id, panelId, name: pane.name, agent: agentLabel(agent) };
    },
    enabled: () => configManager.getConfig().answerPromptsFromPane !== false,
    answerPermission: (panelId, requestId, optionId) => getChatTabManager().answerPermission(panelId, requestId, optionId),
    answerQuestion: (panelId, questionId, answer) => getChatTabManager().answerQuestion(panelId, questionId, answer),
    sendMessage: (panelId, text) => { getChatTabManager().send(panelId, { operationId: randomUUID(), text }); },
  });
  setChatTabNotify(bridge);
  const onConfig = (config: { answerPromptsFromPane?: boolean }) => {
    if (config.answerPromptsFromPane === false) bridge.releaseAll();
  };
  configManager.on('config-updated', onConfig);
  app.on('will-quit', () => {
    configManager.off('config-updated', onConfig);
    setChatTabNotify(undefined);
  });
}

function startCodexPrompts(notify: NotifyService, services: NotifyServices): void {
  const { configManager } = services;
  const bridge = new CodexPromptBridge(notify.queue, panelId => {
    if (configManager.getConfig().answerPromptsFromPane === false) return;
    const panel = panelManager.getPanel(panelId);
    const pane = panel && services.sessionManager.getSession(panel.sessionId);
    const live = terminalPanelManager.getTerminalSnapshot(panelId);
    if (!panel || !pane || pane.archived || !live?.screenText || terminalPanelManager.getForegroundProcess(panelId)?.isShell) return;
    const locator = panelTranscriptLocator(panel, pane.worktreePath, CODEX_MANIFEST.id);
    if (locator && live.agentSessionId) locator.sessionId = live.agentSessionId;
    return { source: { paneId: pane.id, panelId, name: pane.name, agent: 'Codex' }, locator, screen: live.screenText };
  }, (panelId, key) => terminalPanelManager.writeToTerminal(panelId, key));
  terminalPanelManager.on('agent-status', (change: PanelAgentStatusEvent) => {
    void bridge.observe(change.panelId, change.agentType === CODEX_MANIFEST.id && change.state === 'blocked', terminalPanelManager.lastViewerDecision(change.panelId));
  });
  configManager.on('config-updated', (config: { answerPromptsFromPane?: boolean }) => {
    if (config.answerPromptsFromPane === false) bridge.releaseAll();
  });
}

/** Seconds Claude holds a prompt's hook before it stops waiting on Pane; tests shorten it. */
const CLAUDE_PROMPT_TIMEOUT_SECONDS = Number(process.env.PANE_CLAUDE_PROMPT_TIMEOUT_SECONDS) || 600;

/** Claude tabs Pane starts ask their permission and plan prompts here too (Settings → AI agents). */
function startClaudePrompts(notify: NotifyService, services: NotifyServices): void {
  const { configManager } = services;
  const bridge = new ClaudePromptBridge({
    queue: notify.queue,
    tab: (panelId) => {
      const panel = panelManager.getPanel(panelId);
      const pane = panel ? services.sessionManager.getSession(panel.sessionId) : undefined;
      if (!panel || !pane || pane.archived) return undefined;
      // Claude keeps a worktree's "don't ask again" rules in its repository, which is the Pane project.
      const project = services.databaseService?.getAllProjects().find(candidate => candidate.id === pane.projectId)?.name;
      return { source: { paneId: pane.id, panelId, name: pane.name, agent: 'Claude' }, project };
    },
    enabled: () => configManager.getConfig().answerPromptsFromPane !== false,
    hookTimeoutSeconds: CLAUDE_PROMPT_TIMEOUT_SECONDS,
    lastDecision: panelId => terminalPanelManager.lastViewerDecision(panelId),
    onPrompt: () => {
      // The switch starts on for everyone (D-120), so the first prompt says where it came from once.
      if (configManager.getConfig().claudePromptsNoteShown) return;
      void configManager.updateConfig({ claudePromptsNoteShown: true });
      void notify.queue.ask({
        question: {
          ui: 'info',
          title: "Claude's prompts now show here",
          context: 'Pane asks the permission and plan prompts of the Claude tabs it starts in Notify and on your phone. The terminal still asks too; the first answer wins. Turn it off in Settings → AI agents → Answer prompts from Pane.',
        },
        source: { name: 'Pane', agent: 'Pane' },
      });
    },
  });
  terminalPanelManager.on('agent-status', (change: { panelId: string; state: AgentState }) => bridge.panelStatus(change.panelId, change.state));
  // Off takes effect at once: prompts already in Notify go back to the terminal alone.
  configManager.on('config-updated', (config: { answerPromptsFromPane?: boolean }) => {
    if (config.answerPromptsFromPane === false) bridge.releaseAll();
  });
  bridge.start().then(() => setClaudePromptBridge(bridge)).catch((error: Error) => {
    console.warn("[Claude prompts] Pane couldn't listen for Claude's prompts; they stay in the terminal:", error);
  });
  app.on('will-quit', () => {
    setClaudePromptBridge(undefined);
    void bridge.stop();
  });
}

/** What Notify uses of the machine connections (main/src/services/machineConnections.ts). */
export type NotifyMachines = Pick<MachineConnections, 'subscribe' | 'list' | 'read' | 'run'> & Partial<Pick<MachineConnections, 'invokeOn'>>;

/** The saved machines, for typing an answer into a remote Session member's tab. */
let memberMachines: NotifyMachines | null = null;

/** Headless hosts deliver answers to Session members without mirroring every machine's inbox. */
export function setMemberMachines(machines: NotifyMachines | null): void {
  memberMachines = machines;
}

/** The host channel that types an owed answer into one of its tabs, for a Session on another computer. */
const NOTIFY_TYPE_INTO_TAB = 'notify:type-into-tab';

/** A worker's state (`runpane workers`) as a card's talk says it. A shell with no agent reads as unknown. */
const AGENT_STATES = {
  busy: 'working', starting: 'working', idle: 'idle', done: 'idle', waiting: 'prompt', exited: 'stopped', 'usage-limit': 'limit', unknown: undefined,
} satisfies Record<WorkerState, NotifyAgentState | undefined>;

/** What typing an owed answer into a tab came to. */
export type TabTypeOutcome = 'delivered' | 'busy' | 'gone' | 'unsupported' | 'outdated';
const tabTypeOutcomeSchema = boundary.enumeration('delivered', 'busy', 'gone', 'unsupported', 'staged', 'unconfirmed');

/**
 * Types an answer into a Session member's tab on another saved machine. That machine's Pane runs
 * the same checks as for its own tabs (`notify:type-into-tab`), so an answer is never typed blind.
 */
async function typeIntoMemberTab(machines: NotifyMachines, machineId: string, panelId: string, text: string, staged: boolean): Promise<TabTypeOutcome | 'offline' | 'readonly' | 'unconfirmed' | 'staged'> {
  const machine = machines.list().find(candidate => candidate.id === machineId);
  if (!machine || machine.status === 'offline') return 'offline';
  if (machine.access === 'read') return 'readonly';
  try {
    const outcome = decodeOptionalBoundary(await machines.invokeOn?.(machineId, NOTIFY_TYPE_INTO_TAB, [{ panelId, text, ...staged && { staged } }]), tabTypeOutcomeSchema);
    return outcome ?? 'busy';
  } catch (error) {
    // The connection already retried an unconfirmed write. Another send could type it twice.
    if (error instanceof PaneError && (error.code === 'ERR_REMOTE_DELIVERY_UNKNOWN' || error.code === 'ERR_REMOTE_STALE_RESPONSE')) return 'unconfirmed';
    if (error instanceof PaneError && (error.code === 'ERR_MACHINE_OFFLINE' || error.code === 'ERR_REMOTE_OFFLINE')) return 'offline';
    if (error instanceof PaneError && error.code === 'ERR_UNKNOWN_CHANNEL') return 'outdated';
    console.warn(`[Notify] Couldn't type into ${machineId}'s tab ${panelId} yet:`, error);
    return 'busy';
  }
}

interface SavedMachinesLink {
  machines: NotifyMachines;
  /** Reads one saved machine's questions again. */
  read: (machineId: string) => Promise<void>;
  /** Waits up to 15 s for a machine that is still connecting to answer; false if it isn't connecting or doesn't. */
  onlineSoon: (machineId: string) => Promise<boolean>;
}

let followMachines: ((machines: NotifyMachines) => void) | null = null;
let notifyBeforeQuit: (() => void) | null = null;

/** Call just before stopping the daemon server: its calls ending isn't their askers leaving (J6). */
export function prepareNotifyForQuit(): void {
  notifyBeforeQuit?.();
}

/**
 * Shows every saved machine's questions beside this computer's, in any mode, each slot fed by
 * that machine's own connection, for as long as the connections run. Call after `registerNotifyHandlers`.
 */
export function followSavedMachines(machines: NotifyMachines): void {
  setMemberMachines(machines);
  followMachines?.(machines);
}

/**
 * T-51: a card's to-do link is that machine's own to-do. A link naming another machine's install id than the
 * one this machine connected to is shown unlinked rather than as the wrong to-do; a link or machine with no
 * install id (an older Pane) is kept, since on screen a link is read with the card's machine.
 */
function withOwnTodoLinks(state: NotifySharedState, installId: string | undefined): NotifySharedState {
  if (!installId || !state.items.some(item => item.todo?.installId && item.todo.installId !== installId)) return state;
  return { ...state, items: state.items.map(item => (item.todo?.installId && item.todo.installId !== installId ? { ...item, todo: undefined } : item)) };
}

/** One Notify slot per saved machine: read on first sight, on reconnect and resync; kept, unanswerable, while offline. */
function linkSavedMachines(notify: NotifyService, machines: NotifyMachines): SavedMachinesLink {
  const queue = notify.queue;
  const known = new Map<string, MachineState>();
  /** `state` is undefined when the machine sent a Notify state this Pane cannot read. */
  const show = (machineId: string, state: NotifySharedState | undefined) => {
    const machine = known.get(machineId);
    if (!machine) return;
    if (!state) {
      console.warn(`[Notify] ${machine.label} sent a Notify state this Pane cannot read; its questions are not shown here.`);
      return;
    }
    // A read finishing after the machine went offline must not mark its cards answerable again.
    queue.setRemote(machineId, { machine: machine.label, online: machine.status !== 'offline', state: withOwnTodoLinks(state, machine.installId) });
  };
  const read = async (machineId: string) => {
    const machine = known.get(machineId);
    if (!machine) return;
    // A machine this computer only watches shares no questions with it.
    if (machine.access === 'read') {
      queue.setRemote(machineId, null);
      return;
    }
    try {
      show(machineId, decodeOptionalBoundary((await machines.read(machineId, 'notify:remote-snapshot')).data, notifySharedStateSchema));
    } catch (error) {
      // An older machine has no remote Notify, and one that is off can't answer; its questions stay on its own screen.
      console.warn(`[Notify] Could not read ${known.get(machineId)?.label ?? machineId}'s questions:`, error);
    }
  };
  const apply = (list: MachineState[]) => {
    const listed = new Set<string>();
    for (const machine of list) {
      if (machine.kind === 'local') continue;
      listed.add(machine.id);
      const before = known.get(machine.id);
      known.set(machine.id, { ...machine });
      if (machine.access === 'read') queue.setRemote(machine.id, null);
      else if (machine.status === 'offline') queue.setRemote(machine.id, { machine: machine.label, online: false });
      // A stream can recover without a resync here yet: read the machine again.
      else if (!before || (machine.status === 'online' && before.status !== 'online')) void read(machine.id);
      else if (before.label !== machine.label) queue.setRemote(machine.id, { machine: machine.label, online: true });
    }
    for (const id of [...known.keys()]) {
      if (listed.has(id)) continue;
      known.delete(id);
      queue.setRemote(id, null);
    }
  };
  machines.subscribe((event) => {
    if (event.type === 'machines') apply(event.machines);
    // This computer's own questions are already in the queue.
    else if (event.machineId === LOCAL_MACHINE_ID) return;
    else if (event.type === 'resync') void read(event.machineId);
    else if (event.channel === 'notify:shared-changed') show(event.machineId, decodeOptionalBoundary(event.args[0], notifySharedStateSchema));
  });
  apply(machines.list());
  return {
    machines,
    read,
    onlineSoon: (machineId) => new Promise<boolean>((resolve) => {
      if (known.get(machineId)?.status !== 'connecting') {
        resolve(false);
        return;
      }
      let stopWaiting: () => void = () => undefined;
      const timer = setTimeout(() => done(false), 15_000);
      const done = (online: boolean) => {
        clearTimeout(timer);
        stopWaiting();
        resolve(online);
      };
      stopWaiting = machines.subscribe((event) => {
        if (event.type !== 'machines') return;
        const status = event.machines.find(machine => machine.id === machineId)?.status;
        if (status === 'online') done(true);
        else if (status !== 'connecting') done(false);
      });
    }),
  };
}

/**
 * The card check every way of asking reaches (P3): a new card, a relayed one and an update are
 * tidied when they are old paragraph cards, refused for the clear mistakes and warned on the
 * rest. Leaves the request as Pane posts it and returns the warnings. Info, secret and lease cards
 * (Pane words a lease), and calls that ask nothing (resume, --took, --close), aren't cards to check. `stored` is the card an
 * --update or --relays call changes: the new version is checked as it will stand (its fields over
 * the stored ones, its links or else the stored links, its Explainer page or else the stored one),
 * and only paths it adds are checked.
 */
function admitNotifyCard(request: NotifyRequest, stored?: CardFields): string[] {
  if (request.resume || request.took !== undefined || request.close !== undefined) return [];
  if (request.update !== undefined) {
    if (!stored) {
      // No card to change (the update itself says why): only the update's own fields can be checked.
      if (request.title === undefined && !request.choices && !request.questions && !request.compact) return [];
      const own = { title: request.title ?? '', choices: request.choices, questions: request.questions, compact: request.compact };
      const { refusal } = checkCard(own);
      // The card's links are unknown here, so whether it opens a place to sign in can't be judged.
      if (refusal && refusal.code !== 'ERR_NOTIFY_SIGNIN_LINK') throw new PaneError(refusal.code, refusal.message, refusal.next);
      assertCompact(own);
      return [];
    }
    // A reworded choice keeps its button word unless the update gives a new one (S-9).
    if (request.choices) request.choices = keepShorts(stored.choices, request.choices);
    const revised = revisionOf(stored, request);
    assertCompact(revised);
    const admitted = admitCard(revised, { tidy: false, known: stored });
    // Files it names join the card's links; without --links the update keeps the card's own.
    if (admitted.attached.length) request.links = admitted.card.links;
    const given = request.compact !== undefined || request.choices !== undefined || request.questions !== undefined;
    const warnings = [...admitted.fileWarnings, ...(given ? compactWarnings(revised, { asks: false }) : [])];
    if (stored.title !== revised.title && stored.choices?.length && !request.choices && !request.questions) {
      warnings.push('The title changed. Check that the choice labels still apply. Pass --choices to update them, with "was" for each old label.');
    }
    return warnings;
  }
  if (!request.ui || request.ui === 'info' || request.ui === 'secret' || request.lease || request.title === undefined) return [];
  // The question is no longer waiting: nothing will be posted, and the queue says where its answer is.
  if (request.relays && !stored) return [];
  // Only a card asked in words (or with options it hasn't got) is tidied into buttons.
  const tidy = request.ui === 'ask' || request.ui === 'options';
  const fields: CardFields = stored ? revisionOf(stored, request) : { title: request.title, context: request.context, choices: request.choices, questions: request.questions, links: request.links, summaryPage: request.summaryPage };
  if (!stored && request.compact) fields.compact = request.compact;
  assertCompact(fields);
  const admitted = admitCard(fields, { tidy, known: stored });
  // Files the card's text names are attached as links; a relay without --links keeps the worker's.
  if (admitted.attached.length) request.links = admitted.card.links;
  if (admitted.asSent) {
    const { card } = admitted;
    request.ui = 'options';
    request.title = card.title;
    if (card.context !== undefined) request.context = card.context;
    else delete request.context;
    request.choices = card.choices;
    request.questions = card.questions;
    if (!request.choices) delete request.choices;
    if (!request.questions) delete request.questions;
    delete request.suggestions;
    if (card.links) request.links = card.links;
    request.asSent = admitted.asSent;
  }
  // A lease card's words are Pane's own, not the agent's: it isn't asked for a headline.
  const small = request.lease ? [] : compactWarnings({ ...admitted.card, compact: fields.compact });
  return [...admitted.warnings, ...small];
}

/** `--check`: the small text of the card as Pane would post it (after admitNotifyCard), or undefined for a call that asks nothing. */
function smallTextOf(request: NotifyRequest, stored: CardFields | undefined): CompactText | undefined {
  if (request.resume || request.took !== undefined || request.close !== undefined) return undefined;
  if (request.update !== undefined) return stored ? compactText(revisionOf(stored, request)) : undefined;
  if (!request.ui || request.ui === 'info' || request.ui === 'secret' || request.title === undefined) return undefined;
  return compactText(stored ? revisionOf(stored, request) : { title: request.title, context: request.context, choices: request.choices, questions: request.questions, compact: request.compact });
}

/**
 * The card an --update or --relays call leaves: the fields it passes over the stored card's, as
 * the queue applies them (questions replace choices and the other way round), and its links or
 * else the card's own.
 */
function revisionOf(stored: CardFields, request: NotifyRequest): CardFields {
  const card: CardFields = { title: request.title?.trim() || stored.title };
  const context = request.context ?? stored.context;
  if (context !== undefined) card.context = context;
  if (request.questions) card.questions = request.questions;
  else if (request.choices) card.choices = request.choices;
  else {
    if (stored.choices) card.choices = stored.choices;
    if (stored.questions) card.questions = stored.questions;
  }
  const links = request.links ?? stored.links;
  if (links) card.links = links;
  // The queue keeps the tab a worker said to act in, also when the call passes its own links.
  const actIn = mainTabLink(stored.links);
  if (actIn) card.actIn = actIn;
  const compact = request.update !== undefined ? updatedCompact(stored, request)
    : request.compact || stored.compact ? { ...stored.compact, ...request.compact } : undefined;
  if (compact) card.compact = compact;
  const summaryPage = request.summaryPage ?? stored.summaryPage;
  if (summaryPage) card.summaryPage = summaryPage;
  return card;
}

/**
 * The card for a secret that exists but not for the caller's group. Pane words it, so it says what a yes does;
 * the agent's own reason is quoted, and its title is left out.
 */
function secretGroupCard({ project, name, group, session, worksIn }: SecretGroupAsk, { context, returnAfterMs, caller }: NotifyRequest): NotifyRequest {
  const key = `${project}/${name}`;
  const home = worksIn.length > 0 ? `works only in ${worksIn.join(', ')}` : 'works in no group now, because its groups were deleted';
  const reason = context?.replace(/\s+/g, ' ').trim();
  const allow = `Let ${group.name} use it${worksIn.length > 0 ? ' too' : ''}`;
  const keep = worksIn.length === 1 ? `Keep it in ${worksIn[0]}` : 'Keep it as it is';
  const card: NotifyRequest = {
    ui: 'options',
    title: `Let ${group.name} use ${key}?`,
    context: `It ${home}. The Session “${session.name}” is in ${group.name}.${reason ? ` The agent's reason: “${reason}”` : ''}`,
    choices: [
      { label: keep, short: 'Keep', detail: 'The agent goes on without it.' },
      { label: allow, short: 'Allow', detail: `Every Session in ${group.name} can use it from now on.` },
    ],
    optionsOnly: true,
    secretGroup: { project, name, groupId: group.id, allow },
    caller,
  };
  if (returnAfterMs !== undefined) card.returnAfterMs = returnAfterMs;
  return card;
}

/** Checks a notify call the way the tool's schema promises, naming the field that's wrong. */
function parseNotifyRequest(value: PaneCommandValue): NotifyRequest {
  let decoded: ReturnType<typeof notifyRequestSchema.decode>;
  try {
    decoded = decodeBoundary(value, notifyRequestSchema);
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : String(error));
  }
  const { links, ...rest } = decoded;
  const request: NotifyRequest = withPicturePaths(rest, rest.caller.cwd);
  if (request.resume) return request;
  if (request.close !== undefined) {
    if (!request.close.trim()) throw invalid('close needs the approval\'s id or Q-n.');
    const { caller: _caller, close: _close, ...others } = request;
    if (Object.values(others).some(value => value !== undefined)) throw invalid('close goes on its own: pass only the approval\'s id or Q-n.');
    return request;
  }
  if (request.took !== undefined) {
    if (!request.took.trim()) throw invalid('took needs the approval\'s id or Q-n.');
    if (!request.tookAs) throw invalid('took needs answer or question: --took <id|Q-n> question.');
    if (request.ui !== undefined || request.update !== undefined) throw invalid('took goes on its own, without ui or update.');
    return request;
  }
  if (request.tookAs !== undefined || request.status !== undefined) throw invalid('answer, question and status only go with took.');
  if (request.update !== undefined) {
    if (!request.update.trim()) throw invalid('update needs the approval\'s id or Q-n.');
    if (request.ui !== undefined) throw invalid('update keeps the approval\'s ui; leave ui out.');
    if (!request.whatChanged?.trim()) throw invalid('update needs whatChanged: one line per change.');
    if ((request.title?.length ?? 0) > MAX_TEXT || (request.asked?.length ?? 0) > MAX_TEXT || request.whatChanged.length > MAX_TEXT) throw invalid(`title, asked and whatChanged take up to ${MAX_TEXT} characters.`);
    if (request.choices && request.questions) throw invalid('pass choices or questions, not both.');
    if (request.choices) checkChoices(request.choices, 'choices');
    if (request.questions) checkQuestions(request.questions);
    if (links !== undefined) request.links = parseLinks(links, request.caller.cwd);
    // The new version's context reads like a new card's; the card keeps its ui, and its links and Explainer page unless given.
    readStatusContext(request, false);
    return request;
  }
  if (request.asked !== undefined || request.whatChanged !== undefined) throw invalid('asked and whatChanged only go with update.');
  const { ui } = request;
  if (!ui) throw invalid('ui is required: options, approve, ask or info.');
  if (ui === 'secret') {
    // Created only by `runpane secrets request`, which names where the value is saved.
    if (!request.secret) throw invalid('secret is required for ui: secret: the project and name the value is saved as.');
    const problem = paneSecretProjectProblem(request.secret.project) ?? paneSecretNameProblem(request.secret.name);
    if (problem) throw invalid(problem);
  } else if (request.secret) {
    throw invalid(`secret only goes with ui: secret, not ${ui}.`);
  }
  if (request.lease) {
    // Created only by `runpane secrets lease`; the host words the title and fills in the rest.
    if (ui !== 'approve') throw invalid(`lease only goes with ui: approve, not ${ui}.`);
    if (request.lease.names.length === 0 || request.lease.names.length > MAX_LEASE_NAMES) throw invalid(`a lease names 1 to ${MAX_LEASE_NAMES} secrets.`);
    const problem = paneSecretProjectProblem(request.lease.project) ?? request.lease.names.map(paneSecretNameProblem).find(Boolean) ?? null;
    if (problem) throw invalid(problem);
  }
  if (!request.title?.trim()) throw invalid('title is required.');
  if (request.title.length > MAX_TEXT) throw invalid(`title takes up to ${MAX_TEXT} characters.`);
  if ((request.detail?.length ?? 0) > MAX_DETAIL) throw invalid(`detail takes up to ${MAX_DETAIL} characters.`);
  if (ui === 'options' && request.questions) {
    if (request.choices) throw invalid('pass choices or questions, not both.');
    checkQuestions(request.questions);
  } else if (ui === 'options') {
    checkChoices(request.choices ?? [], 'choices');
  } else if (request.choices || request.questions) {
    throw invalid(`${request.choices ? 'choices' : 'questions'} only goes with ui: options, not ${ui}.`);
  }
  if (request.choices?.some(choice => choice.was !== undefined)) throw invalid('was only goes with update: it names a reworded choice\'s old label.');
  if (request.compact && (ui === 'info' || ui === 'secret')) throw invalid(`compact (--headline, --subhead) only goes with ui options, approve or ask, not ${ui}.`);
  if (request.detail !== undefined && ui !== 'approve') throw invalid(`detail only goes with ui: approve, not ${ui}.`);
  if (request.detailLabel !== undefined && request.detail === undefined) throw invalid('detailLabel needs detail: it labels the button that shows it.');
  // Code points, as the CLIs count them.
  if ([...request.detailLabel ?? ''].length > MAX_DETAIL_LABEL) throw invalid(`detailLabel takes up to ${MAX_DETAIL_LABEL} characters.`);
  if (request.suggestions !== undefined && ui !== 'ask') throw invalid(`suggestions only goes with ui: ask, not ${ui}.`);
  if (request.action !== undefined && ui !== 'info') throw invalid(`action only goes with ui: info, not ${ui}.`);
  if (request.action && !/^https?:\/\//i.test(request.action.url)) throw invalid('action.url must be an http(s) URL.');
  if (links !== undefined) request.links = parseLinks(links, request.caller.cwd);
  readStatusContext(request, true);
  return request;
}

/** The sender's context as the card shows it: checked after a status file becomes its card, before Pane adds a line. */
function checkContext(request: NotifyRequest): void {
  if ((request.context?.length ?? 0) > MAX_TEXT) throw invalid(`context takes up to ${MAX_TEXT} characters.`);
}

/**
 * A context sent as a status file or a needs_you block (JSON) becomes the card it describes:
 * its question and why as the context, its options as choices on a question that has none, its
 * files as links. Other JSON shows as one plain line, or none; the raw text never shows.
 */
function readStatusContext(request: NotifyRequest, newCard: boolean): void {
  if (!request.context) return;
  const card = statusCard(request.context, request.title ?? '');
  if (!card) {
    checkContext(request);
    return;
  }
  const buttons = newCard && request.ui === 'ask' && !request.suggestions?.length;
  // Questions that can't get buttons here are written out in the context instead.
  const context = card.questions && !buttons ? card.questionsContext : card.context;
  // An update without a line for the person clears the old context rather than keeping it, unless it brings an Explainer page.
  if (context) request.context = context;
  else if (newCard || card.summaryPage) delete request.context;
  else request.context = '';
  checkContext(request);
  if (card.summaryPage) request.summaryPage = request.caller.cwd && !path.isAbsolute(card.summaryPage) ? path.resolve(request.caller.cwd, card.summaryPage) : card.summaryPage;
  if (!newCard) return;
  if (buttons && card.questions) {
    request.ui = 'options';
    request.questions = withPicturePaths({ questions: card.questions }, request.caller.cwd).questions;
  } else if (buttons && card.choices) {
    request.ui = 'options';
    request.choices = withPicturePaths({ choices: card.choices }, request.caller.cwd).choices;
  }
  if (card.links) {
    const files = (checkedFileTabLinks(card.links, 'needs_you.files') ?? []).map(link => (!isTabLink(link) && 'path' in link && request.caller.cwd && !path.isAbsolute(link.path) ? { ...link, path: path.resolve(request.caller.cwd, link.path) } : link));
    const fitted = fitLinks([...request.links ?? [], ...files], request.context);
    request.links = fitted.links;
    if (fitted.context !== undefined) request.context = fitted.context;
  }
}

/**
 * `runpane report --state blocked --choices|--questions`: the same checks as an options card's,
 * for a report sent by a CLI that did not check them. Neither given is fine.
 */
export function checkNotifyOptions(choices: NotifyRequest['choices'], questions: NotifyRequest['questions']): void {
  if (choices && questions) throw invalid('pass choices or questions, not both.');
  if (choices) checkChoices(choices, 'choices');
  if (questions) checkQuestions(questions);
}

/** 1 to 9 choices with different labels. */
function checkChoices(choices: NonNullable<NotifyRequest['choices']>, where: string): void {
  const count = choices.length;
  if (count < 1 || count > MAX_CHOICES) throw invalid(`${where} needs 1 to ${MAX_CHOICES} entries for an options question; it has ${count}.`);
  if (new Set(choices.map(choice => choice.label.trim())).size !== count) throw invalid(`${where} need different labels.`);
}

/** 2 to 4 questions, each with a title and its own choices. */
function checkQuestions(questions: NonNullable<NotifyRequest['questions']>): void {
  if (questions.length < 2 || questions.length > NOTIFY_QUESTIONS_MAX) throw invalid(`questions takes 2 to ${NOTIFY_QUESTIONS_MAX} questions; it has ${questions.length}. For one, use choices.`);
  questions.forEach((question, index) => {
    if (!question.title.trim()) throw invalid(`questions[${index}].title is required.`);
    if (question.title.length > MAX_TEXT) throw invalid(`questions[${index}].title takes up to ${MAX_TEXT} characters.`);
    checkChoices(question.choices, `questions[${index}].choices`);
  });
}

/** The card fields another command takes exactly as notify does (T-147: `todos ask`, `todos comment --escalate`). */
export const askedCardFields = {
  title: boundary.optional(boundary.string),
  context: boundary.optional(boundary.string),
  choices: boundary.optional(boundary.array(choiceSchema)),
  questions: boundary.optional(boundary.array(subQuestionSchema)),
};

/** Notify's own checks on those fields; card rules (title length, one recommended) are admitCard's. */
export function checkCardFields(fields: { title?: string; context?: string; choices?: NotifyRequest['choices']; questions?: NotifyRequest['questions'] }): void {
  if ((fields.title?.length ?? 0) > MAX_TEXT || (fields.context?.length ?? 0) > MAX_TEXT) throw invalid(`title and context take up to ${MAX_TEXT} characters.`);
  if (fields.choices && fields.questions) throw invalid('pass choices or questions, not both.');
  if (fields.choices) checkChoices(fields.choices, 'choices');
  if (fields.questions) checkQuestions(fields.questions);
}

/**
 * Related links: up to 6, each a label and exactly one of a file path (relative to the asking
 * folder), an http(s) URL, another approval, or a Pane tab (`panel`, with an optional `pane`).
 */
function parseLinks(links: Array<{ label: string; path?: string; url?: string; approval?: string; panel?: string; pane?: string }>, cwd: string | undefined): NotifyLink[] {
  if (links.length > NOTIFY_LINKS_MAX) throw invalid(`links takes up to ${NOTIFY_LINKS_MAX} entries; it has ${links.length}.`);
  return links.map((link, index): NotifyLink => {
    const label = link.label.trim();
    const where = `links[${index}]`;
    if (!label) throw invalid(`${where}.label is required.`);
    if ([...label].length > NOTIFY_LINK_LABEL_MAX) throw invalid(`${where}.label takes up to ${NOTIFY_LINK_LABEL_MAX} characters.`);
    const filePath = link.path?.trim();
    const url = link.url?.trim();
    const approval = link.approval?.trim();
    const panel = link.panel?.trim();
    if ([filePath, url, approval, panel].filter(Boolean).length !== 1) throw invalid(`${where} needs exactly one of path, url, approval or panel.`);
    if (link.pane?.trim() && !panel) throw invalid(`${where}.pane only goes with panel: a tab is linked as ${TAB_LINK_FORM}.`);
    if (panel) return checkedTabLink({ label, panel, pane: link.pane?.trim() || undefined }, where);
    if (approval) return { label, approval };
    if (url) {
      if (/^pane:/iu.test(url)) throw invalid(`${where}.url is a pane:// link, and url is only for http(s) pages; link a Pane tab as ${TAB_LINK_FORM}, with the panel id from the link's panel=.`);
      const local = localFileUrl(url);
      if (local === null) throw invalid(`${where}.url is a file:// URL that names no file on this computer (it needs file:///abs/path or file://localhost/abs/path); for a local file use {"label":…,"path":"/abs/path"}.`);
      if (local !== undefined) return { label, path: local };
      if (!/^https?:\/\/\S+$/i.test(url)) throw invalid(`${where}.url must be an http(s) URL; for a local file use {"label":…,"path":"/abs/path"}; url is only for http(s) pages.`);
      return { label, url };
    }
    const given = filePath?.startsWith('~/') ? path.join(os.homedir(), filePath.slice(2)) : filePath ?? '';
    return { label, path: cwd && !path.isAbsolute(given) ? path.resolve(cwd, given) : given };
  });
}

/** file:///abs/path or file://localhost/abs/path: the only file URLs that name a file on this computer. */
const LOCAL_FILE_URL = /^file:\/\/(?:localhost)?(\/[^?#]*)(?:[?#].*)?$/iu;

/**
 * A link url that names a local file (file://, an absolute path, ~/ or a Windows drive path) as
 * that file's path, so a card asked with url still opens the file. Undefined for any other url;
 * null for a file: URL that names no file here: another host (never a network share), a relative
 * one, a bad escape, or on Windows no drive. runpane (npm and pip) reads them the same way.
 */
function localFileUrl(url: string): string | null | undefined {
  if (/^file:/iu.test(url)) {
    const match = LOCAL_FILE_URL.exec(url);
    if (!match || /%(?:2f|5c)/iu.test(match[1])) return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(match[1]);
    } catch {
      return null;
    }
    if (process.platform !== 'win32') return decoded;
    return /^\/[A-Za-z]:\//u.test(decoded) ? decoded.slice(1).replace(/\//gu, '\\') : null;
  }
  if (url.startsWith('~/')) return path.join(os.homedir(), url.slice(2));
  if (/^[A-Za-z]:[\\/]/u.test(url)) return url;
  if (url.startsWith('/') && !url.startsWith('//')) return url;
  return undefined;
}

function invalid(reason: string): PaneError {
  return new PaneError('ERR_NOTIFY_INVALID', `Pane can't show this notify call: ${reason} Nothing was shown.`, 'Fix the field named above and call notify again.');
}
