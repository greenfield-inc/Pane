import { create } from 'zustand';
import { API, type IPCResponse } from '../utils/api';
import { useConfigStore } from './configStore';
import { getActiveRemoteHostId } from '../../../shared/types/remoteDaemon';
import { LOCAL_MACHINE_ID } from '../../../shared/types/machineConnections';
import { readPaneLayout } from '../utils/paneLayoutMemory';
import { switchMark } from '../../../shared/switchMarks';
import type { Session } from '../types/session';
import type { ChatTabView } from '../../../shared/types/chatTab';
import type { SessionPanelLayout, ToolPanel } from '../../../shared/types/panels';
import type { OrchestrationSessionOpenResult, OrchestrationSessionOverview, OrchestrationSessionSummary, OrchestrationSessionView } from '../../../shared/types/orchestrationSession';

/**
 * What this window last read of a Session, so showing it again paints at once (T-87, B):
 * the view (record, internal session, agent tab), its tabs, the host's stored layout,
 * this desktop's remembered layout, and the chat's newest messages.
 *
 * Filled by one `peek` (the sidebar cursor passing over a Session this window holds
 * nothing for; read-only, starts nothing) or one `open` (the cursor settled, Enter, a
 * click; starts the chat's agent and revalidates). Live changes reach a shown Session
 * through the panel and chat events as before; `open` replaces the entry. Every id here
 * belongs to one host: when the window switches machine, what it held is set aside for that
 * machine, and shown again (to be read again) when the window comes back to it (D-658).
 */
export interface SessionViewEntry {
  view: OrchestrationSessionView<Session>;
  panels: ToolPanel[];
  /** The host's last-used layout (`panels:get-layout`). */
  layout: SessionPanelLayout | null;
  /** This desktop's own layout for the Session's internal Pane (`paneLayoutMemory`). */
  remembered: SessionPanelLayout | null;
  /** The agent's chat as last read, for priming its viewer; absent for a terminal agent. */
  chat?: ChatTabView;
  /** Read by `open` (the agent was started) rather than only peeked. */
  opened: boolean;
  /** When the host answered (performance.now()): a chat window read just now needs no second read. */
  readAt: number;
}

interface SessionViewCacheState {
  entries: Record<string, SessionViewEntry>;
}

export const useSessionViewCache = create<SessionViewCacheState>(() => ({ entries: {} }));

/** Sessions kept; the least recently read go first. A chat's messages are the bulk of an entry. */
const KEPT_SESSIONS = 30;

let generation = 0;
const peeks = new Map<string, Promise<SessionViewEntry | null>>();
const opens = new Map<string, Promise<OrchestrationSessionOpenResult<Session>>>();
/** Most recently read last. */
const order: string[] = [];

/**
 * Tab changes while a Session is held but not on screen (an agent opened a page, another
 * window closed a tab) or while its read is in flight: kept per internal Pane id and
 * applied to what the read returns, so a held Session never comes back with old tabs.
 */
type PanelChange = { kind: 'set'; panel: ToolPanel } | { kind: 'deleted'; panelId: string };
/** Per internal Pane id: the changes made while any read of it runs, kept until the last reader finishes. */
const changesDuringRead = new Map<string, { changes: PanelChange[]; readers: number }>();
/** Each read's place in the order reads started, so an older reply never replaces a newer one. */
let readSequence = 0;
/** Per Session: the sequence of the read whose entry is held, and whether that read was an open. */
const heldFrom = new Map<string, { sequence: number; opened: boolean }>();
let followingPanels = false;

function applyChanges(panels: ToolPanel[], changes: readonly PanelChange[]): ToolPanel[] {
  let next = panels;
  for (const change of changes) {
    if (change.kind === 'deleted') next = next.filter(panel => panel.id !== change.panelId);
    else next = next.some(panel => panel.id === change.panel.id)
      ? next.map(panel => (panel.id === change.panel.id ? change.panel : panel))
      : [...next, change.panel];
  }
  return next;
}

