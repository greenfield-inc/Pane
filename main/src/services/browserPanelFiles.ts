import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import type { BrowserPanelState, ToolPanel, ToolPanelState } from '../../../shared/types/panels';
import { isRemotePaneCommand } from '../daemon/commandRegistry';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { hasFileProtocol } from '../../../shared/utils/browserUrl';
import { probe, readInside } from './pageAssets/safeRead';
import { PaneError } from '../../../shared/paneError';

const browserUrlSchema = boundary.object({ currentUrl: boundary.optional(boundary.string) });

/** File entry URLs are host-owned grants; remote panel edits cannot create them. */
export function assertHostBrowserFileNavigation(type: string, nextState: ToolPanelState, previousState?: ToolPanelState): void {
  if (type !== 'browser' || !isRemotePaneCommand()) return;
  const next = decodeBoundary(nextState.customState ?? {}, browserUrlSchema).currentUrl;
  const previous = decodeBoundary(previousState?.customState ?? {}, browserUrlSchema).currentUrl;
  if (!next || next === previous) return;
  if (hasFileProtocol(next)) throw new Error('Open or change this file preview on the host');
}

interface ContentTypeByExtension { [extension: string]: string }
const CONTENT_TYPES: ContentTypeByExtension = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};

const MAX_FILE_BYTES = 16 * 1024 * 1024;

// The tab of a connected computer shows these as they are (remoteBrowserFiles.ts), so they name no path.
const addressRefusal = () => new PaneError('ERR_BROWSER_FILE_ADDRESS', "This address doesn't name a file on the computer that has the page.", 'Use the full path of a file: file:///Users/you/page.html, or on Windows file:///C:/Users/you/page.html.');
const folderRefusal = () => new PaneError('ERR_BROWSER_FILE_FOLDER', 'This address is a folder, not a file. A browser tab loads only files from a connected computer.', 'Open a file in that folder instead.');
const missingRefusal = () => new PaneError('ERR_BROWSER_FILE_MISSING', "This file isn't there: it was moved, renamed or deleted, or the address is wrong.", 'Check the path on the computer that has the file.');
const tooLargeRefusal = () => new PaneError('ERR_BROWSER_FILE_TOO_LARGE', 'This file is larger than 16 MiB, the most a browser tab loads from a connected computer.', 'Make the file smaller, or serve its folder over HTTP and open the localhost URL.');
const unreadableRefusal = () => new PaneError('ERR_BROWSER_FILE_UNREADABLE', "Pane isn't allowed to read this file, or another program is using it.", 'Check the permissions of the file and its folder.');

function filePathOf(url: string | URL): string {
  try {
    return fileURLToPath(url);
  } catch {
    throw addressRefusal();
  }
}

/** What a path names, refusing with the reason one that is missing or can't be read. */
async function readableStat(filePath: string) {
  try {
    const stat = await fs.stat(filePath);
    if (stat.isFile()) await (await fs.open(filePath, 'r')).close();
    else await fs.access(filePath, fs.constants.R_OK);
    return stat;
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    throw code === 'ENOENT' || code === 'ENOTDIR' ? missingRefusal() : unreadableRefusal();
  }
}

/** Git Bash on Windows writes C:/Users as /c/Users, which no Windows program can open. */
export function gitBashFileUrl(url: URL): URL | null {
  const path = url.hostname ? null : /^\/([a-z])(\/.*)$/i.exec(url.pathname);
  if (!path) return null;
  const corrected = new URL(url);
  corrected.pathname = `/${path[1].toUpperCase()}:${path[2]}`;
  return corrected;
}

/** The address to open for a file: URL, once it names something on this computer that can be read. */
export async function openableFileUrl(url: URL): Promise<URL> {
  const target = (process.platform === 'win32' && gitBashFileUrl(url)) || url;
  try {
    await readableStat(filePathOf(target));
    return target;
  } catch (error) {
    if (!(error instanceof PaneError)) throw error;
    const next = target === url ? error.next : `Use ${target.href} for that path. ${error.next}`;
    throw new PaneError(error.code, `Pane did not open ${url.href}. ${error.message} Nothing was opened.`, next);
  }
}

/** Read only within the directory of an existing browser panel's host entry page. */
export async function readBrowserPanelFile(panel: ToolPanel | undefined, requestedUrl: string) {
  // SAFETY: Only browser panels carry BrowserPanelState.
  const entryUrl = panel?.type === 'browser'
    ? (panel.state.customState as BrowserPanelState | undefined)?.currentUrl : undefined;
  if (!entryUrl || !hasFileProtocol(entryUrl)) {
    throw new PaneError('ERR_BROWSER_FILE_TAB_CLOSED', 'This tab was closed on the computer that has the file, or shows another page there now.', 'Open the page again on that computer.');
  }
  const entryPath = filePathOf(entryUrl);
  if (!(await readableStat(entryPath)).isFile()) throw folderRefusal();
  const root = await fs.realpath(path.dirname(entryPath));
  const requestedFilePath = filePathOf(requestedUrl);
  const found = await probe(requestedFilePath, root);
  if (found.state === 'outside' || found.canonical === root) {
    throw new PaneError(
      'ERR_BROWSER_FILE_OUTSIDE_FOLDER',
      `Pane did not load ${requestedFilePath} because it is outside this page's folder, ${root}. On a connected desktop, a host file page can load only files in its own folder and the folders inside it.`,
      'Move the file into the page\'s folder, put it inline in the page, or serve the folder over HTTP (for example `python3 -m http.server`) and open the page\'s localhost URL.',
    );
  }
  const read = await readInside(found, root, MAX_FILE_BYTES);
  if ('refused' in read) {
    if (read.refused === 'too-large') throw tooLargeRefusal();
    if (read.refused === 'not-file') throw folderRefusal();
    if (read.refused === 'changed') throw new PaneError('ERR_BROWSER_FILE_CHANGED', 'This file changed while Pane was reading it.', 'Refresh the tab.');
    // A file that was there a moment ago and can't be opened is locked or not allowed.
    throw found.state === 'file' ? unreadableRefusal() : missingRefusal();
  }
  return {
    data: read.bytes.toString('base64'),
    contentType: CONTENT_TYPES[path.extname(requestedFilePath).toLowerCase()] ?? 'application/octet-stream',
  };
}
