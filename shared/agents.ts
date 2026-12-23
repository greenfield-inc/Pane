import { AGENTS_CONFIG } from './types/generatedAgents';
import { boundary } from './validation/boundaryDecoder';

/**
 * Pane's agents config (contracts/runpane/contract.json `agents`), read by main, the
 * renderer, the phone and runpane alike. Code asks it about an agent by id; it never
 * names one. Agents from the ACP Registry have no entry and reach clients through the
 * host's agent catalog instead.
 */

/** An agent with a config entry: a terminal agent, and a first-class chat agent when it has `chat`. */
export type ConfiguredAgentId = keyof typeof AGENTS_CONFIG.entries;

export interface AgentChatConfig {
  args?: readonly string[];
  adapter?: { package: string; executableEnv: string; npmShimScript?: string; sessionFolderSettingsMeta?: string };
  minimumVersion: string;
  apiKeyEnv?: readonly string[];
  fullAccess?: { mode?: string; args?: true };
  riskyModes?: readonly string[];
  terminalConversationsLoad: boolean;
  paneMcpHttp?: boolean;
  /** How the agent marks skills and takes them in a message; absent when it does not mark them (schema.json). */
  skills?: 'meta' | 'dollar';
  /** The model of Pane's plain Agent Farm profile, pane/<agent> (T-63). */
  profileModel?: string;
  /** The company whose service reads this agent's conversations, named before a transcript is handed to it (T-220). */
  provider?: string;
  /** A switch to another Agent Farm profile of this agent keeps the conversation (T-63). */
  profileSwitchKeepsConversation?: boolean;
  legacyClients?: boolean;
  registryIds?: readonly string[];
}

/** How a CLI opens a saved conversation from the command line. */
export interface AgentSessionConfig {
  flag: string;
  minimumVersion: string;
  idPattern: string;
  /** Other flags that open a conversation by id, such as aliases for `flag`. */
  idFlags?: readonly string[];
  /** Multiline pattern whose first capture group reads the conversation id printed when the TUI exits. */
  exitIdPattern?: string;
  /** A log the running CLI writes; Pane directs each launch with `flag` or matches `dir` by pid and reads the open conversation's id. */
  idLog?: { flag?: string; dir: string; pidPattern: string; idPattern: string };
  /** The flag also creates the conversation, so Pane picks the id and every launch runs the same command. */
  paneChoosesId?: boolean;
  /** Flags with which a command picks its own conversation; Pane runs that command unchanged. */
  selectors?: readonly string[];
}

/** One headless turn that names a new worktree (schema.json). */
export interface AgentNamingConfig {
  model: string;
  args: readonly string[];
  output: 'result-json' | 'last-message-file';
  settings?: { flag: string; value: object };
  mcpList?: readonly string[];
}

interface AgentConfigBase {
  naming?: AgentNamingConfig;
  models?: { flag: string };
  title: string;
  label: string;
  icon: string;
  description?: string;
  executables: readonly string[];
  terminal: {
    args: readonly string[];
    fullAccessArgs: readonly string[];
    hotkey: string;
    reportsConversation?: boolean;
    /** Set to one launch's config whose `pane` MCP server reads the tab's Pane endpoint from its environment (OpenCode). */
    paneMcpConfigEnv?: string;
    paneMcpConfigFlag?: string;
    platforms?: readonly string[];
    /** Takes the starting message as an argument; otherwise Pane types it once the agent's input box is idle. */
    promptArgument?: boolean;
    configDir?: string;
    session?: AgentSessionConfig;
    /** The shape of a saved conversation id for a CLI Pane resumes with its own command, without a `session` flag. */
    resumeIdPattern?: string;
  };
  install: { url: string; command: string; fallbackPaths?: readonly string[] };
  /** Transcript folders, relative to the home the CLI runs with. */
  transcriptDirs?: readonly string[];
  /** Its `/compact`: whether it takes words that say what to keep; absent when it has none. */
  compact?: 'message' | 'plain';
  /** Per-session temp folders: `{tmp}` is /tmp on macOS and Linux, the OS temp folder on Windows; `{uid}` the user id. */
  tempDirs?: readonly string[];
  onboarding?: boolean;
  onboardingPanelId?: string;
}

