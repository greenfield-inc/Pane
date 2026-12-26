/**
 * Keeps the person's keyboard focus where they left it while an agent drives a page beside it.
 *
 * Chromium moves the window's keyboard focus into a <webview> when a click lands in its page, or
 * when the page focuses itself with the activation a click gave it. An agent's click does that
 * too: the chat or terminal the person types in loses focus, and their next keys go to the page.
 * The window can't tell who moved it (a person's click, a page's focus() and `webview.focus()`
 * look the same here), but main can: it counts the presses each page gets against the ones the
 * agent sent (`pageMayHaveTakenFocus`). So when a page takes focus, this asks main, and gives focus
 * back to what had it when an agent's click moved it. Pane's own moves into a page (region keys,
 * find) name the page first with `allowPageFocus`; Tab may move into any. Main holds the person's
 * keys the page caught meanwhile (keyHold.ts) until this tells it where focus settled.
 */

export interface PageFocusGuardDeps {
  /** Whether the page in this <webview> may keep the window's keyboard focus. */
  mayKeep(page: Electron.WebviewTag): Promise<boolean>;
  /**
   * Tells main where focus settled: back on the element the page took it from (keys it held go
   * there), in the page by the person's own move, or elsewhere, the person having left the page.
   */
  settled(page: Electron.WebviewTag, where: 'returned' | 'kept' | 'left'): void;
  now(): number;
}

/** Main's word that an agent's call on a browser tab started or ended (BrowserLayer hears it too). */
const BUSY_EVENT = 'browser-panel:busy';

/** On the window when the person's focus settled in a page, never for an agent's click: a list or menu open over the page closes. */
export const PAGE_KEPT_FOCUS_EVENT = 'pane:page-kept-focus';

/** How long Pane's own move, or Tab, may take to reach the page. */
const INTENT_MS = 500;

/** A page as its callers hold it. */
interface Focusable { focus(): void }

/** The move into a page the person asked for: the page it goes to, or none named for Tab. Focus landing elsewhere ends it. */
let intent: { page?: Focusable; at: number } | undefined;
let clock: () => number = () => Date.now();

/** Pane is about to move focus into this page on the person's behalf (region keys, find): let it. */
export function allowPageFocus(page: Focusable): void {
  intent = { page, at: clock() };
}

function isPage(element: Element | null): element is Electron.WebviewTag {
  return element?.tagName === 'WEBVIEW';
}

/** The page's webContents id, once its webview has attached (it throws before dom-ready). */
function pageId(page: Electron.WebviewTag): number | undefined {
  try {
    return page.getWebContentsId();
  } catch {
    return undefined;
  }
}

const electronDeps: PageFocusGuardDeps = {
  mayKeep: async page => {
    const id = pageId(page);
    const invoke = window.electronAPI?.invoke;
    if (id === undefined || !invoke) return true;
    // SAFETY: main's browser-panel:page-took-focus handler answers { keep: boolean }.
    const answer = await invoke('browser-panel:page-took-focus', id).catch(() => undefined) as { keep?: boolean } | undefined;
    return answer?.keep !== false;
  },
  settled: (page, where) => {
    const id = pageId(page);
    if (id !== undefined) void window.electronAPI?.invoke?.('browser-panel:page-focus-settled', id, where).catch(() => undefined);
  },
  now: () => Date.now(),
};

/** Starts guarding the window's focus; returns the stop. */
export function installPageFocusGuard(deps: PageFocusGuardDeps = electronDeps): () => void {
  clock = deps.now;
  /** Where the person's focus is: the last element they focused, or a page they may keep. */
  let owner: Element | null = isPage(document.activeElement) ? null : document.activeElement;
  /** The page main is being asked about, and the question's number: a focus move since makes its answer stale. */
  let asking: Electron.WebviewTag | undefined;
  let moves = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** The person's focus is on `element` now, or on nothing. */
  const moveTo = (element: Element | null) => {
    moves += 1;
    intent = undefined;
    // Back where the page took it from, or away from a page that had it.
    if (asking) deps.settled(asking, element !== null && element === owner ? 'returned' : 'left');
    else if (isPage(owner)) deps.settled(owner, 'left');
    asking = undefined;
    owner = element;
  };

  /** The person moved into this page: it has their focus now. */
  const keepIn = (page: Electron.WebviewTag) => {
    asking = undefined;
    if (owner !== page) window.dispatchEvent(new Event(PAGE_KEPT_FOCUS_EVENT));
    owner = page;
    deps.settled(page, 'kept');
  };

  const check = () => {
    timer = undefined;
    const page = document.activeElement;
    if (!isPage(page)) {
      // In the background, focus moves between Pane's controls without an event.
      if (!asking && page !== owner && page !== document.body) moveTo(page);
      return;
    }
    const meant = intent && deps.now() - intent.at < INTENT_MS && (intent.page === undefined || intent.page === page);
    if (page === owner || meant) {
      moves += 1;
      intent = undefined;
      keepIn(page);
      return;
    }
    moves += 1;
    const asked = moves;
    asking = page;
    void deps.mayKeep(page).then(keep => {
      if (asked !== moves) return;
      if (document.activeElement !== page) {
        moveTo(document.activeElement === document.body ? null : document.activeElement);
        return;
      }
      if (keep) {
        keepIn(page);
        return;
      }
      page.blur();
      // In a window at the front onFocusIn heard that. In the background no event comes, and an
      // element that is gone or hidden takes no focus.
      if (owner instanceof HTMLElement && owner.isConnected && !isPage(owner)) owner.focus({ preventScroll: true });
      if (asking) moveTo(document.activeElement === owner ? owner : null);
    });
  };
  // A page takes focus after the element losing it hears focusout, and while the window is in the
  // background without any event: look once the window settles, when it comes back, and when an
  // agent's call on a tab starts or ends (main's browser-panel:busy).
  const soon = () => {
    if (!stopped && timer === undefined) timer = setTimeout(check, 0);
  };
  const onFocusIn = (event: FocusEvent) => {
    // SAFETY: focusin targets on the window are elements.
    const target = event.target as Element | null;
    if (!isPage(target)) moveTo(target);
  };
  /** A press on a blank part of the window, or Escape, can leave focus on nothing. */
  const leftBlank = () => setTimeout(() => {
    if (!stopped && document.activeElement === document.body && owner && !intent) moveTo(null);
  }, 0);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') leftBlank();
    if (event.key !== 'Tab') return;
    const from = document.activeElement;
    intent = { at: clock() };
    // Tab into a page passes through nothing, and the window hears no event when it gets there.
    // A Tab that stayed (a terminal's completion) went nowhere; one to another control ended in onFocusIn.
    setTimeout(() => {
      if (event.defaultPrevented || document.activeElement === from) intent = undefined;
      else if (intent) for (const wait of [50, 200, 400]) setTimeout(soon, wait);
    }, 0);
  };
  window.addEventListener('focusin', onFocusIn, true);
  window.addEventListener('focusout', soon, true);
  window.addEventListener('focus', soon);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('mousedown', leftBlank, true);
  window.addEventListener(BUSY_EVENT, soon);
  return () => {
    stopped = true;
    // An answer still on its way is stale.
    moves += 1;
    clearTimeout(timer);
    window.removeEventListener('focusin', onFocusIn, true);
    window.removeEventListener('focusout', soon, true);
    window.removeEventListener('focus', soon);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('mousedown', leftBlank, true);
    window.removeEventListener(BUSY_EVENT, soon);
  };
}
