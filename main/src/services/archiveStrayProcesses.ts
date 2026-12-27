import { execFile } from 'child_process';
import { readdir, readFile, readlink, realpath } from 'fs/promises';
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
  args?: readonly string[];
  cwd?: string;
}

export interface FindStrayProcessesOptions {
  excludePids?: readonly number[];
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

export function summarizeStrayProcess(process: ArchiveStrayProcess): ArchiveStrayProcessSummary {
  return {
    pid: process.pid,
    command: process.command,
    cwd: process.cwd,
    matchedBy: process.matchedBy,
  };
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

interface CommandToken {
  value: string;
  quoted: boolean;
  operator?: boolean;
}

interface TokenizeOptions {
  shellOperators?: boolean;
}

interface FlattenedPathCandidate {
  value: string;
  end: number;
  quoted: boolean;
}

function shellOperatorAt(command: string, index: number): string | undefined {
  const pair = command.slice(index, index + 2);
  if (pair === '&&' || pair === '||') return pair;
  const char = command[index];
  return char === ';' || char === '|' || char === '&' ? char : undefined;
}

function isShellOperator(value: string): boolean {
  return /^(?:&&|\|\||[;|&<>])/u.test(value);
}

function isPlainFilesystemPath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith('\\\\');
}

function startsWithShellCommand(value: string): boolean {
  return /^(?:cd|chdir|pushd|set-location|sl|push-location)(?:\s|$)/iu.test(value);
}

function shouldExpandCompoundToken(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || isPlainFilesystemPath(trimmed)) return false;
  return /(?:&&|\|\||[;|])/u.test(trimmed) || startsWithShellCommand(trimmed);
}

function tokenizePosixCommand(command: string, options: TokenizeOptions = {}): CommandToken[] {
  const tokens: CommandToken[] = [];
  let current = '';
  let started = false;
  let tokenQuoted = false;
  let quote: "'" | '"' | undefined;
  const pushCurrent = () => {
    if (!started) return;
    tokens.push({ value: current, quoted: tokenQuoted });
    current = '';
    started = false;
    tokenQuoted = false;
  };
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else current += char;
      started = true;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === '\\' && i + 1 < command.length && ['"', '\\', '$', '`', '\n'].includes(command[i + 1])) {
        i++;
        if (command[i] !== '\n') current += command[i];
      } else current += char;
      started = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
      tokenQuoted = true;
      continue;
    }
    if (options.shellOperators) {
      const operator = shellOperatorAt(command, i);
      if (operator) {
        pushCurrent();
        tokens.push({ value: operator, quoted: false, operator: true });
        i += operator.length - 1;
        continue;
      }
    }
    if (/\s/u.test(char)) {
      pushCurrent();
      continue;
    }
    current += char;
    started = true;
  }
  pushCurrent();
  return tokens;
}

function tokenizeWindowsCommand(command: string, options: TokenizeOptions = {}): CommandToken[] {
  const tokens: CommandToken[] = [];
  let current = '';
  let started = false;
  let quoted = false;
  let tokenQuoted = false;
  const pushCurrent = () => {
    if (!started) return;
    tokens.push({ value: current, quoted: tokenQuoted });
    current = '';
    started = false;
    tokenQuoted = false;
  };
  let i = 0;
  while (i < command.length) {
    const char = command[i];
    if (/\s/u.test(char)) {
      if (quoted) current += char;
      else pushCurrent();
      i++;
      continue;
    }
    if (char === '"') {
      quoted = !quoted;
      started = true;
      tokenQuoted = true;
      i++;
      continue;
    }
    if (options.shellOperators && !quoted) {
      const operator = shellOperatorAt(command, i);
      if (operator) {
        pushCurrent();
        tokens.push({ value: operator, quoted: false, operator: true });
        i += operator.length;
        continue;
      }
    }
    if (char === '\\') {
      let end = i;
      while (end < command.length && command[end] === '\\') end++;
      const count = end - i;
      if (command[end] === '"') {
        current += '\\'.repeat(Math.floor(count / 2));
        if (count % 2 === 1) {
          current += '"';
        } else {
          quoted = !quoted;
          tokenQuoted = true;
        }
        started = true;
        i = end + 1;
        continue;
      }
      current += '\\'.repeat(count);
      started = true;
      i = end;
      continue;
    }
    current += char;
    started = true;
    i++;
  }
  pushCurrent();
  return tokens;
}

function tokenizeCommand(
  command: string,
  platform: NodeJS.Platform,
  options: TokenizeOptions = {},
): CommandToken[] {
  return platform === 'win32'
    ? tokenizeWindowsCommand(command, options)
    : tokenizePosixCommand(command, options);
}

function commandPathKey(value: string, platform: NodeJS.Platform): string | undefined {
  if (platform === 'win32') {
    if (!isWindowsHostPath(value)) return undefined;
  } else if (!value.startsWith('/')) {
    return undefined;
  }
  return pathKey(value, platform);
}

function keyInsideRoots(key: string, rootKeys: readonly string[], platform: NodeJS.Platform): boolean {
  const separator = platform === 'win32' ? '\\' : '/';
  return rootKeys.some(rootKey => key === rootKey || key.startsWith(rootKey.endsWith(separator) ? rootKey : rootKey + separator));
}

function pathCandidateValues(value: string): string[] {
  const candidates = [value];
  for (let index = value.indexOf('='); index >= 0; index = value.indexOf('=', index + 1)) {
    const suffix = value.slice(index + 1);
    if (suffix) candidates.push(suffix);
  }
  return candidates;
}

