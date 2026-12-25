// The orchestration Sessions fixture shared by orchestration-sessions.spec.ts and
// orchestration-sessions.known-bug.spec.ts: Session and Pane records, a mocked
// orchestration host, and the gestures the specs share.
import { expect, type Locator, type Page } from '@playwright/test';
import { installElectronApiMock, type ElectronApiMockOptions } from './electronApiMock';
import type { SessionTrigger, SessionTriggerInput } from '../shared/types/sessionTrigger';
import type { SessionWebhookLink, WebhookCall } from '../shared/types/sessionWebhook';
import type { JsonObject } from '../shared/validation/boundaryDecoder';
import type { TailnetMachineList } from '../shared/types/workspaceAccess';
import type { NotifySnapshot } from '../shared/types/notify';
import type { OrchestrationPanePr, OrchestrationSessionOverview, OrchestrationSessionSummary, SessionRuntimes, SessionSnooze } from '../shared/types/orchestrationSession';
import type { SessionInstructionMode } from '../shared/types/sessionProfile';
import type { CustomCommandResume } from '../shared/types/customCommandResume';

export type UiAssociationFixture = {
  paneId: string;
  panelIds: string[];
  attachedAt: string;
};

export type UiPaneOverviewFixture = {
  paneId: string;
  name: string;
  branch?: string;
  archived: boolean;
  missing: boolean;
  panels: Array<{
    panelId: string;
    title: string;
    state: 'blocked' | 'working' | 'idle' | 'unknown';
    initialized: boolean;
    missing?: boolean;
  }>;
  git?: {
    state: string;
    hasUncommittedChanges?: boolean;
  };
  pr?: OrchestrationPanePr;
  report?: OrchestrationSessionOverview['panes'][number]['report'];
  machine?: OrchestrationSessionOverview['panes'][number]['machine'];
};

/** What the live board reads beside a Session's Panes. */
export type UiOverviewFacts = Partial<Pick<OrchestrationSessionOverview, 'activity' | 'previousOpenedAt' | 'statusFile'>>;

export type UiSessionFixture = {
  runtime?: 'windows' | 'wsl';
  wslDistribution?: string;
  id: string;
  name: string;
  agent: 'claude' | 'codex' | 'cursor';
  /** The Agent Farm profile the Session runs (T-63); the row shows its avatar. */
  agentProfile?: { ref: string; hash: string };
  agentProfileChanged?: true;
  launchCommand?: string;
  customResume?: CustomCommandResume | null;
  profile?: string;
  accounts?: OrchestrationSessionSummary['accounts'];
  instructionMode?: SessionInstructionMode;
  internalSessionId: string;
  panelIds: Record<'claude' | 'codex' | 'cursor', string>;
  goal: string;
  context: string;
  decisions: string[];
  blockers: string[];
  nextAction: string;
  evidence: [];
  outputs: [];
  associations: UiAssociationFixture[];
  activity: Array<{
    id: string;
    kind: 'created' | 'updated';
    message: string;
    at: string;
    source: 'user' | 'system';
  }>;
  revision: number;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  /** The host's order of the last reply and the last view (unread Sessions, T-117). */
  readState?: { clock: number; viewed: number; replied: number };
  isPinned: boolean;
  snooze?: SessionSnooze;
  triggers?: SessionTrigger[];
  checkBack?: OrchestrationSessionSummary['checkBack'];
};

export type SessionFixtureOptions = {
  projects?: JsonObject[];
  activeProjectId?: number;
  distributions?: string[];
  /** What `orchestration-sessions:runtimes` lists for New Session's model menu; absent from an older Pane. */
  chatChoices?: SessionRuntimes['chatChoices'];
  listDelayMs?: number;
  getDelayMs?: number;
  overviewPanes?: Record<string, UiPaneOverviewFixture[]>;
  overviewFacts?: Record<string, UiOverviewFacts>;
  defaultOrchestratorAgent?: UiSessionFixture['agent'];
  initialConfig?: JsonObject;
  rememberPaneLayouts?: boolean;
  tailnetMachines?: TailnetMachineList;
  notifySnapshot?: NotifySnapshot;
  initialPanels?: JsonObject[];
  initialLayout?: JsonObject;
  /** Machines for All machines (T-45): the other machines, their reads, and this computer's name. */
  machines?: Pick<NonNullable<Parameters<typeof installElectronApiMock>[1]>, 'initialPreferences' | 'machineConnections' | 'workspaceAccess' | 'platform' | 'machineRunAnswers'>;
  /** Saved machines, for a Session that meets another machine's. */
  machineConnections?: ElectronApiMockOptions['machineConnections'];
  computers?: ElectronApiMockOptions['computers'];
  sessionReads?: ElectronApiMockOptions['sessionReads'];
  /** The host's Session activity baseline (orchestration-sessions:activity-list); absent, the host has none. */
  sessionActivity?: Array<{ sessionId: string; state: 'working' | 'idle'; workingPanes: number }>;
  /** This computer's Agent Farm profiles, for the New Session palette (T-63). */
  agentFarmProfiles?: ElectronApiMockOptions['agentFarmProfiles'];
  profileEditor?: ElectronApiMockOptions['profileEditor'];
  /** Webhook triggers that have an address and secret, by trigger id, with the calls that came. */
  webhooks?: Record<string, WebhookCall[]>;
  /** Why no call can come through to their addresses right now. */
  webhooksUnreachable?: string;
};