/** A chat agent always says how to sign in; a terminal-only agent signs in inside its own CLI. */
export type AgentConfig = AgentConfigBase & (
  | { chat: AgentChatConfig; signIn: readonly string[] }
  | { chat?: undefined; signIn?: readonly string[] }
);

const ENTRIES: Readonly<Record<string, AgentConfig>> = AGENTS_CONFIG.entries;

// SAFETY: Object.keys of the generated const object returns exactly its keys, the ConfiguredAgentId union.
const configuredIds = Object.keys(AGENTS_CONFIG.entries) as ConfiguredAgentId[];
export const CONFIGURED_AGENT_IDS: readonly ConfiguredAgentId[] = configuredIds;
export const DEFAULT_AGENT_ID: ConfiguredAgentId = AGENTS_CONFIG.default;
export const AGENT_REGISTRY_URL: string = AGENTS_CONFIG.registryUrl;

export function agentConfig(id: string): AgentConfig | undefined {
  return Object.prototype.hasOwnProperty.call(ENTRIES, id) ? ENTRIES[id] : undefined;
}

export function isConfiguredAgent(id: string | null | undefined): id is ConfiguredAgentId {
  return !!id && agentConfig(id) !== undefined;
}

/** The configured agent `id` names; for types that only hold configured ids. */
export function configuredAgent(id: ConfiguredAgentId): AgentConfig {
  return ENTRIES[id];
}

/** The terminal launch command: the first executable, the full-access flags, then the other args. */
export function agentTerminalCommand(id: ConfiguredAgentId): string {
  const agent = configuredAgent(id);
  return [agent.executables[0], ...agent.terminal.fullAccessArgs, ...agent.terminal.args].join(' ');
}

/** Whether Pane types this agent's starting message into its input box rather than passing it as an argument. */
export function typesStartingMessage(id: string | null | undefined): boolean {
  const config = id ? agentConfig(id) : undefined;
  return config !== undefined && !config.terminal.promptArgument;
}

/** Whether `id` has the form the agent's session flag accepts. */
export function isAgentSessionId(agent: string | null | undefined, id: string | null | undefined): id is string {
  const session = agent ? agentConfig(agent)?.terminal.session : undefined;
  return session !== undefined && id !== undefined && id !== null && new RegExp(session.idPattern, 'u').test(id);
}

/**
 * The shape a saved conversation id must have before Pane resumes it: `terminal.session.idPattern`,
 * else `terminal.resumeIdPattern`. Undefined for an agent whose config gives no shape.
 */
export function agentResumeIdPattern(agent: string | null | undefined): string | undefined {
  const terminal = agent ? agentConfig(agent)?.terminal : undefined;
  return terminal?.session?.idPattern ?? terminal?.resumeIdPattern;
}

/** Whether `id` has the shape the agent's config gives for a conversation id; false when it gives none. */
export function isAgentResumeId(agent: string | null | undefined, id: string | null | undefined): id is string {
  const pattern = agentResumeIdPattern(agent);
  return pattern !== undefined && id !== undefined && id !== null && new RegExp(pattern, 'u').test(id);
}

/** First-class chat agents: those whose config says how chat starts. */
export function configuredChatAgentIds(): ConfiguredAgentId[] {
  return CONFIGURED_AGENT_IDS.filter(id => configuredAgent(id).chat);
}

/** A short name for any agent id: its config label, or the id itself for one Pane has no entry for. */
export function agentLabel(id: string): string {
  return agentConfig(id)?.label ?? id;
}

/** Session modes in which some configured agent acts without asking. */
export const RISKY_AGENT_MODES: ReadonlySet<string> = new Set(CONFIGURED_AGENT_IDS.flatMap(id => configuredAgent(id).chat?.riskyModes ?? []));

/** Decodes a configured agent id at a boundary. */
export const configuredAgentSchema = boundary.enumeration(...CONFIGURED_AGENT_IDS);
