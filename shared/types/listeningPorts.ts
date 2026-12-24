import { boundary, decodeOptionalBoundary } from '../validation/boundaryDecoder';
import type { BoundarySchema } from '../validation/boundaryDecoder';

/**
 * Who opened a listening port, in the order the Ports list shows the groups:
 * a process started in a Pane (a terminal or agent tab), any other app, an OS service, or Pane
 * itself.
 */
export type ListeningPortGroup = 'pane-terminal' | 'other' | 'system' | 'pane';

export const LISTENING_PORT_GROUP_ORDER: readonly ListeningPortGroup[] = ['pane-terminal', 'other', 'system', 'pane'];

/** How often a shown ports list is read again while the host's terminals are quiet. */
export const PORTS_QUIET_INTERVAL_MS = 60_000;

/** `web` answered an HTTP request; `tcp` did not, or was not sent one (`unprobed`, `unasked`). */
export type ListeningPortKind = 'web' | 'tcp';

export interface ListeningPort {
  port: number;
  /** Null when the OS hides the owner, as it does for another user's process. */
  pid: number | null;
  process: string;
  group: ListeningPortGroup;
  kind: ListeningPortKind;
  /** Set when probes are off or exclude this port: nothing connected to it, so `kind` is `tcp` unchecked. */
  unprobed?: true;
  /**
   * `kind` is `tcp` unchecked. Nothing connected to it yet, because Pane did not start its program (a Ports list
   * on screen or a phone opening it has it checked) or it waits for a sign-in's answer (only a phone opening it
   * does), or a phone just opened it and it has not answered yet.
   */
  unasked?: true;
  /** The Pane whose terminal or agent tab started the process, for `pane-terminal` ports. */
  sessionId?: string;
  paneName?: string;
  /** The HTTPS address phones open this web port at; absent until its Serve handler exists. */
  phoneUrl?: string;
  /**
   * Where a remote desktop reaches this host port on its own loopback: the same number when it
   * was free there, otherwise another. Set only by a desktop connected to a remote host.
   */
  localPort?: number;
}

/** Whether phones can open pages from this host, and where its HTML files and media are served. */
export type PhonePreviewStatus =
  | { state: 'on'; filesUrl: string }
  | { state: 'off'; reason: string };

export interface ListeningPortsSnapshot {
  /** The host machine's name, for "Ports on <host>". */
  host: string;
  /** Sorted by group order, then port. */
  ports: ListeningPort[];
  phone?: PhonePreviewStatus;
  /**
   * Set by a remote desktop when its host is too old to list ports: nothing is tunnelled, and
   * loopback URLs open this computer's own ports.
   */
  unsupportedHost?: true;
}

const listeningPortsSnapshotSchema: BoundarySchema<ListeningPortsSnapshot> = boundary.object({
  host: boundary.string,
  ports: boundary.array(boundary.object({
    port: boundary.number,
    pid: boundary.nullable(boundary.number),
    process: boundary.string,
    group: boundary.enumeration(...LISTENING_PORT_GROUP_ORDER),
    kind: boundary.enumeration('web', 'tcp'),
    unprobed: boundary.optional(boundary.literal(true)),
    unasked: boundary.optional(boundary.literal(true)),
    sessionId: boundary.optional(boundary.string),
    paneName: boundary.optional(boundary.string),
    phoneUrl: boundary.optional(boundary.string),
    localPort: boundary.optional(boundary.number),
  })),
  phone: boundary.optional(boundary.union(
    boundary.object({ state: boundary.literal('on'), filesUrl: boundary.string }),
    boundary.object({ state: boundary.literal('off'), reason: boundary.string }),
  )),
  unsupportedHost: boundary.optional(boundary.literal(true)),
});

/** A Ports list that crossed a process or network boundary, or null when it has another shape. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Port lists from another process or host are decoded immediately with listeningPortsSnapshotSchema.
export function decodeListeningPortsSnapshot(value: unknown): ListeningPortsSnapshot | null {
  return decodeOptionalBoundary(value, listeningPortsSnapshotSchema) ?? null;
}
