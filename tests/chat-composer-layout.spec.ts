import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// D-120: in a narrow column (Autopilot's, a chat tab's, the PWA's) the composer row never
// overflows: + and send stay inside the box.
const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');

async function open(page: Page, query: string, ready = 'Send message') {
  await page.route('**/chat-tab-composer.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.goto(`/chat-tab-composer.html?${query}`);
  await expect(page.getByRole('button', { name: ready })).toBeVisible();
}

async function box(page: Page, name: string | RegExp) {
  const found = await page.getByRole('button', { name }).boundingBox();
  if (!found) throw new Error(`${name} is not on screen`);
  return found;
}

/** The visible controls on the composer's row, as boxes. */
async function rowControls(page: Page) {
  return page.locator('.chat-composer-actions').evaluate(row => [...row.querySelectorAll('button, [role=img]')].flatMap(element => {
    const rect = element.getBoundingClientRect();
    return rect.width && rect.height && getComputedStyle(element).visibility !== 'hidden'
      ? [{ name: element.getAttribute('aria-label') ?? element.textContent ?? '', x: rect.x, y: rect.y, width: rect.width, height: rect.height }] : [];
  }));
}

for (const width of [300, 360, 440, 520, 640]) {
  test(`the text has the full width above the buttons inside a ${width}px column`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await open(page, `width=${width}`);
    const composer = await page.locator('.chat-composer').boundingBox();
    if (!composer) throw new Error('No composer');
    for (const name of ['Send message', 'Attach image']) {
      const control = await box(page, name);
      expect(control.x, `${name} starts inside`).toBeGreaterThanOrEqual(composer.x);
      expect(control.x + control.width, `${name} ends inside`).toBeLessThanOrEqual(composer.x + composer.width);
      expect(control.y + control.height, `${name} is inside the box`).toBeLessThanOrEqual(composer.y + composer.height);
    }
    const send = await box(page, 'Send message');
    expect(send.width, 'send never shrinks').toBeGreaterThanOrEqual(28);
    const attach = await box(page, 'Attach image');
    const input = await page.locator('textarea[data-chat-composer]').boundingBox();
    if (!input) throw new Error('No input');
    expect(input.width).toBeGreaterThan(composer.width - 32);
    expect(input.height, 'two 24px lines of text').toBeGreaterThanOrEqual(48);
    expect(input.y + input.height).toBeLessThanOrEqual(Math.min(attach.y, send.y));
    expect(Math.abs((attach.y + attach.height / 2) - (send.y + send.height / 2))).toBeLessThan(4);
  });
}

