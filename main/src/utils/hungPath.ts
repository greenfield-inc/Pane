/** A read slower than this (a hung network mount) is given up on. */
const READ_TIMEOUT_MS = 3_000;
/** Paths whose last read has not settled: each hung read holds a libuv thread, so none is stacked on it. */
const pendingReads = new Set<string>();

/** `read(path)`, or null when it fails, takes over READ_TIMEOUT_MS, or an earlier read of `path` is still hung. */
export async function readUnlessHung<T>(path: string, read: (path: string) => Promise<T>): Promise<T | null> {
  if (pendingReads.has(path)) return null;
  pendingReads.add(path);
  const result = read(path).finally(() => pendingReads.delete(path));
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS); });
  try {
    return await Promise.race([result, timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Hung file checks this many folders or volumes may hold at once: libuv has 4 threads, and Pane's other file work needs some. */
const HUNG_CHECKS_MAX = 2;
/** Where a whole volume hangs together; anywhere else, only the folder is known to. */
const VOLUME = /^(?:\/(?:Volumes|mnt|net)\/[^/]+|\/(?:run\/)?media\/[^/]+\/[^/]+|[\\/]{2}[^\\/]+[\\/][^\\/]+|[a-z]:)/iu;
/** Windows' own drive: a hung folder on it is a share linked there, so the rest of the drive still answers. */
const SYSTEM_DRIVE = (process.env.SystemDrive ?? 'C:').toUpperCase();
/** Volumes and folders with an unsettled check. Checks run one at a time, so between them these are the hung ones. */
const unsettled = new Set<string>();
let lastCheck: Promise<unknown> = Promise.resolve();

/**
 * `check()`, which looks at files in `folder`, run after every earlier check. `hung`: it timed out, or an earlier
 * one on that volume or folder still hasn't settled. `busy`: too many others are hung to risk another thread.
 */
export function checkUnlessHung(folder: string, check: () => Promise<boolean>): Promise<boolean | 'hung' | 'busy'> {
  const volume = VOLUME.exec(folder)?.[0];
  const place = volume && volume.toUpperCase() !== SYSTEM_DRIVE ? volume : folder;
  const answer = lastCheck.then(async () => {
    if (unsettled.has(place)) return 'hung';
    if (unsettled.size >= HUNG_CHECKS_MAX) return 'busy';
    unsettled.add(place);
    return await readUnlessHung(`file check: ${place}`, () => check().catch(() => false).finally(() => unsettled.delete(place))) ?? 'hung';
  });
  lastCheck = answer;
  return answer;
}
