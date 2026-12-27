import { createRequire } from 'node:module';

function loadKernel() {
  // SAFETY: Koffi's CommonJS entry has the same exports as its type declarations.
  const koffi = createRequire(__filename)('koffi') as typeof import('koffi');
  const kernel = koffi.load('kernel32.dll');
  return {
    create: kernel.func('void *CreateJobObjectW(void *, void *)'),
    configure: kernel.func('int SetInformationJobObject(void *, int, void *, uint32_t)'),
    open: kernel.func('void *OpenProcess(uint32_t, int, uint32_t)'),
    assign: kernel.func('int AssignProcessToJobObject(void *, void *)'),
    close: kernel.func('int CloseHandle(void *)'),
  };
}

let kernel: ReturnType<typeof loadKernel> | undefined;

// JOBOBJECT_EXTENDED_LIMIT_INFORMATION on Windows x64 and arm64. LimitFlags
// follows two LARGE_INTEGER fields. Leave both breakaway flags clear.
const noLimits = Buffer.alloc(144);
const limits = Buffer.alloc(noLimits.length);
limits.writeUInt32LE(0x2000, 16); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
const JobObjectExtendedLimitInformation = 9;
const PROCESS_SET_QUOTA = 0x0100;
const PROCESS_TERMINATE = 0x0001;

/** The host owns the only handle. Even an abrupt host exit closes it. */
export function createWindowsJob() {
  if (process.platform !== 'win32') return undefined;
  try {
    const api = kernel ??= loadKernel();
    const handle: bigint | null = api.create(null, null);
    if (!handle) return undefined;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      api.close(handle);
    };
    if (!api.configure(handle, JobObjectExtendedLimitInformation, limits, limits.length)) {
      close();
      return undefined;
    }
    return {
      close,
      // A launcher that finished successfully may have started a background
      // server. Remove kill-on-close only after it has finished.
      release() {
        if (closed) return;
        api.configure(handle, JobObjectExtendedLimitInformation, noLimits, noLimits.length);
        close();
      },
      assign(pid: number | undefined): boolean {
        if (closed || !pid || pid <= 0) return false;
        const child: bigint | null = api.open(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        if (!child) return false; // Already exited.
        try {
          return Boolean(api.assign(handle, child));
        } finally {
          api.close(child);
        }
      },
    };
  } catch (error) {
    console.warn('[Windows] Could not create a job for the process tree', error);
    return undefined;
  }
}