function panelChanged(internalSessionId: string, change: PanelChange): void {
  changesDuringRead.get(internalSessionId)?.changes.push(change);
  const state = useSessionViewCache.getState();
  const held = Object.entries(state.entries).filter(([, entry]) => entry.view.internalSession.id === internalSessionId);
  if (held.length === 0) return;
  const entries = { ...state.entries };
  for (const [sessionId, entry] of held) {
    const panels = applyChanges(entry.panels, [change]);
    // The agent tab's own record carries its readiness; a held view keeps it current too.
    const panel = change.kind === 'set' && change.panel.id === entry.view.panel.id ? change.panel : entry.view.panel;
    entries[sessionId] = { ...entry, panels, view: panel === entry.view.panel ? entry.view : { ...entry.view, panel } };
  }
  useSessionViewCache.setState({ entries });
}

function followPanels(): void {
  if (followingPanels) return;
  const events = window.electronAPI?.events;
  if (!events) return;
  followingPanels = true;
  events.onPanelCreated(panel => panelChanged(panel.sessionId, { kind: 'set', panel }));
  events.onPanelUpdated(panel => panelChanged(panel.sessionId, { kind: 'set', panel }));
  events.onPanelDeleted(({ sessionId, panelId }) => panelChanged(sessionId, { kind: 'deleted', panelId }));
}

/** Runs a read with every tab change made from its start kept for it. */
async function whileReading<T>(internalSessionId: string, read: (changes: () => readonly PanelChange[]) => Promise<T>): Promise<T> {
  followPanels();
  let log = changesDuringRead.get(internalSessionId);
  if (!log) { log = { changes: [], readers: 0 }; changesDuringRead.set(internalSessionId, log); }
  log.readers += 1;
  const shared = log;
  // Reads of the same Pane at once share the log; each applies what arrived after it started.
  const from = shared.changes.length;
  try {
    return await read(() => shared.changes.slice(from));
  } finally {
    shared.readers -= 1;
    if (shared.readers === 0 && changesDuringRead.get(internalSessionId) === shared) changesDuringRead.delete(internalSessionId);
  }
}

function touch(sessionId: string): string[] {
  const at = order.indexOf(sessionId);
  if (at >= 0) order.splice(at, 1);
  order.push(sessionId);
  return order.length > KEPT_SESSIONS ? order.splice(0, order.length - KEPT_SESSIONS) : [];
}

/**
 * Holds what a read returned, unless something newer is held: a peek never replaces what an
 * open read, and a reply never replaces one from a read that started after it.
 */
function store(sessionId: string, entry: SessionViewEntry, sequence: number): void {
  const current = heldFrom.get(sessionId);
  // An open replaces a peek, even one read later (a peek shown while an open waited on a restoring host).
  const openOverPeek = entry.opened && !current?.opened;
  if (current && cachedSessionView(sessionId) && ((current.sequence > sequence && !openOverPeek) || (current.opened && !entry.opened))) return;
  heldFrom.set(sessionId, { sequence, opened: entry.opened });
  const dropped = touch(sessionId);
  for (const id of dropped) heldFrom.delete(id);
  useSessionViewCache.setState(state => {
    const entries = { ...state.entries, [sessionId]: entry };
    for (const id of dropped) delete entries[id];
    return { entries };
  });
}

function responseData<T>(response: { success: boolean; data?: T; error?: string }, fallback: string): T {
  if (!response.success || response.data === undefined) throw new Error(response.error || fallback);
  return response.data;
}

/** Where a Session is shown: its id, its internal Pane's id (from the list), and the window's host. */
export interface SessionViewTarget {
  sessionId: string;
  internalSessionId: string;
  hostId: string | null | undefined;
}

/** This desktop's layout for the Session: held already, or read beside the host call. */
function rememberedLayout(target: SessionViewTarget): Promise<SessionPanelLayout | null> {
  const held = cachedSessionView(target.sessionId);
  if (held && held.view.internalSession.id === target.internalSessionId) return Promise.resolve(held.remembered);
  return readPaneLayout(target.hostId, target.internalSessionId);
}

function entryFrom(result: OrchestrationSessionOpenResult<Session>, remembered: SessionPanelLayout | null, opened: boolean, changes: readonly PanelChange[]): SessionViewEntry | null {
  if (!result.view) return null;
  const panels = applyChanges(result.panels, changes);
  const panel = panels.find(candidate => candidate.id === result.view?.panel.id) ?? result.view.panel;
  return { view: panel === result.view.panel ? result.view : { ...result.view, panel }, panels, layout: result.layout, remembered, chat: result.chat, opened, readAt: performance.now() };
}

