import fs from 'fs';
import os from 'os';
import path from 'path';
import type { TerminalPanelState, ToolPanel } from '../../../../shared/types/panels';
import type { ChatAgent, ChatPanelState, ChatTabLaunch } from '../../../../shared/types/chatTab';
import { tokenizeShellCommand } from '../agents/agentIdentity';
import { PaneError } from '../../../../shared/paneError';
import { getAppDirectory, PANE_INSTANCE_ENV, paneInstanceTag } from '../../utils/appDirectory';
import { findExecutableInPath, getShellPath } from '../../utils/shellPath';
import { interactiveTerminalEnv } from '../../utils/inheritedProcessEnv';
import { getGitAttributionEnv } from '../../utils/attribution';
import { getRuntimeConfigManager } from '../../core/runtime';
import { noteContextPath } from '../noteFiles';
import { withRunpaneBinOnPath } from '../runpaneShim';
import { grantPaneMcp, paneMcpChatServer } from '../paneMcpEndpoint';
import { PANE_MCP_PLUGIN_DENY_SETTINGS, PANE_MCP_TOKEN_ENV, PANE_MCP_URL_ENV } from '../paneMcpNames';
import { isStandardCustomResume, type CustomCommandResume } from '../../../../shared/types/customCommandResume';
import { adapterEntry, checkAgentCli } from '../agentChat/adapterSetup';
import { hostCommand, npmShimScript } from '../agentChat/hostCommand';
import { agentConfig, agentLabel, type AgentConfig, type AgentChatConfig } from '../../../../shared/agents';
import { panePortFor } from '../panePort';
import { agentAccountVendor, originalAccount } from '../../../../shared/types/agentAccounts';
import { claudeMcpServersFile, requireTabAccount, tabAccounts } from '../agentAccounts';
import type { ChatTabLauncher, ResolvedLaunch } from './manager';
import { decodeChatPanelState } from './state';
import { boundary, decodeBoundary, decodeOptionalBoundary, type JsonObject } from '../../../../shared/validation/boundaryDecoder';
import { raiseSessionInstructionLimit } from '../agents/codexInstructionLimit';
import { isOrchestrationInternalSessionId } from '../../../../shared/types/orchestrationSession';
import { claudeSessionFolderSettings, isSessionFolderSettings } from '../agents/sessionFolderAccess';
import type { ResolvedProjectEnv } from '../projectEnvVars';
import { clearSessionProfile, prepareSessionWorkspace, sessionGitCeiling } from '../sessionWorkspace';
import { readSessionForLaunch } from '../orchestrationSessionStore';
import { withLock } from '../../utils/mutex';
import { windowsLookupGuardEnv } from '../../utils/windowsProgram';
import { launchProfileRef, plainProfileAgent } from '../../../../shared/agentProfiles';
import { profilesOn } from '../agentFarm/profilesFeature';
import { agentFarmConfigRoot } from '../agentFarm/bundledAgentFarm';
import { isAgentFarmShimPath } from '../runpaneShim';
import { withSnapshotEnv } from '../agentFarm/sessionSnapshot';
import { bringConversation } from '../sessionMove/conversations';

/** API keys a person may set for chat tabs on this machine, kept in the OS secure store. */
export interface ChatTabSecrets { apiKey(agent: ChatAgent): string | undefined }

/** Agent Farm profiles (package 5): turns a profile and its launch args into a launch. */
export interface ChatProfileResolver { resolve(panel: ToolPanel, state: ChatPanelState, env: ChatAgentEnv): Promise<ResolvedLaunch> }

export interface ChatLaunchContext {
  /** Whether the tab's Pane runs in WSL or on an SSH host, where chat tabs are not offered. */
  unsupportedHost(panel: ToolPanel): string | undefined;
  /** The variables of the project that owns the tab's Pane, for whoever opened the tab. */
  projectEnv(panel: ToolPanel): Promise<ResolvedProjectEnv>;
  /** The tab's `$PANE_SCRATCH_DIR`, created on first use; undefined when its Pane has none. */
  scratchDirectory?(panel: ToolPanel): Promise<string | undefined>;
}

