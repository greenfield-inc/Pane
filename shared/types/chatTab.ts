import type { JsonValue } from '../validation/boundaryDecoder';
import type { AgentChatConfigOption, AgentChatMessage, AgentChatPart, AgentChatPermission, AgentChatReceipt } from './agentChat';
import type { AccountId } from './agentAccounts';
import type { TerminalAgentReport, TerminalPausedMark } from './panels';

/**
 * Chat tabs: an agent tab that runs any ACP agent, with no terminal. The host owns
 * the agent process; desktop, the remote PWA and the phone only relay the
 * conversation (chat-tab:* commands and events).
 *
 * An agent id: a configured agent (shared/agents.ts) or an ACP Registry agent
 * installed on the host. Clients learn labels and icons from the host's catalog.
 */
export type ChatAgent = string;

/** How a chat tab is launched. Saved without env: env is rebuilt at every start. */
export type ChatTabLaunch =
  /**
   * `mode`: the session mode to select at every start, such as a profile's permission mode.
   * `fullAccess`: the agent acts without asking, through its own switch when its config names
   * one, otherwise through Pane answering each approval with the agent's "allow once".
   */
  | { kind: 'agent'; mode?: string; fullAccess?: true }
  /**
   * An Agent Farm profile. `fullAccess` applies only to Pane's plain profiles (pane/claude, pane/codex),
   * which keep the permissions the agent had before Agent Farm ran it; every other profile sets its own.
   * `fromSession`: Pane chose the profile from its Session's Agent Farm profile (T-63), not from a launch
   * command, so the agent starts on its own again once Profiles is off.
   * `parent`: the Agent Farm parent token (PLUGIN/NAME[:VARIANT]@LAUNCH-ID) of the agent that started
   * this one from its launch links, passed as `--parent` at every start (T-83 P3; Profiles on only).
   * `snapshot`: the Agent Farm snapshot folder it resolves from, passed as `--snapshot` at every start, so
   * a restart runs the files it started with (T-110; Profiles on only). A Session's lead gets its Session's.
   * `keepsAgentFarm`: the Session started through Agent Farm, so it keeps launching and resuming through
   * Pane's own Agent Farm (and the same private CODEX_HOME) even once Profiles is off (D-510).
   */
  | { kind: 'profile'; profile: string; args?: Record<string, string>; parent?: string; snapshot?: string; fullAccess?: true; fromSession?: true; keepsAgentFarm?: true };

/** Last known runtime state. `stopped` always carries a `problem` or an explicit stop. */
export type ChatTabStatus = 'starting' | 'idle' | 'working' | 'blocked' | 'stopped';

export type ChatTabProblemCode = 'signed-out' | 'not-installed' | 'adapter-setup' | 'exited' | 'failed' | 'unsupported-host';

/** Why a chat tab stopped, and the one action that gets it going again. */
export interface ChatTabProblem {
  code: ChatTabProblemCode;
  message: string;
  next: string;
  /** `sign-in` opens a terminal tab running the agent's own login; `install` opens its install page. */
  action?: 'sign-in' | 'install' | 'restart' | 'reload-profile';
  url?: string;
}

/**
 * Composer settings named by their place in the composer (arrangeComposerControls), each a choice's
 * value or its name as the composer shows it. The agent's own setting ids are known only once it runs.
 */
export interface ChatTabInitialChoices { mode?: string; model?: string; effort?: string }

/** What the composer's settings row shows: the current choices' values, and whether the agent acts without asking. */
export interface ChatComposerSettings extends ChatTabInitialChoices { fullAccess: boolean }