// What the person is doing never moves the box: its height, the paperclip and mode at its start and the button at its end are the same in every state.
for (const width of [390, 720]) {
  test(`the box keeps its height and its buttons keep their places in every state (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    const last = () => page.locator('.chat-composer-end button').last();
    const measure = async () => {
      const [composer, end, attach, mode] = await Promise.all([page.locator('.chat-composer'), last(), page.getByRole('button', { name: 'Attach image' }), page.getByRole('button', { name: /^Mode: / })].map(item => item.boundingBox()));
      if (!composer || !end || !attach || !mode) throw new Error('A control of the box is missing');
      return { composer, end, attach, mode };
    };
    const input = page.locator('textarea[data-chat-composer]');
    await open(page, `width=${width}&dictation=key`);
    const empty = await measure();
    for (const text of ['one line', 'one line\nand another']) {
      await input.fill(text);
      expect(await measure(), text).toEqual(empty);
    }
    await input.fill('');
    for (const state of ['starting', 'listening', 'finishing', 'no-key']) {
      await page.evaluate(name => window.qaDictation(name), state);
      await expect(page.getByTestId('dictation-recording')).toHaveCount(state === 'no-key' ? 0 : 1);
      expect(await measure(), state).toEqual(empty);
    }
    await open(page, `width=${width}&dictation=key&working=1`, 'Stop agent turn');
    expect(await measure(), 'the agent works').toEqual(empty);
    await input.fill('then open the PR');
    await expect(page.getByRole('button', { name: 'Queue message' })).toBeVisible();
    expect(await measure(), 'a message to queue').toEqual(empty);
  });
}

// QA of D-120: a window can be dragged down to ~100px. The row then keeps send and drops the rest,
// instead of overlapping controls. The model's name is cut first; at 280px and below the model goes.
// While the agent works the one button is Stop, and Queue once something is typed (F-18).
for (const working of [false, true]) for (const width of [120, 150, 170, 200, 240, 260, 280, 300, 360]) {
  test(`no two controls overlap in a ${width}px column${working ? ' while the agent works' : ''}, and ${working ? 'Stop' : 'send'} is always there`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await open(page, `width=${width}&labels=long${working ? '&working=1' : ''}`, working ? 'Stop agent turn' : 'Send message');
    const composer = await page.locator('.chat-composer').boundingBox();
    if (!composer) throw new Error('No composer');
    const controls = await rowControls(page);
    expect(controls.map(control => control.name)).toContain(working ? 'Stop agent turn' : 'Send message');
    for (const control of controls) {
      expect(control.x, `${control.name} starts inside`).toBeGreaterThanOrEqual(composer.x);
      expect(control.x + control.width, `${control.name} ends inside`).toBeLessThanOrEqual(composer.x + composer.width + 0.5);
      expect(control.width, `${control.name} is not squeezed`).toBeGreaterThanOrEqual(20);
    }
    for (const [index, a] of controls.entries()) for (const b of controls.slice(index + 1)) {
      expect(a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5, `${a.name} and ${b.name} do not overlap`).toBe(true);
    }
    // The model menu stays reachable: its names give way to an icon first.
    if (width >= 150) await expect(page.getByRole('button', { name: /Model and options/ })).toBeVisible();
    // A model button showing its name keeps its chevron whole.
    if (width > 320) {
      const model = await box(page, /Model and options/);
      const chevron = await page.locator('.chat-model-chevron').boundingBox();
      if (!chevron) throw new Error('No chevron');
      expect(chevron.width).toBe(12);
      expect(chevron.x).toBeGreaterThan(model.x);
      expect(chevron.x + chevron.width, 'the chevron is inside its button').toBeLessThanOrEqual(model.x + model.width);
    }
  });
}

// With the mic there too, nothing overlaps or leaves the box.
for (const working of [false, true]) for (const width of [300, 360, 440, 520, 640]) {
  test(`the row with the mic stays inside a ${width}px column${working ? ' while the agent works' : ''}`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await open(page, `width=${width}&labels=long&dictation=key${working ? '&working=1' : ''}`, working ? 'Stop agent turn' : 'Send message');
    const composer = await page.locator('.chat-composer').boundingBox();
    if (!composer) throw new Error('No composer');
    const row = await page.locator('.chat-composer-actions').evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }));
    expect(row.scroll, 'the row does not overflow').toBeLessThanOrEqual(row.client);
    const controls = await rowControls(page);
    const names = controls.map(control => control.name);
    expect(names).toContain('Dictate');
    // The paperclip first; the mic and the one button last. Nothing is typed, so a working agent's row has Stop and no Queue.
    expect(names[0]).toBe('Attach image');
    expect(names.slice(-2)).toEqual(['Dictate', working ? 'Stop agent turn' : 'Send message']);
    for (const control of controls) {
      expect(control.x, `${control.name} starts inside`).toBeGreaterThanOrEqual(composer.x);
      expect(control.x + control.width, `${control.name} ends inside`).toBeLessThanOrEqual(composer.x + composer.width + 0.5);
      expect(Math.abs(control.y - controls[0].y), `${control.name} is on the one row`).toBeLessThan(composer.height / 2);
    }
    for (const [index, a] of controls.entries()) for (const b of controls.slice(index + 1)) {
      expect(a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5, `${a.name} and ${b.name} do not overlap`).toBe(true);
    }
  });
}

test('Codex Full access keeps its amber mark on the phone row (F-17)', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await open(page, 'width=390&labels=opus&mode=agent-full-access');
  await expect(page.getByRole('button', { name: /: Full access$/ })).toBeVisible();
});

test('the model button drops "(recommended)" and a Default effort, keeping the full name in its menu', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await open(page, 'width=640&labels=default');
  const trigger = page.getByRole('button', { name: /Model and options/ });
  await expect(trigger).toHaveAccessibleName('Model and options: Default');
  await trigger.click();
  await expect(page.getByRole('combobox', { name: 'Model' })).toHaveValue('default');
  await expect(page.getByRole('combobox', { name: 'Model' }).locator('option:checked')).toHaveText('Default (recommended)');
});

test('a long model name truncates with an ellipsis instead of growing the row', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await open(page, 'width=640&labels=long');
  const clipped = await page.locator('.chat-model-name').first().evaluate(label => label.scrollWidth > label.clientWidth && getComputedStyle(label).textOverflow === 'ellipsis');
  expect(clipped).toBe(true);
});

test('a wide column keeps "Opus 5.5 · Medium"', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await open(page, 'width=640&labels=opus');
  await expect(page.getByRole('button', { name: /Model and options/ })).toHaveAccessibleName('Model and options: Opus 5.5 · Medium');
});

test('a mode that never asks is amber on the desktop row (D-267)', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await open(page, 'width=640&labels=opus&mode=bypassPermissions');
  await expect(page.getByRole('button', { name: /Mode: Bypass permissions/ })).toHaveAttribute('data-tone', 'warning');
  await open(page, 'width=640&labels=opus&mode=acceptEdits');
  await expect(page.getByRole('button', { name: /Mode: Accept edits/ })).not.toHaveAttribute('data-tone', 'warning');
});

test('the one button is Stop while the agent works, then Queue in the same place once there is something to queue', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await open(page, 'width=640&working=1', 'Stop agent turn');
  const input = page.locator('textarea[data-chat-composer]');
  const queue = page.getByRole('button', { name: 'Queue message' });
  const stop = page.getByRole('button', { name: 'Stop agent turn' });
  await expect(queue).toHaveCount(0);
  const before = await stop.boundingBox();
  await input.fill('Then open the PR');
  await expect(stop).toHaveCount(0);
  expect(await queue.boundingBox()).toEqual(before);
  await expect(queue).toHaveAttribute('title', /Send now \((⌘|Ctrl)/);
  await input.fill('');
  await expect(queue).toHaveCount(0);
  await expect(stop).toBeVisible();
});

test('a draft keeps its last line in view when the chat gets narrower', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await open(page, 'width=640');
  const input = page.locator('textarea[data-chat-composer]');
  await input.fill('word '.repeat(30).trim());
  const before = await input.evaluate(element => element.clientHeight);
  await page.locator('.chat-tab').first().evaluate(element => { element.style.maxWidth = '400px'; });
  await expect.poll(() => input.evaluate(element => element.clientHeight)).toBeGreaterThan(before);
  await expect.poll(() => input.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
});

for (const width of [360, 640]) {
  test(`a long draft grows the box upward and the buttons stay at its bottom (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await open(page, `width=${width}`);
    const before = await page.locator('.chat-composer').boundingBox();
    const sendBefore = await box(page, 'Send message');
    await page.locator('textarea[data-chat-composer]').fill('one\ntwo\nthree\nfour');
    await expect.poll(async () => (await page.locator('.chat-composer').boundingBox())?.height ?? 0).toBeGreaterThan(100);
    const after = await page.locator('.chat-composer').boundingBox();
    if (!before || !after) throw new Error('No composer');
    expect(Math.abs(after.y + after.height - before.y - before.height), 'the bottom stays put').toBeLessThanOrEqual(1);
    const sendAfter = await box(page, 'Send message');
    expect(Math.abs(sendAfter.y - sendBefore.y)).toBeLessThanOrEqual(1);
    // Emptied, it is two lines again.
    await page.locator('textarea[data-chat-composer]').fill('');
    await expect.poll(async () => (await page.locator('.chat-composer').boundingBox())?.height).toBe(before.height);
  });
}
