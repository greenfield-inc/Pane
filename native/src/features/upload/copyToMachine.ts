import { uploadToHost, type UploadFile, type UploadInvoke, type UploadProgress } from '@shared/chunkedUpload';

/** With no new bytes on the computer for this long, the copy is given up. */
const COPY_STALLED_MS = 2 * 60 * 1000;
/** Counted in steps: a phone asleep runs none, so the time it slept isn't held against the computer. */
const STEP_MS = 5_000;

/** Expo's own native UUID, which every installed app has: JavaScript here has no secure random source. */
export function createUploadId(): string {
  return `mobile-${globalThis.expo.uuidv4().replace(/-/g, '')}`;
}

/**
 * Copies a file into a Pane on any computer and returns its path there. `uploadToHost` retries for as
 * long as it takes, which suits a receipt with Cancel; New waits for this one, so it ends when it stalls.
 */
export async function copyToMachine({ invoke, file, paneId, onProgress }: { invoke: UploadInvoke; file: UploadFile; paneId: string; onProgress?: (progress: UploadProgress) => void }): Promise<string> {
  const controller = new AbortController();
  let received = 0;
  let quietMs = 0;
  let giveUp: (error: Error) => void = () => undefined;
  const stalled = new Promise<never>((_resolve, reject) => { giveUp = reject; });
  const timer = setInterval(() => {
    quietMs += STEP_MS;
    if (quietMs < COPY_STALLED_MS) return;
    giveUp(new Error('the computer stopped answering'));
    controller.abort();
  }, STEP_MS);
  try {
    return await Promise.race([stalled, uploadToHost({
      invoke, file, sessionId: paneId, uploadId: createUploadId(), keepName: true, signal: controller.signal,
      onProgress: progress => {
        // An answer that comes after the copy was given up.
        if (controller.signal.aborted) return;
        if (progress.receivedBytes > received) quietMs = 0;
        received = progress.receivedBytes;
        onProgress?.(progress);
      },
    })]);
  } finally {
    clearInterval(timer);
  }
}
