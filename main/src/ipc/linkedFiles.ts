import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import type { PaneCommandRegistry, PaneCommandValue } from '../daemon/commandRegistry';
import type { AppServices } from './types';
import type { NotifyService } from '../services/notify/notifyService';
import { inlinePageAssets } from '../services/pageAssets/inline';
import { readServed } from '../services/pageAssets/safeRead';
import { approvalScopes, type ScopeLookup } from '../services/pageAssets/scopes';
import { createFilePreviews, type FilePreviews } from '../services/filePreviews/filePreviews';
import { registerMediaRoute } from '../services/mediaPreview';
import { streamMediaFile } from '../services/mediaStream';
import { mediaFileKind } from '../../../shared/utils/mediaFile';
import { DOCUMENT_BYTES_LIMIT, isPdfFile, looksBinary } from '../../../shared/utils/documentFile';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { LinkedDocument } from '../../../shared/types/linkedDocument';
import { SESSION_FILE_PREVIEW_CHANNEL, type SessionFilePreview, type SessionFilePreviewOptions } from '../../../shared/types/sessionFiles';
import { NOTIFY_PAGE_LIMIT_BYTES, type NotifyItem } from '../../../shared/types/notify';
import { activeTodoService } from '../services/todos/todosFeature';

/**
 * The phone asks for an HTML page inline: it can't load the computer's file URL. With `bytes` it asks for a
 * file's own bytes too, to save or hand to another app.
 */
// `approval`: the approval whose link is being opened. Its own scope (its Pane's worktree, its Session's folder) is the only one that widens what the page loads.
const readDocOptionsSchema = boundary.object({ inline: boundary.optional(boundary.boolean), bytes: boundary.optional(boundary.boolean), download: boundary.optional(boundary.boolean), approval: boundary.optional(boundary.nonEmptyString) });
const previewOptionsSchema = boundary.object({ approval: boundary.optional(boundary.nonEmptyString), dark: boundary.optional(boundary.boolean) });

const TEXT_LIMIT_BYTES = 2 * 1024 * 1024;
const MIB = 1024 * 1024;

/**
 * Files linked from approvals and to-dos, read for a screen here, on the phone or on another machine.
 * The channel keeps its old name, `autopilot:read-doc`, because older phones and machines call it.
 */
export function registerLinkedFileHandlers(services: Pick<AppServices, 'sessionManager' | 'todoService' | 'configManager'>, commandRegistry: PaneCommandRegistry, notify: NotifyService): void {
  registerReadDoc(commandRegistry, {
    queue: notify.queue,
    attachedFiles: () => activeTodoService(services)?.attachedFiles() ?? [],
    // The folders an approval's linked page may load files from (D-1): its Pane's worktree and its Session's folder.
    scopes: { paneWorktree: (paneId) => services.sessionManager.getSession(paneId)?.worktreePath },
  });
  const docLinks = () => [...itemLinkPaths(notify.queue), ...(activeTodoService(services)?.attachedFiles() ?? [])];
  // A linked audio or video file plays, and a PDF shows, from here (readDocument's `media` and `pdf` url).
  registerMediaRoute(DOCUMENT_MEDIA_HOST, (request, url) => streamDocumentMedia(request, url, docLinks));
}

/** What the linked-file read needs: the approvals here, the to-dos' attachments, and where each Pane's worktree is. */
interface ReadDocDeps {
  queue: Pick<NotifyService['queue'], 'keptItems'>;
  attachedFiles(): string[];
  scopes: ScopeLookup;
  previews?: FilePreviews;
}

/**
 * What a screen may read of a linked file: how to read it, or the answer that refuses it. An approval's link names
 * its approval: the file must be one that approval links or an option's picture, and only that approval's scope (its Pane's worktree,
 * its Session's folder) widens what the page loads. Everything else (a to-do's attachment, a caller that
 * names no approval) gets the page's own folder only.
 */
function linkedFile(deps: ReadDocDeps, target: string, approval: string | undefined): { refused: LinkedDocument } | { allowed: Pick<ReadDocumentOptions, 'links' | 'scopes'> } {
  if (approval) {
    const item = deps.queue.keptItems().find(candidate => candidate.id === approval && (candidate.machineId ?? 'local') === 'local');
    // An option's picture opens only by its approval's name, and only as a picture.
    if (item && isChoicePicture(item, target)) return { allowed: { links: () => [target] } };
    const link = item?.links?.find(candidate => 'path' in candidate && candidate.path === target);
    if (link && 'path' in link && link.machine) return { refused: onAnotherMachine(target, link.machine) };
    if (!item || !link) return { refused: { kind: 'missing', path: target, message: 'This file is not linked from that approval.' } };
    return { allowed: { links: () => [target], scopes: () => approvalScopes(item, deps.scopes) } };
  }
  const links = [...itemLinkPaths(deps.queue), ...deps.attachedFiles()];
  if (!links.includes(target)) {
    const far = localItemFiles(deps.queue).find(link => link.path === target && link.machine)?.machine;
    return { refused: far ? onAnotherMachine(target, far) : notKnown(target) };
  }
  return { allowed: { links: () => links } };
}

