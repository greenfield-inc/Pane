import { createHash } from 'crypto';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { NOTIFY_PAGE_LIMIT_BYTES } from '../../../../shared/types/notify';
import { ORIGINAL_IMAGE_ATTRIBUTE } from '../../../../shared/types/approvalPage';
import { conditionWrap, cssReferences } from './css';
import { attributeText, htmlParts, MAX_HTML_TAGS, srcsetCandidates, validSrcsetDescriptors, type HtmlAttribute } from '../../../../shared/utils/html';
import { imageSize } from '../../../../shared/utils/imageSize';
import { nativeImageResizer, withTimeout, type ImageResizer } from './resize';
import { inside, probe, readInside, type Probe, type ReadHooks } from './safeRead';

/**
 * A card's linked page and Explainer page are read on the machine that holds the approval and sent
 * to the viewing screen as HTML text, which other machines, the web app and the phone show in a
 * srcdoc frame (the Explainer under NOTIFY_SUMMARY_CSP, which loads data: only). Files beside the page
 * don't travel, so the holding machine puts the page's images, stylesheets and fonts inline as
 * data: URIs when it serves the page. Nothing is stored: it runs on each read, cached while every
 * file it looked at is unchanged.
 *
 * The work is bounded before anything is held: stylesheets and images are counted per place they
 * appear, a stylesheet too large for the page is left out, images are downscaled and then replaced
 * by labelled placeholders, and only what will be sent is read. Every file is read through
 * safeRead.ts, which keeps the read inside the root even when the disk changes under it.
 */

const MAX_ASSETS = 200;
const MAX_SHEETS = 100;
const MAX_IMPORT_DEPTH = 3;
const SHEET_LIMIT_BYTES = 4 * 1024 * 1024;
const CSS_READ_LIMIT_BYTES = 16 * 1024 * 1024;
/** The largest asset sent as it is. */
const ASSET_LIMIT_BYTES = 8 * 1024 * 1024;
/** The largest PNG or JPEG read to be downscaled, and all such reads in one pass. */
const IMAGE_READ_LIMIT_BYTES = 32 * 1024 * 1024;
const DOWNSCALE_READ_LIMIT_BYTES = 128 * 1024 * 1024;
/** Decoded pixels: per image, and for one pass. */
const PIXEL_LIMIT = 50_000_000;
const PIXEL_TOTAL_LIMIT = 200_000_000;
const DOWNSCALE_WIDTH = 1600;
const MAX_OMISSIONS = 50;
/** Per pass: CSS tokens read, references looked at, distinct paths probed, remote references named. */
const MAX_CSS_TOKENS = 1_000_000;
const MAX_REFERENCES = 5_000;
const MAX_PROBES = 1_000;
const MAX_REMOTE = 50;
/** Passes that read and parse at once, across every page; at most MAX_WAITING more wait their turn, and the rest are sent without their files. */
const MAX_PASSES = 2;
const MAX_WAITING = 8;
/**
 * One request's time, from asking for a turn to the finished page: well inside the 10 s a viewer
 * waits (machineDoc.ts, summaryPage.ts), leaving the rest for the connection. Waiting for a turn,
 * downscaling and the thumbnailer's fallback all come out of it; what isn't done by then goes as
 * a labelled placeholder (or as written, if the turn never came), and the result isn't cached.
 */
const SERVE_BUDGET_MS = 7_000;
const CACHE_ENTRIES = 4;
const CACHE_BYTES = 64 * 1024 * 1024;
const PLACEHOLDER_BYTES = 900;

const TYPES = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'],
  ['.webp', 'image/webp'], ['.svg', 'image/svg+xml'], ['.ico', 'image/x-icon'], ['.avif', 'image/avif'],
  ['.bmp', 'image/bmp'], ['.css', 'text/css'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'], ['.otf', 'font/otf'], ['.mp4', 'video/mp4'], ['.webm', 'video/webm'],
  ['.mp3', 'audio/mpeg'], ['.wav', 'audio/wav'], ['.ogg', 'audio/ogg'],
]);
const SCALABLE = new Set(['image/png', 'image/jpeg']);

/** Why a reference was left as written, or a stylesheet left out. */
export type OmissionReason =
  | 'outside' | 'missing' | 'not-file' | 'too-large' | 'unknown-type' | 'cap' | 'cycle' | 'depth'
  | 'stylesheet-over-budget' | 'page-budget' | 'changed' | 'unparsed' | 'drive-path' | 'network-path';

interface Omission {
  /** The reference as the page or stylesheet wrote it. */
  ref: string;
  reason: OmissionReason;
}

/** Why an image shows as a placeholder. */
export type PlaceholderReason = 'page-budget' | 'file-limit' | 'pixel-limit' | 'changed' | 'time';

interface Placeholder {
  ref: string;
  reason: PlaceholderReason;
  bytes: number;
}

export interface InlineResult {
  html: string;
  /** References left as written, and why: at most MAX_OMISSIONS, then a count. */
  omitted: Omission[];
  omittedMore: number;
  /** References sent smaller than they are. */
  downscaled: string[];
  placeholders: Placeholder[];
  /** Remote http(s) and protocol-relative references: left alone, and blocked in an Explainer. At most MAX_REMOTE, then a count. */
  remote: string[];
  remoteMore: number;
  /** Even with every image a placeholder the page passed its budget, so it was sent as written. */
  fellBack: boolean;
  /** Pane was already inlining as many pages as it queues, or no turn came in time, so this one was sent as written. */
  busy?: boolean;
}

