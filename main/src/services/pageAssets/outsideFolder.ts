import fsp from 'fs/promises';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { cssReferences } from './css';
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

/** Attributes whose value is one URL. */
const URL_ATTRIBUTES = new Set(['src', 'href', 'poster', 'xlink:href']);

/** A reference as a browser reads it against `base`: the local file it names, or undefined (remote, an anchor, unreadable). */
export function localReference(rawRef: string, base: string): string | undefined {
  const ref = rawRef.trim();
  if (!ref || ref.startsWith('#')) return undefined;
  let url: URL;
  try {
    url = new URL(ref, base);
  } catch {
    return undefined;
  }
  // http(s), data:, blob:, mailto:, javascript: and the rest load nothing from the host's disk.
  if (url.protocol !== 'file:') return undefined;
  if (url.host && url.host !== 'localhost') return undefined;
  url.hash = '';
  url.search = '';
  try {
    return fileURLToPath(url);
  } catch {
    return undefined;
  }
}

function lexicallyInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

/** Whether `target` is in `root` or a folder inside it, also once symlinks are followed (as the host checks). */
async function insideFolder(root: string, realRoot: string, target: string): Promise<boolean> {
  if (!lexicallyInside(root, target)) return false;
  const real = await fsp.realpath(target).catch(() => undefined);
  return real === undefined || lexicallyInside(realRoot, real);
}

async function readText(filePath: string, limit: number): Promise<string | undefined> {
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile() || stat.size > limit) return undefined;
    return await fsp.readFile(filePath, 'utf8');
  } catch {
    return undefined;
  }
}

/** The page's local references, as files, with the stylesheets it links to read one level deep. */
async function pageLocalReferences(html: string, pagePath: string): Promise<string[]> {
  const found: string[] = [];
  const sheets: string[] = [];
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
    const file = localReference(ref, against);
    if (file) found.push(file);
    return file;
  };
  const addCss = (source: string, against: string) => {
    for (const reference of cssReferences(source).references) add(reference.value, against);
  };
  for (const part of parts) {
    if (part.kind === 'style') {
      addCss(html.slice(part.bodyStart, part.bodyEnd), base);
      continue;
    }
    if (part.name === 'base') continue;
    const rel = (part.attributes.find(entry => entry.name === 'rel')?.value ?? '').toLowerCase().split(/\s+/);
    for (const entry of part.attributes) {
      if (entry.value === undefined) continue;
      if (URL_ATTRIBUTES.has(entry.name)) {
        const file = add(entry.value);
        if (file && part.name === 'link' && entry.name === 'href' && rel.includes('stylesheet')) sheets.push(file);
      } else if (entry.name === 'srcset') {
        for (const candidate of srcsetCandidates(entry.value)) add(candidate.url);
      } else if (entry.name === 'style') {
        addCss(entry.value, base);
      }
    }
  }
  // Linked stylesheets, one level deep: their url()s and @imports resolve against the sheet itself.
  for (const sheet of [...new Set(sheets)].slice(0, MAX_SHEETS)) {
    const source = await readText(sheet, SHEET_READ_LIMIT_BYTES);
    if (source !== undefined) addCss(source, pathToFileURL(sheet).href);
  }
  return [...new Set(found)];
}

/**
 * The local files a host HTML page references outside its own folder, at most MAX_FILES of them.
 * A page that isn't HTML, or can't be read, has none.
 */
export async function filesOutsidePageFolder(pagePath: string): Promise<string[]> {
  if (!/\.html?$/i.test(pagePath)) return [];
  const html = await readText(pagePath, PAGE_READ_LIMIT_BYTES);
  if (html === undefined) return [];
  const root = path.dirname(path.resolve(pagePath));
  const realRoot = await fsp.realpath(root).catch(() => root);
  const outside: string[] = [];
  for (const file of await pageLocalReferences(html, pagePath)) {
    if (!await insideFolder(root, realRoot, file)) outside.push(file);
    if (outside.length >= MAX_FILES) break;
  }
  return outside;
}

/** The `panels open` warning for a page, or undefined when everything it names is inside its folder. */
export async function outsidePageFolderWarning(pagePath: string): Promise<RunpanePanelOpenWarning | undefined> {
  const files = await filesOutsidePageFolder(pagePath);
  return files.length ? { code: 'OUTSIDE_PAGE_FOLDER', files, fix: OUTSIDE_PAGE_FOLDER_FIX } : undefined;
}