/** The agent process's environment: string values only, rebuilt at every start and never saved. */
export type ChatAgentEnv = Record<string, string>;

/**
 * The same Pane environment a terminal agent tab gets (PANE_*, runpane on PATH,
 * git attribution, the project's variables), so runpane report and Notify work from
 * inside a chat tab. The project's variables override the inherited environment; Pane's own win.
 */
export function chatTabEnv(panel: ToolPanel, state: ChatPanelState, projectEnv: Record<string, string> = {}): ChatAgentEnv {
  const inherited = interactiveTerminalEnv();
  delete inherited.PANE_ORCHESTRATION_SESSION_ID;
  delete inherited.PANE_SESSION_DIR;
  delete inherited[PANE_MCP_URL_ENV];
  delete inherited[PANE_MCP_TOKEN_ENV];
  delete inherited.PANE_SCRATCH_DIR;
  const config = getRuntimeConfigManager().getConfig();
  const env = {
    ...inherited,
    ...getGitAttributionEnv(config),
    ...projectEnv,
    PATH: process.platform === 'linux' ? (process.env.PATH ?? '') : getShellPath(),
    LANG: process.env.LANG || 'en_US.UTF-8',
    WORKTREE_PATH: state.cwd,
    PANE_SESSION_ID: panel.sessionId,
    PANE_PANEL_ID: panel.id,
    [PANE_INSTANCE_ENV]: paneInstanceTag(),
    PANE_PANEL_KIND: 'agent',
    PANE_PORT: String(panePortFor(panel.sessionId)),
    PANE_WORKSPACE_PATH: state.cwd,
    PANE_NOTES_FILE: config.notesEnabled === true ? noteContextPath(path.join(getAppDirectory(), 'notes'), panel.sessionId) : '',
  } satisfies ChatAgentEnv;
  const session: ChatAgentEnv = {};
  if (state.orchestrationSessionId) {
    session.PANE_ORCHESTRATION_SESSION_ID = state.orchestrationSessionId;
    // Git must not find a repository above the Session folder, as in Session terminals.
    session.GIT_CEILING_DIRECTORIES = sessionGitCeiling();
  }
  if (state.sessionFolder) session.PANE_SESSION_DIR = state.sessionFolder;
  // T-110 (D-4): the snapshot the tab resolves from, so an agent-farm command its agent runs reads the same files.
  const snapshot = state.launch.kind === 'profile' && state.launch.snapshot ? state.launch.snapshot : state.agentFarmSnapshot;
  return withRunpaneBinOnPath(withSnapshotEnv({ ...env, ...session }, snapshot, profilesOn()));
}

/** An agent installed from the ACP Registry: how it starts (P5). Undefined for any other id. */
export interface RegistryAgentLauncher { resolve(agentId: ChatAgent, env: ChatAgentEnv): Promise<{ executable: string; args: string[]; env?: ChatAgentEnv; version: string } | undefined> }

/**
 * Runs an agent's chat from its config entry: the person's own installed CLI, either as an
 * ACP agent itself (`chat.args`) or through Pane's bundled adapter (`chat.adapter`). An agent
 * with no entry is one installed from the ACP Registry.
 */
export class AgentChatLauncher implements ChatTabLauncher {
  constructor(private readonly options: {
    secrets: ChatTabSecrets; context: ChatLaunchContext; profiles?: ChatProfileResolver; registry?: RegistryAgentLauncher;
    /** An agent's CLI on the PATH terminal agent tabs use. */
    findExecutable?: (name: string) => string | null;
    /** Settings › Advanced › Profiles (T-63); tests pass their own. */
    profilesOn?: () => boolean;
    /** Takes a Session's profile out of its folder (sessionWorkspace.ts); tests pass their own. */
    clearSessionProfile?: (sessionFolder: string) => void;
  }) {}

