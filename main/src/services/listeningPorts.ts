import { execFile } from 'child_process';
import fs from 'fs/promises';
import http from 'http';
import os from 'os';
import path from 'path';
import { readTunnelListeners } from '../daemon/client/portTunnel';
import { readProcessTable, type ProcessTableRow } from '../utils/processTree';
import { resolveAgentTypeFromExecutablePath, resolveAgentTypeFromProcessName } from './agents/agentIdentity';
import {
  LISTENING_PORT_GROUP_ORDER,
  type ListeningPort,
  type ListeningPortGroup,
  type ListeningPortKind,
  type ListeningPortsSnapshot,
  PORTS_QUIET_INTERVAL_MS,
} from '../../../shared/types/listeningPorts';
import { isPortInRanges, type PortProbeSettings } from '../../../shared/types/portProbes';

/**
 * How often the gate below is checked, so how long a new server waits to be listed while agents
 * stream. Each read costs about 55 ms of CPU on macOS, so this caps reads at about 1% of a core.
 */
const POLL_INTERVAL_MS = 6_000;
/**
 * A server started by a terminal or agent is announced by output: its logs, the agent's turn, or
 * its terminal exiting. Reading the socket table costs about 55 ms of CPU on macOS, so it is read
 * at a poll only after new output, or while output came within this window, since a server can
 * bind after its last line. Reads continue one poll past it, so the last one comes at least this
 * long after the output. A server that binds later is listed at the next output or when a list
 * asks; with no output, ports are read once a minute (PORTS_QUIET_INTERVAL_MS) only while `watched`.
 */
const ACTIVE_WINDOW_MS = 10_000;
/** A socket read slower than this share of the interval stretches the interval, so polling stays cheap. */
const MAX_POLL_DUTY = 0.1;
const READ_TIMEOUT_MS = 5_000;
const WEB_PROBE_TIMEOUT_MS = 500;
/**
 * A port that accepts but does not answer in time may be a dev server busy
 * with its first request (next dev compiles the page), so it is asked again
 * on later polls, this many times.
 */
const SILENT_PORT_RETRIES = 10;
/** Longest program name listed on Linux, where a command line can run to 128 KiB. */
const MAX_LINUX_PROCESS_NAME = 64;
/** Relays that exit after their first connection; probing one would end it. */
const ONE_SHOT_LISTENERS = new Set(['nc', 'ncat', 'netcat', 'socat']);

interface TerminalPane {
  /** A terminal's PTY or a chat tab's agent process; everything it starts descends from it. */
  pid: number;
  sessionId: string;
  paneName: string;
}

export interface ListeningPortMonitorOptions {
  /** Root of Pane's own process tree. */
  panePid?: number;
  terminalPanes(): TerminalPane[];
  /** When any terminal or agent last printed, in ms since the epoch. Absent: read every poll. */
  lastOutputAt?(): number;
  /**
   * Whether a client is receiving live port changes. While one is and output is quiet, ports are
   * read once a minute, which finds ports opened outside Pane; otherwise only output and
   * `refresh` read them. Absent: always.
   */
  watched?(): boolean;
  /**
   * Whether ports are probed for HTTP, and which never are; read at every read. An unprobed port
   * is still listed, as `tcp` with `unprobed`, and nothing connects to it. Absent: probe every port.
   */
  probes?(): PortProbeSettings;
  onChange?(snapshot: ListeningPortsSnapshot): void;
}

export interface ListeningPortMonitor {
  /** Reads the host's listening ports now and returns the new list. */
  refresh(): Promise<ListeningPortsSnapshot>;
  /** The list from the last read, without reading again. */
  snapshot(): ListeningPortsSnapshot;
  /** Refreshes at 6 s polls while terminals or agents print and just after, else every minute while watched, and less often when a read is slow, until `stop`. */
  start(): void;
  stop(): void;
  /** Stops polling while paused (nobody is looking); unpausing reads at once and polls again. `refresh` still reads. */
  setPaused(paused: boolean): void;
  isPaused(): boolean;
}

interface ListeningSocket {
  port: number;
  pid: number | null;
  process: string;
}

interface Owner {
  group: ListeningPortGroup;
  /** Set when the socket table did not name the program (Windows `netstat`). */
  process?: string;
  sessionId?: string;
  paneName?: string;
}

interface ClassifiedOwner {
  owner: Owner;
  /** Relays that exit on connect, or CLI agents' own internal listeners (probing writes TLS errors to their PTY or labels internal RPC ports web). */
  skipProbe: boolean;
}

/**
 * Lists every listening TCP port on this machine, except Pane's port tunnels, with the
 * process that owns it, which group that process belongs to, and whether the port speaks HTTP,
 * unless `probes` keeps it from asking.
 */
