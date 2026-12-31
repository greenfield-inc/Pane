import { createRequire } from 'node:module';
import { win32 } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { ProcessTableRow } from './processTree';

function loadApi() {
  // SAFETY: Koffi's CommonJS entry has the same exports as its type declarations.
  const koffi = createRequire(__filename)('koffi') as typeof import('koffi');
  const kernel = koffi.load('kernel32.dll');
  const nt = koffi.load('ntdll.dll');
  return {
    address: koffi.address,
    querySystem: nt.func('int NtQuerySystemInformation(int, void *, uint32_t, _Out_ uint32_t *)'),
    open: kernel.func('void *OpenProcess(uint32_t, int, uint32_t)'),
    close: kernel.func('int CloseHandle(void *)'),
    times: kernel.func('int GetProcessTimes(void *, void *, void *, void *, void *)'),
    imageName: kernel.func('int QueryFullProcessImageNameW(void *, uint32_t, void *, _Inout_ uint32_t *)'),
  };
}

type Api = ReturnType<typeof loadApi>;
let loaded: Api | undefined;

const SystemProcessInformation = 5;
const STATUS_INFO_LENGTH_MISMATCH = 0xC0000004 | 0;
/** Sizes of SYSTEM_PROCESS_INFORMATION and of each SYSTEM_THREAD_INFORMATION after it, on Windows x64 and arm64. */
const ENTRY_BYTES = 256;
const THREAD_BYTES = 80;
const MAX_ATTEMPTS = 5;
/** FILETIME counts 100 ns from 1601, .NET ticks from year 1. */
const FILETIME_TO_TICKS = 504_911_232_000_000_000n;
/** Shows a program's path and birth time, never its memory: security software flags programs that ask for that. */
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const MAX_PATH_CHARS = 32_768;
/** Longest run of path lookups before other work on this thread gets a turn. */
const LOOKUP_SLICE_MS = 2;
/** winget starts Codex through a link named `codex.exe`, but Windows lists the linked file, `codex-x86_64-pc-windows-msvc.exe`. */
const CODEX_BUILD = /^codex-(?:x86_64|aarch64)-pc-windows-msvc\.exe$/iu;

/**
 * Each entry is a header, its threads, sometimes more data, then its name, which
 * ends the entry. Checking that to the last returned byte catches a list cut short.
 */
function parseSnapshot(table: Buffer, address: bigint): ProcessTableRow[] {
  const rows: ProcessTableRow[] = [];
  let idleExtra: number | undefined;
  for (let offset = 0, next = -1; next !== 0; offset += next) {
    next = table.readUInt32LE(offset);
    const pid = table.readUInt32LE(offset + 80);
    const created = table.readBigInt64LE(offset + 32);
    const row: ProcessTableRow = { pid, parentPid: table.readUInt32LE(offset + 88), uid: null, executable: 'System Idle Process' };
    const end = next === 0 ? table.length : offset + next;
    const threadsEnd = offset + ENTRY_BYTES + table.readUInt32LE(offset + 4) * THREAD_BYTES;
    if (created > 0n) row.born = created + FILETIME_TO_TICKS;
    if (pid === 0) { // The one entry without a name, always first.
      if (offset !== 0) throw new Error('The process table lists pid 0 twice');
      if (next === 0 || threadsEnd > end) throw new Error('The process table is cut short');
      idleExtra = end - threadsEnd;
    } else {
      const nameBytes = table.readUInt16LE(offset + 56);
      const nameStart = Number(table.readBigUInt64LE(offset + 64) - address);
      const maxNameBytes = table.readUInt16LE(offset + 58);
      const padding = end - nameStart - maxNameBytes;
      if (nameStart < threadsEnd || padding < 0 || padding >= 8) throw new Error(`The process table entry for ${pid} does not end with its name`);
      if (nameBytes % 2 !== 0 || nameBytes > maxNameBytes) throw new Error(`The name of process ${pid} has a wrong length`);
      // No name marks where the first entry ends, but every entry has the same amount of extra data.
      if (rows.length === 1 && nameStart - threadsEnd !== idleExtra) throw new Error('The first process table entry has the wrong size');
      if (row.born === undefined) throw new Error(`Process ${pid} has no birth time`);
      row.executable = table.toString('utf16le', nameStart, nameStart + nameBytes).replace(CODEX_BUILD, 'codex.exe');
    }
    rows.push(row);
  }
  if (!rows.some(row => row.pid === process.pid)) throw new Error('The process table does not list this process');
  return rows;
}

/** The folder Windows gives, with the name from the table: Windows' own path follows a rename, so an agent that updated itself while running would be `claude.exe.old`. */
function readPath(api: Api, row: ProcessTableRow, path: Buffer): string | undefined {
  const handle: bigint | null = api.open(PROCESS_QUERY_LIMITED_INFORMATION, 0, row.pid);
  if (!handle) return undefined;
  try {
    const created = Buffer.alloc(8);
    const unused = Buffer.alloc(8);
    // Another process may have taken the pid since the snapshot.
    if (!api.times(handle, created, unused, unused, unused) || created.readBigInt64LE() + FILETIME_TO_TICKS !== row.born) return undefined;
    const chars = [MAX_PATH_CHARS];
    if (!api.imageName(handle, 0, path, chars)) return undefined;
    return win32.join(win32.dirname(path.toString('utf16le', 0, chars[0] * 2)), row.executable);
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
    // On a worker thread. `buffer` is used below, so it outlives the call.
    const status = await new Promise<number>((resolve, reject) => {
      api.querySystem.async(SystemProcessInformation, buffer, buffer.length, needed, (error: Error | null, result: number) => {
        if (error) reject(error);
        else resolve(result);
      });
    });
    if (status === STATUS_INFO_LENGTH_MISMATCH) {
      size = Math.max(size, needed[0]) + 256 * 1024; // Processes may start before the next attempt.
      continue;
    }
    if (status < 0) throw new Error(`NtQuerySystemInformation failed with 0x${(status >>> 0).toString(16)}`);
    const rows = parseSnapshot(buffer.subarray(0, needed[0]), api.address(buffer));
    const path = Buffer.alloc(MAX_PATH_CHARS * 2);
    let sliceStart = performance.now();
    for (const row of rows) {
      if (performance.now() - sliceStart > LOOKUP_SLICE_MS) {
        await nextTurn();
        sliceStart = performance.now();
      }
      row.executable = readPath(api, row, path) ?? row.executable;
    }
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