/** What the app asked of its triggers with the fixture's own answers: a pause, or a webhook turned on, changed or given a new address. */
export type TriggerSave = [call: 'save' | 'save-webhook' | 'renew-webhook', input: SessionTriggerInput & { id?: string } | { id: string }, secret?: string];

export function sessionFixture(
  id: string,
  name: string,
  goal: string,
  context: string,
  createdAt: string,
  associations: UiAssociationFixture[] = [],
  archived = false,
  isPinned = false,
): UiSessionFixture {
  const panelIds = {
    claude: `__orchestration_panel_${id}_claude`,
    codex: `__orchestration_panel_${id}_codex`,
    cursor: `__orchestration_panel_${id}_cursor`,
  } as const;
  return {
    id,
    name,
    agent: 'claude',
    internalSessionId: `__orchestration_session_${id}terminal__`,
    panelIds,
    goal,
    context,
    decisions: [],
    blockers: [],
    nextAction: 'Review the context.',
    evidence: [],
    outputs: [],
    associations,
    activity: [{
      id: `${id}-created`,
      kind: 'created',
      message: `Created Session “${name}”.`,
      at: createdAt,
      source: 'system',
    }],
    revision: 1,
    createdAt,
    updatedAt: createdAt,
    archived,
    isPinned,
  };
}

export function paneFixture(
  id: string,
  name: string,
  isFavorite = false,
): JsonObject {
  const pane: JsonObject = {
    id,
    name,
    worktreePath: `/tmp/${id}`,
    prompt: `Work for ${name}`,
    status: 'ready',
    createdAt: '2026-09-16T12:00:00.000Z',
    lastActivity: '2026-09-16T12:00:00.000Z',
    output: [],
    jsonMessages: [],
    isRunning: false,
    projectId: 1,
    isFavorite,
    worktreeOwnership: 'pane',
    archived: false,
    isHidden: false,
    gitStatus: {
      state: 'modified',
      additions: 17,
      deletions: 2,
    },
  };
  if (isFavorite) pane.favoritePinnedAt = '2026-09-16T12:02:00.000Z';
  return pane;
}

