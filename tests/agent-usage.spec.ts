import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';

const project = {
  id: 731,
  name: 'Usage fixture',
  path: '/tmp/usage-fixture',
  active: true,
  created_at: new Date(0).toISOString(),
  updated_at: new Date(0).toISOString(),
};

const secondProject = {
  ...project,
  id: 732,
  name: 'Usage fixture B',
  path: '/tmp/usage-fixture-b',
  active: false,
};

const session = {
  id: 'usage-session',
  name: 'Track Codex limits',
  worktreePath: '/tmp/usage-fixture/track-codex-limits',
  prompt: 'Show subscription usage',
  status: 'stopped',
  createdAt: new Date(0).toISOString(),
  lastActivity: new Date(0).toISOString(),
  output: [],
  jsonMessages: [],
  isRunning: false,
  permissionMode: 'ignore',
  projectId: project.id,
  displayOrder: 0,
  isFavorite: false,
  toolType: 'none',
  archived: false,
  baseBranch: 'main',
  gitStatus: {
    state: 'clean',
    ahead: 0,
    behind: 0,
    hasUncommittedChanges: false,
    hasUntrackedFiles: false,
    filesChanged: 0,
  },
};

const panels = [{
  id: 'usage-terminal',
  sessionId: session.id,
  type: 'terminal',
  title: 'Terminal',
  state: { isActive: true, hasBeenViewed: true, customState: { isInitialized: false } },
  metadata: { createdAt: new Date(0).toISOString(), lastActiveAt: new Date(0).toISOString(), position: 0, permanent: true },
}];

const mainRepoSession = {
  ...session,
  id: 'usage-main-session',
  name: 'Usage fixture (Main)',
  worktreePath: project.path,
  isMainRepo: true,
  baseBranch: undefined,
};

const mainRepoPanels = [{
  ...panels[0],
  id: 'usage-main-terminal',
  sessionId: mainRepoSession.id,
}];

const mainRepoSessionWithBranch = {
  ...mainRepoSession,
  baseBranch: 'main-a',
};

const secondMainRepoSession = {
  ...mainRepoSession,
  id: 'usage-main-session-b',
  name: 'Usage fixture B (Main)',
  worktreePath: secondProject.path,
  projectId: secondProject.id,
  baseBranch: 'main-b',
};

const secondMainRepoPanels = [{
  ...mainRepoPanels[0],
  id: 'usage-main-terminal-b',
  sessionId: secondMainRepoSession.id,
}];

const usage = {
  providers: [{
    id: 'codex',
    name: 'Codex',
    status: 'available',
    plan: 'Pro Lite',
    limits: [
      {
        id: 'codex:primary',
        name: 'Weekly limit',
        remainingPercent: 58,
        windowDurationMinutes: 10_080,
        resetsAt: '2026-08-20T08:05:00.000Z',
      },
      {
        id: 'codex_spark:primary',
        name: 'GPT-5.3-Codex-Spark weekly limit',
        remainingPercent: 100,
        windowDurationMinutes: 10_080,
        resetsAt: '2026-08-21T19:52:00.000Z',
      },
    ],
    fetchedAt: '2026-08-14T12:00:00.000Z',
  }],
  fetchedAt: '2026-08-14T12:00:00.000Z',
};

const usageReport = {
  totals: {
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
    totalTokens: 0, messageCount: 0, estimatedCostUsd: 0, costIncomplete: false, cacheSavingsUsd: 0,
  },
  series: [],
  byModel: [],
  byProject: [],
  // Settings > Usage & Limits renders the full dashboard, which reads a complete report.
  byPane: {
    panes: [],
    unattributed: {
      inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
      totalTokens: 0, messageCount: 0, estimatedCostUsd: 0, costIncomplete: false, cacheSavingsUsd: 0,
      uncachedCostUsd: 0, uncachedInputTokens: 0, cacheHitRate: 0, byModel: [],
    },
  },
  rateLimits: [{
    provider: 'codex',
    limitId: 'codex',
    scope: 'primary',
    usedPercent: 42,
    windowMinutes: 10_080,
    resetsAtMs: new Date('2026-08-20T08:05:00.000Z').getTime(),
    planType: 'pro_lite',
    capturedAtMs: Date.now(),
    creditsHas: false,
    creditsBalance: '0',
    creditsUnlimited: false,
    rateLimitReachedType: null,
    spendControlReached: null,
    limitName: null,
  }],
  index: {
    lastScanStartedMs: Date.now(), lastScanFinishedMs: Date.now(),
    filesTracked: 1, eventsIndexed: 5, missingRoots: [],
    scanning: false, filesScanned: 1, filesTotal: 1, lastError: null,
  },
  pricingAsOf: '2026-08-10',
};