/**
 * Each Session's overview (its Panes and their changes) as last read, so showing the
 * Session again paints it at once while the overview reads again in the background.
 */
const overviews = new Map<string, OrchestrationSessionOverview>();

export function cachedOverview(sessionId: string): OrchestrationSessionOverview | undefined {
  return overviews.get(sessionId);
}

/** The machine generation a read belongs to: an overview read on another machine is not kept. */
export function sessionViewGeneration(): number {
  return generation;
}

export function rememberOverview(sessionId: string, overview: OrchestrationSessionOverview, readGeneration: number): void {
  if (readGeneration !== generation) return;
  overviews.delete(sessionId);
  overviews.set(sessionId, overview);
  // As many as the Sessions held, the oldest first out.
  while (overviews.size > KEPT_SESSIONS) {
    const oldest = overviews.keys().next().value;
    if (oldest === undefined) break;
    overviews.delete(oldest);
  }
}

/** A machine's Session list as the window last showed it, and the Session it had selected. */
export interface KeptSessionList { sessions: OrchestrationSessionSummary[]; selectedSessionId: string | undefined }
/** What the window held of a machine's Sessions while it shows another one. */
interface SetAside { entries: Record<string, SessionViewEntry>; order: string[]; overviews: Map<string, OrchestrationSessionOverview>; list: KeptSessionList | undefined }
/** The Sessions store's list now; registered by it, which imports this module. */
let currentList: () => KeptSessionList | undefined = () => undefined;
export function keepSessionListsFrom(read: () => KeptSessionList | undefined): void {
  currentList = read;
}
/** The list set aside for the machine the window shows again, until the Sessions store takes it. */
let keptList: KeptSessionList | undefined;
/** The machine the Sessions store's list was drawn for: a switch can name the next machine before the list is cleared. */
let listMachine: string | undefined;
/** A list drawn before the window's config named any machine (at start): it is the first machine's. */
let listForNextMachine = false;
/** The Sessions store drew a list: it is the shown machine's. */
export function noteSessionListShown(): void {
  listMachine = shownMachine;
  listForNextMachine = shownMachine === undefined && configAtSwitch === undefined;
}
/** By machine id (LOCAL_MACHINE_ID for this computer). */
const setAside = new Map<string, SetAside>();
/** The machine whose Sessions the cache holds now; undefined from a switch until the window's config names the next one. */
let shownMachine: string | undefined;
/** The config the window had when it left a machine: the next machine is the one a newer config names. */
let configAtSwitch: unknown;

function machineOf(config: NonNullable<ReturnType<typeof useConfigStore.getState>['config']>): string {
  return getActiveRemoteHostId(config.remoteDaemon) ?? LOCAL_MACHINE_ID;
}

/**
 * The window's config names the machine it shows: what was set aside for that machine is held
 * again. Each entry counts as only peeked, so a tile that shows it at once still opens it, and
 * the open's answer replaces it. A Session read meanwhile keeps its newer entry.
 */
function showMachine(machineId: string): void {
  if (shownMachine === machineId) return;
  if (shownMachine !== undefined) clearSessionViewCache();
  shownMachine = machineId;
  if (listForNextMachine) listMachine = machineId;
  listForNextMachine = false;
  const kept = setAside.get(machineId);
  setAside.delete(machineId);
  if (!kept) return;
  keptList = kept.list;
  const current = useSessionViewCache.getState().entries;
  const entries: Record<string, SessionViewEntry> = {};
  for (const sessionId of kept.order) {
    const entry = kept.entries[sessionId];
    if (!entry || current[sessionId]) continue;
    entries[sessionId] = { ...entry, opened: false, readAt: 0 };
    heldFrom.set(sessionId, { sequence: 0, opened: false });
  }
  order.unshift(...kept.order.filter(sessionId => entries[sessionId] && !order.includes(sessionId)));
  for (const [sessionId, overview] of kept.overviews) if (!overviews.has(sessionId)) overviews.set(sessionId, overview);
  useSessionViewCache.setState({ entries: { ...entries, ...current } });
}