  async resolve(panel: ToolPanel, saved: ChatPanelState): Promise<ResolvedLaunch> {
    const on = this.options.profilesOn ?? profilesOn;
    const state = withoutPaneProfile(saved, on);
    const sessionId = state.orchestrationSessionId;
    if (sessionId && state.sessionFolder) {
      // A Session update can start this chat before it saves the new behavior.
      await withLock('orchestration-sessions', () => {
        const record = readSessionForLaunch(sessionId);
        if (record && record.internalSessionId === panel.sessionId) prepareSessionWorkspace(record.id, record.profile, record);
      });
    }
    // A Session's agent that starts without Agent Farm writing its profile (Profiles off, a direct
    // agent such as OpenCode) starts without the profile an earlier start left in its folder (review F-2).
    if (state.orchestrationSessionId && state.sessionFolder && !(state.launch.kind === 'profile' && (on() || state.launch.keepsAgentFarm))) {
      (this.options.clearSessionProfile ?? clearSessionProfile)(state.sessionFolder);
    }
    const unsupported = this.options.context.unsupportedHost(panel);
    if (unsupported) throw new PaneError('CHAT_UNSUPPORTED_HOST', unsupported, `Open "${agentLabel(state.agent)} in Terminal" from the + menu instead.`);
    // A Session orchestrator's Pane belongs to no project, as in terminals.
    const project = state.orchestrationSessionId ? { env: {}, warnings: [] } : await this.options.context.projectEnv(panel);
    for (const warning of project.warnings) console.warn(`[ChatTabs] ${panel.id}: ${warning}`);
    const env = chatTabEnv(panel, state, project.env);
    const scratch = await this.options.context.scratchDirectory?.(panel);
    if (scratch) env.PANE_SCRATCH_DIR = scratch;
    const accounts = tabAccounts({ paneId: panel.sessionId, orchestrationSessionId: sessionId });
    const accountVendor = agentAccountVendor(state.agent);
    const addedAccount = !!accountVendor && !!accounts.ids[accountVendor];
    const account = accountVendor && (accounts.ids[accountVendor] ?? originalAccount(accountVendor));
    Object.assign(env, accounts.env);
    const agent = agentConfig(state.agent);
    if (!agent?.chat) return this.registryLaunch(state, env);
    const chat = agent.chat;
    const find = this.options.findExecutable ?? findExecutableInPath;
    const executable = agent.executables.map(name => find(name)).find(Boolean) ?? null;
    if (!executable) {
      throw new PaneError('CHAT_AGENT_NOT_INSTALLED', `${agent.title} is not installed on this machine, or not on its PATH.`, `Install it with \`${agent.install.command}\`, then press Retry.`);
    }
    // Chat tabs always run the person's installed, unmodified CLI.
    if (chat.adapter) env[chat.adapter.executableEnv] = npmShimScript(executable, chat.adapter.npmShimScript) ?? executable;
    // The owner's key is a Pane secret: a tab a teammate opened signs in on its own. It would also replace a chosen account.
    const key = panel.metadata?.teammate || addedAccount ? undefined : this.options.secrets.apiKey(state.agent);
    if (key) for (const name of chat.apiKeyEnv ?? []) env[name] = key;
    // A chat's agent starts without a shell, so only this environment can bring another login.
    await requireTabAccount(accounts, accountVendor, env, { interactive: false, cwd: state.cwd });
    if (state.launch.kind === 'profile') {
      if (!this.options.profiles) throw new PaneError('CHAT_PROFILE_UNSUPPORTED', 'This Pane cannot start Agent Farm profiles in chat tabs yet.', 'Start the profile in a terminal tab.');
      const launch = await this.options.profiles.resolve(panel, state, env);
      launch.addedAccount = addedAccount;
      launch.account = account;
      launch.meta = withOwnMcpServers(launch.meta, chat.adapter?.sessionFolderSettingsMeta, claudeMcpServersFile(accounts.ids.claude));
      wholeSessionInstructions(panel, state, launch);
      // Only here is it known where this profile keeps its conversations.
      if (state.acpSessionId) await bringConversation(state.agent, state.acpSessionId, state.cwd, launch.command.env).catch(error => console.warn(`[ChatTabs] ${panel.id}'s conversation wasn't brought to its profile's store:`, error));
      return launch;
    }
    const ask = chat.askMode;
    if (ask && (state.initialChoices?.mode ?? state.settings?.mode) === ask.mode) env[ask.env] = ask.mode;
    // The CLI is checked in the folder and environment it will run in (#1236).
    await checkAgentCli(state.agent, executable, { cwd: state.cwd, env });
    const launch: ResolvedLaunch = { command: chatCommand(agent, chat, executable, state, env), addedAccount, account };
    // Pane's tools over HTTP, for an agent that puts a session server in place of its user-level `pane`. The
    // token goes only into the agent's environment: the request names it as a variable (paneMcpChatServer).
    const paneMcp = chat.paneMcpHttp ? grantPaneMcp({ panelId: panel.id, env: { ...env }, cwd: state.cwd, agentLabel: agent.label }) : undefined;
    if (paneMcp) {
      Object.assign(launch.command.env, paneMcp);
      launch.mcpServers = [paneMcpChatServer()];
    }
    if (!chat.adapter) launch.ownCli = true;
    Object.assign(launch, fullAccessLaunch(chat, state.launch));
    const meta = withPaneMcpPluginDenied(sessionFolderMeta(state), paneMcp ? chat.adapter?.sessionFolderSettingsMeta : undefined);
    launch.meta = withOwnMcpServers(meta, chat.adapter?.sessionFolderSettingsMeta, claudeMcpServersFile(accounts.ids.claude));
    wholeSessionInstructions(panel, state, launch);
    return launch;
  }

