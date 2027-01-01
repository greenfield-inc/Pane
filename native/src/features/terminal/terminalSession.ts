/**
 * Talks to one terminal panel on the host: restores its screen, streams its
 * output, sends input and resizes, and acks rendered bytes so the host's flow
 * control keeps the PTY running. It has no React Native imports; the screen
 * wires it to the daemon client and the xterm WebView.
 */

import { readSettledSnapshot, terminalSnapshotText, type HostTerminalSnapshot } from '@shared/remoteClient';
import { isDrawableGrid, terminalSizeAnswerSchema, terminalSizeEventSchema, type TerminalResizeOptions } from '@shared/types/terminalSize';
import { decodeOptionalBoundary, type JsonValue } from '@shared/validation/boundaryDecoder';
import { PaneError } from '@shared/paneError';

type Invoke = (channel: string, args: unknown[]) => Promise<unknown>;

/**
 * How long typing waits for the resize that takes the size, as long as the input queue waits for
 * its own write. A resize can stall on a network the phone has left while later requests go
 * another way; past this the waiting input fails, not sent, so the composer keeps its draft.
 */
const CLAIM_ANSWER_TIMEOUT_MS = 10_000;

/** Input failed because the resize that takes the size went unanswered. Nothing was sent. */
export const ERR_TERMINAL_SIZE_UNANSWERED = 'ERR_TERMINAL_SIZE_UNANSWERED';

interface TerminalSink {
  /** Replace everything on screen with `data`. */
  reset(data: string): void;
  write(data: string): void;
}

export interface TerminalSessionOptions {
  invoke: Invoke;
  panelId: string;
  sessionId: string;
  /** Identifies this viewer to the host's visibility tracking. */
  viewerId: string;
  sink: TerminalSink;
  /** Runs before a restore reads the host's screen: learns the size to draw it at. */
  beforeSnapshot?: () => Promise<void>;
  /** The grid the host's snapshot was serialized at, right before it is drawn. Older hosts don't send one. */
  onSnapshotGrid?: (grid: TerminalSize) => void;
  /** A restore failed; the screen shows stale or no output until the next one. */
  onError?: (error: unknown) => void;
  /** Another screen now sets the size, so draw at `owner`'s; null when this phone does again. Runs before the screen is read. */
  onSizeOwner?: (owner: SizeOwner | null) => void;
  /** This screen is starting the panel: its shell, and any agent in it, are only now launching. */
  onStart?: () => void;
  /** The panel isn't running and the host didn't start it: this phone only watches. */
  onNotRunning?: () => void;
}

export interface TerminalSize {
  cols: number;
  rows: number;
}

/** The screen that sets a terminal's size: the one the person last used. */
export interface SizeOwner extends TerminalSize {
  label?: string;
}

export class TerminalSession {
  private size: TerminalSize | null = null;
  /** The size the host's PTY took from this screen during the current restore. The desktop resizes the same PTY, so it isn't kept across restores. */
  private hostSize: TerminalSize | null = null;
  /** Set while another screen owns the size. Older hosts have no owners: there, every resize is applied. */
  private owner: SizeOwner | null = null;
  /** The person just opened or used the terminal here, so the next resize takes its size. A reconnect alone doesn't. */
  private claiming = true;
  /** Settles once the resize that takes the size is answered or fails; typing waits for it. Rejects when it goes unanswered too long. */
  private claimAnswer: Promise<void> | null = null;
  /** Input waiting behind `claimAnswer`, so later keys queue behind it in order. */
  private inputWait: Promise<void> | null = null;
  /** Bumped by every size event and resize sent, so an older resize answer can't undo a newer one. */
  private sizeChanges = 0;
  private attached = false;
  /** Bumped by every restore and by `detach`, so stale restores stop writing. */
  private generation = 0;
  private live = false;
  /** Chunks of output received, drawn or not. */
  private outputSeen = 0;
  private pendingAck = 0;
  private ackInFlight = false;

  constructor(private readonly options: TerminalSessionOptions) {}

  /** The host's screen is drawn and new output streams in. */
  get isLive(): boolean {
    return this.live;
  }

  /** The host says when the size changes, so a phone that only watches needn't ask. */
  announcesSizes = false;