export interface InlineOptions {
  /** Folders the approval's source owns (its Pane's worktree, its Session's folder): a page inside one may load from all of it. */
  scopes?: readonly string[];
  /** The whole page's limit. Default: NOTIFY_PAGE_LIMIT_BYTES. */
  budget?: number;
  /** This machine's name, for placeholders. */
  machine?: string;
  resize?: ImageResizer;
  noCache?: boolean;
  /** Tests: change the disk between a check and its read. */
  hooks?: ReadHooks;
  /** Tests: the request's time budget. Default SERVE_BUDGET_MS. */
  timeBudgetMs?: number;
}

interface Asset {
  canonical: string;
  probe: Probe;
  ref: string;
  type: string;
  size: number;
  bytes?: Buffer;
  /** Must be downscaled to be sent at all: over ASSET_LIMIT_BYTES. */
  mustShrink: boolean;
  downscaled?: boolean;
  placeholder?: PlaceholderReason;
  /** Left out entirely (a font or media past the budget, or changed): the page's own fallback shows, and why is an omission. */
  dropped?: OmissionReason;
  uri?: string;
}

/** A piece of output: text as it is emitted, an asset reference, or a stylesheet. */
type Part = TextPart | AssetPart | SheetPart;
interface TextPart { text: string }
const text = (value: string): TextPart => ({ text: value });
/** `original`: an `<img src>`'s reference as the page wrote it; marked on the tag when the image goes shrunk (D-680). */
interface AssetPart { asset: Asset; suffix: string; css: boolean; original?: string }
interface SheetPart { sheet: Sheet; open: string; close: string; fallback: string }
interface Sheet { ref: string; parts: Part[]; omitted?: boolean }

interface Pass {
  root: string;
  /** By real path and type: one file reached by two names of different types is two assets. */
  assets: Map<string, Asset>;
  sheets: Sheet[];
  probes: Map<string, Probe>;
  omitted: Omission[];
  /** Omissions already listed, by reason and reference. */
  omittedKeys: Set<string>;
  omittedMore: number;
  remote: Set<string>;
  remoteMore: number;
  cssRead: number;
  cssTokens: number;
  references: number;
  /** A read was refused after its probe found the file, or the time ran out: the result isn't cached. */
  transient: boolean;
  /** When the request's time runs out (Date.now() milliseconds). */
  deadline: number;
  hooks?: ReadHooks;
}

/** The approval source's folders as they really are, never a home folder or a disk's root. */
export async function realScopes(scopes: readonly string[]): Promise<string[]> {
  const home = await fsp.realpath(os.homedir()).catch(() => os.homedir());
  const found = await Promise.all(scopes.map(scope => fsp.realpath(scope).catch(() => undefined)));
  return found.flatMap(real => (!real || real === home || real === path.parse(real).root ? [] : [real]));
}

/**
 * The folder a page may load files from: the narrowest of the approval source's folders that
 * really holds the page, else the page's own folder. Never a home folder or a disk's root.
 */
export async function pageRoot(pagePath: string, scopes: readonly string[] = []): Promise<string> {
  const page = await fsp.realpath(pagePath).catch(() => path.resolve(pagePath));
  const folder = path.dirname(page);
  let best: string | undefined;
  for (const real of await realScopes(scopes)) {
    if (inside(real, page) && (!best || real.length > best.length)) best = real;
  }
  return best ?? folder;
}

// ── Cache ────────────────────────────────────────────────────────────────

interface CacheEntry { key: string; probes: Probe[]; result: InlineResult; bytes: number }
/** Most recently used first. Written only by remember(). */
const cache: CacheEntry[] = [];
/** One operation per key at a time: it checks the cached result and rebuilds it when stale. */
const operations = new Map<string, Promise<InlineResult>>();

function signature(found: Probe): string {
  return [found.state, found.canonical, found.dev, found.ino, found.size, found.mtimeNs, found.ctimeNs].join('|');
}

/** Every path the pass looked at, as it was, so a changed link, file or skipped reference is a miss. */
async function fresh(entry: CacheEntry, root: string): Promise<boolean> {
  for (const before of entry.probes) {
    if (signature(await probe(before.logical, root)) !== signature(before)) return false;
  }
  return true;
}

/** What an entry holds in memory, counted high: every string as UTF-16 (2 bytes a unit) plus a fixed cost per object. */
function entryBytes(key: string, result: InlineResult, probes: Probe[]): number {
  const strings = [key, result.html, ...result.downscaled, ...result.remote];
  let units = strings.reduce((total, value) => total + value.length, 0);
  let objects = strings.length;
  for (const entry of result.omitted) { units += entry.ref.length + entry.reason.length; objects++; }
  for (const entry of result.placeholders) { units += entry.ref.length + entry.reason.length; objects++; }
  for (const found of probes) { units += found.logical.length + (found.canonical?.length ?? 0) + (found.dev?.length ?? 0) + (found.ino?.length ?? 0) + found.state.length; objects++; }
  return units * 2 + objects * 128 + 1024;
}

/** The one writer: replaces the key's entry, keeps the most recent first, and holds to the entry and byte limits. */
function remember(key: string, probes: Probe[], result: InlineResult): void {
  const existing = cache.findIndex(entry => entry.key === key);
  if (existing >= 0) cache.splice(existing, 1);
  const bytes = entryBytes(key, result, probes);
  if (bytes > CACHE_BYTES) return;
  cache.unshift({ key, probes, result, bytes });
  let total = 0;
  for (let index = 0; index < cache.length; index++) {
    total += cache[index].bytes;
    if (index >= CACHE_ENTRIES || total > CACHE_BYTES) {
      cache.splice(index);
      break;
    }
  }
}

