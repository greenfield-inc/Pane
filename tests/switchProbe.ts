import type { Page } from '@playwright/test';
import type { SwitchMark } from '../shared/switchMarks';

declare global {
  /** The rAF probe's result for the switch in flight (armVisibleProbe below). */
  var __paneSwitchProbe: ProbeResult | undefined;
}

/**
 * When a switch's chat is on screen, timed in the page (T-87, T-116). Arm it, trigger the switch,
 * then read it. t0 is the trigger's first input event (click or keydown, capture phase).
 *
 * - visible: the first frame with the chat's composer laid out and the last message's marker (the
 *   text `mark`) wholly inside the conversation's scroll viewport, above the composer; painted: the frame after.
 * - focused: when `focuses`, the first frame with focus in the composer.
 * - cancelled: set from outside (the remote rig, once a switch has landed elsewhere) to end the
 *   probe at its next frame, as a timeout does.
 * - seen: the first frame with the last message's marker on screen in any conversation view, live
 *   or not (another machine's chat held from the mirror while the window switches there).
 * - blanks: with `watchMs`, the probe keeps looking until that long after the chat was painted and
 *   records each stretch, from when it was first seen, that the chat went off screen again (a
 *   blank-and-redraw), [from, to] in page time.
 */
export interface ProbeResult { input?: number; seen?: number; visible?: number; painted?: number; focused?: number; timedOut?: boolean; cancelled?: boolean; blanks?: Array<[number, number | null]> }

export async function armVisibleProbe(page: Page, { panelId, mark, focuses, timeoutMs = 60_000, watchMs = 0 }: { panelId: string; mark: string; focuses: boolean; timeoutMs?: number; watchMs?: number }): Promise<void> {
  await page.evaluate(({ panelId, mark, focuses, timeoutMs, watchMs }) => {
    globalThis.__paneSwitchMarks = [];
    const done: ProbeResult = {};
    globalThis.__paneSwitchProbe = done;
    const started = performance.now();
    const input = (event: Event) => { done.input ??= event.timeStamp; };
    window.addEventListener('click', input, { capture: true, once: true });
    window.addEventListener('keydown', input, { capture: true, once: true });
    const laidOut = (element: Element | null | undefined) => !!element && element.getClientRects().length > 0;
    /**
     * The last message's marker itself (not its whole paragraph) lies wholly inside the conversation's
     * scroll viewport and above the composer, which floats over the viewport's bottom (#1731 review F-2).
     */
    const markerOnScreen = (region: Element) => {
      if (!laidOut(region) || !region.textContent?.includes(mark)) return false;
      const viewport = region.getBoundingClientRect();
      const footer = region.parentElement?.querySelector(':scope > .chat-composer-footer');
      const clearBottom = footer && laidOut(footer) ? Math.min(viewport.bottom, footer.getBoundingClientRect().top) : viewport.bottom;
      const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent?.indexOf(mark) ?? -1;
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + mark.length);
        const rects = Array.from(range.getClientRects()).filter(rect => rect.height > 0);
        return rects.length > 0 && rects.every(rect => rect.top >= viewport.top && rect.bottom <= clearBottom);
      }
      return false;
    };
    const markerShown = () => Array.from(document.querySelectorAll('[aria-label="Conversation messages"]')).some(markerOnScreen);
    const tick = () => {
      const now = performance.now();
      const composer = document.querySelector<HTMLTextAreaElement>(`textarea[data-chat-composer="${CSS.escape(panelId)}"]`);
      const shown = markerShown();
      if (done.seen === undefined && shown) done.seen = now;
      if (done.visible === undefined) {
        if (shown && laidOut(composer)) done.visible = now;
      } else if (done.painted === undefined && now > done.visible) done.painted = now;
      // From the first frame the chat was seen, in any view, every frame it is gone again is a blank.
      if (done.seen !== undefined && watchMs > 0) {
        const blanks = (done.blanks ??= []);
        const open = blanks.at(-1);
        if (!shown && (!open || open[1] !== null)) blanks.push([now, null]);
        else if (shown && open && open[1] === null) open[1] = now;
      }
      if (focuses && done.focused === undefined && composer && document.activeElement === composer) done.focused = now;
      const finished = done.painted !== undefined && (!focuses || done.focused !== undefined) && now - done.painted >= watchMs;
      if (finished || done.cancelled || now - started > timeoutMs + watchMs) {
        done.timedOut = !finished;
        window.removeEventListener('click', input, { capture: true });
        window.removeEventListener('keydown', input, { capture: true });
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { panelId, mark, focuses, timeoutMs, watchMs });
}

/** Waits for the armed probe to finish (or give up after its timeout in the page), then returns it with the switch marks. */
export async function readVisibleProbe(page: Page): Promise<{ done: ProbeResult; marks: SwitchMark[] }> {
  await page.waitForFunction(() => globalThis.__paneSwitchProbe?.timedOut !== undefined, undefined, { timeout: 90_000, polling: 50 });
  return page.evaluate(() => ({ done: globalThis.__paneSwitchProbe ?? {}, marks: globalThis.__paneSwitchMarks ?? [] }));
}
