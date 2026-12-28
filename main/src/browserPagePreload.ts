/**
 * Pane's own code in every page of the browser tabs' store: tabs, their frames and sign-in popups.
 * browserHost.ts registers it on the store's session. It makes passkey prompts fail fast
 * (passkeyScript.ts) and tells main, which shows the tab's line. In a new tab drawn as a picture it
 * opens dropdowns and calendars inside the page (drawnPickers.ts). The page gets no API from it.
 *
 * Bundled on its own (esbuild, `--external:electron`): a sandboxed preload may require only electron.
 */
import { contextBridge, ipcRenderer, webFrame } from 'electron';
import { BROWSER_PAGE_DRAWN_CHANNEL, BROWSER_PASSKEY_FAILED_CHANNEL } from '../../shared/types/browser';
import { DRAWN_SELECT_CSS, drawDatePickers } from './services/browser/drawnPickers';
import { failPasskeysFast } from './services/browser/passkeyScript';

contextBridge.executeInMainWorld({ func: failPasskeysFast, args: [() => ipcRenderer.send(BROWSER_PASSKEY_FAILED_CHANNEL)] });

void ipcRenderer.invoke(BROWSER_PAGE_DRAWN_CHANNEL).then(drawn => {
  if (!drawn) return;
  // The person's own style, so a site's style for its dropdowns can't bring the hidden menu back.
  webFrame.insertCSS(DRAWN_SELECT_CSS, { cssOrigin: 'user' });
  drawDatePickers();
}, () => undefined);
