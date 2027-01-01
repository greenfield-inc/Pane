import { existsSync, mkdirSync, realpathSync, statSync } from 'fs';
import { copyFile, mkdir, rename, rm, writeFile } from 'fs/promises';
import os from 'os';
import { randomUUID } from 'crypto';
import path from 'path';
import { PaneError, reasonOf } from '../../../shared/paneError';
import type { BrowserPageSize, BrowserPanelState, ToolPanel } from '../../../shared/types/panels';
import type { DeviceDriver } from '../../../shared/types/devices';
import { DEFAULT_BROWSER_SETTINGS, type BrowserLoginUse, type BrowserSettings, type StoppedSignIn } from '../../../shared/types/browser';
import { agentLabel } from '../../../shared/agents';
import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema, type JsonValue } from '../../../shared/validation/boundaryDecoder';
import { isRemotePaneCommand, ownerDevicePaneCaller, paneCommandCaller, paneCommandSignal, teammatePaneCaller, type PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import { DeviceDriverGate } from '../services/devices/deviceDriverGate';
import { teammateSecretRefusal, paneSecretKey, type PaneLoginUse } from '../../../shared/types/paneSecrets';
import { loginUseLog, paneSecretStore, type FillSites } from '../services/paneSecrets';
import { PageDriver, WAIT_DEFAULT_MS, WAIT_MAX_MS, parseChord, type BrowserPageContents, type FileChooser, type LoginToFill, type PendingDialog, type ScreencastSettings } from '../services/browser/pageDriver';
import type { BrowserFrame, BrowserFrameAnswer, BrowserInput, BrowserTabView } from '../../../shared/types/browserStream';
import { READ_VERBS, runVerb, type VerbOutcome, type VerbRequest } from '../services/browser/pageVerbs';
import { browserSignIn, type BrowserCookies } from '../services/browser/browserSignIn';
import { BrowserHolds, type ViewerKind, type WatchLimits } from '../services/browser/browserHolds';

/**
 * Where the browser tools find tabs and pages. Main's default reads the panel store and the page
 * map the renderer fills on dom-ready; tests pass their own.
 */
export interface BrowserHost {
  /** The browser tabs of a Pane, in tab order. */
  tabs(paneId: string): ToolPanel[];
  tab(panelId: string): ToolPanel | undefined;
  /** Opens a browser tab in a split beside the caller, owned by it; never raises the window. */
  open(paneId: string, url: string, callerPanelId: string | undefined): Promise<ToolPanel>;
  close(tab: ToolPanel): Promise<void>;
  /** Writes the tab's state (the driver chip and its URL). */
  update(tab: ToolPanel, state: BrowserPanelState): Promise<void>;
  /** The tab's live page on this machine, the newest one the renderer registered. */
  page(panelId: string): BrowserPageContents | undefined;
  /** Whether this Pane has a window that can show a tab (headless hosts have none). */
  hasWindow(): boolean;
  /**
   * Whether the window mounts this computer's held tabs now. True once its renderer said so; false
   * with no window and while the window shows another computer; undefined while a window's
   * renderer has not said yet (the app is starting, the window reloads).
   */
  windowMountsTabs(): boolean | undefined;
  /** The window can mount the tab again: main closes the page it hosted for it, and the tab's own view reloads from its URL. */
  release(panelId: string): void;
  /**
   * Main loads the tab's page itself, in a hidden window, and returns it at once (it may still be
   * loading). The page is the tab's page until its hold ends; the window shows it as a stream.
   * Undefined when the tab is gone.
   */
  mount(tab: ToolPanel): BrowserPageContents | undefined;
  /** Whether main hosts the tab's page itself, in a hidden window (`mount`, or a host with no window). */
  hosts(panelId: string): boolean;
  /** Where a Pane's screenshots go: its scratch folder, deleted with the Pane. */
  shotsDirectory(paneId: string): Promise<string>;
  /**
   * A hidden window holding the tab's page (a host with no window) takes `size`, or its default
   * size. Only through sizeWindow: a resize during a capture of the page is lost.
   */
  sizeHidden(panelId: string, size: BrowserPageSize | undefined): void;
  /** Shows the agent's cursor where it clicked, in the tab. */
  showCursor(panelId: string, x: number, y: number): void;
  /** This computer's name, as other screens show it ("on studio-mac"). */
  name(): string;
  /** A folder for files a person on another screen gives a page, deleted when `page` closes. */
  uploadsFor(page: BrowserPageContents): Promise<string>;
  /**
   * The tabs whose pages stay alive while hidden: agents hold them (P4) or screens watch them.
   * `painting` are the ones another device watches, so a hidden page there keeps drawing.
   */
  setHeld(tabIds: readonly string[], painting: readonly string[]): void;
  /** Hears a tab closing for good or a Pane archived: agents whose tab is gone stop holding pages. */
  onGone(listener: () => void): void;
  /**
   * Hears that a tab's page saw the person type through a path Electron reports no input event for
   * (IME, composition or a paste into contenteditable). No text comes with it, only the tab.
   */
  onPageInput(listener: (panelId: string) => void): () => void;
  /** A call runs on the tab: a hidden page paints while it does, so screenshots are current. */
  setBusy(panelId: string, busy: boolean): void;
  /** Calls `listener` for each download a page in a browser tab starts, before anything is saved. */
  onDownload(listener: (download: TabDownload) => void): void;
  /** Where the person's own downloads go: their Downloads folder. */
  personDownloads(): string;
  /** Where downloads an agent's call caused go: the Pane's scratch folder, deleted with the Pane. */
  agentDownloads(paneId: string): Promise<string>;
  /** Calls `listener` when a tab stops a sign-in that refuses to run inside apps (Google, AWS). */
  onSignInRefused(listener: (panelId: string, signIn: StoppedSignIn) => void): void;
  /** Shows the download's notice in the tab ("Downloaded <name> · Show in folder"); `agent` names the agent whose call caused it. */
  showDownload(panelId: string, file: string, agent?: string): void;
  /** Shows "Claude filled bank/PIN on https://bank.example" in the tab. */
  showLogin(panelId: string, login: BrowserLoginUse): void;
  /** The tab whose page opened this one as a sign-in popup, still linked to it. */
  openerTab(panelId: string): string | undefined;
}

/** Secrets, as browser_fill reads and records them. Main's default is this computer's Pane secrets. */
export interface BrowserLogins {
  /** Where it may be filled, or null when no secret of that name is listed. */
  sites(project: string, name: string): FillSites | null;
  read(project: string, name: string): Promise<{ value: string } & FillSites>;
  record(use: PaneLoginUse): Promise<void>;
}

/** Only where the secret may go, so its value stays out of the request. */
function places({ sites, anySite }: FillSites): FillSites {
  return anySite ? { sites, anySite } : { sites };
}

const savedLogins: BrowserLogins = {
  sites: (project, name) => paneSecretStore().fillSites(project, name),
  read: (project, name) => paneSecretStore().readLogin(project, name),
  record: use => loginUseLog().record(use),
};

/** A download a page started (Electron's will-download on the browser tabs' store). */
export interface TabDownload {
  /** The page that started it. */
  pageId: number;
  /** The tab that page shows in; undefined for a sign-in popup's own window. */
  tabId: string | undefined;
  /** The name the site suggests. */
  filename: string;
  /** Saves the file at `file`, with no dialog. Only during the onDownload listener call. */
  saveAs(file: string): void;
  /** True once the file is complete; false when it failed or was cancelled. */
  finished: Promise<boolean>;
}

/** One tab as browser_tabs lists it (the contract's browserTab). */
interface TabSummary { id: string; url: string; title: string; openedBy: string; yours: boolean; driving?: string; showing: boolean; held: boolean; asleep: boolean; watching: ViewerKind[]; size?: BrowserPageSize; dialog?: PendingDialog; downloads?: string[] }
/** What an action on a tab returns (the contract's browserActionResult). */
/** What a browser tool returns (the contract's browser*Result schemas). */
interface ToolResult { ok: true; tab: string; url?: string; title?: string; dialog?: PendingDialog; fileChooser?: FileChooser; note?: string; snapshot?: string; truncated?: boolean; value?: JsonValue; path?: string; mimeType?: 'image/png'; width?: number; height?: number; reused?: boolean; next?: string }

/** What the browser tools read from the app: the caller's Pane and Settings > Browser. */
export interface BrowserServices {
  sessionManager: {
    getSession(paneId: string): { name: string; worktreePath?: string; archived?: boolean } | undefined;
    getAllSessions(): { id: string; name: string }[];
  };
  databaseService: { getActivePanels(type: 'browser'): ToolPanel[] };
  cookies: BrowserCookies;
  configManager: { getConfig(): { browser?: Partial<BrowserSettings> } };
}

/** A tool call, checked: the tab it names and the verb to run there. */
interface ToolCall { tab: string | undefined; request: VerbRequest }

/** Who called: the agent's Pane and tab. */
interface BrowserCaller { paneId: string; panelId?: string; worktree?: string }

/** The person drives until this long after their last touch on a page an agent was driving. */
export const TOUCH_HOLD_MS = 750;
/** Password-like and key files browser_upload never sends. */
const CREDENTIAL_FILE = /(^\.env(\..*)?$)|(\.(pem|key|p12|pfx|kdbx)$)|(^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$)|(^\.(npmrc|netrc|pypirc|git-credentials|pgpass)$)|(^credentials(\.json)?$)/i;

const tabField = boundary.optional(boundary.string);
const refField = boundary.optional(boundary.string);
const schemas = {
  open: boundary.object({ url: boundary.string }),
  tabs: boundary.object({}),
  close: boundary.object({ tab: tabField }),
  snapshot: boundary.object({ tab: tabField }),
  screenshot: boundary.object({ tab: tabField, fullPage: boundary.optional(boundary.boolean) }),
  click: boundary.object({ tab: tabField, ref: refField, x: boundary.optional(boundary.number), y: boundary.optional(boundary.number), button: boundary.optional(boundary.enumeration('left', 'right', 'middle')), double: boundary.optional(boundary.boolean) }),
  type: boundary.object({ tab: tabField, ref: boundary.string, text: boundary.string, clear: boundary.optional(boundary.boolean), submit: boundary.optional(boundary.boolean) }),
  fill: boundary.object({ tab: tabField, ref: boundary.string, project: boundary.string, name: boundary.string, confirmSite: boundary.optional(boundary.boolean) }),
  press: boundary.object({ tab: tabField, key: boundary.string, ref: refField }),
  select: boundary.object({ tab: tabField, ref: boundary.string, values: boundary.array(boundary.string) }),
  scroll: boundary.object({ tab: tabField, ref: refField, dx: boundary.optional(boundary.number), dy: boundary.optional(boundary.number) }),
  navigate: boundary.object({ tab: tabField, url: boundary.optional(boundary.string), back: boundary.optional(boundary.boolean), forward: boundary.optional(boundary.boolean), reload: boundary.optional(boundary.boolean) }),
  wait: boundary.object({ tab: tabField, text: boundary.optional(boundary.string), url: boundary.optional(boundary.string), ref: refField, timeoutMs: boundary.optional(boundary.number) }),
  dialog: boundary.object({ tab: tabField, accept: boundary.optional(boundary.boolean), dismiss: boundary.optional(boundary.boolean), text: boundary.optional(boundary.string) }),
  evaluate: boundary.object({ tab: tabField, expression: boundary.string, ref: refField }),
  upload: boundary.object({ tab: tabField, ref: refField, paths: boundary.array(boundary.string) }),
};

function decode<Value>(verb: string, value: PaneCommandValue, schema: BoundarySchema<Value>): Value {
  try {
    return decodeBoundary(value ?? {}, schema);
  } catch (cause) {
    throw new PaneError('ERR_BROWSER_INVALID_REQUEST', `The browser ${verb} request is malformed: ${reasonOf(cause)}. Nothing ran.`, `See \`runpane help browser ${verb}\`.`);
  }
}

function invalid(text: string, next: string): PaneError {
  return new PaneError('ERR_BROWSER_INVALID_REQUEST', `${text} Nothing ran.`, next);
}

const driverSchema = boundary.optional(boundary.union(
  boundary.object({ by: boundary.literal('agent'), agent: boundary.string }),
  boundary.object({ by: boundary.literal('person'), agentWaiting: boundary.optional(boundary.string) }),
));
const pageSizeSchema = boundary.object({ width: boundary.number, height: boundary.number, mobile: boundary.boolean, scale: boundary.optional(boundary.number) });
const tabStateSchema = boundary.object({ currentUrl: boundary.optional(boundary.string), isPopup: boundary.optional(boundary.boolean), signInPopup: boundary.optional(boundary.literal(true)), driver: driverSchema, pageSize: boundary.optional(pageSizeSchema), agentUse: boundary.optional(boundary.enumeration('used', 'typed')) });
/** What a screen showing a tab reports (`browser:watch`); null when it stops showing it. */
const watchReportSchema = boundary.optional(boundary.object({
  kind: boundary.enumeration('desktop', 'phone', 'web'),
  onScreen: boundary.boolean,
  width: boundary.number,
  height: boundary.number,
  scale: boundary.optional(boundary.number),
}));
const inputSchema: BoundarySchema<BrowserInput[]> = boundary.array(boundary.union(
  boundary.object({ kind: boundary.literal('mouse'), action: boundary.enumeration('move', 'down', 'up'), x: boundary.number, y: boundary.number, button: boundary.enumeration('none', 'left', 'middle', 'right'), clicks: boundary.number, modifiers: boundary.number }),
  boundary.object({ kind: boundary.literal('wheel'), x: boundary.number, y: boundary.number, dx: boundary.number, dy: boundary.number }),
  boundary.object({ kind: boundary.literal('touch'), action: boundary.enumeration('start', 'move', 'end'), x: boundary.number, y: boundary.number }),
  boundary.object({ kind: boundary.literal('zoom'), step: boundary.enumeration('in', 'out', 'reset') }),
  boundary.object({ kind: boundary.literal('pinch'), x: boundary.number, y: boundary.number, factor: boundary.number }),
  boundary.object({ kind: boundary.literal('key'), key: boundary.string, modifiers: boundary.number }),
  boundary.object({ kind: boundary.literal('text'), text: boundary.string }),
  boundary.object({ kind: boundary.literal('navigate'), url: boundary.string }),
  boundary.object({ kind: boundary.literal('history'), go: boundary.enumeration('back', 'forward', 'reload') }),
  boundary.object({ kind: boundary.literal('dialog'), accept: boundary.boolean, text: boundary.optional(boundary.string) }),
  boundary.object({ kind: boundary.literal('files'), files: boundary.array(boundary.object({ name: boundary.string, data: boundary.string })) }),
  boundary.object({ kind: boundary.literal('files-cancel') }),
));
/** Agent calls that put text into a page, which its URL doesn't hold (BrowserPanelState.agentUse). */
const TYPING_VERBS: ReadonlySet<VerbRequest['verb']> = new Set(['type', 'fill', 'select', 'upload']);
/** Keys that only move focus or the caret, or change no page text. */
const NON_TYPING_KEYS: ReadonlySet<string> = new Set([
  'Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Dead', 'Unidentified', 'Process',
  'Tab', 'Escape', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown',
]);
/** Keys that edit text although they type no printable character. */
const EDITING_KEYS: ReadonlySet<string> = new Set(['Backspace', 'Delete', 'Enter']);
/**
 * Whether a key with CDP modifier bits (Alt 1, Ctrl 2, Meta 4, Shift 8) types or edits text.
 * Ctrl and Meta chords are commands; Ctrl+Alt may be a layout's AltGraph, which types characters.
 */
function keyTypesText(key: string, modifiers: number): boolean {
  if (EDITING_KEYS.has(key)) return true;
  const char = key === 'Space' ? ' ' : key;
  if (NON_TYPING_KEYS.has(char) || [...char].length !== 1) return false;
  if (char === ' ') return (modifiers & 7) === 0;
  return (modifiers & 6) === 0 || (modifiers & 7) === 3;
}
/** Whether a person's input can put text into the page, so its tab counts as holding typed text. */
function typesText(input: BrowserInput): boolean {
  if (input.kind === 'text') return input.text.length > 0;
  if (input.kind !== 'key') return false;
  return keyTypesText(input.key, input.modifiers);
}
/** Whether an agent's browser_press key types or edits text, so a navigation key doesn't protect the tab. */
function pressTypesText(chord: string): boolean {
  const { key, modifiers } = parseChord(chord);
  return keyTypesText(key, modifiers);
}
/** Whether a successful call leaves text in its page (BrowserPanelState.agentUse). */
function requestTypesText(request: VerbRequest): boolean {
  return request.verb === 'press' ? pressTypesText(request.key) : TYPING_VERBS.has(request.verb);
}
/** The part of an Electron input event that says whether the person's key may have changed page text. */
interface PageInputSignal { type: string; key?: string; control?: boolean; meta?: boolean; shift?: boolean }
/**
 * Whether a page input event from the person's own keyboard may have edited text. Electron reports
 * most text as `char`, but Delete, Backspace, Enter and paste chords arrive as raw key downs.
 */
function pageInputChangesText(input: PageInputSignal): boolean {
  if (input.type === 'char') return true;
  if (input.type !== 'rawKeyDown' && input.type !== 'keyDown') return false;
  if (input.key === 'Backspace' || input.key === 'Delete' || input.key === 'Enter') return true;
  if (input.key === 'Insert') return input.shift === true;
  const paste = process.platform === 'darwin' ? input.meta === true : input.control === true;
  return input.key?.toLowerCase() === 'v' && paste;
}
/** How long a frame read waits on the host for a newer frame before answering "unchanged". */
const FRAME_WAIT_MS = 1_000;
/** The screencast stops this long after the last frame read. */
const STREAM_IDLE_MS = 10_000;
/** How long after a load or resize the page settles before the screens get a still of it. */
const STILL_SETTLE_MS = 300;
/** How often Pane asks for a size the page answers it does not have: the system may refuse its window that size. */
const FILL_TRIES = 3;
/** JPEG quality of streamed frames (T3 Code's default). */
const FRAME_QUALITY = 70;
/** This run of Pane: page ids start again at 1 when it restarts, so screens see `<run>-<id>`. */
const HOST_RUN = randomUUID();
/** How long a batch of a screen's input may take before the host answers that it didn't land. */
const INPUT_MS = 15_000;
/** How long other screens show that a secret was filled. Settings > Secrets keeps the record. */
const LOGIN_SHOWN_MS = 60_000;
/** How long a state read waits for a change before answering with the same state. */
const VIEW_WAIT_MS = 10_000;
/** Files a person sends one page's picker in one batch, at most (base64 grows it by a third). */
const PERSON_UPLOAD_BYTES = 10 * 1_048_576;
/** Electron's cursor names that differ from CSS's. */
const CSS_CURSOR = new Map([['pointer', 'default'], ['hand', 'pointer'], ['nodrop', 'no-drop'], ['custom', 'default'], ['column-resize', 'col-resize']]);
/** A controlling screen's size must hold this long before the page follows it. */
const RESIZE_SETTLE_MS = 250;
/** The smallest and largest page a viewer may ask for, in CSS pixels. */
const PAGE_MIN = 100;
const PAGE_MAX = { width: 3840, height: 2160 };

function tabState(tab: ToolPanel): BrowserPanelState {
  const state = decodeOptionalBoundary(tab.state.customState, tabStateSchema);
  return state ? { ...state } : {};
}

/** Only http and https pages load for an agent. */
function checkedWebUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new PaneError('ERR_BROWSER_URL_REFUSED', `"${raw}" is not a URL. Nothing ran.`, 'Pass a full http or https URL, such as http://localhost:3000.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PaneError('ERR_BROWSER_URL_REFUSED', `Agents may only load http and https pages, and ${url.protocol} is neither. Nothing ran.`, 'Pass an http or https URL. To show the person a local file, use panels_open.');
  }
  return url.toString();
}