async function openSettings(page: Page, options: Parameters<typeof installElectronApiMock>[1] = {}): Promise<void> {
  await installElectronApiMock(page, options);
  await gotoApp(page);
  await expect(page.locator('[data-testid="sidebar"]').first()).toBeVisible({ timeout: 10_000 });

  const collapse = page.getByRole('button', { name: 'Collapse sidebar' });
  if (await collapse.isVisible().catch(() => false)) {
    await collapse.click();
    await expect(page.getByRole('button', { name: 'Expand sidebar', exact: true })).toBeVisible();
  }

  const settingsButton = page.getByRole('button', { name: 'Settings' }).first();
  await expect(settingsButton).toBeVisible();
  await settingsButton.click();
  await expect(page.getByTestId('settings-page')).toBeVisible();
}

// Usage & Limits is a regular Settings category: the full usage dashboard,
// including the provider limits Codex writes into its transcripts. Autopilot is
// off here, so its category stays hidden.
const SETTINGS_CATEGORY_COUNT = 21;

async function capture(page: Page, testInfo: TestInfo, filename: string): Promise<void> {
  const path = testInfo.outputPath(filename);
  await page.screenshot({ path });
  await testInfo.attach(filename, { path, contentType: 'image/png' });
}

test('Settings shows Codex limits from transcripts under Usage & Limits', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1_600, height: 900 });
  await openSettings(page, {
    initialProjects: [project],
    initialSessions: [session],
    initialPanels: panels,
    initialAgentUsage: usage,
    initialUsageReport: usageReport,
    activeProjectId: project.id,
  });

  const navigation = page.getByRole('navigation', { name: 'Settings categories' });
  const usageTab = navigation.getByRole('button', { name: 'Usage & Limits', exact: true });
  await expect(usageTab).toBeVisible();
  await expect(navigation.getByRole('button')).toHaveCount(SETTINGS_CATEGORY_COUNT);

  await usageTab.click();
  await expect(usageTab).toHaveAttribute('aria-current', 'page');
  const content = page.getByTestId('settings-content');
  await expect(content.getByRole('heading', { name: 'Usage & limits' })).toBeVisible();
  await expect(content.getByRole('heading', { name: 'Accounts and limits' })).toBeVisible();
  await expect(content.getByText('· pro_lite', { exact: true })).toBeVisible();
  await expect(content.getByText('58% left', { exact: true })).toBeVisible();
  await capture(page, testInfo, 'codex-usage-settings.png');

  await page.setViewportSize({ width: 640, height: 760 });
  await expect(navigation).toBeHidden();
  await page.getByRole('combobox', { name: 'Settings category' }).click();
  await expect(page.getByRole('option', { name: 'Usage & Limits', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('Settings keeps Usage & Limits reachable and explains missing Codex limits', async ({ page }) => {
  await page.setViewportSize({ width: 1_600, height: 900 });
  await openSettings(page, {
    initialProjects: [project],
    initialSessions: [session],
    initialPanels: panels,
    activeProjectId: project.id,
  });

  const navigation = page.getByRole('navigation', { name: 'Settings categories' });
  await expect(navigation.getByRole('button', { name: 'AI & Agents', exact: true })).toBeVisible();
  await expect(navigation.getByRole('button')).toHaveCount(SETTINGS_CATEGORY_COUNT);
  await navigation.getByRole('button', { name: 'Usage & Limits', exact: true }).click();

  const content = page.getByTestId('settings-content');
  await expect(content.getByRole('heading', { name: 'Accounts and limits' })).toBeVisible();
  await expect(content.getByText('No Claude Code or Codex sign-in found.', { exact: true })).toBeVisible();
  await expect(content.getByText(/% left$/)).toHaveCount(0);

  await page.setViewportSize({ width: 640, height: 760 });
  await expect(navigation).toBeHidden();
  await page.getByRole('combobox', { name: 'Settings category' }).click();
  await expect(page.getByRole('option', { name: 'AI & Agents', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Usage & Limits', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('Settings Usage & Limits shows limits from transcript-parsed data', async ({ page }) => {
  await page.setViewportSize({ width: 1_600, height: 900 });
  await openSettings(page, {
    initialProjects: [project],
    initialSessions: [session],
    initialPanels: panels,
    initialAgentUsage: usage,
    initialUsageReport: usageReport,
    activeProjectId: project.id,
  });
  await page.getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Usage & Limits', exact: true }).click();

  const content = page.getByTestId('settings-content');
  await expect(content.getByText('58% left', { exact: true })).toBeVisible();
  await expect(content.getByRole('button', { name: 'Rescan transcripts', exact: true })).toBeVisible();
});

test('Settings manual rescan waits for transcript indexing before reloading quota', async ({ page }) => {
  await openSettings(page, {
    initialProjects: [project], initialSessions: [session], initialPanels: panels,
    initialUsageReport: usageReport, activeProjectId: project.id,
  });
  await page.getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Usage & Limits', exact: true }).click();
  const content = page.getByTestId('settings-content');
  await expect(content.getByText('58% left', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const usage = window.electronAPI.usage;
    const rescan = usage.rescan;
    const getReport = usage.getReport;
    let indexed = false;
    usage.rescan = async () => {
      await new Promise(resolve => setTimeout(resolve, 300));
      indexed = true;
      return rescan();
    };
    usage.getReport = async (...args) => {
      if (!indexed) throw new Error('Report requested before indexing completed');
      const response = await getReport(...args);
      if (response.data) response.data.rateLimits[0].usedPercent = 80;
      return response;
    };
  });
  const refresh = content.getByRole('button', { name: 'Rescan transcripts', exact: true });
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect(content.getByText('20% left', { exact: true })).toBeVisible();
  await expect(refresh).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('main-repository branch detection never renders the previous repository branch', async ({ page }) => {
  await page.setViewportSize({ width: 1_600, height: 900 });
  await installElectronApiMock(page, {
    initialProjects: [project, secondProject],
    initialSessions: [mainRepoSessionWithBranch, secondMainRepoSession],
    initialPanels: [...mainRepoPanels, ...secondMainRepoPanels],
    activeProjectId: project.id,
    detectedBranchByPath: {
      [project.path]: 'main-a',
      [secondProject.path]: null,
    },
    holdMainRepoSessionProjectIds: [secondProject.id],
  });
  await gotoApp(page);
  await page.getByRole('button', { name: `Project actions for ${project.name}`, exact: true }).click();
  await page.getByText('Open session on main', { exact: true }).click();
  // The inspector is shown by default; open it only if it was hidden.
  const showDetails = page.getByRole('button', { name: 'Show details', exact: true });
  if (await showDetails.isVisible().catch(() => false)) await showDetails.click();
  const detailPanel = page.locator('.pane-detail-panel-vertical');
  await expect(detailPanel.getByText('main-a', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: `Project actions for ${secondProject.name}`, exact: true }).click();
  const renderedPreviousBranch = await page.evaluate(async () => {
    const openMainButton = Array.from(document.querySelectorAll('button')).find(
      button => button.textContent?.trim() === 'Open session on main',
    );
    if (!openMainButton) throw new Error('Open session on main action not found');
    openMainButton.click();
    await Promise.resolve();
    return document.querySelector('.pane-detail-panel-vertical')?.textContent?.includes('main-a') ?? false;
  });

  expect(renderedPreviousBranch).toBe(false);
  const loadingSession = page.getByRole('status', { name: 'Loading main repository session' });
  await expect(loadingSession).toBeVisible();
  await expect(page.getByText('No session selected', { exact: true })).toHaveCount(0);
  await expect(detailPanel.getByText('main-a', { exact: true })).toHaveCount(0);
  // The lookup is held, so the loading state stays until the test lets it answer.
  await page.evaluate(() => {
    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    (window as typeof window & { __paneTestElectronMock: { releaseMainRepoSessions(): void } }).__paneTestElectronMock.releaseMainRepoSessions();
  });
  await expect(loadingSession).toHaveCount(0);
  await expect(detailPanel.getByText('main-b', { exact: true })).toBeVisible();
  await expect(detailPanel.getByText('main-a', { exact: true })).toHaveCount(0);
});

test('latest main-repository lookup wins across A to delayed B to A', async ({ page }) => {
  await page.setViewportSize({ width: 1_600, height: 900 });
  await installElectronApiMock(page, {
    initialProjects: [project, secondProject],
    initialSessions: [mainRepoSessionWithBranch, secondMainRepoSession],
    initialPanels: [...mainRepoPanels, ...secondMainRepoPanels],
    activeProjectId: project.id,
    mainRepoSessionDelayByProjectId: { [secondProject.id]: 500 },
  });
  await gotoApp(page);
  await page.getByRole('button', { name: `Project actions for ${project.name}`, exact: true }).click();
  await page.getByText('Open session on main', { exact: true }).click();
  // The inspector is shown by default; open it only if it was hidden.
  const showDetails = page.getByRole('button', { name: 'Show details', exact: true });
  if (await showDetails.isVisible().catch(() => false)) await showDetails.click();
  const detailPanel = page.locator('.pane-detail-panel-vertical');
  await expect(detailPanel.getByText('main-a', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    // SAFETY: these properties are created and consumed within this page-evaluate fixture.
    const testWindow = window as typeof window & {
      __noSessionSelectedSeen: boolean;
      __noSessionSelectedObserver?: MutationObserver;
    };
    testWindow.__noSessionSelectedSeen = false;
    testWindow.__noSessionSelectedObserver = new MutationObserver(() => {
      if (document.body.textContent?.includes('No session selected')) {
        testWindow.__noSessionSelectedSeen = true;
      }
    });
    testWindow.__noSessionSelectedObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });

  await page.getByRole('button', { name: `Project actions for ${secondProject.name}`, exact: true }).click();
  await page.getByText('Open session on main', { exact: true }).click();
  await page.waitForTimeout(50);
  await page.getByRole('button', { name: `Project actions for ${project.name}`, exact: true }).click();
  await page.getByText('Open session on main', { exact: true }).click();
  await page.waitForTimeout(700);

  const noSessionSelectedSeen = await page.evaluate(() => {
    // SAFETY: these properties are created and consumed within this page-evaluate fixture.
    const testWindow = window as typeof window & {
      __noSessionSelectedSeen?: boolean;
      __noSessionSelectedObserver?: MutationObserver;
    };
    testWindow.__noSessionSelectedObserver?.disconnect();
    return testWindow.__noSessionSelectedSeen ?? false;
  });
  expect(noSessionSelectedSeen).toBe(false);
  await expect(page.getByText('No session selected', { exact: true })).toHaveCount(0);
  await expect(detailPanel.getByText('main-a', { exact: true })).toBeVisible();
  await expect(detailPanel.getByText('main-b', { exact: true })).toHaveCount(0);
});

test('main-repository lookup failure clears the loading skeleton', async ({ page }) => {
  await page.setViewportSize({ width: 1_600, height: 900 });
  await installElectronApiMock(page, {
    initialProjects: [project],
    initialSessions: [mainRepoSessionWithBranch],
    initialPanels: mainRepoPanels,
    activeProjectId: project.id,
    holdMainRepoSessionProjectIds: [project.id],
    mainRepoSessionErrorByProjectId: { [project.id]: 'Main repository session lookup failed' },
  });
  await gotoApp(page);
  await page.getByRole('button', { name: `Project actions for ${project.name}`, exact: true }).click();
  await page.getByText('Open session on main', { exact: true }).click();

  const loadingSession = page.getByRole('status', { name: 'Loading main repository session' });
  await expect(loadingSession).toBeVisible();
  await page.evaluate(() => {
    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    (window as typeof window & { __paneTestElectronMock: { releaseMainRepoSessions(): void } }).__paneTestElectronMock.releaseMainRepoSessions();
  });
  await expect(loadingSession).toHaveCount(0);
  await expect(page.getByText('No session selected', { exact: true })).toBeVisible();
});