  /**
   * Shows the panel at `size` in two round trips: the start check, the PTY size and this viewer's
   * visibility go together, then the host's snapshot is read. Call again after reconnecting,
   * since the event stream does not replay output.
   */
  async restore(size: TerminalSize): Promise<void> {
    const generation = ++this.generation;
    this.size = size;
    this.hostSize = null;
    this.live = false;
    this.attached = true;
    const { invoke, panelId, sessionId, viewerId, sink } = this.options;
    // The screen can resize while the restore awaits the host; use the latest size.
    const cols = () => this.size?.cols ?? size.cols;
    const rows = () => this.size?.rows ?? size.rows;
    try {
      const [initialized] = await Promise.all([
        invoke('panels:checkInitialized', [panelId]),
        // Sized before the snapshot is read, so the host serializes it at the width this screen shows.
        // An unstarted panel ignores it and starts at the size below instead.
        this.sizeHostAt(cols(), rows()),
        invoke('terminal:setVisibility', [panelId, true, viewerId]),
        this.options.beforeSnapshot?.(),
      ]);
      if (generation !== this.generation) return;
      if (initialized !== true) {
        // A panel this screen starts has nothing to restore. Going live first
        // shows its first frame, which the host's snapshot can lag behind.
        sink.reset('');
        this.live = true;
        this.options.onStart?.();
        const started = await invoke('panels:initialize', [panelId, { sessionId, cols: cols(), rows: rows() }]);
        if (started === false && generation === this.generation) this.options.onNotRunning?.();
        return;
      }
      // The screen resized while the first trip was out.
      await this.sizeHostAt(cols(), rows());
      const state = await readSettledSnapshot(() => invoke('terminal:getState', [panelId]), () => this.outputSeen) as HostTerminalSnapshot | null;
      if (generation !== this.generation) return;
      this.announcesSizes = state?.grid !== undefined;
      // The PTY can resize after any separate lookup of its size; the snapshot's own grid matches its text.
      const grid = state?.grid;
      if (isDrawableGrid(grid)) this.options.onSnapshotGrid?.({ cols: grid.cols, rows: grid.rows });
      sink.reset(terminalSnapshotText(state));
      this.live = true;
      if (state?.isAlternateScreen && !this.owner) {
        // A restored full-screen app frame can't be trusted at a new size; a
        // forced resize makes the app itself repaint.
        await this.sizeHostAt(cols(), rows(), true);
      }
    } catch (error) {
      if (generation === this.generation) this.options.onError?.(error);
    }
  }

  /** Tells the host this screen's size, unless it knows; the host applies it while this screen owns the terminal's size. */
  private async sizeHostAt(cols: number, rows: number, force = false): Promise<void> {
    const claim = this.claiming;
    if (!force && !claim && this.hostSize?.cols === cols && this.hostSize.rows === rows) return;
    const options: TerminalResizeOptions = { force, claim, viewerId: this.options.viewerId };
    // One use claims once: spent as it goes out, so this screen's own size event, which can beat the answer, doesn't claim again.
    if (claim) this.claiming = false;
    const change = ++this.sizeChanges;
    const request = this.options.invoke('terminal:resize', [this.options.panelId, cols, rows, options]);
    // Sent in order, so the last size sent is the one the host has, whenever the answers arrive.
    this.hostSize = { cols, rows };
    if (claim) {
      // Typing waits until this resize is answered or fails, so the program reads this screen's
      // size first. Input sent before it settles could overtake it, so past the deadline the
      // waiting input fails instead. Later input goes as usual; the next tap claims again.
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const answered: Promise<void> = this.claimAnswer = new Promise<void>((resolve, reject) => {
        deadline = setTimeout(() => reject(new PaneError(
          ERR_TERMINAL_SIZE_UNANSWERED,
          'Not sent: the computer did not answer this phone taking the terminal\'s size.',
          'Send it again once the terminal is connected.',
        )), CLAIM_ANSWER_TIMEOUT_MS);
        request.then(() => resolve(), () => resolve());
      }).finally(() => {
        clearTimeout(deadline);
        if (this.claimAnswer === answered) this.claimAnswer = null;
      });
      answered.catch(() => undefined);
    }
    let answer: unknown;
    try {
      answer = await request;
    } catch {
      // Not delivered: the next use or restore claims again, and the size is sent again.
      if (claim) this.claiming = true;
      this.hostSize = null;
      return;
    }
    // A size event or resize after this one was sent is newer than its answer.
    if (!this.attached || change !== this.sizeChanges) return;
    const size = decodeOptionalBoundary(answer as JsonValue | undefined, terminalSizeAnswerSchema);
    if (size) this.setOwner(size.owned ? null : size);
  }

