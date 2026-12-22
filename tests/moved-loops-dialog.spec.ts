import { expect, test, type Page } from '@playwright/test';
import type { MovedLoopsNotice } from '../shared/types/loop';
import { gotoApp } from './electronApiMock';
import { installSessionsFixture, sessionFixture } from './orchestrationSessionsFixture';

const AT = '2026-09-16T12:00:00.000Z';
const NOTICE: MovedLoopsNotice = {
  moved: [
    { loop: 'Morning issue triage', schedule: 'Every weekday at 8:30 AM', paused: false, session: { id: 'support', name: 'Support replies', isNew: false, archived: false } },
    { loop: 'Nightly tests', schedule: 'Daily at 2:00 AM', paused: false, session: { id: 'nightly', name: 'Nightly tests', isNew: true, archived: false } },
    { loop: 'Flaky test hunt', schedule: 'Daily at 11:00 PM', paused: true, session: { id: 'flaky', name: 'Flaky test hunt', isNew: true, archived: false } },
  ],
  failed: [],
};
const FAILED = [{ loop: 'Old blog backup', reason: 'Its project is no longer in Pane' }];

/** Opens the app as main would: `notice` until the dialog is closed, also after a reload. */
async function open(page: Page, notice: MovedLoopsNotice | null): Promise<void> {
  await installSessionsFixture(page, [
    sessionFixture('roadmap', 'Roadmap', '', '', AT),
    sessionFixture('support', 'Support replies', '', '', AT),
  ]);
  await page.addInitScript(pending => {
    const listeners = new Set<() => void>();
    window.addEventListener('test:card-answered', () => listeners.forEach(listener => listener()));
    window.electronAPI.movedLoops = {
      get: async () => ({ success: true, data: localStorage.getItem('test:seen') ? null : pending }),
      seen: async () => { localStorage.setItem('test:seen', '1'); return { success: true }; },
      onSeen: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
  }, notice);
  await gotoApp(page);
  await expect(page.getByTestId('sessions-section-header')).toBeVisible({ timeout: 10_000 });
}

const dialog = (page: Page) => page.getByRole('dialog', { name: /^(Your|\d+ of your) .*loops? (is|are|could)/ });
const seen = (page: Page) => page.evaluate(() => localStorage.getItem('test:seen'));

test('says where each loop went, and Got it is the end of it', async ({ page }) => {
  await open(page, { ...NOTICE, failed: FAILED });
  await expect(dialog(page)).toContainText('3 of your 4 loops are now Session triggers');
  await expect(dialog(page)).toContainText('starts an agent’s turn and uses some of your plan');
  await expect(dialog(page)).toContainText('Old blog backup did not move. Its project is no longer in Pane. Pane tries again at each start.');
  const rows = dialog(page).getByRole('listitem');
  await expect(rows).toHaveText([/Morning issue triage.*8:30 AM.*Support replies/, /Nightly tests.*2:00 AM.*New Session, same name/, /Flaky test hunt.*Still paused · Daily at 11:00 PM/]);
  // Not seen yet: a crash now would show it again.
  expect(await seen(page)).toBeNull();
  await page.mouse.click(5, 300);
  await expect(dialog(page)).toBeVisible();

  await dialog(page).getByRole('button', { name: 'Got it' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await seen(page)).toBe('1');

  await gotoApp(page);
  await expect(page.getByTestId('sessions-section-header')).toBeVisible();
  await page.waitForTimeout(1_000);
  await expect(dialog(page)).toHaveCount(0);
});

test('Esc counts as seen', async ({ page }) => {
  await open(page, NOTICE);
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  expect(await seen(page)).toBe('1');
});

test('Show me counts as seen and opens the first moved Session', async ({ page }) => {
  await open(page, NOTICE);
  await dialog(page).getByRole('button', { name: 'Show me' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await seen(page)).toBe('1');
  await expect(page.getByRole('button', { name: 'Open Session Support replies' })).toHaveAttribute('aria-current', 'page');
});

test('has no Show me when nothing moved, and closes when the Approvals card is answered', async ({ page }) => {
  await open(page, { moved: [], failed: FAILED });
  await expect(dialog(page)).toContainText('Your loop could not move to a Session trigger');
  await expect(dialog(page).getByRole('button')).toHaveText(['Got it']);
  await page.evaluate(() => window.dispatchEvent(new Event('test:card-answered')));
  await expect(dialog(page)).toHaveCount(0);
});

test('waits for another dialog to close', async ({ page }) => {
  await page.addInitScript(() => {
    window.addEventListener('DOMContentLoaded', () => {
      const other = Object.assign(document.createElement('div'), { id: 'other', textContent: 'Archive this Pane?' });
      other.setAttribute('aria-modal', 'true');
      document.body.append(other);
    });
  });
  await open(page, NOTICE);
  await page.waitForTimeout(1_500);
  await expect(dialog(page)).toHaveCount(0);
  await page.evaluate(() => document.getElementById('other')?.remove());
  await expect(dialog(page)).toBeVisible();
});

test('someone who had no loops never sees it', async ({ page }) => {
  await open(page, null);
  await page.waitForTimeout(1_500);
  await expect(dialog(page)).toHaveCount(0);
});
