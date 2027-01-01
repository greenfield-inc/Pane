import { execFile } from 'child_process';
import { readdir, readlink, realpath } from 'fs/promises';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { app } from 'electron';
import type { RunpanePaneArchiveStrayProcess } from '../../../shared/types/runpaneOrchestration';
import { PANE_SCRATCH_FOLDER } from '../../../shared/constants/paneFolders';
import { windowsProgramToStart } from '../utils/windowsProgram';
import { appScratchDirectory } from './archiveRetention';

const execFileAsync = promisify(execFile);
const SNAPSHOT_TIMEOUT_MS = 30_000;
const SNAPSHOT_MAX_BUFFER = 64 * 1024 * 1024;

export interface StrayProcessSnapshotRow {
  pid: number;
  parentPid: number;
  command: string;
  cwd?: string;
}

export interface FindStrayProcessesOptions {
  snapshot?: Promise<StrayProcessSnapshotRow[]>;
  platform?: NodeJS.Platform;
}

interface NormalizedRoot {
  keys: string[];
}

function pathFor(platform: NodeJS.Platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function isWindowsHostPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith('\\\\');
}

export function archiveStrayRoots(
  paneId: string,
  worktreePath: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const roots = [
    worktreePath,
    path.join(worktreePath, ...PANE_SCRATCH_FOLDER.split('/')),
    appScratchDirectory(paneId),
  ];
  return platform === 'win32' ? roots.filter(isWindowsHostPath) : roots;
}

function pathKey(value: string, platform: NodeJS.Platform): string {
  const resolved = pathFor(platform).resolve(value);
  const normalized = platform === 'win32' || platform === 'darwin' ? resolved.toLowerCase() : resolved;
  return normalized.length > 1 ? normalized.replace(/[\\/]+$/u, '') : normalized;
}

function isFilesystemRoot(value: string, platform: NodeJS.Platform): boolean {
  const api = pathFor(platform);
  const resolved = api.resolve(value);
  return api.parse(resolved).root === resolved;
}

async function normalizeRoots(roots: readonly string[], platform: NodeJS.Platform): Promise<NormalizedRoot[]> {
  const normalized = new Map<string, NormalizedRoot>();
  for (const root of roots) {
    if (!root) continue;
    if (platform === 'win32' && !isWindowsHostPath(root)) continue;
    const resolved = pathFor(platform).resolve(root);
    if (isFilesystemRoot(resolved, platform)) continue;
    const real = platform === process.platform
      ? await realpath(resolved).catch(() => resolved)
      : resolved;
    const keys = [...new Set([pathKey(resolved, platform), pathKey(real, platform)])].filter(Boolean);
    if (keys.length === 0) continue;
    const existing = normalized.get(keys[0]);
    if (existing) {
      existing.keys = [...new Set([...existing.keys, ...keys])];
      continue;
    }
    normalized.set(keys[0], { keys });
  }
  return [...normalized.values()];
}

function keyInsideRoots(key: string, rootKeys: readonly string[], platform: NodeJS.Platform): boolean {
  const separator = platform === 'win32' ? '\\' : '/';
  return rootKeys.some(rootKey => key === rootKey || key.startsWith(rootKey.endsWith(separator) ? rootKey : rootKey + separator));
}

async function pathInside(candidate: string, root: NormalizedRoot, platform: NodeJS.Platform): Promise<boolean> {
  if (keyInsideRoots(pathKey(candidate, platform), root.keys, platform)) return true;
  if (platform !== process.platform) return false;
  const real = await realpath(candidate).catch(() => undefined);
  return real !== undefined && keyInsideRoots(pathKey(real, platform), root.keys, platform);
}

function ownProcessPids(snapshot: readonly StrayProcessSnapshotRow[]): Set<number> {
  const pids = new Set<number>();
  if (Number.isInteger(process.pid) && process.pid > 0) pids.add(process.pid);
  if (Number.isInteger(process.ppid) && process.ppid > 0) pids.add(process.ppid);
  try {
    for (const metric of app.getAppMetrics?.() ?? []) pids.add(metric.pid);
  } catch {
    // Process metrics are unavailable in this runtime.
  }
  const parents = new Map(snapshot.map(row => [row.pid, row.parentPid]));
  let ancestor = parents.get(process.ppid) ?? 0;
  while (ancestor > 0 && !pids.has(ancestor)) {
    pids.add(ancestor);
    ancestor = parents.get(ancestor) ?? 0;
  }
  return pids;
}

function parsePosixSnapshot(stdout: string): StrayProcessSnapshotRow[] {
  const rows: StrayProcessSnapshotRow[] = [];
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
    if (!match) continue;
    rows.push({
      pid: Number(match[1]),
      parentPid: Number(match[2]),
      command: match[3].trim(),
    });
  }
  return rows;
}

