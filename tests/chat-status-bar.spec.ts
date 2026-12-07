import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// D-222, D-253, D-255, D-267: one footer line above the composer with context left, the Pane's PR, background tasks and queued messages; each opens what it names,
// and "…", on the composer's row after the mic, picks which show, remembered on this device. With nothing to show the line takes no room.
// "…" is always somewhere: a chat whose composer row can't hold it (read-only, watch-only, too narrow) keeps it on the line.
const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');
const shots = process.env.PANE_VERIFY_DIR;

async function open(page: Page, query: string, ready = '.chat-composer') {
  await page.route('**/chat-tab-composer.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.goto(`/chat-tab-composer.html?${query}`);
  await expect(page.locator(ready)).toBeVisible();
}
const calls = (page: Page) => page.evaluate(() => window.qaCalls);
const width = () => test.info().project.name === 'phone' ? 360 : 640;
// Screenshots use a wide desktop column, so the send-now hint shows.
const shotWidth = () => test.info().project.name === 'phone' ? 360 : 960;
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Chat status' });
/** "…": the status bar's menu, on the composer's row. */
const more = (page: Page) => page.locator('.chat-composer-actions').getByRole('button', { name: 'Choose what the status bar shows' });
/** "…" on the status line, where it sits when the composer's row can't hold it. */
const lineMore = (page: Page) => bar(page).getByRole('button', { name: 'Choose what the status bar shows' });
const everyMore = (page: Page) => page.getByRole('button', { name: 'Choose what the status bar shows' });
/** Opens "…" on the line and unticks every item: the line and its "…" stay, and Reset brings the items back. */
async function hideEveryItemFromTheLine(page: Page) {
  await lineMore(page).click();
  const menu = page.getByRole('dialog', { name: 'Status bar items' });
  for (const box of await menu.getByRole('checkbox').all()) await box.uncheck();
  // Unticking the last item leaves the menu open and its "…" in place.
  await expect(menu).toBeVisible();
  await expect(lineMore(page)).toBeVisible();
  await expect(bar(page).locator('.chat-status-cell')).toHaveCount(0);
  await menu.getByRole('button', { name: 'Reset to default' }).click();
  await expect(bar(page).getByRole('button', { name: '2 tasks' })).toBeVisible();
}

test('the bar shows every default item, in order', async ({ page }) => {
  await open(page, `status=1&working=1&queue=2&mode=acceptEdits&width=${width()}`);
  // What a sighted reader sees: screen-reader-only words left out.
  const text = await bar(page).locator('.chat-status-items').evaluate(items => {
    const copy = items.cloneNode(true);
    if (!(copy instanceof HTMLElement)) return '';
    copy.querySelectorAll('.sr-only').forEach(hidden => hidden.remove());
    return (copy.textContent ?? '').replace(/\s+/g, ' ');
  });
  const phone = test.info().project.name === 'phone';
  // The phone's line is compact: the percentage alone, the PR's number alone.
  const expected = phone ? ['41%', '#1272', '2 tasks', '2 queued'] : ['Ctx 41%', '#1272 · Open', '2 tasks', '2 queued'];
  // Model and mode stay on the composer row, not in the bar (D-267).
  expect(text).not.toContain('Opus 5.5');
  expect(text).not.toContain('Accept edits');
  let at = -1;
  for (const part of expected) {
    const next = text.indexOf(part, at + 1);
    expect(next, `${part} follows`).toBeGreaterThan(at);
    at = next;
  }
});

test('context left opens its detail and turns amber near the limit; with no usage it is absent', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  const context = bar(page).getByRole('button', { name: /41% left/ });
  await expect(context).not.toHaveAttribute('data-tone', 'warning');
  await context.click();
  const detail = page.getByRole('dialog', { name: 'Context left' });
  await expect(detail).toContainText('41% of context left');
  await expect(detail).toContainText('118k of 200k tokens used');
  await detail.getByRole('button', { name: 'Clear conversation' }).click();
  await expect.poll(() => calls(page)).toEqual(['clear']);

  await open(page, `status=1&ctx=low&width=${width()}`);
  await expect(bar(page).getByRole('button', { name: /14% left/ })).toHaveAttribute('data-tone', 'warning');

  await open(page, `width=${width()}`);
  await expect(bar(page).getByRole('button', { name: /% left/ })).toHaveCount(0);
});