/** Saved in the panel's custom state. Never holds env, tokens or keys. */
export interface ChatPanelState {
  agent: ChatAgent;
  launch: ChatTabLaunch;
  cwd: string;
  /** The ACP session ID; set once the agent creates the conversation, then loaded on every restart. */
  acpSessionId?: string;
  status: ChatTabStatus;
  problem?: ChatTabProblem;
  /** A turn that was running; still set after a crash or quit, so the next start can say it stopped. */
  turn?: { operationId: string; startedAt: string };
  /** Chosen session settings (config option id to value), applied again after a restart. */
  settings?: Record<string, string>;
  receipts?: AgentChatReceipt[];
  /** Prompts sent while the agent was busy, delivered in order after the turn ends. */
  queue?: ChatTabQueuedPrompt[];
  /** First prompt, sent once after the conversation is created. */
  initialInput?: string;
  initialInputSentAt?: string;
  /** Settings chosen when the tab was created, applied once before the first message (`panels create --model`). */
  initialChoices?: ChatTabInitialChoices;
  /** Shown once, when the tab next finishes starting (why a switched-from-terminal chat looks the way it does). */
  notice?: string;
  /** Orchestration identity, as on terminal agent tabs. */
  orchestrationSessionId?: string;
  sessionFolder?: string;
  /** The Session's Agent Farm snapshot when the tab opened, exported as AGENT_FARM_SNAPSHOT (T-110, as on terminal tabs). */
  agentFarmSnapshot?: string;
  /** Set on the chat tab of an Autopilot run (Autopilot was removed): the tab keeps its conversation but never starts again. */
  autopilotRunId?: string;
  agentReport?: TerminalAgentReport;
  /**
   * Switch to chat when Pane was not sure of the terminal's conversation (D-282): the next start opens the
   * folder's most recent conversation that no other Pane tab has open, instead of `acpSessionId`.
   */
  open?: 'most-recent';
  /** What Switch to chat did, shown on the chat until it is closed or another conversation is picked. */
  banner?: ChatTabSwitchBanner;
  /** When /clear last started a fresh conversation in this tab; shown as a divider at its start. */
  clearedAt?: string;
  /** Pause stopped this tab's agent (by hand or auto-pause). Opening the tab or sending to it starts it again. */
  paused?: TerminalPausedMark;
  /** When a start last cleared `paused`: a Session whose chat woke after its shells paused is awake. */
  resumedAt?: string;
  /** How recent turns of `sessionId` ended, so the time rows survive the history replay of a restart. */
  turnTimes?: { sessionId: string; turns: ChatTurnTime[] };
  /** A Reload or Switch profile waiting for the agent to finish its reply (T-63). */
  relaunch?: ChatTabRelaunch;
  /** The last turn stopped at its account's usage limit; gone once another turn starts or the tab moves to another account. */
  limit?: ChatTabLimit;
  /** Lines across the conversation where its profile changed, put back after a restart's replay (T-63). */
  dividers?: ChatDivider[];
  /**
   * Set by a Reload or Switch that keeps the conversation, until the next start ends: when the agent can't
   * load the conversation then, a new one starts and is given the transcript saved privately in `file`,
   * in Pane's own chat-tabs folder (the fail-safe, T-63). The file is deleted once the start ends.
   * `account`: the chat moved to another account, not to another profile.
   */
  loadFallback?: { file: string; account?: true };
}

/** A conversation saved for a new one to read (T-63): `transcript` is the file, absent when nothing was said. */
export interface ChatConversationExport { transcript?: string }

/** A turn that stopped because its account's usage is used up (docs/ACCOUNTS.md). */
export interface ChatTabLimit {
  at: string;
  /** The vendor's own notice. */
  words: string;
  /** When the account works again (ISO), where the agent says. */
  resetsAt?: string;
  /** The account the agent ran on; absent for an agent that has no accounts in Pane. */
  account?: AccountId;
  /** The person's own message ran into it, not one from Pane, an agent or a loop. */
  person?: true;
}

/** A launch change that waits for the agent to finish its reply: Reload or Switch profile (T-63). */
export interface ChatTabRelaunch {
  launch: ChatTabLaunch;
  /** The divider drawn where it happened. */
  divider: string;
  /**
   * Start a new conversation. `transcript`: the outgoing conversation, already saved, which the new one
   * is given to read first. Absent only when the outgoing conversation had nothing in it: the tab never
   * gives the new conversation its own earlier one in its place. `reason` says why it could not continue.
   */
  newConversation?: { transcript?: string; reason: string };
  /** The person moved the chat to another of their accounts, which has nothing to do with Profiles: it applies with them off too. */
  account?: true;
  /** Sent first once a kept conversation runs again. */
  message?: string;
}

/**
 * A line across the chat where the Session's profile changed (T-63). Saved with the tab so a restart's
 * history replay puts it back after the message it followed.
 */