/**
 * `autopilot:read-doc`: a linked file, read for a screen. `autopilot:doc-preview`: a small picture of one, made
 * from that same read, so it shows nothing `autopilot:read-doc` wouldn't serve.
 */
export function registerReadDoc(commandRegistry: PaneCommandRegistry, deps: ReadDocDeps): void {
  commandRegistry.register('autopilot:read-doc', async (file: PaneCommandValue, options?: PaneCommandValue) => {
    const target = decodeBoundary(file, boundary.nonEmptyString);
    const { inline, bytes, download, approval } = decodeBoundary(options ?? {}, readDocOptionsSchema);
    const found = linkedFile(deps, target, approval);
    if ('refused' in found) return found.refused;
    // Save the original bytes, before preview rendering inlines assets or decodes text.
    if (download) {
      const read = await readServed(target, DOCUMENT_BYTES_LIMIT);
      if ('bytes' in read) return { kind: 'file', path: target, size: read.bytes.length, data: read.bytes.toString('base64') };
      if (read.refused === 'too-large') return { tooLarge: true };
      return { kind: 'missing', path: target, message: 'Pane could not read the linked file.' };
    }
    return readDocument(target, { inline: inline === true, bytes: bytes === true, ...found.allowed });
  });
  const previews = deps.previews ?? createFilePreviews();
  commandRegistry.register(SESSION_FILE_PREVIEW_CHANNEL, async (file: PaneCommandValue, options?: PaneCommandValue): Promise<SessionFilePreview> => {
    const target = decodeBoundary(file, boundary.nonEmptyString);
    const { approval, dark }: SessionFilePreviewOptions = decodeBoundary(options ?? {}, previewOptionsSchema);
    const found = linkedFile(deps, target, approval);
    if ('refused' in found) return { kind: 'none' };
    return previews(target, () => readDocument(target, { inline: true, ...found.allowed }), dark === true);
  });
}

function notKnown(file: string): LinkedDocument {
  return { kind: 'missing', path: file, message: 'This file is not linked from anything here.' };
}

/** A worker on another machine linked it: the same path here, if there is one, is another file. */
function onAnotherMachine(file: string, machine: string): LinkedDocument {
  return { kind: 'missing', path: file, message: `${path.basename(file)} is on ${machine}. Open it in Pane there.` };
}

function localItemFiles(queue: Pick<NotifyService['queue'], 'keptItems'>) {
  return queue.keptItems()
    .filter(item => (item.machineId ?? 'local') === 'local')
    .flatMap(item => (item.links ?? []).flatMap(link => 'path' in link ? [link] : []));
}

/** Files linked from this machine's approvals for as long as the store keeps them: their cards and the Session's file list open them, here and from other machines. Not a file that is on another machine. */
export function itemLinkPaths(queue: Pick<NotifyService['queue'], 'keptItems'>): string[] {
  return localItemFiles(queue).flatMap(link => link.machine ? [] : [link.path]);
}

const IMAGE_LIMIT_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = new Map([['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'], ['webp', 'image/webp'], ['svg', 'image/svg+xml']]);

function imageType(file: string): string | undefined {
  return IMAGE_TYPES.get(path.extname(file).slice(1).toLowerCase());
}

function isChoicePicture(item: Pick<NotifyItem, 'choices' | 'questions'>, file: string): boolean {
  if (!path.isAbsolute(file) || !imageType(file)) return false;
  return [...item.choices ?? [], ...(item.questions ?? []).flatMap(question => question.choices)].some(choice => choice.image === file);
}

/** Only a kept approval's or a to-do's linked files open here. */
function documentIsKnown(file: string, links: (() => string[]) | undefined): boolean {
  return (links?.() ?? []).includes(file);
}

/** The `pane-media://doc/<path>` route: this computer's desktop plays a linked audio or video file, or shows a PDF, from it. */
const DOCUMENT_MEDIA_HOST = 'doc';

function documentMediaUrl(file: string): string {
  return `pane-media://${DOCUMENT_MEDIA_HOST}/${encodeURIComponent(file)}`;
}

/**
 * Streams an audio or video file or a PDF `readDocument` would open, with byte ranges so the player can seek.
 * The route checks the same list `autopilot:read-doc` does, so it reaches no file the viewer couldn't already read.
 */
export async function streamDocumentMedia(request: Request, url: URL, links?: () => string[]): Promise<Response> {
  let file: string;
  try { file = decodeURIComponent(url.pathname.slice(1)); } catch { return new Response(null, { status: 400 }); }
  if (!(mediaFileKind(file) || isPdfFile(file)) || !documentIsKnown(file, links)) return new Response(null, { status: 403 });
  return streamMediaFile(file, request);
}