export function createListeningPortMonitor(options: ListeningPortMonitorOptions): ListeningPortMonitor {
  const panePid = options.panePid ?? process.pid;
  // Ownership never changes for a running process, and a port keeps its kind
  // once it answers, so both are remembered while the listener lives.
  const owners = new Map<string, ClassifiedOwner>();
  const kinds = new Map<string, { kind: ListeningPortKind; retriesLeft: number }>();
  let current: ListeningPortsSnapshot = { host: os.hostname(), ports: [] };
  let inFlight: Promise<ListeningPortsSnapshot> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let paused = false;
  // Only the socket read paces polling: probes wait on other programs, and
  // the process table is read only when a new owner appears.
  let socketReadMs = 0;
  let lastReadAt = 0;

  const read = async (): Promise<ListeningPortsSnapshot> => {
    const readStartedAt = Date.now();
    lastReadAt = readStartedAt;
    const allSockets = await readListeningSockets();
    socketReadMs = Date.now() - readStartedAt;
    // A remote desktop's tunnel listeners mirror another host's ports; listing them would let
    // desktops mirror each other's mirrors. Read after the sockets, so a tunnel that was
    // listening by then has recorded its port.
    const tunnels = await readTunnelListeners();
    const sockets = allSockets.filter(socket => socket.pid === null || !tunnels.get(socket.pid)?.has(socket.port));
    const key = (socket: ListeningSocket) => `${socket.port}:${socket.pid ?? ''}:${socket.process}`;
    const unknownOwners = sockets.filter(socket => !owners.has(key(socket)));
    const provisional = new Map<string, ClassifiedOwner>();
    const terminalPanes = options.terminalPanes();
    if (unknownOwners.length > 0) {
      const table = await readProcessTable();
      const terminals = new Map(terminalPanes.map(terminal => [terminal.pid, terminal]));
      // An empty table means the read failed: use the answer once and ask again next poll.
      const target = table.length > 0 ? owners : provisional;
      for (const socket of unknownOwners) target.set(key(socket), classify(socket, table, terminals, panePid));
    }
    // SAFETY: every live socket was classified above.
    const classifiedOf = (socket: ListeningSocket) => (owners.get(key(socket)) ?? provisional.get(key(socket)))!;
    const probes = options.probes?.() ?? { enabled: true, excluded: [] };
    const unprobed = new Set(sockets.filter(socket => !probes.enabled || isPortInRanges(socket.port, probes.excluded)).map(key));
    // Forget what an unprobed port answered before, so it is probed afresh once allowed again.
    for (const skipped of unprobed) kinds.delete(skipped);
    await Promise.all(sockets.filter(socket => !unprobed.has(key(socket)) && (kinds.get(key(socket))?.retriesLeft ?? 1) > 0).map(async socket => {
      const { owner, skipProbe } = classifiedOf(socket);
      if (skipProbe) {
        kinds.set(key(socket), { kind: 'tcp', retriesLeft: 0 });
        return;
      }
      // Windows netstat names no program; if the process-table read failed, wait for the next poll
      // rather than probing a one-shot relay or agent listener blind.
      if (provisional.has(key(socket)) && !(owner.process || socket.process)) {
        kinds.set(key(socket), { kind: 'tcp', retriesLeft: 1 });
        return;
      }
      const answer = await probe(socket.port);
      const previous = kinds.get(key(socket));
      const retriesLeft = answer !== 'silent' ? 0 : previous ? previous.retriesLeft - 1 : SILENT_PORT_RETRIES;
      kinds.set(key(socket), { kind: answer === 'web' ? 'web' : 'tcp', retriesLeft });
    }));

    const live = new Set(sockets.map(key));
    for (const cached of [...owners.keys()]) if (!live.has(cached)) owners.delete(cached);
    for (const cached of [...kinds.keys()]) if (!live.has(cached)) kinds.delete(cached);

    // Pane names can change while a server runs, so they are read every poll;
    // a Pane whose terminals are gone keeps the name it had.
    const paneNames = new Map(terminalPanes.map(terminal => [terminal.sessionId, terminal.paneName]));
    const ports = sockets.map((socket): ListeningPort => {
      const { owner } = classifiedOf(socket);
      // SAFETY: every live socket was probed above, unless it is unprobed.
      const port: ListeningPort = unprobed.has(key(socket))
        ? { ...socket, ...owner, kind: 'tcp', unprobed: true }
        : { ...socket, ...owner, kind: kinds.get(key(socket))!.kind };
      const currentName = owner.sessionId === undefined ? undefined : paneNames.get(owner.sessionId);
      if (currentName !== undefined) port.paneName = currentName;
      return port;
    });
    ports.sort((a, b) =>
      LISTENING_PORT_GROUP_ORDER.indexOf(a.group) - LISTENING_PORT_GROUP_ORDER.indexOf(b.group) || a.port - b.port);
    return { host: os.hostname(), ports };
  };

  const refresh = (): Promise<ListeningPortsSnapshot> => {
    inFlight ??= read().then(next => {
      if (JSON.stringify(next) !== JSON.stringify(current)) {
        current = next;
        options.onChange?.(current);
      }
      return current;
    }).finally(() => { inFlight = null; });
    return inFlight;
  };

  const due = () => {
    const now = Date.now();
    const outputAt = options.lastOutputAt?.() ?? now;
    if (outputAt >= lastReadAt || now - outputAt < ACTIVE_WINDOW_MS + POLL_INTERVAL_MS) return true;
    return now - lastReadAt >= PORTS_QUIET_INTERVAL_MS && (options.watched?.() ?? true);
  };

  const nextDelay = () => Math.max(POLL_INTERVAL_MS, socketReadMs / MAX_POLL_DUTY);
  const schedule = (delayMs: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void Promise.resolve().then(() => (due() ? refresh() : current)).catch(error => {
        console.warn('[ListeningPorts] refresh_failed:', error);
      }).finally(() => {
        if (running && !paused && !timer) schedule(nextDelay());
      });
    }, delayMs);
    timer.unref?.();
  };

  return {
    refresh,
    snapshot: () => current,
    start() {
      if (running) return;
      running = true;
      if (!paused) schedule(0);
    },
    stop() {
      running = false;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    setPaused(next) {
      if (next === paused) return;
      paused = next;
      if (timer) clearTimeout(timer);
      timer = null;
      if (paused || !running) return;
      // Back from away: list what started meanwhile now, then poll as before.
      void refresh().catch(error => {
        console.warn('[ListeningPorts] refresh_failed:', error);
      }).finally(() => {
        if (running && !paused && !timer) schedule(nextDelay());
      });
    },
    isPaused: () => paused,
  };
}

