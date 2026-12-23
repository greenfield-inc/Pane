import { expect, test, type Page } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';
import type { JsonObject, JsonValue } from '../shared/validation/boundaryDecoder';

const iso = new Date(0).toISOString();
const finishedAt = new Date().toISOString();
const startedAt = new Date(Date.parse(finishedAt) - 42_000).toISOString();
const tab = (id: string, title: string, position: number, customState: JsonObject): JsonObject => ({
  id, sessionId: 'p', type: 'terminal', title,
  state: { isActive: position === 0, hasBeenViewed: true, customState },
  metadata: { createdAt: iso, lastActiveAt: iso, position },
});

type MockWindow = { __paneTestElectronMock: { getInvokeCalls: (channel: string) => Array<{ args: JsonValue[] }> } };
const calls = (page: Page, channel: string) => page.evaluate(
  // SAFETY: installElectronApiMock defines this test-only object before the app loads.
  name => (window as typeof window & MockWindow).__paneTestElectronMock.getInvokeCalls(name).map(call => call.args),
  channel,
);

test('a finished command shows its output and status, starts nothing by itself, and runs again when asked', async ({ page }) => {
  await installElectronApiMock(page, {
    platform: 'darwin',
    initialProjects: [{ id: 1, name: 'pane', path: '/tmp/pane', active: true, created_at: iso, updated_at: iso }],
    initialSessions: [{
      id: 'p', name: 'login-redirect', worktreePath: '/tmp/pane/login', prompt: '', status: 'stopped', createdAt: iso, lastActivity: iso,
      output: [], jsonMessages: [], isRunning: false, permissionMode: 'ignore', projectId: 1, displayOrder: 0,
      isFavorite: false, toolType: 'none', archived: false, isHidden: false,
    }],
    initialPanels: [
      tab('t-test', 'pnpm test', 0, { command: { line: 'pnpm test', startedAt, finishedAt, outcome: 'exited', exitCode: 2 } }),
      tab('t-lint', 'pnpm lint', 1, { command: { line: 'pnpm lint', startedAt, finishedAt, outcome: 'stopped', stoppedBy: 'pause' } }),
    ],
    activeProjectId: 1,
    initialUiState: { expandedProjects: [1] },
  });
  await page.addInitScript(() => {
    const invoke = window.electronAPI.invoke;
    Object.assign(window.electronAPI, {
      invoke: (channel: string, ...args: JsonValue[]) => channel === 'terminal:getScrollbackClean'
        ? Promise.resolve({ success: true, data: { content: 'FAIL  src/login.test.ts > redirects after sign-in\nTests  1 failed | 212 passed' } })
        : invoke(channel, ...args),
    });
  });
  await gotoApp(page);
  await page.getByRole('button', { name: 'login-redirect', exact: true }).click();

  const view = page.getByTestId('finished-command-view').filter({ visible: true });
  await expect(view.getByRole('status')).toContainText(/Exited with status 2 · pnpm test · 42s · \d/);
  await expect(view).toContainText('1 failed | 212 passed');

  await page.getByRole('tab', { name: 'pnpm lint', exact: true }).click();
  await expect(view.getByRole('status')).toContainText('Stopped');
  await page.getByRole('tab', { name: 'pnpm test', exact: true }).click();
  await expect(view.getByRole('status')).toContainText('Exited with status 2');
  expect((await calls(page, 'panels:initialize')).map(([id]) => id)).not.toContain('t-test');
  expect(await calls(page, 'runpane:panels:run-again')).toEqual([]);

  await view.getByRole('button', { name: 'Run again' }).click();
  await expect.poll(() => calls(page, 'runpane:panels:run-again')).toEqual([[{ panelId: 't-test', startedAt: expect.any(String) }]]);
});
