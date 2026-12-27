import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boundary, decodeBoundary } from './boundaryDecoder';
import type { BoundarySchema, JsonValue } from './boundaryDecoder';
import type { ParsedArgs } from './commands';
import { answeringRoute, invokeDaemon, invokeRemoteDaemon, PaneDaemonClientError, READ_ONLY_ACCESS_CODE, resolvePaneDirectory, routeLabel, type RemoteDaemonTarget, type RemoteRoute } from './daemonClient';
import { failureJson, RunpaneError } from './errors';

/**
 * Tailnet port where each joined machine's Pane serves workspaces. Pane reads PANE_WORKSPACES_PORT
 * to serve somewhere else (a development build beside an installed Pane), and so does runpane.
 */
function workspaceHttpsPort(): number {
  const port = Number(process.env.PANE_WORKSPACES_PORT);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 8443;
}
const TAILSCALE_TIMEOUT_MS = 3_000;
const PROBE_TIMEOUT_MS = 4_000;
const LOCAL_STATUS_TIMEOUT_MS = 1_500;
/** Longer than a status line's wait: without the saved computers, a name can mean the wrong one. */
const SAVED_COMPUTERS_TIMEOUT_MS = 15_000;
const REACH_LINE = 'Reach them: runpane workspace <machine> read|write|exec|<command>';
/** Listing probes other people's machines too; cap it on large tailnets, as the desktop app does. */
const MAX_PROBED_MACHINES = 64;

type MachineOs = 'macOS' | 'Windows' | 'Linux';

export interface TailnetMachine {
  /** What answers and follow-up commands call it. Where another computer has its name too, this is its `id`. */
  name: string;
  /** The name it shares with another computer. */
  sharedName?: string;
  /** What no other computer shares: its MagicDNS name, or else the id Pane saved it under. */
  id: string;
  /** The id Pane saved it under, for a computer saved in Pane. */
  computerId?: string;
  dnsName: string;
  /** `unknown` for a saved computer that has not said and does not answer now. */
  os: MachineOs | 'unknown';
  online: boolean;
  ips: string[];
  self: boolean;
  /** Tailscale login of the machine's owner. */
  owner: string;
  /** Signed in to this machine's own login. Other people's machines let in only who their visibility allows. */
  mine: boolean;
  /** A saved computer with a read-only pairing or an ownership exclusion gets no site queries. */
  excludeBrowser?: boolean;
  /** A computer saved in Pane: its routes in the order they are tried. A Tailscale machine Pane has not saved has none. */
  routes?: RemoteRoute[];
  /** Other names it answers to, lowercased: its Pane id, install id, relay id, and route host names. */
  aliases?: string[];
  /** The aliases no other computer can have: all but the name Pane saved and its Tailscale name. */
  ownIds?: string[];
  /** Every saved route is paired Read only, so this machine looks at that one and changes nothing there. */
  access?: 'read';
  /** Why a saved computer did not answer when runpane asked it, or can't be asked. */
  unreachable?: string;
  /** Pane here keeps its SSH tunnel, and Pane here is closed. */
  needsPaneHere?: boolean;
}

export type Tailnet =
  /**
   * `httpsCertificates` is the tailnet-wide setting that workspaces need on every machine. `savedUnread`
   * is why Pane here did not say which computers are saved in it, and `tailnetUnread` why Tailscale did
   * not say which are on your tailnet. Not installed or signed out, Tailscale reaches none, so nothing is missing.
   */
  | { ok: true; self: TailnetMachine; machines: TailnetMachine[]; httpsCertificates: boolean; savedUnread?: string; tailnetUnread?: string }
  | { ok: false; reason: string; fix: string; savedUnread?: string; tailnetUnread?: string };

const peerSchema = boundary.object({
  DNSName: boundary.string,
  OS: boundary.string,
  UserID: boundary.number,
  Online: boundary.optional(boundary.boolean),
  TailscaleIPs: boundary.optional(boundary.nullable(boundary.array(boundary.string))),
  Tags: boundary.optional(boundary.nullable(boundary.array(boundary.string))),
  ShareeNode: boundary.optional(boundary.boolean),
});
const statusSchema = boundary.object({
  BackendState: boundary.string,
  MagicDNSSuffix: boundary.optional(boundary.string),
  Self: boundary.optional(boundary.nullable(peerSchema)),
  Peer: boundary.optional(boundary.nullable(boundary.jsonObject)),
  User: boundary.optional(boundary.nullable(boundary.jsonObject)),
  CertDomains: boundary.optional(boundary.nullable(boundary.array(boundary.string))),
});
const userSchema = boundary.object({ LoginName: boundary.string });

const machineInfoSchema = boundary.object({
  hostname: boundary.string,
  os: boundary.enumeration('macOS', 'Windows', 'Linux'),
  isWsl: boundary.boolean,
  shell: boundary.string,
  homeDir: boundary.string,
  wslDistros: boundary.array(boundary.string),
});
type MachineInfo = ReturnType<typeof machineInfoSchema.decode>;
const readResultSchema = boundary.object({
  path: boundary.string,
  encoding: boundary.enumeration('utf8', 'base64'),
  content: boundary.string,
  bytes: boundary.number,
});
const writeResultSchema = boundary.object({ path: boundary.string, bytes: boundary.number });
const execResultSchema = boundary.object({
  os: boundary.enumeration('macOS', 'Windows', 'Linux'),
  shell: boundary.string,
  cwd: boundary.string,
  exitCode: boundary.nullable(boundary.number),
  signal: boundary.nullable(boundary.string),
  timedOut: boundary.boolean,
  stillRunning: boundary.optional(boundary.literal(true)),
  stdout: boundary.string,
  stderr: boundary.string,
});
const localStatusSchema = boundary.object({
  enabled: boundary.boolean,
  state: boundary.enumeration('on', 'off'),
  reason: boundary.optional(boundary.string),
  fix: boundary.optional(boundary.string),
  machineName: boundary.optional(boundary.string),
  url: boundary.optional(boundary.string),
});

/** This machine's phone access through Pane relay (`relay:status`): linked computers reach it the same way. */
const relayStatusSchema = boundary.object({
  enabled: boundary.boolean,
  phase: boundary.string,
  address: boundary.nullable(boundary.string),
  lastError: boundary.nullable(boundary.string),
  /** Absent from a Pane before it; set while the CA's certificate limit keeps new devices off the relay. */
  certificateLimit: boundary.optional(boundary.nullable(boundary.object({ until: boundary.string }))),
});

// ---------------------------------------------------------------- tailnet

/**
 * This machine and the other Mac, Windows, and Linux machines in its tailnet, from `tailscale status --json`:
 * the ones the desktop app's device switcher offers. Each machine decides who it lets in.
 */
