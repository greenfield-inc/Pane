import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import type { PaneCommandRegistry, PaneCommandValue } from '../daemon/commandRegistry';
import { paneCommandCaller } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import type { NotifyService } from '../services/notify/notifyService';
import { AutopilotManager, type AutopilotSessionInfo } from '../services/autopilot/autopilotManager';
import { connectAutopilotEvents } from '../services/autopilot/autopilotEvents';
import { panelManager } from '../services/panelManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { getChatTabManager } from '../services/chatTabs';
import { chatLaunchFromCommand } from '../services/chatTabs/launch';
import { decodeChatPanelState } from '../services/chatTabs/state';
import { getAppDirectory } from '../utils/appDirectory';
import { inlinePageAssets } from '../services/pageAssets/inline';
import { readServed } from '../services/pageAssets/safeRead';
import { approvalScopes, type ScopeLookup } from '../services/pageAssets/scopes';
import { createFilePreviews, type FilePreviews } from '../services/filePreviews/filePreviews';
import { registerMediaRoute } from '../services/mediaPreview';
import { streamMediaFile } from '../services/mediaStream';
import { mediaFileKind } from '../../../shared/utils/mediaFile';
import { DOCUMENT_BYTES_LIMIT, isPdfFile, looksBinary } from '../../../shared/utils/documentFile';
import { getPaneEventSink } from '../core/runtime';
import { parseRewriteQuestion } from './notify';
import { listTailnetMachines } from './workspaceAccess';
import type { TailnetMachineList } from '../../../shared/types/workspaceAccess';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { PaneError } from '../../../shared/paneError';
import type { PaneDaemonCaller } from '../../../shared/types/daemon';
import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import type { AutopilotDocument, AutopilotSnapshot, AutopilotStackPushRequest } from '../../../shared/types/autopilot';
import { SESSION_FILE_PREVIEW_CHANNEL, type SessionFilePreview, type SessionFilePreviewOptions } from '../../../shared/types/sessionFiles';
import { NOTIFY_PAGE_LIMIT_BYTES, type NotifyItem } from '../../../shared/types/notify';
import { DEFAULT_AGENT_ID, agentTerminalCommand } from '../../../shared/agents';
import { activeTodoService } from '../services/todos/todosFeature';

const stackCommandSchema = boundary.union(
  boundary.object({ type: boundary.literal('step'), direction: boundary.union(boundary.literal(1), boundary.literal(-1)) }),
  boundary.object({ type: boundary.literal('show'), id: boundary.nonEmptyString }),
  boundary.object({ type: boundary.literal('dismiss'), id: boundary.nonEmptyString }),
);
const pushSchema = boundary.object({
  item: boundary.optional(boundary.string),
  file: boundary.optional(boundary.string),
  url: boundary.optional(boundary.string),
  session: boundary.optional(boundary.string),
  title: boundary.optional(boundary.string),
  note: boundary.optional(boundary.string),
  next: boundary.optional(boundary.boolean),
  tabs: boundary.optional(boundary.array(boundary.object({
    label: boundary.optional(boundary.string),
    path: boundary.optional(boundary.string),
    url: boundary.optional(boundary.string),
  }))),
});
const remoteCommandTypeSchema = boundary.object({ type: boundary.string });
const answerSchema = boundary.union(
  boundary.object({ choice: boundary.nonEmptyString, note: boundary.optional(boundary.string) }),
  boundary.object({ approved: boundary.boolean, note: boundary.optional(boundary.string) }),
  boundary.object({ text: boundary.nonEmptyString }),
);
const answerRequestSchema = boundary.object({ id: boundary.nonEmptyString, answer: answerSchema, because: boundary.nonEmptyString });
const closeRequestSchema = boundary.object({ id: boundary.nonEmptyString, reason: boundary.nonEmptyString });
const rewriteIdSchema = boundary.object({ id: boundary.nonEmptyString });
/**
 * The phone asks for an HTML page inline: it can't load the computer's file URL. With `bytes` it asks for a
 * file's own bytes too, to save or hand to another app.
 */
