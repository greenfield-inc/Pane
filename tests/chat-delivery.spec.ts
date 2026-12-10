import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// A send shows in the frame Enter is pressed (T-209): the box empties, the person's bubble (or a
// queued row) is drawn and the chat reads as working, before the host answers. The host's copy then
// takes the bubble's place. A send is called unconfirmed only once it fails to confirm.
const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');
const shots = process.env.PANE_VERIFY_DIR;

async function open(page: Page, query: string) {
  await page.route('**/chat-tab-composer.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.goto(`/chat-tab-composer.html?${query}`);
  await expect(page.getByRole('textbox', { name: 'Message Claude' })).toBeVisible();
}
const chips = (page: Page) => page.locator('.chat-composer .chat-attachment');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
/** Drops PNG images with these names onto the conversation, as the attachment journeys do. */
async function dropImages(page: Page, names: string[]) {
  const data = await page.evaluateHandle(({ names, png }) => {
    const transfer = new DataTransfer();
    for (const name of names) transfer.items.add(new File([Uint8Array.from(atob(png), char => char.charCodeAt(0))], name, { type: 'image/png' }));
    return transfer;
  }, { names, png: PNG });
  const target = page.getByRole('region', { name: 'Conversation messages' });
  for (const type of ['dragenter', 'dragover', 'drop']) await target.dispatchEvent(type, { dataTransfer: data });
}
const warning = (page: Page) => page.getByText('Delivery is unconfirmed.');
const bubbles = (page: Page, text: string) => page.getByRole('region', { name: 'Conversation messages' }).locator('.chat-user').filter({ hasText: text });
const shoot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}-${test.info().project.name}.png` }); };

interface SendProbe { keydown: number; frames: number; bubble: number; cleared: number; working: number; tops: number[]; docks: number[] }
declare global { interface Window { qaProbe?: SendProbe } }

/**
 * From the next Enter, each painted frame (counted, so a slow machine's long frames still count as one): in
 * which the bubble first shows and the box first reads empty, where
 * the bubble sits (it must never move), and the dock's height (it must never change).
 */
async function watchSend(page: Page, text: string) {
  await page.evaluate(sent => {
    const probe: SendProbe = { keydown: 0, frames: 0, bubble: 0, cleared: 0, working: 0, tops: [], docks: [] };
    window.qaProbe = probe;
    window.addEventListener('keydown', event => { if (event.key === 'Enter') probe.keydown ||= event.timeStamp; }, { capture: true, once: true });
    const tick = () => {
      if (probe.keydown) {
        probe.frames += 1;
        const frame = probe.frames;
        const bubble = [...document.querySelectorAll('.chat-viewport .chat-user')].find(element => element.textContent?.includes(sent));
        if (bubble) {
          probe.bubble ||= frame;
          const top = Math.round(bubble.getBoundingClientRect().top);
          if (probe.tops.at(-1) !== top) probe.tops.push(top);
        }
        if (!probe.cleared && document.querySelector<HTMLTextAreaElement>('textarea[data-chat-composer]')?.value === '') probe.cleared = frame;
        if (!probe.working && document.querySelector('button[aria-label="Stop agent turn"]')) probe.working = frame;
        const dock = document.querySelector<HTMLElement>('.chat-composer-footer')?.offsetHeight;
        if (dock !== undefined && probe.docks.at(-1) !== dock) probe.docks.push(dock);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, text);
}
const probe = (page: Page) => page.evaluate(() => {
  const seen = window.qaProbe;
  if (!seen) throw new Error('watchSend was not armed.');
  return { tops: seen.tops, docks: seen.docks, bubbleFrames: seen.bubble, sameFrame: seen.cleared === seen.bubble && seen.working === seen.bubble };
});

test('a send shows at once, before the host answers, and the host copy takes its place', async ({ page }) => {
  await open(page, 'send=slow&width=640');
  const input = page.getByRole('textbox', { name: 'Message Claude' });
  await input.fill('hello');
  await watchSend(page, 'hello');
  await input.press('Enter');
  await expect.poll(() => page.evaluate(() => window.qaSent.length)).toBe(1);
  // The host has not answered: the bubble is drawn, the box is empty and free, and the chat is working.
  await expect(bubbles(page, 'hello')).toHaveCount(1);
  await expect(input).toHaveValue('');
  await expect(input).toBeEditable();
  await expect(page.getByRole('button', { name: 'Stop agent turn' })).toBeVisible();
  await shoot(page, 'delivery-01-in-flight');
  await expect(warning(page)).toHaveCount(0);
  // The bubble's node, to show the host's copy takes its place rather than drawing a second one.
  await bubbles(page, 'hello').evaluate(element => element.setAttribute('data-qa-first', ''));
  await page.evaluate(() => window.qaReleaseSend?.());
  await expect(page.getByRole('button', { name: 'Stop agent turn' })).toHaveCount(0);
  await expect(bubbles(page, 'hello')).toHaveCount(1);
  await expect(bubbles(page, 'hello')).toHaveAttribute('data-qa-first', '');
  await expect(input).toHaveValue('');
  await expect(warning(page)).toHaveCount(0);
  const seen = await probe(page);
  // In the first painted frame or two after Enter, and the bubble and dock never moved.
  expect(seen.bubbleFrames).toBeLessThanOrEqual(2);
  // The box empties and the chat reads as working in that same frame.
  expect(seen.sameFrame).toBe(true);
  expect(seen.tops).toHaveLength(1);
  expect(seen.docks).toHaveLength(1);
  await shoot(page, 'delivery-02-confirmed');
});

test('the host copy arriving after its answer replaces the bubble in place, and nothing moves', async ({ page }) => {
  await open(page, 'send=held&width=640');
  const input = page.getByRole('textbox', { name: 'Message Claude' });
  await input.fill('held message');
  await watchSend(page, 'held message');
  await input.press('Enter');
  await expect(bubbles(page, 'held message')).toHaveCount(1);
  await bubbles(page, 'held message').evaluate(element => element.setAttribute('data-qa-first', ''));
  await expect.poll(() => page.evaluate(() => window.qaReleaseCopy !== undefined)).toBe(true);
  await page.evaluate(() => window.qaReleaseCopy?.());
  await expect(page.getByRole('button', { name: 'Stop agent turn' })).toHaveCount(0);
  await expect(bubbles(page, 'held message')).toHaveCount(1);
  await expect(bubbles(page, 'held message')).toHaveAttribute('data-qa-first', '');
  const seen = await probe(page);
  expect(seen.tops).toHaveLength(1);
  expect(seen.docks).toHaveLength(1);
});

test('a send the host refuses takes its bubble away and puts the text back in the box', async ({ page }) => {
  await open(page, 'send=refused&width=640');
  const input = page.getByRole('textbox', { name: 'Message Claude' });
  await input.fill('not this time');
  await input.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'This chat is stopped. Nothing was sent.' })).toBeVisible();
  await expect(input).toHaveValue('not this time');
  await expect(bubbles(page, 'not this time')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stop agent turn' })).toHaveCount(0);
});

test('a send while the agent works shows as a queued row at once, never as a bubble', async ({ page }) => {
  await open(page, 'send=slow&working=1&width=640');
  const input = page.getByRole('textbox', { name: 'Message Claude' });
  await input.fill('after this turn');
  await input.press('Enter');
  const queue = page.getByRole('list', { name: 'Queued messages' });
  await expect(queue.getByRole('listitem').filter({ hasText: 'after this turn' })).toHaveCount(1);
  await expect(bubbles(page, 'after this turn')).toHaveCount(0);
  await expect(input).toHaveValue('');
  // Not the host's yet: nothing on its row to press.
  await expect(queue.getByRole('button', { name: 'Remove from queue' })).toBeDisabled();
  await page.evaluate(() => window.qaReleaseSend?.());
  await expect(queue.getByRole('listitem').filter({ hasText: 'after this turn' })).toHaveCount(1);
  await expect(queue.getByRole('button', { name: 'Remove from queue' })).toBeEnabled();
  await expect(bubbles(page, 'after this turn')).toHaveCount(0);
});

test('a send that could not be confirmed says so and offers to check or retry', async ({ page }) => {
  await open(page, 'send=lost&width=640');
  const input = page.getByRole('textbox', { name: 'Message Claude' });
  await input.fill('hello');
  await input.press('Enter');
  await expect(warning(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check delivery' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry same message' })).toBeVisible();
  // It may have reached the host: the bubble stays, and the box is free for the next message.
  await expect(bubbles(page, 'hello')).toHaveCount(1);
  await expect(input).toHaveValue('');
  await shoot(page, 'delivery-03-unconfirmed');
  // Checking again keeps the warning on screen while the check runs.
  await page.getByRole('button', { name: 'Check delivery' }).click();
  await expect(warning(page)).toBeVisible();
});

test('a refused send with images gets them back, ahead of images added while it waited', async ({ page }) => {
  await open(page, 'files=1&send=slowRefused');
  const input = page.getByRole('textbox', { name: 'Message Claude' });
  await dropImages(page, ['first.png']);
  await expect(chips(page)).toHaveCount(1);
  await input.fill('Look at this');
  await input.press('Enter');
  await expect(chips(page)).toHaveCount(0);
  await expect(bubbles(page, 'Look at this')).toHaveCount(1);
  // Added while the host decides.
  await dropImages(page, ['later.png']);
  await expect(chips(page)).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.qaReleaseSend !== undefined)).toBe(true);
  await page.evaluate(() => window.qaReleaseSend?.());
  await expect(page.getByRole('alert')).toContainText('This chat is stopped.');
  await expect(input).toHaveValue('Look at this');
  await expect(chips(page)).toHaveText([/first\.png/, /later\.png/]);
  await expect(bubbles(page, 'Look at this')).toHaveCount(0);
});

test('a refused image-only send gets its image back', async ({ page }) => {
  await open(page, 'files=1&send=slowRefused');
  await dropImages(page, ['only.png']);
  await expect(chips(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(chips(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.qaReleaseSend !== undefined)).toBe(true);
  await page.evaluate(() => window.qaReleaseSend?.());
  await expect(page.getByRole('alert')).toContainText('This chat is stopped.');
  await expect(chips(page)).toHaveText([/only\.png/]);
  await expect(page.getByRole('textbox', { name: 'Message Claude' })).toHaveValue('');
});

test('a send refused while its chat is away comes back into the box when it is shown again', async ({ page }) => {
  await open(page, 'send=slowRefused');
  const input = page.getByRole('textbox', { name: 'Message Claude' });
  await input.fill('first message');
  await input.press('Enter');
  await expect(input).toHaveValue('');
  await page.evaluate(() => window.qaShowPanel(false));
  await expect(input).toHaveCount(0);
  await page.evaluate(() => window.qaReleaseSend?.());
  await page.evaluate(() => window.qaShowPanel(true));
  await expect(input).toHaveValue('first message');
  await expect(bubbles(page, 'first message')).toHaveCount(0);
});

test('a send refused after its chat was left and shown again goes ahead of what was typed since, and sends with it', async ({ page }) => {
  await open(page, 'send=slowRefused');
  const input = page.getByRole('textbox', { name: 'Message Claude' });
  await input.fill('first message');
  await input.press('Enter');
  await page.evaluate(() => window.qaSwitchAway());
  await expect(input).toHaveValue('');
  await input.fill('second thought');
  await page.evaluate(() => window.qaReleaseSend?.());
  await expect(input).toHaveValue('first message\nsecond thought');
  await expect(page.getByRole('alert')).toContainText('This chat is stopped.');
  await input.press('Enter');
  await expect.poll(() => page.evaluate(() => window.qaSent.map(request => request.text))).toEqual(['first message', 'first message\nsecond thought']);
});

test('a Session picked while the last send is unconfirmed stays picked for the next one', async ({ page }) => {
  await open(page, 'mentions=all&sessions=1&send=slow');
  const input = page.getByRole('textbox', { name: 'Message Claude' });
  await input.fill('first');
  await input.press('Enter');
  await input.pressSequentially('@omms');
  await expect(page.getByRole('option', { name: /Omni Chat \+ MMS.*Studio/ })).toBeVisible();
  await input.press('Tab');
  await expect(input).toHaveValue('@Omni Chat + MMS ');
  await page.evaluate(() => window.qaReleaseSend?.());
  await expect.poll(() => page.evaluate(() => window.qaSent.length)).toBe(1);
  await expect(page.getByRole('button', { name: 'Stop agent turn' })).toHaveCount(0);
  await input.press('End');
  await input.pressSequentially('please summarize');
  await input.press('Enter');
  await expect.poll(() => page.evaluate(() => window.qaSent.length)).toBe(2);
  await page.evaluate(() => window.qaReleaseSend?.());
  expect(await page.evaluate(() => window.qaSent[1].text)).toMatch(/^@Omni Chat \+ MMS please summarize\n\nPane Session references:\n\[/);
});

test('a send from an older page goes out at once, and holds the send slot while the newest messages load', async ({ page }) => {
  await open(page, 'turns=400&window=650&send=slow');
  const earlier = page.getByRole('button', { name: /^Earlier messages/ });
  await expect(async () => {
    await page.locator('.chat-viewport').evaluate(element => { element.scrollTop = 0; });
    await expect(earlier).toBeInViewport({ timeout: 200 });
  }).toPass();
  await earlier.click();
  await expect(page.getByRole('button', { name: 'Newer messages' })).toBeAttached();
  await page.evaluate(() => { window.qaHoldReads = true; });
  const input = page.getByRole('textbox', { name: 'Message Claude' });
  await input.fill('from the past');
  await input.press('Enter');
  // Delivery doesn't wait for the newest messages to load, and a second Enter can't send over it.
  await expect.poll(() => page.evaluate(() => window.qaSent.map(request => request.text))).toEqual(['from the past']);
  await input.fill('second');
  await input.press('Enter');
  await expect(input).toHaveValue('second');
  await expect.poll(() => page.evaluate(() => [window.qaReleaseRead !== undefined, window.qaReleaseSend !== undefined])).toEqual([true, true]);
  await page.evaluate(() => { window.qaHoldReads = false; window.qaReleaseRead?.(); window.qaReleaseSend?.(); });
  // The window is the newest again, ending with the host's copy, once (the DOM draws a long window in parts).
  await expect.poll(() => page.evaluate(() => {
    const { transcript, hasNewer, outgoing } = window.qaViewer.snapshot();
    const id = `user:${window.qaSent[0].operationId}`;
    return { hasNewer, outgoing: !!outgoing, last: transcript?.messages.at(-1)?.id === id, copies: transcript?.messages.filter(message => message.id === id).length };
  })).toEqual({ hasNewer: false, outgoing: false, last: true, copies: 1 });
  expect(await page.evaluate(() => window.qaSent.length)).toBe(1);
});
