import { chosenGroupIdNow } from './sessionGroupsStore';
import { showActionError } from './errorStore';
import { isReadOnlyHost } from './readOnlyHostStore';
import { create } from 'zustand';
import { API } from '../utils/api';
import type {
  OrchestrationSessionCreateInput,
  OrchestrationSessionListResult,
  OrchestrationSessionProfileSwitch,
  OrchestrationSessionProfileSwitchRequest,
  OrchestrationSessionRecord,
  OrchestrationSessionSummary,
  OrchestrationSessionSelector,
  OrchestrationSessionUpdateInput,
  OrchestrationSessionView,
} from '../../../shared/types/orchestrationSession';
import type { Session } from '../types/session';
import { moveWithinOwnPlaces } from '../../../shared/utils/sessionOrder';
import { profileReloadRequest } from '../utils/sessionProfileSwitch';
import { clearSessionViewCache, keepSessionListsFrom, noteSessionListShown, openSessionView, takeKeptSessionList } from './sessionViewCache';

export function isArchivedOrchestrationSession(session: Pick<OrchestrationSessionSummary, 'archived'>): boolean {
  return session.archived === true;
}

export type OrchestrationSessionAvailability = 'idle' | 'loading' | 'ready' | 'unavailable' | 'error';

type SessionCreation =
  | { kind: 'opened'; view: OrchestrationSessionView<Session> }
  | { kind: 'listed'; view: OrchestrationSessionView<Session> }
  | { kind: 'host-changed' };

type SelectionSource = 'person' | 'restore' | 'create';

interface OrchestrationSessionState {
  sessions: OrchestrationSessionSummary[];
  selectedSessionId?: string;
  availability: OrchestrationSessionAvailability;
  error: string | null;
  selectionError: string | null;
  /**
   * Counts this desktop's own selections on the current host: clicks, and
   * landing on the Session it remembered for this host. Zero means what is
   * selected is the host's last-used Session or nothing, which a stored
   * Session layout may override.
   */
  selectionRevision: number;
  /**
   * Counts the Sessions the person went to (a click, a link, the cursor settling), never a select
   * the app made itself or a create's own: how a page or a create under way tells you moved on.
   */
  personSelections: number;
  /**
   * The Session the person last opened (a row, search, a notification, a link), a new object each
   * time: the sidebar shows the tile that lists it. Not one a resting cursor settled on by itself.
   */
  opened: { sessionId: string } | null;
  selectionVisits: Record<string, number>;
  /** Bumps on every host switch, so host-scoped UI state (such as a pending Undo) can tell hosts apart. */
  hostRevision: number;
  /**
   * The Session the sidebar cursor shows but has not settled on (T-87): the focused tile
   * shows it, while `selectedSessionId` stays what was last settled. Nothing is saved and
   * no agent starts for it until `settle`.
   */
  cursorSessionId?: string;
  /**
   * The selected Session was settled by the cursor resting (not Enter or a click): its chat's
   * reads do not start a stopped or paused agent until it is opened by hand (T-87).
   */
  quietSessionId?: string;
  /** Show a Session under the sidebar cursor; the selected one clears the cursor. */
  showAtCursor: (sessionId: string | undefined) => void;
  /**
   * The cursor rested, or Enter, a click or typing: select the Session with one `open`
   * call, which also starts its chat's agent (T-87). `select` without the extra reads.
   */
  /**
   * `record`: the Session's record when the caller already holds it (the cursor's peek, from the
   * All machines read), so a Session the list has not loaded yet still settles with one open call
   * and keeps `resume: false` instead of falling back to `select`.
   */
  settle: (sessionId: string, hostId: string | null | undefined, options?: { resume?: boolean; record?: OrchestrationSessionSummary }) => Promise<void>;
  invalidateHost: () => void;
  load: () => Promise<void>;
  refresh: (options?: { adoptServerSelection?: boolean; throwOnError?: boolean }) => Promise<void>;
  /**
   * Remembers the Session to land on once the host switch that follows clears this host's
   * Sessions (T-128); undefined drops it, as a newer press or a cancelled switch does. `quiet`
   * (a 1 s rest engaged it, T-132) lands as a rest settles: a paused chat stays paused there.
   */
  landOn: (sessionId: string | undefined, options?: { quiet?: boolean }) => void;
  /** A landing waits on the incoming host's list: its switch armed it and no list took it yet. */
  landingArmed: () => boolean;
  /**
   * A host switch's restore, with the new host's config read: the list the window showed when it
   * last left that machine is drawn now (a landing takes it), until the host's own list replaces
   * it. False when there is none, or a list already arrived (D-658).
   */
  showKeptList: () => boolean;
  /** This desktop's remembered Session for the current host, preferred over the host's last-used one. */
  preferSelection: (sessionId: string | undefined) => void;
  /** A click or link supersedes a pending switch. Restoring the layout respects its destination. */
  select: (selector: OrchestrationSessionSelector, source?: SelectionSource) => Promise<void>;
  /** The host switch's restore ended: a landing it took stays held one more second, then lets go. */
  settleLanding: () => void;
  /**
   * Creates a Session, lists it and selects it as a click on its row would. It is only listed when
   * you went to another Session or started a newer one meanwhile, or when `opens` (asked once it
   * exists) says no.
   */
  create: (input: OrchestrationSessionCreateInput, options?: { opens?: () => boolean }) => Promise<SessionCreation>;
  update: (selector: OrchestrationSessionSelector, input: OrchestrationSessionUpdateInput) => Promise<OrchestrationSessionRecord>;
  /** Switch profile (T-63); the record comes back at once, the agent restarts after its reply. */
  switchProfile: (sessionId: string, request: OrchestrationSessionProfileSwitchRequest) => Promise<OrchestrationSessionProfileSwitch>;
  /** Reload profile (T-63). */
  reloadProfile: (sessionId: string) => Promise<OrchestrationSessionRecord>;
  /**
   * Shows the listed Sessions in this order at once, within the places they hold, and saves it on
   * the host. If the host does not save it, the previous order comes back and the error is thrown.
   */
  reorder: (sessionIds: string[]) => Promise<void>;
}