export async function readTailnet(): Promise<Tailnet> {
  const unread = (reason: string, fix: string): Tailnet => ({ ok: false, reason, fix, tailnetUnread: reason });
  const output = await runTailscale(['status', '--json']);
  if (output === undefined) return unread(`Tailscale did not answer within ${TAILSCALE_TIMEOUT_MS / 1000} seconds`, 'Try again in a moment.');
  if (output === null) {
    return { ok: false, reason: 'Tailscale is not installed', fix: 'Install Tailscale from https://tailscale.com/download and sign in.' };
  }
  let status: ReturnType<typeof statusSchema.decode>;
  try {
    status = decodeBoundary(JSON.parse(output), statusSchema);
  } catch {
    return unread('Tailscale status could not be read', 'Update Tailscale.');
  }
  if (status.BackendState !== 'Running' || !status.Self) {
    return { ok: false, reason: 'Tailscale is signed out', fix: 'Open Tailscale and sign in.' };
  }
  const ownerId = status.Self.UserID;
  const users = status.User;
  const ownerOf = (peer: ReturnType<typeof peerSchema.decode>) => {
    const user = users?.[String(peer.UserID)];
    try {
      if (user !== undefined) return decodeBoundary(user, userSchema).LoginName;
    } catch {
      // Falls through to the numeric ID.
    }
    return `user ${peer.UserID}`;
  };
  const self = toMachine(status.Self, true, ownerOf(status.Self), true);
  const suffix = `.${(status.MagicDNSSuffix ?? status.Self.DNSName.replace(/\.$/, '').split('.').slice(1).join('.')).toLowerCase()}`;
  const machines = Object.values(status.Peer ?? {})
    .map(decodePeer)
    // Sharee nodes belong to people outside this tailnet whom a device was shared with.
    .filter((peer): peer is NonNullable<typeof peer> => Boolean(peer && !peer.Tags?.length && !peer.ShareeNode
      && peer.DNSName.replace(/\.$/, '').toLowerCase().endsWith(suffix)))
    .map((peer) => toMachine(peer, false, ownerOf(peer), peer.UserID === ownerId))
    .filter((machine): machine is TailnetMachine => machine !== null)
    .sort((left, right) => Number(right.mine) - Number(left.mine) || Number(right.online) - Number(left.online)
      || left.name.localeCompare(right.name));
  if (!self) return { ok: false, reason: `Tailscale reports an unsupported OS (${status.Self.OS})`, fix: 'Run Pane on macOS, Windows, or Linux.' };
  return { ok: true, self, machines, httpsCertificates: Boolean(status.CertDomains?.length) };
}

const TAILSCALE_OS_NAMES = new Map<string, MachineOs>([['macos', 'macOS'], ['windows', 'Windows'], ['linux', 'Linux']]);

function decodePeer(value: JsonValue): ReturnType<typeof peerSchema.decode> | null {
  try {
    return decodeBoundary(value, peerSchema);
  } catch {
    return null;
  }
}

function toMachine(peer: ReturnType<typeof peerSchema.decode>, self: boolean, owner: string, mine: boolean): TailnetMachine | null {
  const osName = TAILSCALE_OS_NAMES.get(peer.OS.toLowerCase());
  if (!osName) return null;
  const dnsName = peer.DNSName.replace(/\.$/, '');
  return { name: dnsName.split('.')[0], id: dnsName, dnsName, os: osName, online: self || peer.Online === true, ips: peer.TailscaleIPs ?? [], self, owner, mine };
}

/** What the Tailscale CLI prints; null where none is installed or it only fails, undefined when it does not answer in time. */
function runTailscale(args: string[]): Promise<string | null | undefined> {
  // Isolated test Panes (tests/isolatedPane.ts, D-288) see no Tailscale, as the app does (tailscaleSetup.ts).
  if (process.env.PANE_DISABLE_TAILSCALE === '1') return Promise.resolve(null);
  const candidates: Array<{ command: string; env?: NodeJS.ProcessEnv }> = [{ command: 'tailscale' }];
  if (process.platform === 'darwin') {
    for (const app of ['/Applications/Tailscale.app', path.join(os.homedir(), 'Applications', 'Tailscale.app')]) {
      candidates.push({ command: path.join(app, 'Contents', 'MacOS', 'Tailscale'), env: { ...process.env, TAILSCALE_BE_CLI: '1' } });
    }
  }
  if (process.platform === 'win32') {
    for (const directory of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]) {
      if (directory) candidates.push({ command: path.join(directory, 'Tailscale', 'tailscale.exe') });
    }
  }
  // Inside WSL, Tailscale runs on Windows; its CLI is on PATH through interop.
  if (process.platform === 'linux' && process.env.WSL_DISTRO_NAME) candidates.push({ command: 'tailscale.exe' });
  return candidates.reduce<Promise<string | null | undefined>>(async (found, candidate) => {
    const before = await found;
    return before ?? new Promise((resolve) => {
      execFile(candidate.command, args, { encoding: 'utf8', timeout: TAILSCALE_TIMEOUT_MS, env: candidate.env ?? process.env, windowsHide: true },
        (error, stdout) => resolve(!error || stdout ? stdout : error.killed ? undefined : before));
    });
  }, Promise.resolve(null));
}

// ---------------------------------------------------------------- machine selection

function osOf(platform: NodeJS.Platform): MachineOs {
  return platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : 'Linux';
}

/** Whether runpane runs on it. From WSL, Tailscale's own machine is the Windows computer around it, which is another one. */
export function runsHere(machine: TailnetMachine): boolean {
  return machine.self && machine.os === osOf(process.platform);
}

/** A machine's name with the id only it has, so an answer can't be taken for another computer's. */
function nameWithId(machine: TailnetMachine): string {
  return machine.name === machine.id ? machine.id : `${machine.name} (${machine.id})`;
}

/** A name as it is compared: in lower case, with dashes for spaces, without `.local`. */
function typedName(name: string): string {
  return name.trim().toLowerCase().replace(/\.$|\.local$/u, '').replace(/[\s_]+/gu, '-');
}

/** Every name and id it answers to. */
function namesOf(machine: TailnetMachine): Set<string> {
  return new Set([machine.name, machine.sharedName ?? '', machine.id, machine.dnsName, ...machine.ips, ...(machine.aliases ?? [])].map(typedName).filter(Boolean));
}

/** Calls each computer that shares its name by its id, so no answer or follow-up command can mean the other one. */
function namedApart(self: TailnetMachine, machines: readonly TailnetMachine[]): TailnetMachine[] {
  const names = new Map([self, ...machines].map((machine) => [machine, namesOf(machine)]));
  return machines.map((machine) => ([...names].some(([other, taken]) => other !== machine && taken.has(typedName(machine.name)))
    ? { ...machine, name: machine.id, sharedName: machine.name } : machine));
}

/** What this computer is called while Tailscale gives it no name. */
const THIS_COMPUTER = 'this computer';

const savedUnreadText = (why: string) => `Pane on this computer did not say which computers are saved in it (${why.replace(/\.$/u, '')})`;

/** Why the list may miss a computer, which can have any name on it too. */
export function listGap({ savedUnread, tailnetUnread }: Tailnet): string | undefined {
  return [savedUnread && savedUnreadText(savedUnread), tailnetUnread && `${tailnetUnread}, so the computers on your tailnet are unknown`].filter(Boolean).join(', and ') || undefined;
}

/**
 * The one machine called exactly this: its name, MagicDNS name, Tailscale IP, any id it is saved under
 * (Pane id, install id, relay id), or a route's host name. Anything else stops and lists the choices.
 * `gap` is listGap's answer: with one, only a name no other computer can have is certain.
 */