/** A worktree file browser_upload may send: inside the worktree, a real file, and not a credential. */
function checkedUploadPath(worktree: string | undefined, raw: string): string {
  if (!worktree) throw new PaneError('ERR_BROWSER_PATH_REFUSED', 'This Pane has no worktree to upload files from. Nothing ran.', 'Run the agent in a Pane with a worktree.');
  let root: string;
  let file: string;
  try {
    root = realpathSync(worktree);
    file = realpathSync(path.resolve(worktree, raw));
  } catch {
    throw new PaneError('ERR_BROWSER_PATH_REFUSED', `${raw} does not exist in this Pane's worktree. Nothing ran.`, 'Pass the path of a file inside your worktree.');
  }
  const relative = path.relative(root, file);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new PaneError('ERR_BROWSER_PATH_REFUSED', `${raw} is outside this Pane's worktree, and browser_upload sends only worktree files. Nothing ran.`, 'Copy the file into your worktree first if the person agrees it may be uploaded.');
  }
  const parts = relative.split(path.sep);
  if (parts.some(part => part === '.ssh' || part === '.gnupg' || part === '.aws') || CREDENTIAL_FILE.test(path.basename(file))) {
    throw new PaneError('ERR_BROWSER_PATH_REFUSED', `${raw} looks like a credential (a .env file, a key, or something under .ssh), and browser_upload never sends one. Nothing ran.`, 'Upload a different file, or ask the person to upload this one themselves.');
  }
  if (!statSync(file).isFile()) throw new PaneError('ERR_BROWSER_PATH_REFUSED', `${raw} is not a file. Nothing ran.`, 'Pass the path of a file.');
  return file;
}

/**
 * Holds: how many tabs one agent keeps alive while hidden, and for how long without an action
 * (D-126); how many tabs the person's screens keep alive, for how long after the last one leaves,
 * and when a screen that stopped reporting counts as gone (D-134). Deadlines: the longest a
 * screenshot, and any other call past its own wait, may take before the agent hears why.
 */
export interface BrowserHoldSettings {
  limit: number; idleMs: number;
  /** How long a tab with typed text stays without an agent action. Defaults to 60 minutes. */
  typedIdleMs?: number;
  sweepMs: number; watch: WatchLimits; screenshotMs: number; callMs: number;
  /** How long a page stays awake after an agent's last call on it, before it idles again. */
  activeMs: number;
  /** How long a call waits for the window to mount a page before main mounts it itself. */
  pageWaitMs: number;
}
const DEFAULT_HOLDS: BrowserHoldSettings = { limit: 4, idleMs: 15 * 60_000, typedIdleMs: 60 * 60_000, sweepMs: 5_000, watch: { limit: 8, graceMs: 15 * 60_000, typedGraceMs: 60 * 60_000, silentMs: 15_000 }, screenshotMs: 15_000, callMs: 45_000, activeMs: 30_000, pageWaitMs: 5_000 };