function isShellBoundaryToken(token: CommandToken): boolean {
  return token.operator === true || isShellOperator(token.value);
}

function isPathContinuation(value: string, platform: NodeJS.Platform): boolean {
  if (!value || value.startsWith('/') || value.startsWith('-') || value.startsWith('\\')) return false;
  if (isWindowsHostPath(value) || isShellOperator(value)) return false;
  return platform === 'win32' ? /[\\/]/u.test(value) : value.includes('/');
}

function flattenedPathCandidates(
  tokens: readonly CommandToken[],
  platform: NodeJS.Platform,
): FlattenedPathCandidate[] {
  const candidates: FlattenedPathCandidate[] = [];
  for (let start = 0; start < tokens.length; start++) {
    const token = tokens[start];
    if (isShellBoundaryToken(token)) continue;
    for (const pathValue of pathCandidateValues(token.value)) {
      if (commandPathKey(pathValue, platform) === undefined) continue;
      let combined = pathValue;
      candidates.push({ value: combined, end: start, quoted: token.quoted });
      if (token.quoted) continue;
      for (let end = start + 1; end < tokens.length; end++) {
        const next = tokens[end];
        if (next.quoted || isShellBoundaryToken(next)) break;
        combined += ` ${next.value}`;
        candidates.push({ value: combined, end, quoted: false });
      }
    }
  }
  return candidates;
}

function compoundCommandReferencesRoot(
  value: string,
  root: NormalizedRoot,
  platform: NodeJS.Platform,
  depth: number,
): boolean {
  if (depth >= 4 || !shouldExpandCompoundToken(value)) return false;
  const inner = tokenizeCommand(value, platform, { shellOperators: true });
  if (inner.length === 1 && inner[0].value === value) return false;
  return flattenedCommandReferencesRoot(inner, root, platform, depth + 1);
}

function flattenedCommandReferencesRoot(
  tokens: readonly CommandToken[],
  root: NormalizedRoot,
  platform: NodeJS.Platform,
  depth = 0,
): boolean {
  for (const candidate of flattenedPathCandidates(tokens, platform)) {
    const key = commandPathKey(candidate.value, platform);
    if (!key || !keyInsideRoots(key, root.keys, platform)) continue;
    const last = tokens[candidate.end];
    if (!last.quoted) {
      const next = tokens[candidate.end + 1];
      if (next && !next.quoted && !isShellBoundaryToken(next) && isPathContinuation(next.value, platform)) {
        continue;
      }
    }
    return true;
  }
  if (depth >= 4) return false;
  for (const token of tokens) {
    if (compoundCommandReferencesRoot(token.value, root, platform, depth)) return true;
  }
  return false;
}

function exactArgumentsReferenceRoot(
  args: readonly string[],
  root: NormalizedRoot,
  platform: NodeJS.Platform,
): boolean {
  for (const arg of args) {
    for (const candidate of pathCandidateValues(arg)) {
      const key = commandPathKey(candidate, platform);
      if (key && keyInsideRoots(key, root.keys, platform)) return true;
    }
    if (compoundCommandReferencesRoot(arg, root, platform, 0)) return true;
  }
  return false;
}

function commandReferencesRoot(
  row: StrayProcessSnapshotRow,
  root: NormalizedRoot,
  platform: NodeJS.Platform,
): boolean {
  if (row.args !== undefined) return exactArgumentsReferenceRoot(row.args, root, platform);
  return flattenedCommandReferencesRoot(tokenizeCommand(row.command, platform), root, platform);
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

async function readLinuxArgvs(): Promise<Map<number, readonly string[]>> {
  const argvs = new Map<number, readonly string[]>();
  const entries = await readdir('/proc').catch((): string[] => []);
  await Promise.all(entries.filter(name => /^\d+$/u.test(name)).map(async name => {
    try {
      const cmdline = await readFile(`/proc/${name}/cmdline`, 'utf8');
      const args = cmdline.split('\0');
      if (args[args.length - 1] === '') args.pop();
      argvs.set(Number(name), args);
    } catch {
      // Another user's process, or it exited.
    }
  }));
  return argvs;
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
    '$rows = @(Get-CimInstance -Query "SELECT ProcessId,ParentProcessId,CreationDate,CommandLine FROM Win32_Process" | Where-Object { $_.CreationDate })',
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
  const [{ stdout }, cwds, argvs] = await Promise.all([
    execFileAsync('ps', ['-ww', '-Ao', 'pid=,ppid=,lstart=,args='], {
      encoding: 'utf8',
      timeout: SNAPSHOT_TIMEOUT_MS,
      maxBuffer: SNAPSHOT_MAX_BUFFER,
      env: cLocaleEnv(),
    }),
    readPosixCwds(platform),
    platform === 'linux' ? readLinuxArgvs() : Promise.resolve(new Map<number, readonly string[]>()),
  ]);
  return parsePosixSnapshot(stdout).map(row => {
    const result: StrayProcessSnapshotRow = { ...row };
    const cwd = cwds.get(row.pid);
    const args = argvs.get(row.pid);
    if (cwd) result.cwd = cwd;
    if (args !== undefined) result.args = args;
    return result;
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
    let cwdMatch = false;
    if (row.cwd !== undefined) {
      for (const root of normalized) {
        if (await pathInside(row.cwd, root, platform)) {
          cwdMatch = true;
          break;
        }
      }
    }
    const commandMatch = !cwdMatch && normalized.some(root => commandReferencesRoot(row, root, platform));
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