import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema, type JsonValue } from '../validation/boundaryDecoder';
import { tokenAccess } from './accessLevel';
import type { PaneRemoteConnectionImportPayload, RemoteDaemonClientRecord, RemotePaneConnectionProfile, RemoteRelayProfile } from './remoteDaemon';

/**
 * One computer, many routes (D-51). Every computer this one can reach is one record, keyed by the
 * install id its host sends (`AppConfig.machineId`), with its routes in the order they are tried.
 */
export type ComputerRouteKind = 'lan' | 'tailscale' | 'ssh' | 'public' | 'relay';

/** How a route was added: a one-time link, reported by the computer, an SSH host, or by hand (a connection code). */
export type ComputerRouteSource = 'link' | 'found' | 'ssh' | 'manual';

export type ComputerOs = 'macOS' | 'Windows' | 'Linux';

/** Nearest first: same network, Tailscale, SSH, public URL, Pane relay. */
export const COMPUTER_ROUTE_KINDS: readonly ComputerRouteKind[] = ['lan', 'tailscale', 'ssh', 'public', 'relay'];

export const COMPUTER_ROUTE_LABELS = {
  lan: 'Same network',
  tailscale: 'Tailscale',
  ssh: 'SSH',
  public: 'Public URL',
  relay: 'Pane relay',
} as const satisfies Record<ComputerRouteKind, string>;

export type ComputerRouteLabel = (typeof COMPUTER_ROUTE_LABELS)[ComputerRouteKind];

export interface ComputerRoute {
  /** `<kind>:<address>`, unique within its computer. */
  id: string;
  kind: ComputerRouteKind;
  source: ComputerRouteSource;
  baseUrl: string;
  /** The credential: a link or pairing token (accepted on every listener), or a Tailscale password; empty for Tailscale identity alone. */
  token: string;
  tunnel?: PaneRemoteConnectionImportPayload['tunnel'];
  /** Tailscale: the machine's short name and MagicDNS domain, looked up again at each connect. */
  tailnetMachine?: string;
  tailnetDomain?: string;
  /** Relay and same-network routes: the computer's relay id and key fingerprint; any other key is refused. */
  relay?: RemoteRelayProfile;
  /** SSH routes: the host alias or user@host, and the port Pane's host listens on there. */
  ssh?: { host: string; remotePort: number };
}

export interface RemoteComputer {
  /** Stable across renames and routes. A converted computer keeps the id of the entry it came from, so per-computer state survives. */
  id: string;
  label: string;
  /** The host's install id, learned from its `ready` event or a link; ids always win over names when merging. */
  machineId?: string;
  os?: ComputerOs;
  /** "Linked by <name>": who linked it, when a link did. */
  linkedBy?: string;
  /**
   * How this computer knows the saved one is the person's own (D-500): `tailscale` when its
   * Tailscale owner is this computer's Tailscale login. Checked again each time it is opened or
   * connects; absent when it has no Tailscale name here or another login owns it.
   */
  mine?: 'tailscale';
  /**
   * The relay key (id and fingerprint) of the machine `mine` was proved for (review MF-1). While
   * connected over a route pinned to another key, or to none, the mark doesn't count.
   */
  mineRelay?: { computerId: string; fingerprint: string };
  /** "This is my computer" in Settings › Remote Access, when the person set it; it wins over `mine` both ways. */
  mineOverride?: boolean;
  /** The link the person turned `mineOverride` on for: its client record here and the relay id on it. Absent when the computer had none of its own. */
  mineLink?: { clientId: string; computerId: string };
  routes: ComputerRoute[];
}

/** What a host says about itself: on its `ready` event and in a link's answer. Its routes are saved as "found automatically". */
export interface ComputerRoutesReport {
  machineId: string;
  name: string;
  os?: ComputerOs;
  relay?: { id: string; address: string; fingerprint: string; local: string[] };
  /** The Tailscale workspace listener, when Who can connect is not Off. */
  tailnet?: { dnsName: string; machine: string; domain: string; port: number };
  /** The computer's own HTTPS address (Settings › Remote Access › Public URL). */
  publicUrl?: string;
}

