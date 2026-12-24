import { expect, test, type Page } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';
import type { ArchiveProgressSnapshot, ArchiveProgressTask } from '../shared/types/archiveProgress';

declare global {
  interface Window {
    __paneTestElectronMock: {
      getInvokeCalls(channel: string): Array<{ args: unknown[] }>;
      emitArchiveProgress(progress: ArchiveProgressSnapshot): void;
      getListenerCount(channel: string): number;
      setArchiveProgress(progress: ArchiveProgressSnapshot): void;
      emitRemoteDaemonResyncRequested(event: { hostChanged: boolean }): void;
    };
  }
}

const task = (sessionId: string, status: ArchiveProgressTask['status'], error?: string): ArchiveProgressTask => ({
  sessionId, sessionName: `Pane ${sessionId}`, worktreeName: sessionId, projectName: 'Repository',
  status, startTime: '2026-01-01T00:00:00.000Z', error,
});

const snapshot = (...tasks: ArchiveProgressTask[]): ArchiveProgressSnapshot => ({
  tasks, totalCount: tasks.length,
  activeCount: tasks.filter(item => item.status !== 'completed' && item.status !== 'failed').length,
});

const archivedProjects = [{
  id: 1, name: 'Repository', path: '/repo',
  sessions: [
    { id: 'old-1', name: 'old feature', projectId: 1, status: 'stopped', archived: true, createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'old-2', name: 'older feature', projectId: 1, status: 'stopped', archived: true, createdAt: '2026-01-01T00:00:00.000Z' },
  ],
}];

const archiveButton = (page: Page) => page.getByTestId('sidebar-archive-button');
const archivePopover = (page: Page) => page.getByRole('dialog', { name: 'Archive' });
const emit = (page: Page, progress: ArchiveProgressSnapshot) => page.evaluate(
  value => window.__paneTestElectronMock.emitArchiveProgress(value), progress,
);
const listening = (page: Page) => expect.poll(() => page.evaluate(
  () => window.__paneTestElectronMock.getListenerCount('archive:progress'),
)).toBe(1);

