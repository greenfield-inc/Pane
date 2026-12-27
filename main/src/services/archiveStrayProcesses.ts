import { execFile } from 'child_process';
import { readdir, readlink, realpath } from 'fs/promises';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { app } from 'electron';
import { PANE_SCRATCH_FOLDER } from '../../../shared/constants/paneFolders';
import { cLocaleEnv, terminateProcessTrees } from '../utils/processTree';
import { windowsProgramToStart } from '../utils/windowsProgram';
import { appScratchDirectory } from './archiveRetention';

const execFileAsync = promisify(execFile);
const SNAPSHOT_TIMEOUT_MS = 30_000;
const SNAPSHOT_MAX_BUFFER = 64 * 1024 * 1024;

export interface ArchiveStrayProcess {
  pid: number;
  parentPid: number;
  started: string;
  command: string;
  cwd?: string;
  matchedBy: 'cwd' | 'command';
}

export interface ArchiveStrayProcessSummary {
  pid: number;
  command: string;
  cwd?: string;
  matchedBy: 'cwd' | 'command';
}

export interface StrayProcessSnapshotRow {
  pid: number;
  parentPid: number;
  started: string;
  command: string;
  cwd?: string;
}

export interface FindStrayProcessesOptions {
  excludePids?: readonly number[];
  snapshot?: Promise<StrayProcessSnapshotRow[]>;
  platform?: NodeJS.Platform;
}

interface NormalizedRoot {
  key: string;
  commandForms: string[];
}

export function archiveStrayRoots(paneId: string, worktreePath: string): string[] {
  return [
    worktreePath,
    path.join(worktreePath, ...PANE_SCRATCH_FOLDER.split('/')),
    appScratchDirectory(paneId),
  ];
}

export function summarizeStrayProcess(process: ArchiveStrayProcess): ArchiveStrayProcessSummary {
  return {
    pid: process.pid,
    command: process.command,
    cwd: process.cwd,
    matchedBy: process.matchedBy,
  };
}

function pathKey(value: string, platform: NodeJS.Platform): string {
  const resolved = path.resolve(value);
  const normalized = platform === 'win32' ? resolved.toLowerCase() : resolved;
  return normalized.length > 1 ? normalized.replace(/[\\/]+$/u, '') : normalized;
}

function isFilesystemRoot(value: string): boolean {
  const resolved = path.resolve(value);
  return path.parse(resolved).root === resolved;
}

async function normalizeRoots(roots: readonly string[], platform: NodeJS.Platform): Promise<NormalizedRoot[]> {
  const normalized = new Map<string, NormalizedRoot>();
  for (const root of roots) {
    if (!root || isFilesystemRoot(root)) continue;
    const resolved = path.resolve(root);
    const real = await realpath(resolved).catch(() => resolved);
    const key = pathKey(real, platform);
    if (!key || normalized.has(key)) continue;
    const forms = new Set<string>();
    for (const candidate of [resolved, real]) {
      const raw = platform === 'win32' ? candidate.toLowerCase() : candidate;
      forms.add(raw);
      forms.add(raw.split(path.sep).join(platform === 'win32' ? '/' : path.sep));
      if (platform === 'win32') forms.add(raw.split('/').join('\\'));
    }
    normalized.set(key, {
      key,
      commandForms: [...forms].map(form => form.replace(/[\\/]+$/u, '')).filter(Boolean),
    });
  }
  return [...normalized.values()];
}

