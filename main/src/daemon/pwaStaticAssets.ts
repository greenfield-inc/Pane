import fs from 'fs';
import path from 'path';
import {
  brotliCompress,
  constants as zlibConstants,
  gzip,
  zstdCompress,
} from 'zlib';
import { promisify } from 'util';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);
const zstdAsync = typeof zstdCompress === 'function' ? promisify(zstdCompress) : null;

export type StaticAssetEncoding = 'zstd' | 'br' | 'gzip' | 'identity';

export interface RemotePwaAssetResponse {
  handled: boolean;
  statusCode?: number;
  headers?: Record<string, string>;
  body?: Buffer | string;
}

interface RemotePwaAssetOptions {
  distRoot?: string;
  acceptEncoding?: string | null;
  ifNoneMatch?: string | null;
}

interface CachedAssetEntry {
  body: Buffer;
  encoding: StaticAssetEncoding;
  etag: string;
}

const MAX_ASSET_CACHE_ENTRIES = 128;
const MIN_ASSET_COMPRESS_BYTES = 256;
const assetCache = new Map<string, CachedAssetEntry>();

const COMPRESSIBLE_EXTENSIONS = new Set([
  '.css',
  '.html',
  '.js',
  '.json',
  '.map',
  '.svg',
  '.webmanifest',
]);

interface ContentTypeByExtension {
  [extension: string]: string;
}

const REMOTE_PWA_PREFIX = '/app';

const CONTENT_TYPES: ContentTypeByExtension = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/**
 * The app's origin holds every saved computer's token. Only its own files may run scripts in it,
 * and no other site may frame it: every `<id>.runpane.net` counts as the same site to a browser.
 */