let loadPromise: Promise<void> | null = null;
let loadSequence = 0;
let operationGeneration = 0;
let createSequence = 0;
let refreshSequence = 0;
/** The newest refresh shown. One that started before it is out of date; a later one replaces it. */
let shownRefresh = 0;
/** The list changed some other way: refreshes already reading are out of date. */
function retireRefreshes(): void {
  shownRefresh = refreshSequence;
}
let pendingSelectionGeneration: number | null = null;
/** An acknowledgement can replace the rows only while they are the rows it started from. */
let listsApplied = 0;
// Each desktop keeps its own selected Session. The host's selectedSessionId is
// the one any client picked last, a starting point when this desktop has none.
let preferredSessionId: string | undefined;

function getOrchestrationApi(): typeof window.electronAPI.orchestrationSessions | undefined {
  return window.electronAPI?.orchestrationSessions;
}

function ensureSuccess<T>(response: { success: boolean; data?: T; error?: string }, fallback: string): T {
  if (!response.success || response.data === undefined) {
    throw new Error(response.error || fallback);
  }
  return response.data;
}

function activeSessionIdFromList(
  sessions: OrchestrationSessionSummary[],
  selectedSessionId: string | undefined,
): string | undefined {
  if (!selectedSessionId) return undefined;
  const selected = sessions.find(session => session.id === selectedSessionId);
  return selected && !isArchivedOrchestrationSession(selected) ? selected.id : undefined;
}

/**
 * Landing on this desktop's remembered Session is its own choice, as much as a
 * click is, so it counts as a selection. Without that, a host switch that
 * restores the remembered Session would let the stored layout's focused tile
 * replace it.
 */
function revisionAfter(state: OrchestrationSessionState, selectedSessionId: string | undefined): number {
  const adoptsRemembered = selectedSessionId !== undefined && selectedSessionId === preferredSessionId
    && (selectedSessionId !== state.selectedSessionId || state.selectionRevision === 0);
  return adoptsRemembered ? state.selectionRevision + 1 : state.selectionRevision;
}