function isLeftBoundary(char: string): boolean {
  return char === '' || /[\s"'`=:(,;[]/u.test(char);
}

function isRightBoundary(char: string): boolean {
  return char === '' || char === '/' || char === '\\' || /[\s"'`),;:\]}]/u.test(char);
}

function commandReferencesRoot(command: string, root: NormalizedRoot): boolean {
  for (const form of root.commandForms) {
    let from = 0;
    while (from <= command.length - form.length) {
      const index = command.indexOf(form, from);
      if (index < 0) break;
      const before = index === 0 ? '' : command[index - 1];
      const after = command[index + form.length] ?? '';
      if (isLeftBoundary(before) && isRightBoundary(after)) return true;
      from = index + form.length;
    }
  }
  return false;
}

function pathInside(candidate: string, root: NormalizedRoot, platform: NodeJS.Platform): boolean {
  const key = pathKey(candidate, platform);
  const separator = platform === 'win32' ? '\\' : '/';
  return key === root.key || key.startsWith(root.key.endsWith(separator) ? root.key : root.key + separator);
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
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s?(.*)$/u.exec(line);
    if (!match) continue;
    rows.push({
      pid: Number(match[1]),
      parentPid: Number(match[2]),
      started: match[3],
      command: match[4].trim(),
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
  if (platform === 'darwin') {
    try {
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
    } catch {
      // lsof is unavailable or denied; command-line matching still applies.
    }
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
    '$canReadCwd = $false',
    'try {',
    "  Add-Type -TypeDefinition @'",
    WINDOWS_CWD_TYPE,
    "'@ -ErrorAction Stop",
    '  $canReadCwd = $true',
    '} catch {}',
    '$sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId',
    '$rows = @(Get-CimInstance -Query "SELECT ProcessId,ParentProcessId,CreationDate,CommandLine FROM Win32_Process WHERE SessionId = $sessionId" | Where-Object { $_.CreationDate })',
    '$pids = @($rows | ForEach-Object { [int]$_.ProcessId })',
    '$cwds = @()',
    'if ($canReadCwd -and $pids.Count -gt 0) { try { $cwds = @([PaneStrayProcessCwd]::ReadMany([int[]]$pids)) } catch { $canReadCwd = $false } }',
    '$useBase64 = $true',
    'for ($i = 0; $i -lt $rows.Count; $i++) {',
    '  $row = $rows[$i]',
    "  $born = ''",
    '  try {',
    '    [long]$ticks = $row.CreationDate.ToUniversalTime().Ticks',
    '    $born = ($ticks - ($ticks % [long]10)).ToString()',
    '  } catch { $born = [string]$row.CreationDate }',
    "  $cwd = ''",
    '  if ($canReadCwd -and $i -lt $cwds.Count) { $cwd = [string]$cwds[$i] }',
    '  if ($useBase64) {',
    '    try {',
    '      $command64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$row.CommandLine))',
    '      $cwd64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$cwd))',
    '      "$($row.ProcessId)`t$($row.ParentProcessId)`t$born`t$cwd64`t$command64"',
    '    } catch { $useBase64 = $false }',
    '  }',
    '  if (-not $useBase64) {',
    '    $safeCwd = ([string]$cwd) -replace "[\\t\\r\\n]", " "',
    '    $safeCommand = ([string]$row.CommandLine) -replace "[\\t\\r\\n]", " "',
    '    "PANE1`t$($row.ProcessId)`t$($row.ParentProcessId)`t$born`t$safeCwd`t$safeCommand"',
    '  }',
    '}',
  ].join('\n');
}

export function parseWindowsSnapshot(stdout: string): StrayProcessSnapshotRow[] {
  const rows: StrayProcessSnapshotRow[] = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const parts = line.split('\t');
    if (parts[0] === 'PANE1') {
      if (parts.length < 6 || !/^\d+$/u.test(parts[1]) || !/^\d+$/u.test(parts[2])) continue;
      const cwd = parts[4];
      const command = parts.slice(5).join('\t').replace(/\s+/gu, ' ').trim();
      rows.push({
        pid: Number(parts[1]),
        parentPid: Number(parts[2]),
        started: parts[3],
        command,
        cwd: cwd || undefined,
      });
      continue;
    }
    if (parts.length < 5 || !/^\d+$/u.test(parts[0]) || !/^\d+$/u.test(parts[1])) continue;
    const cwd = Buffer.from(parts[3], 'base64').toString('utf8');
    const command = Buffer.from(parts[4], 'base64').toString('utf8').replace(/\s+/gu, ' ').trim();
    rows.push({
      pid: Number(parts[0]),
      parentPid: Number(parts[1]),
      started: parts[2],
      command,
      cwd: cwd || undefined,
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
    execFileAsync('ps', ['-ww', '-Ao', 'pid=,ppid=,lstart=,args='], {
      encoding: 'utf8',
      timeout: SNAPSHOT_TIMEOUT_MS,
      maxBuffer: SNAPSHOT_MAX_BUFFER,
      env: cLocaleEnv(),
    }),
    readPosixCwds(platform),
  ]);
  return parsePosixSnapshot(stdout).map(row => {
    const cwd = cwds.get(row.pid);
    return cwd ? { ...row, cwd } : row;
  });
}

export async function findStrayProcesses(
  roots: readonly string[],
  options: FindStrayProcessesOptions = {},
): Promise<ArchiveStrayProcess[]> {
  const platform = options.platform ?? process.platform;
  const normalized = await normalizeRoots(roots, platform);
  if (normalized.length === 0) return [];
  const snapshot = await (options.snapshot ?? readStrayProcessSnapshot(platform));
  const excluded = new Set(options.excludePids ?? []);
  for (const pid of ownProcessPids(snapshot)) excluded.add(pid);
  const found: ArchiveStrayProcess[] = [];
  for (const row of snapshot) {
    if (excluded.has(row.pid)) continue;
    const cwdMatch = row.cwd !== undefined && normalized.some(root => pathInside(row.cwd!, root, platform));
    const command = platform === 'win32' ? row.command.toLowerCase() : row.command;
    const commandMatch = normalized.some(root => commandReferencesRoot(command, root));
    if (!cwdMatch && !commandMatch) continue;
    found.push({
      pid: row.pid,
      parentPid: row.parentPid,
      started: row.started,
      command: row.command,
      cwd: row.cwd,
      matchedBy: cwdMatch ? 'cwd' : 'command',
    });
  }
  return found.sort((a, b) => a.pid - b.pid);
}

export function createStrayProcessFinder(platform: NodeJS.Platform = process.platform) {
  let snapshot: Promise<StrayProcessSnapshotRow[]> | undefined;
  return (roots: readonly string[], options: Omit<FindStrayProcessesOptions, 'snapshot' | 'platform'> = {}) => {
    snapshot ??= readStrayProcessSnapshot(platform);
    return findStrayProcesses(roots, { ...options, platform, snapshot });
  };
}

export async function stopStrayProcesses(
  roots: readonly string[],
  options: Omit<FindStrayProcessesOptions, 'snapshot'> = {},
): Promise<ArchiveStrayProcess[]> {
  const found = await findStrayProcesses(roots, options);
  if (found.length === 0) return [];
  const current = await findStrayProcesses(roots, options);
  const confirmed = found.filter(process => current.some(item => item.pid === process.pid && item.started === process.started));
  if (confirmed.length === 0) return [];
  await terminateProcessTrees(confirmed.map(process => process.pid), { timeoutMs: 30_000 });
  return confirmed;
}