/** A host restore names the machine it is for before the window's config does: its views are held again now (D-658). */
export function showSessionViewsOf(machineId: string): void {
  showMachine(machineId);
}

function followConfig(config: ReturnType<typeof useConfigStore.getState>['config']): void {
  if (config && config !== configAtSwitch) showMachine(machineOf(config));
}
useConfigStore.subscribe(state => followConfig(state.config));
followConfig(useConfigStore.getState().config);

/** The window is leaving the machine it shows (a switch). What it held is set aside for that machine; replies still in flight are dropped. */
export function clearSessionViewCache(): void {
  const { entries } = useSessionViewCache.getState();
  // Only a list drawn for this machine is kept for it; one set aside for it and not drawn yet stays.
  const list = shownMachine === undefined ? undefined : (listMachine === shownMachine ? currentList() : undefined) ?? keptList;
  listMachine = undefined;
  listForNextMachine = false;
  if (shownMachine !== undefined && (order.length > 0 || list)) setAside.set(shownMachine, { entries, order: [...order], overviews: new Map(overviews), list });
  shownMachine = undefined;
  keptList = undefined;
  configAtSwitch = useConfigStore.getState().config;
  overviews.clear();
  generation += 1;
  peeks.clear();
  opens.clear();
  order.length = 0;
  heldFrom.clear();
  useSessionViewCache.setState({ entries: {} });
}

/**
 * The Session list the window showed when it last left the machine it shows again, once: a host
 * switch's restore draws it at once, and the host's own list replaces it (D-658).
 */
export function takeKeptSessionList(): KeptSessionList | undefined {
  const list = keptList;
  keptList = undefined;
  return list;
}

export function cachedSessionView(sessionId: string): SessionViewEntry | undefined {
  return useSessionViewCache.getState().entries[sessionId];
}

/**
 * Reads a Session to show it under the sidebar cursor: one read-only `peek` (and this
 * desktop's remembered layout beside it), never for a Session already held, at most one
 * at a time per Session. Resolves null when there is nothing to show yet.
 */
export function peekSessionView(target: SessionViewTarget): Promise<SessionViewEntry | null> {
  const { sessionId } = target;
  const held = cachedSessionView(sessionId);
  if (held) return Promise.resolve(held);
  const pending = peeks.get(sessionId) ?? opens.get(sessionId)?.then(() => cachedSessionView(sessionId) ?? null);
  if (pending) return pending;
  return readPeek(target);
}

/** One `peek` read of the Session, stored as a held (not opened) entry. */
function readPeek(target: SessionViewTarget): Promise<SessionViewEntry | null> {
  const { sessionId } = target;
  const started = generation;
  const sequence = ++readSequence;
  switchMark('session:peek', { sessionId });
  const peek = whileReading(target.internalSessionId, async changes => {
    const [response, remembered] = await Promise.all([API.orchestrationSessions.peek({ sessionId }), rememberedLayout(target)]);
    const result = responseData(response, 'Failed to show Session');
    if (started !== generation) return null;
    // Nothing to show yet (no agent tab): the next visit peeks again, and settling creates it.
    const entry = entryFrom(result, remembered, false, changes());
    if (entry) store(sessionId, entry, sequence);
    return cachedSessionView(sessionId) ?? entry;
  }).finally(() => { if (peeks.get(sessionId) === peek) peeks.delete(sessionId); });
  peeks.set(sessionId, peek);
  return peek;
}

/**
 * Opens a Session for real: one `open` call that reads everything `peek` does, starts
 * its chat's agent and, with `select`, saves the selection. The entry it returns replaces
 * the held one. Calls for the same Session while one is in flight share it.
 */
/** How a Session is opened: whether it is saved as selected, and whether a paused chat resumes. */
export interface SessionViewOpenOptions {
  select?: boolean;
  resume?: boolean;
}

