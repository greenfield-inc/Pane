import { randomUUID } from 'crypto';
import { PaneError } from '../../../../shared/paneError';
import { boundary, decodeBoundary, decodeOptionalBoundary, type JsonObject, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { isPrivateOrigin } from '../../../../shared/types/paneSecrets';
import { attachDebugger, type DebuggableContents } from '../debuggerLifetime';
import { LOGIN_MARK, loginWorldScript } from './loginScript';
import { PANE_WORLD_ID, pageCall } from './pageScript';
import type { BrowserPageSize } from '../../../../shared/types/panels';
import { pageZoomer, type PageZoomer, type ZoomableContents } from './pageZoom';
import type { BrowserInput, BrowserInputResult } from '../../../../shared/types/browserStream';

/**
 * The debugger methods the page driver may send, and nothing else: no Target, Browser, Storage or
 * Network method, so an agent's call never reaches another page, Pane's own window or a cookie.
 */
export const ALLOWED_CDP_METHODS: ReadonlySet<string> = new Set([
  'Page.enable',
  'Page.handleJavaScriptDialog',
  'Page.setInterceptFileChooserDialog',
  'Page.captureScreenshot',
  'Page.getLayoutMetrics',
  'Input.dispatchMouseEvent',
  // A person's typing in another site's frame, and only in a page that has its own window (inOtherSitesFrame).
  'Input.dispatchKeyEvent',
  'Input.insertText',
  'Runtime.evaluate',
  'Runtime.terminateExecution',
  // A secret's fill: a world made in the page's current document, and calls on its handle.
  'Page.getFrameTree',
  'Page.createIsolatedWorld',
  'Runtime.callFunctionOn',
  'DOM.getDocument',
  'DOM.querySelector',
  'DOM.setFileInputFiles',
  'Emulation.setFocusEmulationEnabled',
  'Page.setWebLifecycleState',
  'Emulation.setDeviceMetricsOverride',
  'Emulation.clearDeviceMetricsOverride',
  'Emulation.setTouchEmulationEnabled',
  'Emulation.setPageScaleFactor',
  'Page.startScreencast',
  'Page.stopScreencast',
  'Page.screencastFrameAck',
  'Input.dispatchTouchEvent',
]);

/** The parts of a browser tab's WebContents the driver uses (Electron's WebContents fits). */
export interface BrowserPageContents extends DebuggableContents, Pick<ZoomableContents, 'setVisualZoomLevelLimits'> {
  readonly id: number;
  getURL(): string;
  getTitle(): string;
  isLoading(): boolean;
  capturePage(): Promise<{ toPNG(): Buffer; getSize(): { width: number; height: number } }>;
  loadURL(url: string): Promise<void>;
  reload(): void;
  navigationHistory: { canGoBack(): boolean; goBack(): void; canGoForward(): boolean; goForward(): void };
  isDevToolsOpened(): boolean;
  /** Set while Pane's docked DevTools (setDevToolsWebContents) inspects the page, which isDevToolsOpened misses. */
  readonly devToolsWebContents: { isDestroyed(): boolean } | null;
  /** Chromium slows a hidden page's timers and painting while this is on. */
  setBackgroundThrottling(allowed: boolean): void;
  setAudioMuted(muted: boolean): void;
  /** Inserts text at the page's focus, whether or not the page has the window's focus. */
  insertText(text: string): Promise<void>;
  /** The frame with the page's focus, and the page's own; a frame from another site runs in another process. */
  readonly focusedFrame?: { processId: number } | null;
  readonly mainFrame?: { processId: number };
  /** The window that holds a tab's own view; a page in a window of its own has none. */
  readonly hostWebContents?: { id: number } | null;
  /** Sends a key to the page, whether or not it has the window's focus. */
  sendInputEvent(event: KeyInput): void;
  executeJavaScriptInIsolatedWorld(worldId: number, scripts: { code: string }[], userGesture?: boolean): Promise<JsonValue>;
  /** Loading and navigation; viewers on other screens also redraw the address, title and pointer from these. */
  on(event: 'did-stop-loading' | 'did-navigate' | 'did-navigate-in-page' | 'page-title-updated' | 'did-start-loading', listener: () => void): void;
  on(event: 'cursor-changed', listener: (event: Electron.Event, type: string) => void): void;
  /** Every input event the page gets, the person's and the agent's alike. */
  on(event: 'input-event', listener: (event: Electron.Event, input: { type: string }) => void): void;
  on(event: 'will-navigate', listener: (event: { preventDefault(): void; url: string }) => void): void;
  removeListener(event: 'did-stop-loading' | 'did-navigate', listener: () => void): void;
  debugger: DebuggableContents['debugger'] & {
    sendCommand(method: string, params?: JsonObject): Promise<JsonValue>;
    on(event: 'message', listener: (event: Electron.Event, method: string, params: JsonValue) => void): void;
    on(event: 'detach', listener: () => void): void;
  };
}

export interface PendingDialog { type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'; message: string; defaultPrompt?: string }
export interface FileChooser { multiple: boolean }

/** What an action leaves for the agent to know: a dialog or file picker it opened. */
export interface ActionOutcome { dialog?: PendingDialog; fileChooser?: FileChooser }

export interface PagePoint { x: number; y: number }
export type ClickTarget = { ref: string } | PagePoint;
export interface PageReading { url: string; title: string; snapshot: string; truncated: boolean; controlsCut?: boolean }
export interface PageScreenshot { png: Buffer; width: number; height: number }
export interface Evaluated { value: JsonValue; truncated: boolean }
/** Where a secret may go: only on `sites`, or with `anySite` on any site, `sites` being the ones saved for it. */
interface SecretPlaces { sites: readonly string[]; anySite?: true }
/** A secret, as the driver needs it: where it may go, its value once that is known to be fine, and the record of its use. */
export interface LoginToFill extends SecretPlaces {
  /** `<project>/<NAME>`, for messages. */
  key: string;
  /** The tab of the agent that fills it. */
  agent: string;
  /** The agent says the site it was last asked about is the right one. */
  confirmed?: boolean;
  read(): Promise<{ value: string } & SecretPlaces>;
  record(site: string): Promise<void>;
}
interface Chord { key: string; modifiers: number }

const readingSchema = boundary.object({ snapshot: boundary.string, truncated: boundary.boolean, controlsCut: boundary.optional(boundary.boolean), url: boundary.string, title: boundary.string });
/** A ref call the page refused: the ref is stale, or the element is not ready yet. */
const refusalSchema = boundary.object({ stale: boundary.optional(boundary.string), wait: boundary.optional(boundary.string) });
const pointSchema = boundary.object({ x: boundary.number, y: boundary.number });
const loginCheckSchema = boundary.object({ origin: boundary.string, problem: boundary.optional(boundary.string) });
const loginFillSchema = boundary.object({ problem: boundary.optional(boundary.string), partly: boundary.optional(boundary.boolean) });
const frameTreeSchema = boundary.object({ frameTree: boundary.object({ frame: boundary.object({ id: boundary.string, loaderId: boundary.string }) }) });
const worldSchema = boundary.object({ executionContextId: boundary.number });
const handleSchema = boundary.object({ result: boundary.object({ objectId: boundary.string }) });
const returnedSchema = boundary.object({ result: boundary.object({ value: boundary.json }) });
const checkSchema = boundary.object({ met: boundary.boolean, stale: boundary.optional(boundary.string) });
const sizeSchema = boundary.object({ width: boundary.number, height: boundary.number });
const stillViewSchema = boundary.object({ width: boundary.number, height: boundary.number, x: boundary.number, y: boundary.number, ratio: boundary.number });
const layoutSchema = boundary.object({ cssContentSize: sizeSchema, cssLayoutViewport: boundary.object({ clientWidth: boundary.number, clientHeight: boundary.number }) });
const screenshotSchema = boundary.object({ data: boundary.string });
const nodeSchema = boundary.object({ nodeId: boundary.number });
const documentSchema = boundary.object({ root: nodeSchema });
const evaluateSchema = boundary.object({
  result: boundary.optional(boundary.object({ value: boundary.optional(boundary.json) })),
  exceptionDetails: boundary.optional(boundary.object({ text: boundary.optional(boundary.string), exception: boundary.optional(boundary.object({ description: boundary.optional(boundary.string) })) })),
});
const dialogEventSchema = boundary.object({ type: boundary.string, message: boundary.string, defaultPrompt: boundary.optional(boundary.string) });
const chooserEventSchema = boundary.object({ backendNodeId: boundary.number, mode: boundary.string });
const frameEventSchema = boundary.object({ frame: boundary.object({ parentId: boundary.optional(boundary.string) }) });
const screencastFrameSchema = boundary.object({ data: boundary.string, sessionId: boundary.number, metadata: boundary.object({ deviceWidth: boundary.number, deviceHeight: boundary.number }) });
const fieldSchema = boundary.optional(boundary.union(boundary.literal('text'), boundary.literal('password'), boundary.literal(null)));

/** One encoded frame of the page: JPEG base64, and the page's CSS size it shows. */
export interface ScreencastFrame { data: string; width: number; height: number }
/** How the page is encoded for viewers: the largest frame size in device pixels, and JPEG quality. */
export interface ScreencastSettings { maxWidth: number; maxHeight: number; quality: number }

/** How long an action waits for its element to become visible, enabled and uncovered. */
const ACTIONABLE_WAIT_MS = 5_000;
/** How long after its input an action looks for a dialog or file picker it opened. */
const SETTLE_MS = 150;
/**
 * How long the page keeps its emulated focus after the agent's last call: longer than an agent's
 * turn between calls, so a typeahead menu stays open from typing to clicking a suggestion. The
 * person taking over or the tab closing ends it sooner.
 */
const FOCUS_LINGER_MS = 60_000;
const NAVIGATION_WAIT_MS = 30_000;
/** How long one call into the page script may take (a blocked page never answers). */
const PAGE_CALL_MS = 10_000;
const EVALUATE_TIMEOUT_MS = 30_000;
const EVALUATE_RESULT_LIMIT = 64 * 1024;
/** How long a screenshot may wait for the page to paint. */
const CAPTURE_MS = 15_000;
/** How long a page that answers may take to be laid out at a size its window took. */
const SIZE_SHOWN_MS = 2_000;
export const WAIT_DEFAULT_MS = 10_000;
export const WAIT_MAX_MS = 120_000;

const MODIFIERS = new Map([['alt', 1], ['control', 2], ['ctrl', 2], ['meta', 4], ['cmd', 4], ['command', 4], ['shift', 8]]);
/** A key as Electron's sendInputEvent takes it. */
interface KeyInput { type: 'keyDown' | 'char' | 'keyUp'; keyCode: string; modifiers?: Array<'alt' | 'control' | 'meta' | 'shift'> }
/** A key: Electron's name for it, its Windows key code (the debugger's name for it), and the text it types. */
interface NamedKey { electron: string; code: number; text?: string }
const NAMED_KEYS = new Map<string, NamedKey>([
  ['Enter', { electron: 'Return', code: 13, text: '\r' }], ['Tab', { electron: 'Tab', code: 9 }], ['Escape', { electron: 'Escape', code: 27 }],
  ['Backspace', { electron: 'Backspace', code: 8 }], ['Delete', { electron: 'Delete', code: 46 }],
  ['ArrowLeft', { electron: 'Left', code: 37 }], ['ArrowUp', { electron: 'Up', code: 38 }], ['ArrowRight', { electron: 'Right', code: 39 }], ['ArrowDown', { electron: 'Down', code: 40 }],
  ['Home', { electron: 'Home', code: 36 }], ['End', { electron: 'End', code: 35 }], ['PageUp', { electron: 'PageUp', code: 33 }], ['PageDown', { electron: 'PageDown', code: 34 }],
  [' ', { electron: 'Space', code: 32, text: ' ' }], ['Space', { electron: 'Space', code: 32, text: ' ' }],
]);
const MODIFIER_NAMES = [[1, 'alt'], [2, 'control'], [4, 'meta'], [8, 'shift']] as const;
/** Editing commands a modifier chord runs (macOS runs them from its menu, which a sent key never reaches). */
const CHORD_COMMANDS = new Map([['a', 'selectAll'], ['z', 'undo']]);

/** Whether a chord copies, cuts or pastes: this computer's clipboard is its person's, so the driver never sends one. */
function usesClipboard(key: string, modifiers: number): boolean {
  const mac = process.platform === 'darwin';
  // On macOS, Ctrl+C is an ordinary key (a web terminal's interrupt).
  return ((modifiers & (mac ? 4 : 6)) !== 0 && ['c', 'x', 'v'].includes(key.toLowerCase())) || (!mac && key === 'Delete' && (modifiers & 8) !== 0);
}

function stale(reason: string): PaneError {
  return new PaneError('ERR_BROWSER_STALE_REF', `${reason} Nothing ran.`, 'Call browser_snapshot for fresh refs, then try again with one of them.');
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** The driver of each page, so Pane's own key handling can tell an agent's keys from the person's. */
const drivers = new Map<number, PageDriver>();

/**
 * Whether input arriving at this page now is an agent's. Pane's webview hotkey forwarder skips it,
 * so an agent's Meta+W reaches the page instead of closing a Pane tab.
 */
export function agentInputInFlight(webContentsId: number): boolean {
  return drivers.get(webContentsId)?.isAgentInput() ?? false;
}

/**
 * Whether the key this page is getting right now is one the driver sends. Electron reports a sent
 * key before sendInputEvent returns, so this tells the person's keys apart even mid-click, when
 * syntheticInputInFlight can't.
 */
export function driverSendingKey(webContentsId: number): boolean {
  return drivers.get(webContentsId)?.sendingKey ?? false;
}

/** The agent (by its tab) whose call is opening what this page opens now; undefined when the person may have. */
export function agentOpening(webContentsId: number): string | undefined {
  return drivers.get(webContentsId)?.callingAgent();
}

/** How long a page may focus itself with the activation a click gave it (Chromium's is 5 s). */
const CLICK_ACTIVATION_MS = 6_000;

/**
 * Whether an agent's click (or one from another screen) may have moved the window's keyboard focus
 * into this page. Chromium does that when a click lands in a page, or when the page focuses itself
 * with the activation a click gave it: the person's next keys would go to the page. False once the
 * person clicked in the page themselves, until they leave it, and for a page nobody else clicked in.
 */
export function pageMayHaveTakenFocus(webContentsId: number, now = Date.now()): boolean {
  return drivers.get(webContentsId)?.mayHaveTakenFocus(now) ?? false;
}

/** The person left this page: an earlier click of theirs says nothing about the next focus move. */
export function personLeftPage(webContentsId: number): void {
  drivers.get(webContentsId)?.personLeft();
}

/**
 * Whether input arriving at this page now is synthetic: an agent's, or a person's sent from
 * another screen. Neither may raise the host's own menus or run Pane's shortcuts on the host.
 */
export function syntheticInputInFlight(webContentsId: number): boolean {
  const driver = drivers.get(webContentsId);
  return driver !== undefined && (driver.isAgentInput() || driver.isForwardedInput());
}

/**
 * Drives one browser tab's page for agents. With pageZoom.ts, it is the only module that sends
 * debugger commands to a tab, and it sends only ALLOWED_CDP_METHODS, attached through attachDebugger. Reading the page and
 * resolving refs runs in an isolated world (pageScript.ts); input goes through the debugger as
 * real mouse and key events, aimed at this page only, so it never lands in Pane's own window.
 */
export class PageDriver {
  private dialog: PendingDialog | undefined;
  private chooser: (FileChooser & { backendNodeId: number }) | undefined;
  private listening = false;
  private refsRevoked = false;
  private dispatching = 0;
  private lastDispatchEnd = 0;
  private lastPersonInput = 0;
  /** The agent's call that acts on the page now. */
  private call: { agent: string; startedAt: number } | undefined;
  /** When the driver last sent a press, and those it sent that the page has not reported yet, oldest first. */
  private lastSentPress = -Infinity;
  private readonly pressesInFlight: object[] = [];
  private lastPersonPress = -Infinity;
  /** True only while sendInputEvent delivers one of the driver's own keys. */
  sendingKey = false;
  private awake = false;
  /** The page was frozen for idling, and stays so until it is woken (a detached debugger does not thaw it). */
  private frozen = false;
  private awakeChanges: Promise<void> = Promise.resolve();
  private unfocusTimer: NodeJS.Timeout | undefined;
  private screenshots: Promise<void> = Promise.resolve();
  /** The newest resize of the page's hidden window, how often one was applied, and the one waiting its turn. */
  private resize: (() => void) | undefined;
  private resizes = 0;
  private resizing: Promise<void> | undefined;
  /** The read of the page's size it has not answered yet, and what ends it without an answer. */
  private sizeRead: Promise<{ width: number; height: number } | 'retry' | undefined> | undefined;
  private dropSizeRead: (() => void) | undefined;
  private actions: Promise<void> = Promise.resolve();
  private readonly dialogWaiters = new Set<() => void>();
  /** Hear each debugger event the page sends (a dialog or file picker opening), for viewers' state. */
  private readonly eventListeners = new Set<(method: string) => void>();
  /** The size a viewer in control gave the page; undefined while it fills its own view. */
  private size: BrowserPageSize | undefined;
  /** The screencast while viewers watch: its settings, who hears frames, and the frame waiting for its ack. */
  private cast: { settings: ScreencastSettings; onFrame: (frame: ScreencastFrame) => void; unacked?: number } | undefined;
  private forwarding = 0;
  private lastForwardEnd = 0;
  /** An agent ran a script in this page's life, so a login never goes into it: the script may still be listening. */
  private scripted = false;
  /** A login was filled in this page's life; its documents say whether they hold it (pageScript's holdsLogin). */
  private filled = false;
  /** What an agent was last asked to confirm: the agent, secret, page load and address. Confirming it counts once. */
  private askedSite: string | undefined;
  /** Stops the page putting a filled login in an address, until the document that holds it goes. */
  private addressGuard: ((url: string) => boolean) | undefined;
  private guardListening = false;
  /** What an action's result must say about something Pane stopped. */
  private notice: string | undefined;

  /** Sizes still waiting their turn: until they ran, `size` is not the one the page ends with. */
  private sizing = 0;

  /** The page's zoom, which it shares with the tab's toolbar. */
  private readonly zoomer: PageZoomer;

  /** `captureMs`: how long a screenshot may wait for the page to paint before the queue gives up on it. */
  constructor(private readonly contents: BrowserPageContents, private readonly captureMs = CAPTURE_MS) {
    this.zoomer = pageZoomer(contents);
    drivers.set(contents.id, this);
    // A new document never answers what the one before it was asked.
    contents.on('did-stop-loading', () => this.dropSizeRead?.());
    contents.once('destroyed', () => {
      this.dropSizeRead?.();
      clearTimeout(this.unfocusTimer);
      this.unfocusTimer = undefined;
      if (drivers.get(contents.id) === this) drivers.delete(contents.id);
    });
  }

  get pendingDialog(): PendingDialog | undefined {
    return this.dialog;
  }

  /** Calls `listener` with each debugger event's method once the driver listens; returns the unsubscribe. */
  onEvent(listener: (method: string) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** The page's zoom, 1 being 100%; undefined while a phone's layout sets its scale. */
  get zoom(): number | undefined {
    return this.size?.mobile ? undefined : this.zoomer.zoom;
  }

  onZoom(listener: () => void): void {
    this.zoomer.onChange(listener);
  }

  /**
   * A point of the picture of the page (a frame, a screenshot, the tab) as the debugger takes it:
   * Chromium multiplies a mouse event's position by the page's zoom.
   */
  private async fromShown({ x, y }: PagePoint): Promise<{ x: number; y: number } & JsonObject> {
    await this.zoomer.settled();
    return { x: x / this.zoomer.zoom, y: y / this.zoomer.zoom };
  }

  /** Starts listening for the page's dialogs and file pickers now, before any call needs it. */
  listen(): Promise<void> {
    return this.attach();
  }

  /** Whether input the page sees now came from the agent (so it never reads as the person's). */
  isAgentInput(now = Date.now()): boolean {
    return this.dispatching > 0 || now - this.lastDispatchEnd < SETTLE_MS * 2;
  }

  /** An agent's call that acts on the page starts; the returned function ends it. */
  beginCall(agent: string): () => void {
    const call = { agent, startedAt: Date.now() };
    this.call = call;
    return () => { if (this.call === call) this.call = undefined; };
  }

  /** The agent whose call runs now, unless a click of the person's may still be opening things. */
  callingAgent(): string | undefined {
    const { call } = this;
    return call && Math.max(this.lastPersonInput, this.lastPersonPress) < call.startedAt - CLICK_ACTIVATION_MS ? call.agent : undefined;
  }

  /** Whether input the page sees now is the person's, sent from another screen (personInput). */
  isForwardedInput(now = Date.now()): boolean {
    return this.forwarding > 0 || now - this.lastForwardEnd < SETTLE_MS * 2;
  }

  /**
   * The person used the page: refs from before stop working, since the page may have changed.
   * On a linked computer this is also how the agent's computer learns the person is driving.
   */
  notePersonInput(now = Date.now(), keepFocus = false): void {
    this.lastPersonInput = now;
    this.revokeRefs(keepFocus);
  }

  /** Whether the person used the page in the last `holdMs` (they drive until they stop). */
  personDriving(holdMs: number, now = Date.now()): boolean {
    return now - this.lastPersonInput < holdMs;
  }

  /**
   * The page is getting a mouse or touch press. Chromium reports the driver's own before their reply,
   * so a press beyond those it is waiting for is the person's, even in the middle of an agent's click.
   */
  notePress(now = Date.now()): void {
    if (!this.pressesInFlight.shift()) this.lastPersonPress = now;
  }

  personLeft(): void {
    this.lastPersonPress = -Infinity;
  }

  mayHaveTakenFocus(now: number): boolean {
    return now - this.lastSentPress < CLICK_ACTIVATION_MS && now - this.lastPersonPress >= CLICK_ACTIVATION_MS;
  }

  /** Sends a mouse or touch press, counted so notePress can tell it from the person's. */
  private async sendPress(method: 'Input.dispatchMouseEvent' | 'Input.dispatchTouchEvent', params: JsonObject): Promise<void> {
    this.lastSentPress = Date.now();
    const press = {};
    this.pressesInFlight.push(press);
    await this.send(method, params).finally(() => {
      const unreported = this.pressesInFlight.indexOf(press);
      if (unreported >= 0) this.pressesInFlight.splice(unreported, 1);
    });
  }

  /** Refs from before now stop working until the next snapshot (the person took over). */
  revokeRefs(keepFocus = false): void {
    this.refsRevoked = true;
    // A person typing from another screen keeps the page's focus: blurring it per batch would close a typeahead list.
    if (!keepFocus) this.unfocusNow();
    void this.page('revoke').catch(() => undefined);
  }

  /** Turns focus emulation off FOCUS_LINGER_MS after the agent's last call. */
  private unfocusLater(): void {
    clearTimeout(this.unfocusTimer);
    this.unfocusTimer = setTimeout(() => this.unfocusNow(), FOCUS_LINGER_MS);
    this.unfocusTimer.unref?.();
  }

  private unfocusNow(): void {
    clearTimeout(this.unfocusTimer);
    this.unfocusTimer = undefined;
    // A page kept awake stays visible and focused until it is let idle (setAwake).
    if (this.awake) return;
    // A closed page has nothing to give focus back to; touching its debugger would throw.
    if (this.contents.isDestroyed()) return;
    if (this.contents.debugger.isAttached()) void this.send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => undefined);
  }

  /**
   * Keeps the page awake, or lets it idle. Awake, Chromium treats the page as visible and focused
   * wherever it is (a hidden window, a minimized or covered one, a locked screen): its timers and
   * frames run at full speed, `document.visibilityState` is `visible`, and it paints, so a capture
   * gets a picture. Idle, the page is whatever its view is: a page nobody sees is hidden, and
   * Chromium throttles it (timers about once a second, no frames), which is what saves power.
   *
   * `freezeWhenIdle` is for a page in a hidden window of main's own, which Chromium paints (or a
   * capture gets no picture on macOS) and so would never throttle: idle, it is also frozen. Measured
   * on Electron 43: Windows then hides and throttles it (a timer tick a second), macOS stops it
   * entirely, and a stopped page answers nothing until it is woken, so a call wakes it first.
   *
   * The same switches on Windows, macOS and Linux, and none depends on a window's state. Changes
   * apply one after another, in the order asked for; the promise settles when this one has.
   */
  setAwake(awake: boolean, freezeWhenIdle = false): Promise<void> {
    const applied = this.awakeChanges.then(() => this.applyAwake(awake, freezeWhenIdle));
    this.awakeChanges = applied.catch(() => undefined);
    return applied;
  }

  private async applyAwake(awake: boolean, freezeWhenIdle: boolean): Promise<void> {
    if (this.contents.isDestroyed()) return;
    if (this.awake === awake && (!awake || this.contents.debugger.isAttached())) return;
    this.awake = awake;
    if (awake) {
      await this.attach();
      if (this.frozen) {
        await this.send('Page.setWebLifecycleState', { state: 'active' });
        this.frozen = false;
      }
      await this.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      return;
    }
    // Typing keeps the page's focus a while longer (unfocusLater); its timer ends it.
    if (!this.unfocusTimer) this.unfocusNow();
    if (freezeWhenIdle && this.contents.debugger.isAttached()) {
      this.frozen = true;
      await this.send('Page.setWebLifecycleState', { state: 'frozen' });
    }
  }

  // Actions on one page run one at a time: two agents' typing never interleaves in one field.
  click(target: ClickTarget, button: 'left' | 'right' | 'middle', double: boolean): Promise<ActionOutcome & { x: number; y: number }> {
    return this.exclusive(() => this.clickNow(target, button, double));
  }

  type(ref: string, text: string, clear: boolean, submit: boolean): Promise<ActionOutcome> {
    return this.exclusive(() => this.typeNow(ref, text, clear, submit));
  }

  press(chord: string, ref: string | undefined): Promise<ActionOutcome> {
    return this.exclusive(() => this.pressNow(chord, ref));
  }

  select(ref: string, values: string[]): Promise<string[]> {
    return this.exclusive(() => this.selectNow(ref, values));
  }

  scroll(ref: string | undefined, dx: number, dy: number): Promise<void> {
    return this.exclusive(() => this.scrollNow(ref, dx, dy));
  }

  navigate(target: { url: string } | { history: 'back' | 'forward' | 'reload' }): Promise<void> {
    return this.exclusive(() => this.navigateNow(target));
  }

  answerDialog(accept: boolean, text: string | undefined): Promise<PendingDialog> {
    return this.exclusive(() => this.answerDialogNow(accept, text));
  }

  evaluate(expression: string, ref: string | undefined): Promise<Evaluated> {
    return this.exclusive(() => this.evaluateNow(expression, ref));
  }

  /** Puts a secret into the field behind `ref`; returns the site it went to. */
  fill(ref: string, login: LoginToFill): Promise<ActionOutcome & { site: string; sure: boolean }> {
    return this.exclusive(() => this.fillNow(ref, login));
  }

  /**
   * An agent's script is about to run where it reaches this page: here, or in a popup linked to it.
   * Refused while the page holds a filled login. Marked first and checked after, and a fill does the
   * reverse, so whichever comes second sees the other.
   */
  async noteScript(): Promise<void> {
    const before = this.scripted;
    this.scripted = true;
    if (!this.filled || await this.page('holdsLogin') === false) return;
    this.scripted = before;
    throw new PaneError('ERR_BROWSER_LOGIN_ON_PAGE', 'This page, or the one that opened it, holds a secret Pane filled, so scripts don\'t run on it. Nothing ran.', 'Use browser_snapshot and browser_screenshot. Scripts run again once that tab loads a new page (browser_navigate).');
  }

  /** Something Pane stopped since the last action, told once. */
  takeNotice(): string | undefined {
    const notice = this.notice;
    this.notice = undefined;
    return notice;
  }

  upload(ref: string | undefined, paths: string[]): Promise<void> {
    return this.exclusive(() => this.uploadNow(ref, paths));
  }

  private exclusive<Result>(work: () => Promise<Result>): Promise<Result> {
    // While the agent keeps calling, the page keeps its emulated focus.
    if (this.unfocusTimer) this.unfocusLater();
    const run = this.actions.then(work, work);
    this.actions = run.then(() => undefined, () => undefined);
    return run;
  }

  async snapshot(): Promise<PageReading> {
    if (this.unfocusTimer) this.unfocusLater();
    // Listening for dialogs from the first call means a dialog never leaves a read hanging.
    await this.attach();
    this.refuseWhileDialog();
    const reading = decodeOptionalBoundary(await this.page('snapshot'), readingSchema);
    if (!reading) throw new PaneError('ERR_BROWSER_PAGE_FAILED', 'The page did not return a snapshot.', 'Try again; if the page is still loading, call browser_wait first.');
    this.refsRevoked = false;
    return reading;
  }

  /**
   * Gives the page a viewer's size (a phone's with its mobile layout and touch), or lets it fill its
   * own view again. Agents' calls never change it.
   */
  async setPageSize(size: BrowserPageSize | undefined): Promise<void> {
    const has = () => JSON.stringify(size ?? null) === JSON.stringify(this.size ?? null);
    if (!this.sizing && has()) return;
    this.sizing += 1;
    try {
      await this.attach();
      // Clearing a size puts a zoomed page back to 100%.
      await this.zoomer.keeping(async () => { if (!has()) await this.sizePage(size); });
    } finally {
      this.sizing -= 1;
    }
  }

  private async sizePage(size: BrowserPageSize | undefined): Promise<void> {
    this.zoomer.hold(size?.mobile === true);
    await this.sendSize(size);
    await this.send('Emulation.setTouchEmulationEnabled', size?.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    this.size = size;
  }

  private sendSize(size: BrowserPageSize | undefined): Promise<JsonValue> {
    if (!size) return this.send('Emulation.clearDeviceMetricsOverride');
    return this.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: size.scale ?? 0, mobile: size.mobile });
  }

  /**
   * Chromium holds a page at one size while it captures it, and for good when the capture never ends
   * (the page reloaded meanwhile). Not waited for: a page that is blocked answers late.
   */
  private releaseSize(): void {
    if (this.contents.isDestroyed() || !this.contents.debugger.isAttached()) return;
    void this.sendSize(this.size).then(() => this.zoomer.restore()).catch(() => undefined);
  }

  /** A PNG of what the tab shows, or of the whole page. One capture per tab at a time. */
  async screenshot(fullPage: boolean): Promise<PageScreenshot> {
    // An open dialog blocks the page's renderer, so no capture would answer.
    await this.attach();
    this.refuseWhileDialog();
    return this.capture(() => this.screenshotNow(fullPage));
  }

  /**
   * A JPEG of the page now, for a viewer that starts watching: an idle page paints nothing, so the
   * screencast alone would leave it blank.
   */
  still(quality: number, settings?: ScreencastSettings): Promise<ScreencastFrame> {
    if (this.dialog) return Promise.reject(new PaneError('ERR_BROWSER_DIALOG_PENDING', 'The page has a dialog open, so it can give no picture now.', 'Answer the dialog.'));
    return this.capture(async () => {
      await this.attach();
      // The size screencast frames report (the view, scrollbars included, or a viewer's size), so
      // input on this still maps the same way as on frames.
      const view = decodeBoundary(await this.send('Runtime.evaluate', { expression: '({ width: innerWidth, height: innerHeight, x: scrollX, y: scrollY, ratio: devicePixelRatio })', returnByValue: true }), boundary.object({ result: boundary.object({ value: stillViewSchema }) })).result.value;
      const size = this.size ?? view;
      // No larger than the frames: a Retina host would otherwise send a 2560 px still on every load.
      const scale = settings ? Math.min(1, settings.maxWidth / (size.width * view.ratio), settings.maxHeight / (size.height * view.ratio)) : 1;
      // A clip is a box of the page at 100%, so a zoomed page is captured as it shows.
      const clip = { x: view.x, y: view.y, width: size.width, height: size.height, scale };
      const shot = decodeBoundary(await this.send('Page.captureScreenshot', this.zoomer.zoom === 1 ? { format: 'jpeg', quality, clip } : { format: 'jpeg', quality }), screenshotSchema);
      return { data: shot.data, width: size.width, height: size.height };
    });
  }

  /**
   * One capture per tab at a time (Chromium 150 can crash on overlapping ones): screenshots queue,
   * and the screencast pauses while one runs.
   */
  private capture<Result>(work: () => Promise<Result>): Promise<Result> {
    const run = this.screenshots.then(async () => {
      const cast = this.cast;
      if (cast) await this.send('Page.stopScreencast').catch(() => undefined);
      let timer: NodeJS.Timeout | undefined;
      try {
        return await this.zoomer.keeping(() => {
          let gaveUp = false;
          // A page that never paints never answers a capture: give up, so the queue never jams.
          const late = new Promise<never>((_, reject) => {
            timer = setTimeout(() => { gaveUp = true; this.releaseSize(); reject(new PaneError('ERR_BROWSER_SCREENSHOT_TIMEOUT', `The page gave no picture within ${this.captureMs / 1000} seconds. Pane's window on this computer may be minimized or covered, and the page doesn't paint then. Nothing was saved.`, 'Read the page with browser_snapshot instead, or ask the person to bring Pane\'s window forward and try again.')); }, this.captureMs);
          });
          const resizes = this.resizes;
          const shooting = work();
          // One that answers after Pane gave up on it can still put the page back to 100%, and to the
          // size it had when the capture began.
          const ended = () => {
            if (!gaveUp) return;
            void this.zoomer.restore();
            void this.zoomer.keeping(() => this.sendSize(this.size)).catch(() => undefined);
            if (this.resize && this.resizes !== resizes) void this.resizeWindow(this.resize).catch(() => undefined);
          };
          shooting.then(ended, ended);
          return Promise.race([shooting, late]);
        });
      } finally {
        clearTimeout(timer);
        if (cast && this.cast === cast && !this.contents.isDestroyed()) await this.send('Page.startScreencast', { format: 'jpeg', ...cast.settings, everyNthFrame: 1 }).catch(() => undefined);
      }
    });
    this.screenshots = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * Runs `resize`, which resizes the hidden window the page is in. Chromium drops a resize that lands
   * during a capture, so it waits for the captures asked for before it, and only the newest one
   * waiting runs. It waits no longer than one capture may take: then it runs anyway, and once more
   * when its turn comes, as the capture it overlapped may have dropped it.
   */
  resizeWindow(resize: () => void): Promise<void> {
    this.resize = resize;
    if (this.resizing) return this.resizing;
    const apply = () => {
      this.resizes += 1;
      if (!this.contents.isDestroyed()) this.resize?.();
    };
    const turn = this.screenshots;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), this.captureMs); });
    const first = Promise.race([turn, late]).finally(() => clearTimeout(timer));
    const applied = first.then(() => {
      this.resizing = undefined;
      apply();
    });
    this.resizing = applied;
    this.screenshots = turn.then(async () => {
      await applied;
      if (await first === 'late') apply();
    }).catch(() => undefined);
    return applied;
  }

  /**
   * Whether the page is laid out at `size`, within a pixel of its display's rounding. A page that is
   * loading, busy or showing a dialog has not answered, so this waits for it; once it answers, the
   * page has SIZE_SHOWN_MS to get there.
   */
  async showsSize(size: { width: number; height: number }): Promise<boolean> {
    let deadline: number | undefined;
    while (!this.contents.isDestroyed()) {
      const now = await this.readSize();
      if (now === 'retry') continue;
      if (now && Math.abs(now.width - size.width) <= 1 && Math.abs(now.height - size.height) <= 1) return true;
      deadline ??= Date.now() + SIZE_SHOWN_MS;
      if (Date.now() >= deadline) return false;
      await sleep(50);
    }
    return false;
  }

  /** The page's size, from one read at a time; `retry` when the page loaded or closed before it answered. */
  private readSize(): Promise<{ width: number; height: number } | 'retry' | undefined> {
    if (this.sizeRead) return this.sizeRead;
    const answer = this.contents.executeJavaScriptInIsolatedWorld(PANE_WORLD_ID, [{ code: '({ width: innerWidth, height: innerHeight })' }], false)
      .then(value => decodeOptionalBoundary(value, sizeSchema), () => undefined);
    const gone = new Promise<'retry'>(resolve => { this.dropSizeRead = () => resolve('retry'); });
    const read = Promise.race([answer, gone]).finally(() => { this.sizeRead = undefined; });
    this.sizeRead = read;
    return read;
  }

  /**
   * Encodes the page while viewers watch (CDP screencast): `onFrame` hears each frame, and Chromium
   * sends the next only after `ackFrame`, so the rate follows the viewers' reads. Restarts with new
   * settings when they change.
   */
  async startScreencast(settings: ScreencastSettings, onFrame: (frame: ScreencastFrame) => void): Promise<void> {
    if (this.cast && JSON.stringify(this.cast.settings) === JSON.stringify(settings)) {
      // Still running: keep the frame waiting for its ack, or Chromium never sends the next.
      this.cast.onFrame = onFrame;
      return;
    }
    this.cast = { settings, onFrame };
    await this.attach();
    // In the capture queue, so it never starts while a screenshot or still is being taken.
    const start = this.screenshots.then(() => (this.cast?.settings === settings ? this.send('Page.startScreencast', { format: 'jpeg', ...settings, everyNthFrame: 1 }) : undefined));
    this.screenshots = start.then(() => undefined, () => undefined);
    await start;
  }

  async stopScreencast(): Promise<void> {
    if (!this.cast) return;
    this.cast = undefined;
    if (!this.contents.isDestroyed() && this.contents.debugger.isAttached()) await this.send('Page.stopScreencast').catch(() => undefined);
  }

  /** A viewer took the newest frame: Chromium may send the next one. */
  ackFrame(): void {
    const id = this.cast?.unacked;
    if (id === undefined || !this.cast) return;
    this.cast.unacked = undefined;
    void this.send('Page.screencastFrameAck', { sessionId: id }).catch(() => undefined);
  }

  /**
   * The person's input from another screen, in order. It counts as the person's, never the
   * agent's (isForwardedInput), and reaches only this page. Returns the field that has focus after
   * it, and the text a copy or cut took.
   */
  async personInput(batch: readonly BrowserInput[]): Promise<BrowserInputResult> {
    // While a dialog is open, every command that reaches the page waits behind it (the input that
    // opened it has not returned): answer it with the browser-side command alone, and send nothing else.
    if (this.dialog) {
      const answer = batch.find(input => input.kind === 'dialog');
      if (answer?.kind === 'dialog') {
        await this.send('Page.handleJavaScriptDialog', answer.text === undefined ? { accept: answer.accept } : { accept: answer.accept, promptText: answer.text });
        this.dialog = undefined;
      }
      return { field: null };
    }
    await this.attach();
    // A pointer only passing over the page (hover) gives it no focus.
    const hoverOnly = batch.every(input => input.kind === 'mouse' && input.action === 'move');
    if (!hoverOnly) await this.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    // A click, tap or Enter may open a file picker: it comes to Pane, so the screen offers its own
    // (the host's dialog would open where nobody sits).
    const mayOpenPicker = batch.some(input => (input.kind === 'mouse' && input.action === 'up') || (input.kind === 'touch' && input.action === 'end') || (input.kind === 'key' && (input.key === 'Enter' || input.key === ' ')));
    if (mayOpenPicker) await this.send('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => undefined);
    this.forwarding += 1;
    let copied: string | undefined;
    // An alert the input opens blocks the page, and the input's own reply waits for its answer:
    // the batch ends there, and the screen shows the dialog.
    let dialogOpened = false;
    let waiter: (() => void) | undefined;
    const opened = new Promise<'dialog'>(resolve => { waiter = () => { dialogOpened = true; resolve('dialog'); }; this.dialogWaiters.add(waiter); });
    try {
      for (const input of batch) {
        if (dialogOpened || (this.dialog && input.kind !== 'dialog')) break;
        const applying = this.personOne(input);
        applying.catch(() => undefined);
        const took = await Promise.race([applying, opened]);
        if (took !== undefined && took !== 'dialog') copied = took;
      }
      if (mayOpenPicker && !dialogOpened) await Promise.race([sleep(SETTLE_MS), opened]);
    } finally {
      // Only this batch's waiter: an agent's input or another screen's may be waiting too.
      if (waiter) this.dialogWaiters.delete(waiter);
      this.forwarding -= 1;
      this.lastForwardEnd = Date.now();
      if (mayOpenPicker) void this.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => undefined);
      if (!hoverOnly) this.unfocusLater();
    }
    const field = this.dialog ? null : decodeOptionalBoundary(await this.page('focusedField').catch(() => null), fieldSchema) ?? null;
    const result: BrowserInputResult = { field };
    if (copied !== undefined) result.copied = copied;
    return result;
  }

  /**
   * The person's pointer passing over the page from another screen (hover, for menus and the
   * pointer's shape). It changes nothing a repeat would undo, so it needs no focus, takeover or answer.
   */
  async hover(x: number, y: number): Promise<void> {
    if (this.dialog) return;
    await this.attach();
    this.forwarding += 1;
    try {
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...await this.fromShown({ x, y }), button: 'none' });
    } finally {
      this.forwarding -= 1;
      this.lastForwardEnd = Date.now();
    }
  }

  /** Applies one input; returns the copied text for a copy or cut chord. */
  private async personOne(input: BrowserInput): Promise<string | undefined> {
    switch (input.kind) {
      case 'mouse': {
        const type = input.action === 'move' ? 'mouseMoved' : input.action === 'down' ? 'mousePressed' : 'mouseReleased';
        const event = { type, ...await this.fromShown(input), button: input.button, clickCount: input.clicks, modifiers: input.modifiers };
        await (input.action === 'down' ? this.sendPress('Input.dispatchMouseEvent', event) : this.send('Input.dispatchMouseEvent', event));
        return undefined;
      }
      case 'wheel':
        await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...await this.fromShown(input), deltaX: input.dx, deltaY: input.dy });
        return undefined;
      case 'touch': {
        const type = input.action === 'start' ? 'touchStart' : input.action === 'move' ? 'touchMove' : 'touchEnd';
        const event = { type, touchPoints: input.action === 'end' ? [] : [await this.fromShown(input)] };
        await (input.action === 'start' ? this.sendPress('Input.dispatchTouchEvent', event) : this.send('Input.dispatchTouchEvent', event));
        return undefined;
      }
      case 'zoom':
        await this.zoomer.step(input.step);
        return undefined;
      case 'pinch':
        await this.zoomer.pinch(input);
        return undefined;
      case 'key': {
        // A lone modifier, or a key Pane has no name for (F5, media keys), changes nothing in the page.
        if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Unidentified', 'Process'].includes(input.key)) return undefined;
        if (!NAMED_KEYS.has(input.key) && [...input.key].length !== 1) return undefined;
        const takes = (input.modifiers & 6) !== 0 && ['c', 'x'].includes(input.key.toLowerCase());
        // The screen has its own clipboard: it gets the selected text back, and sends a paste as text.
        // Ctrl+X cuts on any computer: that screen may not be a Mac.
        const cut = takes && input.key.toLowerCase() === 'x';
        const before = takes ? decodeOptionalBoundary(await this.page('selection', cut).catch(() => null), boundary.string) : undefined;
        if (!cut && !usesClipboard(input.key, input.modifiers)) await (this.inOtherSitesFrame() ? this.keyInFrame(input.key, input.modifiers) : this.key(input.key, input.modifiers));
        return takes ? before ?? '' : undefined;
      }
      case 'text':
        if (input.text) await (this.inOtherSitesFrame() ? this.send('Input.insertText', { text: input.text }) : this.contents.insertText(input.text));
        return undefined;
      case 'navigate':
        // Only web pages, as for agents: a screen never makes the host open a file: or app link.
        if (/^https?:\/\//i.test(input.url)) await this.contents.loadURL(input.url).catch(() => undefined);
        return undefined;
      case 'history': {
        const history = this.contents.navigationHistory;
        if (input.go === 'back' && history.canGoBack()) history.goBack();
        else if (input.go === 'forward' && history.canGoForward()) history.goForward();
        else if (input.go === 'reload') this.contents.reload();
        return undefined;
      }
      case 'dialog':
        if (this.dialog) await this.answerDialogNow(input.accept, input.text);
        return undefined;
      case 'files':
      case 'files-cancel':
        // The caller writes the files and sets them (setChooserFiles); a cancel just forgets the picker.
        if (input.kind === 'files-cancel') this.chooser = undefined;
        return undefined;
    }
  }

  /** The file picker the page opened for the person, if any. */
  get pendingChooser(): FileChooser | undefined {
    return this.chooser ? { multiple: this.chooser.multiple } : undefined;
  }

  /** Puts files (already on this computer) into the file picker the page opened for the person. */
  async setChooserFiles(paths: string[]): Promise<void> {
    const chooser = this.chooser;
    if (!chooser) return;
    await this.send('DOM.setFileInputFiles', { files: chooser.multiple ? paths : paths.slice(0, 1), backendNodeId: chooser.backendNodeId });
    this.chooser = undefined;
  }

  private async screenshotNow(fullPage: boolean): Promise<PageScreenshot> {
    const size = this.size;
    if (!fullPage && size) {
      // The view is the tab's size, and the page a viewer's: the debugger captures the emulated
      // viewport at its own size, where it is scrolled to (a clip would be in document coordinates).
      const shot = decodeBoundary(await this.send('Page.captureScreenshot', { format: 'png' }), screenshotSchema);
      // The PNG is in device pixels (2x on a Retina host), as capturePage's is: report its own size.
      const png = Buffer.from(shot.data, 'base64');
      return { png, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
    }
    if (!fullPage) {
      const image = await this.contents.capturePage();
      const size = image.getSize();
      return { png: image.toPNG(), width: size.width, height: size.height };
    }
    await this.attach();
    const content = decodeBoundary(await this.send('Page.getLayoutMetrics'), layoutSchema).cssContentSize;
    const width = Math.ceil(content.width);
    const height = Math.min(Math.ceil(content.height), 16_384);
    const shot = decodeBoundary(await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } }), screenshotSchema);
    return { png: Buffer.from(shot.data, 'base64'), width, height };
  }

  private async clickNow(target: ClickTarget, button: 'left' | 'right' | 'middle', double: boolean): Promise<ActionOutcome & { x: number; y: number }> {
    this.refuseWhileDialog();
    await this.zoomer.settled();
    const { x, y } = 'ref' in target ? await this.actionablePoint(target.ref) : await this.fromShown(target);
    const shown = 'ref' in target ? { x: x * this.zoomer.zoom, y: y * this.zoomer.zoom } : { x: target.x, y: target.y };
    const outcome = await this.input(async () => {
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
      for (let count = 1; count <= (double ? 2 : 1); count += 1) {
        await this.sendPress('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: count });
        await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: count });
      }
    }, true);
    // Where it shows, for the agent's cursor.
    return { ...outcome, ...shown };
  }

  private async typeNow(ref: string, text: string, clear: boolean, submit: boolean): Promise<ActionOutcome> {
    this.refuseWhileDialog();
    await this.focus(ref, clear);
    return this.input(async () => {
      if (clear) await this.key('Backspace', 0);
      // Electron's insertText reaches a page without focus; the debugger's drops the text there.
      if (text) await this.contents.insertText(text);
      if (submit) await this.key('Enter', 0);
    }, false);
  }

  /**
   * Fills a secret. The value is read only after the page's own origin and field are known to be
   * fine, and goes only to a handle in that document: if the page navigates first, Chromium drops the
   * handle and the value goes nowhere. The document checks its origin and the field again as it fills.
   */
  private async fillNow(ref: string, login: LoginToFill): Promise<ActionOutcome & { site: string; sure: boolean }> {
    this.refuseWhileDialog();
    this.refuseScripted();
    await this.attach();
    const token = `pane-${randomUUID()}`;
    await this.withRef(ref, () => this.page('mark', ref, LOGIN_MARK, token));
    let world: { handle: string; pageLoad: string };
    let found: { origin: string; problem?: string };
    try {
      world = await this.loginWorld();
      found = decodeBoundary(await this.callLogin(world.handle, 'check', [LOGIN_MARK, token]), loginCheckSchema);
    } catch {
      throw new PaneError('ERR_BROWSER_LOGIN_FIELD', 'The page changed while Pane checked the field. Nothing was filled.', 'Call browser_snapshot, then try again.');
    }
    const asking = [login.agent, login.key, world.pageLoad, found.origin].join(' ');
    const confirmed = login.confirmed === true && this.askedSite === asking;
    if (confirmed) this.askedSite = undefined;
    const check = (places: SecretPlaces) => this.checkSite(login.key, places, found.origin, confirmed, asking);
    check(login);
    if (found.problem) throw refusedField(ref, found.problem, 'Nothing was filled.');
    const { value, ...places } = await login.read();
    check(places);
    await login.record(found.origin);
    // From here the document counts as holding the login, whatever becomes of the fill.
    this.filled = true;
    await this.page('holdLogin');
    this.refuseScripted();
    this.guardAddress(value);
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    let problem: string | undefined;
    let partly: boolean | undefined;
    let cutOff = false;
    const outcome = await this.input(async () => {
      try {
        ({ problem, partly } = decodeBoundary(await this.callLogin(world.handle, 'fill', [value, [found.origin]]), loginFillSchema));
      } catch {
        // The page left partway (a PIN that submits itself), or it stopped answering. The cause is never shown: it can quote the call.
        cutOff = true;
      }
    }, true);
    if (problem) throw refusedField(ref, problem, partly ? 'It may be partly filled.' : 'Nothing was filled.');
    // Pane can't tell a page that left before the value arrived from one that submitted by itself once it had it.
    return { ...outcome, site: found.origin, sure: !cutOff || outcome.dialog !== undefined };
  }

  /**
   * Throws unless the secret may go to a page at `origin`. A normal secret goes on its saved sites, or on any
   * https page when it has none; anywhere else the agent is shown both addresses and has to confirm this one.
   */
  private checkSite(key: string, { sites, anySite }: SecretPlaces, origin: string, confirmed: boolean, asking: string): void {
    if (sites.includes(origin)) return;
    if (!anySite || !/^https?:/.test(origin)) throw refusedSite(key, origin, sites, anySite === true);
    const encrypted = isPrivateOrigin(origin);
    if (confirmed || (encrypted && sites.length === 0)) return;
    this.askedSite = asking;
    throw new PaneError(
      'ERR_BROWSER_CONFIRM_SITE',
      `${sites.length > 0 ? `${key} is saved for ${sites.join(', ')}.` : `${key} has no saved website.`} This page is ${origin}${encrypted ? '' : ', which is not encrypted'}. Nothing was filled yet.`,
      'If this is the right site, run it again with --confirm-site (browser_fill: confirmSite true). If not, open the right one.',
    );
  }

  private refuseScripted(): void {
    if (!this.scripted) return;
    throw new PaneError('ERR_BROWSER_LOGIN_SCRIPTED', 'An agent ran a script in this tab, and that script could read a secret filled here. Nothing was filled.', 'Open the page in a new tab (browser_close this one if you opened it, then browser_open), and fill the secret there before any browser_evaluate.');
  }

  /** A handle to a fresh isolated world in the page's current document, gone once that document is, and that document's load. */
  private async loginWorld(): Promise<{ handle: string; pageLoad: string }> {
    const { id: frameId, loaderId } = decodeBoundary(await this.send('Page.getFrameTree'), frameTreeSchema).frameTree.frame;
    const contextId = decodeBoundary(await this.send('Page.createIsolatedWorld', { frameId, worldName: 'pane-login' }), worldSchema).executionContextId;
    return { handle: decodeBoundary(await this.send('Runtime.evaluate', { contextId, expression: loginWorldScript() }), handleSchema).result.objectId, pageLoad: loaderId };
  }

  private async callLogin(world: string, method: 'check' | 'fill', args: readonly (string | string[])[]): Promise<JsonValue> {
    const call = this.send('Runtime.callFunctionOn', {
      objectId: world,
      functionDeclaration: `function (...args) { return this.${method}(...args); }`,
      arguments: args.map(value => ({ value })),
      awaitPromise: true,
      returnByValue: true,
    });
    call.catch(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('late')), PAGE_CALL_MS); });
    const answer = await Promise.race([call, late]).finally(() => clearTimeout(timer));
    return decodeBoundary(answer, returnedSchema).result.value;
  }

  /**
   * Stops the page sending the filled value in an address (a form that submits with GET), where the
   * tab, its history and every tool result would show it.
   */
  private guardAddress(value: string): void {
    this.addressGuard = url => addressHolds(url, value);
    if (this.guardListening) return;
    this.guardListening = true;
    this.contents.on('will-navigate', event => {
      if (!this.addressGuard?.(event.url)) return;
      event.preventDefault();
      this.notice = 'Pane stopped the page from opening an address that holds the secret (its form submits in the address). This site\'s sign-in stays with the person.';
    });
    this.contents.on('did-navigate', () => { this.addressGuard = undefined; });
  }

  private async pressNow(chord: string, ref: string | undefined): Promise<ActionOutcome> {
    this.refuseWhileDialog();
    const { key, modifiers } = parseChord(chord);
    if (usesClipboard(key, modifiers)) throw new PaneError('ERR_BROWSER_INVALID_REQUEST', `"${chord}" uses this computer's clipboard, which is the person's. Nothing ran.`, 'Read text with browser_snapshot or browser_evaluate, and enter it with browser_type. To cut, press Delete instead.');
    if (ref) await this.focus(ref, false);
    return this.input(() => this.key(key, modifiers), true);
  }

  private async selectNow(ref: string, values: string[]): Promise<string[]> {
    this.refuseWhileDialog();
    return decodeBoundary(await this.withRef(ref, () => this.page('select', ref, values)), boundary.array(boundary.string));
  }

  private async scrollNow(ref: string | undefined, dx: number, dy: number): Promise<void> {
    this.refuseWhileDialog();
    if (ref === undefined && (dx !== 0 || dy !== 0)) {
      const center = await this.viewportCenter();
      await this.input(async () => { await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: center.x, y: center.y, deltaX: dx, deltaY: dy }); }, false);
      return;
    }
    await this.withRef(ref ?? null, () => this.page('scrollBy', ref ?? null, dx, dy));
  }

  /** Loads a URL (already checked to be http or https), or goes back, forward or reloads; returns once loaded. */
  private async navigateNow(target: { url: string } | { history: 'back' | 'forward' | 'reload' }): Promise<void> {
    this.refuseWhileDialog();
    if ('url' in target) {
      const before = this.contents.getURL();
      const load = () => this.contents.loadURL(target.url).then(() => true, (cause: unknown) => {
        // Another navigation replaced this one (ERR_ABORTED, -3): a waking tab loading its saved page, or the page's own redirect.
        if (cause instanceof Error && /ERR_ABORTED|\(-3\)/.test(cause.message)) return false;
        throw new PaneError('ERR_BROWSER_NAVIGATION_FAILED', `The page at ${target.url} did not load: ${cause instanceof Error ? cause.message : String(cause)}.`, 'Check the URL, or call browser_snapshot to see what the tab shows.');
      });
      if (await load()) return;
      // A waking tab's own reload of its old page replaced this one: once it settles, load the agent's
      // URL again. A redirect or a page's own navigation is left as it is, so nothing loads twice.
      if (this.contents.isLoading()) await this.nextLoad();
      const landed = this.contents.getURL();
      const freshPage = before === '' || before === 'about:blank';
      if (landed !== target.url && (freshPage || landed === before)) await load();
      return;
    }
    const history = this.contents.navigationHistory;
    if (target.history === 'back' && !history.canGoBack()) throw new PaneError('ERR_BROWSER_INVALID_REQUEST', 'This tab has no page to go back to. Nothing ran.', 'Use browser_navigate with a URL instead.');
    if (target.history === 'forward' && !history.canGoForward()) throw new PaneError('ERR_BROWSER_INVALID_REQUEST', 'This tab has no page to go forward to. Nothing ran.', 'Use browser_navigate with a URL instead.');
    const loaded = this.nextLoad();
    if (target.history === 'back') history.goBack();
    else if (target.history === 'forward') history.goForward();
    // Electron's own reload: Page.reload on a webview reloads Pane's whole window.
    else this.contents.reload();
    await loaded;
  }

  /** Returns once every condition holds, or fails at the timeout. */
  async wait(conditions: { text?: string; url?: string; ref?: string }, timeoutMs: number): Promise<void> {
    await this.attach();
    this.refuseWhileDialog();
    if (conditions.ref && this.refsRevoked) throw stale('The person took over this tab, so refs from before are revoked.');
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const result = this.contents.isLoading() ? undefined : decodeOptionalBoundary(await this.page('check', conditions.text ?? null, conditions.url ?? null, conditions.ref ?? null).catch(() => null), checkSchema);
      if (result?.stale) throw stale(result.stale);
      if (result?.met) return;
      if (this.dialog) return;
      if (Date.now() >= deadline) {
        const wanted = [conditions.text && `text "${conditions.text}"`, conditions.url && `a URL containing "${conditions.url}"`, conditions.ref && `${conditions.ref} visible`].filter(Boolean).join(' and ');
        throw new PaneError('ERR_BROWSER_WAIT_TIMEOUT', `The page did not ${wanted ? `show ${wanted}` : 'finish loading'} within ${Number((timeoutMs / 1000).toFixed(1))} seconds.`, 'Call browser_snapshot to see what the page shows, or wait longer with --timeout-ms.');
      }
      await sleep(200);
    }
  }

  private async answerDialogNow(accept: boolean, text: string | undefined): Promise<PendingDialog> {
    const dialog = this.dialog;
    if (!dialog) throw new PaneError('ERR_BROWSER_NO_DIALOG', 'This tab has no dialog open. Nothing ran.', 'Call browser_tabs to see which tab has one.');
    await this.attach();
    await this.send('Page.handleJavaScriptDialog', text === undefined ? { accept } : { accept, promptText: text });
    this.dialog = undefined;
    return dialog;
  }

  /** Runs an expression in the page (or a function of a ref's element); the value as JSON, capped. */
  private async evaluateNow(expression: string, ref: string | undefined): Promise<Evaluated> {
    this.refuseWhileDialog();
    await this.noteScript();
    let source = expression;
    if (ref) {
      const token = `pane-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      await this.withRef(ref, () => this.page('mark', ref, 'data-pane-evaluate', token));
      source = `(() => { const el = document.querySelector('[data-pane-evaluate="${token}"]'); el?.removeAttribute('data-pane-evaluate'); return (${expression})(el); })()`;
    }
    await this.attach();
    // A script stopped at its timeout makes Chromium answer with a bare "Internal error".
    const started = Date.now();
    const evaluated = this.send('Runtime.evaluate', { expression: source, returnByValue: true, awaitPromise: true, userGesture: true, timeout: EVALUATE_TIMEOUT_MS })
      .catch((cause: unknown) => {
        if (cause instanceof PaneError) throw cause;
        if (Date.now() - started >= EVALUATE_TIMEOUT_MS - 1_000) throw evaluateTimeout();
        throw new PaneError('ERR_BROWSER_EVALUATE_FAILED', `The page could not run the script: ${cause instanceof Error ? cause.message : String(cause)}.`, 'Check the expression and try again.');
      });
    let timer: NodeJS.Timeout | undefined;
    const overdue = new Promise<'overdue'>(resolve => { timer = setTimeout(() => resolve('overdue'), EVALUATE_TIMEOUT_MS + 2_000); });
    // A script that opens alert() or confirm() blocks until it is answered: say so at once.
    let dialogWaiter: (() => void) | undefined;
    const dialogOpened = new Promise<'dialog'>(resolve => { dialogWaiter = () => resolve('dialog'); this.dialogWaiters.add(dialogWaiter); });
    evaluated.catch(() => undefined);
    const result = await Promise.race([evaluated, overdue, dialogOpened]).finally(() => {
      clearTimeout(timer);
      if (dialogWaiter) this.dialogWaiters.delete(dialogWaiter);
    });
    if (result === 'dialog') {
      const dialog = this.dialog;
      throw new PaneError('ERR_BROWSER_DIALOG_PENDING', `The script opened ${article(dialog?.type ?? 'dialog')} ${dialog?.type ?? 'dialog'} ("${(dialog?.message ?? '').slice(0, 120)}"), and the page is blocked until it is answered. The script is still running.`, 'Answer it with browser_dialog; the script then finishes, but its value is not returned.');
    }
    if (result === 'overdue') {
      await this.send('Runtime.terminateExecution').catch(() => undefined);
      throw evaluateTimeout();
    }
    const evaluation = decodeBoundary(result, evaluateSchema);
    if (evaluation.exceptionDetails) {
      const details = evaluation.exceptionDetails;
      const description = details.exception?.description ?? details.text ?? 'an error';
      if (/terminated|timed out/i.test(description)) throw evaluateTimeout();
      throw new PaneError('ERR_BROWSER_EVALUATE_FAILED', `The script threw: ${description.split('\n')[0]}`, 'Fix the expression and try again.');
    }
    const value = evaluation.result?.value ?? null;
    const json = JSON.stringify(value);
    if (json.length <= EVALUATE_RESULT_LIMIT) return { value, truncated: false };
    return { value: json.slice(0, EVALUATE_RESULT_LIMIT), truncated: true };
  }

  /** Puts files into a file input by ref, or into the file picker the page opened. Paths are already checked. */
  private async uploadNow(ref: string | undefined, paths: string[]): Promise<void> {
    this.refuseWhileDialog();
    if (!ref) {
      const chooser = this.chooser;
      if (!chooser) throw new PaneError('ERR_BROWSER_INVALID_REQUEST', 'No file picker is open in this tab and no ref was given. Nothing ran.', 'Pass the file input\'s ref from browser_snapshot, or click the button that opens the picker first.');
      if (!chooser.multiple && paths.length > 1) throw new PaneError('ERR_BROWSER_INVALID_REQUEST', 'The file picker takes one file. Nothing ran.', 'Pass one path.');
      await this.send('DOM.setFileInputFiles', { files: paths, backendNodeId: chooser.backendNodeId });
      this.chooser = undefined;
      return;
    }
    const token = `pane-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    await this.withRef(ref, () => this.page('mark', ref, 'data-pane-upload', token));
    await this.attach();
    const root = decodeBoundary(await this.send('DOM.getDocument', { depth: 0 }), documentSchema).root.nodeId;
    const nodeId = decodeBoundary(await this.send('DOM.querySelector', { nodeId: root, selector: `[data-pane-upload="${token}"]` }), nodeSchema).nodeId;
    if (!nodeId) throw stale(`${ref} has left the page.`);
    await this.send('DOM.setFileInputFiles', { files: paths, nodeId });
    await this.page('mark', ref, 'data-pane-upload', '').catch(() => undefined);
  }

  private refuseWhileDialog(): void {
    const dialog = this.dialog;
    if (dialog) {
      throw new PaneError('ERR_BROWSER_DIALOG_PENDING', `The page has ${article(dialog.type)} ${dialog.type} dialog open ("${dialog.message.slice(0, 120)}"), and it blocks the page until it is answered. Nothing ran.`, 'Answer it with browser_dialog (accept or dismiss), or ask the person to.');
    }
  }

  /** Runs a call on the page script in Pane's isolated world. */
  private page(method: Parameters<typeof pageCall>[0], ...args: Parameters<typeof pageCall>[1][]): Promise<JsonValue> {
    const call = this.contents.executeJavaScriptInIsolatedWorld(PANE_WORLD_ID, [{ code: pageCall(method, ...args) }], false);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new PaneError('ERR_BROWSER_PAGE_FAILED', `The page did not answer within ${PAGE_CALL_MS / 1000} seconds; it may be busy or showing a dialog Pane did not see. Nothing more ran.`, 'Call browser_tabs to check for a dialog, or ask the person to look at the tab.')), PAGE_CALL_MS);
    });
    return Promise.race([call, late]).finally(() => clearTimeout(timer));
  }

  /** Runs a ref call, turning the page's stale and not-yet-actionable answers into errors. */
  private async withRef(ref: string | null, work: () => Promise<JsonValue>): Promise<JsonValue> {
    if (ref !== null && this.refsRevoked) throw stale('The person took over this tab, so refs from before are revoked.');
    const result = await work();
    const refusal = decodeOptionalBoundary(result, refusalSchema);
    if (refusal?.stale) throw stale(refusal.stale);
    if (refusal?.wait) throw new PaneError('ERR_BROWSER_NOT_ACTIONABLE', `${refusal.wait} Nothing ran.`, 'Call browser_snapshot to see the page, scroll, or wait for it with browser_wait.');
    return result;
  }

  /** Waits for the element to be visible, enabled and uncovered, then returns its center. */
  private async actionablePoint(ref: string): Promise<PagePoint> {
    const deadline = Date.now() + ACTIONABLE_WAIT_MS;
    for (;;) {
      try {
        return decodeBoundary(await this.withRef(ref, () => this.page('point', ref)), pointSchema);
      } catch (cause) {
        if (!(cause instanceof PaneError) || cause.code !== 'ERR_BROWSER_NOT_ACTIONABLE' || Date.now() >= deadline) throw cause;
        await sleep(100);
      }
    }
  }

  private async focus(ref: string, clear: boolean): Promise<void> {
    await this.attach();
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await this.withRef(ref, () => this.page('focus', ref, clear));
  }

  private async viewportCenter(): Promise<PagePoint> {
    await this.attach();
    const viewport = decodeBoundary(await this.send('Page.getLayoutMetrics'), layoutSchema).cssLayoutViewport;
    return this.fromShown({ x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 });
  }

  /**
   * Sends the agent's input as real input to this page. Focus is emulated while it runs, so a page
   * without focus still takes keys and Pane's window keeps its own. A dialog or file picker the
   * input opens is returned at once: the page stays blocked until browser_dialog answers it.
   */
  private async input(work: () => Promise<void>, interceptChooser: boolean): Promise<ActionOutcome> {
    await this.attach();
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    this.chooser = undefined;
    if (interceptChooser) await this.send('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => undefined);
    this.dispatching += 1;
    let waiter: (() => void) | undefined;
    const dialogOpened = new Promise<'dialog'>(resolve => { waiter = () => resolve('dialog'); this.dialogWaiters.add(waiter); });
    try {
      const sent = work().then(() => 'sent' as const);
      // An alert blocks the page, so the input's own reply waits for the answer; don't.
      sent.catch(() => undefined);
      if (await Promise.race([sent, dialogOpened]) === 'sent') await Promise.race([sleep(SETTLE_MS), dialogOpened]);
    } finally {
      if (waiter) this.dialogWaiters.delete(waiter);
      this.dispatching -= 1;
      this.lastDispatchEnd = Date.now();
      // While a dialog blocks the page this reply waits for the answer, so it is never awaited.
      if (interceptChooser) void this.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => undefined);
      // Once the agent stops, the page goes back to its real focus, so a chat app marks nothing read.
      // Not after each input: blur would close a typeahead menu before the agent clicks a suggestion.
      this.unfocusLater();
    }
    return this.outcome();
  }

  /** The dialog and file picker the page has open now (event handlers set them while input runs). */
  private outcome(): ActionOutcome {
    const outcome: ActionOutcome = {};
    if (this.dialog) outcome.dialog = this.dialog;
    if (this.chooser) outcome.fileChooser = { multiple: this.chooser.multiple };
    return outcome;
  }

  /**
   * The focus is in a frame from another site, as card fields often are: Electron's input reaches only
   * the page's own process, never that frame. The debugger's does, but goes to Pane's window for a
   * page shown in it, so this is only for a page in a window of its own.
   */
  private inOtherSitesFrame(): boolean {
    const { focusedFrame, mainFrame, hostWebContents } = this.contents;
    return !hostWebContents && !!focusedFrame && !!mainFrame && focusedFrame.processId !== mainFrame.processId;
  }

  private async keyInFrame(key: string, modifiers: number): Promise<void> {
    const named = NAMED_KEYS.get(key) ?? singleKey(key);
    if (!named) return;
    const chord = (modifiers & ~8) !== 0;
    const command = chord ? CHORD_COMMANDS.get(key.toLowerCase()) : undefined;
    const event = { key, modifiers, windowsVirtualKeyCode: named.code };
    this.sendingKey = true;
    try {
      await this.send('Input.dispatchKeyEvent', named.text && !chord ? { ...event, type: 'keyDown', text: named.text } : { ...event, type: 'rawKeyDown', commands: command ? [command] : [] });
      await this.send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
    } finally {
      this.sendingKey = false;
    }
  }

  private async key(key: string, modifiers: number): Promise<void> {
    const named = NAMED_KEYS.get(key) ?? singleKey(key);
    if (!named) throw new PaneError('ERR_BROWSER_INVALID_REQUEST', `"${key}" is not a key Pane knows. Nothing ran.`, 'Use a key name such as Enter, Tab, Escape, ArrowDown, or one character, with modifiers joined by + (Shift+Tab, Meta+A).');
    const chordOnly = (modifiers & ~8) !== 0;
    const text = chordOnly ? undefined : named.text;
    // Shift+Cmd/Ctrl+Z redoes; the plain chord undoes.
    const command = chordOnly ? ((modifiers & 8) !== 0 && key.toLowerCase() === 'z' ? 'redo' : CHORD_COMMANDS.get(key.toLowerCase())) : undefined;
    const held = MODIFIER_NAMES.filter(([bit]) => (modifiers & bit) !== 0).map(([, name]) => name);
    if (command) {
      // Off macOS, Chromium's own key handling runs Ctrl chords.
      const native = process.platform !== 'darwin' && (modifiers & 6) === 2;
      await this.page('armChord', key.toLowerCase(), command, native);
    }
    // Electron's input reaches this page wherever the window's focus is; the debugger's keys go to what has it.
    this.sendingKey = true;
    try {
      this.contents.sendInputEvent({ type: 'keyDown', keyCode: named.electron, modifiers: held });
      if (text) this.contents.sendInputEvent({ type: 'char', keyCode: text, modifiers: held });
      this.contents.sendInputEvent({ type: 'keyUp', keyCode: named.electron, modifiers: held });
    } finally {
      this.sendingKey = false;
    }
    // The chord itself may have opened a dialog or left the page, so its answer may never come.
    if (command) await Promise.race([this.page('chordDone').catch(() => undefined), sleep(1_500)]);
  }

  /** Resolves when the page next stops loading. */
  private nextLoad(): Promise<void> {
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); this.contents.removeListener('did-stop-loading', done); resolve(); };
      const timer = setTimeout(done, NAVIGATION_WAIT_MS);
      this.contents.on('did-stop-loading', done);
    });
  }

  /** Attaches through attachDebugger (the only way Pane attaches) and listens for dialogs once. */
  private async attach(): Promise<void> {
    if (this.contents.isDestroyed()) throw new PaneError('ERR_BROWSER_NO_TAB', 'The tab\'s page closed while the call ran. Nothing more ran.', 'Call browser_tabs, then try again.');
    attachDebugger(this.contents);
    if (this.listening) return;
    this.listening = true;
    // Chromium drops emulation with the session, so the size is set again on the next attach.
    this.contents.debugger.on('detach', () => { this.listening = false; this.dialog = undefined; this.chooser = undefined; this.size = undefined; this.cast = undefined; this.awake = false; });
    this.contents.debugger.on('message', (_event, method, params) => {
      if (method === 'Page.javascriptDialogOpening') {
        const opened = decodeOptionalBoundary(params, dialogEventSchema);
        if (!opened) return;
        const type = opened.type === 'confirm' || opened.type === 'prompt' || opened.type === 'beforeunload' ? opened.type : 'alert';
        const dialog: PendingDialog = { type, message: opened.message };
        if (opened.defaultPrompt !== undefined && type === 'prompt') dialog.defaultPrompt = opened.defaultPrompt;
        this.dialog = dialog;
        for (const waiter of this.dialogWaiters) waiter();
      } else if (method === 'Page.javascriptDialogClosed') {
        this.dialog = undefined;
      } else if (method === 'Page.fileChooserOpened') {
        const chooser = decodeOptionalBoundary(params, chooserEventSchema);
        if (chooser) this.chooser = { backendNodeId: chooser.backendNodeId, multiple: chooser.mode === 'selectMultiple' };
      } else if (method === 'Page.frameNavigated' && decodeOptionalBoundary(params, frameEventSchema)?.frame.parentId === undefined) {
        this.chooser = undefined;
      } else if (method === 'Page.screencastFrame') {
        const frame = decodeOptionalBoundary(params, screencastFrameSchema);
        const cast = this.cast;
        if (!frame) return;
        // Frames still arriving after the screencast stopped are acked and dropped.
        if (!cast) { void this.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => undefined); return; }
        cast.unacked = frame.sessionId;
        cast.onFrame({ data: frame.data, width: frame.metadata.deviceWidth, height: frame.metadata.deviceHeight });
      }
      for (const listener of this.eventListeners) listener(method);
    });
    await this.send('Page.enable');
  }

  /** Every debugger command goes through here; anything outside ALLOWED_CDP_METHODS is refused. */
  private send(method: string, params?: JsonObject): Promise<JsonValue> {
    if (!ALLOWED_CDP_METHODS.has(method)) {
      return Promise.reject(new PaneError('ERR_BROWSER_METHOD_REFUSED', `Pane's page driver does not send ${method}.`, 'This is a bug in Pane; report it.'));
    }
    return this.contents.debugger.sendCommand(method, params);
  }
}