const routeSchema: BoundarySchema<ComputerRoute> = boundary.object({
  id: boundary.nonEmptyString,
  kind: boundary.enumeration(...COMPUTER_ROUTE_KINDS),
  source: boundary.enumeration('link', 'found', 'ssh', 'manual'),
  baseUrl: boundary.nonEmptyString,
  token: boundary.string,
  tunnel: boundary.optional(boundary.object({
    kind: boundary.enumeration('ssh', 'tailscale', 'manual'),
    command: boundary.optional(boundary.nonEmptyString),
    note: boundary.optional(boundary.nonEmptyString),
    selected: boundary.boolean,
    tailscaleIp: boundary.optional(boundary.nonEmptyString),
  })),
  tailnetMachine: boundary.optional(boundary.nonEmptyString),
  tailnetDomain: boundary.optional(boundary.nonEmptyString),
  relay: boundary.optional(boundary.object({
    computerId: boundary.nonEmptyString,
    fingerprint: boundary.nonEmptyString,
    linkedBy: boundary.optional(boundary.nonEmptyString),
    sharedBy: boundary.optional(boundary.nonEmptyString),
  })),
  ssh: boundary.optional(boundary.object({ host: boundary.nonEmptyString, remotePort: boundary.number })),
});

/** A saved computer with its routes, OS and ownership read separately, so a value a later Pane added drops alone. */
const computerSchema = boundary.object({
  id: boundary.nonEmptyString,
  label: boundary.nonEmptyString,
  machineId: boundary.optional(boundary.nonEmptyString),
  os: boundary.optional(boundary.json),
  linkedBy: boundary.optional(boundary.nonEmptyString),
  mine: boundary.optional(boundary.json),
  mineOverride: boundary.optional(boundary.json),
  mineRelay: boundary.optional(boundary.json),
  mineLink: boundary.optional(boundary.json),
  routes: boundary.array(boundary.json),
});

const osSchema = boundary.enumeration('macOS', 'Windows', 'Linux');
const mineSchema = boundary.literal('tailscale');
const mineLinkSchema = boundary.object({ clientId: boundary.nonEmptyString, computerId: boundary.nonEmptyString });
const relayKeySchema = boundary.object({ computerId: boundary.nonEmptyString, fingerprint: boundary.nonEmptyString });

const reportSchema: BoundarySchema<ComputerRoutesReport> = boundary.object({
  machineId: boundary.nonEmptyString,
  name: boundary.nonEmptyString,
  os: boundary.optional(boundary.enumeration('macOS', 'Windows', 'Linux')),
  relay: boundary.optional(boundary.object({
    id: boundary.nonEmptyString,
    address: boundary.nonEmptyString,
    fingerprint: boundary.nonEmptyString,
    local: boundary.array(boundary.string),
  })),
  tailnet: boundary.optional(boundary.object({
    dnsName: boundary.nonEmptyString,
    machine: boundary.nonEmptyString,
    domain: boundary.nonEmptyString,
    port: boundary.number,
  })),
  publicUrl: boundary.optional(boundary.nonEmptyString),
});

/**
 * Saved computers that decode. A route that does not decode (a route kind a later Pane added, or a
 * hand edit) is dropped and logged, and its computer keeps the rest; a computer left with no route,
 * or whose own fields do not decode, is dropped and logged.
 */
export function decodeComputers(value: JsonValue | undefined, log: (line: string) => void = logOnce): RemoteComputer[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry, index) => {
    let saved: ReturnType<typeof computerSchema.decode>;
    try {
      saved = decodeBoundary(entry, computerSchema);
    } catch (error) {
      log(`[computers] dropped saved computer ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
    const { os, mine, mineOverride, mineRelay, mineLink, routes: savedRoutes, ...fields } = saved;
    const routes = savedRoutes.flatMap((route) => {
      try {
        return [decodeBoundary(route, routeSchema)];
      } catch (error) {
        log(`[computers] ${saved.label}: dropped a route Pane can't read: ${error instanceof Error ? error.message : String(error)}`);
        return [];
      }
    });
    if (!routes.length) {
      log(`[computers] dropped ${saved.label}: none of its routes can be read`);
      return [];
    }
    const computer: RemoteComputer = { ...fields, routes };
    const known = decodeOptionalBoundary(os, osSchema);
    if (known) computer.os = known;
    if (decodeOptionalBoundary(mine, mineSchema)) computer.mine = 'tailscale';
    const override = decodeOptionalBoundary(mineOverride, boundary.boolean);
    if (override !== undefined) computer.mineOverride = override;
    const link = decodeOptionalBoundary(mineLink, mineLinkSchema);
    if (link && override === true) computer.mineLink = link;
    const bound = decodeOptionalBoundary(mineRelay, relayKeySchema);
    if (bound && computer.mine) computer.mineRelay = bound;
    return [computer];
  });
}

const logged = new Set<string>();
/** Config is read often; each drop is logged once per run. */
function logOnce(line: string): void {
  if (logged.has(line)) return;
  logged.add(line);
  console.warn(line);
}

export function decodeComputerRoutesReport(value: JsonValue | undefined): ComputerRoutesReport | undefined {
  try {
    return value === undefined ? undefined : decodeBoundary(value, reportSchema);
  } catch {
    return undefined;
  }
}

function routeId(kind: ComputerRouteKind, baseUrl: string): string {
  return `${kind}:${baseUrl.replace(/\/+$/u, '')}`;
}