/**
 * The Session a press on another machine's row asked for (T-128). It waits through the host
 * switch, which clears the outgoing host's Sessions, and is taken by the first list of the new
 * host that has it: that list selects it as a click would, and any select already in flight
 * (one the restored layout started) is dropped, so the host's own last-used Session never wins.
 */
type Landing =
  | { kind: 'queued' | 'restoring' | 'waiting'; sessionId: string; quiet: boolean }
  | { kind: 'held'; sessionId: string; until: number | null };
let landing: Landing | undefined;
const LANDING_HOLD_AFTER_RESTORE_MS = 1_000;

function landingHolds(sessionId: string | undefined): boolean {
  if (landing?.kind !== 'held') return false;
  if (landing.until !== null && Date.now() >= landing.until) {
    landing = undefined;
    return false;
  }
  return sessionId !== landing.sessionId;
}

function takeLanding(sessions: OrchestrationSessionSummary[]): { sessionId: string; quiet: boolean } | undefined {
  if (landing?.kind !== 'restoring' && landing?.kind !== 'waiting') return undefined;
  const sessionId = activeSessionIdFromList(sessions, landing.sessionId);
  if (!sessionId) return undefined;
  const { quiet } = landing;
  // Protect the pressed row through restore and for a second after both restore and the list arrive.
  const until = landing.kind === 'restoring' ? null : Date.now() + LANDING_HOLD_AFTER_RESTORE_MS;
  landing = { kind: 'held', sessionId, until };
  operationGeneration += 1;
  pendingSelectionGeneration = null;
  preferredSessionId = sessionId;
  return { sessionId, quiet };
}

/** A restore or Send finishing counts as this desktop's choice. Only a new gesture moves the person. */
function landedState(state: OrchestrationSessionState, { sessionId, quiet }: { sessionId: string; quiet: boolean }): Partial<OrchestrationSessionState> {
  return {
    selectedSessionId: sessionId,
    quietSessionId: quiet ? sessionId : undefined,
    selectionRevision: state.selectionRevision + 1,
    opened: quiet ? state.opened : { sessionId },
    selectionVisits: { ...state.selectionVisits, [sessionId]: (state.selectionVisits[sessionId] ?? 0) + 1 },
    selectionError: null,
  };
}

/** A host's list is all new objects. A Session that did not change keeps its old one, so nothing that shows it renders again. */
function keepUnchanged(shown: OrchestrationSessionSummary[], listed: OrchestrationSessionSummary[]): OrchestrationSessionSummary[] {
  const byId = new Map(shown.map(session => [session.id, session]));
  const sessions = listed.map(session => {
    const old = byId.get(session.id);
    return old && JSON.stringify(old) === JSON.stringify(session) ? old : session;
  });
  return sessions.length === shown.length && sessions.every((session, index) => session === shown[index]) ? shown : sessions;
}

function applyList(data: OrchestrationSessionListResult<OrchestrationSessionSummary>, ownSelectionId?: string): void {
  listsApplied += 1;
  useOrchestrationSessionStore.setState((state) => {
    const landed = takeLanding(data.sessions);
    const sessions = keepUnchanged(state.sessions, data.sessions);
    if (landed) return { sessions, availability: 'ready', error: null, ...landedState(state, landed) };
    const selectedSessionId = activeSessionIdFromList(data.sessions, ownSelectionId)
      ?? activeSessionIdFromList(data.sessions, data.selectedSessionId);
    return {
      sessions,
      selectedSessionId,
      selectionRevision: revisionAfter(state, selectedSessionId),
      availability: 'ready',
      error: null,
    };
  });
}

