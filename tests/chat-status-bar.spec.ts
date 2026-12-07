import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// D-222, D-253, D-267: the row under the composer. Left: the Pane's PR and background tasks, each only when there are any and
// opening what it names. Right: the model and mode menus, then the context ring, which is always there.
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
const ring = (page: Page) => bar(page).getByTestId('chat-context-ring');

test('the row sits under the box: PR and tasks at the left, then model, mode and the ring', async ({ page }) => {
  await open(page, `status=1&labels=opus&mode=acceptEdits&width=${test.info().project.name === 'phone' ? 390 : 640}`);
  const phone = test.info().project.name === 'phone';
  const order = [
    page.locator('.chat-composer'),
    // The phone's PR is its number alone.
    bar(page).getByText(phone ? '#1272' : '#1272 · Open', { exact: true }),
    bar(page).getByRole('button', { name: '2 tasks' }),
    bar(page).getByRole('button', { name: 'Model and options: Opus 5.5 · Medium' }),
    bar(page).getByRole('button', { name: 'Mode: Accept edits' }),
    ring(page),
  ];
  const [composer, ...items] = await Promise.all(order.map(async item => {
    const box = await item.boundingBox();
    if (!box) throw new Error('Something of the row is not on screen');
    return box;
  }));
  for (const [index, item] of items.entries()) {
    expect(item.y, 'under the box').toBeGreaterThanOrEqual(composer.y + composer.height - 1);
    if (index > 0) expect(item.x, 'in order').toBeGreaterThanOrEqual(items[index - 1].x + items[index - 1].width - 0.5);
  }
  // No queued count and nothing to customize.
  await expect(bar(page).getByRole('button')).toHaveCount(4);
});

test('the ring is empty before usage is reported, fills with it, turns amber near the limit, and opens the detail', async ({ page }) => {
  await open(page, `width=${width()}`);
  await expect(ring(page)).toHaveAccessibleName('Context: no usage reported yet');
  await expect(ring(page).locator('circle')).toHaveCount(1);
  await ring(page).click();
  await expect(page.getByRole('dialog', { name: 'Context left' })).toContainText('has not reported how much context it has used yet');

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

test('the PR opens on GitHub, and the mode menu changes the mode between turns', async ({ page }) => {
  await open(page, `status=1&working=1&mode=acceptEdits&width=${width()}`);
  await expect(bar(page).getByRole('link', { name: /#1272/ })).toHaveAttribute('href', 'https://github.com/greenfield-inc/Pane/pull/1272');
  // Settings are locked while a turn runs.
  await expect(bar(page).getByRole('button', { name: 'Mode: Accept edits' })).toBeDisabled();
  await expect(bar(page).getByRole('button', { name: /Model and options/ })).toBeDisabled();
  await open(page, `status=1&mode=acceptEdits&width=${width()}`);
  await bar(page).getByRole('button', { name: 'Mode: Accept edits' }).click();
  await page.getByRole('menuitemradio', { name: 'Plan mode' }).click();
  await expect.poll(() => calls(page)).toEqual(['configure:mode:plan']);
});

for (const labels of ['claude', 'codex']) for (const width of [320, 390, 900]) {
  test(`the model menu is one row per setting, all on screen, at ${width}px (${labels})`, async ({ page }) => {
    const phone = width < 480;
    await page.setViewportSize({ width, height: 640 });
    await open(page, `status=1&labels=${labels}&width=${width}`);
    const mode = bar(page).getByRole('button', { name: /^Mode: / });
    if (phone) {
      const target = await mode.boundingBox();
      expect(target?.width, 'the mode is easy to tap').toBeGreaterThanOrEqual(44);
      expect(target?.height).toBeGreaterThanOrEqual(44);
    }
    await bar(page).getByRole('button', { name: /Model and options/ }).click();
    const menu = page.getByRole('dialog', { name: 'Model and options' });
    await expect(menu.getByRole('combobox')).toHaveCount(labels === 'claude' ? 5 : 4);
    await expect(menu.getByRole('combobox', { name: 'Mode', exact: true })).toHaveCount(0);
    const layout = await menu.evaluate(element => ({
      left: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right, top: element.getBoundingClientRect().top,
      scrolls: [element, ...element.querySelectorAll('div')].some(box => box.scrollHeight > box.clientHeight + 1 || box.scrollWidth > box.clientWidth + 1),
      fields: [...element.querySelectorAll('.chat-field')].map(field => {
        const label = field.querySelector('span');
        const select = field.querySelector('select');
        if (!label || !select) throw new Error('A row without its label or field');
        const text = document.createRange();
        text.selectNodeContents(label);
        const box = select.getBoundingClientRect();
        return { labelRight: text.getBoundingClientRect().right, left: box.left, right: box.right, height: box.height, font: parseFloat(getComputedStyle(select).fontSize) };
      }),
    }));
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(width);
    expect(layout.top).toBeGreaterThanOrEqual(0);
    expect(layout.scrolls, 'nothing scrolls inside').toBe(false);
    for (const field of layout.fields) {
      expect(field.left, 'fields line up').toBeCloseTo(layout.fields[0].left, 0);
      expect(field.labelRight, 'a label ends before its field').toBeLessThanOrEqual(field.left);
      expect(field.right, 'a field ends inside').toBeLessThanOrEqual(layout.right);
      if (phone) {
        expect(field.height).toBeGreaterThanOrEqual(44);
        expect(field.font, 'iOS does not zoom').toBeGreaterThanOrEqual(16);
      }
    }
    await menu.getByRole('combobox', { name: 'Model', exact: true }).selectOption('sonnet');
    await expect.poll(() => calls(page)).toEqual(['configure:model:sonnet']);
  });
}

for (const [name, query, ready] of [['a read-only connection', 'host=read', '.chat-composer-footer'], ['a chat you only watch', 'watch=note', '[data-testid=chat-watch-note]']] as const) {
  test(`${name} keeps the row and its ring, without the model and mode`, async ({ page }) => {
    await open(page, `${query}&status=1&width=${width()}`, ready);
    await expect(bar(page).getByRole('button', { name: '2 tasks' })).toBeVisible();
    await expect(ring(page)).toBeVisible();
    await expect(bar(page).getByRole('button', { name: /Model and options|^Mode/ })).toHaveCount(0);
  });
}

for (const width of [200, 240, 300, 340, 390, 440, 640]) for (const mode of ['bypassPermissions', 'acceptEdits']) {
  test(`nothing on the row overlaps in a ${width}px column (${mode})`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await open(page, `status=1&agents=3&labels=long&mode=${mode}&width=${width}`);
    const row = await bar(page).boundingBox();
    if (!row) throw new Error('No row');
    const boxes = await bar(page).evaluate(element => [...element.querySelectorAll('.chat-status-items, .chat-status-end button')].flatMap(item => {
      const rect = item.getBoundingClientRect();
      return rect.width ? [{ name: item.textContent ?? '', x: rect.x, right: rect.right }] : [];
    }));
    for (const [index, box] of boxes.entries()) {
      expect(box.right, `${box.name} ends inside`).toBeLessThanOrEqual(row.x + row.width + 0.5);
      if (index > 0) expect(box.x, `${box.name} follows`).toBeGreaterThanOrEqual(boxes[index - 1].right - 0.5);
    }
    const last = await ring(page).boundingBox();
    expect(last?.width, 'the ring never shrinks').toBe(28);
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