/**
 * The browser tools (docs/BROWSER_AGENTS.md): agents read and act on the browser tabs of their own
 * Pane through `runpane:browser:*`. Writes run through the driver gate keyed by tab, so the person
 * sees who drives and can take over; calls on different tabs never wait on each other. Returns what
 * stops the holds' sweep.
 */

export function registerBrowserHandlers(services: BrowserServices, commandRegistry: PaneCommandRegistry, host: BrowserHost, settingsOverride: Partial<BrowserHoldSettings> = {}, logins: BrowserLogins = savedLogins): () => void {
  const holdSettings = { ...DEFAULT_HOLDS, ...settingsOverride };
  const pages = new Map<number, PageDriver>();
  /** Pages a lightweight typing listener watches, for tabs no agent has driven yet. */
  const typingPages = new Set<number>();
  /** How many documents each page has loaded since Pane began driving it, so a typing call knows it left the page. */
  const documents = new Map<number, number>();
  /** Tabs another device watches: their pages keep painting and running while hidden here. */
  const remotelyWatched = (): string[] => holds.held().filter(tabId => holds.viewers(tabId).some(viewer => viewer.kind !== 'host' && viewer.onScreen));
  const holds = new BrowserHolds({ limit: holdSettings.limit, idleMs: holdSettings.idleMs, typedIdleMs: holdSettings.typedIdleMs, watch: holdSettings.watch, onChange: held => host.setHeld(held, remotelyWatched()) });
  // The page's preload reports IME, composition and contenteditable input that Electron's own
  // input-event never shows; it sends no text, only that an edit happened. Input the driver is
  // sending (an agent's call, or a screen's forwarded batch) is marked by those paths instead.
  const stopPageInput = host.onPageInput(tabId => {
    const page = host.page(tabId);
    const driver = page ? pages.get(page.id) : undefined;
    if (driver?.isAgentInput() || driver?.isForwardedInput()) return;
    if (host.tab(tabId)) holds.markTyped(tabId);
  });
  /** Whether this Pane had a window when the held tabs were last handed over. */
  let hadWindow = host.hasWindow();
  const sweep = () => {
    holds.sweep(
      // An agent is gone once its tab closed or its Pane was archived.
      agent => { const tab = host.tab(agent); return tab !== undefined && services.sessionManager.getSession(tab.sessionId)?.archived !== true; },
      // A dialog waiting for an answer counts as action.
      tabId => { const page = host.page(tabId); return page !== undefined && pages.get(page.id)?.pendingDialog !== undefined; },
      // The person closed the tab, or archived its Pane: it holds nothing and counts toward no limit.
      tabId => { const tab = host.tab(tabId); return tab !== undefined && services.sessionManager.getSession(tab.sessionId)?.archived !== true; },
    );
    // The window closed or came back: the live pages move between it and hidden windows, so they
    // are handed over again (each reloads once from its URL).
    if (host.hasWindow() !== hadWindow) {
      hadWindow = host.hasWindow();
      // Tabs only this window showed go with it; agent-held and remotely watched pages move.
      if (!hadWindow) holds.forgetScreensOfKind('host');
      host.setHeld(holds.held(), remotelyWatched());
    }
    for (const tabId of holds.held()) {
      // The agent is done with a page main hosted and the window can mount it: the tab gets its own
      // view back (it reloads once from its URL), so no tab stays a stream for good.
      if (host.hosts(tabId) && !holds.isHeld(tabId) && !isActive(tabId) && host.windowMountsTabs() === true && !holds.viewers(tabId).some(viewer => viewer.kind !== 'host')) {
        holds.clearTyped(tabId);
        host.release(tabId);
      }
    }
    for (const tabId of [...filledTabs.keys()]) if (!host.tab(tabId)) filledTabs.delete(tabId);
    for (const tabId of holds.held()) {
      const page = host.page(tabId);
      if (page) watchTypedInput(tabId, page);
      applyWatch(tabId);
    }
    // Nobody read a page's frames for a while (the phone went to the background): stop encoding it.
    for (const [pageId, stream] of streams) {
      if (Date.now() - stream.lastRead < STREAM_IDLE_MS) continue;
      streams.delete(pageId);
      void stream.driver.stopScreencast();
    }
  };
  const sweeper = setInterval(sweep, holdSettings.sweepMs);
  sweeper.unref?.();
  // Closing the agent's tab or archiving its Pane puts its held tabs to sleep at once.
  host.onGone(sweep);
  /** Tabs the person holds by touching the page; they go back to the agent TOUCH_HOLD_MS after the last touch. */
  const touchTimers = new Map<string, NodeJS.Timeout>();
  /** A screen's resize waiting to settle before the page follows it, by tab. */
  const resizeTimers = new Map<string, NodeJS.Timeout>();
  function followSize(tabId: string, viewerId: string): void {
    clearTimeout(resizeTimers.get(tabId));
    resizeTimers.set(tabId, setTimeout(() => {
      resizeTimers.delete(tabId);
      if (controllers.get(tabId) === viewerId) void takeControl(tabId, viewerId).catch(cause => console.warn(`[browser] Could not resize tab ${tabId}:`, cause));
    }, RESIZE_SETTLE_MS));
  }
  /** The screen each tab's page takes its size from, while one on another device controls it. */
  const controllers = new Map<string, string>();
  /**
   * The size each page main hosts has, or is taking, from its tab in this computer's window. While
   * `missed`, the page did not take it, and the window's next report asks again, up to FILL_TRIES.
   */
  const filledTabs = new Map<string, { key: string; tries: number; missed: boolean }>();
  /** How each live page was last set up for its watchers, so a report that changes nothing touches nothing. */
  const applied = new Map<number, string>();

  const gate = new DeviceDriverGate({
    kind: 'browser',
    read: (tabId) => { const tab = host.tab(tabId); return tab ? tabState(tab).driver : undefined; },
    write: async (tabId, driver) => { const tab = host.tab(tabId); if (tab) await host.update(tab, { ...tabState(tab), driver }); changedView(tabId); },
    waitMs: 4 * 60_000,
    pollMs: 250,
    lingerMs: 2_000,
  });

  const settings = (): BrowserSettings => ({ ...DEFAULT_BROWSER_SETTINGS, ...services.configManager.getConfig().browser });

  /** Files agents' calls downloaded, by tab, which browser_tabs lists. */
  const downloads = new Map<string, string[]>();

  /**
   * A download an agent's call caused (during its call, or while the chip still shows it driving)
   * saves into the Pane's scratch folder and browser_tabs lists it. Any other download is the
   * person's: it saves to their Downloads folder. Neither asks where to save.
   */
  host.onDownload(download => {
    const tab = download.tabId ? host.tab(download.tabId) : undefined;
    const byAgent = tab !== undefined && (pages.get(download.pageId)?.isAgentInput() === true || tabState(tab).driver?.by === 'agent');
    const name = path.basename(download.filename.replace(/\\/g, '/')) || 'download';
    if (!tab || !byAgent) {
      const file = unusedPath(host.personDownloads(), name);
      download.saveAs(file);
      void download.finished.then(done => { if (done && download.tabId) showDownload(download.tabId, file); });
      return;
    }
    // The scratch folder is found (and made) only after Electron needs the path, so the file saves
    // beside the system's temporary files first and moves when it is complete.
    const staging = path.join(os.tmpdir(), `pane-browser-download-${randomUUID()}`);
    mkdirSync(staging, { recursive: true });
    download.saveAs(path.join(staging, name));
    void download.finished.then(async done => {
      try {
        if (!done) return;
        const directory = await host.agentDownloads(tab.sessionId);
        await mkdir(directory, { recursive: true });
        const file = unusedPath(directory, name);
        await moveFile(path.join(staging, name), file);
        downloads.set(tab.id, [...(downloads.get(tab.id) ?? []), file]);
        const driver = tabState(tab).driver;
        showDownload(tab.id, file, driver?.by === 'agent' ? driver.agent : 'The agent');
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    }).catch(error => console.error('[browser] Could not keep an agent\'s download:', error));
  });

  function requireTools(): void {
    if (!settings().agentTools) {
      throw new PaneError('ERR_BROWSER_TOOLS_OFF', 'Agent browser tools are turned off in Settings > Browser. Nothing ran.', 'Use another browser tool, or ask the person to turn on Settings > Browser > Agent browser tools.');
    }
  }

  const signIn = browserSignIn(services.cookies);
  commandRegistry.register('runpane:browser:signed-in', async (raw: PaneCommandValue) => {
    const panel = paneCommandCaller()?.panelId;
    if (isRemotePaneCommand() ? !ownerDevicePaneCaller() : panel && host.tab(panel)?.metadata.teammate) {
      throw new PaneError('ERR_BROWSER_OWNER_REQUIRED', 'Only the owner can check browser sign-ins. Nothing was read.', 'Ask the owner to check on their computer.');
    }
    requireTools();
    const { site } = decode('signed-in', raw, boundary.object({ site: boundary.nonEmptyString }));
    return signIn.check(site, () => services.databaseService.getActivePanels('browser').map(tab => ({
      id: tab.id, url: host.page(tab.id)?.getURL() || tabState(tab).currentUrl,
    })));
  });

  function callerOf(): BrowserCaller {
    if (isRemotePaneCommand()) {
      throw new PaneError('ERR_BROWSER_LOCAL_ONLY', 'Browser tools answer only agents running on this computer, and this call came from another one. Nothing ran.', 'Run the agent in a Pane on the computer that owns the tab\'s Pane.');
    }
    const caller = paneCommandCaller();
    const session = caller?.paneId ? services.sessionManager.getSession(caller.paneId) : undefined;
    if (!caller?.paneId || !session) {
      const panes = services.sessionManager.getAllSessions();
      const available = panes.length ? panes.map(pane => `${pane.name} (${pane.id})`).join(', ') : 'none';
      const where = panes.length
        ? `Choose from ${available}. Open a tab with runpane panels create --pane <id> --agent codex --no-focus --yes --json or start the task with runpane agents start --pane <id> --agent codex --prompt "<browser task>" --yes --json.`
        : `There are no Panes on ${os.hostname()}. Pick a repository with runpane repos list --json and start one with runpane agents start --repo <repo> --name <name> --agent codex --prompt "<browser task>" --yes --json.`;
      throw new PaneError('ERR_BROWSER_NO_PANE',
        `Browser actions run in a Pane tab on ${os.hostname()}. This command ran outside a Pane. Nothing ran.`,
        `${where} Tabs on this screen may be copies of another computer's tabs. Sign-ins stay on the computer where you used the copy. Check with runpane browser signed-in --site <domain> --all-machines --json.`);
    }
    requireTools();
    const result: BrowserCaller = { paneId: caller.paneId };
    if (caller.panelId) result.panelId = caller.panelId;
    if (session.worktreePath) result.worktree = session.worktreePath;
    return result;
  }

  /** The agent named by the tab that called ("Claude Code"). */
  function agentName(panelId: string | undefined): string {
    const panel = panelId ? host.tab(panelId) : undefined;
    const custom = decodeOptionalBoundary(panel?.state.customState, boundary.object({ agent: boundary.optional(boundary.string), agentType: boundary.optional(boundary.string) }));
    const id = custom?.agent ?? custom?.agentType;
    return id ? agentLabel(id) : 'The agent';
  }

  /** "person", "you", or the opener's agent name. */
  function openerOf(tab: ToolPanel, caller: BrowserCaller): string {
    const opener = tab.metadata.openedBy;
    if (opener?.source !== 'agent' || !opener.panelId) return 'person';
    return opener.panelId === caller.panelId ? 'you' : agentName(opener.panelId);
  }

  /** An agent may act on its own tabs and the person's, and only read other agents' tabs. */
  function mayAct(tab: ToolPanel, caller: BrowserCaller): boolean {
    const who = openerOf(tab, caller);
    return who === 'person' || who === 'you';
  }

  function summary(tab: ToolPanel, caller: BrowserCaller) {
    const state = tabState(tab);
    const page = host.page(tab.id);
    const item: TabSummary = {
      id: tab.id,
      url: page?.getURL() || state.currentUrl || '',
      title: page?.getTitle() || tab.title,
      openedBy: openerOf(tab, caller),
      yours: mayAct(tab, caller),
      showing: page !== undefined,
      held: holds.isHeld(tab.id),
      // Asleep only while its page is really gone: a tab in view, or one the person reselected, has its page.
      asleep: holds.isAsleep(tab.id) && host.page(tab.id) === undefined,
      watching: [...new Set(holds.viewers(tab.id).filter(viewer => viewer.onScreen).map(viewer => viewer.kind))],
    };
    if (state.driver) item.driving = state.driver.by === 'person' ? 'person' : state.driver.agent;
    if (state.pageSize) item.size = { width: state.pageSize.width, height: state.pageSize.height, mobile: state.pageSize.mobile };
    const dialog = page ? pages.get(page.id)?.pendingDialog : undefined;
    if (dialog) item.dialog = dialog;
    const saved = downloads.get(tab.id);
    if (saved) item.downloads = saved;
    return item;
  }

  function listing(tabs: ToolPanel[], caller: BrowserCaller): string {
    return tabs.map(tab => { const item = summary(tab, caller); return `${item.id} (${item.title || item.url}${item.yours ? '' : ', not yours'})`; }).join(', ');
  }

  /** The tab a call names, or the one it means when it names none. */
  function pickTab(caller: BrowserCaller, tabId: string | undefined, write: boolean): ToolPanel {
    const tabs = host.tabs(caller.paneId);
    if (tabId !== undefined) {
      const tab = tabs.find(candidate => candidate.id === tabId);
      if (!tab) throw new PaneError('ERR_BROWSER_NO_TAB', `This Pane has no browser tab ${tabId}. Nothing ran.`, tabs.length ? `Its browser tabs: ${listing(tabs, caller)}.` : 'Open one with browser_open.');
      if (write && !mayAct(tab, caller)) {
        throw new PaneError('ERR_BROWSER_NOT_YOURS', `${openerOf(tab, caller)} opened tab ${tab.id}, so you may read it but not act on it. Nothing ran.`, 'Open your own tab with browser_open, or act on a tab the person opened.');
      }
      return tab;
    }
    if (tabs.length === 0) throw new PaneError('ERR_BROWSER_NO_TAB', 'This Pane has no browser tab. Nothing ran.', 'Open one with browser_open and a URL.');
    const own = tabs.filter(tab => openerOf(tab, caller) === 'you');
    if (own.length === 1) return own[0];
    const usable = write ? tabs.filter(tab => mayAct(tab, caller)) : tabs;
    if (tabs.length === 1 && usable.length === 1) return tabs[0];
    if (usable.length === 0) throw new PaneError('ERR_BROWSER_NOT_YOURS', `Every browser tab in this Pane belongs to another agent: ${listing(tabs, caller)}. Nothing ran.`, 'Open your own tab with browser_open.');
    throw new PaneError('ERR_BROWSER_TAB_REQUIRED', `This Pane has ${tabs.length} browser tabs, so the call must name one. Nothing ran.`, `Pass --tab with one of: ${listing(tabs, caller)}.`);
  }

  /**
   * The tab's live page. A call never depends on what Pane's window does (#1961): when no page is
   * live, main mounts one itself. A window that may mount this computer's tabs (its renderer said
   * so, or has not said yet) gets a moment to mount it first, so the person keeps the tab's own
   * view; when it doesn't (it is throttled, frozen or busy), main mounts the page all the same. A
   * window that said it shows another computer, or no window, gets no wait. The tab never comes forward.
   */
  async function livePage(tab: ToolPanel): Promise<BrowserPageContents> {
    let page = host.page(tab.id);
    // The tab is held (runLocal holds it before this runs), so the window's renderer was told to mount it.
    const deadline = Date.now() + holdSettings.pageWaitMs;
    while (!page && host.windowMountsTabs() !== false && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
      page = host.page(tab.id);
    }
    page ??= host.mount(tab);
    if (!page) {
      const paneName = services.sessionManager.getSession(tab.sessionId)?.name ?? 'this Pane';
      throw new PaneError('ERR_BROWSER_NOT_SHOWING', `Tab ${tab.id} in ${paneName} closed before Pane could load its page. Nothing ran.`, 'List the tabs with browser_tabs, or open a new one with browser_open.');
    }
    return page;
  }

  /** When each tab's page goes idle again: `activeMs` after an agent's last call on it. */
  const activeUntil = new Map<string, number>();
  const activeTimers = new Map<string, NodeJS.Timeout>();
  /** Calls running on each tab now. */
  const running = new Map<string, number>();

  /** An agent's call starts on the tab: its page is awake, hidden or not. */
  function beginActive(tabId: string): void {
    clearTimeout(activeTimers.get(tabId));
    activeTimers.delete(tabId);
    running.set(tabId, (running.get(tabId) ?? 0) + 1);
    applyWatch(tabId);
  }

  /** The call ended: the page stays awake for `activeMs`, then idles until the next call. */
  function endActive(tabId: string): void {
    const left = (running.get(tabId) ?? 1) - 1;
    if (left > 0) {
      running.set(tabId, left);
      return;
    }
    running.delete(tabId);
    activeUntil.set(tabId, Date.now() + holdSettings.activeMs);
    clearTimeout(activeTimers.get(tabId));
    const timer = setTimeout(() => {
      activeTimers.delete(tabId);
      activeUntil.delete(tabId);
      applyWatch(tabId);
    }, holdSettings.activeMs);
    timer.unref?.();
    activeTimers.set(tabId, timer);
  }

  function isActive(tabId: string): boolean {
    return running.has(tabId) || (activeUntil.get(tabId) ?? 0) > Date.now();
  }

  /**
   * Watches a page the person types into before any agent drives it. Such a tab has no PageDriver
   * (a visible tab needs none), so its own listener keeps the typed mark and clears it when the
   * page moves on. A driver's listener takes over once an agent acts.
   */
  function watchTypedInput(tabId: string, page: BrowserPageContents): void {
    if (page.isDestroyed() || typingPages.has(page.id)) return;
    typingPages.add(page.id);
    page.once('destroyed', () => {
      typingPages.delete(page.id);
      forgetTyping(tabId, 'its page closed');
    });
    page.on('did-navigate', () => forgetTyping(tabId, 'its page loaded a new document'));
    page.on('input-event', (_event, input) => {
      if (pages.has(page.id) || !pageInputChangesText(input)) return;
      holds.markTyped(tabId);
    });
  }

  function driverFor(tabId: string, page: BrowserPageContents): PageDriver {
    let driver = pages.get(page.id);
    if (driver) return driver;
    driver = new PageDriver(page, holdSettings.screenshotMs);
    pages.set(page.id, driver);
    // A page that went (the tab slept, or Pane quit) reloads from its URL, so nothing typed survives.
    page.once('destroyed', () => {
      pages.delete(page.id);
      documents.delete(page.id);
      forgetTyping(tabId, 'its page closed');
    });
    // A new document holds nothing an agent typed, so other screens may go back to their own copy.
    page.on('did-navigate', () => {
      documents.set(page.id, (documents.get(page.id) ?? 0) + 1);
      forgetTyping(tabId, 'its page loaded a new document');
    });
    // A page that loaded may take the size it did not take before.
    page.on('did-stop-loading', () => { if (filledTabs.get(tabId)?.missed) filledTabs.delete(tabId); });
    // The person touching a page an agent drives takes it over until they stop (TOUCH_HOLD_MS).
    page.on('input-event', (_event, input) => {
      if (!['mouseDown', 'rawKeyDown', 'keyDown', 'char', 'mouseWheel', 'touchStart', 'gestureScrollBegin'].includes(input.type)) return;
      const driver = pages.get(page.id);
      if (input.type === 'mouseDown' || input.type === 'touchStart') driver?.notePress();
      // Input from another screen took over through browser:input already.
      if (!driver || driver.isAgentInput() || driver.isForwardedInput()) return;
      // The person typing here leaves text in the page, which its URL doesn't hold. Delete,
      // Backspace, Enter and paste chords arrive as raw key downs, without a `char` event.
      if (pageInputChangesText(input)) holds.markTyped(tabId);
      // The person changed the page under the agent's refs, so they go stale either way.
      driver.notePersonInput();
      void personTouched(tabId, page.id);
      // The person here clicked into the tab: the page fills it again.
      if ((input.type === 'mouseDown' || input.type === 'touchStart') && tabOf(tabId)?.pageSize) {
        void setPageSize(tabId, undefined).catch(cause => console.warn(`[browser] Could not give tab ${tabId} its size back:`, cause));
      }
    });
    return driver;
  }

  /** Marks a tab `used` once its page no longer holds what an agent typed, so other screens may go back to their own copy. */
  function forgetTyping(tabId: string, why: string): void {
    // The new document or the closed page holds nothing typed, so its tab stops getting the longer window.
    holds.clearTyped(tabId);
    const tab = host.tab(tabId);
    if (!tab || tabState(tab).agentUse !== 'typed') return;
    void host.update(tab, { ...tabState(tab), agentUse: 'used' }).catch(cause => console.warn(`[browser] Tab ${tabId} stays marked typed although ${why}; other screens keep streaming it until Back to my copy:`, cause));
  }

  function tabOf(tabId: string): BrowserPanelState | undefined {
    const tab = host.tab(tabId);
    return tab ? tabState(tab) : undefined;
  }

  /**
   * Sets up a tab's live page for who uses it now. A page is awake (PageDriver.setAwake) while an
   * agent's call runs on it and for `activeMs` after, and while a screen that draws it from frames
   * has it on screen; otherwise a hidden page idles, throttled, to save power. A page another
   * device watches makes no sound here unless this computer's window shows it. A page that woke
   * from sleep gets back the size a viewer gave it.
   */
  function applyWatch(tabId: string): void {
    if (sizeOutlivedItsScreen(tabId)) {
      void setPageSize(tabId, undefined).catch(cause => console.warn(`[browser] Could not give tab ${tabId} its size back:`, cause));
      return;
    }
    const page = host.page(tabId);
    if (!page || page.isDestroyed()) return;
    const viewers = holds.viewers(tabId);
    // Only a screen that has the tab on screen keeps it running unthrottled here.
    const remote = viewers.some(viewer => viewer.kind !== 'host' && viewer.onScreen);
    const shownHere = viewers.some(viewer => viewer.kind === 'host' && viewer.onScreen);
    // A page main hosts is drawn from frames on every screen, this computer's window included.
    const hosted = host.hosts(tabId);
    const awake = isActive(tabId) || remote || (hosted && shownHere);
    // A page nobody ever woke has no driver, and needs none to stay idle.
    if (awake || pages.has(page.id)) void driverFor(tabId, page).setAwake(awake, hosted).catch(cause => console.warn(`[browser] Could not ${awake ? 'wake' : 'idle'} tab ${tabId}'s page:`, cause));
    const key = JSON.stringify([remote, shownHere]);
    if (applied.get(page.id) !== key) {
      if (!applied.has(page.id)) page.once('destroyed', () => applied.delete(page.id));
      applied.set(page.id, key);
      // A tab's own view in the window keeps running for another device this way. A hosted page
      // runs and idles through setAwake alone.
      if (!hosted) page.setBackgroundThrottling(!remote);
      page.setAudioMuted(remote && !shownHere);
    }
    const size = tabOf(tabId)?.pageSize;
    const driver = size || pages.has(page.id) ? driverFor(tabId, page) : undefined;
    void driver?.setPageSize(size).catch(cause => console.warn(`[browser] Could not size tab ${tabId}'s page:`, cause));
  }

  /**
   * A size only lasts while the screen that gave it still shows the tab: once that screen left (it
   * went back to its own copy, closed, stopped reporting, or Pane restarted and forgot it), the page
   * fills its tab here again, so it never stays shrunk under the agent.
   */
  function sizeOutlivedItsScreen(tabId: string): boolean {
    if (!tabOf(tabId)?.pageSize) return false;
    const controller = controllers.get(tabId);
    return !controller || !holds.viewers(tabId).some(viewer => viewer.id === controller && viewer.kind !== 'host');
  }

  /** Sets (or clears) the size a viewer in control gave the tab's page, and keeps it in the tab. */
  async function setPageSize(tabId: string, size: BrowserPageSize | undefined): Promise<void> {
    if (!size) controllers.delete(tabId);
    filledTabs.delete(tabId);
    const tab = host.tab(tabId);
    if (!tab) return;
    const state = tabState(tab);
    if (JSON.stringify(state.pageSize ?? null) === JSON.stringify(size ?? null)) return;
    const next: BrowserPanelState = { ...state, pageSize: size };
    await host.update(tab, next);
    // The page's own view takes the size, so what streams is exactly the page (the window's tab
    // reads it from the tab's state).
    void sizeWindow(tabId, size).catch(cause => console.warn(`[browser] Could not size tab ${tabId}'s window:`, cause));
    applyWatch(tabId);
    changedView(tabId);
  }

  /** Resizes the hidden window holding the tab's page, once no capture of the page runs. */
  async function sizeWindow(tabId: string, size: BrowserPageSize | undefined): Promise<void> {
    const page = host.page(tabId);
    if (!page || page.isDestroyed()) return;
    // The tab may have closed, or have another page, once it is this resize's turn.
    await driverFor(tabId, page).resizeWindow(() => {
      if (host.page(tabId)?.id !== page.id) return;
      host.sizeHidden(tabId, size);
      void refreshStill(tabId);
    });
  }

  /** The page main hosts fills its tab in this computer's window. */
  async function fillTab(tabId: string, page: BrowserPageContents, size: BrowserPageSize): Promise<void> {
    const key = `${page.id}:${size.width}x${size.height}`;
    const last = filledTabs.get(tabId);
    const filling = last?.key === key ? last : { key, tries: 0, missed: true };
    if (!filling.missed || filling.tries >= FILL_TRIES) return;
    filling.tries += 1;
    filling.missed = false;
    filledTabs.set(tabId, filling);
    let filled = false;
    try {
      await sizeWindow(tabId, size);
      // A newer size took this one's place, or the page closed meanwhile.
      if (filledTabs.get(tabId) !== filling || page.isDestroyed()) return;
      filled = await driverFor(tabId, page).showsSize(size);
    } finally {
      filling.missed = !filled;
    }
  }

  /**
   * A person took control of the tab from one of their screens: the page takes that screen's size
   * (a phone's gets its phone layout). This computer's own window gives the page back its tab's size.
   */
  async function takeControl(tabId: string, viewerId: string): Promise<void> {
    const viewer = holds.viewers(tabId).find(candidate => candidate.id === viewerId);
    if (!viewer) return;
    if (viewer.kind === 'host') return setPageSize(tabId, undefined);
    controllers.set(tabId, viewerId);
    const width = Math.round(Math.min(Math.max(viewer.width, PAGE_MIN), PAGE_MAX.width));
    const height = Math.round(Math.min(Math.max(viewer.height, PAGE_MIN), PAGE_MAX.height));
    const size: BrowserPageSize = { width, height, mobile: viewer.kind === 'phone' };
    if (viewer.scale) size.scale = Math.min(Math.max(viewer.scale, 1), 3);
    return setPageSize(tabId, size);
  }

  async function personTouched(tabId: string, pageId: number): Promise<void> {
    const tab = host.tab(tabId);
    const current = tab ? tabState(tab).driver : undefined;
    const holding = touchTimers.has(tabId);
    if (current?.by !== 'agent' && !holding) return;
    clearTimeout(touchTimers.get(tabId));
    touchTimers.set(tabId, setTimeout(() => {
      touchTimers.delete(tabId);
      const now = host.tab(tabId);
      if (now && tabState(now).driver?.by === 'person') void gate.set(tabId, undefined);
    }, TOUCH_HOLD_MS));
    if (current?.by === 'agent') {
      pages.get(pageId)?.revokeRefs();
      await gate.set(tabId, { by: 'person' });
    }
  }

  /** The person pressed Take over or Hand to agent in the tab's chip, on the screen `viewerId`. */
  async function setDriverFromChip(tabId: string, who: 'person' | 'agent', viewerId: string | undefined): Promise<void> {
    clearTimeout(touchTimers.get(tabId));
    touchTimers.delete(tabId);
    const page = host.page(tabId);
    if (who === 'person' && page) pages.get(page.id)?.revokeRefs();
    if (who === 'person' && viewerId) await takeControl(tabId, viewerId);
    const tab = host.tab(tabId);
    const waiting = tab ? tabState(tab).driver : undefined;
    const driver: DeviceDriver | undefined = who === 'person' ? (waiting?.by === 'person' ? waiting : { by: 'person' }) : undefined;
    await gate.set(tabId, driver);
  }


  /**
   * Every call answers by a deadline, so an agent never waits forever on a page that stopped
   * answering. A screenshot needs the page to paint, which it can't while Pane's window is
   * minimized or covered on some systems: the page driver gives it a shorter deadline that says so.
   */
  function withinDeadline(tab: ToolPanel, request: VerbRequest, work: Promise<VerbOutcome>): Promise<VerbOutcome> {
    work.catch(() => undefined);
    // A screenshot's own deadline is in the page driver's capture queue; this one backs every call.
    const ms = holdSettings.callMs + (request.verb === 'wait' ? request.timeoutMs : 0);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new PaneError('ERR_BROWSER_CALL_TIMEOUT', `browser_${request.verb} on tab ${tab.id} did not finish within ${Math.round(ms / 1000)} seconds. It may still finish on the page.`, 'Call browser_snapshot to see where the page is, then continue from there.')), ms);
    });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  }

  /** Runs a verb on the tab's page, which lives on this computer; the agent holds the tab while it does. */
  async function runLocal(tab: ToolPanel, request: VerbRequest, write: boolean, holder: string): Promise<VerbOutcome> {
    // A page that is still here never went away, whatever the hold says.
    const hadPage = host.page(tab.id) !== undefined;
    const { evicted, wasAsleep } = holds.begin(holder, tab.id);
    try {
      const outcome = await runLocalHeld(tab, request, write);
      const notes = [
        wasAsleep && !hadPage ? 'The tab was asleep (its idle time passed, another tab took its place, or its agent went), so its page reloaded from its URL; anything typed there before is gone.' : undefined,
        evicted ? `You hold at most ${holdSettings.limit} tabs, so tab ${evicted} went to sleep; its page reloads when you next use it.` : undefined,
        outcome.note,
      ].filter(note => note !== undefined);
      if (notes.length) outcome.note = notes.join(' ');
      return outcome;
    } finally {
      holds.end(tab.id);
    }
  }

  async function runLocalHeld(tab: ToolPanel, request: VerbRequest, write: boolean): Promise<VerbOutcome> {
    const contents = await livePage(tab);
    if (write && devToolsOpen(contents)) {
      throw new PaneError('ERR_BROWSER_DEVTOOLS_OPEN', `DevTools is open on tab ${tab.id}, and agents don't act on a page while the person inspects it. Nothing ran.`, 'Ask the person to close DevTools on that tab, then try again.');
    }
    if (!loadsUrl(request)) refuseNonWebPage(contents, 'shows');
    // A size whose screen left goes back before the call, so the agent works on (and captures) the page at its own size.
    if (sizeOutlivedItsScreen(tab.id)) await setPageSize(tab.id, undefined);
    host.setBusy(tab.id, true);
    beginActive(tab.id);
    const documentBefore = documents.get(contents.id);
    let outcome: VerbOutcome;
    try {
      // An idle page main hosts may be stopped entirely, and answers nothing until it is awake.
      await driverFor(tab.id, contents).setAwake(true, host.hosts(tab.id)).catch(cause => console.warn(`[browser] Could not wake tab ${tab.id}'s page:`, cause));
      if (request.verb === 'evaluate') await noteLinkedScripts(tab.id);
      // A hidden page starts painting again for the call; give it a frame before capturing it.
      if (request.verb === 'screenshot') await new Promise(resolve => setTimeout(resolve, 150));
      outcome = await withinDeadline(tab, request, runVerb(driverFor(tab.id, contents), contents, request));
    } finally {
      host.setBusy(tab.id, false);
      endActive(tab.id);
    }
    refuseNonWebPage(contents, 'is now on');
    // Typing that loaded a new document (Enter submitting the form) left nothing typed on the page.
    const typed = requestTypesText(request) && documents.get(contents.id) === documentBefore;
    if (write) await noteAgentUse(tab.id, typed ? 'typed' : 'used');
    if (outcome.cursor) {
      host.showCursor(tab.id, outcome.cursor.x, outcome.cursor.y);
      agentCursors.set(tab.id, { ...outcome.cursor, at: Date.now() });
      changedView(tab.id);
    }
    return outcome;
  }

  /** A script in a sign-in popup's tab reaches the page that opened it, so no login goes into that page either. */
  async function noteLinkedScripts(tabId: string): Promise<void> {
    for (let opener = host.openerTab(tabId); opener; opener = host.openerTab(opener)) {
      const page = host.page(opener);
      if (page) await driverFor(opener, page).noteScript();
    }
  }

  /**
   * Records what an agent did on a tab, for the screens showing it: any action makes it `used`; typing
   * into its page makes it `typed` until the page loads a new document (driverFor).
   */
  async function noteAgentUse(tabId: string, use: 'used' | 'typed'): Promise<void> {
    const tab = host.tab(tabId);
    if (!tab) return;
    // The agent's typing leaves text in the page, so the tab gets the longer idle window.
    if (use === 'typed') holds.markTyped(tabId);
    const state = tabState(tab);
    if (state.agentUse === use || (use === 'used' && state.agentUse === 'typed')) return;
    await host.update(tab, { ...state, agentUse: use });
  }

  /**
   * Runs a verb on a tab's page, which lives on this computer whoever watches it (D-134). Reads go
   * straight through; writes wait their turn behind the person.
   */
  async function onTab(caller: BrowserCaller, tab: ToolPanel, request: VerbRequest): Promise<VerbOutcome> {
    const write = !READ_VERBS.has(request.verb);
    const run = () => runLocal(tab, request, write, caller.panelId ?? caller.paneId);
    return write ? gate.run(tab.id, agentName(caller.panelId), paneCommandSignal(), run) : run();
  }

  /** A verb's outcome as the tool returns it; a screenshot is saved on the agent's computer. */
  async function toolResult(tab: ToolPanel, outcome: VerbOutcome): Promise<ToolResult> {
    const { image, cursor: _cursor, filledSite: _site, ...rest } = outcome;
    const result: ToolResult = { ok: true, tab: tab.id, ...rest };
    if (image) {
      // A screenshot's result is the file; its schema has no url or title.
      delete result.url;
      delete result.title;
      const directory = await host.shotsDirectory(tab.sessionId);
      await mkdir(directory, { recursive: true });
      const file = path.join(directory, `${tab.id}-${Date.now()}.png`);
      await writeFile(file, image.png);
      Object.assign(result, { path: file, mimeType: 'image/png' as const, width: image.width, height: image.height });
    }
    return result;
  }

  /** Validates, picks the tab, runs the verb and shapes the result: the path of every tool but open, tabs and close. */
  function tool(verb: VerbRequest['verb'], build: (request: PaneCommandValue, caller: BrowserCaller) => ToolCall | Promise<ToolCall>): void {
    commandRegistry.register(`runpane:browser:${verb}`, async (raw: PaneCommandValue) => {
      const caller = callerOf();
      const { tab: tabId, request } = await build(raw, caller);
      const tab = pickTab(caller, tabId, !READ_VERBS.has(verb));
      return toolResult(tab, await onTab(caller, tab, request));
    });
  }

  commandRegistry.register('runpane:browser:open', async (raw: PaneCommandValue) => {
    const caller = callerOf();
    const url = checkedWebUrl(decode('open', raw, schemas.open).url);
    const origin = new URL(url).origin;
    const sameOrigin = (tab: ToolPanel) => {
      try { return new URL(host.page(tab.id)?.getURL() || tabState(tab).currentUrl || '').origin === origin; } catch { return false; }
    };
    const own = host.tabs(caller.paneId).find(tab => openerOf(tab, caller) === 'you' && sameOrigin(tab));
    if (own) {
      const result = await toolResult(own, await onTab(caller, own, { verb: 'navigate', url }));
      return { ...result, reused: true, next: 'Read it with browser_snapshot, then act on refs.' };
    }
    const tab = await host.open(caller.paneId, url, caller.panelId);
    // Returns once the new page has loaded, wherever it shows.
    const loaded = await waitForTab(caller, tab);
    return { ...(await toolResult(tab, loaded)), reused: false, next: 'Read it with browser_snapshot, then act on refs. Close it with browser_close when you are done.' };
  });

  /**
   * A new tab's page registers a moment after the tab opens. Returns once it registered: a page
   * still loading after WAIT_DEFAULT_MS comes back as it is.
   */
  async function waitForTab(caller: BrowserCaller, tab: ToolPanel): Promise<VerbOutcome> {
    try {
      return await onTab(caller, tab, { verb: 'wait', url: '', timeoutMs: WAIT_DEFAULT_MS });
    } catch (cause) {
      if (!(cause instanceof PaneError) || cause.code !== 'ERR_BROWSER_WAIT_TIMEOUT') throw cause;
      return { url: host.page(tab.id)?.getURL() || tabState(tab).currentUrl || '', title: tab.title };
    }
  }

  commandRegistry.register('runpane:browser:tabs', async (raw: PaneCommandValue) => {
    const caller = callerOf();
    decode('tabs', raw, schemas.tabs);
    return { ok: true, tabs: host.tabs(caller.paneId).map(tab => summary(tab, caller)) };
  });

  commandRegistry.register('runpane:browser:close', async (raw: PaneCommandValue) => {
    const caller = callerOf();
    const { tab: tabId } = decode('close', raw, schemas.close);
    const tab = pickTab(caller, tabId, true);
    if (openerOf(tab, caller) !== 'you') {
      throw new PaneError('ERR_BROWSER_NOT_YOURS', `Tab ${tab.id} was opened by ${openerOf(tab, caller) === 'person' ? 'the person' : openerOf(tab, caller)}, and agents close only the tabs they opened. Nothing ran.`, 'Leave it open, or ask the person to close it.');
    }
    await gate.run(tab.id, agentName(caller.panelId), paneCommandSignal(), () => host.close(tab));
    holds.forget(tab.id);
    return { ok: true, tab: tab.id };
  });

  tool('snapshot', (raw) => ({ tab: decode('snapshot', raw, schemas.snapshot).tab, request: { verb: 'snapshot' } }));

  tool('screenshot', (raw) => {
    const { tab, fullPage } = decode('screenshot', raw, schemas.screenshot);
    return { tab, request: { verb: 'screenshot', fullPage: fullPage === true } };
  });

  tool('click', (raw) => {
    const { tab, ref, x, y, button, double } = decode('click', raw, schemas.click);
    if (ref === undefined && (x === undefined || y === undefined)) throw invalid('browser_click needs a ref, or both x and y.', 'Pass a ref from browser_snapshot.');
    const request: VerbRequest = { verb: 'click', button: button ?? 'left', double: double === true };
    if (ref !== undefined) request.ref = ref;
    else Object.assign(request, { x, y });
    return { tab, request };
  });

  tool('type', (raw) => {
    const { tab, ref, text, clear, submit } = decode('type', raw, schemas.type);
    return { tab, request: { verb: 'type', ref, text, clear: clear === true, submit: submit === true } };
  });

  tool('fill', async (raw, caller) => {
    const { tab, ref, project, name, confirmSite } = decode('fill', raw, schemas.fill);
    // The record names the agent, so the call must come from its tab; a teammate's tab carries their tag.
    const callerTab = caller.panelId ? host.tab(caller.panelId) : undefined;
    if (!callerTab) throw new PaneError('ERR_BROWSER_NO_PANE', 'Secrets are filled only for an agent in a Pane tab, and this call named none. Nothing was filled.', `Start an agent with runpane agents start --pane ${caller.paneId} --agent codex --prompt "<browser task>" --yes --json. Check for sign-ins with runpane browser signed-in --site <domain> --all-machines --json.`);
    if (callerTab.metadata.teammate) throw teammateSecretRefusal(callerTab.metadata.teammate, 'fill a secret');
    const picked = pickTab(caller, tab, true);
    // A popup shares scripts with the page that opened it, which an agent may have scripted.
    if (tabState(picked).signInPopup) throw new PaneError('ERR_BROWSER_LOGIN_POPUP', 'This tab is a sign-in popup linked to the page that opened it, and secrets don\'t go into linked pages. Nothing was filled.', 'Ask the person to sign in here.');
    const login: LoginToFill = {
      key: paneSecretKey(project, name),
      // Not listed here: read says so, or has a lease that came before its reference.
      ...places(logins.sites(project, name) ?? await logins.read(project, name)),
      agent: callerTab.id,
      confirmed: confirmSite === true,
      read: () => logins.read(project, name),
      record: async (site) => {
        const use: PaneLoginUse = { project, name, site, agent: agentName(caller.panelId), pane: services.sessionManager.getSession(caller.paneId)?.name ?? caller.paneId, at: new Date().toISOString() };
        await logins.record(use);
        showLogin(picked.id, { login: paneSecretKey(project, name), site, agent: use.agent });
      },
    };
    return { tab: picked.id, request: { verb: 'fill', ref, login } };
  });

  tool('press', (raw) => {
    const { tab, key, ref } = decode('press', raw, schemas.press);
    return { tab, request: ref === undefined ? { verb: 'press', key } : { verb: 'press', key, ref } };
  });

  tool('select', (raw) => {
    const { tab, ref, values } = decode('select', raw, schemas.select);
    if (values.length === 0) throw invalid('browser_select needs at least one value.', 'Pass --values with the options to choose.');
    return { tab, request: { verb: 'select', ref, values } };
  });

  tool('scroll', (raw) => {
    const { tab, ref, dx, dy } = decode('scroll', raw, schemas.scroll);
    if (ref === undefined && !dx && !dy) throw invalid('browser_scroll needs a distance (dx or dy) or a ref to scroll into view.', 'Pass --dy 600 to scroll down a screen.');
    return { tab, request: ref === undefined ? { verb: 'scroll', dx: dx ?? 0, dy: dy ?? 0 } : { verb: 'scroll', ref, dx: dx ?? 0, dy: dy ?? 0 } };
  });

  tool('navigate', (raw) => {
    const { tab, url, back, forward, reload } = decode('navigate', raw, schemas.navigate);
    const chosen = [url !== undefined, back === true, forward === true, reload === true].filter(Boolean).length;
    if (chosen !== 1) throw invalid('browser_navigate takes exactly one of url, back, forward or reload.', 'Pass a URL, or one of back, forward or reload.');
    return { tab, request: url !== undefined ? { verb: 'navigate', url: checkedWebUrl(url) } : { verb: 'navigate', history: back ? 'back' : forward ? 'forward' : 'reload' } };
  });

  tool('wait', (raw) => {
    const { tab, text, url, ref, timeoutMs } = decode('wait', raw, schemas.wait);
    if (text === undefined && url === undefined && ref === undefined) throw invalid('browser_wait needs at least one of text, url or ref.', 'Pass --text with what the page should show.');
    const request: VerbRequest = { verb: 'wait', timeoutMs: Math.min(Math.max(timeoutMs ?? WAIT_DEFAULT_MS, 0), WAIT_MAX_MS) };
    if (text !== undefined) request.text = text;
    if (url !== undefined) request.url = url;
    if (ref !== undefined) request.ref = ref;
    return { tab, request };
  });

  tool('dialog', (raw) => {
    const { tab, accept, dismiss, text } = decode('dialog', raw, schemas.dialog);
    if ((accept === true) === (dismiss === true)) throw invalid('browser_dialog takes exactly one of accept or dismiss.', 'Pass --accept to press OK, or --dismiss to press Cancel.');
    return { tab, request: text === undefined ? { verb: 'dialog', accept: accept === true } : { verb: 'dialog', accept: accept === true, text } };
  });

  tool('evaluate', (raw) => {
    const { tab, expression, ref } = decode('evaluate', raw, schemas.evaluate);
    return { tab, request: ref === undefined ? { verb: 'evaluate', expression } : { verb: 'evaluate', expression, ref } };
  });

  tool('upload', (raw, caller) => {
    const { tab, ref, paths } = decode('upload', raw, schemas.upload);
    if (paths.length === 0) throw invalid('browser_upload needs at least one path.', 'Pass --paths with files in your worktree.');
    const files = paths.map(file => checkedUploadPath(caller.worktree, file));
    return { tab, request: ref === undefined ? { verb: 'upload', paths: files } : { verb: 'upload', ref, paths: files } };
  });

  /**
   * The tab's chip: Take over and Hand to agent, from the screen `viewer`. A host channel, so any
   * screen showing the Pane reaches the computer whose page it is. Only Pane's own UI may call it.
   */
  commandRegistry.register('browser:driver', async (panelId: PaneCommandValue, who: PaneCommandValue, viewer?: PaneCommandValue) => {
    if (paneCommandCaller() || teammatePaneCaller()) return { success: false, error: 'This channel belongs to the person\'s browser tab.' };
    const id = decodeOptionalBoundary(panelId, boundary.string);
    if (!id || host.tab(id)?.type !== 'browser' || (who !== 'person' && who !== 'agent')) return { success: false, error: 'That browser tab is gone.' };
    await setDriverFromChip(id, who, decodeOptionalBoundary(viewer, boundary.string));
    return { success: true };
  });

  /**
   * A screen showing a tab says so every few seconds, with the space it gives the page, and says
   * when it stops (`report` null). The tab's page stays alive here while any screen shows it and
   * for the grace time after. A host channel, so another desktop, the PWA and the phone reach it.
   */
  commandRegistry.register('browser:watch', async (panelId: PaneCommandValue, viewer: PaneCommandValue, report: PaneCommandValue) => {
    if (paneCommandCaller() || teammatePaneCaller()) return { success: false, error: 'This channel belongs to the person\'s screens.' };
    const id = decodeOptionalBoundary(panelId, boundary.string);
    const viewerId = decodeOptionalBoundary(viewer, boundary.nonEmptyString);
    if (!id || !viewerId || host.tab(id)?.type !== 'browser') return { success: false, error: 'That browser tab is gone.' };
    let decoded;
    try {
      decoded = decodeBoundary(report ?? undefined, watchReportSchema);
    } catch (cause) {
      return { success: false, error: `The watch report is malformed: ${reasonOf(cause)}.` };
    }
    if (!decoded) {
      holds.unwatch(id, viewerId);
    } else {
      // This computer's own window is the host's screen, whatever it calls itself.
      const kind: ViewerKind = isRemotePaneCommand() ? decoded.kind : 'host';
      holds.watch(id, viewerId, { ...decoded, kind });
      // The page follows the size of the screen in control as it changes (a window resized, a
      // sidebar closed), once the size holds still, so a drag doesn't reflow it at frame rate.
      if (controllers.get(id) === viewerId && tabOf(id)?.pageSize) followSize(id, viewerId);
      // A page main hosts fills its tab in this computer's window, as the tab's own view would,
      // unless a screen on another device gave it its size.
      if (kind === 'host' && decoded.onScreen && host.hosts(id) && !tabOf(id)?.pageSize) {
        const size = { width: Math.min(PAGE_MAX.width, Math.max(PAGE_MIN, Math.round(decoded.width))), height: Math.min(PAGE_MAX.height, Math.max(PAGE_MIN, Math.round(decoded.height))), mobile: false };
        // A page that woke from sleep is a new page, at its default size again.
        const page = host.page(id);
        if (page) void fillTab(id, page, size).catch(cause => console.warn(`[browser] Tab ${id}'s page could not fill it:`, cause));
      }
    }
    const watchedPage = host.page(id);
    if (watchedPage) watchTypedInput(id, watchedPage);
    applyWatch(id);
    return { success: true };
  });

  // ── Streaming the page to other screens (S2) ──

  /** Each live page viewers read frames of: its newest frame, the still asked for last, the reads waiting for the next, and the last read. */
  interface Stream { driver: PageDriver; frame?: BrowserFrame; still?: symbol; waiters: Set<() => void>; lastRead: number }
  const streams = new Map<number, Stream>();
  const streamPages = new Set<number>();
  // Frame numbers run on from the clock, so a host restart never numbers a frame below one a screen already has.
  let frameSeq = Date.now();

  /** The frame size the screens watching from afar need: the largest of them, in device pixels. */
  function settingsFor(tabId: string): ScreencastSettings {
    const viewers = holds.viewers(tabId);
    const remote = viewers.filter(viewer => viewer.kind !== 'host');
    // A sign-in popup's tab streams to this computer's own window too, when nobody afar watches it.
    const watching = remote.length ? remote : viewers;
    const shown = watching.filter(viewer => viewer.onScreen);
    const far = shown.length ? shown : watching;
    const maxWidth = Math.round(Math.max(320, ...far.map(viewer => viewer.width * Math.min(viewer.scale ?? 1, 3))));
    const maxHeight = Math.round(Math.max(320, ...far.map(viewer => viewer.height * Math.min(viewer.scale ?? 1, 3))));
    return { maxWidth, maxHeight, quality: FRAME_QUALITY };
  }

  function streamOf(tabId: string, page: BrowserPageContents): Stream {
    let stream = streams.get(page.id);
    const driver = driverFor(tabId, page);
    if (!stream) {
      const created: Stream = { driver, waiters: new Set(), lastRead: Date.now() };
      stream = created;
      streams.set(page.id, created);
      // One listener per page, however often its stream stops and starts again.
      if (!streamPages.has(page.id)) {
        streamPages.add(page.id);
        // A page that finished loading may paint nothing more: the screens get it as a still.
        page.on('did-stop-loading', () => void refreshStill(tabId));
        page.once('destroyed', () => { streamPages.delete(page.id); const gone = streams.get(page.id); streams.delete(page.id); for (const wake of gone?.waiters ?? []) wake(); });
      }
    }
    const current = stream;
    void driver.startScreencast(settingsFor(tabId), frame => {
      frameSeq += 1;
      current.frame = { seq: frameSeq, data: `data:image/jpeg;base64,${frame.data}`, width: frame.width, height: frame.height };
      for (const wake of current.waiters) wake();
    }).catch(cause => console.warn(`[browser] Could not stream tab ${tabId}:`, cause));
    return stream;
  }

  /**
   * Sends the screens reading a page a fresh still: after a load or a resize the screencast can
   * stay quiet until something on the page repaints, leaving them on the old picture. Asked again
   * while the page settles, only the last one is taken, so a drag never queues one per size.
   */
  async function refreshStill(tabId: string): Promise<void> {
    const page = host.page(tabId);
    const stream = page ? streams.get(page.id) : undefined;
    if (!page || !stream || Date.now() - stream.lastRead > STREAM_IDLE_MS) return;
    const asked = Symbol('still');
    stream.still = asked;
    await new Promise(resolve => setTimeout(resolve, STILL_SETTLE_MS));
    if (page.isDestroyed() || streams.get(page.id) !== stream || stream.still !== asked) return;
    const still = await stream.driver.still(FRAME_QUALITY, settingsFor(tabId)).catch(() => undefined);
    if (!still) return;
    frameSeq += 1;
    stream.frame = { seq: frameSeq, data: `data:image/jpeg;base64,${still.data}`, width: still.width, height: still.height };
    for (const wake of stream.waiters) wake();
  }

  /** Waits until `ready()` holds or `ms` pass; `waiters` wakes it early. */
  function waitFor(waiters: Set<() => void>, ms: number, ready: () => boolean): Promise<void> {
    if (ready()) return Promise.resolve();
    return new Promise(resolve => {
      const wake = () => { if (!ready()) return; done(); };
      const done = () => { clearTimeout(timer); waiters.delete(wake); resolve(); };
      const timer = setTimeout(done, ms);
      waiters.add(wake);
    });
  }

  /**
   * The tab's newest frame after `after`, for a screen on another device. A read with nothing newer
   * waits on the host until there is a frame, or answers "unchanged" after about a second, so the
   * frame rate follows the link and a still page costs nothing. A page's first read gets a still.
   */
  commandRegistry.register('browser:frame', async (panelId: PaneCommandValue, _viewer: PaneCommandValue, afterValue: PaneCommandValue): Promise<PaneCommandValue> => {
    if (paneCommandCaller() || teammatePaneCaller()) throw new PaneError('ERR_BROWSER_SCREENS_ONLY', 'This channel belongs to the person\'s screens. Nothing ran.', 'Agents use runpane browser.');
    const id = decodeOptionalBoundary(panelId, boundary.string);
    const after = decodeOptionalBoundary(afterValue, boundary.number) ?? 0;
    if (!id || !host.tab(id)) return answer({ stopped: 'gone' });
    const page = host.page(id);
    if (!page || page.isDestroyed()) {
      if (holds.isAsleep(id)) return answer({ stopped: 'asleep' });
      // Watched a moment ago: the page is still being mounted.
      await new Promise(resolve => setTimeout(resolve, FRAME_WAIT_MS));
      return answer({ unchanged: true, seq: after });
    }
    const stream = streamOf(id, page);
    stream.lastRead = Date.now();
    if (!stream.frame) {
      const still = await stream.driver.still(FRAME_QUALITY, settingsFor(id)).catch(() => undefined);
      if (still && !stream.frame) {
        frameSeq += 1;
        stream.frame = { seq: frameSeq, data: `data:image/jpeg;base64,${still.data}`, width: still.width, height: still.height };
      }
    }
    // A screen asking past the newest frame read from an earlier run of this host: it gets the newest.
    const stale = stream.frame !== undefined && after > stream.frame.seq;
    if (!stale) await waitFor(stream.waiters, FRAME_WAIT_MS, () => (stream.frame?.seq ?? 0) > after || page.isDestroyed());
    const frame = stream.frame;
    if (!frame || (!stale && frame.seq <= after)) return answer({ unchanged: true, seq: after });
    // The screen took this frame: Chromium may paint the next.
    stream.driver.ackFrame();
    return answer({ frame });
  });

  function answer(value: BrowserFrameAnswer): PaneCommandValue {
    return JSON.parse(JSON.stringify(value));
  }

  /**
   * The person's input from another screen, in order. It counts as the person's: it takes over from
   * an agent by the 750 ms rule and revokes the agent's refs, and the page takes that screen's size.
   * An empty batch only takes control.
   */
  commandRegistry.register('browser:input', async (panelId: PaneCommandValue, viewer: PaneCommandValue, batchValue: PaneCommandValue): Promise<PaneCommandValue> => {
    if (paneCommandCaller() || teammatePaneCaller()) throw new PaneError('ERR_BROWSER_SCREENS_ONLY', 'This channel belongs to the person\'s screens. Nothing ran.', 'Agents use runpane browser.');
    const id = decodeOptionalBoundary(panelId, boundary.string);
    const viewerId = decodeOptionalBoundary(viewer, boundary.string);
    let batch: BrowserInput[];
    try {
      batch = decodeBoundary(batchValue, inputSchema);
    } catch (cause) {
      throw new PaneError('ERR_BROWSER_INVALID_REQUEST', `The input is malformed: ${reasonOf(cause)}. Nothing ran.`, 'Update Pane on this screen.');
    }
    const page = id ? host.page(id) : undefined;
    if (!id || !host.tab(id) || !page || page.isDestroyed()) throw new PaneError('ERR_BROWSER_NOT_SHOWING', 'That tab has no live page on this computer now, so the input went nowhere.', 'Show the tab again; its page wakes and loads.');
    const driver = driverFor(id, page);
    // A pointer only passing over the stream (hover) is not the person acting: it takes nothing over.
    const acts = batch.length === 0 || batch.some(input => !(input.kind === 'mouse' && input.action === 'move'));
    // An open dialog blocks the page: only its answer goes through, and nothing resizes the page meanwhile.
    const taking = acts && !driver.pendingDialog;
    if (taking) {
      driver.notePersonInput(Date.now(), true);
      await personTouched(id, page.id);
    }
    // Zoom is the exception to sizing the page after the batch (below): the new size comes first, since
    // leaving a phone's layout drops the zoom.
    if (taking && viewerId && batch.some(input => input.kind === 'zoom' || input.kind === 'pinch')) {
      await takeControl(id, viewerId);
      await driver.setPageSize(tabOf(id)?.pageSize);
    }
    const files = batch.flatMap(input => (input.kind === 'files' ? input.files : []));
    const bytes = files.reduce((sum, file) => sum + Math.floor(file.data.length * 3 / 4), 0);
    if (bytes > PERSON_UPLOAD_BYTES) throw new PaneError('ERR_BROWSER_UPLOAD_TOO_LARGE', `The files come to ${(bytes / 1_048_576).toFixed(1)} MB, and a page takes up to ${PERSON_UPLOAD_BYTES / 1_048_576} MB from another screen at once. Nothing was sent.`, 'Choose smaller files, or upload them on the computer that runs the tab.');
    // Input answers by a deadline too: a page that stopped answering never holds a screen's queue.
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new PaneError('ERR_BROWSER_INPUT_TIMEOUT', `The page did not take the input within ${INPUT_MS / 1000} seconds. Part of it may have landed.`, 'Look at the page, then try again.')), INPUT_MS);
    });
    // Typing that loads a new document (Enter) clears the mark through did-navigate; a failed or
    // timed-out batch may not have landed at all, so it marks nothing.
    const typedInput = taking && batch.some(typesText);
    const beforeDoc = documents.get(page.id) ?? 0;
    const applying = driver.personInput(batch);
    applying.catch(() => undefined);
    const result = await Promise.race([applying, late]).finally(() => clearTimeout(timer));
    if (typedInput && (documents.get(page.id) ?? 0) === beforeDoc) holds.markTyped(id);
    // The page takes this screen's size after the batch, so a click lands on the layout the person saw.
    if (taking && viewerId) await takeControl(id, viewerId);
    if (files.length && driver.pendingChooser) {
      const folder = await host.uploadsFor(page);
      const paths: string[] = [];
      for (const file of files) {
        const target = unusedPath(folder, path.basename(file.name.replace(/\\/g, '/')) || 'file');
        await writeFile(target, Buffer.from(file.data, 'base64'));
        paths.push(target);
      }
      await driver.setChooserFiles(paths);
    }
    changedView(id);
    return JSON.parse(JSON.stringify(result));
  });

  /**
   * The person's pointer passing over the page from another screen. A read channel, so the host
   * keeps no answer per move (a write's answer is kept 10 minutes, and hover would use up a
   * device's allowance); a repeated move changes nothing. It takes nothing over and wakes no state read.
   */
  commandRegistry.register('browser:pointer', async (panelId: PaneCommandValue, _viewer: PaneCommandValue, x: PaneCommandValue, y: PaneCommandValue): Promise<PaneCommandValue> => {
    if (paneCommandCaller() || teammatePaneCaller()) throw new PaneError('ERR_BROWSER_SCREENS_ONLY', 'This channel belongs to the person\'s screens. Nothing ran.', 'Agents use runpane browser.');
    const id = decodeOptionalBoundary(panelId, boundary.string);
    const px = decodeOptionalBoundary(x, boundary.number);
    const py = decodeOptionalBoundary(y, boundary.number);
    const page = id ? host.page(id) : undefined;
    if (!id || px === undefined || py === undefined || !page || page.isDestroyed()) return null;
    await driverFor(id, page).hover(px, py).catch(() => undefined);
    return null;
  });

  /** Each tab's state version and the reads waiting for it to change. */
  const views = new Map<string, { version: number; waiters: Set<() => void>; pages: Set<number> }>();
  /** Where an agent last clicked in each tab, for the cursor other screens draw. */
  const agentCursors = new Map<string, { x: number; y: number; at: number }>();
  /** The pointer each tab's page shows (a hand over a link). */
  const pointers = new Map<string, string>();
  /** Downloads that saved on this computer, by tab, for other screens' notices. */
  const tabDownloads = new Map<string, Array<{ name: string; at: number; agent?: string }>>();
  /** Secrets agents filled, by tab, for other screens' notices. */
  const tabLogins = new Map<string, Array<BrowserLoginUse & { at: number }>>();
  /** The sign-in each tab stopped, until its page navigates, for other screens' line. */
  const signIns = new Map<string, StoppedSignIn>();
  host.onSignInRefused((tabId, signIn) => {
    signIns.set(tabId, signIn);
    // Hear the page's next navigation now, which ends the line, even before any screen views the tab.
    const page = host.page(tabId);
    if (page && !page.isDestroyed()) followPage(tabId, page);
    changedView(tabId);
  });

  function viewOf(tabId: string) {
    let view = views.get(tabId);
    if (!view) {
      view = { version: 1, waiters: new Set(), pages: new Set() };
      views.set(tabId, view);
    }
    return view;
  }

  function changedView(tabId: string): void {
    const view = views.get(tabId);
    if (!view) return;
    view.version += 1;
    for (const wake of view.waiters) wake();
  }

  function showDownload(tabId: string, file: string, agent?: string): void {
    host.showDownload(tabId, file, agent);
    const saved: BrowserTabView['downloads'][number] = { name: path.basename(file), at: Date.now() };
    if (agent) saved.agent = agent;
    const shown = [...(tabDownloads.get(tabId) ?? []), saved].slice(-3);
    tabDownloads.set(tabId, shown);
    changedView(tabId);
  }

  function showLogin(tabId: string, login: BrowserLoginUse): void {
    host.showLogin(tabId, login);
    tabLogins.set(tabId, [...(tabLogins.get(tabId) ?? []), { ...login, at: Date.now() }].slice(-3));
    changedView(tabId);
  }

  /** Hears the page's own changes (navigation, title, loading, pointer, dialogs) once per page. */
  function followPage(tabId: string, page: BrowserPageContents): void {
    const view = viewOf(tabId);
    if (view.pages.has(page.id)) return;
    view.pages.add(page.id);
    const changed = () => changedView(tabId);
    // The page moved on (the person went elsewhere, or signed in another way): the sign-in line goes.
    page.on('did-navigate', () => { signIns.delete(tabId); });
    for (const event of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading'] as const) page.on(event, changed);
    page.on('cursor-changed', (_event, type) => {
      const css = CSS_CURSOR.get(type) ?? type;
      if (pointers.get(tabId) === css) return;
      pointers.set(tabId, css);
      changed();
    });
    page.once('destroyed', () => { view.pages.delete(page.id); changed(); });
    const driver = driverFor(tabId, page);
    driver.onEvent(method => { if (method.startsWith('Page.javascriptDialog') || method === 'Page.fileChooserOpened') changed(); });
    driver.onZoom(changed);
    void driver.listen().catch(() => undefined);
  }

  /** A closed tab, as a screen still showing it reads it. */
  function goneView(): PaneCommandValue {
    const view: BrowserTabView = { version: 0, url: '', title: '', loading: false, canGoBack: false, canGoForward: false, pointer: 'default', downloads: [], host: host.name(), stopped: 'gone' };
    return JSON.parse(JSON.stringify(view));
  }

  function tabView(tabId: string, tab: ToolPanel): BrowserTabView {
    const state = tabState(tab);
    const page = host.page(tabId);
    const live = page && !page.isDestroyed() ? page : undefined;
    const driver = live ? pages.get(live.id) : undefined;
    const view: BrowserTabView = {
      version: viewOf(tabId).version,
      url: live?.getURL() || state.currentUrl || '',
      title: live?.getTitle() || tab.title,
      loading: live?.isLoading() ?? false,
      canGoBack: live?.navigationHistory.canGoBack() ?? false,
      canGoForward: live?.navigationHistory.canGoForward() ?? false,
      pointer: pointers.get(tabId) ?? 'default',
      downloads: tabDownloads.get(tabId) ?? [],
      host: host.name(),
    };
    if (state.driver) view.driver = state.driver;
    if (state.pageSize) view.size = state.pageSize;
    const zoom = live ? driver?.zoom ?? (state.pageSize?.mobile ? undefined : 1) : undefined;
    if (zoom !== undefined) view.zoom = zoom;
    const cursor = agentCursors.get(tabId);
    if (cursor) view.agentCursor = cursor;
    if (driver?.pendingDialog) view.dialog = driver.pendingDialog;
    if (driver?.pendingChooser) view.fileChooser = driver.pendingChooser;
    const signIn = signIns.get(tabId);
    if (signIn) view.signIn = signIn;
    const used = tabLogins.get(tabId)?.filter(login => Date.now() - login.at < LOGIN_SHOWN_MS);
    if (used?.length) view.logins = used;
    if (live) view.page = `${HOST_RUN}-${live.id}`;
    if (!live) view.stopped = holds.isAsleep(tabId) ? 'asleep' : 'gone';
    return view;
  }

  /**
   * The tab as another screen draws it around the stream. A read naming the version it has waits
   * until the state changes, or about 15 seconds.
   */
  commandRegistry.register('browser:view', async (panelId: PaneCommandValue, afterValue: PaneCommandValue): Promise<PaneCommandValue> => {
    if (paneCommandCaller() || teammatePaneCaller()) throw new PaneError('ERR_BROWSER_SCREENS_ONLY', 'This channel belongs to the person\'s screens. Nothing ran.', 'Agents use runpane browser.');
    const id = decodeOptionalBoundary(panelId, boundary.string);
    const after = decodeOptionalBoundary(afterValue, boundary.number) ?? 0;
    const tab = id ? host.tab(id) : undefined;
    if (!id || !tab) return goneView();
    const page = host.page(id);
    if (page && !page.isDestroyed()) followPage(id, page);
    const view = viewOf(id);
    await waitFor(view.waiters, VIEW_WAIT_MS, () => view.version > after || host.tab(id) === undefined);
    const now = host.tab(id);
    return now ? JSON.parse(JSON.stringify(tabView(id, now))) : goneView();
  });

  return () => {
    clearInterval(sweeper);
    stopPageInput();
    for (const timer of resizeTimers.values()) clearTimeout(timer);
    for (const timer of activeTimers.values()) clearTimeout(timer);
    signIn.dispose();
  };
}