export function resolveMachine(query: string, machines: readonly TailnetMachine[], gap?: string): TailnetMachine {
  const wanted = typedName(query);
  const matches = machines.filter((machine) => namesOf(machine).has(wanted));
  // Ids that differ only in case, dashes or `.local` name different computers: one of those must be typed as it is.
  const asTyped = matches.filter((machine) => [machine.id, machine.computerId].includes(query.trim()));
  const byId = asTyped.length ? asTyped : matches.filter((machine) => typedName(machine.id) === wanted);
  if (byId.length === 1) return byId[0];
  if (matches.length === 1) {
    const [match] = matches;
    // An id, a MagicDNS name or an IP is one computer's. Any other name can also be that of one missing from the list.
    if (!gap || [match.dnsName, ...match.ips, ...(match.ownIds ?? [])].some((own) => typedName(own) === wanted)) return match;
    throw new RunpaneError(
      'ERR_WORKSPACE_SAVED_UNREAD',
      `${gap}, so "${query}" could be another computer than ${match.id}. Nothing was sent.`,
      `Try again, or use the full name: ${match.id}.`,
    );
  }
  if (matches.length > 1) {
    // Without Tailscale, no route leads from here to this computer itself.
    const reachable = matches.filter((machine) => machine.id !== THIS_COMPUTER);
    throw new RunpaneError(
      'ERR_WORKSPACE_MACHINE_AMBIGUOUS',
      `"${query}" matches several machines: ${matches.map(describeMachine).join(', ')}. Nothing was sent.`,
      `Use the full name of the one you mean: ${reachable.map((machine) => quoteArg(machine.id)).join(' or ')}.`,
    );
  }
  const similar = machines.filter((machine) => [machine.name, machine.sharedName].some((name) => name?.toLowerCase().includes(wanted))).map((machine) => machine.name);
  throw new RunpaneError(
    'ERR_WORKSPACE_MACHINE_UNKNOWN',
    `No machine on your tailnet or saved in Pane is called "${query}". Machines: ${describeMachines(machines) || 'none'}.${gap ? ` ${gap}.` : ''} Nothing was sent.`,
    gap ? 'Try again in a moment, or pick a name from `runpane workspace list`.' : similar.length ? `Use the full name: ${similar.join(' or ')}.` : 'Pick a name from `runpane workspace list`, or link the computer first: runpane link <link>.',
  );
}

/**
 * My machines whose OS fits a path that has the shape of another OS's paths; empty for local-shaped paths.
 * Other people's machines are reached only by name.
 */
function machinesForPath(
  value: string,
  machines: readonly TailnetMachine[],
  platform: NodeJS.Platform = process.platform,
): TailnetMachine[] {
  const systems = foreignPathSystems(value, platform);
  return machines.filter((machine) => machine.mine && !machine.self && machine.os !== 'unknown' && systems.includes(machine.os));
}

/** The systems a path belongs to when its shape cannot exist on this platform; empty otherwise. */
function foreignPathSystems(value: string, platform: NodeJS.Platform): MachineOs[] {
  const local = osOf(platform);
  const p = value.trim();
  let systems: MachineOs[];
  if (/^[A-Za-z]:([\\/]|$)/.test(p) || /^(\\\\|\/\/)wsl(\.localhost|\$)[\\/]/i.test(p)) systems = ['Windows'];
  else if (/^\/mnt\/[a-z](\/|$)/.test(p) || p.startsWith('/home/')) systems = ['Windows', 'Linux'];
  else if (p.startsWith('/Users/')) systems = ['macOS'];
  else return [];
  return systems.includes(local) ? [] : systems;
}

function describeMachines(machines: readonly TailnetMachine[]): string {
  return machines.filter((machine) => !machine.self).map(describeMachine).join(', ');
}

/**
 * "name (OS, online)", plus the name it shares with another computer, "read only" for a computer that gives
 * this one only that, and the owner's login for someone else's machine.
 */
function describeMachine(machine: TailnetMachine): string {
  const facts = [
    machine.self ? 'this computer' : undefined,
    machine.sharedName && `called ${machine.sharedName}`,
    machine.os === 'unknown' ? 'OS unknown' : machine.os,
    machine.online ? 'online' : 'offline',
    machine.access && 'read only',
    machine.mine ? undefined : `owner ${machine.owner}`,
  ];
  return `${machine.name} (${facts.filter(Boolean).join(', ')})`;
}

function tailscaleRoute(dnsName: string): RemoteRoute {
  return { kind: 'tailscale', baseUrl: `https://${dnsName}:${workspaceHttpsPort()}` };
}

/** A saved computer's routes in order; a Tailscale machine Pane has not saved is reached by its MagicDNS name and login. */
export function workspaceTarget(machine: TailnetMachine): RemoteDaemonTarget {
  return {
    machine: machine.name, id: machine.computerId ?? machine.id, routes: machine.routes ?? [tailscaleRoute(machine.dnsName)],
    needsPaneHere: machine.needsPaneHere,
  };
}

/** The CLI's copy of what it reads from `RemoteComputer` in shared/types/remoteComputers.ts, which this package cannot import. */
const savedRouteSchema = boundary.object({
  kind: boundary.string,
  baseUrl: boundary.nonEmptyString,
  token: boundary.string,
  relay: boundary.optional(boundary.object({ computerId: boundary.nonEmptyString, fingerprint: boundary.nonEmptyString })),
  tailnetMachine: boundary.optional(boundary.nonEmptyString),
  tailnetDomain: boundary.optional(boundary.nonEmptyString),
});
const savedComputerSchema = boundary.object({
  id: boundary.nonEmptyString,
  label: boundary.nonEmptyString,
  machineId: boundary.optional(boundary.json),
  mineOverride: boundary.optional(boundary.boolean),
  os: boundary.optional(boundary.json),
  routes: boundary.optional(boundary.array(boundary.json)),
});
interface SavedComputer {
  id: string;
  label: string;
  machineId?: string;
  mineOverride?: boolean;
  os?: MachineOs;
  /** Empty for a computer that is turned off in Pane: its name still counts. */
  routes: Array<ReturnType<typeof savedRouteSchema.decode>>;
  /** Its SSH tunnel is Pane's here, and Pane here is closed. */
  needsPaneHere?: boolean;
}

/** What a Pane older than computers answers: one entry per computer linked through the relay. */
const linkedComputersSchema = boundary.array(boundary.object({
  id: boundary.string,
  name: boundary.string,
  address: boundary.string,
  token: boundary.string,
  fingerprint: boundary.nonEmptyString,
}));

/** "lowercase-with-dashes" for a computer name, so it reads like a Tailscale machine name. */
function machineSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'computer';
}

/** How a relay name and a Tailscale name compare, as Pane compares them: lowercased, first label, spaces as dashes. */
function machineNameKey(name: string): string {
  return name.trim().toLowerCase().replace(/\.local$/u, '').split('.')[0].replace(/[\s_]+/gu, '-');
}

interface SavedComputers {
  computers: SavedComputer[];
  /** Why `computers` may miss some. */
  unread?: string;
}

/**
 * The computers saved in this machine's Pane (Settings › Remote Access › Computers), one record
 * each with its routes in order. A Pane older than computers lists its relay links instead.
 */