/** A network interface as `os.networkInterfaces()` lists it. */
export interface LocalInterface {
  address: string;
  netmask: string;
  family: string | number;
  internal: boolean;
}

function ipv4Number(address: string): number | undefined {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return undefined;
  return parts.reduce((value, part) => value * 256 + part, 0);
}

/**
 * The routes worth trying from here. A Same network route (`https://l<a-b-c-d>.<id>.<domain>`) is
 * kept only when its address is on one of this computer's own subnets, so the addresses of another
 * home network, or of WSL, Docker or VM adapters on the computer, cost no timeouts. When that leaves
 * nothing, every route is kept.
 */
export function routesReachableHere<Route extends Pick<ComputerRoute, 'kind' | 'baseUrl'>>(routes: readonly Route[], interfaces: readonly LocalInterface[]): Route[] {
  const subnets = interfaces.flatMap((entry) => {
    const address = entry.family === 'IPv4' || entry.family === 4 ? ipv4Number(entry.address) : undefined;
    const mask = ipv4Number(entry.netmask);
    return entry.internal || address === undefined || mask === undefined ? [] : [{ address, mask }];
  });
  const sameNetwork = (baseUrl: string) => {
    let host: string;
    try {
      host = new URL(baseUrl).hostname;
    } catch {
      return false;
    }
    const encoded = /^l(\d+-\d+-\d+-\d+)\./u.exec(host)?.[1];
    const address = encoded === undefined ? undefined : ipv4Number(encoded.replace(/-/gu, '.'));
    if (address === undefined) return true;
    // Bitwise AND works on signed 32-bit ints; `>>> 0` reads both sides as unsigned.
    return subnets.some((subnet) => ((address & subnet.mask) >>> 0) === ((subnet.address & subnet.mask) >>> 0));
  };
  const kept = routes.filter((route) => route.kind !== 'lan' || sameNetwork(route.baseUrl));
  return kept.length ? kept : [...routes];
}

/** The route a saved entry from before computers (one entry per route) stands for. */
export function routeFromProfile(profile: RemotePaneConnectionProfile, source?: ComputerRouteSource): ComputerRoute {
  const kind: ComputerRouteKind = profile.relay ? 'relay'
    : profile.tailnetMachine || profile.tunnel?.kind === 'tailscale' ? 'tailscale'
      : profile.tunnel?.kind === 'ssh' ? 'ssh'
        : 'public';
  const route: ComputerRoute = {
    id: routeId(kind, profile.baseUrl),
    kind,
    source: source ?? (profile.relay ? 'link' : profile.tailnetMachine ? 'found' : 'manual'),
    baseUrl: profile.baseUrl,
    token: profile.token,
  };
  if (profile.tunnel) route.tunnel = profile.tunnel;
  if (profile.tailnetMachine) route.tailnetMachine = profile.tailnetMachine;
  if (profile.tailnetDomain) route.tailnetDomain = profile.tailnetDomain;
  if (profile.relay) route.relay = { computerId: profile.relay.computerId, fingerprint: profile.relay.fingerprint };
  return route;
}

/**
 * Whether this computer only watches a saved computer: one of its routes carries a read-only token.
 * A computer saved both ways counts as watched, so nothing of this computer's own is sent to it.
 */
export function isWatchedComputer(computer: Pick<RemoteComputer, 'routes'>): boolean {
  return computer.routes.some((route) => tokenAccess(route.token) === 'read');
}

/**
 * Whether a saved computer is the person's own, so its chats may be mirrored here (D-500): never one
 * this computer only watches; otherwise "This is my computer" when the person set it, else a
 * Tailscale owner that is this computer's login.
 */
export function isOwnComputer(computer: Pick<RemoteComputer, 'routes' | 'mine' | 'mineOverride'>): boolean {
  if (isWatchedComputer(computer)) return false;
  return computer.mineOverride ?? computer.mine === 'tailscale';
}

/** The link (client record) a computer calls this one with. */
interface ComputerLink { id: string; computerId?: string }

/**
 * Whether the person marked this saved computer as theirs for this very link: "This is my computer" is
 * on, and was turned on while the computer held this client record under the same relay id. A link made
 * since, by anyone, is another record, so the mark doesn't cover it until the person sets it again.
 */
export function isMarkedLink(computer: RemoteComputer, link: ComputerLink): boolean {
  return computer.mineOverride === true && isOwnComputer(computer)
    && computer.mineLink?.clientId === link.id && computer.mineLink.computerId === link.computerId;
}

/**
 * The link turning "This is my computer" on now would cover: the record this computer calls with itself.
 * One another device made for it (`mintedBy`) says nothing about who holds it, so it is never one.
 */