async function readPosixCwds(platform: NodeJS.Platform): Promise<Map<number, string>> {
  const cwds = new Map<number, string>();
  if (platform === 'linux') {
    const entries = await readdir('/proc').catch((): string[] => []);
    await Promise.all(entries.filter(name => /^\d+$/u.test(name)).map(async name => {
      try {
        const cwd = await readlink(`/proc/${name}/cwd`);
        cwds.set(Number(name), cwd.replace(/ \(deleted\)$/u, ''));
      } catch {
        // Another user's process, or it exited.
      }
    }));
    return cwds;
  }
  const { stdout } = await execFileAsync('lsof', ['-a', '-d', 'cwd', '-Fpn', '-u', String(os.userInfo().uid)], {
    encoding: 'utf8',
    timeout: SNAPSHOT_TIMEOUT_MS,
    maxBuffer: SNAPSHOT_MAX_BUFFER,
  });
  let pid: number | undefined;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid !== undefined) cwds.set(pid, line.slice(1));
  }
  return cwds;
}

const WINDOWS_CWD_TYPE = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;

public static class PaneStrayProcessCwd {
  [DllImport("ntdll.dll")]
  static extern int NtQueryInformationProcess(IntPtr handle, int infoClass, ref PROCESS_BASIC_INFORMATION info, int infoLength, out int returnLength);
  [DllImport("ntdll.dll")]
  static extern int NtQueryInformationProcess(IntPtr handle, int infoClass, out IntPtr info, int infoLength, out int returnLength);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(int access, bool inheritHandle, int processId);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool ReadProcessMemory(IntPtr handle, IntPtr baseAddress, byte[] buffer, int size, out UIntPtr read);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")]
  static extern bool IsWow64Process(IntPtr handle, out bool wow64);

  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_BASIC_INFORMATION {
    public IntPtr ExitStatus;
    public IntPtr PebBaseAddress;
    public IntPtr AffinityMask;
    public IntPtr BasePriority;
    public UIntPtr UniqueProcessId;
    public IntPtr InheritedFromUniqueProcessId;
  }

  const int ProcessBasicInformation = 0;
  const int ProcessWow64Information = 26;
  const int QueryLimitedInformation = 0x1000;
  const int VmRead = 0x0010;

  static byte[] Read(IntPtr handle, IntPtr address, int count) {
    byte[] buffer = new byte[count];
    UIntPtr read;
    if (!ReadProcessMemory(handle, address, buffer, count, out read) || read.ToUInt64() < (ulong)count) return null;
    return buffer;
  }

  static string Params(IntPtr handle, IntPtr parameters, bool longPointers) {
    int offset = longPointers ? 0x38 : 0x24;
    byte[] current = Read(handle, parameters + offset, longPointers ? 16 : 8);
    if (current == null) return "";
    ushort length = BitConverter.ToUInt16(current, 0);
    if (length == 0 || length > 32766) return "";
    long buffer = longPointers ? BitConverter.ToInt64(current, 8) : BitConverter.ToInt32(current, 4);
    byte[] bytes = Read(handle, (IntPtr)buffer, length);
    return bytes == null ? "" : Encoding.Unicode.GetString(bytes);
  }

  static string Peb32(IntPtr handle, IntPtr peb) {
    byte[] bytes = Read(handle, peb + 0x10, 4);
    return bytes == null ? "" : Params(handle, (IntPtr)BitConverter.ToInt32(bytes, 0), false);
  }

  static string Peb64(IntPtr handle, IntPtr peb) {
    byte[] bytes = Read(handle, peb + 0x20, 8);
    return bytes == null ? "" : Params(handle, (IntPtr)BitConverter.ToInt64(bytes, 0), true);
  }

  public static string ReadCwd(int pid) {
    IntPtr handle = OpenProcess(QueryLimitedInformation | VmRead, false, pid);
    if (handle == IntPtr.Zero) return "";
    try {
      if (IntPtr.Size == 4) {
        PROCESS_BASIC_INFORMATION info = new PROCESS_BASIC_INFORMATION();
        int needed;
        if (NtQueryInformationProcess(handle, ProcessBasicInformation, ref info, Marshal.SizeOf(info), out needed) != 0) return "";
        return Peb32(handle, info.PebBaseAddress);
      }
      bool wow64;
      if (!IsWow64Process(handle, out wow64)) wow64 = false;
      if (wow64) {
        IntPtr peb32;
        int needed;
        if (NtQueryInformationProcess(handle, ProcessWow64Information, out peb32, IntPtr.Size, out needed) != 0 || peb32 == IntPtr.Zero) return "";
        return Peb32(handle, peb32);
      }
      PROCESS_BASIC_INFORMATION basic = new PROCESS_BASIC_INFORMATION();
      int returned;
      if (NtQueryInformationProcess(handle, ProcessBasicInformation, ref basic, Marshal.SizeOf(basic), out returned) != 0) return "";
      return Peb64(handle, basic.PebBaseAddress);
    } catch {
      return "";
    } finally {
      CloseHandle(handle);
    }
  }