export interface ChatDivider {
  /** The conversation it belongs to; absent until the new conversation it opens is created. */
  sessionId?: string;
  /** The message it follows, by the id the agent replays it with; absent: at the start (`leading`) or the end. */
  after?: string;
  /** Before the conversation's first message: a new conversation given a transcript. */
  leading?: true;
  text: string;
  at: string;
  /** The profile the tab runs from here on, and the one it ran before (`pane/<agent>` for the agent on its own); see `ChatDividerProfiles`. */
  profile?: string;
  previous?: string;
}

/**
 * Who wrote the replies on each side of a divider (T-63 round 5): `profile` after it, `previous`
 * before it, as profile refs. A divider saved without them leaves those replies without a photo.
 */
export type ChatDividerProfiles = Pick<ChatDivider, 'profile' | 'previous'>;

/** The content of the transcript row a divider is drawn from. */
export interface ChatDividerContent extends ChatDividerProfiles { type: 'pane_divider'; text: string; at: string }

/** A turn's time row, saved after the id of the last message the turn created. */
export interface ChatTurnTime { after: string; stopReason: string; startedAt: string; endedAt: string }

/**
 * The one-shot message a chat opened by Switch to chat carries (D-282, D-278 style 3).
 * `most-recent`: Pane was not sure, and opened the folder's newest conversation.
 * `none`: Pane was not sure, and the folder had none to open. `known-empty`: the terminal's
 * conversation had no messages yet. `list-failed`: Pane was not sure and could not list the folder's conversations.
 */
export type ChatTabSwitchBanner =
  | { kind: 'most-recent' }
  | { kind: 'none' }
  | { kind: 'known-empty' }
  | { kind: 'list-failed'; reason: string };

/**
 * The most conversations Pane lists for one folder (picker and Switch to chat). A picker showing
 * this many may have older ones left out, and says so.
 */
export const CHAT_CONVERSATION_LIMIT = 2000;

/** One past conversation in a chat tab's folder, for the picker (/resume, "Pick another"). */
export interface ChatTabConversation {
  sessionId: string;
  title?: string;
  /** ISO time of the last change, when the agent reports it. */
  updatedAt?: string;
  /** This tab's own conversation ("open here"). */
  current?: true;
  /** Open in another Pane tab on this machine: it cannot be picked. */
  openIn?: { panelId: string; title: string };
}

/**
 * Switch to chat reopened the conversation in chat tab `panelId`. A failure is an error: before the
 * terminal stopped, nothing changed; after, `CHAT_SWITCH_FAILED` (Pane was sure of a conversation with
 * messages) restarts the terminal on it, and `CHAT_SWITCH_NOT_STARTED` leaves it stopped. `terminalKept`: the chat has the conversation, but the
 * terminal tab could not be closed or the Session could not be moved; `reason` says what to do.
 */
export interface ChatTabSwitchResult {
  panelId: string;
  terminalKept: boolean;
  reason?: string;
  /** Which conversation the chat opened: the one Pane knew, the folder's most recent one, or a new one. */
  outcome?: 'known' | 'most-recent' | 'new';
}

/**
 * Why a Session's terminal tab will not switch to chat: mid-turn, a terminal that has not reported
 * its conversation, a launch chat cannot run, an agent chat cannot open, or another refusal that
 * `reason` spells out.
 */
export type SessionChatSwitchSkip = 'busy' | 'no-conversation' | 'launch' | 'not-agent' | 'unconfirmed' | 'other';

/** One terminal tab of a Session, and whether Switch to chat will move it. */
export interface SessionChatSwitchItem {
  panelId: string;
  title: string;
  /** The Pane it is in; the Session's own tab says `Session`. */
  paneName: string;
  /** Present when it will not switch. */
  skip?: { kind: SessionChatSwitchSkip; reason: string };
}

/** What switching a whole Session to chat will do, in the order it does it. */
export interface SessionChatSwitchPreview { sessionId: string; items: SessionChatSwitchItem[] }

/** What happened to one tab: `failed` passed the preview but the switch itself refused or fell back. */
export interface SessionChatSwitchOutcome extends SessionChatSwitchItem {
  result: 'switched' | 'skipped' | 'failed';
  /** A switched tab whose terminal stayed open says why (ChatTabSwitchResult.reason). */
  note?: string;
}

