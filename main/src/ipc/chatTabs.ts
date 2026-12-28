import type { IpcMain } from 'electron';
import fs from 'fs/promises';
import path from 'path';
import { isProgrammaticPaneCommand, teammatePaneCaller, type PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import { teammateSecretRefusal } from '../../../shared/types/paneSecrets';
import type { AppServices } from './types';
import type { ChatAgent, ChatPanelState, ChatTabAnswer, ChatTabCreate, ChatTabFile, ChatTabHistoryRead } from '../../../shared/types/chatTab';
import type { AgentChatMessage } from '../../../shared/types/agentChat';
import type { ChatTabManager } from '../services/chatTabs/manager';
import type { CreatePanelRequest, PanelOpener, ToolPanel } from '../../../shared/types/panels';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import { PaneError } from '../../../shared/paneError';
import { getRuntimeConfigManager } from '../core/runtime';
import { ShellDetector } from '../utils/shellDetector';
import { nativeCommand } from '../services/agentChat/hostCommand';
import { panelManager } from '../services/panelManager';
import { configureChatTabs, getChatAgentCatalog, getChatTabManager } from '../services/chatTabs';
import { chatAgentName, getAgentRegistry } from '../services/agentRegistry';
import { chatTabSecrets } from '../services/chatTabs/secrets';
import { AgentFarmProfiles, printedCli } from '../services/chatTabs/agentFarm';
import { bundledAgentFarm, listPaneAgentFarmProfiles, paneAgentFarmProcess } from '../services/agentFarm/bundledAgentFarm';
import { profilesOn } from '../services/agentFarm/profilesFeature';
import { writeSessionProfile } from '../services/sessionWorkspace';
import { worktreePaneFolder } from '../services/worktreePaneFolder';
import { chatTabEnv } from '../services/chatTabs/launch';
import { adapterEntry, adapterFileForPlainNode, checkAgentCli } from '../services/agentChat/adapterSetup';
import { DEFAULT_AGENT_ID, agentConfig, agentLabel, configuredChatAgentIds } from '../../../shared/agents';
import { findExecutableInPath, getShellPath } from '../utils/shellPath';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { switchToChat, terminalConversation, terminalRestored, type SwitchToChatPorts, type TranscriptLookup } from '../services/chatTabs/switchToChat';
import { getDockTerminalPanel } from '../../../shared/utils/terminalDock';
import { previewSessionSwitch, switchSessionToChat, type SessionSwitchPorts } from '../services/chatTabs/switchSession';
import { getAppDirectory } from '../utils/appDirectory';
import { canReadClaudeTranscripts, findClaudeSessionTranscript } from '../services/claudeSessionTranscript';
import type { TerminalPanelState } from '../../../shared/types/panels';
import { paneScratchDirectory } from '../services/paneScratch';
import { availableDirectories, type AvailableDirectories } from '../services/projectDirectories';
import { contains, existingFiles, fileSearch, leavesFolder } from '../services/fileSearch';
import { decodeChatPanelState } from '../services/chatTabs/state';
import { isOrchestrationInternalSessionId } from '../../../shared/types/orchestrationSession';
import { CommandRunner } from '../utils/commandRunner';
import { PathResolver } from '../utils/pathResolver';
import { agentFarmLauncherPath } from '../services/runpaneShim';
import { plainProfileAgent, profileEntryName } from '../../../shared/agentProfiles';

/** Any agent id; the launcher refuses one this host cannot run, with the agents it can. */
const chatReadOptionsSchema = boundary.object({ start: boundary.optional(boundary.boolean) });
const historyOptionsSchema = boundary.object({ withStatus: boundary.optional(boundary.boolean) });

/** `chat-tab:history`'s answer: with `{ withStatus: true }` the messages and whether earlier ones are unavailable yet (T-116 D-19), else the bare list. */
export function historyAnswer(manager: Pick<ChatTabManager, 'history' | 'historyRead'>, panelId: string, before: PaneCommandValue, limit: PaneCommandValue, options?: PaneCommandValue): ChatTabHistoryRead | AgentChatMessage[] {
  const at = decodeBoundary(before, boundary.number);
  const count = decodeBoundary(limit, boundary.number);
  return decodeOptionalBoundary(options ?? undefined, historyOptionsSchema)?.withStatus === true
    ? manager.historyRead(panelId, at, count)
    : manager.history(panelId, at, count);
}
const agentSchema = boundary.refine(boundary.nonEmptyString, id => /^[a-z0-9][a-z0-9._-]*$/i.test(id), 'expected an agent id');
const imageSchema = boundary.object({ mimeType: boundary.string, data: boundary.string });
const sendSchema = boundary.object({ operationId: boundary.nonEmptyString, text: boundary.string, images: boundary.optional(boundary.array(imageSchema)), now: boundary.optional(boundary.boolean) });
const createSchema = boundary.object({
  sessionId: boundary.nonEmptyString,
  agent: boundary.optional(agentSchema),
  launch: boundary.optional(boundary.union(
    boundary.object({ kind: boundary.literal('agent') }),
    boundary.object({ kind: boundary.literal('profile'), profile: boundary.nonEmptyString, args: boundary.optional(boundary.record(boundary.string)), parent: boundary.optional(boundary.nonEmptyString) }),
  )),
  title: boundary.optional(boundary.string),
  initialInput: boundary.optional(boundary.string),
  activate: boundary.optional(boundary.boolean),
});
const answerSchema = boundary.union(
  boundary.object({ action: boundary.literal('accept'), content: boundary.record(boundary.json) }),
  boundary.object({ action: boundary.literal('decline') }),
  boundary.object({ action: boundary.literal('cancel') }),
);
const panelId = (value: PaneCommandValue) => decodeBoundary(value, boundary.nonEmptyString);

/** Agent Farm profiles (package 2's run --print-acp) with Pane's bundled adapters. */
const agentFarmProfiles = new AgentFarmProfiles({
  profilesOn,
  executable: () => findExecutableInPath('agent-farm') ?? undefined,
  bundled: async (args, cwd, env) => {
    if (!bundledAgentFarm()) return undefined;
    // `run` writes its launch bundle to <worktree>/.agent-farm/generated; hide that from git like .pane/ (workspace.yaml beside it is meant to be committed).
    await worktreePaneFolder(cwd, '.agent-farm/generated', candidate => new PaneError('CHAT_PROFILE_FOLDER_LINK', `${candidate} is a symbolic link, so Pane won't let Agent Farm write through it. Nothing was started.`, 'Remove the link, then start the profile again.'));
    // The live Profiles state, so a config.json that can't be read keeps telemetry held off (review F-7).
    // Through the agent-farm shim's launcher, so the child launches Agent Farm prints into the
    // agent's instructions name the shim, which runs in any terminal, not Pane's Electron (T-83 P3).
    const on = profilesOn();
    return paneAgentFarmProcess(getAppDirectory(), args, { env, profiles: on, launcher: on ? agentFarmLauncherPath() : undefined });
  },
  adapter: async agent => {
    const packageName = agentConfig(agent)?.chat?.adapter?.package;
    const entry = packageName ? adapterEntry(packageName) : undefined;
    if (!entry) throw new PaneError('CHAT_ADAPTER_MISSING', 'This Pane build is missing its bundled chat adapter.', 'Reinstall Pane from runpane.com. Terminal agent tabs are not affected.');
    return adapterFileForPlainNode(entry, path.join(getAppDirectory(), 'agent-adapters'));
  },
  checkCli: (agent, context) => checkAgentCli(agent, printedCli(agent, context.env, findExecutableInPath), context),
  // The Session text names the profile by Agent Farm's title and its ref (T-83 P3); a failed read names the ref alone.
  sessionProfile: async (folder, profile, instructions) => {
    const qualified = profile.split(':')[0];
    const entry = plainProfileAgent(qualified) ? undefined : (await listPaneAgentFarmProfiles(getAppDirectory())).profiles.find(candidate => candidate.ref === qualified);
    writeSessionProfile(folder, profile, instructions, entry ? profileEntryName(entry) : undefined);
  },
});

const CHAT_TAB_CHANNELS = ['create', 'switch', 'preview-session-switch', 'switch-session', 'get', 'history', 'send', 'receipt', 'unqueue', 'send-now', 'edit-queued', 'clear', 'stop-task', 'configure', 'cancel', 'permission', 'answer', 'restart', 'conversations', 'resume', 'dismiss-banner', 'files', 'sign-in', 'keys', 'set-key', 'agents', 'profiles', 'registry', 'install-agent', 'remove-agent'] as const;

function chatTabsEnabled(): boolean { return getRuntimeConfigManager().getConfig().chatTabsEnabled === true; }

/** One command surface for Electron, daemon clients, the remote PWA and the phone. */
export function registerChatTabHandlers(ipcMain: IpcMain, services: AppServices, registry: PaneCommandRegistry): void {
  configureChatTabs({
    profiles: agentFarmProfiles,
    context: {
      unsupportedHost: panel => {
        const context = services.sessionManager.getProjectContext(panel.sessionId);
        if (context?.pathResolver.environment === 'wsl' || context?.commandRunner.wslContext) return 'Chat tabs do not run in WSL projects yet.';
        return undefined;
      },
      projectEnv: panel => services.sessionManager.resolveProjectEnv(panel.sessionId, panel.metadata?.teammate ?? null, panel.id),
      scratchDirectory: panel => paneScratchDirectory(panel.sessionId),
    },
  });
  const manager = getChatTabManager();

  registry.register('chat-tab:create', async (value: PaneCommandValue) => {
    const request: ChatTabCreate = decodeBoundary(value, createSchema);
    return createChatTab(services, request);
  });
  registry.register('chat-tab:switch', (id: string) => switchToChat(panelId(id), switchPorts(services, registry)));
  // A whole Session, from its right-click menu, here or from All machines (machines:run).
  registry.register('chat-tab:preview-session-switch', (id: string) => previewSessionSwitch(decodeBoundary(id, boundary.nonEmptyString), sessionSwitchPorts(services, registry)));
  registry.register('chat-tab:switch-session', (id: string, panelIds?: PaneCommandValue) => switchSessionToChat(
    decodeBoundary(id, boundary.nonEmptyString),
    panelIds === undefined || panelIds === null ? undefined : decodeBoundary(panelIds, boundary.array(boundary.nonEmptyString)),
    sessionSwitchPorts(services, registry),
  ));
  // `{ start: false }` reads without starting a stopped agent (the sidebar cursor's peek, T-87).
  registry.register('chat-tab:get', (id: string, limit?: number | null, options?: PaneCommandValue) => manager.view(
    panelId(id),
    limit === undefined || limit === null ? undefined : decodeBoundary(limit, boundary.number),
    decodeOptionalBoundary(options ?? undefined, chatReadOptionsSchema)?.start !== false,
  ));
  // `{ withStatus: true }` (T-116 D-19): `{ messages, unavailable }`, saying when earlier messages exist but
  // can't be read until the chat runs. Without it, the bare list, as older desktops expect.
  registry.register('chat-tab:history', (id: string, before: number, limit: number, options?: PaneCommandValue) => historyAnswer(manager, panelId(id), before, limit, options));
  function inputPanel(id: string): string {
    const panel = panelId(id);
    if (isProgrammaticPaneCommand() && manager.isRunning(panel) && manager.view(panel, 0, false).permissions.length) {
      throw new PaneError('ERR_PANEL_PERMISSION_REQUIRED', 'This prompt requires human approval.', 'Ask the person to answer in Approvals or the chat tab.');
    }
    return panel;
  }

  registry.register('chat-tab:send', (id: string, request: PaneCommandValue) => manager.send(inputPanel(id), decodeBoundary(request, sendSchema)));
  registry.register('chat-tab:receipt', (id: string, operationId: string) => manager.receipt(panelId(id), decodeBoundary(operationId, boundary.nonEmptyString)) ?? null);
  registry.register('chat-tab:unqueue', (id: string, operationId: string) => { manager.unqueue(panelId(id), decodeBoundary(operationId, boundary.nonEmptyString)); return undefined; });
  registry.register('chat-tab:send-now', (id: string, operationId: string) => { manager.sendNow(inputPanel(id), decodeBoundary(operationId, boundary.nonEmptyString)); return undefined; });
  registry.register('chat-tab:edit-queued', (id: string, operationId: string, text: string) => { manager.editQueued(panelId(id), decodeBoundary(operationId, boundary.nonEmptyString), decodeBoundary(text, boundary.string)); return undefined; });
  registry.register('chat-tab:clear', async (id: string) => { await manager.clear(panelId(id)); });
  registry.register('chat-tab:stop-task', async (id: string, taskId: string) => { await manager.stopTask(panelId(id), decodeBoundary(taskId, boundary.nonEmptyString)); });
  registry.register('chat-tab:configure', async (id: string, configId: string, chosen: string) => { await manager.configure(inputPanel(id), decodeBoundary(configId, boundary.nonEmptyString), decodeBoundary(chosen, boundary.string)); });
  registry.register('chat-tab:cancel', async (id: string) => { await manager.cancel(inputPanel(id)); });
  registry.register('chat-tab:permission', (id: string, requestId: string, optionId: string) => {
    if (isProgrammaticPaneCommand()) throw new PaneError('ERR_PANEL_PERMISSION_REQUIRED', 'This prompt requires human approval.', 'Ask the person to answer in Approvals or the chat tab.');
    manager.answerPermission(panelId(id), decodeBoundary(requestId, boundary.nonEmptyString), decodeBoundary(optionId, boundary.string));
    return undefined;
  });
  registry.register('chat-tab:answer', (id: string, questionId: string, answer: PaneCommandValue) => {
    const decoded: ChatTabAnswer = decodeBoundary(answer, answerSchema);
    manager.answerQuestion(panelId(id), decodeBoundary(questionId, boundary.nonEmptyString), decoded);
    return undefined;
  });
  registry.register('chat-tab:restart', async (id: string) => { await manager.restart(panelId(id)); });
  registry.register('chat-tab:conversations', (id: string) => manager.conversations(panelId(id)));
  registry.register('chat-tab:edit-message', (id: string, generation: number, messageId: string, text: string) => manager.editMessage(
    panelId(id), decodeBoundary(generation, boundary.number), decodeBoundary(messageId, boundary.nonEmptyString), decodeBoundary(text, boundary.string),
  ));
  registry.register('chat-tab:resume', async (id: string, sessionId: string) => { await manager.resume(panelId(id), decodeBoundary(sessionId, boundary.nonEmptyString)); });
  registry.register('chat-tab:dismiss-banner', (id: string) => { manager.dismissBanner(panelId(id)); return undefined; });
  registry.register('chat-tab:files', (id: string, query: string) => chatTabFiles(services, panelId(id), decodeBoundary(query, boundary.string)));
  registry.register('chat-tab:sign-in', async (id: string) => {
    // Sign-in sets the owner's own agent account on this machine.
    const teammate = teammatePaneCaller();
    if (teammate) throw teammateSecretRefusal(teammate, 'sign a chat tab in');
    const panel = panelManager.getPanel(panelId(id));
    const state = manager.view(panelId(id), 0, false);
    if (!panel) throw new PaneError('CHAT_PANEL_MISSING', 'This chat tab no longer exists.', 'Open another chat tab.');
    // Sign-in always happens in the agent's own flow on this machine; Pane never sees the login.
    // A wrapped launch runs exactly this command, without the agent-session flags Pane adds to terminals.
    const command = signInCommand(state.agent, manager.terminalSignIn(panelId(id)));
    const terminal = await panelManager.createPanel({ sessionId: panel.sessionId, type: 'terminal', title: `Sign in to ${chatAgentName(state.agent)}`, initialState: { initialCommand: command, launchCommand: command, launchMode: 'wrapped', preserveLaunchCommand: true }, announceActivation: true });
    return { panelId: terminal.id };
  });
  registry.register('chat-tab:keys', () => chatTabSecrets.status());
  registry.register('chat-tab:agents', () => getChatAgentCatalog().entries());
  // The Agent Farm profiles a Session can start with on this machine (T-63); another machine reads it over machines:run.
  // Empty while Profiles is off (Settings › Advanced), when no Session starts with a profile.
  registry.register('chat-tab:profiles', async () => profilesOn()
    ? listPaneAgentFarmProfiles(getAppDirectory(), { ...process.env, PATH: getShellPath() })
    : { profiles: [], error: 'Profiles is off on this computer. Turn it on in Settings > Advanced > Experimental.' });
  // Settings > Agents: the ACP Registry's agents (D-15). Installing runs third-party code on this machine, so only its owner can.
  registry.register('chat-tab:registry', (refresh?: PaneCommandValue) => getAgentRegistry().list(decodeBoundary(refresh ?? false, boundary.boolean)));
  registry.register('chat-tab:install-agent', async (id: string, options?: PaneCommandValue) => {
    const teammate = teammatePaneCaller();
    if (teammate) throw teammateSecretRefusal(teammate, 'install an agent');
    const { allowUnverified } = decodeBoundary(options ?? {}, boundary.object({ allowUnverified: boundary.optional(boundary.boolean) }));
    await getAgentRegistry().install(decodeBoundary(id, agentSchema), { allowUnverified: allowUnverified === true });
    return getAgentRegistry().list();
  });
  registry.register('chat-tab:remove-agent', (id: string) => {
    const teammate = teammatePaneCaller();
    if (teammate) throw teammateSecretRefusal(teammate, 'remove an agent');
    const agent = decodeBoundary(id, agentSchema);
    // Removing deletes the files a running agent loads (review S-9).
    const running = manager.inUse(agent);
    if (running) throw new PaneError('AGENT_REGISTRY_IN_USE', `${chatAgentName(agent)} is running or starting in ${running === 1 ? 'a chat tab' : `${running} chat tabs`}, so it was not removed.`, 'Close its chat tabs, then remove it.');
    getAgentRegistry().remove(agent);
    return getAgentRegistry().list();
  });
  registry.register('chat-tab:set-key', (agent: string, key: PaneCommandValue) => {
    const teammate = teammatePaneCaller();
    if (teammate) throw teammateSecretRefusal(teammate, 'change a chat tab key');
    const decoded = decodeBoundary(key, boundary.nullable(boundary.string));
    // Removing a key always works; saving one needs chat tabs on, like opening a tab.
    if (decoded !== null && !chatTabsEnabled()) throw new PaneError('CHAT_TABS_DISABLED', 'Chat tabs are turned off on this machine, so the key was not saved.', 'Turn on Chat tabs in Settings > AI & Agents, then save the key.');
    const chosen = decodeBoundary(agent, agentSchema);
    if (!agentConfig(chosen)?.chat?.apiKeyEnv?.length) throw new PaneError('CHAT_KEY_UNSUPPORTED', `${agentLabel(chosen)} takes no API key in Pane, so nothing was saved.`, 'Sign in with the agent\'s own login: press Sign in on its chat tab.');
    chatTabSecrets.set(chosen, decoded);
    return chatTabSecrets.status();
  });
  for (const operation of CHAT_TAB_CHANNELS) registry.bindChannel(ipcMain, `chat-tab:${operation}`);
}

/**
 * The terminal command that signs an agent in: its advertised terminal sign-in (ACP terminal
 * auth method) when it runs as its own CLI, otherwise its config's `signIn` arguments. The
 * command is typed into the person's own shell, so only plain words are used.
 */
function signInCommand(agent: ChatAgent, advertised: { args: string[] } | undefined): string {
  const config = agentConfig(agent);
  const plain = (words: readonly string[]) => words.every(word => /^[\w@%+=:,./-]+$/.test(word));
  if (!config) {
    // A registry agent signs in through the terminal sign-in it advertised, run with its installed
    // command, quoted for the shell the terminal opens (paths may hold spaces or backslashes).
    const installed = getAgentRegistry().installedRecord(agent);
    if (installed && advertised) {
      const shell = ShellDetector.getDefaultShell(getRuntimeConfigManager().getPreferredShell?.()).path;
      return nativeCommand(installed.command, advertised.args, shell);
    }
  }
  if (!config?.chat) throw new PaneError('CHAT_SIGN_IN_UNKNOWN', `Pane does not know how to sign ${agentLabel(agent)} in.`, 'Sign in with the agent\'s own instructions in a terminal tab, then press Retry.');
  const args = advertised && plain(advertised.args) ? advertised.args : config.signIn;
  return [config.executables[0], ...args].join(' ');
}

const CHAT_FILES_LIMIT = 80;
/** How long an opening @ menu waits for the Pane's changes before listing without them. */
const CHANGED_FILES_WAIT_MS = 1_000;

/** Runs git with its file-watcher hook off. */
class QuietGitRunner extends CommandRunner {
  override execFile(...[file, args, cwd, options]: Parameters<CommandRunner['execFile']>): ReturnType<CommandRunner['execFile']> {
    return super.execFile(file, file === 'git' ? ['-c', 'core.fsmonitor=false', ...args] : args, cwd, options);
  }
}

/**
 * The host chooses the tab's folder and its project's extra roots. A query cannot select another root.
 * An extra result uses its absolute path so identical relative names stay distinct in the menu and prompt.
 */
async function chatTabFiles(services: AppServices, id: string, query: string): Promise<ChatTabFile[]> {
  const panel = panelManager.getPanel(id);
  const state = panel?.type === 'chat' ? decodeChatPanelState(panel.state.customState) : undefined;
  if (!panel || !state) throw new PaneError('CHAT_PANEL_MISSING', 'This chat tab no longer exists, so no files were listed.', 'Open another chat tab.');
  const session = services.sessionManager.getSession(panel.sessionId);
  const worktree = session?.worktreePath;
  if (!session || !worktree || leavesFolder(query)) return [];
  const context = services.sessionManager.getProjectContext(panel.sessionId);
  const walk = isOrchestrationInternalSessionId(panel.sessionId);
  // Only a Session's own Pane has no project.
  if (!context && !walk) return [];
  const pathResolver = context?.pathResolver ?? new PathResolver({ path: worktree });
  const roots = await Promise.all([worktree, state.cwd].map(folder => fs.realpath(pathResolver.toFileSystem(folder)))).catch(() => undefined);
  if (!roots || !contains(roots[0], roots[1])) return [];
  const commandRunner = new QuietGitRunner(context?.project ?? { path: worktree });
  const current = fileSearch.search({ storedPath: state.cwd, pathResolver, commandRunner, walk }, query, CHAT_FILES_LIMIT);
  const found = context?.project.extra_directories?.length
    ? withExtraFiles(current, availableDirectories(services.databaseService, context.project, state.cwd, state.sessionFolder), query, pathResolver, commandRunner)
    : current;
  if (query.trim() || walk || !context) return found;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const changes = services.gitDiffManager.getDiffManifest(worktree, { kind: 'session' }, commandRunner, {
    comparisonBase: () => services.worktreeManager.getSessionComparisonBranch(session, context),
  }).then(manifest => manifest.files.flatMap(file => file.kind === 'deleted' ? [] : [file.path]), () => []);
  const late = new Promise<string[]>(resolve => { timer = setTimeout(() => resolve([]), CHANGED_FILES_WAIT_MS); });
  const [files, changed] = await Promise.all([found, Promise.race([changes, late]).finally(() => clearTimeout(timer))]);
  // The Pane's changes are under its worktree; the tab may run in a folder inside it.
  const under = path.relative(roots[0], roots[1]).split(path.sep).filter(Boolean).join('/');
  const mine = changed.flatMap(file => !under ? [file] : file.startsWith(`${under}/`) ? [file.slice(under.length + 1)] : []);
  const first = (await existingFiles(roots[1], mine.sort((a, b) => a.localeCompare(b)), CHAT_FILES_LIMIT)).map(file => ({ ...file, changed: true as const }));
  const shown = new Set(first.map(file => file.path));
  return [...first, ...files.filter(file => !shown.has(file.path))].slice(0, CHAT_FILES_LIMIT);
}

async function withExtraFiles(
  current: Promise<ChatTabFile[]>, directories: Promise<AvailableDirectories>, query: string,
  pathResolver: PathResolver, commandRunner: QuietGitRunner,
): Promise<ChatTabFile[]> {
  const [local, { folders }] = await Promise.all([current, directories]);
  const others = await Promise.all(folders.map(async folder => {
    const files = await fileSearch.search({ storedPath: folder.path, pathResolver, commandRunner }, query, CHAT_FILES_LIMIT).catch(() => []);
    const prefix = folder.path.split(path.sep).join('/');
    return files.map(file => ({ ...file, path: prefix + '/' + file.path }));
  }));
  const lists = [local, ...others];
  // Give every root a turn even when the first has more than a menu full of matches.
  const results: ChatTabFile[] = [];
  for (let i = 0; i < CHAT_FILES_LIMIT; i++) {
    for (const list of lists) {
      if (list[i]) results.push(list[i]);
      if (results.length === CHAT_FILES_LIMIT) return results;
    }
  }
  return results;
}

/** `openedBy` is set only by runpane (`--source`), never from a renderer's request. */
export async function createChatTab(services: AppServices, request: ChatTabCreate, openedBy?: PanelOpener): Promise<{ panelId: string }> {
  if (!chatTabsEnabled()) throw new PaneError('CHAT_TABS_DISABLED', 'Chat tabs are turned off on this machine. No tab was created.', 'Turn on Chat tabs in Settings > AI & Agents, or open a terminal agent tab.');
  const session = services.sessionManager.getSession(request.sessionId);
  if (!session?.worktreePath) throw new PaneError('CHAT_PANE_MISSING', 'That Pane was not found, so no chat tab was created.', 'Open the Pane first, then add the tab.');
  if (session.archived) throw new PaneError('CHAT_PANE_ARCHIVED', `"${session.name}" is archived, so no chat tab was created.`, 'Restore it from the archive icon at the bottom of the sidebar, then add the tab.');
  const launch = request.launch ?? { kind: 'agent' as const };
  // A launch link's parent token is an Agent Farm 0.3 rule, run only by Pane's bundled copy (T-83 P3, D-474).
  if (launch.kind === 'profile' && launch.parent && !profilesOn()) {
    throw new PaneError('CHAT_PROFILE_PARENT_OFF', `Profiles is off on this computer, so Pane can't start ${launch.profile} as a linked agent of ${launch.parent}. No tab was created.`, 'Turn on Profiles in Settings > Advanced > Experimental, or leave out --parent.');
  }
  // A profile names its own harness; Agent Farm says which when the caller did not.
  let agent = request.agent;
  if (!agent && launch.kind === 'profile') {
    const probe: ChatPanelState = { agent: DEFAULT_AGENT_ID, launch, cwd: session.worktreePath, status: 'starting' };
    const placeholder: ToolPanel = { id: 'new', sessionId: request.sessionId, type: 'chat', title: '', state: { isActive: false }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
    agent = (await agentFarmProfiles.print(launch.profile, launch.args ?? {}, DEFAULT_AGENT_ID, session.worktreePath, chatTabEnv(placeholder, probe), launch.parent, launch.snapshot)).harness;
  }
  if (!agent) throw new PaneError('CHAT_AGENT_REQUIRED', 'No agent was named for the chat tab, so none was created.', `Choose an agent (${configuredChatAgentIds().join(', ')}), or name an Agent Farm profile.`);
  // Refused here, before a tab exists, naming the agents this host can open as chats.
  if (launch.kind === 'agent' && !agentConfig(agent)?.chat && !getAgentRegistry().installedRecord(agent)) {
    const runnable = [...configuredChatAgentIds(), ...getAgentRegistry().installed().map(record => record.id)];
    throw new PaneError('CHAT_AGENT_UNKNOWN', `This computer cannot open "${agent}" as a chat tab. No tab was created.`, `Pick one of the agents it can run: ${runnable.join(', ')}.`);
  }
  // A profile runs through Pane's bundled adapter for the agent it names (review F-7).
  if (launch.kind === 'profile' && request.agent && !agentConfig(request.agent)?.chat?.adapter) {
    throw new PaneError('CHAT_PROFILE_UNSUPPORTED', `Agent Farm profiles run through Pane's bundled adapters, and ${agentLabel(request.agent)} has none. No tab was created.`, 'Leave out --agent so the profile picks its own agent, or open a plain chat tab.');
  }
  // Full access that is the agent's permission mode and a chosen mode are the same setting.
  const fullAccessMode = launch.kind === 'agent' && launch.fullAccess ? agentConfig(agent)?.chat?.fullAccess?.mode : undefined;
  if (fullAccessMode && request.initialChoices?.mode) {
    throw new PaneError('CHAT_FULL_ACCESS_MODE_CONFLICT', `${chatAgentName(agent)}'s full access is its permission mode "${fullAccessMode}", so it cannot also start in mode "${request.initialChoices.mode}". No tab was created.`, 'Pass --full-access or --mode, not both.');
  }
  const state: ChatPanelState = { agent, launch, cwd: session.worktreePath, status: 'starting' };
  if (request.initialInput) state.initialInput = request.initialInput;
  if (request.initialChoices && Object.keys(request.initialChoices).length) state.initialChoices = request.initialChoices;
  const title = request.title ?? (launch.kind === 'profile' ? launch.profile.split('/').pop() ?? chatAgentName(agent) : chatAgentName(agent));
  const create: CreatePanelRequest = { sessionId: request.sessionId, type: 'chat', title, initialState: { customState: state }, activate: request.activate, announceActivation: request.activate !== false };
  if (openedBy) create.metadata = { openedBy };
  const panel = await panelManager.createPanel(create);
  void getChatTabManager().ensure(panel.id).catch(error => console.warn(`[ChatTabs] ${panel.id} did not start: ${error instanceof Error ? error.message : String(error)}`));
  return { panelId: panel.id };
}

/** A chat that has not reopened by now is treated as failed, so the terminal comes back. */
const REOPEN_LIMIT_MS = 3 * 60_000;
const resumeResultSchema = boundary.object({ readiness: boundary.optional(boundary.object({ ok: boundary.boolean, blocked: boundary.optional(boundary.object({ message: boundary.string })), reason: boundary.optional(boundary.object({ code: boundary.string, message: boundary.string })), state: boundary.optional(boundary.object({ running: boundary.boolean })) })) });
const deleteResultSchema = boundary.object({ success: boundary.boolean, error: boundary.optional(boundary.string) });

/**
 * A Session's terminal tabs, as its membership has them: every tab of its own Pane, then for each
 * Pane in it that is not archived, every tab when the whole Pane is linked, or only its linked tabs.
 */
function sessionSwitchPorts(services: AppServices, registry: PaneCommandRegistry): SessionSwitchPorts {
  return {
    ...switchPorts(services, registry),
    sessionTerminals: sessionId => {
      const membership = services.orchestrationSessionManager?.workspaceMembership(sessionId);
      if (!membership) return undefined;
      const panes: Array<[string, readonly string[]]> = [...membership.ownPaneIds].map(paneId => [paneId, []]);
      for (const [paneId, panelIds] of membership.panes) if (!membership.ownPaneIds.has(paneId)) panes.push([paneId, panelIds]);
      return panes.flatMap(([paneId, linked]) => {
        const paneName = membership.ownPaneIds.has(paneId) ? 'Session' : services.sessionManager.getSession(paneId)?.name ?? paneId;
        const terminals = panelManager.getPanelsBySessionAndType(paneId, 'terminal');
        // The Pane's terminal dock is a plain shell below the tabs, not a tab: leave it out.
        const dock = getDockTerminalPanel(terminals);
        return terminals.filter(panel => panel !== dock && (linked.length === 0 || linked.includes(panel.id)))
          .sort((a, b) => (a.metadata.position ?? 0) - (b.metadata.position ?? 0))
          .map(panel => ({ panel, paneName }));
      });
    },
  };
}

/** Whether a Claude conversation has a transcript Pane can see; two sharing an ID is not a conversation Pane can be sure of. */
const transcriptLookup: TranscriptLookup = id => {
  if (!canReadClaudeTranscripts()) return 'unknown';
  try { return findClaudeSessionTranscript(id) ? 'found' : 'missing'; }
  catch (error) {
    console.warn(`[ChatTabs] Could not tell whether conversation ${id} has messages: ${error instanceof Error ? error.message : String(error)}`);
    return 'ambiguous';
  }
};

/** Switch to chat over the real terminal, chat tab and Session owners. */
export function switchPorts(services: AppServices, registry: PaneCommandRegistry): SwitchToChatPorts {
  const manager = getChatTabManager();
  const releasePermanent = async (id: string) => {
    const panel = panelManager.getPanel(id);
    if (panel?.metadata.permanent) await panelManager.updatePanel(id, { metadata: { ...panel.metadata, permanent: false } });
  };
  return {
    chatTabsEnabled,
    panel: id => panelManager.getPanel(id),
    paneDirectory: paneId => services.sessionManager.getSession(paneId)?.worktreePath,
    terminal: {
      busy: id => terminalPanelManager.isAgentMidTurn(id),
      conversation: async id => {
        // SAFETY: Switch to chat only asks this of terminal panels, which persist TerminalPanelState.
        const state = (panelManager.getPanel(id)?.state.customState ?? {}) as TerminalPanelState;
        return terminalConversation(state, terminalPanelManager.currentLaunchId(id), transcriptLookup);
      },
      stop: id => terminalPanelManager.stopForPromotion(id),
      restart: async id => {
        const { readiness } = decodeBoundary(await registry.invoke('runpane:panels:resume', [{ panelId: id, waitReady: true }]), resumeResultSchema);
        if (!terminalRestored(readiness)) throw new Error(readiness?.reason?.message ?? 'its agent did not start again');
      },
      close: async id => {
        await releasePermanent(id);
        const result = decodeBoundary(await registry.invoke('panels:delete', [id]), deleteResultSchema);
        if (!result.success) throw new Error(result.error ?? 'unknown error');
      },
    },
    chat: {
      create: async (replaces, state) => (await panelManager.createPanel({ sessionId: replaces.sessionId, type: 'chat', title: replaces.title, initialState: { customState: state }, metadata: { position: replaces.metadata.position, replacesPanelId: replaces.id, teammate: replaces.metadata.teammate }, activate: false, announceActivation: false })).id,
      start: id => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new PaneError('CHAT_SWITCH_TIMEOUT', 'The agent did not reopen the conversation within 3 minutes.', 'Keep working in the terminal, then try again.')), REOPEN_LIMIT_MS); });
        return Promise.race([manager.ensure(id), limit]).finally(() => clearTimeout(timer));
      },
      banner: id => manager.view(id, 0, false).banner,
      close: id => manager.close(id, () => panelManager.deletePanel(id)),
      activate: async id => {
        const panel = panelManager.getPanel(id);
        if (panel) await panelManager.setActivePanel(panel.sessionId, id);
      },
    },
    adoptSessionPanel: (from, to) => services.orchestrationSessionManager?.adoptAgentPanel(from, to) ?? Promise.resolve({ owner: 'chat' }),
    sessionLaunchCommand: id => services.orchestrationSessionManager?.agentLaunchCommand(id),
  };
}
