import { createHash, randomBytes } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { NOTIFY_PAGE_LIMIT_BYTES } from '../../../shared/types/notify';
import { getAppDirectory } from '../utils/appDirectory';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';

/**
 * A card's linked page and Summary page are read on the machine that holds the approval and sent
 * to the viewing screen as HTML text, which another machine, the web app and the phone show in a
 * srcdoc frame (the Summary under NOTIFY_SUMMARY_CSP, which loads data: images only). Files beside
 * the page don't travel, so the holding machine puts the page's images, stylesheets and fonts
 * inline as data: URIs when it serves the page. Nothing is stored: it runs on each read, cached by
 * the page's text and the mtimes of the files it read.
 */

/** Files a page may load: its folder, or the Pane worktree or Session folder it sits in. */
export const MAX_ASSETS = 200;
const MAX_IMPORT_DEPTH = 3;
/** The largest asset read as it is; an image up to IMAGE_READ_LIMIT is read to be downscaled. */
const ASSET_LIMIT_BYTES = 8 * 1024 * 1024;
const IMAGE_READ_LIMIT_BYTES = 32 * 1024 * 1024;
const DOWNSCALE_WIDTH = 1600;
const CACHE_ENTRIES = 4;
const CACHE_BYTES = 64 * 1024 * 1024;

const TYPES = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'],
  ['.webp', 'image/webp'], ['.svg', 'image/svg+xml'], ['.ico', 'image/x-icon'], ['.avif', 'image/avif'],
  ['.bmp', 'image/bmp'], ['.css', 'text/css'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'], ['.otf', 'font/otf'], ['.mp4', 'video/mp4'], ['.webm', 'video/webm'],
  ['.mp3', 'audio/mpeg'], ['.wav', 'audio/wav'], ['.ogg', 'audio/ogg'],
]);
/** Images a downscale can decode. */
const SCALABLE = new Set(['image/png', 'image/jpeg']);

/** Why a reference was left as it was. */
type SkipReason = 'outside' | 'missing' | 'too-large' | 'unknown-type' | 'cap' | 'remote';

interface SkippedAsset {
  /** The reference as the page wrote it. */
  ref: string;
  reason: SkipReason;
}

/** Downscales an image wider than `width`: the smaller encoding, or null when it can't decode it. */
export type ImageResizer = (bytes: Buffer, type: string, width: number) => { bytes: Buffer; type: string } | null;

export interface InlineOptions {
  /** The folder whose files the page may load. Default: pageRoot(pagePath). */
  root?: string;
  /** The page's whole size limit. Default: NOTIFY_PAGE_LIMIT_BYTES. */
  budget?: number;
  /** This machine's name, for placeholders. */
  machine?: string;
  /** Default: Electron's nativeImage, when this process has it. */
  resize?: ImageResizer;
  /** Skip the cache (tests, and post-time checks that read nothing twice). */
  noCache?: boolean;
}

export interface InlineResult {
  html: string;
  /** References left as written, and why. */
  skipped: SkippedAsset[];
  /** Files sent smaller than they are. */
  downscaled: string[];
  /** Files that didn't fit the page and show as a labelled placeholder. */
  placeholders: string[];
  /** Remote http(s) references: left alone, and blocked in a Summary. */
  remote: string[];
}

interface Asset {
  file: string;
  /** The reference as first written, for messages. */
  ref: string;
  type: string;
  bytes: Buffer;
  /** Set for a stylesheet: its text with its own references as tokens. */
  css?: string;
  /** How many times the page uses it. */
  uses: number;
  downscaled?: boolean;
  placeholder?: boolean;
}

interface Dependency { file: string; mtimeMs: number; size: number }

interface CacheEntry { key: string; deps: Dependency[]; result: InlineResult; bytes: number }
const cache: CacheEntry[] = [];

/** The folder a page's files may come from: the Pane worktree or Session folder it is in, else its own folder. */
export function pageRoot(pagePath: string): string {
  const folder = realOr(path.dirname(path.resolve(pagePath)));
  const home = realOr(os.homedir());
  const sessions = realOr(path.join(getAppDirectory(), 'sessions'));
  for (let dir = folder; ; dir = path.dirname(dir)) {
    if (dir === home || dir === path.parse(dir).root) break;
    // A Session's folder: <PANE_DIR>/sessions/<id>.
    if (path.dirname(dir) === sessions) return dir;
    // A worktree or checkout: it holds .git (a folder, or a worktree's file).
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
  }
  return folder;
}