export interface SessionChatSwitchResult { sessionId: string; items: SessionChatSwitchOutcome[] }

/**
 * A prompt waiting for the agent. With `stored`, `text` is a preview and the full
 * text and images are kept on the host beside the tab's state. `person`: sent from a chat's own message box.
 */
export interface ChatTabQueuedPrompt { operationId: string; text: string; images?: Array<{ mimeType: string; data: string }>; queuedAt: string; stored?: true; imageCount?: number; person?: true }

/** An agent's question (ACP form elicitation), shown as a card on every surface. */
export interface ChatTabQuestion {
  id: string;
  generation: number;
  message: string;
  /** The JSON Schema of the form the agent asked for (`requestedSchema`). */
  schema: JsonValue;
  /** The tool call that asked, when the adapter names one (AskUserQuestion, ExitPlanMode). */
  toolCallId?: string;
}

/** `skill`: the agent marks this entry as a skill; it runs anywhere in a message as `$name`. */
export interface ChatTabCommand { name: string; description?: string; hint?: string; skill?: true }

/** What the composer can mention in a tab. A host from before mentions sends none. */
export interface ChatTabMentions {
  /** @ lists the tab's folder (chat-tab:files). */
  files?: true;
  /** The tab's agent marks its skills, so $ and a mid-message / list them. */
  skills?: true;
}

/** One chat-tab:files result: a path under the tab's folder, with `/`. Folders carry no trailing slash. */
export interface ChatTabFile { path: string; isDirectory: boolean; changed?: true }

/** A window onto the conversation: `start` messages come before `messages[0]` and are paged with chat-tab:history. */
export interface ChatTabTranscript {
  panelId: string;
  generation: number;
  revision: number;
  start: number;
  messages: AgentChatMessage[];
}

export interface ChatTabView {
  panelId: string;
  agent: ChatAgent;
  generation: number;
  status: ChatTabStatus;
  problem?: ChatTabProblem;
  /** One-line notice, such as an interrupted turn. */
  notice?: string;
  canAttachImages: boolean;
  controls: AgentChatConfigOption[];
  commands: ChatTabCommand[];
  permissions: AgentChatPermission[];
  questions: ChatTabQuestion[];
  queue: ChatTabQueuedPrompt[];
  transcript?: ChatTabTranscript;
  /** Total messages in this generation, including those before the window. */
  messageCount: number;
  /** A live follow-up offered by the idle agent. It is neither a draft nor a message. */
  promptSuggestion?: string;
  /** What Switch to chat did (D-282), until closed or another conversation is picked. */
  banner?: ChatTabSwitchBanner;
  /**
   * How full the conversation's context window is, as the adapter last reported it (ACP `usage_update`).
   * Absent until the adapter reports usage; viewers then show nothing rather than a guess.
   */
  context?: ChatTabContextUsage;
  /** Background work the agent is running beside its turns (Claude's background shells and subagents). */
  tasks?: ChatTabTask[];
  /** When /clear last started a fresh conversation in this tab. */
  clearedAt?: string;
  /** Send now delivers into the running turn, which goes on with its subagents; absent, Send now stops the turn first. */
  sendNowSteers?: true;
  mentions?: ChatTabMentions;
}

/** Tokens in the conversation's context and the size of its window. */
export interface ChatTabContextUsage { used: number; size: number }

/** One piece of background work, as the adapter's async task updates describe it. */
export interface ChatTabTask {
  id: string;
  /** The adapter's task type, such as `bash` or `subagent`. */
  kind: string;
  /** What it is doing, when the adapter says. */
  title?: string;
  startedAt: string;
  /** False when the adapter says the task cannot be stopped from the client (a Monitor); absent means it can. */
  canStop?: false;
}

export interface ChatTabSend {
  operationId: string;
  text: string;
  images?: Array<{ mimeType: string; data: string }>;
  /** Send now: the message goes ahead of the queue and reaches the running turn at once (see ChatTabView.sendNowSteers). Not part of the message's fingerprint. */
  now?: boolean;
}

