import { uploadToHost, type UploadFile, type UploadInvoke, type UploadProgress } from '@shared/chunkedUpload';

/** With no new bytes on the computer for this long, the copy is given up. */
const COPY_STALLED_MS = 2 * 60 * 1000;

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
  let timer: ReturnType<typeof setTimeout> | undefined;
  let received = 0;
  let giveUp: (error: Error) => void = () => undefined;
  const stalled = new Promise<never>((_resolve, reject) => { giveUp = reject; });
  const watch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      giveUp(new Error('the computer stopped answering'));
      controller.abort();
    }, COPY_STALLED_MS);
  };
  watch();
  try {
    return await Promise.race([stalled, uploadToHost({
      invoke, file, sessionId: paneId, uploadId: createUploadId(), keepName: true, signal: controller.signal,
      onProgress: progress => {
        if (progress.receivedBytes > received) watch();
        received = progress.receivedBytes;
        onProgress?.(progress);
      },
    })]);
  } finally {
    clearTimeout(timer);
  }
}
