import type { WebContents } from 'electron';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { PANE_WORLD_ID } from './pageScript';

type WatchedPage = Pick<WebContents, 'id' | 'on' | 'executeJavaScriptInIsolatedWorld'>;

/** Pages whose document came back refused (403 or 429), each with whether it is a known block page. */
const readings = new WeakMap<Pick<WebContents, 'id'>, Promise<boolean>>();

/** Akamai's block page: titled "Access Denied", with a reference number and its errors.edgesuite.net address. */
function isBlockPage(text: string | undefined): boolean {
  return text !== undefined && /^\s*Access Denied\s*\n/.test(text) && /Reference\s*#/.test(text) && text.includes('https://errors.edgesuite.net/');
}

/** Calls `onBlocked` when the page loads a bot check's block page. A site's own 403 page is not one. */
export function watchForBlockPage(page: WatchedPage, onBlocked: () => void): void {
  let status = 0;
  page.on('did-navigate', (_event, _url, code) => {
    status = code;
    readings.delete(page);
  });
  page.on('dom-ready', () => {
    if (status !== 403 && status !== 429) return;
    const reading = page.executeJavaScriptInIsolatedWorld(PANE_WORLD_ID, [{ code: 'document.title + "\\n" + (document.body?.textContent ?? "")' }])
      .then(text => isBlockPage(decodeOptionalBoundary(text, boundary.string)), () => false);
    readings.set(page, reading);
    void reading.then(blocked => { if (blocked && readings.get(page) === reading) onBlocked(); });
  });
}

/** Whether the page shows a block page now. */
export async function showsBlockPage(page: Pick<WebContents, 'id'>): Promise<boolean> {
  return await readings.get(page) ?? false;
}
