import { expect, test } from '@playwright/test';
import type { NotifyItem, NotifySnapshot, NotifySummaryPage } from '../shared/types/notify';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import { notifyFixture } from './fixtures/notifySnapshot';

/** An open Explainer tab follows the card: a page an update brings, new content at the same path, and a relay's page. */

const SHOTS = process.env.PANE_EXPLAINER_SHOTS;
type MockWindow = typeof window & { explainer: NotifySummaryPage; __paneTestElectronMock: { emitNotifySnapshot(snapshot: NotifySnapshot): void } };
const html = (title: string, words: string) => `<!doctype html><style>body{font:16px/1.6 system-ui;margin:0;padding:28px 34px}</style><h1>${title}</h1><p>${words}</p>`;

test('the open Explainer shows the page an update or a relay brings', async ({ page }) => {
  const fixture = notifyFixture();
  const item: NotifyItem = { ...fixture.items[0], id: 'q-1', title: 'Q-1: Approve the checkout plan', headline: undefined, links: [] };
  const snapshot = (change: Partial<NotifyItem>): NotifySnapshot => ({ ...fixture, items: [{ ...item, ...change }], queue: [item.id] });
  const project = { id: 1, name: 'shop', path: '/tmp/shop', active: true, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' };
  await installElectronApiMock(page, {
    initialConfig: { appearanceMode: 'fixed', theme: 'light-rounded' }, initialProjects: [project], notifySnapshot: snapshot({}),
    machineConnections: { machines: [{ id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null }] },
  });
  // The machine's own answer, which the test changes as the agent would its file.
  const written: NotifySummaryPage = { kind: 'template', html: html('Checkout plan', 'Written by Pane from the approval’s fields (no Explainer was sent).') };
  await page.addInitScript((first) => {
    // SAFETY: this script sets `explainer` itself, before anything reads it.
    const held = window as MockWindow;
    held.explainer = first;
    const read = window.electronAPI.machines.read;
    // SAFETY: every other channel goes to the mock's own read with the caller's arguments unchanged.
    window.electronAPI.machines.read = ((machine: string, channel: string, args: unknown[]) => (channel === 'notify:summary-page' ? Promise.resolve({ data: held.explainer }) : read(machine as never, channel as never, args as never))) as typeof read;
  }, written);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('approvals-nav').click();
  const column = page.getByTestId('approval-column');
  await column.getByRole('tab', { name: /Explainer/ }).click();
  const frame = page.getByTestId('approval-summary-frame').contentFrame();
  const shows = async (words: string, shot: string) => {
    await expect(frame.locator('p')).toContainText(words);
    if (SHOTS) await column.screenshot({ path: `${SHOTS}/${shot}.png` });
  };
  const change = (words: string, next: Partial<NotifyItem>) => page.evaluate(({ answer, state }) => {
    // SAFETY: the init script above set `explainer`, and the mock its own controls.
    const held = window as MockWindow;
    held.explainer = answer;
    held.__paneTestElectronMock.emitNotifySnapshot(state);
  }, { answer: { kind: 'page', path: '/work/explainer.html', html: html('Checkout plan', words) } satisfies NotifySummaryPage, state: snapshot(next) });

  await shows('no Explainer was sent', '1-before');
  await change('One page to pay instead of three.', { version: 2, summaryPage: '/work/explainer.html' });
  await shows('One page to pay instead of three.', '2-after-update');
  await change('Two pages to pay.', { version: 3, summaryPage: '/work/explainer.html' });
  await shows('Two pages to pay.', '3-same-path-new-content');
  // A relay changes the card without a new version.
  await change('The orchestrator’s page.', { version: 3, summaryPage: '/work/better.html' });
  await shows('The orchestrator’s page.', '4-after-relay');
});