export function openSessionView(target: SessionViewTarget, { select = false, resume = true }: SessionViewOpenOptions = {}): Promise<OrchestrationSessionOpenResult<Session>> {
  const { sessionId } = target;
  const pending = opens.get(sessionId);
  // A selecting open is never folded into a reading one: it saves something the other does not.
  if (pending && !select) return pending;
  const started = generation;
  const sequence = ++readSequence;
  switchMark('session:open', { sessionId });
  const open = whileReading(target.internalSessionId, async changes => {
    const [response, remembered] = await Promise.all([openOnceConnected(target, { select, resume }), rememberedLayout(target)]);
    const result = responseData(response, 'Failed to open Session');
    if (started === generation) {
      const entry = entryFrom(result, remembered, true, changes());
      if (entry) store(sessionId, entry, sequence);
    }
    return result;
  }).finally(() => { if (opens.get(sessionId) === open) opens.delete(sessionId); });
  opens.set(sessionId, open);
  return open;
}

/** How long an open made while the window's host restores waits for it to be connected. */
const CONNECTED_WAIT_MS = 20_000;

/** Settles when the window's host connection says connected, or after `timeoutMs`. */
function connectedOrTimeout(timeoutMs: number): Promise<void> {
  const remote = window.electronAPI?.remoteDaemon;
  return new Promise(resolve => {
    let stop: (() => void) | undefined;
    const done = () => { clearTimeout(timer); stop?.(); resolve(); };
    const timer = setTimeout(done, timeoutMs);
    stop = remote?.onConnectionStateChanged?.(state => { if (state.status === 'connected') done(); });
    void remote?.getConnectionState?.().then(answer => { if (answer.data?.status === 'connected') done(); }, () => undefined);
  });
}

/**
 * `open` refuses while the window's host is still restoring after a switch (it saves a selection
 * and may start an agent): the Session shows from a read-only peek meanwhile, and opens once the
 * host is connected (T-116 D-20, a window that just switched machines).
 */
async function openOnceConnected(target: SessionViewTarget, options: { select: boolean; resume: boolean }): Promise<IPCResponse<OrchestrationSessionOpenResult<Session>>> {
  try {
    return await API.orchestrationSessions.open({ sessionId: target.sessionId }, options);
  } catch (error) {
    // Refused while the host restores (`ERR_REMOTE_OFFLINE` in the IPC error's text).
    if (!(error instanceof Error && error.message.includes('ERR_REMOTE_OFFLINE'))) throw error;
    if (!cachedSessionView(target.sessionId) && !peeks.has(target.sessionId)) void readPeek(target).catch(() => undefined);
    await connectedOrTimeout(CONNECTED_WAIT_MS);
    return API.orchestrationSessions.open({ sessionId: target.sessionId }, options);
  }
}

/** Whether an open for this Session is in flight. */
export function isOpening(sessionId: string): boolean {
  return opens.has(sessionId);
}

/** The desktop remembered another layout for a Session's Pane (it changed tabs or splits). */
export function rememberCachedLayout(internalSessionId: string, layout: SessionPanelLayout | null): void {
  const state = useSessionViewCache.getState();
  const found = Object.entries(state.entries).find(([, entry]) => entry.view.internalSession.id === internalSessionId);
  if (!found || found[1].remembered === layout) return;
  const [sessionId, entry] = found;
  useSessionViewCache.setState({ entries: { ...state.entries, [sessionId]: { ...entry, remembered: layout } } });
}

/** A shown Session's tabs as its workspace left them, so the next visit starts from them. */
export function rememberCachedPanels(internalSessionId: string, panels: ToolPanel[] | undefined): void {
  if (!panels) return;
  const state = useSessionViewCache.getState();
  const held = Object.entries(state.entries).filter(([, entry]) => entry.view.internalSession.id === internalSessionId && entry.panels !== panels);
  if (held.length === 0) return;
  const entries = { ...state.entries };
  for (const [sessionId, entry] of held) entries[sessionId] = { ...entry, panels };
  useSessionViewCache.setState({ entries });
}

/** A newer record (a rename, a pin) or chat window for a held Session. */
export function updateCachedSession(sessionId: string, patch: Partial<Pick<SessionViewEntry, 'view' | 'chat' | 'panels'>>): void {
  const state = useSessionViewCache.getState();
  const entry = state.entries[sessionId];
  if (!entry) return;
  useSessionViewCache.setState({ entries: { ...state.entries, [sessionId]: { ...entry, ...patch } } });
}