/** For tests: forget every cached page. */
export function clearPageAssetCache(): void {
  cache.length = 0;
  operations.clear();
}

/** For tests: the cached keys, most recent first. */
export function cachedPageCount(): number {
  return cache.length;
}

// ── Passes at once ───────────────────────────────────────────────────────

let running = 0;
const queued: Array<() => void> = [];

/**
 * Runs `work` once fewer than MAX_PASSES passes are running, so many cold pages don't all read and
 * parse at once. With MAX_WAITING already waiting it doesn't wait (undefined): each waiter holds its page.
 */
async function inTurn<T>(work: () => Promise<T>, deadline: number): Promise<T | undefined> {
  if (running >= MAX_PASSES) {
    if (queued.length >= MAX_WAITING) return undefined;
    // A turn that doesn't come before the deadline is given up: the page goes as written.
    let wake: () => void = () => undefined;
    const turn = new Promise<void>((resolve) => { wake = resolve; });
    queued.push(wake);
    const came = await withTimeout(turn.then(() => true), Math.max(0, deadline - Date.now()), false);
    if (!came) {
      const index = queued.indexOf(wake);
      if (index >= 0) queued.splice(index, 1);
      // Woken just as it timed out: pass the turn on.
      else queued.shift()?.();
      return undefined;
    }
  }
  running++;
  try {
    return await work();
  } finally {
    running--;
    queued.shift()?.();
  }
}

// ── Entry point ──────────────────────────────────────────────────────────

/**
 * The page with its images, stylesheets and fonts inline, held to the budget. A page whose own
 * text is over the budget comes back unchanged (its reader says it is too large).
 */
export async function inlinePageAssets(html: string, pagePath: string, options: InlineOptions = {}): Promise<InlineResult> {
  const root = await pageRoot(pagePath, options.scopes);
  const budget = options.budget ?? NOTIFY_PAGE_LIMIT_BYTES;
  const deadline = Date.now() + (options.timeBudgetMs ?? SERVE_BUDGET_MS);
  if (options.noCache) return (await inTurn(() => inlineUncached(html, pagePath, root, budget, options, deadline), deadline))?.result ?? busy(html);
  const key = `${path.resolve(pagePath)}\0${root}\0${budget}\0${createHash('sha1').update(html).digest('hex')}`;
  const current = operations.get(key);
  if (current) return current;
  const operation = (async () => {
    const entry = cache.find(candidate => candidate.key === key);
    if (entry && await fresh(entry, root)) {
      remember(key, entry.probes, entry.result);
      return entry.result;
    }
    const built = await inTurn(() => inlineUncached(html, pagePath, root, budget, options, deadline), deadline);
    if (!built) return busy(html);
    // A read refused after its file was found may pass: such a result is served once, never kept.
    if (built.transient) {
      const stale = cache.findIndex(candidate => candidate.key === key);
      if (stale >= 0) cache.splice(stale, 1);
    } else remember(key, built.probes, built.result);
    return built.result;
  })().finally(() => operations.delete(key));
  operations.set(key, operation);
  return operation;
}

interface Built { result: InlineResult; probes: Probe[]; transient: boolean }

/** The page as written, when the queue of passes is full: never cached, so the next view tries again. */
function busy(html: string): InlineResult {
  return { html, omitted: [], omittedMore: 0, downscaled: [], placeholders: [], remote: [], remoteMore: 0, fellBack: false, busy: true };
}

async function inlineUncached(html: string, pagePath: string, root: string, budget: number, options: InlineOptions, deadline: number): Promise<Built> {
  const pass: Pass = {
    root, assets: new Map(), sheets: [], probes: new Map(), omitted: [], omittedKeys: new Set(), omittedMore: 0,
    remote: new Set(), remoteMore: 0, cssRead: 0, cssTokens: 0, references: 0, transient: false, deadline, hooks: options.hooks,
  };
  const finish = (out: string, downscaled: string[] = [], placeholders: Placeholder[] = [], fellBack = false): Built => ({
    result: { html: out, omitted: pass.omitted, omittedMore: pass.omittedMore, downscaled, placeholders, remote: [...pass.remote], remoteMore: pass.remoteMore, fellBack },
    probes: [...pass.probes.values()],
    transient: pass.transient,
  });
  if (Buffer.byteLength(html) > budget) return finish(html);
  const doc = await pageParts(html, pagePath, pass);
  if (pass.assets.size === 0 && pass.sheets.length === 0) return finish(html);
  await fitBudget(doc, pass, budget, options);
  const machine = options.machine ?? os.hostname().replace(/\.(local|lan|home|internal)$/i, '');
  let out = render(doc, machine);
  // Measured sizes are exact unless a file changed under the pass: take the largest out until it fits.
  while (Buffer.byteLength(out) > budget) {
    const largest = [...pass.assets.values()].filter(asset => !asset.placeholder && !asset.dropped).sort((a, b) => b.size - a.size)[0];
    // Not even the placeholders fit: the page goes as written, and says so.
    if (!largest) return finish(html, [], [], true);
    placehold(largest, 'page-budget');
    out = render(doc, machine);
  }
  const assets = [...pass.assets.values()];
  for (const asset of assets) if (asset.dropped) omit(pass, asset.ref, asset.dropped);
  return finish(
    out,
    assets.filter(asset => asset.downscaled && !asset.placeholder && !asset.dropped).map(asset => asset.ref),
    assets.filter(asset => asset.placeholder).map(asset => ({ ref: asset.ref, reason: asset.placeholder ?? 'page-budget', bytes: asset.size })),
  );
}

