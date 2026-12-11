import { expect, test, type Page } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';

// US-PREVIEW-01, US-PREVIEW-02, US-PREVIEW-03: a Pane whose terminal started a web server offers a
// live preview of it, beside the agent.

const now = new Date().toISOString();
const project = { id: 91, name: 'Preview fixture', path: '/tmp/preview-fixture', active: true, created_at: now, updated_at: now };
const pane = (id: string, name: string) => ({
  id, name, prompt: '', status: 'stopped', createdAt: now, lastActivity: now, output: [], jsonMessages: [], isRunning: false,
  permissionMode: 'ignore', projectId: project.id, isFavorite: false, toolType: 'none', archived: false,
  worktreePath: `${project.path}/worktrees/${id}`,
});
const shop = pane('preview-shop', 'Shop pane');
const docs = pane('preview-docs', 'Docs pane');
/** A pinned shell and a Server tab, so the Pane shows a tab once its tabs have loaded. */
const terminals = (sessionId: string) => ['Shell', 'Server'].map((title, position) => ({
  id: `${sessionId}-${position}`, sessionId, type: 'terminal', title,
  state: { isActive: position === 1, hasBeenViewed: true, customState: { isInitialized: true } },
  metadata: { createdAt: now, lastActiveAt: now, position, permanent: position === 0 },
}));
const port = (number: number, sessionId: string, kind: 'web' | 'tcp' = 'web') => (
  { port: number, pid: 4000 + number, process: 'node', group: 'pane-terminal', kind, sessionId }
);

declare global {
  interface Window { previewOpens: unknown[] }
}

/** Opens the Shop pane with these listening ports. `failFirstOpen` makes the first "Open preview" fail. */
async function openShop(page: Page, { failFirstOpen = false } = {}): Promise<void> {
  await installElectronApiMock(page, {
    initialProjects: [project],
    initialSessions: [shop, docs],
    initialPanels: [...terminals(shop.id), ...terminals(docs.id)],
    initialUiState: { expandedProjects: [project.id] },
    activeProjectId: project.id,
  });
  await page.addInitScript(({ ports, failFirst }) => {
    const opens: unknown[] = [];
    Object.assign(window, { previewOpens: opens });
    const invoke = window.electronAPI.invoke;
    window.electronAPI.invoke = async (channel, ...args) => {
      if (channel === 'ports:list') return { host: 'mock-host', ports };
      if (channel === 'runpane:panels:open') {
        opens.push(args[0]);
        if (failFirst && opens.length === 1) throw new Error("Error invoking remote method 'runpane:panels:open': Error: The Pane is busy.");
        return { ok: true };
      }
      return invoke(channel, ...args);
    };
  }, {
    // Shop's own web servers, a database port of Shop's, and Docs' web server.
    ports: [port(5173, shop.id), port(3000, shop.id), port(5432, shop.id, 'tcp'), port(4321, docs.id)],
    failFirst: failFirstOpen,
  });
  await gotoApp(page);
  await page.getByRole('button', { name: shop.name, exact: true }).click();
}

test('a Pane offers its lowest web port, and Open preview puts it in the split beside the agent', async ({ page }) => {
  await openShop(page);
  const toast = page.getByRole('status').filter({ hasText: 'Dev server on :3000' });
  await expect(toast).toContainText('Open a live preview next to this agent?');

  await toast.getByRole('button', { name: 'Open preview', exact: true }).click();

  await expect.poll(() => page.evaluate(() => window.previewOpens)).toEqual([
    { paneId: shop.id, url: 'http://localhost:3000/', title: 'Preview · :3000', placement: 'split', source: 'user' },
  ]);
  // With :3000 answered, the Pane's next web port is offered; its database port and Docs' server never are.
  await expect(page.getByRole('status').filter({ hasText: 'Dev server on :5173' })).toBeVisible();
  await expect(page.getByText('Dev server on :3000', { exact: true })).toHaveCount(0);

  // Docs is offered its own server.
  await page.getByRole('button', { name: docs.name, exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Dev server on :4321' })).toBeVisible();
});

test('an Open preview that fails says so and opens on Try again', async ({ page }) => {
  await openShop(page, { failFirstOpen: true });
  await page.getByRole('status').filter({ hasText: 'Dev server on :3000' }).getByRole('button', { name: 'Open preview', exact: true }).click();

  const failed = page.getByRole('alert').filter({ hasText: "Preview didn't open" });
  await expect(failed).toContainText('Try again, or pick :3000 from the + menu.');
  await expect(failed).toContainText('The Pane is busy.');

  await failed.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(failed).toHaveCount(0);
  expect(await page.evaluate(() => window.previewOpens.length)).toBe(2);
});

test('Not now stops the offer in every Pane of the project', async ({ page }) => {
  await openShop(page);
  await page.getByRole('status').filter({ hasText: 'Dev server on :3000' }).getByRole('button', { name: 'Not now', exact: true }).click();
  await expect(page.getByText(/Dev server on :/)).toHaveCount(0);

  await page.getByRole('button', { name: docs.name, exact: true }).click();
  await expect.poll(() => page.title()).toBe(`${project.name} · ${docs.name}`);
  await expect(page.getByRole('tab', { name: 'Server', exact: true })).toBeVisible();
  await expect(page.getByText(/Dev server on :/)).toHaveCount(0);
  expect(await page.evaluate(() => window.previewOpens)).toEqual([]);
});