  private async registryLaunch(state: ChatPanelState, env: ChatAgentEnv): Promise<ResolvedLaunch> {
    if (state.launch.kind === 'profile') throw new PaneError('CHAT_PROFILE_UNSUPPORTED', `Agent Farm profiles run Pane's built-in agents, not ${agentLabel(state.agent)}.`, 'Open a new chat tab for the profile.');
    const installed = await this.options.registry?.resolve(state.agent, env);
    if (!installed) throw new PaneError('CHAT_AGENT_NOT_INSTALLED', `${agentLabel(state.agent)} is not installed on this machine.`, 'Install it in Settings > Agents, then press Retry.');
    const command = hostCommand(installed.executable, installed.args);
    const launch: ResolvedLaunch = { command: { executable: command.executable, args: command.args, cwd: state.cwd, env: { ...env, ...installed.env, ...windowsLookupGuardEnv(installed.executable, state.cwd) }, windowsVerbatimArguments: command.windowsVerbatimArguments }, ownCli: true, agentVersion: installed.version };
    Object.assign(launch, fullAccessLaunch(undefined, state.launch));
    return launch;
  }
}

/** Has a Codex chat in a Session's folder read its whole AGENTS.md, on a new conversation and a reopened one. */
function wholeSessionInstructions(panel: ToolPanel, state: ChatPanelState, launch: ResolvedLaunch): void {
  if (state.orchestrationSessionId || isOrchestrationInternalSessionId(panel.sessionId)) raiseSessionInstructionLimit(state.agent, launch.command.env, launch.command.cwd);
}

