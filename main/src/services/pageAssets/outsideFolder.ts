import fsp from 'fs/promises';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { cssReferences } from './css';
import { probe, readInside } from './safeRead';
import { withTimeoutFallback } from '../../utils/withTimeout';
import { htmlParts, MAX_HTML_TAGS, srcsetCandidates } from '../../../../shared/utils/html';
import type { RunpanePanelOpenWarning } from '../../../../shared/types/runpaneOrchestration';

/**
 * A host file page opened in a browser tab loads, on a connected desktop, only files in its own
 * folder and the folders inside it (browserPanelFiles.ts). This finds the local files a page names
 * outside that folder, so `runpane panels open` can warn before the person sees a broken page.
 * It reads the page and the local stylesheets it links (one level deep), never more.
 */

export const OUTSIDE_PAGE_FOLDER_FIX = "copy them into the page's folder or inline them";

const PAGE_READ_LIMIT_BYTES = 16 * 1024 * 1024;
const SHEET_READ_LIMIT_BYTES = 4 * 1024 * 1024;
const MAX_SHEETS = 50;
const MAX_FILES = 50;
const MAX_REFERENCES = 5_000;
const MAX_PROBES = 1_000;
const MAX_CSS_TOKENS = 1_000_000;
const SCAN_MS = 500;

/** Attributes whose value is one URL. */
const URL_ATTRIBUTES = new Set(['src', 'href', 'poster', 'xlink:href']);
const RESOURCE_RELS = new Set(['stylesheet', 'icon', 'apple-touch-icon', 'apple-touch-icon-precomposed', 'mask-icon', 'preload', 'modulepreload', 'prefetch', 'manifest']);

/** A reference as a browser reads it against `base`: the local file it names, or undefined (remote, an anchor, unreadable). */
export function localReference(rawRef: string, base: string): string | undefined {
  const ref = rawRef.trim();
  if (!ref || ref.startsWith('#')) return undefined;
  let url: URL;
  try {
    // As in the approval inliner, a Windows drive letter names a file, not a URL scheme.
    const driveLetter = process.platform === 'win32' && /^[a-z]:[\\/]/i.test(ref);
    url = driveLetter ? new URL('file:///' + ref.replace(/\\/g, '/')) : new URL(ref, base);
  } catch {
    return undefined;
  }
  // http(s), data:, blob:, mailto:, javascript: and the rest load nothing from the host's disk.
  if (url.protocol !== 'file:') return undefined;
  if (url.host && url.host !== new URL(base).host) return undefined;
  url.hash = '';
  url.search = '';
  try {
    return fileURLToPath(url);
  } catch {
    return undefined;
  }
}

/** Inspect a page and one level of linked stylesheets using the host's file boundary. */
export async function filesOutsidePageFolder(pagePath: string): Promise<string[]> {
  if (!/\.html?$/i.test(pagePath)) return [];
  const outside: string[] = [];
  const controller = new AbortController();
  try {
    await withTimeoutFallback(scanPage(pagePath, outside, controller.signal), SCAN_MS, undefined);
  } finally {
    // A stalled filesystem call can finish later. Stop the scan before handing back its findings.
    controller.abort();
  }
  return outside;
}

async function scanPage(pagePath: string, outside: string[], signal: AbortSignal): Promise<void> {
  const deadline = performance.now() + SCAN_MS;
  const folder = path.dirname(path.resolve(pagePath));
  const root = await fsp.realpath(folder).catch(() => undefined);
  if (!root || signal.aborted) return;
  const page = await readInside(await probe(pagePath, root, signal), root, PAGE_READ_LIMIT_BYTES, { signal });
  if ('refused' in page || signal.aborted) return;
  const html = page.bytes.toString('utf8');
  const found = new Set<string>();
  const sheets = new Set<string>();
  let references = 0;
  let cssTokens = 0;
  let base = pathToFileURL(path.resolve(pagePath)).href;
  const { parts } = htmlParts(html, MAX_HTML_TAGS);
  // A <base href> changes what every relative reference means.
  const baseHref = parts.find(part => part.kind === 'tag' && part.name === 'base')?.attributes.find(entry => entry.name === 'href')?.value?.trim();
  if (baseHref) {
    try {
      base = new URL(baseHref, base).href;
    } catch {
      // An unusable base is ignored, as the parser ignores it.
    }
  }
  const add = (ref: string, against = base) => {
    if (references >= MAX_REFERENCES) return undefined;
    references++;
    const file = localReference(ref, against);
    if (file) found.add(file);
    return file;
  };
  const addCss = (source: string, against: string) => {
    const scan = cssReferences(source, MAX_CSS_TOKENS - cssTokens);
    cssTokens += scan.tokens;
    for (const reference of scan.references) add(reference.value, against);
  };
  for (const part of parts) {
    if (references >= MAX_REFERENCES || performance.now() >= deadline) break;
    if (part.kind === 'style') {
      addCss(html.slice(part.bodyStart, part.bodyEnd), base);
      continue;
    }
    if (part.name === 'base') continue;
    const rel = (part.attributes.find(entry => entry.name === 'rel')?.value ?? '').toLowerCase().split(/\s+/);
    if (part.name === 'link' && !rel.some(value => RESOURCE_RELS.has(value))) continue;
    for (const entry of part.attributes) {
      if (entry.value === undefined) continue;
      if ((part.name === 'a' || part.name === 'area') && (entry.name === 'href' || entry.name === 'xlink:href')) continue;
      if (URL_ATTRIBUTES.has(entry.name) || (part.name === 'object' && entry.name === 'data')) {
        const file = add(entry.value);
        if (file && part.name === 'link' && entry.name === 'href' && rel.includes('stylesheet')) sheets.add(file);
      } else if (entry.name === 'srcset') {
        for (const candidate of srcsetCandidates(entry.value, MAX_REFERENCES - references)) add(candidate.url);
      } else if (entry.name === 'style') {
        addCss(entry.value, base);
      }
    }
  }
  // The set also visits URLs added by linked sheets. Only HTML links enter sheets.
  let probes = 0;
  let sheetCount = 0;
  let sheetBytesLeft = PAGE_READ_LIMIT_BYTES;
  for (const file of found) {
    if (outside.length >= MAX_FILES || probes >= MAX_PROBES || performance.now() >= deadline) break;
    probes++;
    const asset = await probe(file, root, signal);
    if (signal.aborted) return;
    if (asset.state === 'outside') {
      outside.push(file);
      continue;
    }
    if (!sheets.has(file) || sheetCount >= MAX_SHEETS || sheetBytesLeft <= 0 || cssTokens >= MAX_CSS_TOKENS) continue;
    sheetCount++;
    const sheet = await readInside(asset, root, Math.min(SHEET_READ_LIMIT_BYTES, sheetBytesLeft), { signal });
    if (signal.aborted) return;
    if ('bytes' in sheet) {
      sheetBytesLeft -= sheet.bytes.length;
      addCss(sheet.bytes.toString('utf8'), pathToFileURL(file).href);
    }
  }
}

/** The `panels open` warning for a page, or undefined when everything it names is inside its folder. */
export async function outsidePageFolderWarning(pagePath: string): Promise<RunpanePanelOpenWarning | undefined> {
  const files = await filesOutsidePageFolder(pagePath);
  return files.length ? { code: 'OUTSIDE_PAGE_FOLDER', files, fix: OUTSIDE_PAGE_FOLDER_FIX } : undefined;
}