function refusedSite(key: string, origin: string, sites: readonly string[], anySite: boolean): PaneError {
  return new PaneError(
    'ERR_BROWSER_LOGIN_SITE',
    `${key} may be filled ${anySite ? 'on a website' : `only on ${sites.join(', ') || 'no site'}`}, and this page is ${origin === 'null' ? 'a document with no site of its own' : origin}. Nothing was filled.`,
    anySite ? 'Open the site\'s own sign-in page.' : 'Open its own site and check the address. Only the person changes its sites, in Settings → Secrets.',
  );
}

function refusedField(ref: string, problem: string, outcome: string): PaneError {
  return new PaneError('ERR_BROWSER_LOGIN_FIELD', `${ref} ${problem}. ${outcome}`, 'Call browser_snapshot, then fill a visible text or password field the person could type in. If the page can\'t take it, the sign-in stays with the person.');
}

/** Whether an address carries `value` as one of its parameters, or one character of it in each. */
function addressHolds(address: string, value: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  const parameters = [...url.searchParams.values(), ...new URLSearchParams(url.hash.slice(1)).values()];
  return parameters.includes(value) || parameters.filter(parameter => [...parameter].length === 1).join('') === value;
}

/** "an alert", "a confirm". */
function article(word: string): string {
  return /^[aeiou]/i.test(word) ? 'an' : 'a';
}