/** The agent process: Pane's bundled adapter run by Electron as Node, or the agent's own CLI in ACP mode. */
function chatCommand(agent: AgentConfig, chat: AgentChatConfig, executable: string, state: ChatPanelState, env: ChatAgentEnv): ResolvedLaunch['command'] {
  if (chat.adapter) {
    const entry = adapterEntry(chat.adapter.package);
    if (!entry) throw new PaneError('CHAT_ADAPTER_MISSING', `This Pane build is missing its bundled ${agent.title} chat adapter.`, 'Reinstall Pane from runpane.com. Terminal agent tabs are not affected.');
    return { executable: process.execPath, args: [entry], cwd: state.cwd, env: { ...env, ELECTRON_RUN_AS_NODE: '1' } };
  }
  const fullAccessArgs = state.launch.kind === 'agent' && state.launch.fullAccess && chat.fullAccess?.args ? agent.terminal.fullAccessArgs : [];
  const command = hostCommand(executable, [...fullAccessArgs, ...(chat.args ?? [])]);
  // A .cmd shim runs `node` by name, and `cmd` must not find one in the project.
  return { executable: command.executable, args: command.args, cwd: state.cwd, env: { ...env, ...windowsLookupGuardEnv(executable, state.cwd) }, windowsVerbatimArguments: command.windowsVerbatimArguments };
}

/**
 * Full access for a launch (D-16): the agent's own session mode when its config names one,
 * its launch flags (already in the command), or Pane answering each approval with allow once.
 * A saved `mode` (a profile's, or a tab from before full access was its own field) wins.
 */
export function fullAccessLaunch(chat: AgentChatConfig | undefined, launch: ChatTabLaunch): Pick<ResolvedLaunch, 'mode' | 'approveOnce'> {
  if (launch.kind !== 'agent') return {};
  if (launch.mode) return { mode: launch.mode };
  if (!launch.fullAccess) return {};
  if (chat?.fullAccess?.mode) return { mode: chat.fullAccess.mode };
  return chat?.fullAccess?.args ? {} : { approveOnce: true };
}

/**
 * An `agent-farm run <profile> …` command as a chat tab's profile launch, or the first token a chat
 * tab can't run the same way. `--arg k=v` always carries over. With Profiles on (T-83 P3) so does
 * what Agent Farm prints for a launch link: the CLI as the path to Pane's own `agent-farm` shim (any
 * other path is the person's own executable and keeps its terminal),
 * `--parent <token>`, `--snapshot <folder>` (T-110), and `--config-root` naming Pane's own config
 * root, which chat tabs always use.
 */
function agentFarmRunLaunch(tokens: readonly string[], on: boolean = profilesOn()): { launch: Extract<ChatTabLaunch, { kind: 'profile' }> } | { unsupported: string } | undefined {
  const cli = tokens[0] ?? '';
  const named = cli === 'agent-farm' || (on && path.isAbsolute(cli) && isAgentFarmShimPath(cli, path.join(getAppDirectory(), 'bin')));
  if (!named || tokens[1] !== 'run' || !tokens[2] || tokens[2].startsWith('-')) return undefined;
  const args: Record<string, string> = {};
  let parent: string | undefined;
  let snapshot: string | undefined;
  for (let index = 3; index < tokens.length; index += 1) {
    const token = tokens[index];
    const [flag, inline] = on && token.startsWith('--') && token.includes('=') ? [token.slice(0, token.indexOf('=')), token.slice(token.indexOf('=') + 1)] : [token, undefined];
    const value = inline ?? tokens[index + 1];
    if (inline === undefined) index += 1;
    if (flag === '--arg') {
      const separator = value?.indexOf('=') ?? -1;
      if (!value || separator <= 0) return { unsupported: token };
      args[value.slice(0, separator)] = value.slice(separator + 1);
    } else if (on && flag === '--parent' && value && !value.startsWith('-')) {
      parent = value;
    } else if (on && flag === '--snapshot' && value && !value.startsWith('-')) {
      snapshot = value;
    } else if (on && flag === '--config-root' && value && path.resolve(value) === path.resolve(agentFarmConfigRoot(getAppDirectory()))) {
      continue;
    } else {
      return { unsupported: token };
    }
  }
  const launch: Extract<ChatTabLaunch, { kind: 'profile' }> = { kind: 'profile', profile: tokens[2] };
  if (Object.keys(args).length) launch.args = args;
  if (parent) launch.parent = parent;
  if (snapshot) launch.snapshot = snapshot;
  return { launch };
}