// `approval`: the approval whose link is being opened. Its own scope (its Pane's worktree, its Session's folder) is the only one that widens what the page loads.
const readDocOptionsSchema = boundary.object({ inline: boundary.optional(boundary.boolean), bytes: boundary.optional(boundary.boolean), approval: boundary.optional(boundary.nonEmptyString) });
const previewOptionsSchema = boundary.object({ approval: boundary.optional(boundary.nonEmptyString), dark: boundary.optional(boundary.boolean) });

const TEXT_LIMIT_BYTES = 2 * 1024 * 1024;
const MIB = 1024 * 1024;

type AutopilotServices = Pick<AppServices, 'configManager' | 'sessionManager' | 'orchestrationSessionManager' | 'skillCacheManager' | 'workspaceJournal' | 'todoService'>;

/**
 * Autopilot's channels: `autopilot:*` for Pane's UI (the person), `runpane:autopilot:*` for the
 * CLI and MCP, plus a guard on every command that refuses what stays the person's: permission
 * prompts and raw keys into other tabs (D-149).
 */
export function registerAutopilotHandlers(services: AutopilotServices, commandRegistry: PaneCommandRegistry, notify: NotifyService): AutopilotManager {
  let sessionsList: AutopilotSessionInfo[] = [];
  const sessionListeners = new Set<() => void>();
  const refreshSessions = async () => {
    const manager = services.orchestrationSessionManager;
    if (!manager) return;
    try {
      const { sessions } = await manager.list();
      sessionsList = sessions.map(session => ({ id: session.id, name: session.name, archived: session.archived, paneId: session.internalSessionId }));
      for (const listener of sessionListeners) listener();
    } catch { /* The Sessions list reports its own failure; the walk keeps the last list. */ }
  };
  services.orchestrationSessionManager?.on('changed', () => void refreshSessions());
  void refreshSessions();

  const chatTabs = () => getChatTabManager();
  const manager = new AutopilotManager({
    root: path.join(getAppDirectory(), 'autopilot'),
    config: {
      autopilotEnabled: () => services.configManager.getConfig().autopilotEnabled === true,
      chatTabsEnabled: () => services.configManager.getConfig().chatTabsEnabled === true,
      setAutopilotEnabled: async (enabled) => { await services.configManager.updateConfig({ autopilotEnabled: enabled }); },
    },
    owner: {
      exists: (paneId) => !!services.sessionManager.getSession(paneId),
      create: (paneId, title, folder) => {
        // Hidden and detached, like a Session's owner Pane, but with no Session record (D-69).
        const pane = services.sessionManager.createSessionWithId(paneId, title, folder, '', 'autopilot', 'ignore', undefined, false, undefined, 'none', undefined, undefined, false, { detached: true, hidden: true });
        services.sessionManager.updateSession(pane.id, { status: 'stopped' });
      },
    },
    chat: {
      exists: (panelId) => panelManager.getPanel(panelId)?.type === 'chat',
      create: async (panelId, ownerPaneId, title, state) => {
        await panelManager.createPanel({ id: panelId, sessionId: ownerPaneId, type: 'chat', title, initialState: { customState: state }, metadata: { permanent: true } });
      },
      ensure: (panelId) => chatTabs().ensure(panelId),
      // A /clear swaps the agent for a fresh conversation; Autopilot must not read that as its agent stopping.
      isRunning: (panelId) => chatTabs().isRunning(panelId) || chatTabs().isClearing(panelId),
      send: (panelId, text) => { chatTabs().send(panelId, { operationId: `autopilot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text }); },
      stop: (panelId, message, next) => chatTabs().stop(panelId, { message, next }),
      resume: async (panelId) => {
        const saved = decodeChatPanelState(panelManager.getPanel(panelId)?.state.customState);
        // A queued message would be delivered as soon as the agent starts: a turn before Start (D-57).
        if (!saved?.acpSessionId || chatTabs().view(panelId, 0, false).queue.length > 0) return false;
        await chatTabs().ensure(panelId);
        return true;
      },
      isBusy: (panelId) => { const state = chatTabs().agentState(panelId); return state === 'working' || state === 'blocked'; },
      unqueueWhere: (panelId, match) => {
        const queued = chatTabs().view(panelId, 0, false).queue.filter(prompt => match(prompt.text));
        for (const prompt of queued) chatTabs().unqueue(panelId, prompt.operationId);
        return queued.length;
      },
      // Chat tabs report status on the same stream as terminal agent tabs.
      subscribe: (listener) => {
        const onStatus = (event: PanelAgentStatusEvent) => listener(event.panelId);
        terminalPanelManager.on('agent-status', onStatus);
        return () => { terminalPanelManager.off('agent-status', onStatus); };
      },
    },
    notify: {
      items: () => notify.queue.snapshot().items,
      notReadYet: (id) => notify.queue.notReadYet(id),
      subscribe: (listener) => { notify.queue.on('change', listener); return () => notify.queue.off('change', listener); },
      // Pane's own question to the person (Sentinel stopped on a restart): filed under Autopilot, pushed like any other.
      ask: (question, signal) => notify.queue.ask({ question, source: { name: 'Autopilot', agent: 'Pane', autopilot: true } }, signal),
    },
    sessions: {
      list: () => sessionsList,
      subscribe: (listener) => { sessionListeners.add(listener); return () => sessionListeners.delete(listener); },
    },
    launch: () => chatLaunchFromCommand(agentTerminalCommand(DEFAULT_AGENT_ID), DEFAULT_AGENT_ID) ?? { kind: 'agent' },
    skillPath: path.join(services.skillCacheManager?.paneChatSkillsRoot ?? path.join(getAppDirectory(), 'skills', 'pane-chat', 'skills'), 'pane-autopilot', 'SKILL.md'),
  });
  manager.on('changed', (snapshot: AutopilotSnapshot) => getPaneEventSink().send('autopilot:changed', snapshot));
  // While it's on, Autopilot reads the replies no asker or relaying orchestrator can (D-258).
  notify.setAutopilotReader(() => {
    if (services.configManager.getConfig().autopilotEnabled !== true) return undefined;
    const { state, panelId } = manager.snapshot();
    return state !== 'stopped' && panelId ? { panelId } : undefined;
  });
  // The snapshot carries both switches: Start and Settings follow Chat tabs turning on or off.
  let switches = '';
  services.configManager.on('config-updated', (config: { chatTabsEnabled?: boolean; autopilotEnabled?: boolean }) => {
    const next = `${config.chatTabsEnabled === true}:${config.autopilotEnabled === true}`;
    if (next === switches) return;
    switches = next;
    getPaneEventSink().send('autopilot:changed', manager.snapshot());
  });
  void manager.initialize().catch(error => console.warn('[Autopilot] Could not prepare the current run:', error));

  commandRegistry.addGuard((channel, args, caller) => refusePersonOnly(manager, notify, channel, args, caller));
  // Autopilot's watch kinds (item.*, session.*, orchestrator.turn_ended), journalled for `--kinds` watches only.
  if (services.workspaceJournal) connectAutopilotEvents({
    journal: services.workspaceJournal,
    notify: {
      waiting: () => notify.queue.waitingItems(),
      items: () => notify.queue.snapshot().items,
      subscribe: (listener) => { notify.queue.on('change', listener); return () => notify.queue.off('change', listener); },
    },
    sessions: services.orchestrationSessionManager && {
      list: async () => (await services.orchestrationSessionManager?.list())?.sessions.map(session => ({ id: session.id, name: session.name, archived: session.archived, paneId: session.internalSessionId })) ?? [],
      subscribe: (listener) => { services.orchestrationSessionManager?.on('changed', listener); return () => { services.orchestrationSessionManager?.off('changed', listener); }; },
    },
  });

  // Pane's own UI: the person.
  commandRegistry.register('autopilot:snapshot', () => manager.snapshot());
  commandRegistry.register('autopilot:set-enabled', (enabled: PaneCommandValue) => manager.setEnabled(decodeBoundary(enabled, boundary.boolean)));
  commandRegistry.register('autopilot:start', () => manager.start());
  commandRegistry.register('autopilot:pause', () => manager.pause());
  commandRegistry.register('autopilot:go-on', () => manager.goOn());
  commandRegistry.register('autopilot:sentinel', (on: PaneCommandValue) => manager.setSentinel(decodeBoundary(on, boundary.boolean)));
  commandRegistry.register('autopilot:new-run', () => manager.newRun());
  // Settings › Autopilot › Your instructions (D-196): the person's own file, under Pane's rules.
  commandRegistry.register('autopilot:instructions', () => manager.instructions());
  commandRegistry.register('autopilot:set-instructions', (text: PaneCommandValue) => manager.setInstructions(decodeBoundary(text, boundary.string)));
  // The desktop view or the phone screen opened: with Sentinel on, the person may be back (J29).
  commandRegistry.register('autopilot:opened', () => { manager.opened(); return manager.snapshot(); });
  commandRegistry.register('autopilot:stack', (command: PaneCommandValue) => manager.moveStack(decodeBoundary(command, stackCommandSchema)));
  commandRegistry.register('autopilot:push', (request: PaneCommandValue) => manager.pushToStack(decodeBoundary(request, pushSchema)));
  registerReadDoc(commandRegistry, {
    manager,
    queue: notify.queue,
    attachedFiles: () => activeTodoService(services)?.attachedFiles() ?? [],
    // The folders an approval's linked page may load files from (D-1): its Pane's worktree and its Session's folder.
    scopes: { paneWorktree: (paneId) => services.sessionManager.getSession(paneId)?.worktreePath },
  });
  const docLinks = () => [...itemLinkPaths(notify.queue), ...(activeTodoService(services)?.attachedFiles() ?? [])];
  // A linked audio or video file plays, and a PDF shows, from here (readDocument's `media` and `pdf` url).
  registerMediaRoute(DOCUMENT_MEDIA_HOST, (request, url) => streamDocumentMedia(manager, request, url, docLinks));

  // runpane and the pane MCP.
  commandRegistry.register('runpane:autopilot:status', () => ({ ok: true, ...manager.snapshot() }));
  commandRegistry.register('runpane:autopilot:waiting', async () => {
    requireOn(manager);
    const { offline, cantSee } = await machinesOutOfSight(notify, () => listTailnetMachines(services.configManager));
    return { ok: true, items: manager.waiting(), offline, cantSee };
  });
  // Autopilot's actions (D-149 to D-152): applied by the machine that holds the item, and recorded there "by Autopilot".
  // The check only refuses: anyone else asking would be recorded as Autopilot.
  const requireAutopilot = (what: string) => {
    requireOn(manager);
    const caller = paneCommandCaller();
    if (manager.isAutopilotCaller(caller)) return;
    throw new PaneError('AUTOPILOT_ONLY', `Only Autopilot can ${what}: the item would record "by Autopilot". Nothing was changed.`, 'Answer through runpane notify, or ask Autopilot to do it.');
  };
  commandRegistry.register('runpane:autopilot:answer', async (request: PaneCommandValue) => {
    requireAutopilot('answer for the person');
    const { id, answer, because } = decodeBoundary(request, answerRequestSchema);
    return { ok: true, ...await notify.agentAct({ type: 'agent-answer', id, answer, because }) };
  });
  commandRegistry.register('runpane:autopilot:close', async (request: PaneCommandValue) => {
    requireAutopilot('close an item for the person');
    const { id, reason } = decodeBoundary(request, closeRequestSchema);
    return { ok: true, ...await notify.agentAct({ type: 'agent-close', id, reason }) };
  });
  commandRegistry.register('runpane:autopilot:rewrite', async (request: PaneCommandValue) => {
    requireAutopilot('rewrite an item for the person');
    const { id } = decodeBoundary(request, rewriteIdSchema);
    const { id: _id, ...question } = decodeBoundary(request, boundary.jsonObject);
    return { ok: true, ...await notify.agentAct({ type: 'agent-rewrite', id, question: parseRewriteQuestion(question) }) };
  });
  commandRegistry.register('runpane:autopilot:stack', () => {
    requireOn(manager);
    const { stack } = manager.snapshot();
    return { ok: true, ...stack };
  });
  commandRegistry.register('runpane:autopilot:stack-push', (request: PaneCommandValue) => {
    const decoded: AutopilotStackPushRequest = decodeBoundary(request, pushSchema);
    const { snapshot, entry } = manager.push(decoded, paneCommandCaller());
    return { ok: true, entry, shown: snapshot.stack.shownId === entry.id, position: snapshot.stack.entries.findIndex(candidate => candidate.id === entry.id) + 1, total: snapshot.stack.entries.length };
  });

  return manager;
}

function requireOn(manager: AutopilotManager): void {
  if (manager.snapshot().enabled) return;
  throw new PaneError('AUTOPILOT_OFF', 'Autopilot is off. Nothing was read or changed.', 'Turn it on in Settings › Advanced › Experimental › Autopilot.');
}

/**
 * What Autopilot can't see: saved machines it can't reach, and the person's Tailscale machines not
 * saved here (one-way connections, D-165). Tailscale's list is optional: without it, only saved machines show.
 */
async function machinesOutOfSight(notify: Pick<NotifyService, 'queue'>, tailnet: () => Promise<TailnetMachineList>): Promise<{ offline: string[]; cantSee: string[] }> {
  const offline = notify.queue.savedMachines().filter(machine => !machine.online).map(machine => machine.machine);
  const list = await tailnet().catch((error: Error): TailnetMachineList => ({ ok: false, reason: error.message, fix: '' }));
  const cantSee = list.ok ? list.machines.filter(machine => machine.mine && !machine.profileId && machine.state !== 'offline').map(machine => machine.name) : [];
  return { offline, cantSee };
}

/**
 * D-149, enforced in the control plane: Autopilot may answer and close through its own commands,
 * which record it. Every other route by which an answer reaches an agent is refused, since it
 * would read as the person's. The person's own UI sends no caller and is never refused.
 */
export function refusePersonOnly(manager: Pick<AutopilotManager, 'isAutopilotCaller' | 'refuseAnswerFrom'>, notify: Pick<NotifyService, 'queue'>, channel: string, args: readonly PaneCommandValue[], caller: PaneDaemonCaller | undefined): void {
  if (!manager.isAutopilotCaller(caller)) return;
  switch (channel) {
    case 'notify:remote-command': {
      const type = decodeBoundary(args[0] ?? {}, remoteCommandTypeSchema).type;
      // Autopilot's own commands carry its name and the machine that holds the item checks them; these would read as the person's.
      // Hiding, skipping or snoozing a card takes it from the person, which is just as much theirs.
      if (type === 'dismiss' || type === 'skip' || type === 'remind') manager.refuseAnswerFrom(caller, 'an approval or question (hiding or putting off its card)');
      // Anything else but its own agent-* commands and opening a link would read as the person's:
      // an answer, an Undo, a close or reopen, an Override, or the fix of how a reply was taken.
      if (!type.startsWith('agent-') && type !== 'open-link') manager.refuseAnswerFrom(caller, 'an approval or question as if it were the person');
      return;
    }
    case 'permission:respond':
      manager.refuseAnswerFrom(caller, 'a permission prompt');
      return;
    case 'chat-tab:permission':
    case 'chat-tab:answer':
      // Its own tab's questions are the person's to answer in its chat; another tab's are never Autopilot's.
      if (args[0] !== caller?.panelId) manager.refuseAnswerFrom(caller, channel === 'chat-tab:permission' ? 'a chat tab\'s permission prompt' : 'a chat tab\'s question');
      return;
    case 'runpane:panels:input':
    case 'terminal:input':
    case 'terminal:paste-file':
    case 'terminal:paste-image':
    case 'panels:send-input':
    case 'panels:send-terminal-input':
    case 'sessions:input':
    case 'sessions:send-terminal-input':
      // Raw keys are how a terminal prompt gets answered; Autopilot has no other use for them.
      manager.refuseAnswerFrom(caller, 'a terminal prompt (raw input)');
      return;
    case 'runpane:panels:submit':
    case 'runpane:panels:submit-composer': {
      const target = decodeBoundary(args[0] ?? {}, boundary.object({ panelId: boundary.optional(boundary.string) })).panelId;
      const prompt = target ? notify.queue.waitingItems().find(item => item.agentPrompt && item.source.panelId === target) : undefined;
      if (prompt) manager.refuseAnswerFrom(caller, `the permission prompt "${prompt.title}" by typing into its tab`);
      return;
    }
    default:
  }
}

/** What the linked-file read needs: the stack, the approvals here, the to-dos' attachments, and where each Pane's worktree is. */
interface ReadDocDeps {
  manager: Pick<AutopilotManager, 'snapshot'>;
  queue: Pick<NotifyService['queue'], 'keptItems'>;
  attachedFiles(): string[];
  scopes: ScopeLookup;
  previews?: FilePreviews;
}

/**
 * What a screen may read of a linked file: how to read it, or the answer that refuses it. An approval's link names
 * its approval: the file must be one that approval links, and only that approval's scope (its Pane's worktree,
 * its Session's folder) widens what the page loads. Everything else (a to-do's attachment, a stack
 * document, a caller that names no approval) gets the page's own folder only.
 */
function linkedFile(deps: ReadDocDeps, target: string, approval: string | undefined): { refused: AutopilotDocument } | { allowed: Pick<ReadDocumentOptions, 'links' | 'scopes'> } {
  if (approval) {
    const item = deps.queue.keptItems().find(candidate => candidate.id === approval && (candidate.machineId ?? 'local') === 'local');
    const link = item && linkedPaths(item).find(candidate => candidate.path === target);
    if (link?.machine) return { refused: onAnotherMachine(target, link.machine) };
    if (!item || !link) return { refused: { kind: 'missing', path: target, message: 'This file is not linked from that approval.' } };
    return { allowed: { links: () => [target], scopes: () => approvalScopes(item, deps.scopes) } };
  }
  const links = [...itemLinkPaths(deps.queue), ...deps.attachedFiles()];
  if (!documentIsKnown(deps.manager, target, () => links)) {
    const far = localItemFiles(deps.queue).find(link => link.path === target && link.machine)?.machine;
    return { refused: far ? onAnotherMachine(target, far) : notKnown(target) };
  }
  return { allowed: { links: () => links } };
}

/**
 * `autopilot:read-doc`: a linked file, read for a screen. `autopilot:doc-preview`: a small picture of one, made
 * from that same read, so it shows nothing `autopilot:read-doc` wouldn't serve.
 */
export function registerReadDoc(commandRegistry: PaneCommandRegistry, deps: ReadDocDeps): void {
  commandRegistry.register('autopilot:read-doc', async (file: PaneCommandValue, options?: PaneCommandValue) => {
    const target = decodeBoundary(file, boundary.nonEmptyString);
    const { inline, bytes, approval } = decodeBoundary(options ?? {}, readDocOptionsSchema);
    const found = linkedFile(deps, target, approval);
    if ('refused' in found) return found.refused;
    return readDocument(deps.manager, target, { inline: inline === true, bytes: bytes === true, ...found.allowed });
  });
  const previews = deps.previews ?? createFilePreviews();
  commandRegistry.register(SESSION_FILE_PREVIEW_CHANNEL, async (file: PaneCommandValue, options?: PaneCommandValue): Promise<SessionFilePreview> => {
    const target = decodeBoundary(file, boundary.nonEmptyString);
    const { approval, dark }: SessionFilePreviewOptions = decodeBoundary(options ?? {}, previewOptionsSchema);
    const found = linkedFile(deps, target, approval);
    if ('refused' in found) return { kind: 'none' };
    return previews(target, () => readDocument(deps.manager, target, { inline: true, ...found.allowed }), dark === true);
  });
}

function notKnown(file: string): AutopilotDocument {
  return { kind: 'missing', path: file, message: 'This file is not on Autopilot\'s stack.' };
}

/** A worker on another machine linked it: the same path here, if there is one, is another file. */
function onAnotherMachine(file: string, machine: string): AutopilotDocument {
  return { kind: 'missing', path: file, message: `${path.basename(file)} is on ${machine}. Open it in Pane there.` };
}

function localItemFiles(queue: Pick<NotifyService['queue'], 'keptItems'>) {
  return queue.keptItems()
    .filter(item => (item.machineId ?? 'local') === 'local')
    .flatMap(linkedPaths);
}

/** The files an approval links: its links' paths and its options' pictures. */
function linkedPaths(item: NotifyItem): { path: string; machine?: string }[] {
  const choices = [...item.choices ?? [], ...(item.questions ?? []).flatMap(question => question.choices)];
  return [
    ...(item.links ?? []).flatMap(link => ('path' in link ? [link] : [])),
    ...choices.flatMap(choice => (choice.image ? [{ path: choice.image }] : [])),
  ];
}

/** Files linked from this machine's approvals for as long as the store keeps them: their cards and the Session's file list open them, here and from other machines. Not a file that is on another machine. */
export function itemLinkPaths(queue: Pick<NotifyService['queue'], 'keptItems'>): string[] {
  return localItemFiles(queue).flatMap(link => link.machine ? [] : [link.path]);
}

const IMAGE_LIMIT_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = new Map([['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'], ['webp', 'image/webp'], ['svg', 'image/svg+xml']]);

/** Only documents something put on the stack, the run's own docs, or a kept approval's links open here. */
function documentIsKnown(manager: Pick<AutopilotManager, 'snapshot'>, file: string, links: (() => string[]) | undefined): boolean {
  const { stack, run } = manager.snapshot();
  return stack.entries.some(entry => entry.tabs.some(tab => tab.kind === 'file' && tab.path === file))
    || (!!run && !path.relative(run.folder, file).startsWith('..'))
    || (links?.() ?? []).includes(file);
}

/** The `pane-media://doc/<path>` route: this computer's desktop plays a linked audio or video file, or shows a PDF, from it. */
const DOCUMENT_MEDIA_HOST = 'doc';

function documentMediaUrl(file: string): string {
  return `pane-media://${DOCUMENT_MEDIA_HOST}/${encodeURIComponent(file)}`;
}

/**
 * Streams an audio or video file or a PDF `readDocument` would open, with byte ranges so the player can seek.
 * The route checks the same list `autopilot:read-doc` does, so it reaches no file the viewer couldn't already read.
 */
export async function streamDocumentMedia(manager: Pick<AutopilotManager, 'snapshot'>, request: Request, url: URL, links?: () => string[]): Promise<Response> {
  let file: string;
  try { file = decodeURIComponent(url.pathname.slice(1)); } catch { return new Response(null, { status: 400 }); }
  if (!(mediaFileKind(file) || isPdfFile(file)) || !documentIsKnown(manager, file, links)) return new Response(null, { status: 403 });
  return streamMediaFile(file, request);
}

export interface ReadDocumentOptions {
  /** The asker can't read this computer's disk or streams (the phone, another machine): what it shows comes in the answer. */
  inline?: boolean;
  /** With `inline`: send the bytes of a file that only gets a card, so the asker can save it or hand it to another app. */
  bytes?: boolean;
  links?: () => string[];
  /** The folders, besides the page's own, a page sent inline may load images, stylesheets and fonts from (T-181). */
  scopes?: (file: string) => string[];
}

/** The file's bytes in base64, or undefined when it holds more than a screen elsewhere is sent (or is gone). Read through safeRead, as every served file is. */
async function documentBytes(file: string): Promise<string | undefined> {
  const read = await readServed(file, DOCUMENT_BYTES_LIMIT);
  return 'bytes' in read ? read.bytes.toString('base64') : undefined;
}

/** True when the file's first 8 KiB aren't text. */
function startsBinary(file: string, size: number): boolean {
  const fd = fs.openSync(file, 'r');
  try {
    const sample = Buffer.alloc(Math.min(size, 8192));
    const read = fs.readSync(fd, sample, 0, sample.length, 0);
    return looksBinary(sample.subarray(0, read), size > read);
  } finally {
    fs.closeSync(fd);
  }
}

export async function readDocument(manager: Pick<AutopilotManager, 'snapshot'>, file: string, options: ReadDocumentOptions = {}): Promise<AutopilotDocument> {
  if (!documentIsKnown(manager, file, options.links)) return notKnown(file);
  const gone = { kind: 'missing' as const, path: file, message: `There is no file at ${file} any more.` };
  const stat = await fs.promises.stat(file).catch(() => undefined);
  if (!stat) return gone;
  if (!stat.isFile()) return { kind: 'missing', path: file, message: `${file} is not a file.` };
  // Audio and video are never read as text (their bytes showed as garbage): this desktop streams them, and
  // another screen, which can't reach the stream, is told what the file is.
  const mediaKind = mediaFileKind(file);
  if (mediaKind) return options.inline ? { kind: 'media', path: file, mediaKind, size: stat.size } : { kind: 'media', path: file, mediaKind, size: stat.size, url: documentMediaUrl(file) };
  // Read through the page-asset reader: a regular file, bound to the file that was checked, never past its limit.
  // The message names the limit: another machine's viewer reads "larger than <n> MiB" as too large, not gone.
  const served = async (limit: number): Promise<{ bytes: Buffer } | AutopilotDocument> => {
    const read = await readServed(file, limit);
    if (!('refused' in read)) return read;
    if (read.refused === 'too-large') return { kind: 'missing', path: file, message: `${path.basename(file)} is larger than ${limit / MIB} MiB; open it in Pane instead.` };
    if (read.refused === 'not-file') return { kind: 'missing', path: file, message: `${file} is not a file.` };
    return gone;
  };
  const image = IMAGE_TYPES.get(path.extname(file).slice(1).toLowerCase());
  if (image) {
    // An image (a to-do's pasted screenshot, say) comes back as a data URL, which any screen can show.
    // An SVG too: screens show it through <img>, which runs none of its scripts.
    const read = await served(IMAGE_LIMIT_BYTES);
    if (!('bytes' in read)) return read;
    return { kind: 'image', path: file, dataUrl: `data:${image};base64,${read.bytes.toString('base64')}` };
  }
  // A PDF is never read as text either (its bytes showed as garbage): this desktop streams it to its viewer, and
  // another screen gets the bytes to draw it from, up to 8 MiB.
  if (isPdfFile(file)) {
    if (!options.inline) return { kind: 'pdf', path: file, size: stat.size, url: documentMediaUrl(file) };
    const data = await documentBytes(file);
    return data === undefined ? { kind: 'pdf', path: file, size: stat.size } : { kind: 'pdf', path: file, size: stat.size, data };
  }
  const html = /\.html?$/i.test(file);
  // Nor is any other file that isn't text (an archive, a Word document): it gets a card, with its bytes only when asked.
  let binary: boolean;
  try { binary = !html && startsBinary(file, stat.size); } catch { return gone; }
  if (binary) {
    const data = options.inline && options.bytes ? await documentBytes(file) : undefined;
    return data === undefined ? { kind: 'file', path: file, size: stat.size } : { kind: 'file', path: file, size: stat.size, data };
  }
  // This computer's own viewer opens the page itself: only that it is a file is checked here.
  if (html && !options.inline) return { kind: 'html', url: pathToFileURL(file).toString(), path: file };
  // A page inlines its screenshots, so it may run to several MiB; another machine still reads it whole (T-76).
  const read = await served(html ? NOTIFY_PAGE_LIMIT_BYTES : TEXT_LIMIT_BYTES);
  if (!('bytes' in read)) return read;
  const text = read.bytes.toString('utf8');
  // Another screen shows the page as text, so its images, stylesheets and fonts go inline (T-181).
  if (html) return { kind: 'html', url: pathToFileURL(file).toString(), path: file, html: (await inlinePageAssets(text, file, { scopes: options.scopes?.(file) ?? [] })).html };
  return { kind: 'text', text, path: file };
}
