import { createRequire } from 'node:module';
import type { ProcessTableRow } from './processTree';

function loadApi() {
  // SAFETY: Koffi's CommonJS entry has the same exports as its type declarations.
  const koffi = createRequire(__filename)('koffi') as typeof import('koffi');
  const kernel = koffi.load('kernel32.dll');
  const nt = koffi.load('ntdll.dll');
  return {
    address: koffi.address,
    querySystem: nt.func('int NtQuerySystemInformation(int, void *, uint32_t, _Out_ uint32_t *)'),
    queryProcess: nt.func('int NtQueryInformationProcess(void *, int, void *, uint32_t, void *)'),
    open: kernel.func('void *OpenProcess(uint32_t, int, uint32_t)'),
    close: kernel.func('int CloseHandle(void *)'),
    times: kernel.func('int GetProcessTimes(void *, void *, void *, void *, void *)'),
    readMemory: kernel.func('int ReadProcessMemory(void *, uint64_t, void *, size_t, void *)'),
    moduleFileName: kernel.func('uint32_t K32GetModuleFileNameExW(void *, void *, void *, uint32_t)'),
  };
}

type Api = ReturnType<typeof loadApi>;
let loaded: Api | undefined;

const SystemProcessInformation = 5;
const STATUS_INFO_LENGTH_MISMATCH = 0xC0000004 | 0;
/** Size of SYSTEM_PROCESS_INFORMATION on Windows x64 and arm64, before its threads. */
const ENTRY_BYTES = 256;
const MAX_ATTEMPTS = 5;
/** FILETIME counts 100 ns from 1601, .NET ticks from year 1. */
const FILETIME_TO_TICKS = 504_911_232_000_000_000n;
// Exactly what CIM needs to report a path, so the same processes keep theirs hidden.
const PROCESS_QUERY_INFORMATION_AND_VM_READ = 0x0410;
const MAX_PATH_CHARS = 32_768;
const PATH_READERS = 4;

/** Runs a call on a Koffi worker thread. The caller must still use the buffers it passes after awaiting this. */
function onWorker(call: Api['readMemory'], ...args: unknown[]): Promise<number> {
  return new Promise((resolve, reject) => {
    call.async(...args, (error: Error | null, result: number) => {
      if (error) reject(error);
      else resolve(result);
    });
  });
}

function parseSnapshot(buffer: Buffer, address: bigint): ProcessTableRow[] {
  const rows: ProcessTableRow[] = [];
  for (let offset = 0; ;) {
    const next = buffer.readUInt32LE(offset);
    const created = buffer.readBigInt64LE(offset + 32);
    const nameBytes = buffer.readUInt16LE(offset + 56);
    const namePointer = buffer.readBigUInt64LE(offset + 64);
    let executable = 'System Idle Process'; // The one entry Windows leaves unnamed.
    if (namePointer) {
      const start = Number(namePointer - address);
      if (start < 0 || start + nameBytes > buffer.length) throw new Error('Process name lies outside the process table');
      executable = buffer.toString('utf16le', start, start + nameBytes);
    }
    const row: ProcessTableRow = { pid: buffer.readUInt32LE(offset + 80), parentPid: buffer.readUInt32LE(offset + 88), uid: null, executable };
    if (created > 0n) row.born = created + FILETIME_TO_TICKS;
    rows.push(row);
    if (next === 0) break;
    if (next < ENTRY_BYTES) throw new Error('Process table entries overlap');
    offset += next;
  }
  if (!rows.some(row => row.pid === process.pid)) throw new Error('Process table does not list this process');
  return rows;
}

/**
 * The path the process was started from, as CIM reports it. QueryFullProcessImageName
 * is one call fewer but follows a rename: an agent that replaced its own file while
 * running would be listed as `claude.exe.old`. The two calls that read the other
 * process's memory can stall for over 100 ms, so they leave this thread free.
 */
async function readPath(api: Api, row: ProcessTableRow, path: Buffer): Promise<string | undefined> {
  // Security software flags programs that ask to read this one's memory.
  if (row.executable.toLowerCase() === 'lsass.exe') return undefined;
  const handle: bigint | null = api.open(PROCESS_QUERY_INFORMATION_AND_VM_READ, 0, row.pid);
  if (!handle) return undefined;
  try {
    const created = Buffer.alloc(8);
    const unused = Buffer.alloc(8);
    // Another process may have taken the pid since the snapshot.
    if (!api.times(handle, created, unused, unused, unused) || created.readBigInt64LE() + FILETIME_TO_TICKS !== row.born) return undefined;
    const basicInformation = Buffer.alloc(48);
    if (api.queryProcess(handle, 0, basicInformation, basicInformation.length, null) < 0) return undefined;
    const imageBase = Buffer.alloc(8);
    const processEnvironmentBlock = basicInformation.readBigUInt64LE(8);
    if (!await onWorker(api.readMemory, handle, processEnvironmentBlock + 16n, imageBase, imageBase.length, null)) return undefined;
    const chars = await onWorker(api.moduleFileName, handle, imageBase.readBigUInt64LE(), path, MAX_PATH_CHARS);
    return chars > 0 ? path.toString('utf16le', 0, chars * 2) : undefined;
  } finally {
    api.close(handle);
  }
}

async function readTable(): Promise<ProcessTableRow[]> {
  const api = loaded ??= loadApi();
  let size = 2 * 1024 * 1024;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const buffer = Buffer.alloc(size);
    const needed = [0];
    const status = await onWorker(api.querySystem, SystemProcessInformation, buffer, buffer.length, needed);
    if (status === STATUS_INFO_LENGTH_MISMATCH) {
      size = Math.max(size, needed[0]) + 256 * 1024; // Processes may start before the next attempt.
      continue;
    }
    if (status < 0) throw new Error(`NtQuerySystemInformation failed with 0x${(status >>> 0).toString(16)}`);
    const rows = parseSnapshot(buffer, api.address(buffer));
    const queue = rows.values();
    await Promise.all(Array.from({ length: PATH_READERS }, async () => {
      const path = Buffer.alloc(MAX_PATH_CHARS * 2);
      for (const row of queue) row.executable = await readPath(api, row, path) ?? row.executable;
    }));
    return rows;
  }
  throw new Error('The process table kept outgrowing its buffer');
}

/**
 * Every process on this Windows computer, from one system call instead of a
 * PowerShell process. Throws rather than return part of the table: callers read
 * a missing child as "nothing is running".
 */
export async function readWindowsProcessTable(timeoutMs: number): Promise<ProcessTableRow[]> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Reading the process table took over ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    return await Promise.race([readTable(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