export function linkToMark(computer: RemoteComputer, clients: readonly RemoteDaemonClientRecord[]): RemoteComputer['mineLink'] {
  const computerId = computerRelayId(computer);
  if (computerId === undefined) return undefined;
  const link = clients.find((client) => client.kind === 'computer' && client.access !== 'read' && client.mintedBy === undefined && client.computerId === computerId);
  return link && { clientId: link.id, computerId };
}

/** What Settings shows for a computer's link: marked as the person's, waiting for their one click, or no link a mark can cover. */
export type LinkMark = 'marked' | 'unconfirmed' | 'none';

export function linkMark(computer: RemoteComputer, clients: readonly RemoteDaemonClientRecord[]): LinkMark {
  if (clients.some((client) => isMarkedLink(computer, client))) return 'marked';
  return linkToMark(computer, clients) ? 'unconfirmed' : 'none';
}

/** Whose device a remote caller is; "login-off" is the person's login, refused because a saved computer is turned off. */
export type CallerOwner = 'own' | 'login-off' | 'unknown';

/**
 * Whether a caller on another computer is the person's own device. A link's token proves only the link,
 * so the computer must be saved here under the link's relay id, and then the person's mark on that very
 * link (`isMarkedLink`) or their Tailscale login (`ownerLogin`) decides. The login proves it only while no
 * saved computer has "This is my computer" turned off: it doesn't say which computer is calling, so with
 * one off it could be that one. A Tailscale mark alone doesn't: it says whose the computer is, not that
 * the computer is what holds the token.
 */
export function callerOwner(computers: readonly RemoteComputer[], link: ComputerLink | null, ownerLogin: boolean): CallerOwner {
  if (link) {
    const linked = computers.filter((computer) => computer.routes.some((route) => route.relay !== undefined && route.relay.computerId === link.computerId));
    if (linked.length === 0) return 'unknown';
    if (linked.every((computer) => isMarkedLink(computer, link))) return 'own';
  }
  if (!ownerLogin) return 'unknown';
  return computers.some((computer) => computer.mineOverride === false) ? 'login-off' : 'own';
}

/** One route of a computer in the shape the connection code takes: the profile id is the computer's. */
export function routeProfile(computer: RemoteComputer, route: ComputerRoute): RemotePaneConnectionProfile {
  const profile: RemotePaneConnectionProfile = {
    id: computer.id,
    label: computer.label,
    baseUrl: route.baseUrl,
    token: route.token,
    transport: 'http+sse',
  };
  if (route.tunnel) profile.tunnel = route.tunnel;
  if (route.tailnetMachine) profile.tailnetMachine = route.tailnetMachine;
  if (route.tailnetDomain) profile.tailnetDomain = route.tailnetDomain;
  if (route.relay) {
    profile.relay = { computerId: route.relay.computerId, fingerprint: route.relay.fingerprint };
    if (route.relay.sharedBy) profile.relay.sharedBy = route.relay.sharedBy;
    if (computer.linkedBy) profile.relay.linkedBy = computer.linkedBy;
  }
  return profile;
}

/**
 * Saves a connection profile (a connection code, a self-test pair) as one route of the computer
 * with its id, or as a new computer.
 */
export function saveProfileRoute(computers: readonly RemoteComputer[], profile: RemotePaneConnectionProfile, source: ComputerRouteSource = 'manual'): RemoteComputer[] {
  const route = routeFromProfile(profile, source);
  const existing = computers.find((computer) => computer.id === profile.id);
  if (!existing) return [...computers, { id: profile.id, label: profile.label, routes: [route] }];
  return computers.map((computer) => (computer === existing
    ? { ...computer, label: profile.label, routes: withRoutes(computer.routes.filter((candidate) => candidate.kind !== route.kind || candidate.id === route.id), [route]) }
    : computer));
}

/** Every route of every computer, each as a connection profile. */
export function allRouteProfiles(computers: readonly RemoteComputer[]): RemotePaneConnectionProfile[] {
  return computers.flatMap((computer) => computer.routes.map((route) => routeProfile(computer, route)));
}

/**
 * A route pinned to a computer's relay key with no token left: this computer isn't linked with it, and
 * the route only keeps which computer "This is my computer" was turned off for. Nothing connects over it.
 */
export function isUnlinkedRoute(route: Pick<ComputerRoute, 'relay' | 'token'>): boolean {
  return route.relay !== undefined && route.token === '';
}

/** The routes a computer can be reached on; none for one that only stays listed because it is turned off. */
export function usableRoutes(computer: Pick<RemoteComputer, 'routes'>): ComputerRoute[] {
  return computer.routes.filter((route) => !isUnlinkedRoute(route));
}

