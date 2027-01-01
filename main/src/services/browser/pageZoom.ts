import { boundary, decodeBoundary, type JsonObject, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { BROWSER_ZOOM_MAX, BROWSER_ZOOM_STEPS, nextZoom, pinchFactor, type ZoomStep } from '../../../../shared/utils/zoomSteps';
import { attachDebugger, type DebuggableContents } from '../debuggerLifetime';
import { PANE_WORLD_ID } from './pageScript';

/** The parts of a WebContents zooming uses (Electron's WebContents fits). */
export interface ZoomableContents extends DebuggableContents {
  setVisualZoomLevelLimits(minimum: number, maximum: number): Promise<void>;
  executeJavaScriptInIsolatedWorld(worldId: number, scripts: { code: string }[], userGesture?: boolean): Promise<JsonValue>;
  on(event: 'did-navigate' | 'did-stop-loading', listener: () => void): void;
  debugger: DebuggableContents['debugger'] & { sendCommand(method: string, params?: JsonObject): Promise<JsonValue> };
}

/** A pinch over the page: how much it scales, about a point of the view in CSS pixels. */
export interface PagePinch { factor: number; x: number; y: number }

/** The part of the page on screen: its zoom, where it starts in the page's viewport, and its size there. */
const viewSchema = boundary.object({ scale: boundary.number, left: boundary.number, top: boundary.number, width: boundary.number, height: boundary.number });
type PageView = ReturnType<typeof viewSchema.decode>;
const pinchSchema = boundary.optional(boundary.object({ factor: boundary.number, x: boundary.number, y: boundary.number }));

const READ_VIEW = '(() => { const v = visualViewport; return { scale: v.scale, left: v.offsetLeft, top: v.offsetTop, width: v.width, height: v.height }; })()';

/**
 * What the person pinched since the last call, or null. The first call in a document starts
 * listening. A page that handles the pinch itself (a map) keeps it. Not passive, so a mouse's
 * Ctrl+wheel zooms without also scrolling.
 */
const TAKE_PINCH = `(() => {
  const own = globalThis.__paneZoom ??= (() => {
    const state = { pinch: null };
    const factorOf = ${pinchFactor.toString()};
    addEventListener('wheel', event => {
      if (!event.ctrlKey || event.defaultPrevented) return;
      event.preventDefault();
      const v = visualViewport;
      state.pinch = { factor: (state.pinch?.factor ?? 1) * factorOf(event.deltaY), x: (event.clientX - v.offsetLeft) * v.scale, y: (event.clientY - v.offsetTop) * v.scale };
    }, { passive: false });
    return state;
  })();
  const pinch = own.pinch;
  own.pinch = null;
  return pinch;
})()`;

/**
 * Moves the enlarged view to a box of the page's viewport. Scrolling to a fixed element moves only
 * the enlarged view, never the page, so a marker stands in the box for the length of this call.
 */
function showBox({ left, top, width, height }: Omit<PageView, 'scale'>): string {
  const style = JSON.stringify({ all: 'initial', position: 'fixed', display: 'block', visibility: 'hidden', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  return `(() => {
    const marker = document.createElement('pane-zoom-view');
    for (const [name, value] of Object.entries(${style})) marker.style.setProperty(name, value, 'important');
    document.documentElement.append(marker);
    marker.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    marker.remove();
  })()`;
}

/** How long the page may take to answer; one blocked by a dialog never does. */
const ANSWER_MS = 3_000;
/** Enough tries for a page whose process has not been told it may zoom yet. */
const TRIES = 3;

/**
 * Zooms one page the way a pinch on a phone does: it enlarges what the page shows, and scrolling
 * moves around it. Ordinary page zoom (setZoomFactor) lays the page out again instead, so a picture
 * the page fits to the window's height stays the same size, and it zooms every tab of that origin.
 * A new page starts at 100%; a reload keeps the zoom.
 *
 * The debugger is the only way to set this zoom on Electron, and stays attached for the next one.
 */
export class PageZoomer {
  private current = 1;
  private used = false;
  private held = false;
  private work: Promise<void> = Promise.resolve();
  private pinching = false;
  private morePinch = false;
  /** The view last asked for, and the one Chromium rounded it to. */
  private aimed: { asked: PageView; got: PageView } | undefined;
  /** The zoomed view to put back when Chromium drops it; none once another page loads. */
  private seen: PageView | undefined;
  /** Chromium may have dropped the zoom, and the page has not answered whether it did. */
  private unsure = false;
  private readonly listeners = new Set<(zoom: number) => void>();

  constructor(private readonly contents: ZoomableContents) {
    // A page nobody zoomed is never asked.
    const refresh = () => { if (this.used) void this.next(async () => { this.note((await this.read()).scale); }).catch(() => undefined); };
    contents.on('did-navigate', () => { this.seen = undefined; refresh(); });
    contents.on('did-stop-loading', refresh);
  }

  /** The page's zoom, 1 being 100%. */
  get zoom(): number {
    return this.held ? 1 : this.current;
  }

  /** Hears each change of the zoom; returns the unsubscribe. */
  onChange(listener: (zoom: number) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A phone's layout sets its own scale: the page can't be zoomed while `held`. */
  hold(held: boolean): void {
    if (this.held === held) return;
    this.held = held;
    // Chromium drops the zoom with the size.
    this.current = 1;
    this.seen = undefined;
    this.unsure = false;
    for (const listener of this.listeners) listener(1);
  }

  /** One step about the middle of the view, or its top edge while that is the page's; returns the zoom it left. */
  step(step: ZoomStep): Promise<number> {
    return this.change(zoom => (step === 'reset' ? 1 : nextZoom(BROWSER_ZOOM_STEPS, zoom, step === 'in' ? 1 : -1)));
  }

  /** Zooms about the pinch's point, which stays where it is. */
  pinch({ factor, x, y }: PagePinch): Promise<number> {
    return this.change(zoom => zoom * factor, { x, y });
  }

  /**
   * The person turned the wheel with Ctrl over the page, which is also how a trackpad pinch
   * arrives. Chromium offers a pinch in a <webview> to Pane's window, never to the page, so Pane
   * takes it from the page's wheel events and zooms here.
   */
  async personPinched(): Promise<void> {
    this.morePinch = true;
    if (this.pinching) return;
    this.pinching = true;
    try {
      while (this.morePinch) {
        this.morePinch = false;
        const pinch = decodeBoundary(await this.run(TAKE_PINCH) ?? undefined, pinchSchema);
        if (pinch) await this.pinch(pinch);
      }
    } finally {
      this.pinching = false;
    }
  }

  /**
   * Runs work that can put a zoomed page back to 100% (a capture of a box, a new size), and then gives
   * the page its zoom back. Zoom changes wait for it, so it never undoes one that `zoom` goes on reporting.
   */
  keeping<Result>(work: () => Promise<Result>): Promise<Result> {
    return this.next(async () => {
      // The person may have scrolled since the last zoom.
      if (this.zoom !== 1 && !this.unsure) await this.look().catch(() => undefined);
      try {
        return await work();
      } finally {
        await this.putBack();
      }
    });
  }

  /** Gives the page its zoom back after work that ended later than `keeping` waited for it. */
  restore(): Promise<void> {
    return this.next(() => this.putBack());
  }

  /** Waits until `zoom` is the page's own, for input that is mapped by it. A page at 100% never waits. */
  async settled(): Promise<void> {
    if (this.zoom === 1) return;
    await this.work;
    if (this.unsure) await this.restore();
  }

  private async putBack(): Promise<void> {
    if (this.zoom === 1) return;
    this.unsure = true;
    try {
      const view = this.seen;
      const now = await this.read();
      const { current: scale } = this;
      // Another page loaded meanwhile: its zoom is its own.
      if (!view || view !== this.seen || Math.abs(now.scale - scale) < 0.01) this.note(now.scale);
      // The work may have changed the page's size, so the view is as large as the page is now.
      else await this.show({ scale, left: view.left, top: view.top, width: now.width * now.scale / scale, height: now.height * now.scale / scale });
      this.unsure = false;
    } catch {
      // A page blocked by a dialog does not answer; `settled` asks again.
    }
  }

  private async look(): Promise<void> {
    const seen = this.seen;
    const now = await this.read();
    if (seen && seen === this.seen) this.seen = now;
  }

  private change(to: (zoom: number) => number, about?: { x: number; y: number }): Promise<number> {
    return this.next(async () => {
      if (this.held) return 1;
      this.used = true;
      const view = this.unrounded(await this.read());
      const scale = Math.min(Math.max(to(view.scale), 1), BROWSER_ZOOM_MAX);
      const size = { width: view.width * view.scale, height: view.height * view.scale };
      // A view still at its top stays there: a short page's text, or a tall picture's title, never leaves upwards.
      const { x, y } = about ?? { x: size.width / 2, y: view.top < 1 ? 0 : size.height / 2 };
      await this.show({
        scale,
        left: view.left + x / view.scale - x / scale,
        top: view.top + y / view.scale - y / scale,
        width: size.width / scale,
        height: size.height / scale,
      });
      return this.current;
    });
  }

  private async show(view: PageView): Promise<void> {
    attachDebugger(this.contents);
    for (let tries = 1; ; tries += 1) {
      // Sent together, so the page never paints the new zoom at the old place.
      await answered(Promise.all([
        this.contents.debugger.sendCommand('Emulation.setPageScaleFactor', { pageScaleFactor: view.scale }),
        view.scale === 1 ? undefined : this.contents.debugger.sendCommand('Runtime.evaluate', { expression: showBox(view) }),
      ]));
      const got = await this.read();
      if (Math.abs(got.scale - view.scale) < 0.01 || tries === TRIES) {
        this.aimed = { asked: view, got };
        this.seen = got;
        this.unsure = false;
        return this.note(got.scale);
      }
      // Electron keeps pages at 100% until they are allowed more.
      await this.contents.setVisualZoomLevelLimits(1, BROWSER_ZOOM_MAX);
    }
  }

  /**
   * Chromium rounds where a view starts. Steps that each began at the rounded place would drift away
   * from the pinch's point, so one that finds the view where the last left it goes on from what that asked for.
   */
  private unrounded(now: PageView): PageView {
    if (!this.aimed) return now;
    const { asked, got } = this.aimed;
    const near = (a: PageView, b: PageView, by: number) => Math.abs(a.left - b.left) < by && Math.abs(a.top - b.top) < by;
    const untouched = now.scale === got.scale && now.width === got.width && now.height === got.height && near(now, got, 0.01);
    // Further off than rounding, the page's edge stopped it.
    return untouched && near(asked, got, 1) ? { ...now, left: asked.left, top: asked.top } : now;
  }

  private async read(): Promise<PageView> {
    return decodeBoundary(await this.run(READ_VIEW), viewSchema);
  }

  private run(code: string): Promise<JsonValue> {
    return answered(this.contents.executeJavaScriptInIsolatedWorld(PANE_WORLD_ID, [{ code }], false));
  }

  private note(zoom: number): void {
    if (this.held || zoom === this.current) return;
    this.current = zoom;
    for (const listener of this.listeners) listener(zoom);
  }

  /** One change at a time, so quick presses each step from where the last one ended. */
  private next<Result>(work: () => Promise<Result>): Promise<Result> {
    const run = this.work.then(work);
    this.work = run.then(() => undefined, () => undefined);
    return run;
  }
}

function answered<Value>(work: Promise<Value>): Promise<Value> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The page did not answer.')), ANSWER_MS); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const zoomers = new WeakMap<ZoomableContents, PageZoomer>();

/** The page's one zoomer: its tab's toolbar and keys, and other screens streaming it, share the zoom. */
export function pageZoomer(contents: ZoomableContents): PageZoomer {
  let zoomer = zoomers.get(contents);
  if (!zoomer) {
    zoomer = new PageZoomer(contents);
    zoomers.set(contents, zoomer);
  }
  return zoomer;
}