export type ChatTabChange =
  | { type: 'append'; id: string; role: AgentChatMessage['role']; part: AgentChatPart }
  | { type: 'replace'; message: AgentChatMessage }
  /** Only the fields of a tool step that changed. */
  | { type: 'tool'; id: string; patch: ChatToolPatch };

/** `terminalAppend` adds live command output to the step's `terminal` text (bounded to its last 64 KiB). */
export type ChatToolPatch = Partial<Omit<Extract<AgentChatPart, { type: 'tool' }>, 'type' | 'id'>> & { terminalAppend?: string };

export const CHAT_TERMINAL_LIMIT = 64 * 1024;

/** Applies a tool patch to a step in place, as host and viewers both do. */
export function patchTool(part: Extract<AgentChatPart, { type: 'tool' }>, patch: ChatToolPatch): void {
  const { terminalAppend, ...fields } = patch;
  Object.assign(part, structuredClone(fields));
  if (terminalAppend) part.terminal = ((part.terminal ?? '') + terminalAppend).slice(-CHAT_TERMINAL_LIMIT);
}

export interface ChatTabEvent {
  panelId: string;
  generation: number;
  revision: number;
  /** Index of the changed message in the whole conversation. */
  index: number;
  change: ChatTabChange;
}

export interface ChatTabCreate {
  sessionId: string;
  /** Required for a plain agent; a profile's harness comes from Agent Farm when left out. */
  agent?: ChatAgent;
  launch?: ChatTabLaunch;
  title?: string;
  initialInput?: string;
  /** Set before `initialInput` is sent; a choice the agent does not offer stops the tab with the message unsent. */
  initialChoices?: ChatTabInitialChoices;
  activate?: boolean;
}

export interface ChatTabReadOptions { start?: boolean }

/**
 * `chat-tab:history` with `{ withStatus: true }` (T-116 D-19): the messages, and `unavailable` when
 * earlier ones exist but the host can't read them until the chat runs. Without that option it answers
 * the bare array, as before.
 */
export interface ChatTabHistoryRead {
  messages: AgentChatMessage[];
  unavailable?: true;
}

export interface ChatTabClient {
  onReconnect?(callback: () => void): () => void;
  /**
   * The viewer found a gap in the live events, or a new conversation run, and reads again. A client
   * whose reads answer from a held copy (another machine's chat, T-116 PR 6) fetches a fresh one and
   * returns that fetch: the viewer's read waits for it, with the events heard meanwhile queued onto
   * its answer. Clients that read the host directly need none.
   */
  resync?(panelId: string): Promise<void> | void;
  /** `start: false` reads a stopped tab without starting its agent (it shows the newest messages it saved). */
  get(panelId: string, limit?: number, options?: ChatTabReadOptions): Promise<ChatTabView>;
  history(panelId: string, before: number, limit: number): Promise<AgentChatMessage[]>;
  send(panelId: string, request: ChatTabSend): Promise<AgentChatReceipt>;
  receipt(panelId: string, operationId: string): Promise<AgentChatReceipt | undefined>;
  unqueue(panelId: string, operationId: string): Promise<void>;
  /** Moves a queued message to the front and interrupts the running turn, so it is sent next, now. */
  sendNow(panelId: string, operationId: string): Promise<void>;
  /** Replaces a queued message's text; its images are kept. */
  editQueued(panelId: string, operationId: string, text: string): Promise<void>;
  /** Ends the agent and starts a fresh conversation in the same tab, with the same agent and settings (/clear). */
  clear(panelId: string): Promise<void>;
  /** Stops one background task without ending the turn. */
  stopTask(panelId: string, taskId: string): Promise<void>;
  configure(panelId: string, configId: string, value: string): Promise<void>;
  cancel(panelId: string): Promise<void>;
  permission(panelId: string, requestId: string, optionId: string): Promise<void>;
  answer(panelId: string, questionId: string, response: ChatTabAnswer): Promise<void>;
  restart(panelId: string): Promise<void>;
  /** The folder's past conversations, newest first, with this tab's and other tabs' marked. */
  conversations(panelId: string): Promise<ChatTabConversation[]>;
  /** Reloads the tab on another conversation of its folder; refused mid-turn or when it is open in another tab. */
  resume(panelId: string, sessionId: string): Promise<void>;
  /** Closes the Switch to chat banner or note. */
  dismissBanner(panelId: string): Promise<void>;
  /** The files and folders of the tab's own folder that match `query`, best first; the host picks the folder. */
  files(panelId: string, query: string): Promise<ChatTabFile[]>;
  signIn(panelId: string): Promise<{ panelId: string }>;
  /** The agents the host can open as chat tabs (its catalog). */
  agents(): Promise<ChatAgentEntry[]>;
  onEvent(callback: (event: ChatTabEvent) => void): () => void;
  onState(callback: (view: ChatTabView) => void): () => void;
}