/** Whether this computer is linked with a saved one with full access, so each may ask the other to do things. */
export function isLinkedComputer(computer: Pick<RemoteComputer, 'routes'>): boolean {
  return !isWatchedComputer(computer) && usableRoutes(computer).some((route) => route.relay !== undefined);
}

/** The route a computer is tried on first: its first usable one. */
export function primaryProfile(computer: RemoteComputer): RemotePaneConnectionProfile {
  return routeProfile(computer, usableRoutes(computer)[0] ?? computer.routes[0]);
}

/** Lowercased, without `.local`, `.` parts after the first label, or spaces: how a relay name and a Tailscale name compare. */
export function machineNameKey(name: string): string {
  return name.trim().toLowerCase().replace(/\.local$/u, '').split('.')[0].replace(/[\s_]+/gu, '-');
}

/** The relay id a computer is known by, from any of its routes. */
export function computerRelayId(computer: RemoteComputer): string | undefined {
  return computer.routes.find((route) => route.relay)?.relay?.computerId;
}

/** The Tailscale name a computer is known by, from any of its routes. */
export function computerTailnetName(computer: RemoteComputer): { machine: string; domain: string } | undefined {
  const route = computer.routes.find((candidate) => candidate.tailnetMachine && candidate.tailnetDomain);
  return route?.tailnetMachine && route.tailnetDomain ? { machine: route.tailnetMachine, domain: route.tailnetDomain } : undefined;
}

function rank(kind: ComputerRouteKind): number {
  return COMPUTER_ROUTE_KINDS.indexOf(kind);
}

/** Adds or replaces routes by id. A new route goes before the first route of a later kind, so nearest stays first. */
export function withRoutes(routes: readonly ComputerRoute[], added: readonly ComputerRoute[]): ComputerRoute[] {
  let next = [...routes];
  for (const route of added) {
    const at = next.findIndex((existing) => existing.id === route.id);
    if (at >= 0) {
      // A found route never downgrades one that was linked or added by hand.
      const existing = next[at];
      const kept = route.source === 'found' && existing.source !== 'found' ? { ...route, source: existing.source } : route;
      // Who shared a watched computer is known only from its link; a report about the same token keeps it.
      const sharedBy = existing.relay?.sharedBy;
      next[at] = sharedBy && kept.relay && !kept.relay.sharedBy && kept.token === existing.token ? { ...kept, relay: { ...kept.relay, sharedBy } } : kept;
      continue;
    }
    const before = next.findIndex((existing) => rank(existing.kind) > rank(route.kind));
    next = before < 0 ? [...next, route] : [...next.slice(0, before), route, ...next.slice(before)];
  }
  return next;
}

/** The saved computers a name can mean: the one with that id, else all with it as their Tailscale machine name or label. */
export function savedMachineProfiles(computers: readonly RemoteComputer[], name: string): RemoteComputer[] {
  const byId = computers.find(computer => computer.id === name.trim());
  if (byId) return [byId];
  // An older runpane sends the name. Where two computers share it, neither is certain.
  const wanted = name.trim().toLowerCase();
  return computers.filter(computer => {
    const tailnet = computerTailnetName(computer);
    return [computer.id, tailnet?.machine, tailnet && `${tailnet.machine}.${tailnet.domain}`, computer.label].some(value => value?.toLowerCase() === wanted);
  });
}

/** What a computer is told apart by: its install id, else its relay id, else (Tailscale only) its name. */
export interface ComputerIdentity {
  machineId?: string;
  relayId?: string;
  /** A Tailscale machine before its install id is known matches a computer of the same name. */
  tailnetName?: string;
}

/**
 * The saved computer this identity is, or undefined. Ids always win: a different install id never
 * matches, whatever the name (journey 16).
 */
export function findComputer(computers: readonly RemoteComputer[], identity: ComputerIdentity): RemoteComputer | undefined {
  if (identity.machineId) {
    const byId = computers.find((computer) => computer.machineId === identity.machineId);
    if (byId) return byId;
  }
  if (identity.relayId) {
    const byRelay = computers.find((computer) => computerRelayId(computer) === identity.relayId
      && (!identity.machineId || !computer.machineId || computer.machineId === identity.machineId));
    if (byRelay) return byRelay;
  }
  if (identity.tailnetName) {
    const key = machineNameKey(identity.tailnetName);
    const byName = computers.filter((computer) => (!identity.machineId || !computer.machineId)
      && (machineNameKey(computer.label) === key || machineNameKey(computerTailnetName(computer)?.machine ?? '') === key));
    // Two saved computers with this name: the name decides nothing.
    if (byName.length === 1) return byName[0];
  }
  return undefined;
}

export interface ComputerUpsert extends ComputerIdentity {
  label: string;
  os?: ComputerOs;
  linkedBy?: string;
  routes: ComputerRoute[];
  /** The id for a new record; defaults to one derived from the identity. */
  id?: string;
}

