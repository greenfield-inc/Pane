import path from 'node:path';
import { BrowserWindow, session } from 'electron';
import { remotePaneClientController } from './remotePaneClient';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import type { RemotePaneConnectionState } from '../../../../shared/types/remoteDaemon';
import { PaneError } from '../../../../shared/paneError';

const fileResponseSchema = boundary.object({ data: boundary.string, contentType: boundary.string });

/** One file of a browser tab's host page, read from the connected host within the page's folder. */
export async function readHostBrowserFile(panelId: string, url: string) {
  const result = await remotePaneClientController.invoke('panels:read-browser-file', [panelId, url], async () => {
    throw new Error('Remote host is disconnected');
  });
  return decodeBoundary(result, fileResponseSchema);
}

/** The host was not reached, or its answer was lost: the page can load once this computer is connected again. */
const CONNECTION_CODES = new Set(['ERR_REMOTE_OFFLINE', 'ERR_REMOTE_TRANSPORT', 'ERR_REMOTE_STALE_RESPONSE', 'ERR_REMOTE_AUTH']);

/** Files that failed because of the connection, until it is back: their tabs then load them again. */
const waiting = new Map<string, { panelId: string; url: string; profileId: string | null }>();
let connected = false;
/** How many times a computer connected, so a read knows one did while it ran. */
let connections = 0;
let watching = false;

function sendToWindows<Detail extends object>(channel: string, detail: Detail): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, detail);
}

function watchConnection(): void {
  if (watching) return;
  watching = true;
  connected = remotePaneClientController.getConnectionState().status === 'connected';
  remotePaneClientController.on('state-changed', ({ mode, status, activeProfileId }: RemotePaneConnectionState) => {
    const reconnected = !connected && status === 'connected';
    connected = status === 'connected';
    if (reconnected) connections += 1;
    for (const [key, file] of waiting) {
      // Another computer is on screen: its tabs are its own.
      const left = mode !== 'remote' || activeProfileId !== file.profileId;
      if (left || reconnected) waiting.delete(key);
      if (!left && reconnected) sendToWindows('browser-panel:file-reconnected', { panelId: file.panelId, url: file.url });
    }
  });
}

/** What the tab says when a file did not load. Only refusals written for the tab are quoted. */
function failureText(code: string, refusal: PaneError | null, computer: string): string {
  if (CONNECTION_CODES.has(code)) return `Not connected to ${computer}, so this page didn't load.\n\nIt reloads by itself once ${computer} is connected again.`;
  if (refusal && (code.startsWith('ERR_BROWSER_FILE_') || code === 'ERR_HOST_OUTDATED')) return [refusal.message, refusal.next].filter(Boolean).join('\n\n');
  return `${computer} could not load this file and didn't say why.\n\nRefresh the tab. If it fails again, update Pane on ${computer}.`;
}

/** A remote file webview must never fall back to reading the client's disk. */
export function prepareRemoteBrowserFiles(panelId: string) {
  const controller = remotePaneClientController;
  const state = controller.getConnectionState();
  if (state.mode !== 'remote') return { partition: null };
  const profileId = state.activeProfileId;
  const baseUrl = state.activeBaseUrl;
  const computer = state.activeProfileLabel ?? 'the other computer';
  watchConnection();
  let loggedCode: string | null = null;
  const onSameHost = () => {
    const current = controller.getConnectionState();
    return current.mode === 'remote' && current.activeProfileId === profileId && current.activeBaseUrl === baseUrl;
  };
  const partition = `remote-browser:${encodeURIComponent(profileId ?? '')}:${encodeURIComponent(baseUrl ?? '')}:${encodeURIComponent(panelId)}`;
  const browserSession = session.fromPartition(partition);
  if (!browserSession.protocol.isProtocolHandled('file')) {
    browserSession.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, '..', '..', 'browserPagePreload.js') });
    browserSession.protocol.handle('file', async (request) => {
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
      // The page's address without its #part, which the tab compares it with.
      const url = request.url.split('#')[0];
      const key = `${panelId}\n${url}`;
      const connectionsBefore = connections;
      try {
        if (!onSameHost()) throw new PaneError('ERR_BROWSER_FILE_HOST_CHANGED', 'The connected host has changed');
        const file = await readHostBrowserFile(panelId, url);
        if (!onSameHost()) throw new PaneError('ERR_BROWSER_FILE_HOST_CHANGED', 'The connected host has changed');
        waiting.delete(key);
        loggedCode = null;
        return new Response(new Uint8Array(Buffer.from(file.data, 'base64')), {
          headers: { 'Content-Type': file.contentType, 'Cache-Control': 'no-store' },
        });
      } catch (error) {
        const current = controller.getConnectionState();
        const sameComputer = current.mode === 'remote' && current.activeProfileId === profileId;
        const refusal = error instanceof PaneError ? error : null;
        const thrown = refusal?.code ?? 'ERR_BROWSER_FILE_UNKNOWN';
        // The same computer over another address: this session stays refused, and the tab prepares a new one.
        const code = thrown === 'ERR_BROWSER_FILE_HOST_CHANGED' && sameComputer ? 'ERR_REMOTE_STALE_RESPONSE' : thrown;
        if (code !== loggedCode) console.warn(`[Pane remote daemon] A browser tab's file did not load: ${code}`);
        loggedCode = code;
        if (sameComputer && CONNECTION_CODES.has(code)) {
          // The connection came back while this read ran, or only its address changed: nothing later would say so.
          const isBack = current.status === 'connected' && (code !== thrown || connections !== connectionsBefore);
          if (isBack) sendToWindows('browser-panel:file-reconnected', { panelId, url });
          else waiting.set(key, { panelId, url, profileId });
        }
        // The tab shows this refusal too, since a refused stylesheet or script never appears in the page.
        if (refusal && code === 'ERR_BROWSER_FILE_OUTSIDE_FOLDER' && onSameHost()) {
          sendToWindows('browser-panel:file-refused', { panelId, message: refusal.message, next: refusal.next });
        }
        return new Response(failureText(code, refusal, computer), {
          status: code === 'ERR_BROWSER_FILE_HOST_CHANGED' ? 403 : 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    });
  }
  return { partition };
}