function evaluateTimeout(): PaneError {
  return new PaneError('ERR_BROWSER_EVALUATE_TIMEOUT', `The script was still running after ${EVALUATE_TIMEOUT_MS / 1000} seconds, so Pane stopped it. The page still responds.`, 'Make the script finish sooner, or split the work into smaller calls.');
}

/** "Meta+Shift+A" → the key and CDP's modifier bits. */
function parseChord(chord: string): Chord {
  const parts = chord.split('+');
  // "+" itself, or a chord ending in "+" ("Control++").
  const key = chord.endsWith('++') || chord === '+' ? '+' : parts[parts.length - 1];
  const names = chord === '+' ? [] : parts.slice(0, chord.endsWith('++') ? -2 : -1);
  let modifiers = 0;
  for (const name of names) {
    const bit = MODIFIERS.get(name.toLowerCase());
    if (bit === undefined) throw new PaneError('ERR_BROWSER_INVALID_REQUEST', `"${name}" in "${chord}" is not a modifier. Nothing ran.`, 'Use Alt, Control, Meta or Shift, joined by + (Meta+A).');
    modifiers |= bit;
  }
  if (!key) throw new PaneError('ERR_BROWSER_INVALID_REQUEST', `"${chord}" names no key. Nothing ran.`, 'Pass a key such as Enter or Meta+A.');
  return { key, modifiers };
}

/** Electron's name for a DOM key and the text it types, or undefined for one sendInputEvent can't send (a dead key, a bare modifier). */
export function electronKey(key: string): { electron: string; text?: string } | undefined {
  return NAMED_KEYS.get(key) ?? singleKey(key);
}

/** One character as a key, which types itself. */
function singleKey(key: string): NamedKey | undefined {
  if ([...key].length !== 1) return undefined;
  return { electron: key, code: /^[a-z0-9]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0, text: key };
}
