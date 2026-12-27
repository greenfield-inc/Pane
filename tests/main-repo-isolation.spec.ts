import { expect, test, type Page } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';

// US-SHELL-04, US-SHELL-05, US-SEARCH-01: the repository view's own Pane is never offered as a
// Pane, and the view follows what happens to it on the host.

const now = new Date().toISOString();
const project = { id: 71, name: 'Isolation fixture', path: '/tmp/isolation-fixture', active: true, created_at: now, updated_at: now };
const base = {
  prompt: '', status: 'stopped', createdAt: now, lastActivity: now, output: [], jsonMessages: [], isRunning: false,
  permissionMode: 'ignore', projectId: project.id, isFavorite: false, toolType: 'none', archived: false,
};
const featurePane = { ...base, id: 'isolation-feature', name: 'Feature pane', worktreePath: `${project.path}/worktrees/feature`, displayOrder: 1 };
const repositoryPane = { ...base, id: 'isolation-main', name: 'Isolation fixture (Main)', worktreePath: project.path, isMainRepo: true, displayOrder: 0 };
const terminal = (id: string, title: string, position: number) => ({
  id, sessionId: repositoryPane.id, type: 'terminal', title,
  state: { isActive: position === 0, hasBeenViewed: true, customState: { isInitialized: true } },
  metadata: { createdAt: now, lastActiveAt: now, position, permanent: position === 0 },
});
const repositoryTabs = [terminal('isolation-shell', 'Shell', 0), terminal('isolation-scratch', 'Scratch', 1)];

interface IsolationMock {
  emitRemoteDaemonResyncRequested(event: { hostChanged: boolean; restoreId?: number }): void;
  emitPanelDeleted(panelId: string, sessionId: string): void;
}

async function openRepositoryView(page: Page): Promise<void> {
  await installElectronApiMock(page, {
    initialProjects: [project],
    initialSessions: [featurePane, repositoryPane],
    initialPanels: repositoryTabs,
    initialUiState: { expandedProjects: [project.id] },
    activeProjectId: project.id,
  });
  await gotoApp(page);
  await page.getByRole('button', { name: `Project actions for ${project.name}`, exact: true }).click();
  await page.getByText('Open session on main', { exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Scratch', exact: true })).toBeVisible();
}

test('the sidebar links to main while Search and Home only list worktree Panes', async ({ page }) => {
  await openRepositoryView(page);

  // The repository link returns to its tabs after visiting a worktree.
  await expect(page.getByRole('button', { name: featurePane.name, exact: true })).toBeVisible();
  await page.getByRole('button', { name: featurePane.name, exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Scratch', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: repositoryPane.name, exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Scratch', exact: true })).toBeVisible();

  // Search: the project is found, counting one Pane, and the repository Pane is not a result.
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const search = page.getByRole('dialog');
  await search.getByRole('combobox').fill('Isolation fixture');
  await expect(search.getByRole('option', { name: /^Isolation fixture, 1 Pane/ })).toBeVisible();
  await expect(search.getByRole('option', { name: /\(Main\)/ })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Home: Recent Panes offers the Pane and not the repository.
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const recent = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Recent Panes' }) });
  await expect(recent.getByText(featurePane.name, { exact: true })).toBeVisible();
  await expect(recent.getByText(repositoryPane.name, { exact: true })).toHaveCount(0);
});

test('a tab closed from elsewhere leaves the repository view', async ({ page }) => {
  await openRepositoryView(page);

  // SAFETY: installElectronApiMock defines this control before the app loads.
  await page.evaluate(([panelId, sessionId]) => (window as typeof window & { __paneTestElectronMock: IsolationMock }).__paneTestElectronMock.emitPanelDeleted(panelId, sessionId), [repositoryTabs[1].id, repositoryPane.id]);

  await expect(page.getByRole('tab', { name: 'Scratch', exact: true })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Shell', exact: true })).toBeVisible();
});

test('the repository view stays open through a resync that could not read its Pane, and closes when the host no longer has it', async ({ page }) => {
  await openRepositoryView(page);
  /** Resyncs with this answer to the read of the open Pane, and returns once the app reports the resync finished. */
  const resyncWith = (answer: { success: false; error: string }) => page.evaluate((response) => new Promise<void>((finished) => {
    Object.assign(window.electronAPI.sessions, { get: async () => response });
    Object.assign(window.electronAPI.remoteDaemon, { restoreComplete: async () => { finished(); } });
    // SAFETY: installElectronApiMock defines this control before the app loads.
    (window as typeof window & { __paneTestElectronMock: IsolationMock }).__paneTestElectronMock.emitRemoteDaemonResyncRequested({ hostChanged: false, restoreId: 1 });
  }), answer);

  // The read failed on the way: nothing is known about the Pane, so the view is left alone.
  await resyncWith({ success: false, error: 'Remote connection interrupted: the host response was incomplete.' });
  await expect(page.getByRole('tab', { name: 'Scratch', exact: true })).toBeVisible();

  // The host answered that it has no such Pane: the view closes.
  await resyncWith({ success: false, error: 'Session not found' });
  await expect(page.getByRole('tab', { name: 'Scratch', exact: true })).toHaveCount(0);
});