/**
 * The Agent Farm profile a launch command runs (`agent-farm run <profile> ...`, or Pane's own shim
 * with Profiles on), whatever its other flags; undefined for any other command (T-171).
 */
export function agentFarmRunProfile(command: string | undefined): string | undefined {
  const tokens = command?.trim() ? tokenizeShellCommand(command.trim(), process.platform) : undefined;
  if (!tokens || tokens[1] !== 'run' || !tokens[2] || tokens[2].startsWith('-')) return undefined;
  const cli = tokens[0] ?? '';
  const named = cli === 'agent-farm' || (profilesOn() && path.isAbsolute(cli) && isAgentFarmShimPath(cli, path.join(getAppDirectory(), 'bin')));
  return named ? tokens[2] : undefined;
}

const launchRecordSchema = boundary.object({ profile: boundary.optional(boundary.nonEmptyString), harness: boundary.optional(boundary.nonEmptyString) });

/**
 * The profile Agent Farm recorded for a launch (`~/.local/state/agent-farm/launches/<id>.json`): what a
 * terminal resuming that launch runs, whatever its command says now (T-171, plan §3.4). Undefined when
 * there is no readable record.
 */
function agentFarmLaunchProfile(launchId: string | undefined): string | undefined {
  return agentFarmLaunchRecord(launchId)?.profile;
}

/** The agent Agent Farm recorded for a launch, which a resume runs again; undefined when there is no readable record. */
export function agentFarmLaunchHarness(launchId: string | undefined): string | undefined {
  return agentFarmLaunchRecord(launchId)?.harness;
}

function agentFarmLaunchRecord(launchId: string | undefined) {
  if (!launchId || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(launchId)) return undefined;
  try {
    const record: unknown = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.local', 'state', 'agent-farm', 'launches', `${launchId}.json`), 'utf8'));
    return decodeBoundary(record, launchRecordSchema);
  } catch {
    return undefined;
  }
}

/**
 * A terminal launch command a chat tab can run instead: the plain agent (its full-access
 * flags become the chat's full access) or `agent-farm run <profile> [--arg k=v]` (agentFarmRunLaunch).
 * Anything else (wrappers, other flags) keeps its terminal, where it runs unchanged.
 */
export function chatLaunchFromCommand(command: string | undefined, agent: ChatAgent): ChatTabLaunch | undefined {
  const config = agentConfig(agent);
  const tokens = tokenizeShellCommand(command?.trim() || config?.executables[0] || agent, process.platform);
  if (!tokens?.length) return undefined;
  if (config?.chat && config.executables.includes(tokens[0])) {
    const rest = tokens.slice(1);
    if (rest.some(token => !terminalFlagCarriedOver(config, token))) return undefined;
    if (!rest.some(token => config.terminal.fullAccessArgs.includes(token))) return { kind: 'agent' };
    // An agent whose full access is a session mode keeps that mode, as its chat tabs always have.
    const mode = config.chat.fullAccess?.mode;
    return mode ? { kind: 'agent', mode } : { kind: 'agent', fullAccess: true };
  }
  const run = agentFarmRunLaunch(tokens);
  return run && 'launch' in run ? run.launch : undefined;
}

/** A flag of the agent's own terminal launch that a chat runs the same way: its full-access flags and its other default args. */
function terminalFlagCarriedOver(agent: AgentConfig, token: string): boolean {
  return agent.terminal.fullAccessArgs.includes(token) || agent.terminal.args.includes(token);
}

export interface SessionChatInput {
  agent: string;
  launchCommand?: string;
  customResume?: CustomCommandResume | null;
  runtime?: string;
  resume?: string;
  /** The Session continues a conversation promoted from a terminal. */
  promoted?: boolean;
  /** Its lead already runs in a chat tab (Switch to chat), so the terminal conversation lives there now. */
  inChat?: boolean;
}

