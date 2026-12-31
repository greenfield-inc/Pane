import { SESSION_INSTRUCTION_MODES } from '../../../shared/types/sessionProfile';
import { customCommandResumeSchema } from '../../../shared/types/customCommandResume';
import { listWSLDistributions } from '../utils/wslUtils';
import { terminalPanelManager } from '../services/terminalPanelManager';
import type { IpcMain } from 'electron';
import { isRemotePaneCommand, readOnlyPaneCaller, teammatePaneCaller, type PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import type {
  OrchestrationAssociationInput,
  OrchestrationSessionArchiveResult,
  OrchestrationSessionOpenResult,
  OrchestrationSessionListOptions,
  OrchestrationSessionSelector,
  OrchestrationSessionView,
} from '../../../shared/types/orchestrationSession';
import type { Session } from '../types/session';
import { getChatTabManager } from '../services/chatTabs';
import { withStartingModels } from '../services/chatTabs/startingModels';
import { accountChoicesSchema } from '../../../shared/types/agentAccounts';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import { previewLoopSchedule } from '../services/loops/loopSchedule';
import { PaneError, paneErrorText } from '../../../shared/paneError';
import { SESSION_SNAPSHOTS_CHANNEL, type SessionSnapshotsRequest } from '../../../shared/types/sessionSnapshot';
import { SESSION_FILES_CHANNEL, type SessionFilesResult } from '../../../shared/types/sessionFiles';
import { thisMachineName } from '../services/approvals/approvalStore';
import { listSessionFiles } from '../services/sessionFiles';
import { readSessionStatusFile } from '../services/sessionStatusFile';
import { sessionWorkspacePath } from '../services/sessionWorkspace';
import { activeTodoService } from '../services/todos/todosFeature';
import { itemLinkPaths } from './linkedFiles';
import { paneFileOpener, previewOrchestrationSessionArchive, refuseProfileChangeUnlessOwner, updateOrchestrationSession } from './runpane';
import { clientShowsChatTab, panelsForClient, storedPanelLayout } from './panels';
import {
  decodeOrchestrationSessionPayload,
  orchestrationExpectedRevisionSchema,
  orchestrationLinksSchema,
  orchestrationReportSchema,
  orchestrationTextArraySchema,
  orchestrationTextSchema,
  orchestrationAgentProfileSchema,
} from '../services/orchestrationSessionPayload';
import { configuredAgentSchema } from '../../../shared/agents';
import { PROFILE_REF_PATTERN } from '../../../shared/types/agentFarmProfiles';

const profileRefSchema = boundary.refine(boundary.nonEmptyString, value => PROFILE_REF_PATTERN.test(value), 'expected an Agent Farm profile such as greenfield/orchestrator');
const profileSwitchSchema = boundary.object({
  ref: profileRefSchema,
  agent: boundary.optional(configuredAgentSchema),
  expect: boundary.object({ agent: configuredAgentSchema, ref: boundary.optional(profileRefSchema), effect: boundary.enumeration('kept', 'new-conversation') }),
});
const profileReloadSchema = boundary.object({
  expect: boundary.object({ agent: configuredAgentSchema, ref: boundary.optional(profileRefSchema) }),
});

const openOptionsSchema = boundary.object({ select: boundary.optional(boundary.boolean), resume: boundary.optional(boundary.boolean) });
/** Newest chat messages an open or peek returns, as the desktop's chat viewer reads them. */
const OPEN_CHAT_LIMIT = 200;

const selectorSchema = boundary.object({
  sessionId: boundary.optional(boundary.nonEmptyString),
  name: boundary.optional(boundary.nonEmptyString),
});
const createSchema = boundary.object({
  runtime: boundary.optional(boundary.enumeration('windows', 'wsl')),
  wslDistribution: boundary.optional(boundary.nonEmptyString),
  name: boundary.nonEmptyString,
  nameFromFirstMessage: boundary.optional(boundary.boolean),
  isPinned: boundary.optional(boundary.boolean),
  groupId: boundary.optional(boundary.nonEmptyString),
  accounts: boundary.optional(accountChoicesSchema),
  agent: boundary.optional(configuredAgentSchema),
  launchCommand: boundary.optional(orchestrationTextSchema),
  customResume: boundary.optional(boundary.nullable(customCommandResumeSchema)),
  agentProfile: orchestrationAgentProfileSchema,
  model: boundary.optional(boundary.nonEmptyString),
  effort: boundary.optional(boundary.nonEmptyString),
  openingPrompt: boundary.optional(orchestrationTextSchema),
  profile: boundary.optional(orchestrationTextSchema),
  instructionMode: boundary.optional(boundary.enumeration(...SESSION_INSTRUCTION_MODES)),
  goal: boundary.optional(orchestrationTextSchema),
  context: boundary.optional(orchestrationTextSchema),
  decisions: boundary.optional(orchestrationTextArraySchema),
  blockers: boundary.optional(orchestrationTextArraySchema),
  nextAction: boundary.optional(orchestrationTextSchema),
  evidence: boundary.optional(orchestrationLinksSchema),
  outputs: boundary.optional(orchestrationLinksSchema),
});
const updateSchema = boundary.object({
  name: boundary.optional(orchestrationTextSchema),
  archived: boundary.optional(boundary.boolean),
  isPinned: boundary.optional(boundary.boolean),
  accounts: boundary.optional(accountChoicesSchema),
  agent: boundary.optional(configuredAgentSchema),
  launchCommand: boundary.optional(orchestrationTextSchema),
  customResume: boundary.optional(boundary.nullable(customCommandResumeSchema)),
  profile: boundary.optional(orchestrationTextSchema),
  instructionMode: boundary.optional(boundary.enumeration(...SESSION_INSTRUCTION_MODES)),
  goal: boundary.optional(orchestrationTextSchema),
  context: boundary.optional(orchestrationTextSchema),
  decisions: boundary.optional(orchestrationTextArraySchema),
  blockers: boundary.optional(orchestrationTextArraySchema),
  nextAction: boundary.optional(orchestrationTextSchema),
  evidence: boundary.optional(orchestrationLinksSchema),
  outputs: boundary.optional(orchestrationLinksSchema),
  report: boundary.optional(boundary.nullable(orchestrationReportSchema)),
  expectedRevision: boundary.optional(orchestrationExpectedRevisionSchema),
  source: boundary.optional(boundary.enumeration('user', 'agent')),
});
const archiveSelectionSchema = boundary.object({
  archivePaneIds: boundary.array(boundary.nonEmptyString),
  forcePaneIds: boundary.array(boundary.nonEmptyString),
});
const agentSchema = boundary.object({
  ...selectorSchemaFields(),
  agent: configuredAgentSchema,
});
const associationSchema = boundary.object({
  ...selectorSchemaFields(),
  paneId: boundary.nonEmptyString,
  panelIds: boundary.optional(boundary.array(boundary.nonEmptyString)),
});
const snoozeSchema = boundary.object({ until: boundary.number, message: boundary.optional(boundary.string) });
const saveTriggerSchema = boundary.object({
  id: boundary.optional(boundary.nonEmptyString),
  name: boundary.optional(boundary.string),
  prompt: boundary.string,
  cron: boundary.optional(boundary.string),
  at: boundary.optional(boundary.string),
  compact: boundary.boolean,
  compactMessage: boundary.optional(boundary.string),
  limit: boundary.optional(boundary.nullable(boundary.number)),
  until: boundary.optional(boundary.nullable(boundary.string)),
  enabled: boundary.boolean,
});
const triggerIdSchema = boundary.object({ id: boundary.nonEmptyString });
const reorderSchema = boundary.object({
  sessionIds: boundary.array(boundary.nonEmptyString),
});
const detachTargetSchema = boundary.union(boundary.nonEmptyString, boundary.object({
  paneId: boundary.nonEmptyString,
  machineId: boundary.nonEmptyString,
  attachedAt: boundary.nonEmptyString,
}));
const detachSchema = boundary.object({
  ...selectorSchemaFields(),
  paneId: boundary.optional(boundary.nonEmptyString),
});

/**
 * Whether `orchestration-sessions:open` starts the Session's agent. `resume: false` (the cursor
 * settled by itself, or a tile showing a quiet landing): a paused chat stays paused, whatever its
 * view's status says; Enter or a click resumes it (#1781 review F-2). Anything else starts it.
 */
export function openStartsAgent(resume: boolean | undefined, panelType: string, chatPaused: () => boolean): boolean {
  return resume !== false || panelType !== 'chat' || !chatPaused();
}

export function registerOrchestrationSessionHandlers(
  ipcMain: IpcMain,
  services: AppServices,
  commandRegistry: PaneCommandRegistry,
): void {
  const manager = services.orchestrationSessionManager;
  // Where a new Session can run here, and what Create New (T-63) needs to know before it sends a
  // first message: whether a terminal agent can take it on its launch line (PowerShell and cmd can't)
  // and whether chat tabs, which can, are on.
  commandRegistry.register('orchestration-sessions:runtimes', async () => invokeSafely(async () => ({
    distributions: process.platform === 'win32' ? await listWSLDistributions().catch(() => []) : [],
    promptAtLaunch: terminalPanelManager.launchShellIsPosix(),
    chatTabs: services.configManager.getConfig().chatTabsEnabled === true,
    // Its presence says Session create takes a model and effort (a phone ships before this computer's Pane).
    // Listed with chat tabs off too: a terminal Session takes a model.
    chatChoices: await withStartingModels(getChatTabManager().agentChoices()),
    accountChoice: true,
  })));
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:runtimes');
  const requireManager = () => {
    if (!manager) throw new Error('Sessions manager is not initialized');
    return manager;
  };

  commandRegistry.register('orchestration-sessions:promote', async (value: PaneCommandValue) => {
    return invokeSafely(() => {
      const input = decodeBoundary(value, boundary.object({ panelId: boundary.nonEmptyString, name: boundary.nonEmptyString }));
      return requireManager().create({ name: input.name }, input.panelId);
    });
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:promote');


  commandRegistry.register('orchestration-sessions:list', async (options?: PaneCommandValue) => {
    return invokeSafely(() => requireManager().list(decodeListOptions(options)));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:list');

  commandRegistry.register('orchestration-sessions:select', async (value: PaneCommandValue, options?: PaneCommandValue) => {
    return invokeSafely(() => requireManager().select(decodeSelector(value), decodeListOptions(options)));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:select');

  // Phone apps released before chat tabs crash on a tab kind they do not know (D-100, D-203):
  // their new Sessions start in a terminal, and a Session whose orchestrator is a chat tells them to update.
  commandRegistry.register('orchestration-sessions:create', async (value: PaneCommandValue, options?: PaneCommandValue) => {
    return invokeSafely(() => requireManager().create(
      decodeOrchestrationSessionPayload(value, createSchema, 'create'),
      undefined,
      {
        terminal: agent => !clientShowsChatTab(options, agent),
        backgroundSnapshot: true,
        select: decodeOptionalBoundary(options, openOptionsSchema)?.select !== false,
      },
    ));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:create');

  commandRegistry.register('orchestration-sessions:get', async (value: PaneCommandValue, options?: PaneCommandValue) => {
    return invokeSafely(async () => {
      const view = await requireManager().getView(decodeSelector(value));
      if (view.panel.type === 'chat' && !clientShowsChatTab(options, view.agent)) {
        throw new PaneError('CHAT_TAB_CLIENT_OUTDATED', 'This Session runs as a chat, which this version of Pane on your phone can\'t open.', 'Update Pane on your phone, then open the Session again.');
      }
      return view;
    });
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:get');

  /**
   * One call per Session shown (T-87), for the desktop's sidebar cursor. Each returns
   * the view, the tabs, the stored layout and the chat, which a client read one after
   * another before. `peek` only reads: it never creates a tab, saves anything or starts
   * an agent. `open` is `get` plus the same, starting the chat's agent as `chat-tab:get`
   * does, and saving the selection when `select` is set.
   */
  const openResult = (
    view: OrchestrationSessionView<Session> | null,
    options: PaneCommandValue | undefined,
    start: boolean,
  ): OrchestrationSessionOpenResult<Session> => {
    if (!view) return { view: null, panels: [], layout: null };
    if (view.panel.type === 'chat' && !clientShowsChatTab(options, view.agent)) {
      throw new PaneError('CHAT_TAB_CLIENT_OUTDATED', 'This Session runs as a chat, which this version of Pane on your phone can\'t open.', 'Update Pane on your phone, then open the Session again.');
    }
    const internalId = view.internalSession.id;
    const result: OrchestrationSessionOpenResult<Session> = {
      view,
      panels: panelsForClient(internalId, options),
      layout: storedPanelLayout(internalId),
    };
    if (view.panel.type === 'chat') result.chat = getChatTabManager().view(view.panel.id, OPEN_CHAT_LIMIT, start);
    return result;
  };

  commandRegistry.register('orchestration-sessions:peek', async (value: PaneCommandValue, options?: PaneCommandValue) => {
    return invokeSafely(async () => openResult(await requireManager().peekView(decodeSelector(value)), options, false));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:peek');

  commandRegistry.register('orchestration-sessions:open', async (value: PaneCommandValue, options?: PaneCommandValue, openOptions?: PaneCommandValue) => {
    return invokeSafely(async () => {
      const selector = decodeSelector(value);
      const { select, resume } = decodeBoundary(openOptions ?? {}, openOptionsSchema);
      const view = await requireManager().getView(selector, select);
      const start = openStartsAgent(resume, view.panel.type, () => getChatTabManager().isPaused(view.panel.id));
      const result = openResult(view, options, start);
      // What main decided, for a client that settled by itself and keeps the chat quiet until it knows (#1777 review F-5).
      if (result.chat) result.chatStarted = start;
      // The list as it is now, after anything that changed while the view was read.
      if (select === true) result.list = await requireManager().list({ summary: true });
      return result;
    });
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:open');

  commandRegistry.register('orchestration-sessions:update', async (value: PaneCommandValue, update?: PaneCommandValue) => {
    return invokeSafely(async () => {
      const input = decodeOrchestrationSessionPayload(update, updateSchema, 'update');
      return (await updateOrchestrationSession(services, commandRegistry, decodeSelector(value), input)).session;
    });
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:update');

  // Snooze (docs/SESSIONS.md): the desktop and phone read the typed time and send the instant.
  commandRegistry.register('orchestration-sessions:snooze', async (value: PaneCommandValue, request?: PaneCommandValue) => {
    return invokeSafely(async () => {
      const { until, message } = decodeBoundary(request, snoozeSchema);
      return requireManager().snooze(decodeSelector(value), { until, message, source: 'user' });
    });
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:snooze');

  commandRegistry.register('orchestration-sessions:wake', async (value: PaneCommandValue) => {
    return invokeSafely(async () => (await requireManager().wake(decodeSelector(value), 'person')) ?? requireManager().get(decodeSelector(value)));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:wake');

  commandRegistry.register('orchestration-sessions:save-trigger', async (value: PaneCommandValue, request?: PaneCommandValue) => {
    return invokeSafely(async () => (await requireManager().saveTrigger(decodeSelector(value), decodeBoundary(request, saveTriggerSchema), 'user')).session);
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:save-trigger');

  // A repeating trigger's next runs, the time zone they are in, and that this Pane's triggers can stop, for the trigger dialog.
  commandRegistry.register('orchestration-sessions:preview-schedule', async (cron: PaneCommandValue) =>
    invokeSafely(async () => ({ ...previewLoopSchedule(decodeBoundary(cron, boundary.string), Date.now()), zone: Intl.DateTimeFormat().resolvedOptions().timeZone, stops: true })));
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:preview-schedule');

  commandRegistry.register('orchestration-sessions:delete-trigger', async (value: PaneCommandValue, request?: PaneCommandValue) => {
    return invokeSafely(async () => requireManager().deleteTrigger(decodeSelector(value), decodeBoundary(request, triggerIdSchema).id, 'user'));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:delete-trigger');

  commandRegistry.register('orchestration-sessions:run-trigger', async (value: PaneCommandValue, request?: PaneCommandValue) => {
    return invokeSafely(async () => requireManager().runTrigger(decodeSelector(value), decodeBoundary(request, triggerIdSchema).id));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:run-trigger');

  commandRegistry.register('orchestration-sessions:see-trigger', async (value: PaneCommandValue, request?: PaneCommandValue) => {
    return invokeSafely(async () => requireManager().seeTrigger(decodeSelector(value), decodeBoundary(request, triggerIdSchema).id));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:see-trigger');

  commandRegistry.register('orchestration-sessions:archive', async (value: PaneCommandValue, selection?: PaneCommandValue) => {
    return invokeSafely(async (): Promise<OrchestrationSessionArchiveResult> => {
      const { session, panes } = await updateOrchestrationSession(
        services,
        commandRegistry,
        decodeSelector(value),
        { archived: true },
        decodeBoundary(selection, archiveSelectionSchema),
      );
      if (!panes) throw new Error('Archiving the Session returned no Pane result');
      return { session, ...panes };
    });
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:archive');

  commandRegistry.register('orchestration-sessions:archive-preview', async (value: PaneCommandValue) => {
    return invokeSafely(() => previewOrchestrationSessionArchive(services, decodeSelector(value)));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:archive-preview');

  commandRegistry.register('orchestration-sessions:reorder', async (value: PaneCommandValue, options?: PaneCommandValue) => {
    return invokeSafely(() => requireManager().reorder(decodeBoundary(value, reorderSchema).sessionIds, decodeListOptions(options)));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:reorder');

  commandRegistry.register('orchestration-sessions:set-agent', async (value: PaneCommandValue, agent?: PaneCommandValue) => {
    const decoded = agent === undefined
      ? decodeBoundary(value, agentSchema)
      : { ...decodeSelector(value), agent: decodeBoundary(agent, configuredAgentSchema) };
    return invokeSafely(() => requireManager().setAgent(
      { sessionId: decoded.sessionId, name: decoded.name },
      decoded.agent,
    ));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:set-agent');

  // T-63: Switch profile and Reload profile from the Session's right-click menu.
  commandRegistry.register('orchestration-sessions:switch-profile', async (value: PaneCommandValue, request?: PaneCommandValue) => {
    return invokeSafely(() => {
      refuseProfileChangeUnlessOwner('The Session was not switched.');
      return requireManager().switchProfile(decodeSelector(value), decodeBoundary(request, profileSwitchSchema));
    });
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:switch-profile');

  commandRegistry.register('orchestration-sessions:reload-profile', async (value: PaneCommandValue, request?: PaneCommandValue) => {
    return invokeSafely(() => {
      refuseProfileChangeUnlessOwner('Nothing was reloaded.');
      // Another computer's list can be behind this one, so it must say what the person saw.
      if (request === undefined && isRemotePaneCommand()) {
        throw new PaneError('SESSION_PROFILE_CHANGED', 'The request didn\'t say which agent and profile you saw, so this computer can\'t check it. Nothing was reloaded.', 'Update Pane on the computer you asked from, then choose Reload profile again.');
      }
      return requireManager().reloadProfile(decodeSelector(value), 'user', request === undefined ? undefined : decodeBoundary(request, profileReloadSchema).expect);
    });
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:reload-profile');

  commandRegistry.register('orchestration-sessions:associate', async (value: PaneCommandValue, association?: PaneCommandValue) => {
    const decoded = association === undefined
      ? decodeBoundary(value, associationSchema)
      : { ...decodeSelector(value), ...decodeBoundary(association, boundary.object({
        paneId: boundary.nonEmptyString,
        panelIds: boundary.optional(boundary.array(boundary.nonEmptyString)),
      })) };
    return invokeSafely(() => requireManager().associate(
      { sessionId: decoded.sessionId, name: decoded.name },
      { paneId: decoded.paneId, panelIds: decoded.panelIds } satisfies OrchestrationAssociationInput,
    ));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:associate');

  commandRegistry.register('orchestration-sessions:detach', async (value: PaneCommandValue, paneId?: PaneCommandValue) => {
    const decoded = paneId === undefined
      ? decodeBoundary(value, detachSchema)
      : { ...decodeSelector(value), paneId: decodeBoundary(paneId, detachTargetSchema) };
    return invokeSafely(() => requireManager().detach(
      { sessionId: decoded.sessionId, name: decoded.name },
      decoded.paneId,
    ));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:detach');

  // The baseline for `orchestration-sessions:activity`: every open Session's current activity.
  commandRegistry.register('orchestration-sessions:activity-list', () => invokeSafely(async () => requireManager().liveActivity.snapshot()));
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:activity-list');
  commandRegistry.register('orchestration-sessions:overview', async (value: PaneCommandValue) => {
    return invokeSafely(() => requireManager().boardOverview(decodeSelector(value)));
  });
  commandRegistry.bindChannel(ipcMain, 'orchestration-sessions:overview');

  // The phone's Files tab: what approvals, to-dos and the status file already record; nothing here changes.
  commandRegistry.register(SESSION_FILES_CHANNEL, async (value: PaneCommandValue) => {
    return invokeSafely(async (): Promise<SessionFilesResult> => {
      const sessions = requireManager();
      const { id, internalSessionId } = await sessions.get(decodeSelector(value));
      const queue = services.notifyService?.queue;
      const todos = activeTodoService(services);
      const served = new Set([...(queue ? itemLinkPaths(queue) : []), ...(todos?.attachedFiles() ?? [])]);
      const family = todos?.sessionFamily(id);
      // A to-do it requested works in a Session of its own: that one's approvals and Panes count too.
      const sessionIds = new Set([id, ...(family?.todos.flatMap(todo => todo.sessionId ?? []) ?? [])]);
      const paneIds = new Set([...sessionIds].flatMap((sessionId) => {
        const info = sessions.todoSessionInfo(sessionId);
        return info ? [info.ownPaneId, ...info.paneIds] : [];
      }));
      // The deepest folder first: a worktree inside another Pane's folder opens its own files.
      const panes = [...paneIds].flatMap(paneId => services.sessionManager.getSession(paneId) ?? []).filter(pane => !pane.archived)
        .sort((left, right) => right.worktreePath.length - left.worktreePath.length);
      return {
        files: await listSessionFiles({
          sessionIds,
          machine: thisMachineName(),
          approvals: queue?.keptItems() ?? [],
          machineOfPane: paneId => sessions.remoteMember(paneId)?.machine.label,
          attachments: family?.attachments ?? [],
          pages: (await readSessionStatusFile(sessionWorkspacePath(id)))?.pages ?? [],
          isServed: file => served.has(file),
          paneIds: panes.map(pane => pane.id),
          paneForFile: paneFileOpener(services, panes),
          paneForUrl: (panes.find(pane => pane.id === internalSessionId) ?? panes[0])?.id,
        }),
      };
    });
  });
  commandRegistry.bindChannel(ipcMain, SESSION_FILES_CHANNEL);

  // Host snapshots (T-116 PR 4) for the owner's other machines: reads only, no tab, no agent start.
  commandRegistry.register(SESSION_SNAPSHOTS_CHANNEL, async (request?: PaneCommandValue) => {
    return invokeSafely(async () => {
      refuseAllButOwner();
      const snapshots = services.sessionSnapshots;
      if (!snapshots) throw new Error('Session snapshots are not initialized');
      return snapshots.snapshots(decodeSnapshotsRequest(request));
    }, { withCode: true });
  });
  commandRegistry.bindChannel(ipcMain, SESSION_SNAPSHOTS_CHANNEL);
}

const snapshotsRequestSchema = boundary.object({
  since: boundary.optional(boundary.number),
  epoch: boundary.optional(boundary.string),
  held: boundary.optional(boundary.record(boundary.object({ generation: boundary.number, count: boundary.number, revision: boundary.number }))),
});

function decodeSnapshotsRequest(value: PaneCommandValue | undefined): SessionSnapshotsRequest {
  if (value === undefined) return {};
  const decoded = decodeBoundary(value, snapshotsRequestSchema);
  const request: SessionSnapshotsRequest = {};
  if (decoded.since !== undefined) request.since = decoded.since;
  if (decoded.epoch !== undefined) request.epoch = decoded.epoch;
  if (decoded.held !== undefined) request.held = decoded.held;
  return request;
}

/** Snapshots copy the newest messages of every chat Session ahead of opening, so only the owner's own machines read them. */
function refuseAllButOwner(): void {
  const teammate = teammatePaneCaller();
  if (!teammate && !readOnlyPaneCaller()) return;
  throw new PaneError(
    'SESSION_SNAPSHOTS_OWNER_ONLY',
    `Only this computer's owner can read its Session snapshots, so ${teammate ?? 'a device paired Read only'} cannot. Nothing was read.`,
    'Open the Session itself instead; the owner can give this device full access in Settings › Remote Access.',
  );
}

function selectorSchemaFields() {
  return {
    sessionId: boundary.optional(boundary.nonEmptyString),
    name: boundary.optional(boundary.nonEmptyString),
  };
}

const listOptionsSchema = boundary.object({ summary: boundary.optional(boundary.boolean) });

/** A list's options; anything else (an older caller's extra argument) reads as a request for full records. */
function decodeListOptions(value: PaneCommandValue | undefined): OrchestrationSessionListOptions {
  return { summary: decodeOptionalBoundary(value, listOptionsSchema)?.summary === true };
}

function decodeSelector(value: PaneCommandValue): OrchestrationSessionSelector {
  return decodeBoundary(value, selectorSchema);
}

async function invokeSafely<Value>(operation: () => Promise<Value>, options: { withCode?: boolean } = {}): Promise<object> {
  try {
    return { success: true, data: await operation() };
  } catch (error) {
    // Electron IPC keeps only text, so a PaneError carries its next step as "Next: ...". `withCode`
    // adds its code for a caller that acts on it (another machine's mirror on SESSION_SNAPSHOTS_OWNER_ONLY).
    if (error instanceof PaneError) return { success: false, error: paneErrorText(error), ...(options.withCode && { code: error.code }) };
    return { success: false, error: error instanceof Error ? error.message : 'Sessions operation failed' };
  }
}