function classify(
  socket: ListeningSocket,
  table: ProcessTableRow[],
  terminals: Map<number, TerminalPane>,
  panePid: number,
): ClassifiedOwner {
  if (socket.pid === null) return { owner: { group: 'system' }, skipProbe: isUnprobedProcess(socket.process) };
  const rows = new Map(table.map(row => [row.pid, row]));
  const row = rows.get(socket.pid);
  const named = socket.process || !row ? {} : { process: path.win32.basename(row.executable).replace(/\.exe$/iu, '') };
  const skipProbe = isUnprobedProcess(named.process ?? socket.process, row?.executable);
  // Walk up from the owner: the nearest terminal or Pane ancestor decides.
  // Terminals descend from Pane, so a terminal is always reached first.
  const seen = new Set<number>();
  for (let pid: number | undefined = socket.pid; pid !== undefined && pid > 0 && !seen.has(pid); pid = rows.get(pid)?.parentPid) {
    seen.add(pid);
    const terminal = terminals.get(pid);
    if (terminal) {
      return {
        owner: { ...named, group: 'pane-terminal', sessionId: terminal.sessionId, paneName: terminal.paneName },
        skipProbe,
      };
    }
    if (pid === panePid) return { owner: { ...named, group: 'pane' }, skipProbe };
  }
  return { owner: { ...named, group: row && isSystemProcess(row) ? 'system' : 'other' }, skipProbe };
}

function isUnprobedProcess(processName: string, executable?: string): boolean {
  return ONE_SHOT_LISTENERS.has(processName)
    || resolveAgentTypeFromProcessName(processName) !== undefined
    || resolveAgentTypeFromExecutablePath(executable) !== undefined;
}

/** An OS service: another user's process, or a program shipped with the OS. */
function isSystemProcess(row: ProcessTableRow): boolean {
  if (row.uid !== null && row.uid !== process.getuid?.()) return true;
  if (process.platform === 'darwin') return row.executable.startsWith('/System/') || row.executable.startsWith('/usr/libexec/');
  if (process.platform === 'win32') {
    const systemRoot = (process.env.SystemRoot ?? 'C:\\Windows').toLowerCase() + path.win32.sep;
    return row.pid <= 4 || !path.win32.isAbsolute(row.executable) || row.executable.toLowerCase().startsWith(systemRoot);
  }
  return false;
}

/**
 * `web` when the port answers an HTTP request with any status within 500 ms,
 * `silent` when it accepts and says nothing in that time, else `tcp`.
 */
function probe(port: number): Promise<ListeningPortKind | 'silent'> {
  return new Promise(resolve => {
    // `localhost` by name: a dev server may bind only IPv6 loopback, and
    // Node tries both address families.
    const request = http.request({ method: 'HEAD', host: 'localhost', port, path: '/' }, () => finish('web'));
    // An absolute deadline: a socket timeout restarts on every byte, so a
    // port that trickles bytes would hold the poll open forever.
    const deadline = setTimeout(() => finish('silent'), WEB_PROBE_TIMEOUT_MS);
    const finish = (answer: ListeningPortKind | 'silent') => {
      clearTimeout(deadline);
      resolve(answer);
      request.destroy();
    };
    request.on('error', () => finish('tcp'));
    request.end();
  });
}