test('the bottom row is icons only, with the archive icon always there and no archive rows above it', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('pane-sidebar-width', '272'));
  await installElectronApiMock(page, { archivedProjects });
  await gotoApp(page);
  const footer = page.getByTestId('sidebar-footer');
  await expect(archiveButton(page)).toBeVisible();
  await expect(archiveButton(page)).toHaveAttribute('data-archive-state', 'idle');
  await expect(page.getByTestId('archive-badge-count')).toHaveCount(0);
  await expect(page.getByTestId('archive-badge-failed')).toHaveCount(0);
  const labels = await footer.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
  expect(labels.map(label => label?.replace(/:.*/, ''))).toEqual(['Home', 'Secrets', 'Archive', 'Feedback', 'Settings', 'More']);
  // Feedback carries no text label; nothing else about archiving sits above the row.
  await expect(footer).not.toContainText('Feedback');
  await expect(page.getByRole('button', { name: 'Archived', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Archive Tasks/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Clear completed' })).toHaveCount(0);
  const [sidebar, row] = await Promise.all([page.getByTestId('sidebar').boundingBox(), footer.boundingBox()]);
  expect(row!.x + row!.width).toBeLessThanOrEqual(sidebar!.x + sidebar!.width);
});

test('hovering the archive icon summarizes what is archived and archiving', async ({ page }) => {
  await installElectronApiMock(page, { archivedProjects });
  await gotoApp(page);
  await listening(page);
  await emit(page, snapshot(task('a', 'removing-worktree'), task('b', 'queued'), task('c', 'running-archive-script')));
  await archiveButton(page).hover();
  await expect(page.getByRole('tooltip')).toHaveText('2 archived · archiving 3');
  await expect(archiveButton(page)).toHaveAccessibleName('Archive: 2 archived · archiving 3');

  await emit(page, snapshot(task('d', 'failed', 'Locked')));
  await page.mouse.move(0, 0);
  await archiveButton(page).hover();
  await expect(page.getByRole('tooltip')).toHaveText('2 archived · 1 archive failed');
});

test('archiving shows a count on the icon, a failure a red dot, and done jobs clear themselves', async ({ page }) => {
  await installElectronApiMock(page);
  await gotoApp(page);
  await listening(page);

  await emit(page, snapshot(task('a', 'removing-worktree'), task('b', 'queued')));
  await expect(archiveButton(page)).toHaveAttribute('data-archive-state', 'active');
  await expect(page.getByTestId('archive-badge-count')).toHaveText('2');

  await emit(page, snapshot(task('a', 'completed'), task('b', 'failed', 'Could not remove worktree')));
  await expect(archiveButton(page)).toHaveAttribute('data-archive-state', 'failed');
  await expect(page.getByTestId('archive-badge-failed')).toBeVisible();
  await expect(page.getByTestId('archive-badge-count')).toHaveCount(0);

  await archiveButton(page).click();
  await expect(archivePopover(page).getByTestId('archive-job-a')).toContainText('Completed');
  await expect(archivePopover(page).getByText('Could not remove worktree', { exact: true })).toBeVisible();
  // The finished job leaves after a few seconds; the failure stays until it is retried.
  await expect(archivePopover(page).getByTestId('archive-job-a')).toHaveCount(0, { timeout: 8_000 });
  await expect(archivePopover(page).getByTestId('archive-job-b')).toBeVisible();

  await emit(page, snapshot());
  await expect(archiveButton(page)).toHaveAttribute('data-archive-state', 'idle');
});

test('a failure never opens anything, live or after a reconnect', async ({ page }) => {
  await installElectronApiMock(page);
  await gotoApp(page);
  await listening(page);
  await emit(page, snapshot(task('a', 'removing-worktree')));
  await emit(page, snapshot(task('a', 'failed', 'Could not remove worktree')));
  await expect(archiveButton(page)).toHaveAttribute('data-archive-state', 'failed');
  await expect(archiveButton(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(archivePopover(page)).toHaveCount(0);
  await expect(page.getByText('Could not remove worktree', { exact: true })).toHaveCount(0);

  // A failure first seen after a reconnect, as after a launch retry, is the same: a red dot only.
  await page.evaluate(value => {
    window.__paneTestElectronMock.setArchiveProgress(value);
    window.__paneTestElectronMock.emitRemoteDaemonResyncRequested({ hostChanged: false });
  }, snapshot(task('a', 'failed', 'Could not remove worktree'), task('b', 'failed', 'Failed while offline')));
  await expect(page.getByTestId('archive-badge-failed')).toBeVisible();
  await expect(archivePopover(page)).toHaveCount(0);
});

test('a launch with a failed job and finished history opens nothing and shows no old done jobs', async ({ page }) => {
  await installElectronApiMock(page, {
    initialArchiveProgress: snapshot(task('done-1', 'completed'), task('done-2', 'completed'), task('c', 'failed', 'Locked')),
  });
  await gotoApp(page);
  await expect(archiveButton(page)).toHaveAttribute('data-archive-state', 'failed');
  await page.waitForTimeout(500);
  await expect(archivePopover(page)).toHaveCount(0);
  await archiveButton(page).click();
  await expect(archivePopover(page).getByTestId('archive-job-c')).toBeVisible();
  await expect(archivePopover(page).getByTestId('archive-job-done-1')).toHaveCount(0);
  await expect(archivePopover(page).getByRole('button', { name: 'Clear completed' })).toHaveCount(0);
});

test('retains cleanup failure across reload and exposes an explicit interrupted-script retry', async ({ page }) => {
  await installElectronApiMock(page, {
    initialArchiveProgress: {
      activeCount: 0, totalCount: 1,
      tasks: [{
        sessionId: 'archive-pane', sessionName: 'Archived feature', worktreeName: 'feature', projectName: 'Repository',
        status: 'failed', startTime: '2026-01-01T00:00:00.000Z', endTime: '2026-01-01T00:01:00.000Z',
        error: 'Archive script was interrupted', cleanupId: 'durable-job', interruptedScript: true,
        attempts: 1, remainingPath: '/repo/worktrees/feature',
      }],
    },
    archiveRetryError: 'Cleanup is not ready to retry',
  });
  await gotoApp(page);
  await archiveButton(page).click();
  await expect(page.getByText('Archived; cleanup needs attention')).toBeVisible();
  await expect(page.getByText('/repo/worktrees/feature', { exact: true })).toBeVisible();
  await page.reload();
  await archiveButton(page).click();
  const retry = page.getByRole('button', { name: 'Retry cleanup (skip interrupted script)' });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Cleanup is not ready to retry' })).toBeVisible();
  const calls = await page.evaluate(() => {
    return window.__paneTestElectronMock.getInvokeCalls('archive:retry-cleanup');
  });
  expect(calls.at(-1)?.args).toEqual(['archive-pane', true]);
});

test('a running row keeps its height as its job moves from phase to phase', async ({ page }) => {
  await installElectronApiMock(page, { initialArchiveProgress: snapshot(task('a', 'running-archive-script')) });
  await gotoApp(page);
  await listening(page);
  await archiveButton(page).click();
  const row = archivePopover(page).getByTestId('archive-job-a');
  const heights: number[] = [];
  for (const status of ['running-archive-script', 'removing-worktree', 'cleaning-artifacts', 'completed'] as const) {
    await emit(page, snapshot(task('a', status)));
    await expect(row).toContainText(status === 'completed' ? 'Completed' : '...');
    heights.push((await row.boundingBox())!.height);
  }
  expect(new Set(heights).size).toBe(1);
});

test('the popover holds the archived list with its actions, by keyboard', async ({ page }) => {
  await installElectronApiMock(page, { archivedProjects });
  await gotoApp(page);
  await archiveButton(page).focus();
  await page.keyboard.press('Enter');
  const popover = archivePopover(page);
  await expect(popover).toBeVisible();
  await expect(archiveButton(page)).toHaveAttribute('aria-expanded', 'true');
  const archived = popover.getByTestId('archived-list');
  await expect(archived).toContainText('2');
  await expect(archived.getByText('No archived Sessions')).toBeVisible();
  const deleteAll = archived.getByRole('button', { name: 'Permanently delete all archived panes' });
  await expect(deleteAll).toBeVisible();
  // Opening focuses the popover, not its first button, so Enter can't delete everything.
  const body = popover.getByRole('group', { name: 'Archive jobs and archived Sessions' });
  await expect(body).toBeFocused();
  await expect(deleteAll).not.toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(deleteAll).toBeFocused();
  // The arrow keys move between controls only: wrapping up and back never stops on the popover itself.
  await page.keyboard.press('ArrowUp');
  await expect(body).not.toBeFocused();
  await expect(deleteAll).not.toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(deleteAll).toBeFocused();
  await archived.getByRole('button', { name: /Repository/ }).click();
  await expect(archived.getByRole('button', { name: 'Open archived pane old feature' })).toBeVisible();
  await expect(archived.getByRole('button', { name: 'Restore old feature' })).toBeVisible();
  await expect(archived.getByRole('button', { name: 'Permanently delete old feature' })).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(archiveButton(page)).toBeFocused();
});

test('deleting all archived Panes counts them again first and deletes only the ones confirmed', async ({ page }) => {
  await installElectronApiMock(page, { archivedProjects });
  await gotoApp(page);
  await archiveButton(page).click();
  const archived = archivePopover(page).getByTestId('archived-list');
  await archived.getByRole('button', { name: /Repository 2/ }).click();

  await page.evaluate((project) => {
    const pane = (id: string, name: string) => ({ ...project.sessions[0], id, name });
    // Another window archived this Pane after the list on screen loaded.
    let panes = [...project.sessions, pane('late', 'late feature')];
    // SAFETY: the mock serves the same plain rows through this channel.
    window.electronAPI.sessions.getArchivedWithProjects = async () => ({ success: true, data: [{ ...project, sessions: panes }] as never });
    window.electronAPI.sessions.permanentDelete = async (id) => {
      panes = panes.filter(item => item.id !== id);
      // It was restored meanwhile, so it leaves the archive and the host refuses to delete it.
      return id === 'old-1' ? { success: false, error: 'Session must be archived before permanent deletion' } : { success: true };
    };
    window.confirm = (message) => {
      document.body.dataset.confirmed = message;
      panes = [...panes, pane('newest', 'newest feature')];
      return true;
    };
  }, archivedProjects[0]);

  await archived.getByRole('button', { name: 'Permanently delete all archived panes' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-confirmed', /^Permanently delete all 3 archived panes\?/);
  await expect(page.getByText('Could not delete every archived Pane')).toBeVisible();
  await expect(page.getByText('Session must be archived before permanent deletion')).toBeVisible();
  // The error covers the popover, which hides it from roles.
  const left = (name: string | RegExp) => page.getByTestId('archived-list').getByRole('button', { name, includeHidden: true });
  await expect(left(/^Open archived pane/)).toHaveCount(1);
  await expect(left('Open archived pane newest feature')).toBeVisible();
});
