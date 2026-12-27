/**
 * Pane's own code in every page of the browser tabs' store: tabs, their frames and sign-in popups.
 * browserHost.ts registers it on the store's session. It makes passkey prompts fail fast
 * (passkeyScript.ts) and tells main, which shows the tab's line. The page gets no API from it.
 *
 * Bundled on its own (esbuild, `--external:electron`): a sandboxed preload may require only electron.
 */
import { contextBridge, ipcRenderer } from 'electron';
import { BROWSER_PAGE_INPUT_CHANNEL, BROWSER_PASSKEY_FAILED_CHANNEL } from '../../shared/types/browser';
import { reportPageInput } from './services/browser/pageInputScript';
import { failPasskeysFast } from './services/browser/passkeyScript';

contextBridge.executeInMainWorld({ func: failPasskeysFast, args: [() => ipcRenderer.send(BROWSER_PASSKEY_FAILED_CHANNEL)] });
contextBridge.executeInMainWorld({ func: reportPageInput, args: [() => ipcRenderer.send(BROWSER_PAGE_INPUT_CHANNEL)] });