/** One entry per listening port, from the platform's socket table. */
async function readListeningSockets(): Promise<ListeningSocket[]> {
  const sockets = process.platform === 'win32'
    ? await readWindowsSockets()
    : process.platform === 'darwin'
      ? await readLsofSockets()
      : await readSsSockets();
  const byPort = new Map<number, ListeningSocket>();
  for (const socket of sockets) {
    if (Number.isInteger(socket.port) && socket.port > 0 && !byPort.has(socket.port)) byPort.set(socket.port, socket);
  }
  return [...byPort.values()];
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { encoding: 'utf8', timeout: READ_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      // lsof exits 1 when nothing matches, or when it could not read every process; its output is still the answer.
      if (error && error.code !== 1) reject(error);
      else resolve(stdout);
    });
  });
}

function portOf(address: string): number {
  return Number.parseInt(address.slice(address.lastIndexOf(':') + 1), 10);
}

/** macOS: `lsof -F` prints one field per line: p<pid>, c<command>, n<address>. */
async function readLsofSockets(): Promise<ListeningSocket[]> {
  const stdout = await run('lsof', ['-nP', '+c', '0', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn']);
  const sockets: ListeningSocket[] = [];
  let pid: number | null = null;
  let command = '';
  for (const line of stdout.split('\n')) {
    const value = line.slice(1);
    if (line.startsWith('p')) pid = Number.parseInt(value, 10);
    else if (line.startsWith('c')) command = value;
    else if (line.startsWith('n')) sockets.push({ port: portOf(value), pid, process: command });
  }
  return sockets;
}

/**
 * Linux: `ss` names the owner only for this user's processes; others list with no pid.
 * It gives the main thread's name, which a program may rename (Node calls it MainThread).
 */
async function readSsSockets(): Promise<ListeningSocket[]> {
  const stdout = await run('ss', ['-Hltnp']);
  const sockets: Promise<ListeningSocket>[] = [];
  for (const line of stdout.split('\n')) {
    const fields = line.trim().split(/\s+/u);
    if (fields.length < 4) continue;
    const owner = /users:\(\("([^"]*)",pid=(\d+)/u.exec(line);
    const pid = owner ? Number.parseInt(owner[2], 10) : null;
    const threadName = owner?.[1] ?? '';
    sockets.push((pid === null ? Promise.resolve(threadName) : programName(pid, threadName))
      .then(name => ({ port: portOf(fields[3]), pid, process: name })));
  }
  return Promise.all(sockets);
}

/**
 * The thread name, unless the program renamed its thread: then the base name of the command
 * line's first word, cut to MAX_LINUX_PROCESS_NAME characters. A thread starts with its
 * executable's name, cut to 15 characters, and a program that sets its title rewrites both
 * the thread name and the command line. So a thread name that starts either the command
 * line's first word, its base name or the executable's name is kept.
 */
async function programName(pid: number, threadName: string): Promise<string> {
  const [executable, commandLine] = await Promise.all([
    fs.readlink(`/proc/${pid}/exe`).then(target => path.basename(target.replace(/ \(deleted\)$/u, '')), () => ''),
    fs.readFile(`/proc/${pid}/cmdline`, 'utf8').then(text => text.split('\0')[0], () => ''),
  ]);
  const startedAs = [commandLine, path.basename(commandLine), executable].filter(Boolean);
  if (startedAs.length === 0 || startedAs.some(name => name.startsWith(threadName))) return threadName;
  return (path.basename(commandLine) || executable).slice(0, MAX_LINUX_PROCESS_NAME);
}

/**
 * Windows: `netstat` starts in milliseconds where PowerShell takes over a
 * second. It names no program; the process table supplies that for new pids.
 * A listening socket's remote address is all zeros, which holds in every
 * Windows language, unlike the localized state column.
 */
async function readWindowsSockets(): Promise<ListeningSocket[]> {
  const stdout = (await Promise.all([run('netstat', ['-ano', '-p', 'TCP']), run('netstat', ['-ano', '-p', 'TCPv6'])])).join('\n');
  const sockets: ListeningSocket[] = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const [proto, local, remote, , pid] = line.trim().split(/\s+/u);
    if (proto !== 'TCP' || (remote !== '0.0.0.0:0' && remote !== '[::]:0') || !pid) continue;
    sockets.push({ port: portOf(local), pid: Number.parseInt(pid, 10), process: '' });
  }
  return sockets;
}
