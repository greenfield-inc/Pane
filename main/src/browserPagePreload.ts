/**
 * Pane's own code in every page of the browser tabs' store: tabs, their frames and sign-in popups.
 * browserHost.ts registers it on the store's session. It makes passkey prompts fail fast
 * (passkeyScript.ts) and tells main, which shows the tab's line. It lets main tell a page's
 * window.open from a link (windowOpenScript.ts), and prints on the print key when the page has no use
 * for it. In a new tab drawn as a picture it opens dropdowns and calendars inside the page
 * (drawnPickers.ts). The page gets no API from it.
 *
 * Bundled on its own (esbuild, `--external:electron`): a sandboxed preload may require only electron.
 */
import { contextBridge, ipcRenderer, webFrame } from 'electron';
import { BROWSER_PAGE_DRAWN_CHANNEL, BROWSER_PAGE_PRINT_CHANNEL, BROWSER_PAGE_REOPENED_CHANNEL, BROWSER_PASSKEY_FAILED_CHANNEL } from '../../shared/types/browser';
import { DRAWN_SELECT_CSS, drawDatePickers, drawDropdowns } from './services/browser/drawnPickers';
import { failPasskeysFast } from './services/browser/passkeyScript';
import { nameWindowOpens, TAB_FEATURES } from './services/browser/windowOpenScript';

contextBridge.executeInMainWorld({ func: failPasskeysFast, args: [() => ipcRenderer.send(BROWSER_PASSKEY_FAILED_CHANNEL)] });
contextBridge.executeInMainWorld({ func: nameWindowOpens, args: [TAB_FEATURES, (name: string) => ipcRenderer.send(BROWSER_PAGE_REOPENED_CHANNEL, name)] });

window.addEventListener('keydown', event => {
  const mod = process.platform === 'darwin' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!event.isTrusted || event.repeat || !mod || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'p') return;
  // As in Chrome, a page that prints its own way (a document editor) has the key first.
  setTimeout(() => { if (!event.defaultPrevented) ipcRenderer.send(BROWSER_PAGE_PRINT_CHANNEL); });
}, true);

void ipcRenderer.invoke(BROWSER_PAGE_DRAWN_CHANNEL).then(drawn => {
  if (!drawn) return;
  // As the person's own style, a site's can't override it.
  webFrame.insertCSS(DRAWN_SELECT_CSS, { cssOrigin: 'user' });
  drawDropdowns();
  drawDatePickers();
}, () => undefined);