/** `name` in `directory`, or "name (2).ext" and on when a file has it, as browsers name downloads. */
function unusedPath(directory: string, name: string): string {
  const { name: stem, ext } = path.parse(name);
  let file = path.join(directory, name);
  for (let copy = 2; existsSync(file); copy += 1) file = path.join(directory, `${stem} (${copy})${ext}`);
  return file;
}

/** Moves a file, copying it when the folders are on different disks. */
async function moveFile(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (cause) {
    if (!(cause instanceof Error) || !('code' in cause) || cause.code !== 'EXDEV') throw cause;
    await copyFile(from, to);
  }
}

/** Agents read and act only on http(s) pages (and a blank one): never a file: or chrome: page in a tab. */
function refuseNonWebPage(contents: BrowserPageContents, verb: 'shows' | 'is now on'): void {
  let protocol = '';
  try { protocol = new URL(contents.getURL()).protocol; } catch { protocol = ''; }
  if (protocol === 'http:' || protocol === 'https:' || contents.getURL() === 'about:blank' || contents.getURL() === '') return;
  throw new PaneError('ERR_BROWSER_URL_REFUSED', `The tab ${verb} a ${protocol || 'non-web'} page, and agents read and act only on http and https pages.${verb === 'is now on' ? ' The call ran; nothing more will on that page.' : ' Nothing ran.'}`, 'Load an http or https page with browser_navigate, or use another tab.');
}

/** Loading a web page is how an agent leaves a file: page, so only the page it lands on is checked. */
function loadsUrl(request: VerbRequest): boolean {
  return request.verb === 'navigate' && request.url !== undefined;
}

function devToolsOpen(contents: BrowserPageContents): boolean {
  return contents.isDevToolsOpened() || (contents.devToolsWebContents !== null && !contents.devToolsWebContents.isDestroyed());
}