  /** True when the owner, or the size to draw at, changed. */
  private setOwner(owner: SizeOwner | null): boolean {
    const was = this.owner;
    if (owner?.cols === was?.cols && owner?.rows === was?.rows && owner?.label === was?.label) return false;
    this.owner = owner && { cols: owner.cols, rows: owner.rows, label: owner.label };
    this.options.onSizeOwner?.(this.owner);
    return true;
  }

  /** Handles one `terminal:size` event: the screen is read again at the new size. */
  receiveSize(payload: unknown): void {
    const size = decodeOptionalBoundary(payload as JsonValue | undefined, terminalSizeEventSchema);
    if (!size || size.panelId !== this.options.panelId || !this.attached || !this.size) return;
    this.sizeChanges++;
    if (this.setOwner(size.viewerId === this.options.viewerId ? null : size)) void this.restore(this.size);
  }

  /** The person tapped or typed here while another screen set the size: this one takes it back. */
  claimSize(latest?: TerminalSize): void {
    if (!this.owner || this.claiming || this.claimAnswer || !this.size) return;
    // The screen's newest size, which a settling resize may not have reported yet.
    if (latest) this.size = { cols: latest.cols, rows: latest.rows };
    this.claiming = true;
    void this.restore(this.size);
  }

  /**
   * Handles one `terminal:output` event. Output that arrives while a snapshot
   * is in flight is acked but not drawn, as on the desktop: the snapshot is
   * then read again. Events and invoke responses travel on separate
   * connections, so a chunk right at the boundary can be lost or drawn twice.
   */
  receiveOutput(payload: unknown): void {
    if (!isOutputPayload(payload) || payload.panelId !== this.options.panelId) return;
    this.outputSeen++;
    if (this.live) {
      this.options.sink.write(payload.output);
    } else {
      this.ack(payload.output.length);
    }
  }

  /**
   * The screen is done with `units` of output, counted in UTF-16 code units
   * (`string.length`) like the host's flow control. Acks are sent one at a
   * time and coalesced.
   */
  ack(units: number): void {
    this.pendingAck += units;
    if (this.ackInFlight || this.pendingAck === 0) return;
    const sending = this.pendingAck;
    this.pendingAck = 0;
    this.ackInFlight = true;
    this.options.invoke('terminal:ack', [this.options.panelId, sending])
      .catch(() => undefined)
      .finally(() => {
        this.ackInFlight = false;
        this.ack(0);
      });
  }

  /**
   * Sends keystrokes at once. The client keeps them in order and batches what
   * piles up behind a request in flight, so a scroll's wheel reports cost one
   * round trip, not one each, and a message sent after them is not held back.
   */
  async sendInput(data: string): Promise<void> {
    // Typing that takes the size goes out after the takeover resize, so the program reads this
    // screen's size; keys typed meanwhile queue behind it in order. If that resize goes unanswered
    // past its deadline, they all fail together and none is sent.
    const wait = this.inputWait ?? this.claimAnswer;
    if (wait) {
      const mine: Promise<void> = this.inputWait = wait.then(() => undefined);
      try {
        await mine;
      } finally {
        if (this.inputWait === mine) this.inputWait = null;
      }
    }
    await this.options.invoke('terminal:input', [this.options.panelId, data]);
  }

  resize(size: TerminalSize): void {
    if (this.size && this.size.cols === size.cols && this.size.rows === size.rows) return;
    this.size = size;
    // A report says this screen shows the terminal, so none goes out once it has left.
    if (!this.attached) return;
    // A lost resize only leaves the PTY at the old size until the next one.
    void this.sizeHostAt(size.cols, size.rows);
  }

  /** Tells the host nobody is watching, so it stops pacing the PTY to this screen. */
  detach(): void {
    this.generation++;
    this.hostSize = null;
    this.live = false;
    this.attached = false;
    // Coming back is opening it again.
    this.claiming = true;
    void this.options.invoke('terminal:setVisibility', [this.options.panelId, false, this.options.viewerId])
      .catch(() => undefined);
  }

  /** Re-announces this viewer; the host forgets viewers it hasn't heard from in a while. */
  keepAlive(): void {
    if (!this.live) return;
    void this.options.invoke('terminal:setVisibility', [this.options.panelId, true, this.options.viewerId])
      .catch(() => undefined);
  }
}

function isOutputPayload(value: unknown): value is { panelId: string; output: string } {
  if (typeof value !== 'object' || value === null) return false;
  const payload = value as Record<string, unknown>;
  return typeof payload.panelId === 'string' && typeof payload.output === 'string';
}
