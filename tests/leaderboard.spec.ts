import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';

const project = {
  id: 400,
  name: 'Leaderboard fixture',
  path: '/tmp/lb-fixture',
  active: true,
  created_at: '2026-08-01T00:00:00.000Z',
  updated_at: '2026-08-01T00:00:00.000Z',
};

const leaderboardEntries = {
  windowDays: 30 as const,
  total: 3,
  entries: [
    { rank: 1, displayName: '@jdoe', githubUsername: 'jdoe', verified: false, estimatedCostUsd: 1204.10, costIncomplete: false, outputTokens: 41_200_000, messageCount: 6102, topModel: 'claude-opus-4', installs: 1, updatedAtMs: Date.now() },
    { rank: 2, displayName: 'quiet-heron-91c0', verified: false, suspect: true, estimatedCostUsd: 688.55, costIncomplete: true, outputTokens: 22_000_000, messageCount: 3880, topModel: 'claude-opus-4', installs: 2, updatedAtMs: Date.now() - 2 * 3_600_000 },
    { rank: 3, displayName: '@testuser', verified: true, estimatedCostUsd: 312.40, costIncomplete: false, outputTokens: 14_200_000, messageCount: 18204, topModel: 'claude-sonnet-5', installs: 1, updatedAtMs: Date.now() },
  ],
  generatedAtMs: Date.now(),
};

/**
 * Usage & Limits is a Settings category: the sidebar's Settings button (in the
 * footer when expanded, on the rail when collapsed) opens it.
 */
async function openUsageAndLimits(page: Page): Promise<void> {
  await page.getByTestId('sidebar').getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByTestId('settings-page')).toBeVisible();
  await page.getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Usage & Limits', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Usage & limits' })).toBeVisible();
}

async function openLeaderboard(page: Page, options: Parameters<typeof installElectronApiMock>[1]): Promise<void> {
  await installElectronApiMock(page, { initialProjects: [project], activeProjectId: project.id, ...options });
  await page.setViewportSize({ width: 1200, height: 800 });
  await gotoApp(page);
  await openUsageAndLimits(page);
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
}

function joined(lastSubmittedAtMs: number) {
  return { optIn: true, lastRank: 3, lastDisplayName: '@testuser', lastSubmittedAtMs, doNotTrack: false };
}

function sendNowCalls(page: Page): Promise<number> {
  return page.evaluate(() => (
    // SAFETY: The Electron API mock installs this test-only accessor before navigation.
    window as typeof window & {
      __paneTestElectronMock: { getInvokeCalls: (channel: string) => unknown[] };
    }
  ).__paneTestElectronMock.getInvokeCalls('leaderboard:send-now').length);
}

async function capture(page: Page, testInfo: TestInfo, filename: string): Promise<void> {
  const path = testInfo.outputPath(filename);
  await page.screenshot({ path, fullPage: true });
  await testInfo.attach(filename, { path, contentType: 'image/png' });
}