/**
 * How a Session's orchestrator runs with chat tabs on (D-16, D-185): the chat launch, or why
 * it keeps a terminal, in words the Session's overview can show. Agent Farm's standard resume
 * template doesn't count as custom; a chat reopens through ACP without it.
 */
export function sessionChatLaunch(input: SessionChatInput): { launch: ChatTabLaunch } | { terminalReason: string } {
  const { agent } = input;
  if (!agentConfig(agent)?.chat) return { terminalReason: `Chat tabs don't run ${agentLabel(agent)} yet.` };
  if (input.runtime === 'wsl') return { terminalReason: 'Chat tabs don\'t run in WSL.' };
  const continued = !!input.resume || !!input.promoted;
  if (continued && !input.inChat) return { terminalReason: 'This Session continues a terminal conversation.' };
  if (input.customResume && !isStandardCustomResume(input.customResume)) return { terminalReason: 'Its launch settings use a custom resume command, which only a terminal can run.' };
  const command = input.launchCommand?.trim();
  // The terminal it continues became this chat through Switch to chat, which took the command's --model as the chat's own setting.
  const converted = continued ? chatLaunchForTerminal(command, agent) : undefined;
  const launch = converted ? 'launch' in converted && converted.launch : chatLaunchFromCommand(command, agent);
  return launch ? { launch } : { terminalReason: `A chat can't run its launch command the same way: ${command}.` };
}

/**
 * The chat launch for a terminal agent tab being switched to chat: its own launch when a
 * chat tab can run it, with a `--model` flag carried over as the model setting. Anything a
 * chat tab cannot run faithfully (another flag, a wrapper) comes back as `unsupported`, naming
 * the first such token, so the switch keeps the terminal instead of changing the launch.
 */
export function chatLaunchForTerminal(command: string | undefined, agent: ChatAgent, context: { sessionFolder?: string } = {}): { launch: ChatTabLaunch; settings?: Record<string, string> } | { unsupported: string } {
  if (!command?.trim()) return { launch: { kind: 'agent' } };
  const config = agentConfig(agent);
  const tokens = tokenizeShellCommand(command.trim(), process.platform) ?? [];
  const own = !!config && config.executables.includes(tokens[0] ?? '');
  let model: string | undefined;
  const rest: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (own && token === '--model' && tokens[index + 1]) { model = tokens[index + 1]; index += 1; }
    else if (own && token.startsWith('--model=')) model = token.slice('--model='.length);
    // Pane's own Session folder access for a Session's Pane; the chat gets the same (sessionFolderMeta).
    else if (own && config?.chat?.adapter?.sessionFolderSettingsMeta && token === '--settings' && context.sessionFolder && isSessionFolderSettings(tokens[index + 1] ?? '', context.sessionFolder)) index += 1;
    else rest.push(token);
  }
  const launch = chatLaunchFromCommand(rest.map(quoteToken).join(' '), agent);
  if (!launch) return { unsupported: firstUnsupported(rest, agent) };
  return model ? { launch, settings: { model } } : { launch };
}

/** The first token chatLaunchFromCommand cannot represent, for the switch's refusal. */
function firstUnsupported(tokens: string[], agent: ChatAgent): string {
  const config = agentConfig(agent);
  if (config && config.executables.includes(tokens[0] ?? '')) return tokens.slice(1).find(token => !terminalFlagCarriedOver(config, token)) ?? tokens[0];
  const run = agentFarmRunLaunch(tokens);
  if (run && 'unsupported' in run) return run.unsupported;
  return tokens[0] ?? agent;
}