export interface ReadDocumentOptions {
  /** The asker can't read this computer's disk or streams (the phone, another machine): what it shows comes in the answer. */
  inline?: boolean;
  /** With `inline`: send the bytes of a file that only gets a card, so the asker can save it or hand it to another app. */
  bytes?: boolean;
  links?: () => string[];
  /** The folders, besides the page's own, a page sent inline may load images, stylesheets and fonts from (T-181). */
  scopes?: (file: string) => string[];
}

/** The file's bytes in base64, or undefined when it holds more than a screen elsewhere is sent (or is gone). Read through safeRead, as every served file is. */
async function documentBytes(file: string): Promise<string | undefined> {
  const read = await readServed(file, DOCUMENT_BYTES_LIMIT);
  return 'bytes' in read ? read.bytes.toString('base64') : undefined;
}

/** True when the file's first 8 KiB aren't text. */
function startsBinary(file: string, size: number): boolean {
  const fd = fs.openSync(file, 'r');
  try {
    const sample = Buffer.alloc(Math.min(size, 8192));
    const read = fs.readSync(fd, sample, 0, sample.length, 0);
    return looksBinary(sample.subarray(0, read), size > read);
  } finally {
    fs.closeSync(fd);
  }
}

export async function readDocument(file: string, options: ReadDocumentOptions = {}): Promise<LinkedDocument> {
  if (!documentIsKnown(file, options.links)) return notKnown(file);
  const gone = { kind: 'missing' as const, path: file, message: `There is no file at ${file} any more.` };
  const stat = await fs.promises.stat(file).catch(() => undefined);
  if (!stat) return gone;
  if (!stat.isFile()) return { kind: 'missing', path: file, message: `${file} is not a file.` };
  // Audio and video are never read as text (their bytes showed as garbage): this desktop streams them, and
  // another screen, which can't reach the stream, is told what the file is.
  const mediaKind = mediaFileKind(file);
  if (mediaKind) return options.inline ? { kind: 'media', path: file, mediaKind, size: stat.size } : { kind: 'media', path: file, mediaKind, size: stat.size, url: documentMediaUrl(file) };
  // Read through the page-asset reader: a regular file, bound to the file that was checked, never past its limit.
  // The message names the limit: another machine's viewer reads "larger than <n> MiB" as too large, not gone.
  const served = async (limit: number): Promise<{ bytes: Buffer } | LinkedDocument> => {
    const read = await readServed(file, limit);
    if (!('refused' in read)) return read;
    if (read.refused === 'too-large') return { kind: 'missing', path: file, message: `${path.basename(file)} is larger than ${limit / MIB} MiB; open it in Pane instead.` };
    if (read.refused === 'not-file') return { kind: 'missing', path: file, message: `${file} is not a file.` };
    return gone;
  };
  const image = imageType(file);
  if (image) {
    // An image (a to-do's pasted screenshot, say) comes back as a data URL, which any screen can show.
    // An SVG too: screens show it through <img>, which runs none of its scripts.
    const read = await served(IMAGE_LIMIT_BYTES);
    if (!('bytes' in read)) return read;
    return { kind: 'image', path: file, dataUrl: `data:${image};base64,${read.bytes.toString('base64')}` };
  }
  // A PDF is never read as text either (its bytes showed as garbage): this desktop streams it to its viewer, and
  // another screen gets the bytes to draw it from, up to 8 MiB.
  if (isPdfFile(file)) {
    if (!options.inline) return { kind: 'pdf', path: file, size: stat.size, url: documentMediaUrl(file) };
    const data = await documentBytes(file);
    return data === undefined ? { kind: 'pdf', path: file, size: stat.size } : { kind: 'pdf', path: file, size: stat.size, data };
  }
  const html = /\.html?$/i.test(file);
  // Nor is any other file that isn't text (an archive, a Word document): it gets a card, with its bytes only when asked.
  let binary: boolean;
  try { binary = !html && startsBinary(file, stat.size); } catch { return gone; }
  if (binary) {
    const data = options.inline && options.bytes ? await documentBytes(file) : undefined;
    return data === undefined ? { kind: 'file', path: file, size: stat.size } : { kind: 'file', path: file, size: stat.size, data };
  }
  // This computer's own viewer opens the page itself: only that it is a file is checked here.
  if (html && !options.inline) return { kind: 'html', url: pathToFileURL(file).toString(), path: file };
  // A page inlines its screenshots, so it may run to several MiB; another machine still reads it whole (T-76).
  const read = await served(html ? NOTIFY_PAGE_LIMIT_BYTES : TEXT_LIMIT_BYTES);
  if (!('bytes' in read)) return read;
  const text = read.bytes.toString('utf8');
  // Another screen shows the page as text, so its images, stylesheets and fonts go inline (T-181).
  if (html) return { kind: 'html', url: pathToFileURL(file).toString(), path: file, html: (await inlinePageAssets(text, file, { scopes: options.scopes?.(file) ?? [] })).html };
  return { kind: 'text', text, path: file };
}
