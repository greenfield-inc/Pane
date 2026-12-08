/**
 * This window's reports to the computers whose browser tabs it shows (`browser:watch`, a host
 * channel): which tabs are on screen and the space each gives its page. A tab's page lives on its
 * Pane's host, which keeps it alive while any screen shows it and for 15 minutes after.
 */

/** This window, as one of the screens watching browser tabs. */
// randomUUID exists only in secure contexts; a web app opened over plain http still loads.
export const VIEWER_ID = globalThis.crypto?.randomUUID?.() ?? `viewer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
/** How often a screen repeats that it still shows a tab; the host forgets one silent for 15 s. */
const WATCH_EVERY_MS = 5_000;

export interface WatchedTab { width: number; height: number }

const shown = new Map<string, WatchedTab>();
let timer: ReturnType<typeof setInterval> | undefined;

function send(panelId: string, tab: WatchedTab | null): void {
  const report = tab ? { kind: 'desktop', onScreen: document.visibilityState === 'visible', width: tab.width, height: tab.height, scale: window.devicePixelRatio || 1 } : null;
  void window.electronAPI?.invoke('browser:watch', panelId, VIEWER_ID, report)?.catch(() => undefined);
}

function resendAll(): void {
  for (const [panelId, tab] of shown) send(panelId, tab);
}

/** The tabs this window shows now, with their page's space. Reports what changed at once. */
export function reportShownTabs(now: ReadonlyMap<string, WatchedTab>): void {
  for (const [panelId] of shown) {
    if (now.has(panelId)) continue;
    shown.delete(panelId);
    send(panelId, null);
  }
  for (const [panelId, tab] of now) {
    const before = shown.get(panelId);
    if (before && Math.round(before.width) === Math.round(tab.width) && Math.round(before.height) === Math.round(tab.height)) continue;
    const rounded = { width: Math.round(tab.width), height: Math.round(tab.height) };
    shown.set(panelId, rounded);
    send(panelId, rounded);
  }
  if (shown.size > 0 && !timer) {
    timer = setInterval(resendAll, WATCH_EVERY_MS);
    document.addEventListener('visibilitychange', resendAll);
  } else if (shown.size === 0 && timer) {
    clearInterval(timer);
    timer = undefined;
    document.removeEventListener('visibilitychange', resendAll);
  }
}

/**
 * Whether this window mounts the pages of this computer's held tabs, as it tells main. It does
 * while it shows this computer. Showing another one, it asks that computer for its tabs and never
 * learns of this computer's, so main loads their pages itself (#1961). Undefined until the window
 * knows which computer it shows: it says nothing then, and main gives it a moment.
 */
export function mountsThisComputersTabs(connectionKnown: boolean, mode: 'local' | 'remote'): boolean | undefined {
  return connectionKnown ? mode !== 'remote' : undefined;
}

/**
 * Whether the window draws a tab from its host's frames instead of mounting the tab's own page: a
 * sign-in popup, a page main hosts itself (a second page here would be another page for the same
 * tab), or a tab of the other computer this window shows. A tab this computer's agents hold is
 * this computer's page, even while the window shows another computer.
 */
export function drawnFromHost(tab: { signInPopup: boolean; hosted: boolean; remote: boolean; held: boolean }): boolean {
  return tab.signInPopup || tab.hosted || (tab.remote && !tab.held);
}