test('tasks list what runs in the background, with Stop where the adapter allows it', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await bar(page).getByRole('button', { name: '2 tasks' }).click();
  const list = page.getByRole('dialog', { name: 'Background tasks' });
  await expect(list).toContainText('pnpm --filter frontend test --watch');
  await expect(list).toContainText('Explore: find the queue code');
  await expect(list.getByRole('button', { name: 'Stop' })).toHaveCount(1);
  await list.getByRole('button', { name: 'Stop' }).click();
  await expect.poll(() => calls(page)).toEqual(['stopTask:t1']);
});

test('the PR opens on GitHub, the queue count goes to the queue, and the composer\'s mode menu still changes the mode', async ({ page }) => {
  await open(page, `status=1&working=1&queue=2&mode=acceptEdits&width=${width()}`);
  await expect(bar(page).getByRole('link', { name: /#1272/ })).toHaveAttribute('href', 'https://github.com/greenfield-inc/Pane/pull/1272');
  await bar(page).getByRole('button', { name: '2 queued' }).click();
  await expect(page.getByRole('list', { name: 'Queued messages' }).getByRole('button').first()).toBeFocused();
  // Settings are locked while a turn runs; between turns the mode item changes the mode.
  // The mode is on the composer row again (D-267); on the phone it sits in the model sheet as Permissions.
  await open(page, `status=1&mode=acceptEdits&width=${width()}`);
  const composer = page.locator('.chat-composer');
  if (test.info().project.name === 'phone') {
    await composer.getByRole('button', { name: /Model and options/ }).click();
    await page.getByRole('group', { name: 'Permissions' }).getByText('Plan mode').click();
  } else {
    await composer.getByRole('button', { name: /Mode: Accept edits/ }).click();
    await page.getByRole('menuitemradio', { name: 'Plan mode' }).click();
  }
  await expect.poll(() => calls(page)).toEqual(['configure:mode:plan']);
});

test('"…" picks the items, remembered on this device, and Reset to default brings them back', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await more(page).click();
  const menu = page.getByRole('dialog', { name: 'Status bar items' });
  await menu.getByRole('checkbox', { name: 'Background tasks' }).uncheck();
  await expect(bar(page).getByRole('button', { name: '2 tasks' })).toHaveCount(0);
  await page.reload();
  await expect(bar(page)).toBeVisible();
  await expect(bar(page).getByRole('button', { name: '2 tasks' })).toHaveCount(0);
  await more(page).click();
  await page.getByRole('dialog', { name: 'Status bar items' }).getByRole('button', { name: 'Reset to default' }).click();
  await expect(bar(page).getByRole('button', { name: '2 tasks' })).toBeVisible();
});

test('"…" follows the mic on the composer row, the same size, and the bar holds no "…" of its own', async ({ page }) => {
  // Wide enough for the mic, "…" and the model's name: a narrower row drops "…" first.
  await page.setViewportSize({ width: 900, height: 700 });
  await open(page, `status=1&dictation=key&width=${Math.max(width(), 440)}`);
  const mic = await page.getByTestId('chat-mic').boundingBox();
  const menu = await more(page).boundingBox();
  if (!mic || !menu) throw new Error('The mic or "…" is not on screen');
  expect(menu.x, '"…" is right of the mic').toBeGreaterThanOrEqual(mic.x + mic.width);
  expect(menu.x - (mic.x + mic.width), 'and next to it').toBeLessThanOrEqual(4);
  expect([menu.width, menu.height, menu.y]).toEqual([mic.width, mic.height, mic.y]);
  await expect(more(page)).toHaveAttribute('title', 'Choose what the status bar shows');
  await expect(lineMore(page)).toHaveCount(0);
});

test('with nothing to show the bar takes no row, and "…" still opens from the keyboard', async ({ page }) => {
  await open(page, `width=${width()}`);
  await expect(bar(page)).toHaveCount(0);
  await expect(page.locator('.chat-statusline')).toHaveCount(0);
  await more(page).focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('dialog', { name: 'Status bar items' });
  await expect(menu.getByRole('checkbox', { name: 'Context left' })).toBeFocused();
  await expect(menu.getByRole('checkbox')).toHaveCount(5);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(more(page)).toBeFocused();
});

test('every item hidden leaves no row; "…" brings them back', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await more(page).click();
  const menu = page.getByRole('dialog', { name: 'Status bar items' });
  for (const box of await menu.getByRole('checkbox').all()) await box.uncheck();
  await expect(bar(page)).toHaveCount(0);
  await menu.getByRole('button', { name: 'Reset to default' }).click();
  await expect(bar(page).getByRole('button', { name: '2 tasks' })).toBeVisible();
});

test('a read-only connection hides the composer, so "…" stays on the line, with or without items', async ({ page }) => {
  await page.goto('about:blank');
  await open(page, `host=read&width=${width()}`, '.chat-composer-footer');
  await expect(page.locator('.chat-composer')).toBeHidden();
  await expect(everyMore(page)).toHaveCount(1);
  await lineMore(page).click();
  await expect(page.getByRole('dialog', { name: 'Status bar items' }).getByRole('checkbox')).toHaveCount(5);
  await open(page, `host=read&status=1&width=${width()}`, '.chat-composer-footer');
  await hideEveryItemFromTheLine(page);
});

test('a chat you only watch keeps "…" on the line, with or without items', async ({ page }) => {
  await open(page, `watch=note&width=${width()}`, '[data-testid=chat-watch-note]');
  await expect(everyMore(page)).toHaveCount(1);
  await expect(lineMore(page)).toBeVisible();
  await open(page, `watch=note&status=1&width=${width()}`, '[data-testid=chat-watch-note]');
  await hideEveryItemFromTheLine(page);
  // A watched chat whose composer shows but takes no text has one "…", on the line.
  await open(page, `watch=placeholder&status=1&width=${width()}`);
  await expect(everyMore(page)).toHaveCount(1);
  await expect(lineMore(page)).toBeVisible();
});

for (const [name, query, column] of [['a narrow column', '', 280], ['a mic', 'dictation=key&', 340], ['a working agent', 'working=1&', 340], ['a mic and a working agent', 'dictation=key&working=1&', 400], ['a recording', 'dictation=listening&', 400]] as const) {
  test(`a composer row with no room for "…" (${name}, ${column}px) moves it to the line, and a wider one takes it back`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    for (const status of ['', 'status=1&']) {
      await open(page, `${query}${status}width=${column}`);
      await expect(lineMore(page)).toBeVisible();
      await expect(everyMore(page)).toHaveCount(1);
    }
    await lineMore(page).click();
    await expect(page.getByRole('dialog', { name: 'Status bar items' }).getByRole('checkbox')).toHaveCount(5);
    await open(page, `${query}width=${column + 80}`);
    await expect(more(page)).toBeVisible();
    await expect(everyMore(page)).toHaveCount(1);
  });
}

if (shots) for (const theme of ['light', 'dark']) {
  test(`screenshots: the status bar and its menus (${theme})`, async ({ page }) => {
    const project = test.info().project.name;
    await open(page, `status=1&working=1&queue=2&mode=acceptEdits&conversation=1&width=${shotWidth()}&theme=${theme}`);
    await page.screenshot({ path: `${shots}/bar-${theme}-${project}.png` });
    await bar(page).getByRole('button', { name: /41% left/ }).click();
    await page.screenshot({ path: `${shots}/context-${theme}-${project}.png` });
    await page.keyboard.press('Escape');
    await bar(page).getByRole('button', { name: '2 tasks' }).click();
    await page.screenshot({ path: `${shots}/tasks-${theme}-${project}.png` });
    await open(page, `status=1&ctx=low&width=${shotWidth()}&theme=${theme}`);
    await page.screenshot({ path: `${shots}/context-low-${theme}-${project}.png` });
    // A phone's row has no room for "…" while the agent works, so its menu is shot between turns.
    await more(page).click();
    await page.screenshot({ path: `${shots}/customize-${theme}-${project}.png` });
  });
}