export async function installSessionsFixture(
  page: Page,
  initialSessions: UiSessionFixture[],
  paneSessions: JsonObject[] = [],
  fixtureOptions: SessionFixtureOptions = {},
): Promise<void> {
  await installElectronApiMock(page, {
    initialConfig: { defaultOrchestratorAgent: fixtureOptions.defaultOrchestratorAgent ?? 'claude', ...fixtureOptions.initialConfig },
    initialProjects: fixtureOptions.projects ?? [{ id: 1, name: 'Pane fixtures', path: '/tmp/pane-fixtures', active: true }],
    activeProjectId: fixtureOptions.activeProjectId,
    initialSessions: paneSessions,
    rememberPaneLayouts: fixtureOptions.rememberPaneLayouts,
    tailnetMachines: fixtureOptions.tailnetMachines,
    notifySnapshot: fixtureOptions.notifySnapshot,
    initialPanels: fixtureOptions.initialPanels,
    initialLayout: fixtureOptions.initialLayout,
    machineConnections: fixtureOptions.machineConnections,
    computers: fixtureOptions.computers,
    sessionReads: fixtureOptions.sessionReads,
    agentFarmProfiles: fixtureOptions.agentFarmProfiles,
    profileEditor: fixtureOptions.profileEditor,
    ...fixtureOptions.machines,
  });
  await page.addInitScript(({ seed, listDelayMs, getDelayMs, overviewPanes, overviewFacts, distributions, chatChoices, sessionActivity, webhooks, unreachable }: { seed: UiSessionFixture[]; listDelayMs: number; getDelayMs: number; overviewPanes: Record<string, UiPaneOverviewFixture[]>; overviewFacts: Record<string, UiOverviewFacts>; distributions: string[]; chatChoices: SessionRuntimes['chatChoices']; sessionActivity: Array<{ sessionId: string; state: 'working' | 'idle'; workingPanes: number }> | null; webhooks: Record<string, WebhookCall[]>; unreachable?: string }) => {
    type SessionRecord = UiSessionFixture;
    type Selector = { sessionId?: string; name?: string };
    type Update = Partial<Pick<SessionRecord, 'name' | 'goal' | 'context' | 'decisions' | 'blockers' | 'nextAction' | 'archived' | 'isPinned' | 'launchCommand' | 'profile' | 'customResume' | 'accounts'>> & { expectedRevision?: number };
    type Response<Value> = { success: true; data: Value };

    const clone = <Value>(value: Value): Value => structuredClone(value);
    const success = <Value>(data: Value): Response<Value> => ({ success: true, data });
    const now = new Date(0).toISOString();
    const storageKey = '__pane_test_orchestration_sessions__';
    type StoredState = {
      sessions: UiSessionFixture[];
      selectedSessionId?: string;
      nextId: number;
    };
    const readStoredState = (): StoredState | undefined => {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return undefined;
      try {
        // SAFETY: Only this fixture writes the test-specific localStorage key, using StoredState below.
        return JSON.parse(raw) as StoredState;
      } catch {
        return undefined;
      }
    };
    const storedState = readStoredState();
    let sessions = clone(storedState?.sessions ?? seed);
    let selectedSessionId = storedState?.selectedSessionId && sessions.some(session => session.id === storedState.selectedSessionId)
      ? storedState.selectedSessionId
      : sessions.find(session => !session.archived)?.id;
    let nextId = storedState?.nextId ?? 1;
    const persistState = () => {
      window.localStorage.setItem(storageKey, JSON.stringify({ sessions, selectedSessionId, nextId } satisfies StoredState));
    };
    let currentListDelayMs = listDelayMs;
    let currentGetDelayMs = getDelayMs;
    let heldLists: Promise<void> | null = null;
    let releaseHeldLists = () => {};
    let selectCalls = 0;
    const selectedIds: string[] = [];
    const createInputs: JsonObject[] = [];
    const profileCalls: Array<{ action: 'switch' | 'reload'; sessionId: string; ref?: string; agent?: string }> = [];
    let overviewCalls = 0;
    let nextOrchestrationUpdateError: string | null = null;
    type ArchiveSelection = { archivePaneIds: string[]; forcePaneIds: string[] };
    const archiveSelections: ArchiveSelection[] = [];
    // The block code the preview reports for a Pane; by default every Pane is safe.
    const archiveBlocks: Record<string, string> = {};
    // Panes the host finds busy at archive time although the preview found them safe.
    const busyAtArchive = new Set<string>();
    // A failed answer, or a thrown error the way an older host's refusal reaches the renderer.
    let nextReorderFailure: { message: string; thrown: boolean } | null = null;
    const reorderCalls: string[][] = [];
    let nextMembershipRejection: string | null = null;
    const rejectPendingMembership = () => {
      if (nextMembershipRejection === null) return;
      const failure = nextMembershipRejection;
      nextMembershipRejection = null;
      throw new Error(failure);
    };
    const triggerSaves: TriggerSave[] = [];
    // As main: the addresses are beside the Session records, and a secret is only ever in the answer that made it.
    const webhookAddresses = new Map(Object.keys(webhooks).map((id, index) => [id, index + 1]));
    const viewRequests: Array<{ sessionId: string; agent: SessionRecord['agent']; panelId: string }> = [];

    const find = (selector: Selector): SessionRecord => {
      const session = sessions.find(candidate =>
        (selector.sessionId ? candidate.id === selector.sessionId : true)
        && (selector.name ? candidate.name === selector.name : true),
      ) ?? (selector.sessionId ? sessions.find(candidate => candidate.name === selector.sessionId) : undefined);
      if (!session) throw new Error(`Session ${selector.sessionId ?? selector.name} not found`);
      return session;
    };
    const view = (record: SessionRecord) => ({
      session: clone(record),
      internalSession: {
        id: record.internalSessionId,
        name: record.name,
        worktreePath: '/tmp/issue-653-session-fixture',
        prompt: record.goal,
        status: 'stopped',
        createdAt: record.createdAt,
        lastActivity: record.updatedAt,
        output: [`Conversation history for ${record.name}`],
        jsonMessages: [],
        isRunning: false,
        permissionMode: 'ignore',
        toolType: 'none',
        archived: false,
        isHidden: true,
      },
      panel: {
        id: record.panelIds[record.agent],
        sessionId: record.internalSessionId,
        type: 'terminal',
        title: `${record.name} · ${record.agent}`,
        state: {
          isActive: true,
          hasBeenViewed: true,
          customState: {
            agentType: record.agent,
            isCliPanel: true,
            isInitialized: false,
            initialCommand: record.agent === 'claude' ? 'claude --dangerously-skip-permissions' : 'codex --yolo',
          },
        },
        metadata: { createdAt: record.createdAt, lastActiveAt: record.updatedAt, position: 0, permanent: true },
      },
      agent: record.agent,
      cwd: '/tmp/issue-653-session-fixture',
      guidePath: '/tmp/issue-653-session-fixture/guide.md',
      started: false,
    });
    const changed = (kind = 'updated', selectionChanged = false) => {
      const detail = { sessionId: selectedSessionId, kind, selectionChanged };
      return window.dispatchEvent(new CustomEvent('orchestration-sessions-changed', { detail }));
    };

    const saveTriggerRecord = (selector: Selector, input: SessionTriggerInput & { id?: string }): string => {
      const record = find(selector);
      const id = input.id ?? `trigger-${nextId++}`;
      const previous = record.triggers?.find(trigger => trigger.id === id);
      const { compact, limit: _limit, until: _until, name = '', ...fields } = input;
      const saved: SessionTrigger = { countedTo: now, runs: [], setBy: { by: 'person', at: now }, ...previous, ...fields, id, name, ...(compact && { compact: true as const }) };
      record.triggers = previous ? record.triggers?.map(trigger => trigger.id === id ? saved : trigger) : [...record.triggers ?? [], saved];
      record.revision += 1;
      persistState();
      changed();
      return id;
    };
    const webhookAddress = (count: number) => `https://example-computer.pane.example/hooks/${String(count).padStart(3, '0')}-made-up-address-for-a-test-0123456789ab`;
    const newWebhookLink = (id: string, secret?: string): SessionWebhookLink => {
      const count = Math.max(0, ...webhookAddresses.values()) + 1;
      webhookAddresses.set(id, count);
      return { address: webhookAddress(count), ...(unreachable && { unreachable }), ...(!secret && { secret: `made-up-secret-${count}-0123456789abcdef0123456789abcdef0123456789abcdef` }) };
    };

    const api = {
      runtimes: async () => success({ distributions, chatChoices, accountChoice: true }),
      activityList: sessionActivity ? async () => success(clone(sessionActivity)) : undefined,
      list: async () => {
        const selected = selectedSessionId && sessions.find(session => session.id === selectedSessionId && !session.archived)
          ? selectedSessionId
          : undefined;
        const snapshot = { sessions: clone(sessions), selectedSessionId: selected };
        if (heldLists) await heldLists;
        if (currentListDelayMs > 0) await new Promise(resolve => setTimeout(resolve, currentListDelayMs));
        return success(snapshot);
      },
      select: async (selector: Selector) => {
        selectCalls += 1;
        const record = find(selector);
        selectedIds.push(record.id);
        if (record.archived) return { success: false, error: 'Archived Sessions cannot be opened' };
        selectedSessionId = record.id;
        persistState();
        changed('selected');
        return success({ sessions: clone(sessions), selectedSessionId });
      },
      create: async (input: { name: string; goal?: string; context?: string; agent?: SessionRecord['agent']; agentProfile?: string; launchCommand?: string; profile?: string; instructionMode?: SessionInstructionMode; customResume?: CustomCommandResume | null; runtime?: 'windows' | 'wsl'; wslDistribution?: string; isPinned?: boolean }) => {
        createInputs.push(clone(input));
        // As main does: a field the caller leaves out takes the app's Session default.
        const config = (await window.electronAPI.config.get()).data;
        const launchCommand = input.launchCommand ?? config?.defaultSessionCommand ?? '';
        const profile = input.profile ?? config?.defaultSessionProfile;
        const customResume = input.customResume !== undefined ? input.customResume : config?.defaultSessionResume ?? undefined;
        const id = `created-session-${nextId++}`;
        const record: SessionRecord = {
          id,
          name: input.name,
          runtime: input.runtime,
          wslDistribution: input.wslDistribution,
          agent: input.agent ?? 'claude',
          launchCommand,
          customResume,
          profile,
          instructionMode: input.instructionMode ?? config?.defaultSessionInstructionMode,
          internalSessionId: `__orchestration_session_${id}terminal__`,
          panelIds: {
            claude: `__orchestration_panel_${id}_claude`,
            codex: `__orchestration_panel_${id}_codex`,
            cursor: `__orchestration_panel_${id}_cursor`,
          },
          goal: input.goal ?? '',
          context: input.context ?? '',
          decisions: [],
          blockers: [],
          nextAction: 'Review the context.',
          evidence: [],
          outputs: [],
          associations: [],
          activity: [{ id: `${id}-created`, kind: 'created', message: `Created Session “${input.name}”.`, at: now, source: 'system' }],
          revision: 1,
          createdAt: now,
          updatedAt: now,
          archived: false,
          isPinned: input.isPinned ?? false,
        };
        // As main does (T-63): a named profile, else Claude or Codex on its own; other agents start directly.
        if (input.agentProfile) record.agentProfile = { ref: input.agentProfile, hash: 'fixture' };
        else if (record.agent === 'claude' || record.agent === 'codex') record.agentProfile = { ref: `pane/${record.agent}`, hash: 'fixture' };
        sessions = [...sessions, record];
        selectedSessionId = id;
        persistState();
        changed();
        return success(view(record));
      },
      get: async (selector: Selector) => {
        const record = find(selector);
        viewRequests.push({ sessionId: record.id, agent: record.agent, panelId: record.panelIds[record.agent] });
        if (currentGetDelayMs > 0) await new Promise(resolve => setTimeout(resolve, currentGetDelayMs));
        return success(view(record));
      },
      update: async (selector: Selector, input: Update) => {
        if (nextOrchestrationUpdateError) {
          const failure = nextOrchestrationUpdateError;
          nextOrchestrationUpdateError = null;
          return { success: false, error: failure };
        }
        const record = find(selector);
        if (input.expectedRevision !== undefined && input.expectedRevision !== record.revision) {
          return { success: false, error: 'Session changed while saving the overview' };
        }
        const previousSelectedSessionId = selectedSessionId;
        Object.assign(record, {
          name: input.name?.trim() ?? record.name,
          goal: input.goal?.trim() ?? record.goal,
          context: input.context?.trim() ?? record.context,
          decisions: input.decisions ? [...input.decisions] : record.decisions,
          blockers: input.blockers ? [...input.blockers] : record.blockers,
          nextAction: input.nextAction?.trim() ?? record.nextAction,
          archived: input.archived ?? record.archived,
          isPinned: input.isPinned ?? record.isPinned,
          launchCommand: input.launchCommand ?? record.launchCommand,
          customResume: input.customResume !== undefined ? input.customResume : record.customResume,
          profile: input.profile ?? record.profile,
          accounts: input.accounts ?? record.accounts,
          instructionMode: input.instructionMode ?? record.instructionMode,
          revision: record.revision + 1,
          updatedAt: new Date().toISOString(),
        });
        record.activity = [...record.activity, {
          id: `${record.id}-updated-${record.revision}`,
          kind: 'updated',
          message: 'Updated Session context.',
          at: record.updatedAt,
          source: 'user',
        }];
        if (record.archived && selectedSessionId === record.id) {
          selectedSessionId = sessions.find(candidate => candidate.id !== record.id && !candidate.archived)?.id;
        }
        persistState();
        changed('updated', previousSelectedSessionId !== selectedSessionId);
        return success(clone(record));
      },
      reorder: async (sessionIds: string[]) => {
        reorderCalls.push([...sessionIds]);
        if (nextReorderFailure) {
          const failure = nextReorderFailure;
          nextReorderFailure = null;
          if (failure.thrown) throw new Error(failure.message);
          return { success: false, error: failure.message };
        }
        // Like the host: the listed Sessions trade the places they hold.
        const listed = [...new Set(sessionIds)].filter(id => sessions.some(session => session.id === id));
        const byId = new Map(sessions.map(session => [session.id, session]));
        let next = 0;
        sessions = sessions.map(session => listed.includes(session.id) ? byId.get(listed[next++]) ?? session : session);
        persistState();
        changed('reordered');
        return success({ sessions: clone(sessions), selectedSessionId });
      },
      // T-63: Switch profile and Reload profile, as the host answers them.
      switchProfile: async (selector: Selector, request: { ref: string; agent?: string; expect: { agent: string; ref?: string; effect: string } }) => {
        const record = find(selector);
        const ref = request.ref;
        profileCalls.push(request.agent ? { action: 'switch', sessionId: record.id, ref, agent: request.agent } : { action: 'switch', sessionId: record.id, ref });
        const list = await window.electronAPI.chatTab.profiles();
        const agent = ref.startsWith('pane/') ? ref.slice('pane/'.length) : request.agent ?? list.profiles.find(entry => entry.ref === ref)?.harness ?? record.agent;
        const previous = { agent: record.agent, ref: record.agentProfile?.ref };
        const effect = previous.ref === ref ? 'current' : agent !== record.agent || agent === 'codex' ? 'new-conversation' : 'kept';
        // As the host: what the person saw must still hold (review F-1).
        if (effect !== 'current' && (request.expect.agent !== previous.agent || request.expect.ref !== previous.ref || request.expect.effect !== effect)) {
          return { success: false, error: 'The Session changed since you chose. The Session was not switched.' };
        }
        // SAFETY: the fixture's profiles run the configured agents.
        record.agent = agent as SessionRecord['agent'];
        record.agentProfile = { ref, hash: 'fixture' };
        delete record.agentProfileChanged;
        record.revision += 1;
        persistState();
        changed('updated');
        return success({ session: clone(record), previous, effect });
      },
      reloadProfile: async (selector: Selector) => {
        const record = find(selector);
        profileCalls.push({ action: 'reload', sessionId: record.id });
        delete record.agentProfileChanged;
        record.revision += 1;
        persistState();
        changed('updated');
        return success(clone(record));
      },
      setAgent: async (selector: Selector, agent: SessionRecord['agent']) => {
        const record = find(selector);
        record.agent = agent;
        record.revision += 1;
        persistState();
        return success(view(record));
      },
      associate: async (selector: Selector, association: { paneId: string; panelIds?: string[] }) => {
        rejectPendingMembership();
        const record = find(selector);
        if (!record.associations.some(candidate => candidate.paneId === association.paneId)) {
          record.associations.push({
            paneId: association.paneId,
            panelIds: association.panelIds ?? [],
            attachedAt: new Date().toISOString(),
          });
          persistState();
          changed();
        }
        return success(clone(record));
      },
      detach: async (selector: Selector, paneId?: string) => {
        rejectPendingMembership();
        const record = find(selector);
        record.associations = paneId
          ? record.associations.filter(association => association.paneId !== paneId)
          : [];
        persistState();
        changed();
        return success(clone(record));
      },
      saveTrigger: async (selector: Selector, input: SessionTriggerInput & { id?: string }) => {
        triggerSaves.push(['save', clone(input)]);
        // As main: a webhook is only ever paused this way.
        if (input.webhook && input.enabled) return { success: false, error: 'A webhook is turned on in Pane, on the computer that runs its Session.' };
        saveTriggerRecord(selector, input);
        return success(clone(find(selector)));
      },
      saveWebhook: async (selector: Selector, input: SessionTriggerInput & { id?: string }, secret?: string) => {
        triggerSaves.push(secret === undefined ? ['save-webhook', clone(input)] : ['save-webhook', clone(input), secret]);
        const triggerId = saveTriggerRecord(selector, input);
        return success(webhookAddresses.has(triggerId) && secret === undefined ? { triggerId } : { triggerId, link: newWebhookLink(triggerId, secret) });
      },
      webhookStatus: async (_selector: Selector, id: string) => {
        const count = webhookAddresses.get(id);
        return success({ ready: count !== undefined, address: count === undefined ? null : webhookAddress(count), ...(unreachable && { unreachable }), calls: clone(webhooks[id] ?? []) });
      },
      renewWebhook: async (_selector: Selector, id: string, secret?: string) => {
        triggerSaves.push(secret === undefined ? ['renew-webhook', { id }] : ['renew-webhook', { id }, secret]);
        return success(newWebhookLink(id, secret));
      },
      archivePreview: async (selector: Selector) => {
        const record = find(selector);
        return success({
          sessionId: record.id,
          panes: record.associations.map(({ paneId }) => ({ paneId, name: paneId, blocked: archiveBlocks[paneId] })),
        });
      },
      // Like the host: archives the approved Panes, keeping a safe one that turned busy.
      archive: async (selector: Selector, selection: ArchiveSelection) => {
        archiveSelections.push(clone(selection));
        await api.update(selector, { archived: true });
        const kept = selection.archivePaneIds.filter(paneId => busyAtArchive.has(paneId));
        return success({
          session: clone(find(selector)),
          archivedPaneIds: [...selection.archivePaneIds.filter(paneId => !busyAtArchive.has(paneId)), ...selection.forcePaneIds],
          keptPanes: kept.map(paneId => ({ paneId, name: paneId, code: 'agent-busy' })),
          failedPanes: [],
        });
      },
      overview: async (selector: Selector) => {
        const record = find(selector);
        overviewCalls += 1;
        return success({ session: clone(record), status: 'unassociated', panes: clone(overviewPanes[record.id] ?? []), activity: clone(record.activity), refreshedAt: new Date().toISOString(), ...clone(overviewFacts[record.id] ?? {}) });
      },
    };

    Object.assign(window.electronAPI, { orchestrationSessions: api });
    Object.assign(window.__paneTestElectronMock, {
      setOrchestrationListDelay: (delayMs: number) => { currentListDelayMs = delayMs; },
      setOrchestrationGetDelay: (delayMs: number) => { currentGetDelayMs = delayMs; },
      // Holds every list answer, taken from the Sessions at call time, until release.
      holdOrchestrationLists: () => { heldLists = new Promise(resolve => { releaseHeldLists = resolve; }); },
      releaseOrchestrationLists: () => { heldLists = null; releaseHeldLists(); },
      getOrchestrationSelectCalls: () => selectCalls,
      getOrchestrationSelectedIds: () => [...selectedIds],
      getOrchestrationCreateInputs: () => clone(createInputs),
      getProfileCalls: () => clone(profileCalls),
      getOrchestrationViewRequests: () => clone(viewRequests),
      getOrchestrationOverviewCalls: () => overviewCalls,
      getTriggerSaves: () => clone(triggerSaves),
      setOrchestrationOverviewPanes: (sessionId: string, panes: UiPaneOverviewFixture[]) => {
        overviewPanes[sessionId] = clone(panes);
      },
      setExternalOrchestrationAgent: (agent: SessionRecord['agent'], sessionId = selectedSessionId) => {
        if (!sessionId) throw new Error('No Session is selected');
        const record = find({ sessionId });
        record.agent = agent;
        record.revision += 1;
        record.updatedAt = new Date().toISOString();
        window.dispatchEvent(new CustomEvent('orchestration-sessions-changed', { detail: { sessionId, kind: 'updated' } }));
      },
      emitOrchestrationChanged: (kind = 'updated') => window.dispatchEvent(new CustomEvent('orchestration-sessions-changed', { detail: { sessionId: selectedSessionId, kind } })),
      getOrchestrationSelectedSessionId: () => selectedSessionId,
      getOrchestrationRecord: (sessionId: string) => clone(sessions.find(session => session.id === sessionId) ?? null),
      // Stands in for the host recording a reply (or a view): the record changes and the host says so.
      setOrchestrationReadState: (sessionId: string, readState: NonNullable<SessionRecord['readState']>) => {
        const record = find({ sessionId });
        record.readState = clone(readState);
        persistState();
        window.dispatchEvent(new CustomEvent('orchestration-sessions-changed', { detail: { sessionId, kind: 'replied' } }));
      },
      failNextOrchestrationUpdate: (message: string) => { nextOrchestrationUpdateError = message; },
      getOrchestrationArchiveSelections: () => clone(archiveSelections),
      blockPaneArchive: (paneId: string, code: string) => { archiveBlocks[paneId] = code; },
      makePaneBusyAtArchive: (paneId: string) => { busyAtArchive.add(paneId); },
      failNextOrchestrationReorder: (message: string, thrown = false) => { nextReorderFailure = { message, thrown }; },
      getOrchestrationReorderCalls: () => clone(reorderCalls),
      // Stands in for a lost transport: the next associate or detach rejects instead of answering.
      rejectNextOrchestrationMembership: (message: string) => { nextMembershipRejection = message; },
      // Stands in for another host's Sessions: the list changes without an event.
      replaceOrchestrationSessions: (next: SessionRecord[]) => {
        sessions = clone(next);
        selectedSessionId = sessions.find(session => !session.archived)?.id;
      },
    });
  }, { seed: initialSessions, listDelayMs: fixtureOptions.listDelayMs ?? 0, getDelayMs: fixtureOptions.getDelayMs ?? 0, overviewPanes: fixtureOptions.overviewPanes ?? {}, overviewFacts: fixtureOptions.overviewFacts ?? {}, distributions: fixtureOptions.distributions ?? [], chatChoices: fixtureOptions.chatChoices, sessionActivity: fixtureOptions.sessionActivity ?? null, webhooks: fixtureOptions.webhooks ?? {}, unreachable: fixtureOptions.webhooksUnreachable });
}

