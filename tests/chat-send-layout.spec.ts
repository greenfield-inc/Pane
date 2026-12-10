import { expect, test, type Page } from '@playwright/test';
import { isolatedPane } from './isolatedPane';
import { endMark, launchWithScriptedAgent, seedChatSessions, withFakeClaude } from './scriptedChats';

/**
 * A send to an idle chat lays out once (T-210): the host publishes one view per send, so the
 * message never shows as a queued row for a frame, the dock keeps its height, and the new bubble
 * never drops back down (it moved 80 px when the queued row went away). Hard checks only, no
 * timing. An isolated Pane (D-288) with the scripted ACP agent; "think <ms>" stands in for a
 * model's time to first token.
 */

const SENDS = 4;
const THINK_MS = 400;

interface SendProbe {
  keydown?: number;
  replyAt?: number;
  /** Set once the layout entries for Enter to the first token have all been read. */
  done: boolean;
  queuedRowSeen: boolean;
  docks: number[];
  bubbleTops: number[];
  /** Layout shifts inside the conversation, from Enter to the first token. */
  shifts: string[];
}
declare global { var __sendProbe: SendProbe | undefined; }

interface LayoutShiftEntry extends PerformanceEntry {
  sources: ReadonlyArray<{ node: Node | null }>;
}

/** Watches every frame from Enter until the reply's first chunk is on screen. */
async function arm(page: Page, token: string): Promise<void> {
  await page.evaluate(token => {
    const probe: SendProbe = { done: false, queuedRowSeen: false, docks: [], bubbleTops: [], shifts: [] };
    globalThis.__sendProbe = probe;
    const region = () => document.querySelector('[aria-label="Conversation messages"]');
    const replies = () => (region()?.textContent ?? '').split('You said:').length;
    const before = replies();
    window.addEventListener('keydown', event => { if (event.key === 'Enter') probe.keydown ??= performance.now(); }, { capture: true, once: true });
    const watch = () => {
      if (probe.keydown === undefined || probe.replyAt !== undefined) return;
      // The scripted agent streams 12 characters a chunk: "You said: th…".
      if (replies() > before) { probe.replyAt = performance.now(); return; }
      if (document.querySelector('[aria-label="Queued messages"]')) probe.queuedRowSeen = true;
    };
    // A queued row that lives for less than a frame is still a mutation.
    const observer = new MutationObserver(watch);
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    // LayoutShift isn't in TypeScript's DOM types: its sources are the nodes that moved.
    const isLayoutShift = (entry: PerformanceEntry): entry is LayoutShiftEntry => entry.entryType === 'layout-shift' && 'sources' in entry;
    // Entries arrive after the frame they happened in, so each is kept with its time and judged
    // against Enter and the first token only once both are known and the pending ones are read.
    const seen: Array<{ at: number; node: string }> = [];
    const record = (entries: PerformanceEntryList) => {
      for (const entry of entries) {
        if (!isLayoutShift(entry)) continue;
        for (const source of entry.sources) {
          const node = source.node instanceof Element ? source.node : source.node?.parentElement;
          if (node && region()?.contains(node)) seen.push({ at: entry.startTime, node: `${node.tagName}.${String(node.className)}` });
        }
      }
    };
    const shifts = new PerformanceObserver(list => record(list.getEntries()));
    shifts.observe({ type: 'layout-shift', buffered: false });
    const finish = () => {
      record(shifts.takeRecords());
      shifts.disconnect();
      const { keydown, replyAt } = probe;
      if (keydown !== undefined && replyAt !== undefined) probe.shifts = seen.filter(shift => shift.at >= keydown && shift.at < replyAt).map(shift => `${Math.round(shift.at - keydown)}ms ${shift.node}`);
      probe.done = true;
    };
    let framesAfterReply = 0;
    const frame = () => {
      watch();
      if (probe.keydown !== undefined && probe.replyAt === undefined) {
        const dock = document.querySelector<HTMLElement>('.chat-composer-footer');
        if (dock) probe.docks.push(dock.offsetHeight);
        const bubble = [...(region()?.querySelectorAll<HTMLElement>('*') ?? [])].filter(element => element.childElementCount === 0 && element.textContent?.includes(token)).at(-1);
        if (bubble) probe.bubbleTops.push(Math.round(bubble.getBoundingClientRect().top));
      }
      if (probe.replyAt !== undefined) {
        observer.disconnect();
        // Two more frames, so the reply frame's own layout entries have been queued; then read them all.
        if (++framesAfterReply > 2) { finish(); return; }
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, token);
}

test('a send to an idle chat never shows a queued row, and the dock and bubble do not jump (T-210)', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const pane = isolatedPane('chat-send-layout');
  withFakeClaude(pane);
  // Long enough to scroll, so the bubble's place depends on the dock's height.
  const [chat] = await seedChatSessions(pane, baseURL, [{ name: 'layout', turns: 20 }]);
  const { app, page } = await launchWithScriptedAgent(pane, baseURL);
  try {
    // Onboarding's dialogs (agent picker, project, devices) can open after dismissDialogs stops looking.
    const skip = page.getByRole('dialog').getByRole('button', { name: /^Skip/ }).first();
    await page.addLocatorHandler(skip, () => skip.click(), { noWaitAfter: true });
    await page.getByTestId(`orchestration-session-${chat.id}`).click();
    await expect(page.locator('[aria-label="Conversation messages"]').filter({ hasText: endMark(chat.name) }).first()).toBeVisible({ timeout: 60_000 });
    const box = page.locator('textarea[data-chat-composer]:visible').first();
    for (let index = 0; index < SENDS; index++) {
      const token = `layout-${index}-${Math.random().toString(36).slice(2, 8)}`;
      await expect(page.getByRole('button', { name: 'Stop agent turn' })).toHaveCount(0, { timeout: 15_000 });
      await box.click();
      await box.fill(`think ${THINK_MS} ${token}`);
      await arm(page, token);
      await box.press('Enter');
      await page.waitForFunction(() => globalThis.__sendProbe?.done === true, undefined, { timeout: 15_000, polling: 50 });
      const probe = await page.evaluate(() => globalThis.__sendProbe!);
      if (process.env.CHAT_SEND_LAYOUT_DEBUG) console.log(JSON.stringify({ index, ...probe }));
      expect(probe.queuedRowSeen, `send ${index}: the message showed as a queued row`).toBe(false);
      expect(probe.bubbleTops.length, `send ${index}: the bubble was on screen before the reply`).toBeGreaterThan(0);
      expect(new Set(probe.docks), `send ${index}: the dock kept its height`).toEqual(new Set([probe.docks[0]]));
      // The bubble may rise as the working row lands under it; it never drops back down.
      const drops = probe.bubbleTops.slice(1).filter((top, frame) => top > probe.bubbleTops[frame]);
      expect(drops, `send ${index}: the bubble moved down (${probe.bubbleTops.join(', ')})`).toEqual([]);
      expect(probe.shifts, `send ${index}: layout shifts in the conversation`).toEqual([]);
    }
  } finally {
    await app.close().catch(() => undefined);
  }
});
