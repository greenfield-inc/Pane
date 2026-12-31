import { useEffect, useRef, useState } from 'react';

import { useDaemon } from '@/daemon';

import { uploadToHost } from '@shared/chunkedUpload';
import { discardReceived } from '../receive/discard';
import { pickFiles, type AttachSource, type PickedFile } from './pickFiles';

/** After this long without the host confirming new bytes, the receipt reads "Paused, retrying". */
const PAUSED_AFTER_MS = 5 * 60 * 1000;
/** Done receipts stay up this long. */
const DONE_VISIBLE_MS = 4000;

type ReceiptState = 'queued' | 'uploading' | 'retrying' | 'failed' | 'done';

export interface UploadReceipt {
  id: string;
  name: string;
  uri: string;
  isImage: boolean;
  totalBytes: number;
  receivedBytes: number;
  /** Seconds until done at the recent speed, when known. */
  secondsLeft: number | null;
  state: ReceiptState;
  /** Retrying for more than five minutes without progress. */
  paused: boolean;
  error: string | null;
  /** Where it goes. */
  target: UploadTarget;
}

/** The box an upload was attached in: an approval's, for uploads that outlive the screen they were picked on (ReplyUploads), or a tab's. */
export interface UploadTarget {
  card: string;
  box: string;
  paneId: string;
  /** The file keeps its own name on the host, in a folder of its own (a chat attachment). */
  keepName?: boolean;
  /** Called for each file as it starts. Its `land` gets the path; `end` says none will come; `again` is a Retry; `interrupted`, for a box that can take the file back, replaces `end` when the screen closes on a file still to be copied. */
  start: (file: PickedFile) => FileLanding;
}

interface FileLanding {
  land: (path: string) => void;
  end: () => void;
  again: () => void;
  interrupted?: () => void;
}

interface Job {
  file: PickedFile;
  controller: AbortController;
  nudge: (() => void) | null;
  target: UploadTarget;
  landing: FileLanding;
  /** Arrived or failed: nothing is left to copy, unless it is tried again. */
  over: boolean;
}

/**
 * Picks files and sends them to the host one at a time, in the order picked. Each box's files
 * have a line of their own, so one that is large or keeps failing holds up only its own card or tab.
 * Each finished upload hands its host path to its target. Uploads run until
 * done, cancelled or refused; a failed one can be retried and resumes where
 * the host left off.
 */
export function useUploads() {
  const { client } = useDaemon();
  const [receipts, setReceipts] = useState<UploadReceipt[]>([]);
  const [pickError, setPickError] = useState<string | null>(null);
  const [pickErrorBox, setPickErrorBox] = useState<string | null>(null);
  const jobs = useRef(new Map<string, Job>());
  const queues = useRef(new Map<string, Promise<void>>());

  /** Why nothing, or not everything, was attached, and the box it was for. */
  const failPick = (message: string, box: string) => {
    setPickError(message);
    setPickErrorBox(box);
  };
  const update = (id: string, patch: Partial<UploadReceipt>) =>
    setReceipts(current => current.map(receipt => (receipt.id === id ? { ...receipt, ...patch } : receipt)));
  const remove = (id: string) => {
    // A dropped, pasted or shared file was copied into the cache for this upload: it is done with now.
    const job = jobs.current.get(id);
    if (job) discardReceived(job.file.uri);
    jobs.current.delete(id);
    setReceipts(current => current.filter(receipt => receipt.id !== id));
  };

  const run = async (id: string) => {
    const found = jobs.current.get(id);
    if (!found || found.controller.signal.aborted) return;
    const job: Job = found;
    update(id, { state: 'uploading', error: null, paused: false });
    try {
      const path = await uploadToHost({
        invoke: (channel, args) => client.invoke(channel, args),
        file: job.file,
        sessionId: job.target.paneId,
        uploadId: id,
        keepName: job.target.keepName,
        signal: job.controller.signal,
        wait: (ms, signal) => new Promise<void>(resolve => {
          const timer = setTimeout(done, ms);
          function done() {
            clearTimeout(timer);
            job.nudge = null;
            resolve();
          }
          job.nudge = done;
          signal?.addEventListener('abort', done, { once: true });
        }),
        onProgress: progress => update(id, {
          receivedBytes: progress.receivedBytes,
          secondsLeft: progress.secondsLeft,
          state: progress.retrying ? 'retrying' : 'uploading',
          paused: progress.retrying && Date.now() - progress.lastProgressAt >= PAUSED_AFTER_MS,
        }),
      });
      // Cancelled as the last answer came in.
      if (job.controller.signal.aborted) return;
      update(id, { state: 'done', receivedBytes: job.file.size, paused: false });
      job.over = true;
      job.landing.land(path);
      setTimeout(() => remove(id), DONE_VISIBLE_MS);
    } catch (error) {
      if (job.controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      job.over = true;
      job.landing.end();
      update(id, { state: 'failed', paused: false, error: message });
    }
  };

  const enqueue = (id: string, line: string) => {
    queues.current.set(line, (queues.current.get(line) ?? Promise.resolve()).then(() => run(id)));
  };

  const attach = async (source: AttachSource, target: UploadTarget) => {
    setPickError(null);
    let files: PickedFile[];
    try {
      files = await pickFiles(source);
    } catch (error) {
      failPick(error instanceof Error ? error.message : String(error), target.box);
      return;
    }
    attachFiles(files, target);
  };

  /** Uploads files already on the phone: a drop, a paste or a share. */
  const attachFiles = (files: readonly PickedFile[], target: UploadTarget) => {
    for (const file of files) {
      const id = createUploadId();
      jobs.current.set(id, { file, controller: new AbortController(), nudge: null, target, landing: target.start(file), over: false });
      setReceipts(current => [...current, {
        id,
        name: file.name,
        uri: file.uri,
        isImage: file.isImage,
        totalBytes: file.size,
        receivedBytes: 0,
        secondsLeft: null,
        state: 'queued',
        paused: false,
        error: null,
        target,
      }]);
      enqueue(id, target.card);
    }
  };

  const cancel = (id: string) => {
    const job = jobs.current.get(id);
    job?.controller.abort();
    job?.landing?.end();
    remove(id);
  };

  const retry = (id: string) => {
    const job = jobs.current.get(id);
    if (!job) return;
    if (job.nudge) {
      // Waiting between attempts: try again now.
      job.nudge();
      return;
    }
    job.over = false;
    job.landing.again();
    update(id, { state: 'queued', error: null });
    enqueue(id, job.target.card);
  };

  // Leaving the pane stops its uploads, and the host deletes their partial files. A file still to be copied goes back to a box that takes it.
  useEffect(() => {
    const running = jobs.current;
    return () => {
      for (const job of running.values()) {
        job.controller.abort();
        if (!job.over && job.landing.interrupted) job.landing.interrupted();
        else job.landing.end();
      }
    };
  }, []);

  return { receipts, attach, attachFiles, cancel, retry, pickError, pickErrorBox, failPick, clearPickError: () => setPickError(null) };
}

/** Expo's own native UUID, which every installed app has: JavaScript here has no secure random source. */
function createUploadId(): string {
  return `mobile-${globalThis.expo.uuidv4().replace(/-/g, '')}`;
}