async function readSavedComputers(paneDir?: string): Promise<SavedComputers> {
  const options = { paneDir, timeoutMs: SAVED_COMPUTERS_TIMEOUT_MS };
  const olderPane = (error: Error | null) => error instanceof PaneDaemonClientError && (error.code === 'ERR_UNKNOWN_CHANNEL' || error.message.includes('No Pane daemon command registered'));
  const failed = (error: Error | null): SavedComputers => {
    if (!(error instanceof PaneDaemonClientError)) return { computers: [], unread: error?.message ?? 'its answer could not be read' };
    if (error.connectionFailure) return savedInConfig(paneDir);
    return { computers: [], unread: error.code === 'ERR_RUNPANE_DAEMON_TIMEOUT' ? `no answer in ${SAVED_COMPUTERS_TIMEOUT_MS / 1000} s` : error.message };
  };
  let saved: JsonValue[];
  try {
    saved = await invokeDaemon('computers:list', [], boundary.array(boundary.json), options);
  } catch (error) {
    if (!(error instanceof Error && olderPane(error))) return failed(error instanceof Error ? error : null);
    const unread = leftOutByOlderPane(paneDir);
    try {
      const linked = await invokeDaemon('relay:linked-computers', [], linkedComputersSchema, options);
      return { unread, computers: linked.map((computer) => ({
        id: `relay-${computer.id}`,
        label: computer.name,
        routes: [{
          kind: 'relay', baseUrl: computer.address, token: computer.token,
          relay: { computerId: computer.id, fingerprint: computer.fingerprint }, tailnetMachine: undefined, tailnetDomain: undefined,
        }],
      })) };
    } catch (linkedError) {
      const cause = linkedError instanceof Error ? linkedError : null;
      return olderPane(cause) ? { computers: [], unread } : failed(cause);
    }
  }
  return readableComputers(saved);
}

function decoded<T>(value: JsonValue | undefined, schema: BoundarySchema<T>): T | undefined {
  try {
    return decodeBoundary(value, schema);
  } catch {
    return undefined;
  }
}

/**
 * A field or route this runpane cannot read is left out, and the computer keeps its name. One without
 * a name it can read leaves the list incomplete: another computer may have that name too.
 */
function readableComputers(saved: readonly JsonValue[]): SavedComputers {
  const read = saved.map((entry): SavedComputer | undefined => {
    const computer = decoded(entry, savedComputerSchema);
    return computer && {
      id: computer.id,
      label: computer.label,
      machineId: decoded(computer.machineId, boundary.nonEmptyString),
      mineOverride: computer.mineOverride,
      os: decoded(computer.os, boundary.enumeration('macOS', 'Windows', 'Linux')),
      routes: (computer.routes ?? []).flatMap((route) => decoded(route, savedRouteSchema) ?? []),
    };
  });
  const computers = read.filter((computer): computer is SavedComputer => computer !== undefined);
  return computers.length === saved.length ? { computers } : { computers, unread: 'this runpane cannot read one of them' };
}

const savedConfigSchema = boundary.object({
  remoteDaemon: boundary.optional(boundary.object({ client: boundary.optional(boundary.object({
    computers: boundary.optional(boundary.array(boundary.json)),
    // Pane before computers saved one entry per route here.
    profiles: boundary.optional(boundary.array(boundary.json)),
  })) })),
});

const configFile = (paneDir?: string) => path.join(resolvePaneDirectory(paneDir), 'config.json');

/**
 * "Keep this computer separate": these commands reach other computers from this process, not through
 * Pane, so they read the switch themselves. An unreadable config is left to the readers that report it.
 */
function refuseWhileSeparate(paneDir?: string): void {
  let separate = false;
  try {
    separate = decodeBoundary(JSON.parse(fs.readFileSync(configFile(paneDir), 'utf8').replace(/^\uFEFF/u, '')), boundary.object({ keepSeparate: boundary.optional(boundary.json) })).keepSeparate === true;
  } catch {
    return;
  }
  if (separate) {
    throw new RunpaneError(
      'ERR_COMPUTER_SEPARATE',
      'This computer is kept separate from your other computers, so no other computer was contacted.',
      'Only the person can turn off Keep this computer separate, on this computer: Settings › Remote Access.',
    );
  }
}

