import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { artifactFileName, type ResolvedRelease } from './releases';

const DOWNLOAD_CONNECT_TIMEOUT_MS = 30_000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;
const CHECKSUM_TIMEOUT_MS = 30_000;

export interface DownloadedArtifact {
  path: string;
  fileName: string;
  usedFallback: boolean;
}

export async function downloadArtifact(
  resolved: ResolvedRelease,
  downloadDir?: string,
  verbose = false,
  onFallbackUsed?: (cause: unknown) => Promise<void> | void
): Promise<DownloadedArtifact> {
  const targetDir = downloadDir ?? path.join(os.tmpdir(), `runpane-${Date.now()}`);
  fs.mkdirSync(targetDir, { recursive: true });

  const fileName = artifactFileName(resolved.artifact.name);
  const targetPath = path.join(targetDir, fileName);

  let usedFallback = false;
  try {
    await downloadToFile(resolved.preferredDownloadUrl, targetPath, verbose);
  } catch (error) {
    usedFallback = true;
    console.warn(`runpane: website download route failed; falling back to GitHub release asset. ${formatError(error)}`);
    try {
      await onFallbackUsed?.(error);
    } catch {
      // Fallback telemetry must not affect download behavior.
    }
    await downloadToFile(resolved.fallbackDownloadUrl, targetPath, verbose);
  }

  await verifyChecksumIfAvailable(resolved, targetPath, fileName);
  return { path: targetPath, fileName, usedFallback };
}

export async function downloadToFile(
  url: string,
  targetPath: string,
  verbose: boolean,
  timeouts: { connectTimeoutMs?: number; idleTimeoutMs?: number } = {},
): Promise<void> {
  if (verbose) {
    console.log(`Downloading ${url}`);
  }

  const connectTimeoutMs = timeouts.connectTimeoutMs ?? DOWNLOAD_CONNECT_TIMEOUT_MS;
  const idleTimeoutMs = timeouts.idleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS;
  const controller = new AbortController();
  const connectTimer = setTimeout(() => {
    controller.abort(new Error(`Timed out connecting to ${url} after ${connectTimeoutMs}ms`));
  }, connectTimeoutMs);

  let response: Response;
  try {
    response = await fetch(url, {
      redirect: 'follow',
      headers: { 'user-agent': 'runpane-installer' },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(connectTimer);
  }

  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`${response.status} ${response.statusText}`);
  }

  await pipeline(
    Readable.from(readResponseBody(response.body, controller, idleTimeoutMs)),
    fs.createWriteStream(targetPath)
  );
}

async function* readResponseBody(
  body: ReadableStream<Uint8Array>,
  controller: AbortController,
  idleTimeoutMs: number,
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let finished = false;
  try {
    while (true) {
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await Promise.race([
          reader.read(),
          new Promise<never>((_resolve, reject) => {
            idleTimer = setTimeout(() => {
              const error = new Error(`Download stalled with no data for ${idleTimeoutMs}ms`);
              controller.abort(error);
              reject(error);
            }, idleTimeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(idleTimer);
      }
      if (chunk.done) {
        finished = true;
        return;
      }
      yield chunk.value;
    }
  } finally {
    if (!finished) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
}

async function verifyChecksumIfAvailable(resolved: ResolvedRelease, artifactPath: string, fileName: string): Promise<void> {
  try {
    const response = await fetch(resolved.checksumUrl, {
      headers: { 'user-agent': 'runpane-installer' },
      signal: AbortSignal.timeout(CHECKSUM_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return;
    }
    const checksums = await response.text();
    const expected = parseChecksum(checksums, fileName);
    if (!expected) {
      return;
    }
    const hash = crypto.createHash('sha256').update(fs.readFileSync(artifactPath)).digest('hex');
    if (hash.toLowerCase() !== expected.toLowerCase()) {
      throw new Error(`Checksum mismatch for ${fileName}. Expected ${expected}, got ${hash}.`);
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Checksum mismatch')) {
      throw error;
    }
    console.warn(`runpane: could not verify checksum for ${fileName}. ${formatError(error)}`);
  }
}

export function parseChecksum(checksums: string, fileName: string): string | undefined {
  for (const line of checksums.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.endsWith(fileName)) continue;
    const [hash] = trimmed.split(/\s+/);
    if (/^[a-f0-9]{64}$/i.test(hash)) {
      return hash;
    }
  }
  return undefined;
}

function formatError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