export type ChatTabAnswer = { action: 'accept'; content: Record<string, JsonValue> } | { action: 'decline' } | { action: 'cancel' };

export interface ChatTabApplyResult { transcript: ChatTabTranscript; resync: boolean }

/** Which agents have an API key set on a host, by agent id; never the keys. */
export type ChatTabKeyStatus = Record<ChatAgent, boolean>;

/**
 * The composer setting Pane adds for an agent whose full access is not one of its own
 * session modes: `on` and `off`. Changing it never reaches the agent as an ACP setting.
 */
export const CHAT_FULL_ACCESS_CONTROL = 'pane.full-access';

/** What an agent's chat can do, from its ACP initialize reply. */
export interface ChatAgentCapabilities { reopen: boolean; list: boolean; images: boolean }

/**
 * One agent this host can open as a chat tab, from main's catalog (chat-tab:agents). Clients
 * render these and name no agent of their own; an id with no entry gets a generic label and icon.
 */
export interface ChatAgentEntry {
  id: ChatAgent;
  label: string;
  /** A key into the clients' brand icons; unknown keys show the generic chat icon. */
  icon: string;
  /** An image for an agent the clients have no brand icon for (registry agents). */
  iconUrl?: string;
  description?: string;
  /** `config`: a first-class agent from Pane's agents config. `registry`: installed from the ACP Registry. */
  source: 'config' | 'registry';
  /** Its CLI or package is on this host, so a chat can start. */
  installed: boolean;
  version?: string;
  /** Known once Pane has started this agent's chat at this version. */
  capabilities?: ChatAgentCapabilities;
  /** `agent`: full access is the agent's own switch. `pane`: Pane answers each approval with allow once. */
  fullAccess: 'agent' | 'pane';
  /** Whether a terminal tab running this agent can switch to chat, and why not. */
  switchFromTerminal: { ok: true } | { ok: false; reason: string };
  /** Where to install it from, when it is not installed. */
  installUrl?: string;
}

/** Apply one host event to a client's window. A gap or a new generation needs a fresh snapshot. */
export function applyChatTabEvent(transcript: ChatTabTranscript, event: ChatTabEvent): ChatTabApplyResult {
  if (event.panelId !== transcript.panelId || event.generation < transcript.generation) return { transcript, resync: false };
  if (event.generation > transcript.generation || event.revision > transcript.revision + 1) return { transcript, resync: true };
  if (event.revision <= transcript.revision) return { transcript, resync: false };
  const local = event.index - transcript.start;
  const next = { ...transcript, revision: event.revision };
  // Older than this window: the viewer pages it in from history when it scrolls there.
  if (local < 0) return { transcript: next, resync: false };
  if (local > transcript.messages.length) return { transcript, resync: true };
  const messages = [...transcript.messages];
  const change = event.change;
  const existing = messages[local];
  if (change.type === 'replace') messages[local] = structuredClone(change.message);
  else if (change.type === 'append') {
    const message: AgentChatMessage = existing ? structuredClone(existing) : { id: change.id, role: change.role, parts: [] };
    const last = message.parts.at(-1);
    if ((change.part.type === 'text' || change.part.type === 'thought') && last?.type === change.part.type) last.text += change.part.text;
    else message.parts.push(structuredClone(change.part));
    messages[local] = message;
  } else {
    if (!existing) return { transcript, resync: true };
    const message = structuredClone(existing);
    const part = message.parts[0];
    if (part?.type !== 'tool') return { transcript, resync: true };
    patchTool(part, change.patch);
    messages[local] = message;
  }
  return { transcript: { ...next, messages }, resync: false };
}