/** The saved computers after a change, and the id of the computer it was about. */
export interface ComputersChange {
  computers: RemoteComputer[];
  id: string;
}

/** Saves routes onto the computer the identity names, or a new computer. */
export function upsertComputer(computers: readonly RemoteComputer[], upsert: ComputerUpsert): ComputersChange {
  const existing = findComputer(computers, upsert);
  if (existing) {
    const merged: RemoteComputer = { ...existing, routes: withRoutes(existing.routes, upsert.routes) };
    if (upsert.machineId) merged.machineId = upsert.machineId;
    if (upsert.os) merged.os = upsert.os;
    if (upsert.linkedBy) merged.linkedBy = upsert.linkedBy;
    // A link names the computer as it calls itself; a Tailscale name does not rename it.
    if (upsert.routes.some((route) => route.source !== 'found')) merged.label = upsert.label;
    return { computers: computers.map((computer) => (computer.id === existing.id ? merged : computer)), id: existing.id };
  }
  const id = upsert.id ?? newComputerId(upsert, computers);
  const created: RemoteComputer = { id, label: upsert.label, routes: withRoutes([], upsert.routes) };
  if (upsert.machineId) created.machineId = upsert.machineId;
  if (upsert.os) created.os = upsert.os;
  if (upsert.linkedBy) created.linkedBy = upsert.linkedBy;
  return { computers: [...computers, created], id };
}

function newComputerId(identity: ComputerIdentity, computers: readonly RemoteComputer[]): string {
  const base = identity.machineId ? `computer-${identity.machineId}`
    : identity.relayId ? `relay-${identity.relayId}`
      : `computer-${machineNameKey(identity.tailnetName ?? 'computer')}`;
  let id = base;
  for (let n = 2; computers.some((computer) => computer.id === id); n += 1) id = `${base}-${n}`;
  return id;
}