const APP_SECURITY_HEADERS = {
  'Content-Security-Policy': "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

export function isRemotePwaPath(pathname: string): boolean {
  return pathname === REMOTE_PWA_PREFIX || pathname.startsWith(`${REMOTE_PWA_PREFIX}/`);
}

export async function getRemotePwaAssetResponse(
  pathname: string,
  options: RemotePwaAssetOptions = {},
): Promise<RemotePwaAssetResponse> {
  if (!isRemotePwaPath(pathname)) {
    return { handled: false };
  }

  if (pathname === REMOTE_PWA_PREFIX) {
    return {
      handled: true,
      statusCode: 308,
      headers: {
        Location: `${REMOTE_PWA_PREFIX}/`,
      },
      body: '',
    };
  }

  const distRoot = options.distRoot ?? findRemotePwaDistRoot();
  if (!distRoot) {
    return remotePwaNotFound('Remote Pane PWA has not been built yet.');
  }

  const indexPath = getRemotePwaIndexPath(distRoot);
  if (!indexPath) {
    return remotePwaNotFound('Remote Pane PWA entrypoint was not found.');
  }

  const relativePath = getRelativePwaPath(pathname);
  if (!relativePath) {
    return readAsset(indexPath, 'no-cache', options);
  }

  const requestedPath = path.resolve(distRoot, relativePath);
  if (!isPathInside(distRoot, requestedPath)) {
    return remotePwaNotFound('Remote Pane PWA asset path is invalid.');
  }

  const stat = await statFile(requestedPath);
  if (stat?.isFile()) {
    return readAsset(requestedPath, 'public, max-age=31536000, immutable', options, stat);
  }

  return readAsset(indexPath, 'no-cache', options);
}

function findRemotePwaDistRoot(): string | null {
  const { resourcesPath } = decodeBoundary(process, boundary.object({
    resourcesPath: boundary.optional(boundary.string),
  }));
  const candidates = [
    process.env.PANE_REMOTE_PWA_DIST,
    resourcesPath
      ? path.resolve(resourcesPath, 'app/frontend/dist')
      : undefined,
    path.resolve(__dirname, '../../../frontend/dist'),
    path.resolve(__dirname, '../../../../frontend/dist'),
    path.resolve(__dirname, '../../../../../frontend/dist'),
    // Last: Pane started from inside a checkout must not serve that checkout's files as the app.
    path.resolve(process.cwd(), 'frontend/dist'),
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
  }

  return null;
}

function getRemotePwaIndexPath(distRoot: string): string | null {
  const candidates = [
    path.join(distRoot, 'remote.html'),
    path.join(distRoot, 'remote', 'index.html'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }

  return null;
}

function getRelativePwaPath(pathname: string): string | null {
  const rawPath = pathname.slice(`${REMOTE_PWA_PREFIX}/`.length);
  if (rawPath.length === 0) {
    return null;
  }

  try {
    return decodeURIComponent(rawPath);
  } catch {
    return rawPath;
  }
}

function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function statFile(filePath: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.stat(filePath);
  } catch {
    return null;
  }
}

function parseAcceptedStaticEncoding(acceptEncoding: string | null | undefined): StaticAssetEncoding {
  if (!acceptEncoding) return 'identity';
  const weights = new Map<string, number>();
  for (const part of acceptEncoding.split(',')) {
    const segments = part.trim().toLowerCase().split(';');
    const coding = segments[0]?.trim();
    if (!coding) continue;
    let q = 1;
    for (let i = 1; i < segments.length; i += 1) {
      const match = /^q\s*=\s*(\d(?:\.\d{0,3})?)$/.exec(segments[i].trim());
      if (match) q = Number.parseFloat(match[1]);
    }
    if (q > 0) weights.set(coding, Math.max(weights.get(coding) ?? 0, q));
  }
  const candidates: StaticAssetEncoding[] = zstdAsync ? ['br', 'zstd', 'gzip'] : ['br', 'gzip'];
  let best: StaticAssetEncoding = 'identity';
  let bestQ = 0;
  for (const candidate of candidates) {
    const q = weights.get(candidate) ?? 0;
    if (q > bestQ) {
      bestQ = q;
      best = candidate;
    }
  }
  return best;
}

function etagMatches(ifNoneMatch: string | null | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === '*') return true;
  const normalizedTarget = etag.replace(/^W\//, '');
  return trimmed.split(',').some((candidate) => candidate.trim().replace(/^W\//, '') === normalizedTarget);
}

async function compressStaticBuffer(raw: Buffer, encoding: StaticAssetEncoding): Promise<{ body: Buffer; encoding: StaticAssetEncoding }> {
  if (encoding === 'identity' || raw.byteLength < MIN_ASSET_COMPRESS_BYTES) {
    return { body: raw, encoding: 'identity' };
  }
  try {
    let compressed: Buffer;
    if (encoding === 'br') {
      compressed = await brotliAsync(raw, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
          [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        },
      });
    } else if (encoding === 'zstd' && zstdAsync) {
      compressed = await zstdAsync(raw);
    } else {
      compressed = await gzipAsync(raw, { level: 6 });
    }
    if (compressed.byteLength < raw.byteLength) {
      return { body: compressed, encoding };
    }
  } catch {
    // Fall back to uncompressed asset on codec errors.
  }
  return { body: raw, encoding: 'identity' };
}

function setCachedAsset(key: string, entry: CachedAssetEntry): void {
  assetCache.delete(key);
  assetCache.set(key, entry);
  while (assetCache.size > MAX_ASSET_CACHE_ENTRIES) {
    const oldest = assetCache.keys().next().value;
    if (oldest === undefined) break;
    assetCache.delete(oldest);
  }
}

async function readAsset(
  filePath: string,
  cacheControl: string,
  options: RemotePwaAssetOptions = {},
  precomputedStat?: fs.Stats,
): Promise<RemotePwaAssetResponse> {
  const stat = precomputedStat ?? await statFile(filePath);
  const etag = stat ? `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"` : undefined;
  const ext = path.extname(filePath).toLowerCase();
  const compressible = COMPRESSIBLE_EXTENSIONS.has(ext);
  const requestedEncoding: StaticAssetEncoding = compressible
    ? parseAcceptedStaticEncoding(options.acceptEncoding)
    : 'identity';

  if (etag && etagMatches(options.ifNoneMatch, etag)) {
    const headers: Record<string, string> = {
      'Cache-Control': cacheControl,
      ETag: etag,
      ...(compressible ? { Vary: 'Accept-Encoding' } : {}),
      ...APP_SECURITY_HEADERS,
    };
    return {
      handled: true,
      statusCode: 304,
      headers,
      body: '',
    };
  }

  const cacheKey = stat ? `${filePath}|${stat.size}|${Math.trunc(stat.mtimeMs)}|${requestedEncoding}` : null;
  let cached = cacheKey ? assetCache.get(cacheKey) : undefined;
  if (cached && cacheKey) {
    // Refresh LRU order.
    assetCache.delete(cacheKey);
    assetCache.set(cacheKey, cached);
  } else {
    const raw = await fs.promises.readFile(filePath);
    const result = await compressStaticBuffer(raw, requestedEncoding);
    cached = {
      body: result.body,
      encoding: result.encoding,
      etag: etag ?? `W/"${raw.byteLength.toString(16)}"`,
    };
    if (cacheKey) setCachedAsset(cacheKey, cached);
  }

  const headers: Record<string, string> = {
    'Cache-Control': cacheControl,
    'Content-Length': String(cached.body.byteLength),
    'Content-Type': getContentType(filePath),
    ETag: cached.etag,
    ...(compressible ? { Vary: 'Accept-Encoding' } : {}),
    ...(cached.encoding !== 'identity' ? { 'Content-Encoding': cached.encoding } : {}),
    ...APP_SECURITY_HEADERS,
  };

  return {
    handled: true,
    statusCode: 200,
    headers,
    body: cached.body,
  };
}

function remotePwaNotFound(message: string): RemotePwaAssetResponse {
  return {
    handled: true,
    statusCode: 404,
    headers: {
      'Cache-Control': 'no-cache',
      'Content-Type': 'text/plain; charset=utf-8',
    },
    body: message,
  };
}

function getContentType(filePath: string): string {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}
