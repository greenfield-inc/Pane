import { execFile } from 'child_process';
import { readFile } from 'fs/promises';
import { promisify } from 'util';
import { cLocaleEnv, isProcessAlive, readControllingTerminals } from '../utils/processTree';
import { readWindowsProcessTable } from '../utils/windowsProcessTable';
import type { ArchiveStrayProcess, FindStrayProcessesOptions } from './archiveStrayProcesses';

const execFileAsync = promisify(execFile);

export interface ArchiveProcessIdentity {
  pid: number;
  parent: number;
  /** `ps` lstart text on POSIX, CreationDate ticks on Windows; machine health compares this text. */
  started: string;
  /**
   * Linux only: `<boot_id>:<starttime>`, the start in clock ticks since boot from
   * `/proc/<pid>/stat`. lstart is boot time plus those ticks, and boot time moves
   * when the clock is stepped (WSL after host sleep, an NTP step), so a live
   * process's lstart can shift; this cannot. Absent where /proc can't be read.
   */
  kernelStart?: string;
}

export interface ArchiveProcessObservation extends ArchiveProcessIdentity {
  exited: boolean;
  /** POSIX: leads its session, as every PTY shell does (`ps` stat flag `s`). */
  sessionLeader?: boolean;
}

/**
 * Parent pid and start time (clock ticks since boot) from a `/proc/<pid>/stat` line.
 * The command name sits in parentheses and may itself hold spaces and `)`, so the
 * fields are counted from the last `)`.
 */
export function parseProcStat(text: string): { parent: number; startTicks: string } | undefined {
  const close = text.lastIndexOf(')');
  if (close < 0) return undefined;
  // fields[0] is field 3 (state), so field 4 (ppid) is fields[1] and field 22 (starttime) is fields[19].
  const fields = text.slice(close + 1).trim().split(/\s+/u);
  const parent = fields[1] ?? '';
  const startTicks = fields[19] ?? '';
  if (!/^\d+$/u.test(parent) || !/^\d+$/u.test(startTicks)) return undefined;
  return { parent: Number(parent), startTicks };
}

const PROC_READ_BATCH = 64;

/**
 * Linux: add each row's clock-independent start (`kernelStart`). A row whose /proc
 * entry can't be read, or names another parent (its pid was reused, or it was
 * reparented, since `ps` ran), keeps only its lstart text.
 */
export async function attachKernelStarts(
  records: ArchiveProcessObservation[],
  read: (path: string) => Promise<string> = path => readFile(path, 'utf8'),
): Promise<void> {
  let boot: string;
  try { boot = (await read('/proc/sys/kernel/random/boot_id')).trim(); } catch { return; }
  if (!boot) return;
  for (let index = 0; index < records.length; index += PROC_READ_BATCH) {
    await Promise.all(records.slice(index, index + PROC_READ_BATCH).map(async record => {
      try {
        const stat = parseProcStat(await read(`/proc/${record.pid}/stat`));
        if (stat && stat.parent === record.parent) record.kernelStart = `${boot}:${stat.startTicks}`;
      } catch { /* exited since ps ran, or /proc is hidden: lstart still identifies it */ }
    }));
  }
}

/** A failed snapshot must never be interpreted as an empty process table. */
export async function readArchiveProcesses(): Promise<ArchiveProcessObservation[]> {
  if (process.platform === 'win32') {
    try {
      // CIM reports microseconds, and identities saved from it are compared as text.
      return (await readWindowsProcessTable(5000)).flatMap(({ pid, parentPid, born }) =>
        born === undefined ? [] : [{ pid, parent: parentPid, started: String(born - born % 10n), exited: false }]);
    } catch (error) {
      console.warn('[ArchiveProcessTracker] native_snapshot_failed:', error);
    }
  }
  // LC_ALL=C: lstart is compared as text with machine health's process table, and other locales reorder it.
  const options = { encoding: 'utf8' as const, timeout: 30_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' }, windowsHide: true };
  const { stdout } = process.platform === 'win32'
    ? await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference = "Stop"; Get-CimInstance Win32_Process | ForEach-Object { if ($_.CreationDate) { [long]$ticks = $_.CreationDate.ToUniversalTime().Ticks; $birth = ($ticks - ($ticks % [long]10)).ToString(); "$($_.ProcessId) $($_.ParentProcessId) $birth" } }'], options)
    : await execFileAsync('ps', ['-Ao', 'pid=,ppid=,lstart=,stat='], { ...options, env: cLocaleEnv() });
  const records = stdout.split('\n').filter(line => line.trim()).map(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/u.exec(line);
    if (!match) throw new Error('Cannot parse the process identity snapshot');
    const record: ArchiveProcessObservation = { pid: Number(match[1]), parent: Number(match[2]), started: match[3], exited: false };
    return record;
  }).map(record => {
    // Zombies cannot write files. POSIX state is not part of lifetime identity.
    if (process.platform !== 'win32') {
      const state = record.started.split(/\s+/u).pop() ?? '';
      record.started = record.started.slice(0, -(state.length)).trim();
      record.exited = state.startsWith('Z');
      if (state.includes('s')) record.sessionLeader = true;
    }
    return record;
  });
  if (process.platform === 'linux') await attachKernelStarts(records);
  return records;
}