function omit(pass: Pass, ref: string, reason: OmissionReason): void {
  const key = `${reason}\0${ref}`;
  if (pass.omittedKeys.has(key)) return;
  // A cap is always named (there are only a few): the list's limit counts the rest.
  if (pass.omitted.length >= MAX_OMISSIONS && reason !== 'cap') {
    pass.omittedMore++;
    return;
  }
  pass.omittedKeys.add(key);
  pass.omitted.push({ ref, reason });
}

function remote(pass: Pass, ref: string): void {
  if (pass.remote.has(ref)) return;
  if (pass.remote.size >= MAX_REMOTE) pass.remoteMore++;
  else pass.remote.add(ref);
}

/** Appends each part (never spread into a call: a long list would pass the engine's argument limit). */
function append(target: Part[], parts: readonly Part[]): void {
  for (const part of parts) target.push(part);
}

// ── References ───────────────────────────────────────────────────────────

type Resolved = { kind: 'file'; logical: string; suffix: string } | { kind: 'leave' };

/** Leading and trailing C0 controls and spaces stripped, as the URL parser strips them. */
function trimControls(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) <= 0x20) start++;
  while (end > start && value.charCodeAt(end - 1) <= 0x20) end--;
  return value.slice(start, end);
}

/** A reference read as a browser reads it against `base`: a file to load, or one to leave as written. */
function resolveRef(rawRef: string, base: string, pass: Pass): Resolved {
  // Leading and trailing ASCII whitespace and controls are stripped, as the URL parser does.
  const ref = trimControls(rawRef);
  if (!ref || ref.startsWith('#')) return { kind: 'leave' };
  // Past the cap, the rest of the page's references stay as written.
  if (++pass.references > MAX_REFERENCES) {
    omit(pass, `references past the first ${MAX_REFERENCES}`, 'cap');
    return { kind: 'leave' };
  }
  const driveLetter = /^[A-Za-z]:[\\/]/.test(ref);
  if (driveLetter && process.platform !== 'win32') {
    // A browser outside Windows reads "C:" as a URL scheme: the file never loaded there either.
    omit(pass, ref, 'drive-path');
    return { kind: 'leave' };
  }
  let url: URL;
  try {
    // On Windows, Chromium reads a drive path against a file: page as that file.
    url = driveLetter ? new URL(`file:///${ref.replace(/\\/g, '/')}`) : new URL(ref, base);
  } catch {
    omit(pass, ref, 'unparsed');
    return { kind: 'leave' };
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    remote(pass, ref);
    return { kind: 'leave' };
  }
  if (url.protocol !== 'file:') return { kind: 'leave' };
  if (url.host && url.host !== 'localhost') {
    // //host/x is protocol-relative (remote where the page is served); \\server\share a network path.
    if (ref.startsWith('//')) remote(pass, ref);
    else omit(pass, ref, 'network-path');
    return { kind: 'leave' };
  }
  // The fragment is kept (an SVG view, a media time); the query means nothing to a file.
  const suffix = url.hash;
  url.hash = '';
  url.search = '';
  try {
    return { kind: 'file', logical: fileURLToPath(url), suffix };
  } catch {
    omit(pass, ref, 'unparsed');
    return { kind: 'leave' };
  }
}

/** The type the name the page used says (as the browser would serve it), else its real file's name. */
function typeOf(logical: string, canonical: string): string | undefined {
  return TYPES.get(path.extname(logical).toLowerCase()) ?? TYPES.get(path.extname(canonical).toLowerCase());
}

/** What a path names, probed once per pass; undefined past MAX_PROBES distinct paths. */
async function probed(logical: string, pass: Pass): Promise<Probe | undefined> {
  const known = pass.probes.get(logical);
  if (known) return known;
  if (pass.probes.size >= MAX_PROBES) return undefined;
  const found = await probe(logical, pass.root);
  pass.probes.set(logical, found);
  return found;
}

/** The asset a reference loads, or undefined when it stays as written (and why, in omitted). */
async function assetFor(resolved: { logical: string }, ref: string, pass: Pass): Promise<Asset | undefined> {
  const found = await probed(resolved.logical, pass);
  if (!found) {
    omit(pass, `files past the first ${MAX_PROBES} looked at`, 'cap');
    return undefined;
  }
  if (found.state !== 'file' || !found.canonical) {
    omit(pass, ref, found.state === 'file' ? 'missing' : found.state);
    return undefined;
  }
  const type = typeOf(resolved.logical, found.canonical);
  if (!type || type === 'text/css') {
    omit(pass, ref, 'unknown-type');
    return undefined;
  }
  const existing = pass.assets.get(`${found.canonical}\0${type}`);
  if (existing) return existing;
  if (pass.assets.size >= MAX_ASSETS) {
    omit(pass, ref, 'cap');
    return undefined;
  }
  const size = found.size ?? 0;
  if (size > (SCALABLE.has(type) ? IMAGE_READ_LIMIT_BYTES : ASSET_LIMIT_BYTES)) {
    omit(pass, ref, 'too-large');
    return undefined;
  }
  const asset: Asset = { canonical: found.canonical, probe: found, ref, type, size, mustShrink: size > ASSET_LIMIT_BYTES };
  pass.assets.set(`${found.canonical}\0${type}`, asset);
  return asset;
}

