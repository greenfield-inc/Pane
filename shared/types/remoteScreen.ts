import { boundary, type BoundarySchema } from '../validation/boundaryDecoder';

/**
 * A phone, or the person's own linked computer, showing this computer's screen (docs/REMOTE_SCREEN.md).
 * It asks for a ticket with `remote-screen:open`, then opens a WebSocket at `REMOTE_SCREEN_PATH?ticket=…`
 * on the same route as its other requests. The computer sends binary video pictures and JSON lines; the
 * viewer sends JSON.
 */
export const REMOTE_SCREEN_COMMANDS = {
  open: 'remote-screen:open',
  /** The same answer as `open`, or the same refusal, without a ticket: whether anything is left to set up. */
  check: 'remote-screen:check',
} as const;

export const REMOTE_SCREEN_PATH = '/screen';

/** The two macOS switches, as the computer last read them. */
export interface RemoteScreenPermissions {
  screenRecording: boolean;
  accessibility: boolean;
}

/** What Pane on a computer sends with `open` and `check`, so the host never takes it for a phone. */
export const FROM_COMPUTER = { from: 'computer' } as const;
export const fromComputerSchema = boundary.object({ from: boundary.literal('computer') });

/** `remote-screen:open`'s answer. `usedBy` names another device that has the screen now; using the ticket takes it over. */
export type RemoteScreenOpenResult =
  | { ok: true; ticket: string; permissions: RemoteScreenPermissions; usedBy?: string }
  | { ok: false; reason: 'unsupported'; message: string };

const permissionsSchema = boundary.object({ screenRecording: boundary.boolean, accessibility: boundary.boolean });

export const remoteScreenOpenSchema: BoundarySchema<RemoteScreenOpenResult> = boundary.union(
  boundary.object({ ok: boundary.literal(true), ticket: boundary.nonEmptyString, permissions: permissionsSchema, usedBy: boundary.optional(boundary.string) }),
  boundary.object({ ok: boundary.literal(false), reason: boundary.literal('unsupported'), message: boundary.string }),
);
/** `remote-screen:check`'s answer. */
export const remoteScreenCheckSchema = boundary.union(
  boundary.object({ ok: boundary.literal(true), permissions: permissionsSchema }),
  boundary.object({ ok: boundary.literal(false), reason: boundary.literal('unsupported'), message: boundary.string }),
);

/** Why the screen stopped, as the computer says it in its last `ended` line. */
export type RemoteScreenEndReason = 'stopped' | 'replaced' | 'sleep' | 'lid' | 'failed';

/** Lower sharpness is half the width and height. */
export type RemoteScreenSharpness = 'full' | 'half';

/**
 * JSON lines the computer sends. `hello` comes first, then `status` whenever setup changes. `clipboard` is text
 * copied there, sent only while the viewer has the keyboard (`keys`). `ended` with `replaced` names who took over (`by`).
 */
export type RemoteScreenHostMessage =
  | { t: 'hello'; width: number; height: number }
  | { t: 'status'; permissions: RemoteScreenPermissions; away: boolean }
  | { t: 'pong'; c: number; s: number }
  | { t: 'clipboard'; text: string }
  | { t: 'ended'; reason: RemoteScreenEndReason; message?: string; by?: string };

/** The lines a viewer's screen draws from; `pong` belongs to its clock, and `clipboard` to its clipboard. */
export type RemoteScreenLine = Extract<RemoteScreenHostMessage, { t: 'hello' | 'status' | 'ended' }>;

export const remoteScreenLineSchema: BoundarySchema<RemoteScreenLine> = boundary.union(
  boundary.object({ t: boundary.literal('hello'), width: boundary.number, height: boundary.number }),
  boundary.object({ t: boundary.literal('status'), permissions: permissionsSchema, away: boundary.boolean }),
  boundary.object({
    t: boundary.literal('ended'),
    reason: boundary.enumeration('stopped', 'replaced', 'sleep', 'lid', 'failed'),
    message: boundary.optional(boundary.string),
    by: boundary.optional(boundary.string),
  }),
);

/**
 * Everything the viewer sends. Points are fractions (0 to 1) of the whole picture, so they mean the
 * same at any sharpness or zoom. `scroll` moves are fractions of the picture's height. A computer's `down`
 * and `up` carry the click `count` its own mouse gave them. `keys` says whether the viewer has the keyboard
 * here, and `clipboard` puts its text on this computer's clipboard, just before the ⌘V that pastes it.
 */
export type RemoteScreenClientMessage =
  | { t: 'ack'; seq: number }
  | { t: 'ping'; c: number }
  | { t: 'set'; sharpness: RemoteScreenSharpness }
  | { t: 'move'; x: number; y: number }
  | { t: 'down' | 'up'; x: number; y: number; button: 'left' | 'right'; count?: number }
  | { t: 'click'; x: number; y: number; button: 'left' | 'right'; count: number }
  | { t: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { t: 'key'; code: string; down: boolean }
  | { t: 'text'; text: string }
  | { t: 'keys'; on: boolean }
  | { t: 'clipboard'; text: string };

const point = { x: boundary.number, y: boundary.number };
const button = boundary.enumeration('left', 'right');

export const remoteScreenClientMessageSchema: BoundarySchema<RemoteScreenClientMessage> = boundary.union(
  boundary.object({ t: boundary.literal('ack'), seq: boundary.number }),
  boundary.object({ t: boundary.literal('ping'), c: boundary.number }),
  boundary.object({ t: boundary.literal('set'), sharpness: boundary.enumeration('full', 'half') }),
  boundary.object({ t: boundary.literal('move'), ...point }),
  boundary.object({ t: boundary.enumeration('down', 'up'), ...point, button, count: boundary.optional(boundary.number) }),
  boundary.object({ t: boundary.literal('click'), ...point, button, count: boundary.number }),
  boundary.object({ t: boundary.literal('scroll'), ...point, dx: boundary.number, dy: boundary.number }),
  boundary.object({ t: boundary.literal('key'), code: boundary.string, down: boundary.boolean }),
  boundary.object({ t: boundary.literal('text'), text: boundary.string }),
  boundary.object({ t: boundary.literal('keys'), on: boundary.boolean }),
  boundary.object({ t: boundary.literal('clipboard'), text: boundary.string }),
);

/** The binary picture header: seq u32, width u16, height u16, captured (host ms) f64, encode ms f32, flags u8, avcC length u16. */
export const REMOTE_SCREEN_PICTURE_HEADER_BYTES = 4 + 2 + 2 + 8 + 4 + 1 + 2;
/** Flag bit: the picture starts a new stream (a key picture); its avcC follows the header. */
export const REMOTE_SCREEN_KEY_FLAG = 1;
