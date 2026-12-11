import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// Machine health cards (Notify cards Pane raises itself): each kind's body, and what its buttons send.
const fixture = path.resolve('tests/fixtures/machine-health-cards.tsx');

async function open(page: Page, query: string) {
  await page.route('**/machine-health-cards.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto(`/machine-health-cards.html?${query}`);
}

test.describe('Machine health cards', () => {
  test('memory: Pause idle Panes answers the card; Ask an agent stays on this screen', async ({ page }) => {
    await open(page, 'kind=memory');
    await expect(page.getByText('Using the most memory')).toBeVisible();
    await expect(page.getByText('Stops agents and terminals in 14 Panes. Opening a Pane resumes it. Frees about 2.2 GB.')).toBeVisible();
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('button', { name: /Ask an agent/ }).click();
    await page.getByRole('button', { name: 'Not now' }).click();
    expect(await page.evaluate(() => [window.qaAnswers, window.qaAsked])).toEqual([['Pause idle Panes', 'Not now'], 1]);
  });

  test('a linked machine card names the machine and says the agent works there', async ({ page }) => {
    await open(page, 'kind=memory&remote=1');
    await expect(page.getByRole('heading', { name: 'build-box: memory is tight' })).toBeVisible();
    await expect(page.getByText('Using the most memory on build-box')).toBeVisible();
    await expect(page.getByText('Opens a Session with this list; the agent works on build-box.')).toBeVisible();
  });

  test('disk: warns and opens Resources, with no cleanup to offer', async ({ page }) => {
    await open(page, 'kind=disk&review=1');
    await expect(page.getByRole('button', { name: /Open Resources/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Clean up|Ask an agent/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Not now' }).click();
    expect(await page.evaluate(() => window.qaAnswers)).toEqual(['Not now']);
  });

  test('leak: Restart it, Stop it and Ignore for this process each answer the card', async ({ page }) => {
    await open(page, 'kind=leak');
    for (const name of ['Stop it', 'Ignore for this process', 'Restart it']) await page.getByRole('button', { name, exact: true }).click();
    expect(await page.evaluate(() => window.qaAnswers)).toEqual(['Stop it', 'Ignore for this process', 'Restart it']);
  });

  test('finished: every Pane is listed, protected ones with the reason they are skipped', async ({ page }) => {
    await open(page, 'kind=finished');
    await expect(page.getByText('It is pinned.')).toBeVisible();
    await expect(page.getByText('glassly-port', { exact: true })).toBeAttached();
    await page.getByRole('button', { name: 'Archive 6 Panes · 17 GB' }).click();
    expect(await page.evaluate(() => window.qaAnswers)).toEqual(['Archive 6 Panes']);
  });

  test('leftovers: each process shows what it is, and Stop them or Keep them answers the card', async ({ page }) => {
    await open(page, 'kind=leftovers');
    await expect(page.getByText('postgres -D /Users/me/pg/data -p 5433')).toBeVisible();
    await expect(page.getByText('pid 6031')).toBeVisible();
    await page.getByRole('button', { name: 'Keep them' }).click();
    await page.getByRole('button', { name: 'Stop them' }).click();
    expect(await page.evaluate(() => window.qaAnswers)).toEqual(['Keep them', 'Stop them']);
  });

  test('a warning card is a short toast that hides on its own; the next one within the hour says nothing', async ({ page }) => {
    await open(page, 'popup=warning');
    await page.getByLabel('Composer').focus();
    const toast = page.getByTestId('health-busy-toast');
    await expect(toast).toHaveText('Disk space is low');
    await expect(toast).toHaveCount(1);
    await expect(page.getByTestId('health-popup')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const box = await toast.boundingBox();
    expect(box && box.x < 40 && box.y + box.height > 900 - 40).toBe(true);
    await expect(page.getByLabel('Composer')).toBeFocused();
    await expect(toast).toHaveCount(0, { timeout: 7000 });
    // The second card is on the same machine, inside its quiet hour.
    await page.waitForTimeout(1000);
    await expect(toast).toHaveCount(0);
    expect(await page.evaluate(() => window.qaCommands)).toEqual([]);
  });

  test('warnings from two machines at once each get their toast, one after the other', async ({ page }) => {
    await open(page, 'popup=linked');
    const toast = page.getByTestId('health-busy-toast');
    await expect(toast).toHaveText('build-box: disk space is low');
    await expect(toast).toHaveText('studio-02: archive 6 finished Panes', { timeout: 8000 });
  });

  test('this machine turning busy shows one toast; a second busy spell within the hour shows nothing', async ({ page }) => {
    await open(page, 'popup=busy');
    const toast = page.getByTestId('health-busy-toast');
    await page.waitForTimeout(500);
    await expect(toast).toHaveCount(0);
    await page.evaluate(() => window.qaSetLevel('warning'));
    await expect(toast).toHaveText('studio-07 is busy');
    await expect(toast).toHaveCount(0, { timeout: 7000 });
    await page.evaluate(() => window.qaSetLevel('ok'));
    await page.waitForTimeout(300);
    await page.evaluate(() => window.qaSetLevel('warning'));
    await page.waitForTimeout(1500);
    await expect(toast).toHaveCount(0);
  });

  test('pressure that rises and clears while Settings covers the window shows nothing on close', async ({ page }) => {
    await open(page, 'popup=busy');
    const toast = page.getByTestId('health-busy-toast');
    await page.waitForTimeout(300);
    await page.evaluate(() => window.qaSuppress(true));
    await page.evaluate(() => window.qaSetLevel('warning'));
    await page.waitForTimeout(300);
    await page.evaluate(() => window.qaSetLevel('ok'));
    await page.waitForTimeout(300);
    await page.evaluate(() => window.qaSuppress(false));
    await page.waitForTimeout(1000);
    await expect(toast).toHaveCount(0);
    // The quiet hour never started, so the next busy spell still shows.
    await page.evaluate(() => window.qaSetLevel('warning'));
    await expect(toast).toHaveText('studio-07 is busy');
  });

  test('clicking the busy toast opens the Resources view', async ({ page }) => {
    await open(page, 'popup=busy');
    await page.evaluate(() => window.qaSetLevel('warning'));
    await page.getByTestId('health-busy-toast').click();
    await expect.poll(() => page.evaluate(() => window.qaView())).toBe('resources');
    await expect(page.getByTestId('health-busy-toast')).toHaveCount(0);
  });

  test('a critical card is still a red popup that stays until dismissed or resolved', async ({ page }) => {
    await open(page, 'popup=critical');
    const critical = page.getByRole('alert', { name: 'Disk is almost full' });
    await expect(critical).toHaveAttribute('data-level', 'critical');
    await expect(page.getByTestId('health-popup')).toHaveCount(1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // The warning card is a toast that hides on its own; the critical card is still there after it.
    await expect(page.getByTestId('health-busy-toast')).toHaveText('Archive 6 finished Panes');
    await expect(page.getByTestId('health-busy-toast')).toHaveCount(0, { timeout: 7000 });
    await expect(critical).toBeVisible();
    await critical.getByRole('button', { name: 'Dismiss' }).click();
    expect(await page.evaluate(() => window.qaCommands)).toEqual([{ type: 'dismiss', id: 'd1' }]);
    await page.evaluate(() => window.qaResolve('d1'));
    await expect(critical).toHaveCount(0);
  });

  test('Open Resources on a critical popup opens the Resources view', async ({ page }) => {
    await open(page, 'popup=critical');
    await page.getByRole('alert', { name: 'Disk is almost full' }).getByRole('button', { name: 'Open Resources' }).click();
    await expect.poll(() => page.evaluate(() => window.qaView())).toBe('resources');
  });
});