/** An `https:` address with no credentials, query or fragment, without a trailing slash; anything else is undefined. */
function httpsOrigin(address: string): string | undefined {
  try {
    const url = new URL(address);
    const plain = url.protocol === 'https:' && url.hostname && !url.username && !url.password && !url.search && !url.hash;
    return plain ? `${url.origin}${url.pathname.replace(/\/+$/u, '')}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The routes a host reports for itself, all reached with the credential this computer already holds
 * there. Only `https:` addresses are kept, so the token never goes out in the clear.
 */
export function foundRoutes(report: ComputerRoutesReport, token: string): ComputerRoute[] {
  if (!token) return [];
  const routes: ComputerRoute[] = [];
  const relay = report.relay;
  const relayAddress = relay && httpsOrigin(relay.address);
  const pin = relay && { computerId: relay.id, fingerprint: relay.fingerprint };
  for (const address of relay?.local ?? []) {
    const baseUrl = httpsOrigin(address);
    if (baseUrl && pin) routes.push({ id: routeId('lan', baseUrl), kind: 'lan', source: 'found', baseUrl, token, relay: pin });
  }
  const tailnet = report.tailnet && httpsOrigin(`https://${report.tailnet.dnsName.replace(/\.$/u, '')}:${report.tailnet.port}`);
  if (report.tailnet && tailnet) {
    routes.push({ id: routeId('tailscale', tailnet), kind: 'tailscale', source: 'found', baseUrl: tailnet, token, tailnetMachine: report.tailnet.machine, tailnetDomain: report.tailnet.domain });
  }
  const publicUrl = report.publicUrl && httpsOrigin(report.publicUrl);
  if (publicUrl) routes.push({ id: routeId('public', publicUrl), kind: 'public', source: 'found', baseUrl: publicUrl, token });
  if (relayAddress && pin) routes.push({ id: routeId('relay', relayAddress), kind: 'relay', source: 'found', baseUrl: relayAddress, token, relay: pin });
  return routes;
}

/**
 * Applies what a computer reported on connecting over `via`: its install id, OS, and found routes.
 * Found routes it no longer reports are dropped. Everything in a report is the host's own claim, and
 * the only claim checked is the key on a route whose TLS is pinned to it (Pane relay, Same network).
 * So only a report over such a route, naming that route's own key, may set the install id, move the
 * route onto another saved record, or fold another record in, and that record must pin the same key.
 * Any other report keeps to its own record and adds no route pinned to a key the record doesn't pin.
 * A route that answers with an install id no record holds moves to a new record.
 */
export function applyRoutesReport(
  computers: readonly RemoteComputer[],
  computerId: string,
  via: ComputerRoute,
  report: ComputerRoutesReport,
  options: { verifiedTailnet?: boolean } = {},
): ComputersChange {
  const computer = computers.find((candidate) => candidate.id === computerId);
  if (!computer) return { computers: [...computers], id: computerId };
  const proven = via.relay !== undefined && report.relay !== undefined
    && via.relay.computerId === report.relay.id && via.relay.fingerprint === report.relay.fingerprint;
  const pinned = (route: ComputerRoute, record: RemoteComputer) => route.relay === undefined
    || record.routes.some((own) => own.relay?.computerId === route.relay?.computerId && own.relay?.fingerprint === route.relay?.fingerprint);
  const holder = computers.find((candidate) => candidate.id !== computerId && candidate.machineId === report.machineId);
  const confirmed = proven && holder !== undefined && reportNamesKeyOf(holder, report);
  // Its Tailscale name is its own, whoever claimed it first, when it is proved yours for the very key this report's
  // route is pinned to (review S-8), or a check over Tailscale found that key at the name (`verifiedTailnetName`, S-9).
  const provedYours = proven && ((computer.mine === 'tailscale' && via.relay !== undefined
    && computer.mineRelay?.computerId === via.relay.computerId && computer.mineRelay.fingerprint === via.relay.fingerprint)
    || options.verifiedTailnet === true);
  // A Tailscale name another saved computer has is that computer's: a host claiming it gets no route to it (review MF-1).
  const takenNames = provedYours ? new Set<string>() : new Set(computers
    .filter((candidate) => candidate.id !== computerId && !(confirmed && candidate === holder))
    .flatMap((candidate) => candidate.routes.flatMap((route) => (route.tailnetMachine && route.tailnetDomain ? [tailnetKey(route.tailnetMachine, route.tailnetDomain)] : []))));
  // A computer that isn't linked any more gets no relay credential back from a report over another route.
  const unlinked = computer.routes.some(isUnlinkedRoute);
  const found = foundRoutes(report, via.token).filter((route) => (proven || (pinned(route, computer) && !(unlinked && route.relay)))
    && !(route.tailnetMachine && route.tailnetDomain && takenNames.has(tailnetKey(route.tailnetMachine, route.tailnetDomain))));
  if (computer.machineId && computer.machineId !== report.machineId && (!holder || confirmed)) {
    const remaining = computers.map((candidate) => (candidate.id === computerId
      ? { ...candidate, routes: candidate.routes.filter((route) => route.id !== via.id) }
      : candidate)).filter((candidate) => candidate.routes.length > 0);
    const moved = upsertComputer(remaining, { machineId: proven ? report.machineId : undefined, label: report.name, os: report.os, routes: [via, ...found] });
    // Turned off stays off, whatever install id the computer reports next.
    return computer.mineOverride === false ? { ...moved, computers: moved.computers.map((candidate) => (candidate.id === moved.id ? turnedOff(candidate) : candidate)) } : moved;
  }
  const reported = new Set(found.map((route) => route.id));
  const kept = computer.routes.filter((route) => route.source !== 'found' || reported.has(route.id) || route.id === via.id);
  const updated: RemoteComputer = { ...computer, routes: withRoutes(kept, found) };
  if (proven && (!holder || confirmed)) updated.machineId = report.machineId;
  if (report.os) updated.os = report.os;
  // Another saved record with this install id and the key this route just checked is the same computer: fold it in.
  const twin = confirmed ? holder : undefined;
  if (twin) updated.routes = withRoutes(updated.routes, usableRoutes(twin));
  const folded = twin?.mineOverride === false ? turnedOff(updated) : updated;
  const ownNames = new Set(provedYours ? found.flatMap((route) => (route.tailnetMachine && route.tailnetDomain ? [tailnetKey(route.tailnetMachine, route.tailnetDomain)] : [])) : []);
  // Another record's route under one of those names that a host reported (`found`) was a claim, and goes. A route
  // the person or this computer saved stays, and a record is never deleted: one left with no other route keeps it (review S-10).
  const withoutClaims = (candidate: RemoteComputer): RemoteComputer => {
    if (ownNames.size === 0) return candidate;
    const routes = candidate.routes.filter((route) => !(route.source === 'found' && route.tailnetMachine && route.tailnetDomain
      && ownNames.has(tailnetKey(route.tailnetMachine, route.tailnetDomain))));
    return routes.length === candidate.routes.length || routes.length === 0 ? candidate : { ...candidate, routes };
  };
  return {
    computers: computers.filter((candidate) => candidate !== twin).map((candidate) => (candidate.id === computerId ? folded : withoutClaims(candidate))),
    id: computerId,
  };
}

/** A computer with "This is my computer" turned off. */
function turnedOff(computer: RemoteComputer): RemoteComputer {
  const { mineLink: _mineLink, ...rest } = computer;
  return { ...rest, mineOverride: false };
}

function tailnetKey(machine: string, domain: string): string {
  return `${machine.toLowerCase()}@${domain.toLowerCase()}`;
}

/**
 * Whether a report's Tailscale name, taken by another saved record, is this computer's own (review
 * S-9): the report names the key its route is pinned to, and the machine at that name, read over
 * Tailscale (`relayKeyAt`), holds the same key. Asks nothing when the name isn't taken. With `memory`,
 * a check that failed for a name and key isn't asked again for a day (review S-11).
 */
export async function verifiedTailnetName(
  computers: readonly RemoteComputer[],
  computerId: string,
  via: ComputerRoute,
  report: ComputerRoutesReport,
  relayKeyAt: (tailnet: { name: string; domain: string }, secret: string) => Promise<{ computerId: string; fingerprint: string } | null | undefined>,
  memory?: { failures: Map<string, number>; now: number },
): Promise<boolean> {
  const tailnet = report.tailnet;
  const pin = via.relay;
  if (!tailnet || !pin || report.relay?.id !== pin.computerId || report.relay.fingerprint !== pin.fingerprint) return false;
  const name = tailnetKey(tailnet.machine, tailnet.domain);
  const taken = computers.some((candidate) => candidate.id !== computerId
    && candidate.routes.some((route) => route.tailnetMachine && route.tailnetDomain && tailnetKey(route.tailnetMachine, route.tailnetDomain) === name));
  if (!taken) return false;
  const remembered = `${name}\n${pin.computerId}\n${pin.fingerprint}`;
  if (memory && (memory.failures.get(remembered) ?? 0) > memory.now) return false;
  const held = await relayKeyAt({ name: tailnet.machine, domain: tailnet.domain }, via.token);
  const verified = held?.computerId === pin.computerId && held.fingerprint === pin.fingerprint;
  if (memory && verified) memory.failures.delete(remembered);
  else if (memory) memory.failures.set(remembered, memory.now + NAME_CHECK_AGAIN_MS);
  return verified;
}

/** A Tailscale name check that failed is asked again after this long (review S-11). */
const NAME_CHECK_AGAIN_MS = 24 * 60 * 60 * 1000;

/** Whether a report's relay id and key fingerprint are the ones a saved record pins. */
function reportNamesKeyOf(computer: RemoteComputer, report: ComputerRoutesReport): boolean {
  const relay = report.relay;
  return relay !== undefined && computer.routes.some((route) => route.relay?.computerId === relay.id && route.relay.fingerprint === relay.fingerprint);
}

/** Computers converted from entries saved before them, and the active one's id among them. */
export interface ConvertedComputers {
  computers: RemoteComputer[];
  activeProfileId: string | null;
}

/**
 * Converts entries saved before computers (one per route) into computers. A saved Tailscale machine
 * and a relay computer with the same name become one computer with both routes. The merged record
 * keeps the active entry's id when it is one of them, else the first one's.
 */
export function convertProfiles(
  profiles: readonly RemotePaneConnectionProfile[],
  activeProfileId: string | null,
): ConvertedComputers {
  let computers: RemoteComputer[] = [];
  const idOf = new Map<string, string>();
  for (const profile of profiles) {
    const route = routeFromProfile(profile);
    const name = profile.tailnetMachine ?? profile.label;
    const match = computers.find((computer) => {
      const tailnet = computerTailnetName(computer);
      const relayId = computerRelayId(computer);
      // Only a Tailscale entry and a relay entry pair up by name; two of a kind are two computers.
      if (route.kind === 'relay') return !relayId && tailnet !== undefined && machineNameKey(tailnet.machine) === machineNameKey(name);
      if (route.tailnetMachine) return !tailnet && relayId !== undefined && machineNameKey(computer.label) === machineNameKey(name);
      return false;
    });
    if (!match) {
      const created: RemoteComputer = { id: profile.id, label: profile.label, routes: [route] };
      if (profile.relay?.linkedBy) created.linkedBy = profile.relay.linkedBy;
      computers.push(created);
      idOf.set(profile.id, profile.id);
      continue;
    }
    const keepId = profile.id === activeProfileId ? profile.id : match.id;
    const merged: RemoteComputer = {
      ...match,
      id: keepId,
      // The relay names the computer as it calls itself.
      label: route.kind === 'relay' ? profile.label : match.label,
      routes: withRoutes(match.routes, [route]),
    };
    if (profile.relay?.linkedBy) merged.linkedBy = profile.relay.linkedBy;
    computers = computers.map((computer) => (computer === match ? merged : computer));
    idOf.set(profile.id, keepId);
    for (const [from, to] of idOf) if (to === match.id) idOf.set(from, keepId);
  }
  return { computers, activeProfileId: activeProfileId ? idOf.get(activeProfileId) ?? null : null };
}