async function saveSelection(selector: OrchestrationSessionSelector, generation: number, source: SelectionSource): Promise<void> {
  const listsBefore = listsApplied;
  try {
    // Read-only hosts keep their own last-used Session.
    const data = ensureSuccess(await (isReadOnlyHost() ? API.orchestrationSessions.list() : API.orchestrationSessions.select(selector)), 'Failed to select Session');
    if (generation !== operationGeneration) return;
    // A newer list (including a background creation) owns the rows. The click still owns the selection.
    const intended = data.sessions.find(session => session.id === selector.sessionId || session.name === selector.name);
    if (listsBefore === listsApplied) {
      retireRefreshes();
      applyList(data, intended?.id);
    } else if (intended) {
      // A link can name a Session missing from the rows being moved. Read its
      // current position without putting the old order back or reviving an archive.
      const current = useOrchestrationSessionStore.getState();
      if (!current.sessions.some(row => row.id === intended.id)) await current.refresh();
      if (generation === operationGeneration && activeSessionIdFromList(useOrchestrationSessionStore.getState().sessions, intended.id)) {
        useOrchestrationSessionStore.setState({ selectedSessionId: intended.id });
      }
    }
  } catch (error) {
    if (generation !== operationGeneration) return;
    if (source === 'create') {
      showActionError('Session created, but Pane could not save the selection', error);
      // Send can finish before the initial list. Fetch the missing rows without moving the selection.
      void useOrchestrationSessionStore.getState().refresh();
      return;
    }
    const message = error instanceof Error ? error.message : 'Failed to select Session';
    useOrchestrationSessionStore.setState({ availability: 'error', error: message, selectionError: message });
    throw error;
  } finally {
    if (pendingSelectionGeneration === generation) pendingSelectionGeneration = null;
  }
}

