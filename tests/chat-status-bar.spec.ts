import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// D-222, D-253, D-267, D-32: the row under the composer holds the Pane's PR and background tasks, each only when there are
// any and opening what it names. The mode, the context ring and the model menu sit in the box's own row.
const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');
const shots = process.env.PANE_VERIFY_DIR;

async function open(page: Page, query: string, ready = '.chat-composer') {
  await page.route('**/chat-tab-composer.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.goto(`/chat-tab-composer.html?${query}`);
  await expect(page.locator(ready)).toBeVisible();
}
const calls = (page: Page) => page.evaluate(() => window.qaCalls);
const width = () => test.info().project.name === 'phone' ? 360 : 640;
const shotWidth = () => test.info().project.name === 'phone' ? 360 : 960;
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Chat status' });
const row = (page: Page) => page.locator('.chat-composer-actions');
const ring = (page: Page) => row(page).getByTestId('chat-context-ring');

const boxOf = async (item: ReturnType<Page['locator']>) => {
  const box = await item.boundingBox();
  if (!box) throw new Error('Something of the row is not on screen');
  return box;
};

test('the box\'s row holds the mode, the ring and the model; PR and tasks sit under the box', async ({ page }) => {
  const phone = test.info().project.name === 'phone';
  await open(page, `status=1&labels=opus&mode=acceptEdits&dictation=key&width=${phone ? 390 : 640}`);
  const composer = await boxOf(page.locator('.chat-composer'));
  const inRow = await Promise.all([
    row(page).getByRole('button', { name: 'Composer actions' }),
    row(page).getByRole('button', { name: 'Mode: Accept edits' }),
    ring(page),
    row(page).getByRole('button', { name: 'Conversation configuration' }),
    row(page).getByRole('button', { name: 'Dictate' }),
    row(page).getByRole('button', { name: 'Send message' }),
  ].map(boxOf));
  for (const [index, item] of inRow.entries()) {
    expect(item.y + item.height, 'inside the box').toBeLessThanOrEqual(composer.y + composer.height);
    if (index > 0) expect(item.x, 'in order').toBeGreaterThanOrEqual(inRow[index - 1].x + inRow[index - 1].width - 0.5);
  }
  const under = await Promise.all([
    // The phone's PR is its number alone.
    bar(page).getByText(phone ? '#1272' : '#1272 · Open', { exact: true }),
    bar(page).getByRole('button', { name: '2 tasks' }),
  ].map(boxOf));
  for (const [index, item] of under.entries()) {
    expect(item.y, 'under the box').toBeGreaterThanOrEqual(composer.y + composer.height - 1);
    if (index > 0) expect(item.x, 'in order').toBeGreaterThanOrEqual(under[index - 1].x + under[index - 1].width - 0.5);
  }
  await expect(bar(page).getByRole('button')).toHaveCount(1);
  // With no PR, task or agent working, nothing sits under the box.
  await open(page, `width=${width()}`);
  await expect(bar(page)).toHaveCount(0);
});

test('the ring appears once context is used, fills with it, turns amber near the limit, and opens the detail', async ({ page }) => {
  await open(page, `width=${width()}`);
  await expect(page.getByTestId('chat-context-ring')).toHaveCount(0);

  await open(page, `status=1&width=${width()}`);
  await expect(ring(page)).toHaveAccessibleName('Context: 41% left');
  await expect(ring(page).locator('circle')).toHaveCount(2);
  await expect(ring(page)).not.toHaveAttribute('data-tone', 'warning');
  await ring(page).click();
  const detail = page.getByRole('dialog', { name: 'Context left' });
  await expect(detail).toContainText('41% of context left');
  await expect(detail).toContainText('118k of 200k tokens used');
  await detail.getByRole('button', { name: 'Clear conversation' }).click();
  await expect.poll(() => calls(page)).toEqual(['clear']);

  await open(page, `status=1&ctx=low&width=${width()}`);
  await expect(ring(page)).toHaveAccessibleName('Context: 14% left');
  await expect(ring(page)).toHaveAttribute('data-tone', 'warning');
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

test('the PR opens on GitHub, and the shield jumps to Mode in conversation configuration between turns', async ({ page }) => {
  await open(page, `status=1&working=1&mode=acceptEdits&width=${width()}`);
  await expect(bar(page).getByRole('link', { name: /#1272/ })).toHaveAttribute('href', 'https://github.com/greenfield-inc/Pane/pull/1272');
  // Settings are locked while a turn runs.
  await expect(row(page).getByRole('button', { name: 'Mode: Accept edits' })).toBeDisabled();
  await expect(row(page).getByRole('button', { name: /Conversation configuration/ })).toBeDisabled();
  await open(page, `status=1&mode=acceptEdits&width=${width()}`);
  await row(page).getByRole('button', { name: 'Mode: Accept edits' }).click();
  const settings = page.getByRole('dialog', { name: 'Conversation configuration' });
  const mode = settings.getByRole('radiogroup', { name: 'Mode', exact: true });
  await expect(mode.getByRole('radio', { name: 'Accept edits' })).toBeFocused();
  await mode.getByRole('radio', { name: 'Plan mode' }).click();
  await expect.poll(() => calls(page)).toEqual(['configure:mode:plan']);
  await page.keyboard.press('Escape');
  await row(page).getByRole('button', { name: 'Conversation configuration' }).click();
  await expect(settings.getByRole('radiogroup', { name: 'Model' }).getByRole('radio', { checked: true })).toBeFocused();
  await settings.getByRole('radiogroup', { name: 'Fast mode' }).getByRole('radio', { name: 'On' }).click();
  await expect.poll(() => calls(page)).toEqual(['configure:mode:plan', 'configure:fast_mode:on']);
});

for (const labels of ['claude', 'codex']) for (const width of [320, 390, 900]) {
  test(`all settings stay reachable in the configuration dialog, at ${width}px (${labels})`, async ({ page }) => {
    const phone = width < 480;
    await page.setViewportSize({ width, height: 640 });
    await open(page, `status=1&labels=${labels}&width=${width}`);
    const mode = row(page).getByRole('button', { name: /^Mode: / });
    if (phone) {
      const target = await mode.boundingBox();
      expect(target?.width, 'the mode is easy to tap').toBeGreaterThanOrEqual(44);
      expect(target?.height).toBeGreaterThanOrEqual(44);
    }
    await row(page).getByRole('button', { name: /Conversation configuration/ }).click();
    const menu = page.getByRole('dialog', { name: 'Conversation configuration' });
    const names = labels === 'claude'
      ? ['Model', 'Effort', 'Fast mode', 'Ultracode', 'Agent', 'Mode']
      : ['Model', 'Reasoning effort', 'Fast mode', 'Collaboration mode', 'Mode'];
    await expect(menu).toBeInViewport({ ratio: 1 });
    for (const name of names) {
      const field = menu.getByRole('radiogroup', { name, exact: true });
      await expect(field.getByRole('radio', { checked: true })).toBeVisible();
    }
    expect(await menu.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    if (phone) {
      const targets = await menu.getByRole('radio').evaluateAll(choices => choices.map(choice => choice.getBoundingClientRect().height));
      expect(Math.min(...targets), 'the choices are easy to tap').toBeGreaterThanOrEqual(44);
    }
    const last = menu.getByRole('radio', { name: 'Full access', exact: true });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    await menu.getByRole('radio', { name: 'Sonnet 5.5' }).click();
    await expect.poll(() => calls(page)).toEqual(['configure:model:sonnet']);
  });
}

test('a short window keeps the active model and the upload row with its tooltip in view', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 240 });
  await open(page, 'labels=long&width=320');
  await row(page).getByRole('button', { name: 'Conversation configuration' }).click();
  const current = page.getByRole('radiogroup', { name: 'Model' }).getByRole('radio', { checked: true });
  await expect(current).toBeFocused();
  await expect(current).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await row(page).getByRole('button', { name: 'Composer actions' }).click();
  const actions = page.getByRole('menu', { name: 'Composer actions' });
  const upload = actions.getByRole('menuitem', { name: 'Upload image' });
  await expect(actions.getByRole('menuitem', { name: 'Refresh conversation' })).toBeVisible();
  await expect(actions.locator('button')).toHaveCount(2);
  await upload.hover();
  const help = page.getByRole('tooltip').filter({ hasText: 'PNG' });
  await expect(help).toBeInViewport({ ratio: 1 });
  const item = await boxOf(upload);
  const tip = await boxOf(help);
  const overlaps = tip.x < item.x + item.width && item.x < tip.x + tip.width
    && tip.y < item.y + item.height && item.y < tip.y + tip.height;
  expect(overlaps, 'help leaves Upload readable').toBe(false);
});

for (const [name, query, ready] of [['a read-only connection', 'host=read', '.chat-composer-footer'], ['a chat you only watch', 'watch=note', '[data-testid=chat-watch-note]']] as const) {
  test(`${name} keeps the row under the box, ending with the ring, without the model and mode`, async ({ page }) => {
    await open(page, `${query}&status=1&width=${width()}`, ready);
    await expect(bar(page).getByRole('button', { name: '2 tasks' })).toBeVisible();
    await expect(bar(page).getByTestId('chat-context-ring')).toHaveAccessibleName('Context: 41% left');
    await expect(page.getByRole('button', { name: /Conversation configuration|^Mode/ })).toHaveCount(0);
  });
}

for (const width of [200, 240, 300, 340, 390, 440, 640]) for (const mode of ['bypassPermissions', 'acceptEdits']) {
  test(`nothing on either row overlaps in a ${width}px column (${mode})`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await open(page, `status=1&agents=3&labels=long&mode=${mode}&dictation=key&width=${width}`);
    for (const [line, items] of [[bar(page), '.chat-status-items'], [row(page), 'button, [role=img]']] as const) {
      const outer = await boxOf(line);
      const boxes = await line.evaluate((element, selector) => [...element.querySelectorAll(selector)].flatMap(item => {
        const rect = item.getBoundingClientRect();
        return rect.width ? [{ name: item.getAttribute('aria-label') ?? item.textContent ?? '', x: rect.x, right: rect.right, width: rect.width }] : [];
      }), items);
      for (const [index, box] of boxes.entries()) {
        expect(box.right, `${box.name} ends inside`).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
        expect(box.width, `${box.name} is not squeezed`).toBeGreaterThanOrEqual(20);
        if (index > 0) expect(box.x, `${box.name} follows`).toBeGreaterThanOrEqual(boxes[index - 1].right - 0.5);
      }
    }
  });
}

if (shots) for (const theme of ['light', 'dark']) {
  test(`screenshots: the status bar and its menus (${theme})`, async ({ page }) => {
    const project = test.info().project.name;
    await open(page, `status=1&working=1&queue=2&mode=acceptEdits&conversation=1&width=${shotWidth()}&theme=${theme}`);
    await page.screenshot({ path: `${shots}/bar-${theme}-${project}.png` });
    await ring(page).click();
    await page.screenshot({ path: `${shots}/context-${theme}-${project}.png` });
    await page.keyboard.press('Escape');
    await bar(page).getByRole('button', { name: '2 tasks' }).click();
    await page.screenshot({ path: `${shots}/tasks-${theme}-${project}.png` });
    await open(page, `status=1&ctx=low&width=${shotWidth()}&theme=${theme}`);
    await page.screenshot({ path: `${shots}/context-low-${theme}-${project}.png` });
  });
}