  public static string[] ReadMany(int[] pids) {
    string[] result = new string[pids.Length];
    Parallel.For(0, pids.Length, delegate(int i) { result[i] = ReadCwd(pids[i]); });
    return result;
  }
}
`;

function windowsSnapshotScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -TypeDefinition @'",
    WINDOWS_CWD_TYPE,
    "'@",
    '$rows = @(Get-CimInstance -Query "SELECT ProcessId,ParentProcessId,CommandLine FROM Win32_Process")',
    '$cwds = [PaneStrayProcessCwd]::ReadMany([int[]]@($rows | ForEach-Object { [int]$_.ProcessId }))',
    'for ($i = 0; $i -lt $rows.Count; $i++) {',
    '  $row = $rows[$i]',
    '  $cwd64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$cwds[$i]))',
    '  $command64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$row.CommandLine))',
    '  "$($row.ProcessId)`t$($row.ParentProcessId)`t$cwd64`t$command64"',
    '}',
  ].join('\n');
}

export function parseWindowsSnapshot(stdout: string): StrayProcessSnapshotRow[] {
  const rows: StrayProcessSnapshotRow[] = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const parts = line.split('\t');
    if (parts.length < 4 || !/^\d+$/u.test(parts[0]) || !/^\d+$/u.test(parts[1])) continue;
    const cwd = Buffer.from(parts[2], 'base64').toString('utf8');
    const command = Buffer.from(parts[3], 'base64').toString('utf8').replace(/\s+/gu, ' ').trim();
    rows.push({
      pid: Number(parts[0]),
      parentPid: Number(parts[1]),
      command,
      cwd: cwd ? path.win32.resolve(cwd) : undefined,
    });
  }
  return rows;
}

async function readStrayProcessSnapshot(platform: NodeJS.Platform = process.platform): Promise<StrayProcessSnapshotRow[]> {
  if (platform === 'win32') {
    const script = windowsSnapshotScript();
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const { stdout } = await execFileAsync(windowsProgramToStart('powershell', { cwd: process.cwd() }), ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      encoding: 'utf8',
      timeout: SNAPSHOT_TIMEOUT_MS,
      maxBuffer: SNAPSHOT_MAX_BUFFER,
      windowsHide: true,
    });
    return parseWindowsSnapshot(stdout);
  }
  const [{ stdout }, cwds] = await Promise.all([
    execFileAsync('ps', ['-ww', '-Ao', 'pid=,ppid=,args='], {
      encoding: 'utf8',
      timeout: SNAPSHOT_TIMEOUT_MS,
      maxBuffer: SNAPSHOT_MAX_BUFFER,
    }),
    readPosixCwds(platform),
  ]);
  return parsePosixSnapshot(stdout).map(row => ({ ...row, cwd: cwds.get(row.pid) }));
}

/**
 * Lists the programs whose working directory is inside one of `roots`, leaving out Pane's own
 * processes. A program that only names a root on its command line is not listed.
 */
export async function findStrayProcesses(
  roots: readonly string[],
  options: FindStrayProcessesOptions = {},
): Promise<RunpanePaneArchiveStrayProcess[]> {
  const platform = options.platform ?? process.platform;
  const normalized = await normalizeRoots(roots, platform);
  if (normalized.length === 0) return [];
  const snapshot = await (options.snapshot ?? readStrayProcessSnapshot(platform));
  const own = ownProcessPids(snapshot);
  const found: RunpanePaneArchiveStrayProcess[] = [];
  for (const { pid, command, cwd } of snapshot) {
    if (cwd === undefined || own.has(pid)) continue;
    for (const root of normalized) {
      if (!await pathInside(cwd, root, platform)) continue;
      found.push({ pid, command, cwd });
      break;
    }
  }
  return found.sort((a, b) => a.pid - b.pid);
}

/** Reads the process table once, for a sweep over several Panes. */
export function createStrayProcessFinder() {
  let snapshot: Promise<StrayProcessSnapshotRow[]> | undefined;
  return (roots: readonly string[]) => {
    snapshot ??= readStrayProcessSnapshot();
    return findStrayProcesses(roots, { snapshot });
  };
}