type Lifetime = Pick<ArchiveProcessIdentity, 'started' | 'kernelStart'>;

/**
 * Whether two observations of one pid are the same process rather than a reused pid.
 * When both carry a kernel start it decides, since lstart text can shift under a
 * clock step; otherwise (macOS, Windows, /proc unreadable, an identity saved before
 * kernel starts were read, or one machine health passed) the start text must match.
 */
function sameLifetime(a: Lifetime, b: Lifetime): boolean {
  if (a.kernelStart !== undefined && b.kernelStart !== undefined) return a.kernelStart === b.kernelStart;
  return a.started === b.started;
}

/** Escalate only freshly matched lifetimes; never taskkill /T or signal a group
 * whose membership may now belong to a different process. */
async function terminateArchiveProcesses(identities: readonly ArchiveProcessIdentity[]): Promise<void> {
  if (identities.length === 0) return;
  if (process.platform === 'win32') {
    const records = identities.map(identity => {
      if (!Number.isSafeInteger(identity.pid) || identity.pid <= 0 || !/^\d+$/u.test(identity.started)) {
        throw new Error('Invalid persisted Windows process identity');
      }
      return `@{Pid=${identity.pid};Started='${identity.started}'}`;
    }).join(',');
    // Opening Handle pins the Windows process object before comparing its birth
    // time. Kill uses that handle, not a later lookup of a potentially reused PID.
    await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      `@(${records}) | ForEach-Object { try { $p = [Diagnostics.Process]::GetProcessById($_.Pid); $null = $p.Handle; [long]$ticks = $p.StartTime.ToUniversalTime().Ticks; if (($ticks - ($ticks % [long]10)).ToString() -eq $_.Started) { $p.Kill() } } catch { } finally { if ($p) { $p.Dispose(); $p = $null } } }`],
    { timeout: 5000, maxBuffer: 1024 * 1024, windowsHide: true });
    return;
  }
  // POSIX exposes no portable process handle: re-read immediately before each
  // signal, and never signal a changed/missing identity or an entire PID group.
  for (const identity of identities) {
    const current = (await readArchiveProcesses()).find(item => item.pid === identity.pid);
    if (!current || current.exited || !sameLifetime(current, identity)) continue;
    try { process.kill(identity.pid, 'SIGKILL'); } catch { /* verification retains survivors */ }
  }
}

export interface StopProcessDeps {
  read?: () => Promise<ArchiveProcessObservation[]>;
  signal?: (pid: number) => void;
  terminate?: (identities: readonly ArchiveProcessIdentity[]) => Promise<void>;
  graceMs?: number;
}

/**
 * Stops processes the person chose: asks each to quit (SIGTERM) where the OS has that,
 * waits, then force-stops what is left. Every signal goes only to a pid whose start
 * time still matches, so a reused pid is never hit. Resolves with those still running.
 */
export async function stopProcessIdentities<Identity extends { pid: number } & Lifetime>(identities: readonly Identity[], deps: StopProcessDeps = {}): Promise<Identity[]> {
  const read = deps.read ?? readArchiveProcesses;
  const matching = async () => {
    const table = await read();
    return identities.filter(identity => table.some(row => row.pid === identity.pid && sameLifetime(row, identity) && !row.exited));
  };
  if (process.platform !== 'win32') {
    const signal = deps.signal ?? ((pid: number) => process.kill(pid, 'SIGTERM'));
    for (const identity of await matching()) {
      try { signal(identity.pid); } catch { /* already gone */ }
    }
    await new Promise(resolve => setTimeout(resolve, deps.graceMs ?? 3000));
  }
  const left = await matching();
  if (left.length > 0) await (deps.terminate ?? terminateArchiveProcesses)(left.map(identity => ({ ...identity, parent: 0 })));
  return matching();
}

/** Persist before retiring manager maps. Retained identities survive restart;
 * unresolved processes block all filesystem cleanup and are retried explicitly. */
export class ArchiveProcessTracker {
  constructor(
    private identities: ArchiveProcessIdentity[],
    private save: (identities: ArchiveProcessIdentity[]) => void,
    private read = readArchiveProcesses,
    private terminate = terminateArchiveProcesses,
    private readTerminals = readControllingTerminals,
  ) {}

  /** Tracked identities not yet confirmed gone. */
  get processes(): readonly ArchiveProcessIdentity[] {
    return this.identities;
  }

