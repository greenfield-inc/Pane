import { expect, test } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';

declare global {
  interface Window {
    resumeSelectionCalls: { resumed: string[][]; dismissed: string[][] };
  }
}

test('interrupted panes start selected and the user can resume a subset', async ({ page }, testInfo) => {
  await installElectronApiMock(page);
  await page.addInitScript(() => {
    const resumed: string[][] = [];
    const dismissed: string[][] = [];
    window.electronAPI.sessions.getResumable = async () => ({
      success: true,
      data: [
        { sessionId: 'first', sessionName: 'First task', panels: [] },
        { sessionId: 'second', sessionName: 'Second task', panels: [] },
      ],
    });
    window.electronAPI.sessions.resumeInterrupted = async (ids: string[]) => {
      resumed.push(ids);
      return { success: true };
    };
    window.electronAPI.sessions.dismissInterrupted = async (ids: string[]) => {
      dismissed.push(ids);
      return { success: true };
    };
    Object.assign(window, { resumeSelectionCalls: { resumed, dismissed } });
  });
  await gotoApp(page);
  const dialog = page.getByRole('dialog', { name: 'Resume Previous Panes' });
  await expect(dialog.getByRole('checkbox', { name: 'First task' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Second task' })).toBeChecked();
  await dialog.getByRole('checkbox', { name: 'Second task' }).uncheck();
  await page.screenshot({ path: testInfo.outputPath('resume-selected.png') });
  await dialog.getByRole('button', { name: 'Resume Selected (1)' }).click();
  await expect(dialog).not.toBeVisible();
  await expect.poll(() => page.evaluate(() => window.resumeSelectionCalls)).toEqual({
    resumed: [['first']], dismissed: [['second']],
  });
});

test('says why Panes could not resume and stays open, so the person can skip them', async ({ page }) => {
  await installElectronApiMock(page);
  await page.addInitScript(() => {
    const dismissed: string[][] = [];
    window.electronAPI.sessions.getResumable = async () => ({
      success: true,
      data: [{ sessionId: 'first', sessionName: 'First task', panels: [] }],
    });
    window.electronAPI.sessions.resumeInterrupted = async () => ({
      success: false,
      error: '1 Pane could not resume an agent and stay interrupted. Open the Pane to start its agent.',
    });
    window.electronAPI.sessions.dismissInterrupted = async (ids: string[]) => {
      dismissed.push(ids);
      return { success: true };
    };
    Object.assign(window, { resumeSelectionCalls: { resumed: [], dismissed } });
  });
  await gotoApp(page);
  const dialog = page.getByRole('dialog', { name: 'Resume Previous Panes' });

  await dialog.getByRole('button', { name: 'Resume All' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('1 Pane could not resume an agent and stay interrupted. Open the Pane to start its agent.');

  await dialog.getByRole('button', { name: 'Skip' }).click();
  await expect(dialog).not.toBeVisible();
  expect(await page.evaluate(() => window.resumeSelectionCalls.dismissed)).toEqual([['first']]);
});

test('a host switch under the open dialog selects the new host\'s Panes, not the old host\'s', async ({ page }) => {
  await installElectronApiMock(page);
  await page.addInitScript(() => {
    const resumed: string[][] = [];
    const dismissed: string[][] = [];
    const hosts = [
      [{ sessionId: 'first', sessionName: 'First task', panels: [] }, { sessionId: 'second', sessionName: 'Second task', panels: [] }],
      [{ sessionId: 'third', sessionName: 'Third task', panels: [] }, { sessionId: 'fourth', sessionName: 'Fourth task', panels: [] }],
    ];
    let reads = 0;
    window.electronAPI.sessions.getResumable = async () => ({ success: true, data: hosts[Math.min(reads++, 1)] });
    window.electronAPI.sessions.resumeInterrupted = async (ids: string[]) => {
      resumed.push(ids);
      return { success: true };
    };
    window.electronAPI.sessions.dismissInterrupted = async (ids: string[]) => {
      dismissed.push(ids);
      return { success: true };
    };
    Object.assign(window, { resumeSelectionCalls: { resumed, dismissed } });
  });
  await gotoApp(page);
  const dialog = page.getByRole('dialog', { name: 'Resume Previous Panes' });
  await expect(dialog.getByRole('checkbox', { name: 'First task' })).toBeChecked();

  await page.evaluate(() => {
    // SAFETY: installElectronApiMock defines this control before the app loads.
    (window as typeof window & { __paneTestElectronMock: { emitRemoteDaemonResyncRequested(event: { hostChanged: boolean }): void } })
      .__paneTestElectronMock.emitRemoteDaemonResyncRequested({ hostChanged: true });
  });
  await expect(dialog.getByRole('checkbox', { name: 'Third task' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Fourth task' })).toBeChecked();

  await dialog.getByRole('checkbox', { name: 'Fourth task' }).uncheck();
  await dialog.getByRole('button', { name: 'Resume Selected (1)' }).click();
  await expect.poll(() => page.evaluate(() => window.resumeSelectionCalls)).toEqual({
    resumed: [['third']], dismissed: [['fourth']],
  });
});