/** A fragment as it follows a data: URI inside a double-quoted attribute. */
function attributeSuffix(suffix: string): string {
  return attributeText(suffix);
}

/** A fragment as it follows a data: URI in an unquoted CSS url(): what would end or break it is escaped. */
function cssSuffix(suffix: string): string {
  return suffix.replace(/[\s"'()\\&<>]/g, char => `\\${char.charCodeAt(0).toString(16)} `);
}

// ── HTML ─────────────────────────────────────────────────────────────────

/** Tags whose references never load as page assets here (scripts never run; frames and links aren't assets). */
const SKIP_TAGS = new Set(['script', 'iframe', 'frame', 'embed', 'object', 'a', 'area', 'form', 'use']);

async function pageParts(html: string, pagePath: string, pass: Pass): Promise<Part[]> {
  const { parts, truncated } = htmlParts(html, MAX_HTML_TAGS);
  if (truncated) omit(pass, `tags past the first ${MAX_HTML_TAGS}`, 'cap');
  let base = pathToFileURL(path.resolve(pagePath)).href;
  // A <base href> changes what every relative reference means; a remote base makes them all remote.
  const baseTag = parts.find(part => part.kind === 'tag' && part.name === 'base' && part.attributes.some(attribute => attribute.name === 'href'));
  const baseHref = baseTag?.attributes.find(attribute => attribute.name === 'href')?.value;
  if (baseHref !== undefined && baseHref.trim()) {
    try {
      base = new URL(baseHref.trim(), base).href;
    } catch {
      // An unusable base is ignored, as the parser ignores it.
    }
  }
  const doc: Part[] = [];
  let cursor = 0;
  for (const part of parts) {
    if (part.kind === 'style') {
      doc.push(text(html.slice(cursor, part.bodyStart)));
      append(doc, await cssParts(html.slice(part.bodyStart, part.bodyEnd), base, [], 0, pass, 'style', 'a <style> element'));
      cursor = part.bodyEnd;
      continue;
    }
    if (SKIP_TAGS.has(part.name)) continue;
    const rewritten = await tagParts(html, part, base, pass);
    if (!rewritten) continue;
    doc.push(text(html.slice(cursor, part.start)));
    append(doc, rewritten);
    cursor = part.end;
  }
  doc.push(text(html.slice(cursor)));
  return doc;
}

const ASSET_ATTRIBUTES = new Set(['src', 'poster', 'xlink:href']);

/** A start tag's parts with its references replaced, or undefined to keep it as written. */
async function tagParts(html: string, tag: { name: string; start: number; end: number; attributes: HtmlAttribute[] }, base: string, pass: Pass): Promise<Part[] | undefined> {
  const attribute = (name: string) => tag.attributes.find(entry => entry.name === name);
  if (tag.name === 'link') {
    const rel = (attribute('rel')?.value ?? '').toLowerCase().split(/[\t\n\f\r ]+/);
    const href = attribute('href');
    if (!href) return undefined;
    if (href.value === undefined) {
      omit(pass, html.slice(href.start, href.end).trim(), 'unparsed');
      return undefined;
    }
    if (rel.includes('stylesheet') && !rel.includes('alternate')) {
      const media = attribute('media');
      if (media && media.value === undefined) {
        omit(pass, href.value, 'unparsed');
        return undefined;
      }
      const sheet = await sheetFor(href.value, base, [], 0, pass);
      if (!sheet) return undefined;
      // A stylesheet becomes a <style>: the Explainer's policy allows inline styles only.
      const open = `<style${media?.value ? ` media="${attributeText(media.value)}"` : ''}>`;
      return [{ sheet, open, close: '</style>', fallback: html.slice(tag.start, tag.end) }];
    }
    if (!rel.includes('icon') && !rel.includes('apple-touch-icon')) return undefined;
  }
  const replaced: Array<{ start: number; end: number; parts: Part[] }> = [];
  for (const entry of tag.attributes) {
    const isAsset = ASSET_ATTRIBUTES.has(entry.name) || (entry.name === 'href' && (tag.name === 'link' || tag.name === 'image' || tag.name === 'feimage'));
    if (!isAsset && entry.name !== 'srcset' && entry.name !== 'style') continue;
    if (entry.value === undefined) {
      omit(pass, html.slice(entry.start, entry.end).trim(), 'unparsed');
      continue;
    }
    let value: Part[] | undefined;
    if (isAsset) {
      const part = await assetPart(entry.value, base, pass, false);
      if (part) value = [tag.name === 'img' && entry.name === 'src' ? { ...part, original: entry.value } : part];
    } else if (entry.name === 'srcset') {
      // Parsed only as far as the page's reference budget reaches (#1905 review F-2): a huge list
      // is never built in memory, and what's past the cap stays as written.
      const candidates = srcsetCandidates(entry.value, Math.max(0, MAX_REFERENCES - pass.references) + 1);
      const parts: Part[] = [];
      let changed = false;
      for (const [index, candidate] of candidates.entries()) {
        if (index > 0) parts.push(text(', '));
        // A candidate a browser drops (bad descriptors) is never read.
        const part = validSrcsetDescriptors(candidate.descriptors) ? await assetPart(candidate.url, base, pass, false) : undefined;
        if (part) changed = true;
        parts.push(part ?? text(attributeText(candidate.url)));
        if (candidate.descriptors) parts.push(text(` ${attributeText(candidate.descriptors)}`));
      }
      if (candidates.restAt !== undefined) {
        omit(pass, `references past the first ${MAX_REFERENCES}`, 'cap');
        parts.push(text(`, ${attributeText(entry.value.slice(candidates.restAt))}`));
      }
      if (changed) value = parts;
    } else {
      const css = await cssParts(entry.value, base, [], MAX_IMPORT_DEPTH, pass, 'attribute', `a style attribute on <${tag.name}>`);
      if (css.some(part => !('text' in part))) value = css;
    }
    if (!value) continue;
    const parts: Part[] = [text(` ${entry.name}="`)];
    append(parts, value);
    parts.push(text('"'));
    replaced.push({ start: entry.start, end: entry.end, parts });
  }
  if (!replaced.length) return undefined;
  const out: Part[] = [];
  let cursor = tag.start;
  for (const entry of replaced) {
    out.push(text(html.slice(cursor, entry.start)));
    append(out, entry.parts);
    cursor = entry.end;
  }
  out.push(text(html.slice(cursor, tag.end)));
  return out;
}

async function assetPart(ref: string, base: string, pass: Pass, css: boolean): Promise<AssetPart | undefined> {
  const resolved = resolveRef(ref, base, pass);
  if (resolved.kind !== 'file') return undefined;
  const asset = await assetFor(resolved, ref, pass);
  if (!asset) return undefined;
  return { asset, suffix: css ? cssSuffix(resolved.suffix) : attributeSuffix(resolved.suffix), css };
}

// ── CSS ──────────────────────────────────────────────────────────────────

/** Text emitted into a <style> element: a closing tag in it (in a string or a comment) can't end the element. */
function styleText(text: string): string {
  return text.replace(/<\/(style)/gi, '<\\/$1');
}

/**
 * A stylesheet's text as parts: its url()s as assets and its @imports as the imported sheets,
 * wrapped in their conditions. `chain` holds the real paths of the sheets importing this one.
 */
async function cssParts(source: string, base: string, chain: string[], depth: number, pass: Pass, where: 'style' | 'attribute', name: string): Promise<Part[]> {
  const literal = (slice: string): TextPart => text(where === 'style' ? styleText(slice) : attributeText(slice));
  const parts: Part[] = [];
  let cursor = 0;
  const scan = cssReferences(source, MAX_CSS_TOKENS - pass.cssTokens);
  pass.cssTokens += scan.tokens;
  if (scan.truncated) omit(pass, `${name}: CSS past the first ${MAX_CSS_TOKENS} tokens`, 'cap');
  for (const reference of scan.references) {
    let part: Part | undefined;
    if (reference.kind === 'url') {
      part = await assetPart(reference.value, base, pass, true);
    } else if (where === 'style') {
      if (depth >= MAX_IMPORT_DEPTH) {
        omit(pass, reference.value, 'depth');
      } else {
        const sheet = await sheetFor(reference.value, base, chain, depth + 1, pass);
        if (sheet) {
          const [open, close] = conditionWrap(reference.conditions);
          part = { sheet, open: styleText(open), close, fallback: literal(source.slice(reference.start, reference.end)).text };
        }
      }
    }
    if (!part) continue;
    parts.push(literal(source.slice(cursor, reference.start)), part);
    cursor = reference.end;
  }
  parts.push(literal(source.slice(cursor)));
  return parts;
}

/** A linked or imported stylesheet, read and parsed, or undefined when it stays as written. */
async function sheetFor(ref: string, base: string, chain: string[], depth: number, pass: Pass): Promise<Sheet | undefined> {
  const resolved = resolveRef(ref, base, pass);
  if (resolved.kind !== 'file') return undefined;
  const found = await probed(resolved.logical, pass);
  if (!found) {
    omit(pass, `files past the first ${MAX_PROBES} looked at`, 'cap');
    return undefined;
  }
  if (found.state !== 'file' || !found.canonical) {
    omit(pass, ref, found.state === 'file' ? 'missing' : found.state);
    return undefined;
  }
  // Only a stylesheet is read as one (#1905 review F-1): a reference that lands on any other file
  // (a config file, a key) is never read into the page.
  if (path.extname(found.canonical).toLowerCase() !== '.css') {
    omit(pass, ref, 'unknown-type');
    return undefined;
  }
  if (chain.includes(found.canonical)) {
    omit(pass, ref, 'cycle');
    return undefined;
  }
  if (pass.sheets.length >= MAX_SHEETS) {
    omit(pass, ref, 'cap');
    return undefined;
  }
  const cap = Math.min(SHEET_LIMIT_BYTES, CSS_READ_LIMIT_BYTES - pass.cssRead);
  if ((found.size ?? 0) > cap) {
    omit(pass, ref, 'too-large');
    return undefined;
  }
  const read = await readInside(found, pass.root, cap, pass.hooks);
  if ('refused' in read) {
    pass.transient = true;
    omit(pass, ref, read.refused);
    return undefined;
  }
  pass.cssRead += read.bytes.length;
  const sheet: Sheet = { ref, parts: [] };
  pass.sheets.push(sheet);
  // Its own references resolve from the URL it was loaded by (through any link), not its real path.
  sheet.parts = await cssParts(read.bytes.toString('utf8').replace(/^\uFEFF/, ''), pathToFileURL(resolved.logical).href, [...chain, found.canonical], depth, pass, 'style', ref);
  return sheet;
}

// ── Fitting the budget ───────────────────────────────────────────────────

function encodedLength(bytes: number, type: string): number {
  return `data:${type};base64,`.length + Math.ceil(bytes / 3) * 4;
}

function assetCost(asset: Asset): number {
  if (asset.dropped) return 'data:,'.length;
  if (asset.placeholder) return PLACEHOLDER_BYTES;
  return encodedLength(asset.size, asset.type);
}

/** The bytes the parts emit, each stylesheet once per place it appears (memoized per sheet). */
function measure(parts: Part[], memo: Map<Sheet, number>): number {
  let size = 0;
  for (const part of parts) {
    if ('text' in part) size += Buffer.byteLength(part.text);
    else if ('asset' in part) size += assetCost(part.asset) + Buffer.byteLength(part.suffix) + (part.css ? 5 : 0) + Buffer.byteLength(originalMark(part));
    else if (part.sheet.omitted) size += Buffer.byteLength(part.fallback);
    else {
      let inner = memo.get(part.sheet);
      if (inner === undefined) {
        inner = measure(part.sheet.parts, memo);
        memo.set(part.sheet, inner);
      }
      size += Buffer.byteLength(part.open) + inner + Buffer.byteLength(part.close);
    }
  }
  return size;
}

/** How many times each asset and stylesheet is emitted, counting every place a stylesheet appears. */
function tally(parts: Part[], memo: Map<Sheet, Map<Asset | Sheet, number>>): Map<Asset | Sheet, number> {
  const counts = new Map<Asset | Sheet, number>();
  const add = (key: Asset | Sheet, count: number) => counts.set(key, (counts.get(key) ?? 0) + count);
  for (const part of parts) {
    if ('text' in part) continue;
    if ('asset' in part) add(part.asset, 1);
    else if (!part.sheet.omitted) {
      add(part.sheet, 1);
      let inner = memo.get(part.sheet);
      if (!inner) {
        inner = tally(part.sheet.parts, memo);
        memo.set(part.sheet, inner);
      }
      for (const [key, count] of inner) add(key, count);
    }
  }
  return counts;
}

/** An image becomes a labelled placeholder; a font or media file is left out, and why becomes an omission. */
function placehold(asset: Asset, reason: PlaceholderReason): void {
  if (asset.type.startsWith('image/')) asset.placeholder = reason;
  else asset.dropped = reason === 'changed' ? 'changed' : reason === 'page-budget' ? 'page-budget' : 'too-large';
  asset.bytes = undefined;
}

async function fitBudget(doc: Part[], pass: Pass, budget: number, options: InlineOptions): Promise<void> {
  const size = () => measure(doc, new Map());
  const assets = [...pass.assets.values()];
  // 1. Stylesheets alone (every asset as a placeholder) must fit: leave out the one that adds most, until they do.
  const saved = assets.map(asset => [asset.placeholder, asset.dropped] as const);
  for (const asset of assets) asset.placeholder = 'page-budget';
  for (let size0 = size(); size0 > budget;) {
    const counts = tally(doc, new Map());
    const memo = new Map<Sheet, number>();
    const heaviest = pass.sheets.filter(sheet => !sheet.omitted && counts.has(sheet))
      .map(sheet => ({ sheet, cost: (counts.get(sheet) ?? 0) * measure(sheet.parts, memo) }))
      .sort((a, b) => b.cost - a.cost)[0];
    if (!heaviest) break;
    heaviest.sheet.omitted = true;
    omit(pass, heaviest.sheet.ref, 'stylesheet-over-budget');
    size0 = size();
  }
  assets.forEach((asset, index) => { [asset.placeholder, asset.dropped] = saved[index]; });

  const counts = tally(doc, new Map());
  const used = assets.filter(asset => (counts.get(asset) ?? 0) > 0);
  const weight = (asset: Asset) => (counts.get(asset) ?? 0) * encodedLength(asset.size, asset.type);
  const resize = options.resize ?? nativeImageResizer();
  let downscaleRead = 0;
  let pixels = 0;
  const outOfTime = (): PlaceholderReason => {
    pass.transient = true;
    return 'time';
  };
  const shrink = async (asset: Asset): Promise<PlaceholderReason | undefined> => {
    if (!SCALABLE.has(asset.type)) return 'file-limit';
    if (Date.now() >= pass.deadline) return outOfTime();
    if (downscaleRead + asset.size > DOWNSCALE_READ_LIMIT_BYTES) return 'page-budget';
    const read = await readInside(asset.probe, pass.root, Math.min(IMAGE_READ_LIMIT_BYTES, asset.size), pass.hooks);
    if ('refused' in read) {
      pass.transient = true;
      return 'changed';
    }
    downscaleRead += read.bytes.length;
    const dimensions = imageSize(read.bytes);
    if (!dimensions || dimensions.width <= DOWNSCALE_WIDTH) {
      if (asset.mustShrink) return 'file-limit';
      // Not one to shrink: keep what was read, it is sent as it is.
      if (read.bytes.length === asset.size) asset.bytes = read.bytes;
      return undefined;
    }
    const decoded = dimensions.width * dimensions.height;
    if (decoded > PIXEL_LIMIT || pixels + decoded > PIXEL_TOTAL_LIMIT) return 'pixel-limit';
    pixels += decoded;
    // A downscale still running at the deadline doesn't hold the request (or its turn): the image
    // goes as a placeholder saying so, and the next view (not served from the cache) tries again.
    const resized = await withTimeout(resize(read.bytes, asset.type, DOWNSCALE_WIDTH).catch(() => null).then(value => ({ value })), Math.max(0, pass.deadline - Date.now()), undefined);
    if (!resized) return outOfTime();
    const smaller = resized.value;
    if (!smaller || smaller.bytes.length >= read.bytes.length || smaller.bytes.length > ASSET_LIMIT_BYTES) return asset.mustShrink ? 'file-limit' : undefined;
    Object.assign(asset, { bytes: smaller.bytes, type: smaller.type, size: smaller.bytes.length, downscaled: true });
    return undefined;
  };
  // 2. An image too large to send as it is must be downscaled first.
  for (const asset of used.filter(item => item.mustShrink)) {
    const failed = await shrink(asset);
    if (failed || !asset.downscaled) placehold(asset, failed ?? 'file-limit');
  }
  // 3. Over the budget: downscale the heaviest images wider than DOWNSCALE_WIDTH, then placeholders.
  if (size() > budget) {
    for (const asset of used.filter(item => item.type.startsWith('image/') && !item.placeholder && !item.downscaled).sort((a, b) => weight(b) - weight(a))) {
      if (size() <= budget) break;
      const failed = await shrink(asset);
      if (failed && failed !== 'page-budget') placehold(asset, failed);
      // Yield between images: other work on this machine goes on.
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  for (const asset of used.filter(item => item.type.startsWith('image/') && !item.placeholder).sort((a, b) => weight(b) - weight(a))) {
    if (size() <= budget) break;
    placehold(asset, 'page-budget');
  }
  for (const asset of used.filter(item => !item.placeholder && !item.dropped).sort((a, b) => weight(b) - weight(a))) {
    if (size() <= budget) break;
    placehold(asset, 'page-budget');
  }
  // 4. Read what is sent as it is, each read checked again; a file that changed shows as a placeholder.
  for (const asset of used) {
    if (asset.placeholder || asset.dropped || asset.bytes) continue;
    const read = await readInside(asset.probe, pass.root, asset.size, pass.hooks);
    if ('refused' in read) {
      pass.transient = true;
      placehold(asset, 'changed');
    } else asset.bytes = read.bytes;
  }
}

// ── Output ───────────────────────────────────────────────────────────────

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char] ?? char);
}

const PLACEHOLDER_LINES = {
  'page-budget': `didn't fit the ${NOTIFY_PAGE_LIMIT_BYTES / (1024 * 1024)} MiB page`,
  'file-limit': `is over ${ASSET_LIMIT_BYTES / (1024 * 1024)} MiB and couldn't be made smaller`,
  'pixel-limit': 'has too many pixels to make smaller here',
  'changed': 'changed while Pane read it',
  'time': "wasn't ready in time; reopen the page in a moment",
} satisfies Record<PlaceholderReason, string>;

/** A bordered image naming the file, why, and where to open it. */
function placeholderUri(asset: Asset, machine: string): string {
  const name = escapeXml(asset.ref.length > 60 ? `…${asset.ref.slice(-59)}` : asset.ref);
  const why = escapeXml(`${PLACEHOLDER_LINES[asset.placeholder ?? 'page-budget']}; open it on ${machine}`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="120" viewBox="0 0 640 120"><rect x="1" y="1" width="638" height="118" rx="8" fill="#f6f8fa" stroke="#8c959f" stroke-dasharray="6 4"/><text x="20" y="52" font-family="system-ui,sans-serif" font-size="16" fill="#1f2328">${name} (${(asset.size / (1024 * 1024)).toFixed(1)} MB)</text><text x="20" y="80" font-family="system-ui,sans-serif" font-size="14" fill="#59636e">${why}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function uriOf(asset: Asset, machine: string): string {
  if (asset.dropped) return 'data:,';
  if (asset.placeholder) return placeholderUri(asset, machine);
  asset.uri ??= `data:${asset.type};base64,${(asset.bytes ?? Buffer.alloc(0)).toString('base64')}`;
  return asset.uri;
}

/**
 * After a shrunk `<img src>`'s value: closes it and names the file the page used, so a screen can ask
 * this machine for the original (PAGE_IMAGE_CHANNEL). Only an image sent shrunk, never a placeholder.
 */
function originalMark(part: AssetPart): string {
  const { asset, original } = part;
  if (original === undefined || !asset.downscaled || asset.placeholder || asset.dropped) return '';
  return `" ${ORIGINAL_IMAGE_ATTRIBUTE}="${attributeText(original)}`;
}

function render(doc: Part[], machine: string): string {
  const memo = new Map<Sheet, string>();
  const emit = (parts: Part[]): string => {
    let out = '';
    for (const part of parts) {
      if ('text' in part) out += part.text;
      else if ('asset' in part) out += part.css ? `url(${uriOf(part.asset, machine)}${part.suffix})` : `${uriOf(part.asset, machine)}${part.suffix}${originalMark(part)}`;
      else if (part.sheet.omitted) out += part.fallback;
      else {
        let inner = memo.get(part.sheet);
        if (inner === undefined) {
          inner = emit(part.sheet.parts);
          memo.set(part.sheet, inner);
        }
        out += part.open + inner + part.close;
      }
    }
    return out;
  };
  return emit(doc);
}