  async capture(roots: readonly number[]): Promise<void> {
    if (roots.length === 0) return;
    const table = await this.read();
    const selected = new Set(roots.filter(pid => Number.isInteger(pid) && pid > 0));
    for (const pid of selected) {
      if (!table.some(record => record.pid === pid) && isProcessAlive(pid)) {
        throw new Error(`Cannot establish process identity for PID ${pid}`);
      }
    }
    // A worker that double-forks away from the terminal's shell (prompt
    // helpers like gitstatusd, an agent's MCP server whose parent exited) is
    // reparented to init and no longer a descendant, but it keeps the shell's
    // controlling terminal. Only here, while Pane still holds the PTY, does
    // that terminal name one session: refresh and escalation never match by
    // terminal, since a closed PTY's name can be reused. Only a root that
    // leads its terminal's session (a PTY shell) qualifies: any other child of
    // Pane inherits whatever terminal launched Pane, such as a developer's.
    // Terminal names are slow to read, so they are read only for such a root.
    const leaders = table.filter(record => selected.has(record.pid) && record.sessionLeader);
    const terminals = leaders.length > 0 ? await this.readTerminals() : new Map<number, string>();
    for (const root of leaders) {
      const tty = terminals.get(root.pid);
      if (!tty) continue;
      for (const record of table) {
        if (terminals.get(record.pid) === tty && Date.parse(root.started) <= Date.parse(record.started)) selected.add(record.pid);
      }
    }
    this.captureTable(table, selected);
  }

  async captureStrays(
    roots: readonly string[],
    find: (roots: readonly string[], options?: FindStrayProcessesOptions) => Promise<ArchiveStrayProcess[]>,
  ): Promise<void> {
    if (roots.length === 0) return;
    const strays = await find(roots);
    if (strays.length === 0) return;
    const table = await this.read();
    const observed = new Map(table.map(record => [record.pid, record]));
    const known = new Set(this.identities.map(identity => identity.pid));
    const selected = new Set<number>();
    for (const stray of strays) {
      const record = observed.get(stray.pid);
      if (record && !record.exited && !known.has(record.pid) && record.started === stray.started) selected.add(record.pid);
    }
    if (selected.size > 0) this.captureTable(table, selected);
  }

  private captureTable(table: ArchiveProcessObservation[], selected: Set<number>): void {
    const observed = new Map(table.map(record => [record.pid, record]));
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const record of table) {
        if (!selected.has(record.parent) || selected.has(record.pid)) continue;
        const parent = observed.get(record.parent);
        // Windows retains a dead parent's PID; a newer process with that PID
        // is not this child's parent. Both values came from the same snapshot.
        const validEdge = parent && (process.platform === 'win32'
          ? BigInt(parent.started) <= BigInt(record.started)
          : Date.parse(parent.started) <= Date.parse(record.started));
        if (validEdge) {
          selected.add(record.pid);
          expanded = true;
        }
      }
    }
    for (const record of table.filter(item => selected.has(item.pid) && !item.exited)) {
      if (!this.identities.some(item => item.pid === record.pid && sameLifetime(item, record))) {
        this.identities.push(record);
      }
    }
    this.save(this.identities);
  }

  /** Observe descendants without adopting a reused root PID. */
  async refresh(): Promise<void> {
    if (this.identities.length === 0) return;
    const table = await this.read();
    const matching = this.identities.filter(identity => table.some(item =>
      item.pid === identity.pid && sameLifetime(item, identity) && !item.exited));
    this.captureTable(table, new Set(matching.map(identity => identity.pid)));
  }

  async terminateSurvivors(): Promise<void> {
    if (this.identities.length === 0) return;
    const table = await this.read();
    const matching = this.identities.filter(identity => table.some(item =>
      item.pid === identity.pid && sameLifetime(item, identity) && !item.exited));
    // Include children born since capture while a known parent still exists.
    this.captureTable(table, new Set(matching.map(identity => identity.pid)));
    const survivors = this.identities.filter(identity => table.some(item =>
      item.pid === identity.pid && sameLifetime(item, identity) && !item.exited));
    await this.terminate([...survivors].reverse());
  }

  async verifyExited(timeoutMs = 2000): Promise<void> {
    if (this.identities.length === 0) return;
    const deadline = Date.now() + timeoutMs;
    do {
      const table = await this.read();
      this.identities = this.identities.filter(identity => {
        const current = table.find(record => record.pid === identity.pid);
        if (current?.exited) return false;
        if (!current && isProcessAlive(identity.pid)) return true;
        return current !== undefined && sameLifetime(current, identity);
      });
      if (this.identities.length === 0 || Date.now() >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (this.identities.length > 0);
    this.save(this.identities);
    if (this.identities.length > 0) {
      throw new Error(`Archive teardown still has known processes running (PIDs ${this.identities.map(item => item.pid).join(', ')}). Retry cleanup retries confirmed process identities; close any processes that cannot be terminated.`);
    }
  }
}