function realOr(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return target;
  }
}

/** A missing file's path through its nearest existing folder's real path. */
function realParent(file: string): string {
  const resolved = path.resolve(file);
  for (let dir = path.dirname(resolved); ; dir = path.dirname(dir)) {
    try {
      return path.join(fs.realpathSync(dir), path.relative(dir, resolved));
    } catch {
      if (dir === path.dirname(dir)) return resolved;
    }
  }
}

/** True when `target` is `root` or inside it. */
function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

const REMOTE = /^(?:https?:)?\/\//i;
const LEAVE = /^(?:data:|#|about:|blob:|javascript:|mailto:|tel:)/i;

/**
 * The page with its images, stylesheets and fonts inline, held to the budget: images inline as
 * they are; then images wider than DOWNSCALE_WIDTH downscaled, largest first; then the largest
 * that still don't fit shown as a labelled placeholder. A page whose own text is over the budget
 * comes back unchanged (its reader says it is too large). `<script src>` is never inlined.
 */
export function inlinePageAssets(html: string, pagePath: string, options: InlineOptions = {}): InlineResult {
  const root = realOr(options.root ?? pageRoot(pagePath));
  const budget = options.budget ?? NOTIFY_PAGE_LIMIT_BYTES;
  const key = `${path.resolve(pagePath)}\0${root}\0${budget}\0${createHash('sha1').update(html).digest('hex')}`;
  if (!options.noCache) {
    const hit = cachedResult(key);
    if (hit) return hit;
  }
  const result = inlineUncached(html, pagePath, root, budget, options);
  if (!options.noCache) remember(key, result.deps, result.result);
  return result.result;
}

function cachedResult(key: string): InlineResult | undefined {
  const index = cache.findIndex(entry => entry.key === key);
  if (index < 0) return undefined;
  const [entry] = cache.splice(index, 1);
  const fresh = entry.deps.every(dep => {
    try {
      const stat = fs.statSync(dep.file);
      return stat.mtimeMs === dep.mtimeMs && stat.size === dep.size;
    } catch {
      return dep.mtimeMs === -1;
    }
  });
  if (!fresh) return undefined;
  cache.unshift(entry);
  return entry.result;
}

function remember(key: string, deps: Dependency[], result: InlineResult): void {
  const bytes = result.html.length;
  if (bytes > CACHE_BYTES) return;
  cache.unshift({ key, deps, result, bytes });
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
}

// A comment, a script (left whole), a style element (its CSS rewritten), or a start tag (its attributes rewritten).
const HTML_PARTS = /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)|<([a-zA-Z][\w:-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/g;
const ATTRIBUTE = /(\s+)([^\s"'>/=]+)(?:(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const CSS_REF = /url\(\s*(?:"([^"]*)"|'([^']*)'|&quot;(.*?)&quot;|([^)"'\s]+))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi;
/** Tags whose src never loads as a page asset here: scripts never run in these views, frames aren't assets. */
const SKIP_TAGS = new Set(['script', 'iframe', 'frame', 'embed', 'object', 'a']);

function decodeEntities(value: string): string {
  // One pass, so `&amp;quot;` reads as `&quot;`, never as `"`.
  return value.replace(/&(amp|quot|#39);/g, (_whole: string, name: string) => (name === 'amp' ? '&' : name === 'quot' ? '"' : "'"));
}

/** A pass's page and the files it read, which the cache checks. */
interface InlineOutcome { result: InlineResult; deps: Dependency[] }

interface Pass {
  root: string;
  assets: Map<string, Asset>;
  order: Asset[];
  skipped: SkippedAsset[];
  remote: string[];
  deps: Dependency[];
  token: string;
}

function inlineUncached(html: string, pagePath: string, root: string, budget: number, options: InlineOptions): InlineOutcome {
  const pass: Pass = { root, assets: new Map(), order: [], skipped: [], remote: [], deps: [], token: `\u0000pane-asset-${randomBytes(6).toString('hex')}-` };
  const unchanged = (): InlineOutcome => ({ result: { html, skipped: pass.skipped, downscaled: [], placeholders: [], remote: pass.remote }, deps: pass.deps });
  if (Buffer.byteLength(html) > budget) return unchanged();
  const pageUrl = pathToFileURL(path.resolve(pagePath)).href;
  const template = html.replace(HTML_PARTS, (whole: string, styleOpen?: string, styleBody?: string, styleClose?: string, tag?: string, attributes?: string, selfClose?: string) => {
    if (styleOpen !== undefined) return `${styleOpen}${rewriteCss(styleBody ?? '', pageUrl, pass, 0)}${styleClose}`;
    if (tag === undefined) return whole;
    return rewriteTag(tag.toLowerCase(), attributes ?? '', selfClose ?? '', pageUrl, pass) ?? whole;
  });
  if (!pass.order.length) return unchanged();
  fitBudget(template, pass, budget, options);
  const machine = options.machine ?? os.hostname().replace(/\.(local|lan|home|internal)$/i, '');
  let out = expand(template, pass, machine);
  // The estimate counts a stylesheet's own references once: if the page still came out over, take the largest out until it fits.
  while (Buffer.byteLength(out) > budget) {
    const largest = pass.order.filter(asset => asset.css === undefined && !asset.placeholder).sort((a, b) => b.bytes.length - a.bytes.length)[0];
    if (!largest) return unchanged();
    largest.placeholder = true;
    out = expand(template, pass, machine);
  }
  return {
    result: {
      html: out,
      skipped: pass.skipped,
      downscaled: pass.order.filter(asset => asset.downscaled && !asset.placeholder).map(asset => asset.file),
      placeholders: pass.order.filter(asset => asset.placeholder).map(asset => asset.file),
      remote: pass.remote,
    },
    deps: pass.deps,
  };
}

/** A start tag with its asset references as tokens, or undefined to keep it as written. */
function rewriteTag(tag: string, attributes: string, selfClose: string, baseUrl: string, pass: Pass): string | undefined {
  if (SKIP_TAGS.has(tag) || !attributes) return undefined;
  const values = new Map<string, string>();
  for (const match of attributes.matchAll(ATTRIBUTE)) values.set(match[2].toLowerCase(), match[4] ?? match[5] ?? match[6] ?? '');
  let stylesheet: Asset | undefined;
  if (tag === 'link') {
    const rel = (values.get('rel') ?? '').toLowerCase().split(/\s+/);
    const href = values.get('href');
    if (!href) return undefined;
    if (rel.includes('stylesheet')) {
      stylesheet = assetFor(decodeEntities(href), baseUrl, pass, 0);
      // A stylesheet becomes a <style>: the Summary's policy allows inline styles only.
      if (stylesheet?.css !== undefined) {
        const media = values.get('media');
        return `<style${media ? ` media="${media}"` : ''}>${pass.token}${pass.order.indexOf(stylesheet)}\u0000</style>`;
      }
      return undefined;
    }
    if (!rel.some(value => value === 'icon' || value === 'apple-touch-icon')) return undefined;
  }
  let changed = false;
  const rewritten = attributes.replace(ATTRIBUTE, (whole: string, space: string, name: string, equals?: string, double?: string, single?: string, bare?: string) => {
    const value = double ?? single ?? bare;
    if (value === undefined || equals === undefined) return whole;
    const lower = name.toLowerCase();
    let next: string | undefined;
    if (lower === 'src' || lower === 'poster' || (lower === 'href' && (tag === 'link' || tag === 'image' || tag === 'feimage')) || lower === 'xlink:href') {
      next = tokenFor(decodeEntities(value), baseUrl, pass);
    } else if (lower === 'srcset') {
      const candidates = srcsetCandidates(value);
      if (candidates.some(candidate => candidate.url.length > 0)) {
        const tokens = candidates.map(candidate => tokenFor(decodeEntities(candidate.url), baseUrl, pass));
        if (tokens.some(Boolean)) next = candidates.map((candidate, index) => [tokens[index] ?? candidate.url, candidate.descriptor].filter(Boolean).join(' ')).join(', ');
      }
    } else if (lower === 'style') {
      const css = rewriteCss(value, baseUrl, pass, MAX_IMPORT_DEPTH);
      if (css !== value) next = css;
    }
    if (next === undefined) return whole;
    changed = true;
    const quote = single !== undefined ? "'" : '"';
    return `${space}${name}${equals}${quote}${next}${quote}`;
  });
  return changed ? `<${tag}${rewritten}${selfClose ? ' /' : ''}>` : undefined;
}

/** A srcset's candidates: a URL runs to the next space (a data: URI's commas included), its descriptor to the next comma. */
function srcsetCandidates(value: string): Array<{ url: string; descriptor: string }> {
  const candidates: Array<{ url: string; descriptor: string }> = [];
  let index = 0;
  while (index < value.length) {
    while (index < value.length && /[\s,]/.test(value[index])) index++;
    const start = index;
    while (index < value.length && !/\s/.test(value[index])) index++;
    let url = value.slice(start, index);
    let descriptor = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      const end = value.indexOf(',', index);
      descriptor = value.slice(index, end < 0 ? value.length : end).trim();
      index = end < 0 ? value.length : end + 1;
    }
    if (url) candidates.push({ url, descriptor });
  }
  return candidates;
}

/** CSS with its url() and @import references as tokens; @import becomes the stylesheet's text, up to MAX_IMPORT_DEPTH deep. */
function rewriteCss(css: string, baseUrl: string, pass: Pass, depth: number): string {
  return css.replace(CSS_REF, (whole: string, ...groups: Array<string | undefined>) => {
    const isImport = /^@import/i.test(whole);
    const ref = groups.slice(0, 6).find(value => value !== undefined) ?? '';
    if (isImport) {
      if (depth >= MAX_IMPORT_DEPTH) return whole;
      const sheet = assetFor(ref, baseUrl, pass, depth + 1);
      // @import must lead its sheet; a url() import becomes the sheet's text in a nested block it can't sit in, so it's left.
      return sheet?.css !== undefined ? `${pass.token}${pass.order.indexOf(sheet)}\u0000` : whole;
    }
    const token = tokenFor(decodeEntities(ref), baseUrl, pass);
    return token ? `url(${token})` : whole;
  });
}

/** A token for the reference, or undefined to leave it as written. */
function tokenFor(ref: string, baseUrl: string, pass: Pass): string | undefined {
  const asset = assetFor(ref, baseUrl, pass, 0);
  if (!asset || asset.css !== undefined) return undefined;
  asset.uses++;
  return `${pass.token}${pass.order.indexOf(asset)}\u0000`;
}

/** The file a reference loads, read once, or undefined when it stays as written (and why, in skipped). */
function assetFor(rawRef: string, baseUrl: string, pass: Pass, depth: number): Asset | undefined {
  const ref = rawRef.trim();
  if (!ref || LEAVE.test(ref)) return undefined;
  if (REMOTE.test(ref)) {
    if (!pass.remote.includes(ref)) pass.remote.push(ref);
    return undefined;
  }
  // A Windows path written with its drive (C:\shots\a.png) is a path, not a URL scheme.
  const drivePath = /^[a-z]:[\\/]/i.test(ref);
  // Any other scheme than file: is not a file here.
  if (!drivePath && /^[a-z][a-z0-9+.-]*:/i.test(ref) && !/^file:/i.test(ref)) return undefined;
  const skip = (reason: SkipReason): undefined => {
    if (!pass.skipped.some(entry => entry.ref === ref)) pass.skipped.push({ ref, reason });
    return undefined;
  };
  let file: string;
  try {
    const url = drivePath ? pathToFileURL(ref.replace(/[?#].*$/, '')) : new URL(ref, baseUrl);
    url.search = '';
    url.hash = '';
    file = fileURLToPath(url);
  } catch {
    return skip('missing');
  }
  let real: string;
  let stat: fs.Stats;
  try {
    real = fs.realpathSync(file);
    stat = fs.statSync(real);
  } catch {
    // A missing file outside the root is still outside: say that, not "missing".
    if (!inside(pass.root, realParent(file))) return skip('outside');
    pass.deps.push({ file, mtimeMs: -1, size: -1 });
    return skip('missing');
  }
  // The real path, after every link, must be inside the root: a link out of it is refused.
  if (!inside(pass.root, real)) return skip('outside');
  if (!stat.isFile()) return skip('missing');
  const existing = pass.assets.get(real);
  if (existing) return existing;
  const type = TYPES.get(path.extname(real).toLowerCase());
  if (!type) return skip('unknown-type');
  if (pass.order.length >= MAX_ASSETS) return skip('cap');
  const limit = SCALABLE.has(type) ? IMAGE_READ_LIMIT_BYTES : ASSET_LIMIT_BYTES;
  if (stat.size > limit) return skip('too-large');
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(real);
  } catch {
    return skip('missing');
  }
  pass.deps.push({ file: real, mtimeMs: stat.mtimeMs, size: stat.size });
  const asset: Asset = { file: real, ref, type, bytes, uses: 0 };
  pass.assets.set(real, asset);
  pass.order.push(asset);
  if (type === 'text/css') {
    // Its own references resolve from the stylesheet's folder.
    asset.css = rewriteCss(bytes.toString('utf8'), pathToFileURL(real).href, pass, depth);
  } else if (stat.size > ASSET_LIMIT_BYTES) {
    // Only a downscale can bring an image this large in.
    asset.placeholder = true;
  }
  return asset;
}

function dataUri(asset: Asset): string {
  return `data:${asset.type};base64,${asset.bytes.toString('base64')}`;
}

function encodedLength(bytes: number): number {
  return 'data:image/xxxx;base64,'.length + Math.ceil(bytes / 3) * 4;
}

/** The page's size once its tokens are expanded. */
function pageSize(template: string, pass: Pass): number {
  // A stylesheet's text counts once per place it is used, as its tokens do.
  const tokenCost = (asset: Asset): number => (asset.placeholder ? 600 : asset.css !== undefined ? 0 : encodedLength(asset.bytes.length));
  let size = Buffer.byteLength(template);
  for (const asset of pass.order) {
    if (asset.css !== undefined) size += Buffer.byteLength(asset.css);
    size += asset.uses * tokenCost(asset);
  }
  return size;
}

function fitBudget(template: string, pass: Pass, budget: number, options: InlineOptions): void {
  const images = (): Asset[] => pass.order.filter(asset => asset.type.startsWith('image/') && asset.uses > 0).sort((a, b) => b.bytes.length * b.uses - a.bytes.length * a.uses);
  const resize = options.resize ?? nativeImageResizer();
  // An image too large to read as it is fits only when it's downscaled.
  for (const asset of pass.order.filter(item => item.placeholder && SCALABLE.has(item.type))) {
    const smaller = resize(asset.bytes, asset.type, DOWNSCALE_WIDTH);
    if (smaller && smaller.bytes.length <= ASSET_LIMIT_BYTES) Object.assign(asset, { bytes: smaller.bytes, type: smaller.type, downscaled: true, placeholder: false });
  }
  if (pageSize(template, pass) <= budget) return;
  for (const asset of images()) {
    if (asset.placeholder || asset.downscaled || !SCALABLE.has(asset.type)) continue;
    const smaller = resize(asset.bytes, asset.type, DOWNSCALE_WIDTH);
    if (smaller && smaller.bytes.length < asset.bytes.length) Object.assign(asset, { bytes: smaller.bytes, type: smaller.type, downscaled: true });
    if (pageSize(template, pass) <= budget) return;
  }
  for (const asset of images()) {
    if (asset.placeholder) continue;
    asset.placeholder = true;
    if (pageSize(template, pass) <= budget) return;
  }
  // Fonts and media past the budget too: the page falls back to its own fonts.
  for (const asset of pass.order.filter(item => item.css === undefined && !item.placeholder).sort((a, b) => b.bytes.length - a.bytes.length)) {
    asset.placeholder = true;
    if (pageSize(template, pass) <= budget) return;
  }
}

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char] ?? char);
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A bordered image naming the file and where to open it, for an image that didn't fit the page. */
function placeholderUri(asset: Asset, machine: string): string {
  if (!asset.type.startsWith('image/')) return 'data:,';
  const name = escapeXml(asset.ref.length > 60 ? `…${asset.ref.slice(-59)}` : asset.ref);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="120" viewBox="0 0 640 120"><rect x="1" y="1" width="638" height="118" rx="8" fill="#f6f8fa" stroke="#8c959f" stroke-dasharray="6 4"/><text x="20" y="52" font-family="system-ui,sans-serif" font-size="16" fill="#1f2328">${name} (${megabytes(asset.bytes.length)})</text><text x="20" y="80" font-family="system-ui,sans-serif" font-size="14" fill="#59636e">didn&apos;t fit the ${NOTIFY_PAGE_LIMIT_BYTES / (1024 * 1024)} MiB page; open it on ${escapeXml(machine)}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function expand(template: string, pass: Pass, machine: string): string {
  const pattern = new RegExp(`${pass.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)\u0000`, 'g');
  const values = new Map<number, string>();
  const valueOf = (index: number, depth: number): string => {
    const asset = pass.order[index];
    if (!asset) return '';
    if (asset.css !== undefined) return depth > MAX_IMPORT_DEPTH + 1 ? '' : asset.css.replace(pattern, (_whole: string, inner: string) => valueOf(Number(inner), depth + 1));
    let value = values.get(index);
    if (value === undefined) {
      value = asset.placeholder ? placeholderUri(asset, machine) : dataUri(asset);
      values.set(index, value);
    }
    return value;
  };
  return template.replace(pattern, (_whole: string, index: string) => valueOf(Number(index), 0));
}

interface NativeImageLike {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(options: { width: number; quality?: string }): NativeImageLike;
  toPNG(): Buffer;
  toJPEG(quality: number): Buffer;
}
interface NativeImageModule { createFromBuffer(buffer: Buffer): NativeImageLike }

/** Electron's nativeImage downscale (the smaller of PNG and JPEG q85), or a resizer that declines outside Electron. */
function nativeImageResizer(): ImageResizer {
  let native: NativeImageModule | undefined;
  try {
    // In plain Node, require('electron') is the binary's path, a string: no nativeImage there.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron: unknown = require('electron');
    if (!decodeOptionalBoundary(electron, boundary.string)) {
      // SAFETY: Electron's runtime module exposes nativeImage with this shape; plain Node's string was excluded above.
      native = (electron as { nativeImage?: NativeImageModule }).nativeImage;
    }
  } catch {
    native = undefined;
  }
  return (bytes, _type, width) => {
    if (!native) return null;
    try {
      const image = native.createFromBuffer(bytes);
      if (image.isEmpty() || image.getSize().width <= width) return null;
      const smaller = image.resize({ width, quality: 'good' });
      const png = smaller.toPNG();
      const jpeg = smaller.toJPEG(85);
      return jpeg.length < png.length ? { bytes: jpeg, type: 'image/jpeg' } : { bytes: png, type: 'image/png' };
    } catch {
      return null;
    }
  };
}

/** What a post-time check says about a page's references that won't show on another machine. */
export function pageAssetWarnings(pagePath: string, kind: 'link' | 'summary'): string[] {
  if (!/\.html?$/i.test(pagePath)) return [];
  let html: string;
  try {
    const stat = fs.statSync(pagePath);
    if (!stat.isFile() || stat.size > NOTIFY_PAGE_LIMIT_BYTES) return [];
    html = fs.readFileSync(pagePath, 'utf8');
  } catch {
    return [];
  }
  const name = path.basename(pagePath);
  const root = pageRoot(pagePath);
  // The same pass that serves the page (it warms the cache for the first view).
  const result = inlinePageAssets(html, pagePath, { root });
  const warnings: string[] = [];
  const list = (refs: string[]) => refs.slice(0, 5).join(', ') + (refs.length > 5 ? ` and ${refs.length - 5} more` : '');
  const outside = result.skipped.filter(entry => entry.reason === 'outside').map(entry => entry.ref);
  const missing = result.skipped.filter(entry => entry.reason === 'missing').map(entry => entry.ref);
  if (outside.length) warnings.push(`${name} references ${list(outside)}, outside its folder and its worktree (${root}), so ${outside.length === 1 ? 'it' : 'they'} won't show on another machine. Move ${outside.length === 1 ? 'it' : 'them'} inside ${root}, or inline ${outside.length === 1 ? 'it' : 'them'} as data: URIs.`);
  if (missing.length) warnings.push(`${name} references ${list(missing)}, which ${missing.length === 1 ? "isn't" : "aren't"} there, so ${missing.length === 1 ? 'it' : 'they'} won't show. Fix the path${missing.length === 1 ? '' : 's'}.`);
  if (kind === 'summary' && result.remote.length) warnings.push(`${name} is a Summary page, which loads nothing from the network, so ${list(result.remote)} won't show. Save ${result.remote.length === 1 ? 'it' : 'them'} beside the page and reference ${result.remote.length === 1 ? 'it' : 'them'} by a relative path.`);
  if (result.placeholders.length) warnings.push(`${name} is over ${NOTIFY_PAGE_LIMIT_BYTES / (1024 * 1024)} MiB with its images inline, even downscaled, so ${list(result.placeholders.map(file => path.relative(path.dirname(pagePath), file)))} show${result.placeholders.length === 1 ? 's' : ''} as a placeholder on another machine. Use fewer or smaller images.`);
  return warnings;
}