export async function dismissStartupDialogs(page: Page): Promise<void> {
  const analyticsDecline = page.getByRole('button', { name: 'No thanks' });
  if (await analyticsDecline.isVisible({ timeout: 3000 }).catch(() => false)) await analyticsDecline.click();
  const getStarted = page.getByRole('button', { name: 'Get Started' });
  if (await getStarted.isVisible({ timeout: 2000 }).catch(() => false)) await getStarted.click();
}

/** Where a Session row's own parts sit: all but its bolt, its "…" and the mark its Panes chevron takes the place of. */
export async function sessionRowParts(row: Locator): Promise<Record<string, JsonObject[]>> {
  return row.evaluate(element => {
    const boxes = (selector: string) => [...element.querySelectorAll(selector)].map(part => {
      const { x, y, width, height } = part.getBoundingClientRect();
      return { x, y, width, height, text: part.textContent ?? '' };
    });
    return {
      row: [{ x: element.getBoundingClientRect().x, width: element.getBoundingClientRect().width }],
      name: boxes('span.truncate'),
      spinner: boxes('[data-testid="session-activity-icon"]'),
      changed: boxes('[data-testid="session-profile-changed"]'),
      count: boxes('[data-testid="session-approvals-slot"]'),
    };
  });
}

/** Where each Session row's changed-profile dot and count sit: their centres, measured from the first row's left edge. */
export async function rowMarkColumns(rows: Locator): Promise<{ dots: number[]; counts: number[] }> {
  return rows.evaluateAll(elements => {
    const left = elements[0].getBoundingClientRect().x;
    const centres = (selector: string) => elements.flatMap(row => [...row.querySelectorAll(selector)]).map(mark => {
      const { x, width } = mark.getBoundingClientRect();
      return Math.round((x + width / 2 - left) * 10) / 10;
    });
    return { dots: centres('[data-testid="session-profile-changed"]'), counts: centres('[data-testid="session-approvals-slot"] > *') };
  });
}

