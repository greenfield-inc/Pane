import type { WebPreferences } from 'electron';

/**
 * Rules for the windows Pane loads its own pages in (the main window, the approval round, the remote
 * screen notice). Their preload reaches every Pane command, so no other page may ever load there.
 */

/** A file or link dropped on the window never opens in it. */
export const OWN_WINDOW_PREFERENCES = { navigateOnDragDrop: false } as const satisfies WebPreferences;

export const withoutQueryOrHash = (url: string): string => url.split(/[?#]/u)[0];

/** The parts of a window's web contents keepOwnPage uses. */
export interface OwnWindowContents {
  getURL(): string;
  on(event: 'will-navigate', listener: (event: { preventDefault(): void; url: string }) => void): void;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void;
}

/**
 * Keeps a window on the page Pane loaded in it. The page may reload itself; any other address it
 * goes to, or opens a window for, goes to `openOutside`. Call it before the first load: Pane's own
 * loadURL and loadFile never emit `will-navigate`.
 */
export function keepOwnPage(contents: OwnWindowContents, openOutside: (url: string) => Promise<void>): void {
  const handOver = (url: string) => {
    if (url.startsWith('about:')) return;
    void openOutside(url).catch(error => console.error('[Window] Did not open a link outside Pane:', error));
  };
  contents.setWindowOpenHandler(({ url }) => {
    handOver(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event) => {
    if (withoutQueryOrHash(event.url) === withoutQueryOrHash(contents.getURL())) return;
    event.preventDefault();
    handOver(event.url);
  });
}
