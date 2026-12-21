import { boundary, type BoundarySchema } from '../validation/boundaryDecoder';

/**
 * A phone showing this computer's screen (docs/REMOTE_SCREEN.md). The phone asks for a ticket with
 * `remote-screen:open`, then opens a WebSocket at `REMOTE_SCREEN_PATH?ticket=…` on the same route as
 * its other requests. The computer sends binary video pictures and JSON lines; the phone sends JSON.
 */
export const REMOTE_SCREEN_COMMANDS = {
  open: 'remote-screen:open',
} as const;

export const REMOTE_SCREEN_PATH = '/screen';

/** The two macOS switches, as the computer last read them. */
export interface RemoteScreenPermissions {
  screenRecording: boolean;
  accessibility: boolean;
}

/** `remote-screen:open`'s answer. */
export type RemoteScreenOpenResult =
  | { ok: true; ticket: string; permissions: RemoteScreenPermissions }
  | { ok: false; reason: 'unsupported'; message: string };

/** Why the screen stopped, as the computer says it in its last `ended` line. */
export type RemoteScreenEndReason = 'stopped' | 'replaced' | 'sleep' | 'lid' | 'failed';

/** Lower sharpness is half the width and height. */
export type RemoteScreenSharpness = 'full' | 'half';

/**
 * JSON lines the computer sends. `hello` comes first, then `status` whenever setup changes, and `focus`
 * whenever the Mac's focus moves into or out of a text field, so the phone can bring its keyboard up.
 */
export type RemoteScreenHostMessage =
  | { t: 'hello'; width: number; height: number }
  | { t: 'status'; permissions: RemoteScreenPermissions; away: boolean }
  | { t: 'focus'; text: boolean }
  | { t: 'pong'; c: number; s: number }
  | { t: 'ended'; reason: RemoteScreenEndReason; message?: string };

/**
 * Everything the phone sends. Points are fractions (0 to 1) of the whole picture, so they mean the
 * same at any sharpness or zoom. `scroll` moves are fractions of the picture's height.
 */
export type RemoteScreenClientMessage =
  | { t: 'ack'; seq: number }
  | { t: 'ping'; c: number }
  | { t: 'set'; sharpness: RemoteScreenSharpness }
  | { t: 'move'; x: number; y: number }
  | { t: 'down' | 'up'; x: number; y: number; button: 'left' | 'right' }
  | { t: 'click'; x: number; y: number; button: 'left' | 'right'; count: number }
  | { t: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { t: 'key'; code: string; down: boolean }
  | { t: 'text'; text: string };

const point = { x: boundary.number, y: boundary.number };
const button = boundary.enumeration('left', 'right');

export const remoteScreenClientMessageSchema: BoundarySchema<RemoteScreenClientMessage> = boundary.union(
  boundary.object({ t: boundary.literal('ack'), seq: boundary.number }),
  boundary.object({ t: boundary.literal('ping'), c: boundary.number }),
  boundary.object({ t: boundary.literal('set'), sharpness: boundary.enumeration('full', 'half') }),
  boundary.object({ t: boundary.literal('move'), ...point }),
  boundary.object({ t: boundary.enumeration('down', 'up'), ...point, button }),
  boundary.object({ t: boundary.literal('click'), ...point, button, count: boundary.number }),
  boundary.object({ t: boundary.literal('scroll'), ...point, dx: boundary.number, dy: boundary.number }),
  boundary.object({ t: boundary.literal('key'), code: boundary.string, down: boundary.boolean }),
  boundary.object({ t: boundary.literal('text'), text: boundary.string }),
);

/** The binary picture header: seq u32, width u16, height u16, captured (host ms) f64, encode ms f32, flags u8, avcC length u16. */
export const REMOTE_SCREEN_PICTURE_HEADER_BYTES = 4 + 2 + 2 + 8 + 4 + 1 + 2;
/** Flag bit: the picture starts a new stream (a key picture); its avcC follows the header. */
export const REMOTE_SCREEN_KEY_FLAG = 1;
