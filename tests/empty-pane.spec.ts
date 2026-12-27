import { expect, test, type Page } from '@playwright/test';
import { gotoApp, installElectronApiMock } from './electronApiMock';

const created = new Date(0).toISOString();
const project = { id: 7, name: 'Repository', path: '/repo', active: true, created_at: created, updated_at: created };
const pane = (id: string, name: string, archived: boolean) => ({
  id, name, worktreePath: `/repo/worktrees/${id}`, prompt: '', status: 'stopped', createdAt: created, lastActivity: created,
  output: [], jsonMessages: [], isRunning: false, permissionMode: 'ignore', projectId: project.id, displayOrder: 0,
  isFavorite: false, toolType: 'none', archived,
});
const start = async (page: Page) => {
  await installElectronApiMock(page, {
    initialProjects: [project],
    initialSessions: [pane('live', 'live feature', false)],
    initialUiState: { expandedProjects: [project.id] },
    activeProjectId: project.id,
    archivedProjects: [{ ...project, sessions: [pane('old', 'old feature', true)] }],
  });
  await gotoApp(page);
};
/** The empty Pane's list of what to open, named with each one's shortcut. */
const terminalButton = (page: Page) => page.getByRole('button', { name: /^Terminal \S*1$/ });

test('a double click on Terminal in an empty Pane opens one terminal', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'live feature', exact: true }).click();
  await expect(terminalButton(page)).toBeVisible();
  // The host answers only once both clicks are in, as a busy one does.
  await page.evaluate(() => {
    const create = window.electronAPI.panels.createPanel;
    let calls = 0;
    window.electronAPI.panels.createPanel = async (...args) => {
      document.body.dataset.panelCreates = String(++calls);
      await new Promise<void>(resolve => window.addEventListener('answer-create', () => resolve(), { once: true }));
      return create(...args);
    };
  });
  await terminalButton(page).dblclick();
  await expect(page.locator('body')).toHaveAttribute('data-panel-creates', '1');
  await page.evaluate(() => window.dispatchEvent(new Event('answer-create')));
  // SAFETY: installElectronApiMock creates this test-only bridge and owns the returned call shape.
  await expect.poll(() => page.evaluate(() => (
    window as typeof window & { __paneTestElectronMock: { getPanelCreates(): Array<{ type: string }> } }
  ).__paneTestElectronMock.getPanelCreates().map(panel => panel.type))).toEqual(['terminal']);
});

test('an archived Pane says how to work in it again, and opens no tab', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'live feature', exact: true }).click();
  await expect(terminalButton(page)).toBeVisible();
  await page.evaluate((archivedPane) => {
    // SAFETY: the renderer reads this answer as main sends it for an archived Pane.
    Object.assign(window.electronAPI.sessions, { get: async () => ({ success: true, data: archivedPane }) });
    // As on a host where nobody closed this Pane's terminal, so an empty Pane gets one by itself.
    const invoke = window.electronAPI.invoke;
    Object.assign(window.electronAPI, { invoke: (channel: string, ...args: never[]) => (channel === 'panels:shouldAutoCreate' ? Promise.resolve(true) : invoke(channel, ...args)) });
  }, pane('old', 'old feature', true));
  await page.getByTestId('sidebar-archive-button').click();
  const archived = page.getByTestId('archived-list');
  await archived.getByRole('button', { name: /^Repository/ }).click();
  await archived.getByRole('button', { name: 'Open archived pane old feature' }).click();
  await expect(page.getByText('This Pane is archived.')).toBeVisible();
  await expect(terminalButton(page)).toHaveCount(0);

  await page.keyboard.press('ControlOrMeta+Alt+1');
  await expect(page.getByText('No tab was opened')).toBeVisible();
  // SAFETY: installElectronApiMock creates this test-only bridge and owns the returned call shape.
  expect(await page.evaluate(() => (
    window as typeof window & { __paneTestElectronMock: { getPanelCreates(): unknown[] } }
  ).__paneTestElectronMock.getPanelCreates())).toEqual([]);
});