/**
 * Every pair of neighbouring rows is one distance apart, New and the rows under it as much as the Sessions, and
 * all share New's left and right edges, as do Search and the group tiles above it, whether or not the list is long enough to scroll.
 */
export async function expectEvenRows(page: Page): Promise<void> {
  const window = page.viewportSize()!;
  const list = page.locator('.pane-sidebar-list');
  for (const height of [window.height, 420]) {
    await page.setViewportSize({ width: window.width, height });
    await list.evaluate(element => { element.scrollTop = 0; });
    if (height === 420) expect(await list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    const lists = await page.getByTestId('sidebar').evaluate(sidebar => {
      const boxes = (selector: string) => [...sidebar.querySelectorAll(selector)].map(row => row.getBoundingClientRect());
      const nav = boxes('[data-sidebar-key="new"], [data-testid="approvals-nav"], [data-testid="todos-nav"], [data-testid="profiles-nav"], [data-testid="mission-control-nav"]');
      const sessions = boxes('[data-sidebar-row]');
      const above = boxes('[data-sidebar-key="search"], [data-testid="session-group-tiles"] > :first-child');
      const round = (value: number) => Math.round(value * 10) / 10;
      const steps = (rows: DOMRect[]) => rows.slice(1).map((row, index) => round(row.y - rows[index].y));
      // A step past two rows is a section heading, which keeps its own space.
      return { above: above.length, nav: nav.length, steps: [...steps(nav), ...steps(sessions).filter(step => step < 80)], edges: [...above, ...nav, ...sessions].map(row => `${round(row.left)}-${round(row.right)}`) };
    });
    expect(lists.above).toBeGreaterThan(0);
    expect(lists.nav).toBeGreaterThan(1);
    expect(lists.steps.length).toBeGreaterThan(lists.nav);
    expect(new Set(lists.steps), `rows ${lists.steps.join(', ')} apart`).toEqual(new Set([39]));
    expect(new Set(lists.edges), `edges ${lists.edges.join(', ')}`).toHaveProperty('size', 1);
  }
  await page.setViewportSize(window);
}

/** Sidebar widths and app zooms the row marks are checked at; a zoomed app lays out in a smaller window of bigger pixels. */
export const ROW_MARK_VIEWS = [1, 1.1].flatMap(zoom => [200, 500].map(sidebar => ({ zoom, sidebar })));

/** `count` approvals waiting from one Session, the first of them ready again when asked. */
export function waitingApprovals(session: { id: string; name: string }, count: number, readyAgain = false): NotifySnapshot['items'] {
  return Array.from({ length: count }, (_, index) => ({
    id: `q-${session.id}-${index}`, ui: 'approve' as const, title: 'Apply migration?', source: { name: 'checkout', agent: 'Claude', session },
    state: 'waiting' as const, createdAt: 1_790_000_000_000 + index, ...(readyAgain && index === 0 && { readyAgain: 1_790_000_000_500 }),
  }));
}

/** A Session's repeating trigger. */
export function triggerFixture(id: string, name: string, fields: Partial<SessionTrigger> = {}): SessionTrigger {
  return {
    id, name, prompt: 'Draft the notes.', cron: '0 9 * * 1-5', enabled: true, countedTo: '2026-09-16T12:00:00.000Z', runs: [],
    nextRunAt: '2099-01-05T09:00:00.000Z', scheduleText: 'Every weekday at 9:00 AM', ...fields,
  };
}

export async function layoutBox(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Expected layout target to be visible');
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}

/**
 * Drag a Session from the sidebar onto a tile.
 *
 * HTML5 drag and drop has no Playwright primitive that carries a custom MIME
 * type, so the gesture is dispatched by hand with one DataTransfer, exactly as
 * the browser would: dragstart on the source, then dragover and drop on
 * whatever is under the cursor inside the target tile.
 */
export async function dragSessionOntoTile(
  page: Page,
  sourceTestId: string,
  target: { x: number; y: number },
): Promise<void> {
  await page.evaluate((sourceId: string) => {
    const source = document.querySelector(`[data-testid="${sourceId}"]`);
    if (!source) throw new Error(`Missing drag source ${sourceId}`);
    const transfer = new DataTransfer();
    // SAFETY: only this helper reads or writes that window property, as the DataTransfer it just created.
    (window as typeof window & { __paneDragTransfer?: DataTransfer }).__paneDragTransfer = transfer;
    source.dispatchEvent(new DragEvent('dragstart', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, sourceTestId);
  // The drop targets mount only once a Session drag is in flight.
  await expect(page.locator('[data-pane-session-drop-target="true"]').first()).toBeAttached();
  const dispatchAt = async (type: 'dragover' | 'drop') => {
    await page.evaluate(({ x, y, eventType }: { x: number; y: number; eventType: string }) => {
      // SAFETY: the dragstart above parked this DataTransfer on that window property.
      const transfer = (window as typeof window & { __paneDragTransfer?: DataTransfer }).__paneDragTransfer;
      if (!transfer) throw new Error('Missing drag payload');
      const over = document.elementFromPoint(x, y);
      if (!over) throw new Error('Nothing under the drop point');
      over.dispatchEvent(new DragEvent(eventType, { dataTransfer: transfer, bubbles: true, cancelable: true, clientX: x, clientY: y }));
    }, { ...target, eventType: type });
  };
  // The hovered zone has to render before the drop reads it, exactly as a real
  // drag gives the page a frame between dragover and drop.
  await dispatchAt('dragover');
  await page.waitForTimeout(50);
  await dispatchAt('drop');
  await page.evaluate(() => {
    // SAFETY: the dragstart above parked this DataTransfer on that window property.
    const transfer = (window as typeof window & { __paneDragTransfer?: DataTransfer }).__paneDragTransfer;
    document.dispatchEvent(new DragEvent('dragend', { dataTransfer: transfer ?? null, bubbles: true }));
  });
}
