import { expect, test } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';
import type { ImportSession, SessionImportRunResult, SessionImportScan } from '../shared/types/sessionImport';

// US-ONB-03: Settings › AI & Agents › "Bring sessions into Pane" finds other tools' sessions,
// holds back one still running elsewhere until it is checked again, and reports what it brought in.

const NOW = Date.now();
const found = (key: string, source: ImportSession['source'], title: string, repoName: string, overrides: Partial<ImportSession> = {}): ImportSession => ({
  key, source, agent: source, sessionId: key, title, repoName, repoRoot: `/code/${repoName}`, lastActiveMs: NOW - 3_600_000,
  running: 'no', alreadyInPane: false, preselected: true, ...overrides,
});
const totals = found('claude:totals', 'claude', 'Fix checkout totals', 'acme-web');
const ranking = found('claude:ranking', 'claude', 'Tune search ranking', 'acme-web');
const invoices = found('codex:invoices', 'codex', 'Add invoice export', 'billing-api');
const scanOf = (sessions: ImportSession[]): SessionImportScan => ({ scannedAt: NOW, sources: [], sessions });

const result: SessionImportRunResult = {
  results: [totals, ranking, invoices].map(session => ({ key: session.key, source: session.source, agent: session.agent, title: session.title, outcome: 'continued' as const })),
  panesCreated: 2,
  tabsInExistingPanes: 0,
};

declare global {
  interface Window { importRuns: string[][]; finishImport: () => void }
}

test('a session running elsewhere waits for Check again; the import shows its progress, then what it brought in', async ({ page }) => {
  await installElectronApiMock(page, { initialProjects: [], initialSessions: [] });
  await page.addInitScript(({ scans, outcome }) => {
    let scanCount = 0;
    const runs: string[][] = [];
    let finish: () => void = () => {};
    Object.assign(window, { importRuns: runs, finishImport: () => finish() });
    // SAFETY: the mock leaves sessionImport out; this is the whole bridge the card calls.
    (window.electronAPI as { sessionImport: unknown }).sessionImport = {
      scan: async () => scans[Math.min(scanCount++, scans.length - 1)],
      run: (keys: string[]) => {
        runs.push(keys);
        return new Promise(resolve => { finish = () => resolve(outcome); });
      },
      progress: async () => ({ running: true, done: { claude: 1 }, total: { claude: 2, codex: 1 } }),
    };
  }, {
    // First the ranking session is still open in Claude Code; by the second scan it was quit.
    scans: [scanOf([totals, { ...ranking, running: 'yes', preselected: false }, invoices]), scanOf([totals, ranking, invoices])],
    outcome: result,
  });
  await gotoApp(page);
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'AI & Agents', exact: true }).click();
  await page.getByRole('button', { name: 'Find sessions', exact: true }).click();

  const card = page.getByRole('dialog', { name: 'Bring your sessions into Pane' });
  const claude = card.getByRole('button', { name: /^Claude Code/ });
  await expect(claude).toContainText('1 session · 1 repo');
  await expect(card.getByRole('button', { name: /^Codex/ })).toContainText('1 session · 1 repo');

  await claude.click();
  const runningElsewhere = card.getByRole('checkbox', { name: /Tune search ranking/ });
  await expect(runningElsewhere).toBeDisabled();
  await expect(runningElsewhere).not.toBeChecked();
  await expect(card.getByText(/Running in Claude Code/)).toBeVisible();
  await expect(card.getByText('Quit it in Claude Code and press Check again', { exact: false })).toBeVisible();

  await card.getByRole('button', { name: 'Check again', exact: true }).click();
  await expect(runningElsewhere).toBeEnabled();
  await expect(runningElsewhere).toBeChecked();
  await expect(claude).toContainText('2 sessions · 1 repo');
  // Nothing is running elsewhere now, so there is nothing to check again.
  await expect(card.getByRole('button', { name: 'Check again', exact: true })).toHaveCount(0);

  await card.getByRole('button', { name: 'Bring them in' }).click();
  await expect(claude).toContainText('1 of 2');
  await expect(card.getByRole('button', { name: /^Codex/ })).toContainText('0 of 1');
  await expect(card.getByRole('button', { name: 'Not now', exact: true })).toBeDisabled();
  // The dialog holds the result of a running import, so Escape leaves it open.
  await page.keyboard.press('Escape');
  await expect(card).toBeVisible();

  await page.evaluate(() => window.finishImport());
  await expect(card.getByText('Brought in 3 sessions as 2 Panes.', { exact: true })).toBeVisible();
  expect((await page.evaluate(() => window.importRuns)).map(keys => [...keys].sort())).toEqual([[ranking.key, totals.key, invoices.key]]);

  await card.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(card).toHaveCount(0);
});