/** What Pane's config file says about other computers. Without that file, Pane never ran here. */
function clientInConfig(paneDir?: string) {
  const file = configFile(paneDir);
  if (!fs.existsSync(file)) return undefined;
  // Windows PowerShell saves a file with a byte order mark.
  return decodeBoundary(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')), savedConfigSchema).remoteDaemon?.client;
}

const relayProfileSchema = boundary.object({ relay: boundary.jsonObject });

/** Why the list of a Pane older than computers misses some: it saved one it reaches without the relay, and lists only relay links. */
function leftOutByOlderPane(paneDir?: string): string | undefined {
  const why = 'it is too old to say; update Pane here';
  try {
    return clientInConfig(paneDir)?.profiles?.some((profile) => !decoded(profile, relayProfileSchema)) ? why : undefined;
  } catch {
    return why;
  }
}

/** The saved computers while Pane is closed here, from its config file. */
function savedInConfig(paneDir?: string): SavedComputers {
  try {
    const client = clientInConfig(paneDir);
    if (!client?.computers && client?.profiles?.length) return { computers: [], unread: 'it is closed' };
    const { computers, unread } = readableComputers(client?.computers ?? []);
    // Pane keeps the SSH tunnels: with Pane closed, another program may have a tunnel's port here. A relay
    // route without a token only keeps a turned-off computer listed.
    return { unread, computers: computers.map((computer) => ({
      ...computer, routes: computer.routes.filter((route) => route.kind !== 'ssh' && !(route.relay && !route.token)), needsPaneHere: computer.routes.some((route) => route.kind === 'ssh'),
    })) };
  } catch {
    return { computers: [], unread: `it is closed, and ${configFile(paneDir)} could not be read` };
  }
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** The tailnet machine a saved computer is, by its Tailscale route. */
function peerOf(computer: SavedComputer, peers: readonly TailnetMachine[]): TailnetMachine | undefined {
  const saved = computer.routes.find((route) => route.tailnetMachine);
  const hosts = new Set(computer.routes.map((route) => hostOf(route.baseUrl)));
  // A machine of that name on another tailnet is another computer.
  return peers.find((peer) => hosts.has(peer.dnsName.toLowerCase())
    || (peer.name === saved?.tailnetMachine?.toLowerCase() && (!saved.tailnetDomain || peer.dnsName.toLowerCase() === `${peer.name}.${saved.tailnetDomain.toLowerCase()}`)));
}

/** Your own tailnet machine with a saved computer's name, when no other saved computer has it. It may be another computer. */
function namesakeOf(computer: SavedComputer, computers: readonly SavedComputer[], peers: readonly TailnetMachine[]): TailnetMachine | undefined {
  if (computer.routes.some((route) => route.kind === 'tailscale')) return undefined;
  const key = machineNameKey(computer.label);
  if (computers.filter((other) => machineNameKey(other.label) === key).length > 1) return undefined;
  return peers.find((peer) => peer.mine && peer.name === key);
}

const descriptionSchema = boundary.object({ machineId: boundary.optional(boundary.string) });

/** The install id a machine's Pane answers with: null when it answers without one, undefined when it doesn't answer. */
function installId(machine: TailnetMachine): Promise<string | null | undefined> {
  return invokeRemoteDaemon(workspaceTarget(machine), 'runpane:workspaces:describe', [], descriptionSchema, PROBE_TIMEOUT_MS)
    .then((description) => description.machineId ?? null, () => undefined);
}

/** Whether a saved computer and its namesake on the tailnet are one: only when both answer with one install id. */
async function isSameComputer(computer: SavedComputer, namesake: TailnetMachine): Promise<boolean> {
  if (!namesake.online || (computer.os && computer.os !== namesake.os)) return false;
  const [there, saved] = await Promise.all([installId(namesake), computer.machineId ?? installId(computerMachine(computer, undefined))]);
  return Boolean(there) && there === saved;
}

const ROUTE_ORDER = ['lan', 'tailscale', 'ssh', 'public', 'relay'];

function ipv4Number(address: string): number | undefined {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return undefined;
  return parts.reduce((value, part) => value * 256 + part, 0);
}

/**
 * Whether a Same network route (`https://l<a-b-c-d>.<id>.<domain>`) is on one of this computer's
 * subnets, as `routesReachableHere` in shared/types/remoteComputers.ts decides for desktop Pane.
 */
function onThisNetwork(baseUrl: string): boolean {
  const encoded = /^l(\d+-\d+-\d+-\d+)\./u.exec(hostOf(baseUrl))?.[1];
  const address = encoded === undefined ? undefined : ipv4Number(encoded.replace(/-/gu, '.'));
  if (address === undefined) return true;
  return Object.values(os.networkInterfaces()).flatMap((entries) => entries ?? []).some((entry) => {
    const own = entry.family === 'IPv4' && !entry.internal ? ipv4Number(entry.address) : undefined;
    const mask = ipv4Number(entry.netmask);
    return own !== undefined && mask !== undefined && ((own & mask) >>> 0) === ((address & mask) >>> 0);
  });
}

/** The CLI's copy of `tokenAccess` in shared/types/accessLevel.ts: a read-only device's token says so. */
function isReadOnlyToken(token: string): boolean {
  return token.startsWith('pane_read_');
}

/** One saved computer as one machine, merged with its tailnet entry when it is on the tailnet. */
function computerMachine(computer: SavedComputer, peer: TailnetMachine | undefined): TailnetMachine {
  // Same network routes on another network (or WSL, Docker and VM adapters) would only cost timeouts.
  const nearby = computer.routes.filter((route) => route.kind !== 'lan' || onThisNetwork(route.baseUrl));
  const routes: RemoteRoute[] = (nearby.length ? nearby : computer.routes).map((route) => {
    const remote: RemoteRoute = { kind: route.kind, baseUrl: route.baseUrl };
    if (route.token) remote.token = route.token;
    if (route.relay) remote.fingerprint = route.relay.fingerprint;
    if (isReadOnlyToken(route.token)) remote.access = 'read';
    return remote;
  });
  // On the tailnet without a saved Tailscale route: reach it there too, before the routes that are farther.
  if (peer && !routes.some((route) => route.kind === 'tailscale')) {
    const after = routes.findIndex((route) => ROUTE_ORDER.indexOf(route.kind) > ROUTE_ORDER.indexOf('tailscale'));
    routes.splice(after < 0 ? routes.length : after, 0, tailscaleRoute(peer.dnsName));
  }
  // A full-access route comes before the read-only ones: a read-only answer ends the call.
  routes.sort((left, right) => Number(left.access === 'read') - Number(right.access === 'read'));
  // The tailnet says it is offline there (Tailscale signed out on it): try Tailscale last.
  if (peer && !peer.online) routes.sort((left, right) => Number(left.kind === 'tailscale') - Number(right.kind === 'tailscale'));
  // An address on this computer itself, such as an SSH tunnel's, names no computer.
  const hosts = computer.routes.map((route) => hostOf(route.baseUrl)).filter((host) => !/^(localhost|127\..*|\[::1\])$/u.test(host));
  const lowercased = (names: ReadonlyArray<string | undefined>) => [...new Set(names.filter((name): name is string => Boolean(name)).map((name) => name.toLowerCase()))];
  const ownIds = lowercased([computer.id, computer.machineId, ...computer.routes.map((route) => route.relay?.computerId), ...hosts]);
  const machine: TailnetMachine = {
    id: peer?.dnsName ?? computer.id,
    computerId: computer.id,
    name: peer?.name ?? computer.routes.find((route) => route.tailnetMachine)?.tailnetMachine?.toLowerCase() ?? machineSlug(computer.label),
    dnsName: peer?.dnsName ?? hosts[0] ?? '',
    os: computer.os ?? peer?.os ?? 'unknown',
    // A route other than Tailscale may answer whether or not the tailnet sees it.
    online: Boolean(peer?.online) || computer.routes.some((route) => route.kind !== 'tailscale'),
    ips: peer?.ips ?? [],
    self: false,
    owner: peer?.owner ?? 'you',
    mine: true,
    excludeBrowser: computer.routes.some(route => isReadOnlyToken(route.token)) || !(computer.mineOverride ?? peer?.mine ?? true),
    routes,
    aliases: lowercased([...ownIds, typedName(computer.label), ...computer.routes.map((route) => route.tailnetMachine)]),
    ownIds,
  };
  if (computer.needsPaneHere) machine.needsPaneHere = true;
  if (!routes.length) machine.unreachable = computer.needsPaneHere ? 'its SSH connection needs Pane open on this computer' : 'Pane on this computer has no working route saved for it';
  if (computer.routes.length && computer.routes.every((route) => isReadOnlyToken(route.token))) machine.access = 'read';
  return machine;
}

const hostOsSchema = boundary.object({ os: boundary.optional(boundary.enumeration('macOS', 'Windows', 'Linux')) });

/** Asks a saved computer without a known OS for it, as the list and path routing need one. */
async function withOs(machine: TailnetMachine, known: boolean): Promise<TailnetMachine> {
  if (known || !machine.routes?.length) return machine;
  try {
    const info = await invokeRemoteDaemon(workspaceTarget(machine), 'runpane:machine:info', [], machineInfoSchema, PROBE_TIMEOUT_MS);
    return { ...machine, os: info.os, online: true };
  } catch (error) {
    if (error instanceof PaneDaemonClientError && error.code === READ_ONLY_ACCESS_CODE) {
      // A read-only computer keeps machine:info to itself and says its OS here.
      const os = await invokeRemoteDaemon(workspaceTarget(machine), 'remote:pwa-affordances', [], hostOsSchema, PROBE_TIMEOUT_MS).then((host) => host.os, () => undefined);
      return { ...machine, os: os ?? 'unknown', online: true };
    }
    return { ...machine, online: false, unreachable: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The machines runpane workspace can reach, one entry per computer: those saved in Pane, each with
 * its routes, and the tailnet's other machines. A saved computer on the tailnet is one entry.
 * `named` is the text that names the wanted machine: only computers it can mean are asked who they are.
 */
export async function readMachines(paneDir?: string, named?: string): Promise<Tailnet> {
  refuseWhileSeparate(paneDir);
  const [tailnet, { computers, unread }] = await Promise.all([readTailnet(), readSavedComputers(paneDir)]);
  const { tailnetUnread } = tailnet;
  const peers = tailnet.ok ? tailnet.machines : [];
  const merged = new Set<TailnetMachine>();
  const text = named === undefined ? undefined : typedName(named);
  const canMean = (...candidates: TailnetMachine[]) => text === undefined || candidates.some((machine) => [...namesOf(machine)].some((name) => text.includes(name)));
  const asked = await Promise.all(computers.map(async (saved) => {
    let computer = saved;
    let peer = peerOf(computer, peers);
    const route = computer.routes.find((candidate) => candidate.kind === 'tailscale');
    // Where Tailscale did not say who has the name now, the saved route itself is asked.
    const holder = peer ?? (tailnetUnread && route ? { ...computerMachine(computer, undefined), dnsName: hostOf(route.baseUrl), online: true } : undefined);
    if (holder) {
      // Asked where a command would go: a second Pane on that machine has its own port.
      const address = route ? { ...holder, routes: [{ kind: route.kind, baseUrl: route.baseUrl }] } : holder;
      const there = computer.machineId && holder.online && canMean(holder, computerMachine(computer, peer)) ? await installId(address) : undefined;
      if (there !== undefined && there !== computer.machineId) {
        // Another computer has that Tailscale name now, also when its Pane is too old to give an id (the saved
        // one gave its own once): the saved one keeps only its other routes.
        const { dnsName } = holder;
        computer = { ...computer, routes: computer.routes.filter((route) => !route.tailnetMachine && hostOf(route.baseUrl) !== dnsName.toLowerCase()) };
        peer = undefined;
      }
    } else {
      const namesake = namesakeOf(computer, computers, peers);
      if (namesake && canMean(namesake, computerMachine(computer, undefined)) && await isSameComputer(computer, namesake)) peer = namesake;
    }
    if (peer) merged.add(peer);
    return withOs(computerMachine(computer, peer), Boolean(computer.os ?? peer?.os));
  }));
  // Two saved computers on one tailnet machine: only the ids they are saved under tell them apart.
  const saved = asked.map((machine) => (asked.some((other) => other !== machine && other.id === machine.id) ? { ...machine, id: machine.computerId ?? machine.id } : machine));
  const all = [...saved, ...peers.filter((peer) => !merged.has(peer))]
    .sort((left, right) => Number(right.mine) - Number(left.mine) || Number(right.online) - Number(left.online)
      || left.name.localeCompare(right.name));
  if (tailnet.ok) return { ...tailnet, machines: namedApart(tailnet.self, all), savedUnread: unread };
  if (!saved.length) return { ...tailnet, savedUnread: unread };
  const hostname = await machineHostname();
  const self: TailnetMachine = {
    name: machineSlug(hostname), id: THIS_COMPUTER, dnsName: hostname, os: osOf(process.platform),
    online: true, ips: [], self: true, owner: 'you', mine: true,
  };
  return { ok: true, self, machines: namedApart(self, all), httpsCertificates: true, savedUnread: unread, tailnetUnread };
}

const NOT_ANSWERING = 'Pane is not answering there; it needs a Pane with workspaces running and signed in to Tailscale';
/** With the tailnet-wide setting off, no machine can answer, so name the setting instead of the machine. */
const CERTIFICATES_OFF = 'this tailnet has HTTPS certificates turned off. Fix: Turn on HTTPS Certificates at https://login.tailscale.com/admin/dns.';

async function probeMachine(machine: TailnetMachine, target = workspaceTarget(machine), notAnswering = NOT_ANSWERING): Promise<{ info?: MachineInfo; readOnly?: boolean; error?: string }> {
  if (!machine.online) return { error: machine.unreachable ?? 'offline' };
  try {
    return { info: await invokeRemoteDaemon(target, 'runpane:machine:info', [], machineInfoSchema, PROBE_TIMEOUT_MS) };
  } catch (error) {
    // It answered, and lets this machine look: machine:info is for devices with full access.
    if (error instanceof PaneDaemonClientError && error.code === READ_ONLY_ACCESS_CODE) return { readOnly: true, error: 'it gives this computer read-only access' };
    // A saved computer's error names each route it tried.
    if (!machine.routes && error instanceof PaneDaemonClientError && (error.code === 'ERR_WORKSPACE_UNREACHABLE' || error.code === 'ERR_WORKSPACE_TIMEOUT')) {
      return { error: notAnswering };
    }
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

async function requireTailnet(paneDir?: string, named?: string): Promise<Extract<Tailnet, { ok: true }>> {
  const tailnet = await readMachines(paneDir, named);
  if (!tailnet.ok) {
    if (tailnet.savedUnread) {
      throw new RunpaneError(
        'ERR_WORKSPACE_SAVED_UNREAD',
        `${savedUnreadText(tailnet.savedUnread)}, and Tailscale can't reach one from here: ${tailnet.reason}. Nothing was sent.`,
        `Open Pane and try again, or use Tailscale: ${tailnet.fix}`,
      );
    }
    if (tailnet.tailnetUnread) throw new RunpaneError('ERR_WORKSPACE_NO_MACHINES', `${listGap(tailnet)}, and no computer is saved in Pane. Nothing was sent.`, tailnet.fix);
    throw new RunpaneError(
      'ERR_WORKSPACE_NO_MACHINES',
      `runpane workspace needs Tailscale or a computer saved in Pane, and this machine has neither: ${tailnet.reason}. Nothing was sent.`,
      `${tailnet.fix} Or link a computer: runpane link <link>.`,
    );
  }
  return tailnet;
}

/** The machine with this name; a name that fits more than one, or that can't be checked, stops. */
export async function findMachine(name: string, paneDir?: string): Promise<TailnetMachine> {
  const tailnet = await requireTailnet(paneDir, name);
  return resolveMachine(name, [tailnet.self, ...tailnet.machines], listGap(tailnet));
}

/** Picks the machine for a path that is not on this machine, or explains which names to choose from. */
async function routePath(value: string, verb: string, paneDir?: string): Promise<TailnetMachine> {
  const tailnet = await requireTailnet(paneDir);
  const gap = listGap(tailnet);
  if (gap) {
    throw new RunpaneError(
      'ERR_WORKSPACE_SAVED_UNREAD',
      `"${value}" is not on this machine. ${gap}, so it could be on one of those. Nothing was sent.`,
      `Try again, or name the machine in full: runpane workspace <machine> ${verb} ${quoteArg(value)}`,
    );
  }
  const candidates = machinesForPath(value, tailnet.machines).filter((machine) => machine.online);
  const probes = await Promise.all(candidates.map(async (machine) => ({ machine, probe: await probeMachine(machine) })));
  const joined = probes.filter(({ probe }) => probe.info).map(({ machine }) => machine);
  if (joined.length === 1) return joined[0];
  const names = (joined.length ? joined : candidates).map((machine) => machine.name);
  if (names.length > 1) {
    throw new Error(`"${value}" could be on ${names.join(', ')}. Name one: runpane workspace <machine> ${verb} ${quoteArg(value)}`);
  }
  if (probes.length === 1) {
    throw new Error(`"${value}" is not on this machine. It fits ${probes[0].machine.name}, but ${probes[0].probe.error}.`);
  }
  throw new Error(`"${value}" is not on this machine, and none of your online machines fits it. Machines: ${describeMachines(tailnet.machines) || 'none'}.`);
}

// ---------------------------------------------------------------- commands

export async function runWorkspaceList(parsed: ParsedArgs): Promise<number> {
  const tailnet = await requireTailnet(parsed.paneDir);
  const [local, relay] = await Promise.all([readLocalStatus(parsed.paneDir), readRelayStatus(parsed.paneDir)]);
  // Offline machines need no probe, so only online ones count toward the limit; mine come first.
  const probed = new Set(tailnet.machines.filter((machine) => machine.online).slice(0, MAX_PROBED_MACHINES));
  const rows = await Promise.all(tailnet.machines.map(async (machine) => {
    const target = workspaceTarget(machine);
    const probe = probed.has(machine) || !machine.online
      ? await probeMachine(machine, target, tailnet.httpsCertificates || machine.routes ? NOT_ANSWERING : CERTIFICATES_OFF)
      : { error: `not checked (Pane checks the first ${MAX_PROBED_MACHINES} online machines)` };
    const route = answeringRoute(target);
    // machine:info answers only full access, such as this machine's Tailscale login there.
    return { machine: probe.info ? { ...machine, access: undefined } : machine, probe, route };
  }));
  if (parsed.json) {
    console.log(JSON.stringify({
      ok: true,
      self: { ...tailnet.self, workspace: local, relay },
      // Route tokens stay internal: the list names where each route goes and which key it holds.
      machines: rows.map(({ machine: { routes, aliases, unreachable: _unreachable, needsPaneHere: _needsPaneHere, computerId: _computerId, ownIds: _ownIds, excludeBrowser: _excludeBrowser, ...machine }, probe, route }) => ({
        ...machine,
        ids: aliases,
        routes: routes?.map((candidate) => ({ kind: candidate.kind, baseUrl: candidate.baseUrl, fingerprint: candidate.fingerprint, access: candidate.access, answered: candidate === route })),
        joined: Boolean(probe.info ?? probe.readOnly),
        info: probe.info,
        error: probe.readOnly ? undefined : probe.error,
      })),
      savedUnread: tailnet.savedUnread,
      tailnetUnread: tailnet.tailnetUnread,
    }, null, 2));
    return 0;
  }
  const tailscale = local ? describeLocalStatus(local) : 'off (Pane is not running)';
  console.log(`${tailnet.self.name} (this machine, ${tailnet.self.os}): ${relay?.enabled ? `${describeRelay(relay)}. Tailscale: ${tailscale}` : tailscale}`);
  for (const { machine, probe, route } of rows) {
    const through = route && machine.routes ? ` through ${routeLabel(route.kind)}` : '';
    const state = probe.info ? `joined${through}, shell ${probe.info.shell}` : probe.readOnly ? `joined${through}${machine.access ? '' : ', read only on that route'}` : `not reachable: ${probe.error}`;
    const routes = machine.routes?.length ? ` [${machine.routes.map((candidate) => routeLabel(candidate.kind)).join(', ')}]` : '';
    const offline = machine.unreachable ? `not reachable: ${machine.unreachable}` : 'offline';
    console.log(`${describeMachine(machine)}${routes}: ${machine.online ? state : offline}`);
  }
  if (tailnet.savedUnread) console.log(`Computers saved in Pane are missing here: ${savedUnreadText(tailnet.savedUnread)}.`);
  if (tailnet.tailnetUnread) console.log(`Computers on your tailnet are missing here: ${tailnet.tailnetUnread}.`);
  console.log(REACH_LINE);
  return 0;
}

export async function runWorkspaceSetEnabled(parsed: ParsedArgs, enabled: boolean): Promise<number> {
  const result = await invokeDaemon('runpane:workspaces:set-enabled', [{ enabled }], localStatusSchema, { paneDir: parsed.paneDir });
  if (parsed.json) console.log(JSON.stringify({ ok: true, ...result }, null, 2));
  else console.log(`Workspaces: ${describeLocalStatus(result)}`);
  return 0;
}

export async function runWorkspaceRead(parsed: ParsedArgs): Promise<number> {
  const target = requirePath(parsed, 'read');
  const machine = await pickMachine(parsed, target, 'read');
  const result = await callMachine(parsed, machine, 'runpane:machine:read', [{ path: target }], readResultSchema);
  if (parsed.json) {
    console.log(JSON.stringify({ ok: true, machine: machine?.name ?? null, machineId: machine?.id, ...result }, null, 2));
  } else {
    process.stdout.write(Buffer.from(result.content, result.encoding));
  }
  return 0;
}

export async function runWorkspaceWrite(parsed: ParsedArgs): Promise<number> {
  const target = requirePath(parsed, 'write');
  const machine = await pickMachine(parsed, target, 'write');
  const content = parsed.writeContent === undefined ? fs.readFileSync(0) : Buffer.from(parsed.writeContent, 'utf8');
  const encoding = isUtf8(content) ? 'utf8' : 'base64';
  const request = { path: target, content: content.toString(encoding), encoding };
  const result = await callMachine(parsed, machine, 'runpane:machine:write', [request], writeResultSchema);
  if (parsed.json) console.log(JSON.stringify({ ok: true, machine: machine?.name ?? null, machineId: machine?.id, ...result }, null, 2));
  else console.log(`Wrote ${result.bytes} bytes to ${machine ? nameWithId(machine) : 'this machine'}: ${result.path}`);
  return 0;
}

export const SIGN_IN_CHECK = 'runpane browser signed-in --site <domain> --all-machines --json';

export function browserWorkspaceNext(machine: string): string {
  const workspace = `runpane workspace ${machine === '<machine>' ? machine : quoteArg(machine)}`;
  return [
    `Pick a Pane with ${workspace} panes list --json.`,
    `Open an agent tab with ${workspace} panels create --pane <id> --agent codex --no-focus --yes --json`,
    `or send the task with ${workspace} exec -- 'runpane agents start --pane <id> --agent codex --prompt "<browser task>" --yes --json'.`,
    `Tabs on that screen may be copies of another computer's tabs. Sign-ins stay on the computer where the person signed in. Check with ${SIGN_IN_CHECK}.`,
  ].join(' ');
}

export async function runWorkspaceExec(parsed: ParsedArgs): Promise<number> {
  const command = parsed.execCommand?.join(' ').trim();
  if (!command) throw new Error('runpane workspace exec needs a command: runpane workspace <machine> exec -- <command>');
  let machine: TailnetMachine;
  if (parsed.workspaceMachine) {
    machine = await findMachine(parsed.workspaceMachine, parsed.paneDir);
  } else if (parsed.cwd && foreignPathSystems(parsed.cwd, process.platform).length > 0) {
    machine = await routePath(parsed.cwd, `exec --cwd ${quoteArg(parsed.cwd)} --`, parsed.paneDir);
  } else {
    throw new Error('runpane workspace exec needs a machine: runpane workspace <machine> exec -- <command>. List machines with: runpane workspace list');
  }
  const response = await invokeRemoteDaemon(
    workspaceTarget(machine),
    'runpane:machine:exec',
    [{ command, cwd: parsed.cwd, timeoutMs: parsed.timeoutMs }],
    execResultSchema,
    (parsed.timeoutMs ?? 120_000) + 30_000,
  );
  const result = { ...response };
  // Keep the target's list of Panes. Give commands the agent can run from this computer.
  if (result.exitCode && /^runpane\s+browser\s/.test(command)) {
    const here = os.hostname();
    const guidance = `From ${here}, use these commands for ${machine.name}. ${browserWorkspaceNext(parsed.workspaceMachine ?? machine.id)}`;
    if (result.stdout.includes('"ERR_BROWSER_NO_PANE"')) {
      try {
        const { error } = decodeBoundary(JSON.parse(result.stdout), boundary.object({
          error: boundary.object({ code: boundary.literal('ERR_BROWSER_NO_PANE'), message: boundary.string, next: boundary.string }),
        }));
        result.stdout = failureJson({ ...error, next: `${guidance} On ${machine.name} itself, ${error.next}` });
      } catch {
        // Shell startup output can precede the JSON. Leave that output intact.
      }
    }
    result.stderr += `\n${guidance}\n`;
  }
  if (parsed.json) {
    console.log(JSON.stringify({ ok: result.exitCode === 0, machine: machine.name, machineId: machine.id, ...result }, null, 2));
  } else {
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    const ending = result.stillRunning
      ? 'timed out, and could not be stopped; it may still be running'
      : result.timedOut ? 'timed out' : result.signal ? `signal ${result.signal}` : `exit ${result.exitCode}`;
    process.stderr.write(`[${nameWithId(machine)}: ${result.os}, ${result.shell}, ${ending}]\n`);
  }
  return result.exitCode ?? 1;
}

function requirePath(parsed: ParsedArgs, verb: string): string {
  if (!parsed.workspacePath) throw new Error(`runpane workspace ${verb} needs a path: runpane workspace [<machine>] ${verb} <path>`);
  return parsed.workspacePath;
}

/**
 * null means this machine. A path shaped like another OS's (C:\... on a Mac) goes to the machine
 * it fits; every other path is this machine's.
 */
async function pickMachine(parsed: ParsedArgs, target: string, verb: string): Promise<TailnetMachine | null> {
  if (parsed.workspaceMachine) return findMachine(parsed.workspaceMachine, parsed.paneDir);
  return foreignPathSystems(target, process.platform).length > 0 ? routePath(target, verb, parsed.paneDir) : null;
}

/** Another machine's Pane over the tailnet, or this machine's own Pane; both resolve paths the same way. */
function callMachine<T>(
  parsed: ParsedArgs,
  machine: TailnetMachine | null,
  channel: string,
  args: unknown[],
  schema: BoundarySchema<T>,
): Promise<T> {
  return machine
    ? invokeRemoteDaemon(workspaceTarget(machine), channel, args, schema)
    : invokeDaemon(channel, args, schema, { paneDir: parsed.paneDir });
}

// ---------------------------------------------------------------- discovery

export interface WorkspaceSummary {
  state: 'on' | 'off';
  machine: string | null;
  reason?: string;
  fix?: string;
  otherMachines: Array<{ name: string; os: MachineOs | 'unknown'; online: boolean; owner: string; mine: boolean }>;
  lines: string[];
}

/** The short workspaces block that help, doctor, and agent-context print. */
export async function readWorkspaceSummary(paneDir?: string): Promise<WorkspaceSummary> {
  const [tailnet, local] = await Promise.all([readTailnet(), readLocalStatus(paneDir)]);
  if (!tailnet.ok) {
    return {
      state: 'off', machine: null, reason: tailnet.reason, fix: tailnet.fix, otherMachines: [],
      lines: [`Workspaces: off (${tailnet.reason}). Fix: ${tailnet.fix}`],
    };
  }
  const otherMachines = tailnet.machines.map(({ name, os: machineOs, online, owner, mine }) => ({ name, os: machineOs, online, owner, mine }));
  const state = local?.state ?? 'off';
  const reason = local ? local.reason : 'Pane is not running';
  const fix = local ? local.fix : 'Open Pane.';
  const lines = [
    state === 'on' ? `Workspaces: on (${tailnet.self.name})` : `Workspaces: off on ${tailnet.self.name} (${reason}). Fix: ${fix}`,
    `Other machines: ${describeMachines(tailnet.machines) || 'none'}`,
  ];
  if (otherMachines.length) lines.push(REACH_LINE);
  return { state, machine: tailnet.self.name, reason: state === 'on' ? undefined : reason, fix: state === 'on' ? undefined : fix, otherMachines, lines };
}

/** null when Pane does not answer here. */
async function readLocalStatus(paneDir?: string): Promise<ReturnType<typeof localStatusSchema.decode> | null> {
  try {
    return await invokeDaemon('runpane:workspaces:status', [], localStatusSchema, { paneDir, timeoutMs: LOCAL_STATUS_TIMEOUT_MS });
  } catch (error) {
    return error instanceof Error && error.message.includes('No Pane daemon command registered')
      ? { enabled: false, state: 'off', reason: 'this Pane is older than workspaces', fix: 'Update Pane, then restart it.', machineName: undefined, url: undefined }
      : null;
  }
}

/**
 * This machine's name as Pane and Tailscale give it (main/src/utils/computerName.ts): a Mac with a
 * network-assigned host name (`Mac.localdomain`, `localhost`) goes by its LocalHostName.
 */
async function machineHostname(): Promise<string> {
  const host = os.hostname().replace(/\.local$/i, '');
  if (process.platform !== 'darwin' || (!host.includes('.') && host !== 'localhost')) return host;
  return new Promise((resolve) => {
    execFile('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 2_000 }, (error, stdout) => resolve((!error && stdout.trim()) || host));
  });
}

/** null when Pane does not answer here or is older than phone access. */
async function readRelayStatus(paneDir?: string): Promise<ReturnType<typeof relayStatusSchema.decode> | null> {
  try {
    return await invokeDaemon('relay:status', [], relayStatusSchema, { paneDir, timeoutMs: LOCAL_STATUS_TIMEOUT_MS });
  } catch {
    return null;
  }
}

function describeRelay(relay: ReturnType<typeof relayStatusSchema.decode>): string {
  if (relay.certificateLimit) {
    const until = new Date(relay.certificateLimit.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return `not accepting new phone pairings through Pane relay until ${until}: both certificate services are turning away new computers. Connect with Tailscale instead`;
  }
  if (relay.phase === 'ready') return `reachable through Pane relay (${relay.address ?? 'its relay address'})`;
  return `not reachable through Pane relay yet (${relay.lastError ?? 'still connecting'})`;
}

function describeLocalStatus(status: ReturnType<typeof localStatusSchema.decode>): string {
  if (status.state === 'on') return `on (${status.machineName ?? 'this machine'})`;
  return `off (${status.reason ?? 'unknown'})${status.fix ? `. Fix: ${status.fix}` : ''}`;
}

/** For a path or Session ID that is not on this machine: the likely machine and the exact command to use. */
export async function workspaceHintFor(error: NodeJS.ErrnoException, parsed: ParsedArgs): Promise<string | null> {
  if (error.code === 'ENOENT' && error.path) {
    const tailnet = await readTailnet();
    if (!tailnet.ok) return null;
    const candidates = machinesForPath(error.path, tailnet.machines);
    if (!candidates.length) return null;
    return `That path is not on this machine. It looks like it is on ${describeMachines(candidates)}. Read it with: runpane workspace ${candidates[0].id} read ${quoteArg(error.path)}`;
  }
  const sessionId = parsed.sessionId;
  if (sessionId && /not found|no session|unknown session/i.test(error.message)) {
    const tailnet = await readTailnet();
    if (!tailnet.ok) return null;
    const found = await Promise.all(tailnet.machines.filter((machine) => machine.mine && machine.online).map(async (machine) => {
      try {
        await invokeRemoteDaemon(workspaceTarget(machine), 'runpane:sessions:get', [{ sessionId }], boundary.json, PROBE_TIMEOUT_MS);
        return machine;
      } catch {
        return null;
      }
    }));
    const machine = found.find((candidate) => candidate !== null);
    if (machine) {
      return `Session ${sessionId} is on ${machine.name}. Use: runpane workspace ${machine.id} ${parsed.command} --session ${quoteArg(sessionId)}`;
    }
  }
  return null;
}

// ---------------------------------------------------------------- helpers

function isUtf8(buffer: Buffer): boolean {
  if (buffer.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}

function quoteArg(value: string): string {
  return /^[\w./:@-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

