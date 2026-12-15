/**
 * Keeps the person's keyboard focus where they left it while an agent drives a page beside it.
 *
 * Chromium moves the window's keyboard focus into a <webview> when a click lands in its page, or
 * when the page focuses itself with the activation a click gave it. An agent's click does that
 * too: the chat or terminal the person types in loses focus, and their next keys go to the page.
 * The window can't tell who moved it (a person's click, a page's focus() and `webview.focus()`
 * look the same here), but main can: it sees the person's own input reach each page
 * (`pageMayKeepFocus`). So when a page takes focus, this asks main, and gives focus straight back
 * to what had it unless the person put it there. Pane's own moves into a page (region keys, Tab,
 * find) say so first with `allowPageFocus`. Main holds the person's keys the page caught meanwhile
 * (keyHold.ts) until this tells it where focus settled.
 */

export interface PageFocusGuardDeps {
  /** Whether the page in this <webview> may keep the window's keyboard focus. */
  mayKeep(page: Electron.WebviewTag): Promise<boolean>;
  /** Tells main where focus settled after the page took it, so keys it held go there, or that the person left the page. */
  settled(page: Electron.WebviewTag, returned: boolean): void;
  now(): number;
}

/** Main's word that an agent's call on a browser tab started or ended (BrowserLayer hears it too). */
const BUSY_EVENT = 'browser-panel:busy';

/** How long after Pane itself moves focus into a page (or Tab, F6) the page may take it. */
const INTENT_MS = 500;

let intentAt = -Infinity;
let clock: () => number = () => Date.now();

/** Pane is about to move focus into a page on the person's behalf (region keys, find): let it. */
export function allowPageFocus(): void {
  intentAt = clock();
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
  settled: (page, returned) => {
    const id = pageId(page);
    if (id !== undefined) void window.electronAPI?.invoke?.('browser-panel:page-focus-settled', id, returned).catch(() => undefined);
  },
  now: () => Date.now(),
};

/** Starts guarding the window's focus; returns the stop. */
export function installPageFocusGuard(deps: PageFocusGuardDeps = electronDeps): () => void {
  clock = deps.now;
  /** Where the person's focus is: the last element they focused, or a page they may keep. */
  let owner: Element | null = isPage(document.activeElement) ? null : document.activeElement;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const check = () => {
    timer = undefined;
    const page = document.activeElement;
    if (!isPage(page) || page === owner) return;
    if (deps.now() - intentAt < INTENT_MS) {
      owner = page;
      deps.settled(page, false);
      return;
    }
    const before = owner;
    void deps.mayKeep(page).then(keep => {
      if (keep) {
        if (document.activeElement === page) owner = page;
        deps.settled(page, document.activeElement !== page);
        return;
      }
      // The person moved on meanwhile: leave their new focus alone.
      if (document.activeElement === page) {
        page.blur();
        if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
      }
      deps.settled(page, true);
    });
  };
  // A page takes focus after the element losing it hears focusout, and while the window is in the
  // background without any event: look once the window settles, when it comes back, and when an
  // agent's call on a tab starts or ends (main's browser-panel:busy).
  const soon = () => {
    if (timer === undefined) timer = setTimeout(check, 0);
  };
  const onFocusIn = (event: FocusEvent) => {
    // SAFETY: focusin targets on the window are elements.
    const target = event.target as Element | null;
    if (isPage(target)) return;
    if (isPage(owner)) deps.settled(owner, true);
    owner = target;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Tab' || event.key === 'F6') allowPageFocus();
  };
  window.addEventListener('focusin', onFocusIn, true);
  window.addEventListener('focusout', soon, true);
  window.addEventListener('focus', soon);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener(BUSY_EVENT, soon);
  return () => {
    clearTimeout(timer);
    window.removeEventListener('focusin', onFocusIn, true);
    window.removeEventListener('focusout', soon, true);
    window.removeEventListener('focus', soon);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener(BUSY_EVENT, soon);
  };
}