test('leaderboard tab shows join banner and table before opt-in', async ({ page }, testInfo) => {
  await installElectronApiMock(page, {
    initialProjects: [project],
    activeProjectId: project.id,
    initialLeaderboard: leaderboardEntries,
  });
  await page.setViewportSize({ width: 1200, height: 800 });
  await gotoApp(page);

  await openUsageAndLimits(page);

  // Click the Leaderboard tab
  await page.getByRole('tab', { name: 'Leaderboard' }).click();

  // Join banner is visible
  await expect(page.getByRole('heading', { name: 'Join the leaderboard' })).toBeVisible();
  await expect(page.getByText("Pane sends only this computer's usage")).toBeVisible();
  await expect(page.getByText('Pane sends', { exact: true })).toBeVisible();
  await expect(page.getByText('Pane never sends')).toBeVisible();

  // Table is rendered (read-only, before consent)
  await expect(page.getByText('@jdoe')).toBeVisible();
  await expect(page.getByText('quiet-heron-91c0')).toBeVisible();
  await expect(page.getByText('$1204.10')).toBeVisible();

  await page.getByRole('button', { name: '@jdoe', exact: true }).click();
  await expect.poll(async () => page.evaluate(() => (
    // SAFETY: The Electron API mock installs this test-only accessor before navigation.
    window as typeof window & {
      __paneTestElectronMock: { getOpenedExternalUrls: () => string[] };
    }
  ).__paneTestElectronMock.getOpenedExternalUrls())).toContain('https://github.com/jdoe');

  await expect(page.getByRole('button', { name: 'Follow @jdoe on GitHub' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Follow quiet-heron-91c0 on GitHub' })).toBeHidden();

  // Provider/range toggles are hidden on leaderboard tab
  await expect(page.getByRole('group', { name: 'Provider' })).toBeHidden();
  await expect(page.getByRole('group', { name: 'Time range' })).toBeHidden();

  await capture(page, testInfo, '01-leaderboard-before-join.png');
});

test('leaderboard tab shows joined banner when opted in', async ({ page }, testInfo) => {
  await installElectronApiMock(page, {
    initialProjects: [project],
    activeProjectId: project.id,
    initialLeaderboardStatus: {
      optIn: true,
      lastRank: 8,
      lastDisplayName: '@testuser',
      lastSubmittedAtMs: Date.now() - 60_000,
      doNotTrack: false,
    },
    initialLeaderboard: leaderboardEntries,
  });
  await page.setViewportSize({ width: 1200, height: 800 });
  await gotoApp(page);

  await openUsageAndLimits(page);
  await page.getByRole('tab', { name: 'Leaderboard' }).click();

  // The banner shows the rank the board has now, not the one saved with the last submission
  const banner = page.getByText("You're on the leaderboard");
  await expect(banner).toBeVisible();
  await expect(page.getByText('ranked #3')).toBeVisible();
  await expect(page.getByText("Pane sends only this computer's usage")).toBeVisible();

  // Send now and Leave buttons
  await expect(page.getByRole('button', { name: 'Send now' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Leave' })).toBeVisible();

  // User's own row is highlighted with "you" label
  const userRow = page.locator('tr').filter({ hasText: 'you' });
  await expect(userRow).toBeVisible();
  await expect(userRow.getByText('@testuser')).toBeVisible();

  // Sent a minute ago, so opening the tab does not send again
  expect(await sendNowCalls(page)).toBe(0);

  await capture(page, testInfo, '02-leaderboard-joined.png');
});

test('tab navigation switches between My usage and Leaderboard', async ({ page }, testInfo) => {
  await installElectronApiMock(page, {
    initialProjects: [project],
    activeProjectId: project.id,
    initialLeaderboard: leaderboardEntries,
  });
  await page.setViewportSize({ width: 1200, height: 800 });
  await gotoApp(page);

  await openUsageAndLimits(page);

  // Default is My usage tab
  const myUsageTab = page.getByRole('tab', { name: 'My usage' });
  await expect(myUsageTab).toHaveAttribute('aria-selected', 'true');

  // Switch to Leaderboard
  await page.getByRole('tab', { name: 'Leaderboard' }).click();
  await expect(page.getByRole('heading', { name: 'Join the leaderboard' })).toBeVisible();

  // Switch back to My usage
  await myUsageTab.click();
  await expect(page.getByRole('group', { name: 'Provider' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Join the leaderboard' })).toBeHidden();

  await capture(page, testInfo, '03-tab-navigation.png');
});

test('DO_NOT_TRACK disables join button', async ({ page }, testInfo) => {
  await installElectronApiMock(page, {
    initialProjects: [project],
    activeProjectId: project.id,
    initialLeaderboardStatus: {
      optIn: false,
      lastRank: null,
      lastDisplayName: null,
      lastSubmittedAtMs: null,
      doNotTrack: true,
    },
    initialLeaderboard: leaderboardEntries,
  });
  await page.setViewportSize({ width: 1200, height: 800 });
  await gotoApp(page);

  await openUsageAndLimits(page);
  await page.getByRole('tab', { name: 'Leaderboard' }).click();

  // Join button is disabled
  const joinButton = page.getByRole('button', { name: 'Join the leaderboard' });
  await expect(joinButton).toBeDisabled();

  // Warning message is visible
  await expect(page.getByText('DO_NOT_TRACK is set')).toBeVisible();

  await capture(page, testInfo, '04-do-not-track.png');
});

test('rows mark incomplete costs, unverified figures and several machines', async ({ page }) => {
  await openLeaderboard(page, { initialLeaderboard: leaderboardEntries });

  const row = page.locator('tr').filter({ hasText: 'quiet-heron-91c0' });
  await expect(row.getByText('$688.55')).toBeVisible();
  await expect(row.getByTitle('Some models have no published API price')).toHaveText('~');
  await expect(row.getByRole('img', { name: 'Unverified figures' })).toBeVisible();
  await expect(row.getByText('2 machines')).toBeVisible();
  await expect(row).toHaveAttribute('title', 'updated 2h ago');

  // A GitHub name links to its profile either way; only a verified one gets the check mark
  const unverified = page.locator('tr').filter({ hasText: '@jdoe' });
  await expect(unverified.getByRole('button', { name: '@jdoe', exact: true })).toBeVisible();
  await expect(unverified.getByTitle('GitHub verified')).toBeHidden();
  await expect(page.locator('tr').filter({ hasText: '@testuser' }).getByTitle('GitHub verified')).toBeVisible();
});

test('the 7d and 30d windows show their own boards, and the banner rank follows the window', async ({ page }, testInfo) => {
  await openLeaderboard(page, {
    initialLeaderboardStatus: joined(Date.now()),
    initialLeaderboard: leaderboardEntries,
    initialLeaderboard7d: {
      ...leaderboardEntries,
      windowDays: 7,
      entries: [{ ...leaderboardEntries.entries[2], rank: 1, estimatedCostUsd: 77.7 }],
    },
  });
  const windows = page.getByRole('group', { name: 'Leaderboard window' });
  await expect(windows.getByRole('button', { name: '30d' })).toHaveAttribute('aria-pressed', 'true');

  await windows.getByRole('button', { name: '7d', exact: true }).click();
  await expect(page.getByRole('columnheader', { name: 'Est. cost (7d)' })).toBeVisible();
  await expect(page.getByText('$77.70')).toBeVisible();
  await expect(page.getByText('@jdoe')).toBeHidden();
  await expect(page.getByText('ranked #1 (7d)')).toBeVisible();
  await capture(page, testInfo, '05-seven-days.png');

  await windows.getByRole('button', { name: '30d' }).click();
  await expect(page.getByText('@jdoe')).toBeVisible();
  await expect(page.getByText('ranked #3 (30d)')).toBeVisible();
});

test('opening the tab sends usage again once the last submission is 15 minutes old', async ({ page }) => {
  await openLeaderboard(page, {
    initialLeaderboardStatus: joined(Date.now() - 16 * 60_000),
    initialLeaderboard: leaderboardEntries,
  });
  // React's dev build mounts the tab twice, so the count can be two
  await expect.poll(() => sendNowCalls(page)).toBeGreaterThan(0);
});

test('leaving takes the person off the table at once', async ({ page }) => {
  await openLeaderboard(page, {
    initialLeaderboardStatus: joined(Date.now()),
    initialLeaderboard: leaderboardEntries,
    leaderboardAfterLeave: { ...leaderboardEntries, total: 2, entries: leaderboardEntries.entries.slice(0, 2) },
  });
  await expect(page.locator('tr').filter({ hasText: '@testuser' })).toBeVisible();
  await page.getByRole('button', { name: 'Leave' }).click();
  await expect(page.getByRole('heading', { name: 'Join the leaderboard' })).toBeVisible();
  await expect(page.locator('tr').filter({ hasText: '@testuser' })).toBeHidden();
});
