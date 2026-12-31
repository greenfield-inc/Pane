import type { ElectronApplication } from '@playwright/test';
import { evaluateInMain } from './isolatedPane';

/**
 * Runs `script` in the approval page shown now. The desktop shows an approval's page walled off
 * (D-680): a <webview> at its own pane-page:// address, whose newest live one is the page on screen.
 * `guest` names another one by its web contents id (a page Back returned to, a web page in place).
 */
export async function inApprovalPage<Value>(app: ElectronApplication, script: string, guest?: number): Promise<Value> {
  return evaluateInMain(app, async ({ webContents }, [source, id]) => {
    const pages = webContents.getAllWebContents()
      .filter(contents => contents.getType() === 'webview' && !contents.isDestroyed() && (id === undefined ? contents.getURL().startsWith('pane-page://') : contents.id === id) && !contents.isLoading())
      .sort((a, b) => b.id - a.id);
    if (!pages[0]) throw new Error('no approval page is shown');
    // SAFETY: each caller's script answers the Value it names (executeJavaScript answers `any`).
    return pages[0].executeJavaScript(source) as Promise<Value>;
  }, [script, guest] as const);
}

/**
 * A real click (Chromium's input path, as a mouse reaches the page) on the element `selector` finds
 * in the approval page shown now: scrolled into view, then clicked at its centre.
 */
export async function clickInApprovalPage(app: ElectronApplication, selector: string, guest?: number): Promise<void> {
  await evaluateInMain(app, async ({ webContents }, [wanted, id]) => {
    const page = webContents.getAllWebContents()
      .filter(contents => contents.getType() === 'webview' && !contents.isDestroyed() && (id === undefined ? contents.getURL().startsWith('pane-page://') : contents.id === id) && !contents.isLoading())
      .sort((a, b) => b.id - a.id)[0];
    if (!page) throw new Error('no approval page is shown');
    // SAFETY: the script answers the element's centre, or null.
    const centre = await page.executeJavaScript(`(() => {
      const element = document.querySelector(${JSON.stringify(wanted)});
      if (!element) return null;
      element.scrollIntoView({ block: 'center', inline: 'center' });
      const box = element.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    })()`) as { x: number; y: number } | null;
    if (!centre) throw new Error(`no ${wanted} in the approval page`);
    // Chromium's own input events reach the page even while the window is in the background; focus()
    // is never called (on macOS it brings the app to the front, even a test copy).
    const attached = page.debugger.isAttached();
    if (!attached) page.debugger.attach('1.3');
    try {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.debugger.sendCommand('Input.dispatchMouseEvent', { type, x: centre.x, y: centre.y, button: 'left', clickCount: 1 });
      }
    } finally {
      if (!attached) page.debugger.detach();
    }
  }, [selector, guest] as const);
}
