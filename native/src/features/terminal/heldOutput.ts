/** While covered, held output is drawn anyway once this many characters wait, well under the host's 100k pause. */
export const HOLD_LIMIT = 32_000;
/** While covered, held output is drawn at least this often, so a terminal query the agent sends is still answered. */
export const HOLD_MAX_MS = 1_000;

/**
 * Terminal output waiting to be drawn. In view, it is drawn on the next frame and the page acks
 * what it drew (`drawn`). While covered (Home over the Pane, a sheet, another screen), it is held
 * and drawn at most once a second, but each chunk is acked to the host as it arrives: the host
 * pauses a PTY whose viewers fall 100k behind (main/src/ptyHost/flowControl.ts), and a covered
 * Pane must never slow its agent. The page's later acks for that held output are not sent again.
 */
export class HeldOutput {
  private text = '';
  /** Acked on arrival, still waiting here. */
  private prepaidHeld = 0;
  /** Acked on arrival, handed to the page, whose `drawn` for them is not sent again. */
  private prepaidDrawn = 0;
  private heldSince: number | null = null;

  constructor(private readonly ack: (units: number) => void) {}

  get waiting(): boolean {
    return this.text.length > 0;
  }

  /** Output arrived. Returns whether to draw it on the next frame. */
  add(data: string, covered: boolean, now: number): boolean {
    this.text += data;
    if (!covered) return true;
    this.ack(data.length);
    this.prepaidHeld += data.length;
    this.heldSince ??= now;
    return this.text.length > HOLD_LIMIT || now - this.heldSince >= HOLD_MAX_MS;
  }

  /** Everything waiting, to hand to the page. */
  take(): string {
    const text = this.text;
    this.text = '';
    this.prepaidDrawn += this.prepaidHeld;
    this.prepaidHeld = 0;
    this.heldSince = null;
    return text;
  }

  /** The page drew `units`: acks the part that wasn't acked when it arrived. */
  drawn(units: number): void {
    const credited = Math.min(this.prepaidDrawn, units);
    this.prepaidDrawn -= credited;
    if (units > credited) this.ack(units - credited);
  }

  /** A fresh screen replaces what waits: acks what wasn't acked yet. */
  discard(): void {
    const owed = this.text.length - this.prepaidHeld;
    this.text = '';
    this.prepaidHeld = 0;
    this.heldSince = null;
    if (owed > 0) this.ack(owed);
  }

  /** A page that loads again never reports what the old one was given. */
  pageReloaded(): void {
    this.prepaidDrawn = 0;
  }
}