export const useOrchestrationSessionStore = create<OrchestrationSessionState>((set, get) => ({
  sessions: [],
  selectedSessionId: undefined,
  availability: 'idle',
  error: null,
  selectionError: null,
  selectionRevision: 0,
  personSelections: 0,
  opened: null,
  selectionVisits: {},
  hostRevision: 0,
  cursorSessionId: undefined,
  quietSessionId: undefined,
  landOn: (sessionId, options) => {
    landing = sessionId ? { kind: 'queued', sessionId, quiet: options?.quiet === true } : undefined;
  },
  landingArmed: () => landing?.kind === 'restoring' || landing?.kind === 'waiting',
  showKeptList: () => {
    const kept = takeKeptSessionList();
    if (!kept || get().availability !== 'idle') return false;
    // A press on a Session the kept list lacks (made while away) waits for the host's list, so no other Session is opened first.
    if (get().landingArmed() && !kept.sessions.some(session => session.id === landing?.sessionId)) return false;
    applyList(kept, kept.selectedSessionId);
    return true;
  },
  settleLanding: () => {
    if (landing?.kind === 'restoring') landing.kind = 'waiting';
    if (landing?.kind === 'held' && landing.until === null) landing.until = Date.now() + LANDING_HOLD_AFTER_RESTORE_MS;
  },
  invalidateHost: () => {
    landing = landing && landing.kind !== 'held' ? { ...landing, kind: 'restoring' } : undefined;
    operationGeneration += 1;
    retireRefreshes();
    pendingSelectionGeneration = null;
    preferredSessionId = undefined;
    loadPromise = null;
    loadSequence += 1;
    clearSessionViewCache();
    set(state => ({ sessions: [], selectedSessionId: undefined, cursorSessionId: undefined, quietSessionId: undefined, availability: 'idle', error: null, selectionError: null, selectionRevision: 0, selectionVisits: {}, hostRevision: state.hostRevision + 1 }));
  },

  showAtCursor: (sessionId) => {
    const state = get();
    const next = sessionId === state.selectedSessionId ? undefined : sessionId;
    if (state.cursorSessionId !== next) set({ cursorSessionId: next });
  },

  settle: async (sessionId, hostId, options) => {
    const intended = get().sessions.find(session => session.id === sessionId)
      ?? (options?.record?.id === sessionId ? options.record : undefined);
    if (!intended || isArchivedOrchestrationSession(intended)) {
      set({ cursorSessionId: undefined });
      return get().select({ sessionId });
    }
    landing = undefined;
    const generation = ++operationGeneration;
    pendingSelectionGeneration = generation;
    const resume = options?.resume !== false;
    const listsBefore = listsApplied;
    // What the cursor showed becomes the selection in the same render: the tile keeps it.
    set(state => ({ selectedSessionId: intended.id, cursorSessionId: undefined, quietSessionId: resume ? undefined : intended.id, selectionRevision: state.selectionRevision + 1, personSelections: state.personSelections + 1, opened: resume ? { sessionId: intended.id } : state.opened, availability: 'ready', error: null, selectionError: null }));
    try {
      const result = await openSessionView({ sessionId: intended.id, internalSessionId: intended.internalSessionId, hostId }, { select: true, resume });
      // `resume: false` leaves it to main (#1777 review F-2). The chat stops being quiet only when main
      // says this open started it (an auto-paused chat can still read as idle, so its status says
      // nothing), and only while this settle is still the newest operation (#1777 review F-5).
      if (!resume && result.chatStarted === true && generation === operationGeneration && get().quietSessionId === intended.id) set({ quietSessionId: undefined });
      // A list that landed meanwhile (a rename, an archive) is newer than this one: keep it.
      if (generation === operationGeneration && result.list && listsApplied === listsBefore) {
        retireRefreshes();
        applyList(result.list, intended.id);
      }
    } catch (error) {
      if (generation === operationGeneration) {
        const message = error instanceof Error ? error.message : 'Failed to select Session';
        set({ availability: 'error', error: message, selectionError: message });
        throw error;
      }
    } finally {
      if (pendingSelectionGeneration === generation) pendingSelectionGeneration = null;
    }
  },

  load: async () => {
    // Mounting the workspace after a click must not start a second initial
    // list load that supersedes the already-published selection intent.
    if (get().availability === 'ready' || pendingSelectionGeneration !== null) return;
    const orchestrationApi = getOrchestrationApi();
    if (!orchestrationApi) {
      set({ availability: 'unavailable', error: null });
      return;
    }
    if (loadPromise) return loadPromise;

    const generation = ++operationGeneration;
    const sequence = ++loadSequence;
    set({ availability: 'loading', error: null });
    const loading = (async () => {
      // Assign the shared promise before even a synchronous transport failure.
      await Promise.resolve();
      try {
        const data = ensureSuccess(await API.orchestrationSessions.list(), 'Failed to load Sessions');
        if (generation === operationGeneration && get().availability === 'loading') applyList(data, preferredSessionId);
      } catch (error) {
        if (generation === operationGeneration && get().availability === 'loading') {
          set({
            availability: 'error',
            error: error instanceof Error ? error.message : 'Failed to load Sessions',
          });
        }
      } finally {
        if (sequence === loadSequence) loadPromise = null;
      }
    })();
    loadPromise = loading;
    return loadPromise;
  },

  refresh: async (options) => {
    const orchestrationApi = getOrchestrationApi();
    if (!orchestrationApi) return;
    const generation = operationGeneration;
    const sequence = ++refreshSequence;
    const mayAdoptSelection = pendingSelectionGeneration === null;

    try {
      const data = ensureSuccess(await API.orchestrationSessions.list(), 'Failed to refresh Sessions');
      if (generation !== operationGeneration) return;
      // A newer list that already answered stays; this read may still have a selection to adopt from it.
      const outOfDate = sequence <= shownRefresh;
      if (outOfDate && !options?.adoptServerSelection) return;
      if (!outOfDate) {
        shownRefresh = sequence;
        listsApplied += 1;
      }
      set((state) => {
        const sessions = outOfDate ? state.sessions : keepUnchanged(state.sessions, data.sessions);
        const landed = takeLanding(sessions);
        if (landed) return { sessions, availability: state.availability === 'idle' ? 'ready' : state.availability, error: null, ...landedState(state, landed) };
        // Adopting starts from this desktop's own choice and falls back to the
        // host's last-used Session only when it has none.
        const selectedSessionId = options?.adoptServerSelection && mayAdoptSelection
          ? activeSessionIdFromList(sessions, state.selectedSessionId)
            ?? activeSessionIdFromList(sessions, preferredSessionId)
            ?? activeSessionIdFromList(sessions, data.selectedSessionId)
          : activeSessionIdFromList(sessions, state.selectedSessionId);
        return {
          sessions,
          selectedSessionId,
          selectionRevision: revisionAfter(state, selectedSessionId),
          selectionVisits: selectedSessionId && selectedSessionId !== state.selectedSessionId
            ? { ...state.selectionVisits, [selectedSessionId]: (state.selectionVisits[selectedSessionId] ?? 0) + 1 }
            : state.selectionVisits,
          selectionError: selectedSessionId !== state.selectedSessionId ? null : state.selectionError,
          availability: state.availability === 'idle' ? 'ready' : state.availability,
          error: null,
        };
      });
    } catch (error) {
      if (generation !== operationGeneration) return;
      if (sequence !== refreshSequence) {
        if (options?.throwOnError) throw error;
        return;
      }
      set((state) => ({
        error: error instanceof Error ? error.message : 'Failed to refresh Sessions',
        availability: state.availability === 'idle' ? 'error' : state.availability,
      }));
      if (options?.throwOnError) throw error;
    }
  },

  preferSelection: (sessionId) => {
    preferredSessionId = sessionId;
    // A list that loaded before the memory was read still shows the host's pick.
    const state = get();
    const remembered = activeSessionIdFromList(state.sessions, sessionId);
    const selectionRevision = revisionAfter(state, remembered);
    if (selectionRevision !== state.selectionRevision && state.availability === 'ready' && pendingSelectionGeneration === null) {
      set({ selectedSessionId: remembered, selectionRevision, selectionError: null });
    }
  },

  select: async (selector, source = 'person') => {
    const orchestrationApi = getOrchestrationApi();
    if (!orchestrationApi) throw new Error('Sessions are unavailable in this Pane runtime');
    const intended = get().sessions.find(session => session.id === selector.sessionId || session.name === selector.name);
    if (source === 'restore') {
      if (landingHolds(intended?.id ?? selector.sessionId)) return;
    } else {
      // A click replaces even a landing still waiting for its row.
      landing = undefined;
    }
    const generation = ++operationGeneration;
    pendingSelectionGeneration = generation;
    // The Session named by a link may not be listed yet; the sidebar follows it once it is.
    const openedId = source === 'person' ? intended?.id ?? selector.sessionId : undefined;
    set(state => ({
      selectionRevision: state.selectionRevision + 1,
      personSelections: state.personSelections + (source === 'person' ? 1 : 0),
      opened: openedId ? { sessionId: openedId } : state.opened,
      selectionError: null, cursorSessionId: undefined, quietSessionId: undefined,
      ...(intended && !isArchivedOrchestrationSession(intended) && {
        selectedSessionId: intended.id, availability: 'ready' as const, error: null,
        selectionVisits: { ...state.selectionVisits, [intended.id]: (state.selectionVisits[intended.id] ?? 0) + 1 },
      }),
    }));
    await saveSelection(selector, generation, source);
  },

  create: async (input, options) => {
    const orchestrationApi = getOrchestrationApi();
    if (!orchestrationApi) throw new Error('Sessions are unavailable in this Pane runtime');
    const sequence = ++createSequence;
    const { hostRevision, personSelections } = get();
    const stayed = options?.opens ?? (() => get().personSelections === personSelections);
    // New in a chosen group starts the Session inside it, so its agent reads the group's instructions from its first start.
    const groupId = input.groupId ?? chosenGroupIdNow() ?? undefined;
    const view = ensureSuccess(await API.orchestrationSessions.create(groupId ? { ...input, groupId } : input), 'Failed to create Session');
    if (get().hostRevision !== hostRevision) return { kind: 'host-changed' };
    const { id } = view.session;
    const sessions = [view.session, ...get().sessions.filter(session => session.id !== id)];
    listsApplied += 1;
    // A list read before the Session existed must not take its row away.
    retireRefreshes();
    if (sequence !== createSequence || !stayed()) {
      set({ sessions, availability: 'ready', error: null });
      void get().refresh();
      return { kind: 'listed', view };
    }
    // Publish the row and the selection together. Saving it replaces the post-create list read.
    const generation = ++operationGeneration;
    pendingSelectionGeneration = generation;
    landing = undefined;
    set(state => ({
      sessions, availability: 'ready', error: null, cursorSessionId: undefined,
      ...landedState(state, { sessionId: id, quiet: false }),
    }));
    void saveSelection({ sessionId: id }, generation, 'create');
    return { kind: 'opened', view };
  },

  switchProfile: async (sessionId, request) => {
    const result = ensureSuccess(await API.orchestrationSessions.switchProfile({ sessionId }, request), 'Pane could not switch the Session\'s profile.');
    set(state => ({ sessions: state.sessions.map(session => session.id === result.session.id ? result.session : session) }));
    return result;
  },
  reloadProfile: async (sessionId) => {
    const shown = get().sessions.find(session => session.id === sessionId);
    const record = ensureSuccess(await API.orchestrationSessions.reloadProfile({ sessionId }, shown && profileReloadRequest(shown)), 'Pane could not reload the Session\'s profile.');
    set(state => ({ sessions: state.sessions.map(session => session.id === record.id ? record : session) }));
    return record;
  },
  update: async (selector, input) => {
    const orchestrationApi = getOrchestrationApi();
    if (!orchestrationApi) throw new Error('Sessions are unavailable in this Pane runtime');
    const generation = ++operationGeneration;
    const record = ensureSuccess(await API.orchestrationSessions.update(selector, input), 'Failed to update Session');
    if (generation !== operationGeneration) return record;
    set((state) => ({
      sessions: state.sessions.map(session => session.id === record.id ? record : session),
      selectedSessionId: state.selectedSessionId === record.id && isArchivedOrchestrationSession(record)
        ? undefined
        : state.selectedSessionId,
      error: null,
    }));
    return record;
  },

  reorder: async (sessionIds) => {
    const orchestrationApi = getOrchestrationApi();
    if (!orchestrationApi) throw new Error('Sessions are unavailable in this Pane runtime');
    const generation = operationGeneration;
    const move = ++listsApplied;
    const listed = new Set(sessionIds);
    const previous = get().sessions.flatMap(session => listed.has(session.id) ? [session.id] : []);
    // A list read before this move must not briefly put the old order back.
    retireRefreshes();
    set(state => ({ sessions: moveWithinOwnPlaces(state.sessions, sessionIds, session => session.id) }));
    try {
      const data = ensureSuccess(await API.orchestrationSessions.reorder(sessionIds), 'Failed to save the Session order');
      if (generation !== operationGeneration || move !== listsApplied) return;
      retireRefreshes();
      listsApplied += 1;
      set(state => ({ sessions: data.sessions, selectedSessionId: activeSessionIdFromList(data.sessions, state.selectedSessionId) }));
    } catch (error) {
      if (generation === operationGeneration && move === listsApplied) {
        listsApplied += 1;
        set(state => ({ sessions: moveWithinOwnPlaces(state.sessions, previous, session => session.id) }));
      }
      throw error;
    }
  },
}));

keepSessionListsFrom(() => {
  const { sessions, selectedSessionId, availability } = useOrchestrationSessionStore.getState();
  return availability === 'ready' ? { sessions, selectedSessionId } : undefined;
});
useOrchestrationSessionStore.subscribe((state, previous) => {
  if (state.availability === 'ready' && (state.sessions !== previous.sessions || previous.availability !== 'ready')) noteSessionListShown();
});

/** The tab holding a Session's conversation, by the internal session its tabs belong to; undefined for a Pane. */
export function sessionConversationId(internalSessionId: string): string | undefined {
  const record = useOrchestrationSessionStore.getState().sessions.find(session => session.internalSessionId === internalSessionId);
  return record?.panelIds[record.agent];
}
