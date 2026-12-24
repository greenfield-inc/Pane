import { randomBytes } from 'crypto';
import type WebSocket from 'ws';
import {
  remoteScreenClientMessageSchema,
  type RemoteScreenEndReason,
  type RemoteScreenHostMessage,
  type RemoteScreenOpenResult,
  type RemoteScreenPermissions,
  type RemoteScreenSharpness,
} from '../../../../shared/types/remoteScreen';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { ScreenInput, type HelperCommand } from './screenInput';

/** A ticket opens one stream, once, within this long of `open`. */
const TICKET_MS = 30_000;
const UNSUPPORTED = { ok: false, reason: 'unsupported', message: 'Showing this computer’s screen on another device works on a Mac for now.' } as const satisfies RemoteScreenOpenResult;
/** How often setup reads the two switches while a phone waits. */
const SETUP_POLL_MS = 1_000;

const bounds = boundary.object({ x: boundary.number, y: boundary.number, w: boundary.number, h: boundary.number });
/** What the helper prints: the display it films, a clock reply, text copied on the Mac, or why it stopped. */
export const screenHelperLineSchema = boundary.union(
  boundary.object({ t: boundary.literal('hello'), width: boundary.number, height: boundary.number, bounds }),
  boundary.object({ t: boundary.literal('pong'), c: boundary.number, s: boundary.number }),
  boundary.object({ t: boundary.literal('clipboard'), text: boundary.string }),
  boundary.object({
    t: boundary.literal('ended'),
    reason: boundary.enumeration('stopped', 'replaced', 'sleep', 'lid', 'failed'),
    message: boundary.optional(boundary.string),
  }),
);
type ScreenHelperLine = ReturnType<typeof screenHelperLineSchema.decode>;

/** The viewer's WebSocket, as far as the screen uses it. */
export type ScreenSocket = Pick<WebSocket, 'on' | 'send' | 'close' | 'readyState' | 'OPEN'>;

/** A running `pane-screen serve`. */
export interface ScreenHelper {
  send(command: HelperCommand): void;
  stop(): void;
}

export interface ScreenHelperEvents {
  /** A JSON line the helper printed. */
  onLine(line: ScreenHelperLine): void;
  /** One encoded picture, already in the phone's format. */
  onPicture(picture: Buffer): void;
  /** The helper left without saying why. */
  onExit(): void;
}

/** What differs between macOS and a test. */
export interface ScreenPlatform {
  /** False where no screen helper exists (not macOS, or a build without it). */
  supported(): boolean;
  permissions(): Promise<RemoteScreenPermissions>;
  /** Asks macOS for a switch once, so Pane is listed, and opens its page of System Settings. */
  turnOn(kind: keyof RemoteScreenPermissions): void;
  /** Nobody has used the Mac for a minute, or it is locked. */
  away(): boolean;
  startHelper(events: ScreenHelperEvents): ScreenHelper;
}

/** The window on the Mac: setup while a switch is off, then the notice with Stop for as long as a phone watches. */
export interface ScreenNotice {
  setup(phone: string, permissions: RemoteScreenPermissions, turnOn: (kind: keyof RemoteScreenPermissions) => void): void;
  viewing(phone: string, since: Date, stop: () => void): void;
  hide(): void;
}

/** The phone or linked computer a screen is shown on: its client id here, and the name the person gave it. */
export interface ScreenDevice {
  id: string;
  label: string;
  kind: 'phone' | 'computer';
  /** Whether it may still have the screen, by this Mac's settings now. */
  allowed(): boolean;
}

/** The two switches in Settings › Advanced: `remoteScreenEnabled` and `remoteScreenComputersEnabled`. */
export type ScreenSwitches = Record<ScreenDevice['kind'], boolean>;

interface Ticket {
  device: ScreenDevice;
  expires: number;
}

/**
 * This Mac's screen for one phone or linked computer at a time (docs/REMOTE_SCREEN.md). `open` gives
 * a caller the transport let in a single-use ticket; `attach` takes the WebSocket that redeemed it. A
 * second device takes over from the first.
 */
export class RemoteScreenHost {
  private readonly tickets = new Map<string, Ticket>();
  private current: ScreenViewer | null = null;

  constructor(
    private readonly platform: ScreenPlatform,
    private readonly notice: ScreenNotice,
    private readonly now: () => number = Date.now,
    /** Off for a kind of device: no tickets, no helper, no card. */
    private switches: ScreenSwitches = { phone: false, computer: false },
  ) {}

  enabledFor(kind: ScreenDevice['kind']): boolean {
    return this.switches[kind];
  }

  /** This Mac's settings changed: a device they no longer allow loses the screen and its unused tickets at once. */
  settingsChanged(switches: ScreenSwitches): void {
    this.switches = switches;
    for (const [key, { device }] of this.tickets) if (!this.allows(device)) this.tickets.delete(key);
    if (this.current && !this.allows(this.current.device)) this.current.end('stopped', 'Turned off on the Mac.');
  }

  private allows(device: ScreenDevice): boolean {
    return this.switches[device.kind] && device.allowed();
  }

  /** Whether the screen could open now: `open`'s answer without a ticket. */
  async check(): Promise<Extract<RemoteScreenOpenResult, { ok: false }> | { ok: true; permissions: RemoteScreenPermissions }> {
    if (!this.platform.supported()) return UNSUPPORTED;
    return { ok: true, permissions: await this.platform.permissions() };
  }