function quoteToken(token: string): string { return /^[\w@%+=:,./-]+$/.test(token) ? token : `'${token.replace(/'/g, `'\\''`)}'`; }

/**
 * The chat-tab form of the Session folder access Pane gives an agent in a Session's Pane
 * (sessionFolderAccess.ts): the same settings, sent as `_meta` on session/new and
 * session/load to an adapter whose config accepts them. A Session orchestrator works in
 * its own folder, so it gets none; Windows gets none, as in terminals.
 */
/**
 * Adds the deny for the Claude plugin's own `pane` server to the adapter's session settings, for a
 * chat that reaches Pane's tools over HTTP, so it sees one Pane server. `namespace` is the adapter's
 * settings `_meta` namespace, undefined when the chat has no HTTP grant.
 */
function withPaneMcpPluginDenied(meta: JsonObject | undefined, namespace: string | undefined): JsonObject | undefined {
  if (!namespace) return meta;
  const options = decodeOptionalBoundary(meta?.[namespace], boundary.object({ options: boundary.object({ settings: boundary.jsonObject }) }));
  const settings = options?.options.settings ?? {};
  return { ...meta, [namespace]: { options: { settings: { ...settings, ...PANE_MCP_PLUGIN_DENY_SETTINGS } } } };
}

/** On an added account Claude doesn't read the person's own MCP servers; `file` names them, and nothing changes without one. */
function withOwnMcpServers(meta: JsonObject | undefined, namespace: string | undefined, file: string | undefined): JsonObject | undefined {
  const options = decodeOptionalBoundary(meta?.[namespace ?? ''], boundary.object({ options: boundary.jsonObject }))?.options;
  // A strict launch keeps only its own servers, whichever account it runs on.
  if (!namespace || !file || options?.strictMcpConfig === true) return meta;
  return { ...meta, [namespace]: { ...decodeOptionalBoundary(meta?.[namespace], boundary.jsonObject), options: { ...options, extraArgs: { ...decodeOptionalBoundary(options?.extraArgs, boundary.jsonObject), 'mcp-config': file } } } };
}

export function sessionFolderMeta(state: Pick<ChatPanelState, 'agent' | 'cwd' | 'sessionFolder'>, platform: NodeJS.Platform = process.platform): JsonObject | undefined {
  const namespace = agentConfig(state.agent)?.chat?.adapter?.sessionFolderSettingsMeta;
  if (!namespace || platform === 'win32' || !state.sessionFolder || path.resolve(state.sessionFolder) === path.resolve(state.cwd)) return undefined;
  return { [namespace]: { options: { settings: claudeSessionFolderSettings(state.sessionFolder) } } };
}


/**
 * A tab saved with a profile Pane chose (T-63) while Profiles was on (Pane's plain pane/<agent>, or
 * the Session's own Agent Farm profile) starts its agent on its own once Profiles is off, with the
 * access the profile kept, as main starts it (review F-2). Every other launch, a launch command's
 * `agent-farm run` and a Session that started through Agent Farm (D-510) included, is returned as it is.
 */
export function withoutPaneProfile(state: ChatPanelState, on: () => boolean = profilesOn): ChatPanelState {
  if (state.launch.kind !== 'profile' || state.launch.keepsAgentFarm || on()) return state;
  if (plainProfileAgent(state.launch.profile) !== state.agent && state.launch.fromSession !== true) return state;
  return { ...state, launch: state.launch.fullAccess ? { kind: 'agent', fullAccess: true } : { kind: 'agent' } };
}

/** The profile an agent's tab really starts: a chat tab's saved launch, or a terminal's Agent Farm command. */
export function panelProfileRef(panel: ToolPanel | undefined): string | undefined {
  const chat = panel?.type === 'chat' ? decodeChatPanelState(panel.state.customState) : undefined;
  if (chat) return launchProfileRef(chat.agent, withoutPaneProfile(chat).launch);
  // SAFETY: a terminal tab keeps its launch in TerminalPanelState (buildTerminalState).
  const terminal = panel?.type === 'terminal' ? panel.state.customState as TerminalPanelState | undefined : undefined;
  // A terminal resumes the launch it saved, whose profile Agent Farm recorded; its command can have changed since (T-171, plan §3.4).
  return agentFarmLaunchProfile(terminal?.agentSessionId) ?? agentFarmRunProfile(terminal?.initialCommand);
}