  async open(device: ScreenDevice): Promise<RemoteScreenOpenResult> {
    if (!this.platform.supported()) return UNSUPPORTED;
    const now = this.now();
    for (const [key, ticket] of this.tickets) if (ticket.expires <= now) this.tickets.delete(key);
    const ticket = randomBytes(16).toString('hex');
    this.tickets.set(ticket, { device, expires: now + TICKET_MS });
    const permissions = await this.platform.permissions();
    const using = this.current?.device;
    return { ok: true, ticket, permissions, ...(using && using.id !== device.id && { usedBy: using.label }) };
  }

  /** The device a ticket was given to, once; null when it is unknown, used, too old, or its device isn't allowed any more. */
  redeem(ticket: string | null): ScreenDevice | null {
    if (!ticket) return null;
    const found = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    return found && found.expires > this.now() && this.allows(found.device) ? found.device : null;
  }

  attach(socket: ScreenSocket, device: ScreenDevice): void {
    this.current?.end('replaced', `${device.label} took over the screen.`, device.label);
    const viewer = new ScreenViewer(socket, device, this.platform, this.notice, () => {
      if (this.current === viewer) this.current = null;
    });
    this.current = viewer;
    viewer.begin();
  }

  /** Stop on the Mac, or Pane quitting. */
  stop(): void {
    this.current?.end('stopped');
  }
}

class ScreenViewer {
  private helper: ScreenHelper | null = null;
  private readonly input = new ScreenInput({ x: 0, y: 0, w: 1, h: 1 });
  private sharpness: RemoteScreenSharpness = 'full';
  private poll: NodeJS.Timeout | null = null;
  private last = '';
  private closed = false;

  constructor(
    private readonly socket: ScreenSocket,
    readonly device: ScreenDevice,
    private readonly platform: ScreenPlatform,
    private readonly notice: ScreenNotice,
    private readonly onClosed: () => void,
  ) {}

  begin(): void {
    this.socket.on('message', (data, isBinary) => {
      if (!isBinary) this.heard(String(data));
    });
    this.socket.on('close', () => this.close());
    this.socket.on('error', () => this.close());
    void this.checkSetup();
  }

  end(reason: RemoteScreenEndReason, message?: string, by?: string): void {
    if (this.closed) return;
    const ended: Extract<RemoteScreenHostMessage, { t: 'ended' }> = { t: 'ended', reason };
    if (message) ended.message = message;
    if (by) ended.by = by;
    this.say(ended);
    this.socket.close();
    this.close();
  }

  /** Reads the switches until both are on, showing setup on the Mac whenever someone is there. */
  private async checkSetup(): Promise<void> {
    if (this.closed) return;
    const permissions = await this.platform.permissions();
    if (this.closed) return;
    const away = this.platform.away();
    const status = JSON.stringify({ permissions, away });
    if (status !== this.last) {
      this.last = status;
      this.say({ t: 'status', permissions, away });
    }
    if (permissions.screenRecording && permissions.accessibility) {
      this.start();
      return;
    }
    if (away) this.notice.hide();
    else this.notice.setup(this.device.label, permissions, kind => this.platform.turnOn(kind));
    this.poll = setTimeout(() => void this.checkSetup(), SETUP_POLL_MS);
  }

  private start(): void {
    this.notice.viewing(this.device.label, new Date(), () => this.end('stopped', 'Stopped on the Mac.'));
    this.helper = this.platform.startHelper({
      onLine: line => this.helperSaid(line),
      onPicture: picture => {
        if (!this.closed) this.socket.send(picture, { binary: true });
      },
      onExit: () => this.end('failed', 'The screen stopped on the Mac.'),
    });
    this.helper.send({ t: 'start', sharpness: this.sharpness });
  }

  private helperSaid(line: ScreenHelperLine): void {
    if (line.t === 'hello') {
      this.input.setBounds(line.bounds);
      this.say({ t: 'hello', width: line.width, height: line.height });
    } else if (line.t === 'pong') {
      this.say({ t: 'pong', c: line.c, s: line.s });
    } else if (line.t === 'clipboard') {
      this.say({ t: 'clipboard', text: line.text });
    } else {
      this.end(line.reason, line.message);
    }
  }

  private heard(text: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    const message = decodeOptionalBoundary(parsed, remoteScreenClientMessageSchema);
    if (!message) return;
    // Every `set` starts the picture again with a key picture, which is also how a phone recovers a broken stream.
    if (message.t === 'set') this.sharpness = message.sharpness;
    if (!this.helper) return;
    for (const command of this.input.map(message)) this.helper.send(command);
  }

  private say(message: RemoteScreenHostMessage): void {
    if (this.socket.readyState === this.socket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.poll) clearTimeout(this.poll);
    const helper = this.helper;
    this.helper = null;
    if (helper) {
      for (const command of this.input.release()) helper.send(command);
      helper.stop();
    }
    this.notice.hide();
    this.onClosed();
  }
}

let active: RemoteScreenHost | null = null;

/** The desktop app's host, set once at startup; null where screens aren't shown (headless, not macOS). */
export function setRemoteScreenHost(host: RemoteScreenHost | null): void {
  active?.stop();
  active = host;
}

export function getRemoteScreenHost(): RemoteScreenHost | null {
  return active;
}
