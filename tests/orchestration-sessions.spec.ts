import { expect, test, type Locator, type Page } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';
import { holdTerminalLoading } from './heldTerminal';
import { dismissStartupDialogs, dragSessionOntoTile, expectEvenRows, installSessionsFixture, layoutBox, paneFixture, ROW_MARK_VIEWS, countColumns, sessionFixture, sessionRowParts, triggerFixture, waitingApprovals, type UiPaneOverviewFixture, type UiSessionFixture } from './orchestrationSessionsFixture';
import type { JsonObject, JsonValue } from '../shared/validation/boundaryDecoder';
import type { PanelActivationRequest, PanelLayoutNode, SessionPanelLayout, ToolPanel } from '../shared/types/panels';
import type { TailnetMachine } from '../shared/types/workspaceAccess';
import { QUOTES, quoteForDay } from '../frontend/src/utils/dailyQuote';
import { DEFAULT_BROWSER_SETTINGS } from '../shared/types/browser';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyItem, type NotifySnapshot } from '../shared/types/notify';

for (const theme of ['light', 'night-owl']) {
  for (const compact of [false, true]) {
    test(`sidebar actions remain reachable while scrolling (${theme}, compact: ${compact})`, async ({ page }) => {
      await page.setViewportSize({ width: 1200, height: 800 });
      await installSessionsFixture(page, Array.from({ length: 30 }, (_, i) =>
        sessionFixture(`scroll-${i}`, `Session ${i + 1}`, '', '', '2026-01-01T00:00:00.000Z'),
      ), [], {
        projects: Array.from({ length: 30 }, (_, i) => ({
          id: i + 1, name: `Project ${i + 1}`, path: `/tmp/project-${i}`,
          active: i === 0, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
        })),
        activeProjectId: 1,
        initialConfig: { theme },
      });
      await gotoApp(page);
      await dismissStartupDialogs(page);
      await expect(page.getByTestId('sessions-section-header')).toBeVisible();
      if (compact) {
        await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Expand sidebar', exact: true })).toBeVisible();
      }
      const sidebar = page.getByTestId('sidebar');
      const creation = compact
        ? page.getByTestId('compact-new-orchestration-session')
        : page.getByTestId('new-orchestration-session');
      // The rail has no per-project create button; its footer keeps More.
      const stickyAction = compact
        ? page.getByRole('button', { name: 'More', exact: true })
        : page.getByTestId('new-project');
      const reachable = async (control: Locator) => {
        await expect.poll(() => control.evaluate(element => {
          const box = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        })).toBe(true);
      };
      for (const fraction of [0, 0.5, 1]) {
        await sidebar.evaluate((element, progress) => {
          const scrollers = [...element.querySelectorAll<HTMLElement>('*')].filter(node =>
            getComputedStyle(node).overflowY === 'auto' && node.scrollHeight > node.clientHeight,
          );
          if (scrollers.length !== 1) throw new Error(`Expected one scrolling list, got ${scrollers.length}`);
          scrollers[0].scrollTop = (scrollers[0].scrollHeight - scrollers[0].clientHeight) * progress;
        }, fraction);
        await reachable(page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }));
        await reachable(creation);
        await reachable(stickyAction);
        if (compact) {
          await reachable(page.getByRole('button', { name: 'Expand sidebar', exact: true }));
          await reachable(page.getByRole('button', { name: 'Settings', exact: true }));
        }
      }
      await creation.focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      await expect(creation).toBeFocused();
      await expect(creation).toHaveCSS('outline-width', '2px');
      await reachable(creation);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog', { name: 'Create Session', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await creation.focus();
      // Traverse the long list in both directions: a visible focus ring must
      // never land underneath either pinned header.
      for (const key of ['Tab', 'Shift+Tab']) {
        for (let i = 0; i < 65; i++) {
          await page.keyboard.press(key);
          const focused = sidebar.locator(':focus');
          if (await focused.count()) await reachable(focused);
        }
      }
      const projectsToggle = compact
        ? page.getByTestId('compact-repositories-toggle')
        : page.getByRole('button', { name: 'Projects', exact: true });
      await projectsToggle.click();
      await reachable(stickyAction);
      if (!compact) {
        await expect(sidebar.getByText('Project 30', { exact: true })).toHaveCount(0);
      }
      await projectsToggle.click();
      await reachable(stickyAction);
    });
  }
}

/** Opens the Session's right sidebar, unless another Session left it open. It shows the Overview first. */
async function showOverview(page: Page): Promise<Locator> {
  await expect(page.getByRole('button', { name: /^(Show|Hide) details$/ })).toBeEnabled();
  if (await page.getByRole('button', { name: 'Show details', exact: true }).isVisible()) await page.getByRole('button', { name: 'Show details', exact: true }).click();
  const overview = page.getByRole('complementary', { name: 'Session overview' });
  await expect(overview.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
  return overview;
}

/** Opens one of the live board's folds: the Session's Panes, or its goal and activity. */
async function openOverviewFold(page: Page, title: string): Promise<void> {
  await page.getByTestId('session-overview').locator('summary').filter({ hasText: title }).click();
}

test('empty and folded sidebar sections keep their actions beside the headings', async ({ page }) => {
  await installSessionsFixture(page, []);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const sessions = page.getByTestId('sessions-section-header');
  const projects = page.getByRole('button', { name: 'Projects', exact: true });
  await expect(sessions).toBeVisible();
  await page.getByRole('button', { name: 'Sessions', exact: true }).click();
  for (let i = 0; i < 2; i++) {
    await projects.click();
    const sessionBox = await layoutBox(sessions);
    const projectBox = await layoutBox(projects);
    expect(projectBox.y).toBeGreaterThanOrEqual(sessionBox.y + sessionBox.height);
    expect(projectBox.y).toBeLessThan(sessionBox.y + sessionBox.height + 24);
    await expect(page.getByTestId('new-orchestration-session')).toBeInViewport();
    await expect(page.getByTestId('new-project')).toBeInViewport();
  }
});

test('a working Session shows only its spinner; hovering it names the count and the working Panes (T-163)', async ({ page }) => {
  const attachedAt = '2026-11-30T10:00:00.000Z';
  const assoc = (...ids: string[]) => ids.map(paneId => ({ paneId, panelIds: [], attachedAt }));
  await installSessionsFixture(page, [
    sessionFixture('s1', 'Pane Automations', '', '', '2026-11-30T10:03:00.000Z', assoc('p1')),
    sessionFixture('s2', 'Custom Pricing', '', '', '2026-11-30T10:02:00.000Z', assoc('p2', 'p3', 'p4')),
    sessionFixture('s3', 'Customer Support', '', '', '2026-11-30T10:01:00.000Z', assoc('p5', 'p6')),
  ], ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map((id, index) => paneFixture(id, ['Fix login', 'Pricing API', 'Old plans', 'Pricing docs', 'Triage', 'Refunds'][index])));
  await page.addInitScript(() => {
    type ActivityList = () => Promise<{ success: true; data: Array<{ sessionId: string; state: 'working' | 'idle'; workingPanes: number }> }>;
    // SAFETY: installSessionsFixture defines orchestrationSessions before the app loads.
    const api = (window as typeof window & { electronAPI: { orchestrationSessions: { activityList?: ActivityList } } }).electronAPI;
    api.orchestrationSessions.activityList = async () => ({ success: true, data: [
      { sessionId: 's1', state: 'working', workingPanes: 1 },
      { sessionId: 's2', state: 'working', workingPanes: 3 },
    ] });
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.evaluate(() => {
    // SAFETY: installElectronApiMock defines this test-only object before the app loads.
    const mock = (window as typeof window & { __paneTestElectronMock: { emitPanelAgentStatus: (panelId: string, sessionId: string, state: string) => void } }).__paneTestElectronMock;
    for (const id of ['p1', 'p2', 'p3', 'p4']) mock.emitPanelAgentStatus(`${id}-tab`, id, 'working');
  });
  const icon = (id: string) => page.getByTestId(`orchestration-session-${id}`).first().getByTestId('session-activity-icon');
  await expect(icon('s1')).toHaveAccessibleName('1 agent working');
  await expect(icon('s2')).toHaveAccessibleName('3 agents working');
  // No count or "working" beside the spinner; an idle Session keeps its plain Pane count.
  await expect(page.getByTestId('orchestration-session-s1').first()).toHaveText('Pane Automations');
  await expect(page.getByTestId('orchestration-session-s2').first()).toHaveText('Custom Pricing');
  await expect(page.getByTestId('orchestration-session-s3').first()).toHaveText('Customer Support2');

  await icon('s2').hover();
  await expect(page.getByRole('tooltip')).toHaveText('3 agents workingPricing APIOld plansPricing docs');
});

test('Session runtime defaults to Windows and submits the selected installed distribution', async ({ page }) => {
  await installSessionsFixture(page, [], [], { distributions: ['Ubuntu-24.04', 'Debian'] });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('new-orchestration-session').click();
  const runtime = page.getByLabel('Run agent in');
  await expect(runtime).toHaveValue('');
  await runtime.selectOption('Ubuntu-24.04');
  await page.getByLabel('Session name (optional)', { exact: true }).fill('WSL planning');
  await page.screenshot({ path: 'tmp/verify/session-runtime/01-wsl-create.png' });
  await page.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'WSL planning', exact: true })).toBeAttached();
  const result = await page.evaluate(() => window.electronAPI.orchestrationSessions.list());
  expect(result.data?.sessions.find(session => session.name === 'WSL planning')).toMatchObject({ runtime: 'wsl', wslDistribution: 'Ubuntu-24.04' });
});

test('Session runtime is hidden when the host offers no WSL distributions', async ({ page }) => {
  await installSessionsFixture(page, []);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('new-orchestration-session').click();
  await expect(page.getByLabel('Run agent in')).toHaveCount(0);
});

test('selecting WSL restores a Cursor default while preserving an explicit agent choice', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Win32' });
  });
  await installSessionsFixture(page, [], [], { distributions: ['Ubuntu-24.04'], defaultOrchestratorAgent: 'cursor' });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('new-orchestration-session').click();
  await expect(page.getByRole('radio', { name: 'Cursor', exact: true })).toHaveCount(0);
  const runtime = page.getByLabel('Run agent in');
  await runtime.selectOption('Ubuntu-24.04');
  await expect(page.getByRole('radio', { name: 'Cursor', exact: true })).toBeChecked();
  await page.getByTestId('create-session-agent-codex').click();
  await runtime.selectOption('');
  await runtime.selectOption('Ubuntu-24.04');
  await expect(page.getByRole('radio', { name: 'Codex', exact: true })).toBeChecked();
});

test('Sessions create, rename, switch, and keep chat surfaces focused', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('roadmap', 'Roadmap', 'Plan the next release.', 'Roadmap context stays here.', '2026-09-16T12:00:00.000Z'),
    sessionFixture('onboarding', 'Onboarding', 'Improve onboarding.', 'Onboarding context stays here.', '2026-09-16T12:01:00.000Z'),
    sessionFixture('existing-new-chat', 'new chat', '', '', '2026-09-16T12:02:00.000Z'),
    sessionFixture('existing-new-chat-2', ' NEW CHAT 2 ', '', '', '2026-09-16T12:03:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);

  await expect(page.getByTestId('sessions-section-header')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('orchestration-session-roadmap').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Roadmap', exact: true })).toBeAttached();
  await expect(page.getByRole('button', { name: 'Show details', exact: true })).toBeVisible();
  await expect(page.getByText('Roadmap context stays here.', { exact: true })).toHaveCount(0);
  const roadmapOverview = await showOverview(page);
  await expect(roadmapOverview.getByRole('heading', { name: 'Roadmap', exact: true })).toBeVisible();
  await expect(roadmapOverview.getByText('No work yet. Each Pane that joins this Session shows up here.', { exact: true })).toBeVisible();
  await openOverviewFold(page, 'Goal and activity');
  await expect(roadmapOverview.getByRole('heading', { name: 'Activity', exact: true })).toBeVisible();
  await expect(roadmapOverview.getByText('Created Session “Roadmap”.', { exact: true })).toBeVisible();
  await expect(roadmapOverview.getByRole('heading', { name: 'Goal', exact: true })).toBeVisible();
  await expect(roadmapOverview.getByText('Plan the next release.', { exact: true })).toBeVisible();
  for (const label of ['Context', 'Decisions', 'Blockers', 'Next action', 'Evidence and outputs']) {
    await expect(roadmapOverview.getByText(label, { exact: true })).toHaveCount(0);
  }

  await page.getByTestId('new-orchestration-session').click();
  const createDialog = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Create Session', exact: true }) });
  await expect(createDialog.getByRole('heading', { name: 'Create Session', exact: true })).toBeVisible();
  await expect(createDialog.getByLabel('Session name (optional)', { exact: true })).toHaveValue('');
  await expect(createDialog.getByLabel('Goal', { exact: true })).toHaveCount(0);
  await expect(createDialog.getByLabel('Context', { exact: true })).toHaveCount(0);
  await expect(createDialog.getByRole('radio', { name: 'Claude', exact: true })).toBeChecked();
  await createDialog.getByTestId('create-session-agent-codex').click();
  await expect(createDialog.getByRole('button', { name: 'Create Session', exact: true })).toBeInViewport();
  await expect(createDialog.getByLabel('Session behavior', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: '/tmp/pane-session-create-compact.png' });
  await expect(createDialog.getByRole('radio', { name: 'Codex', exact: true })).toBeChecked();
  await createDialog.getByRole('button', { name: 'Create Session', exact: true }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'New chat 3', exact: true })).toBeAttached();
  await expect(page.getByTestId('pane-chat-agent-badge')).toHaveCount(0);
  const configUpdates = await page.evaluate(() => {
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getConfigUpdates: () => JsonObject[] } };
    return mockWindow.__paneTestElectronMock.getConfigUpdates();
  });
  expect(configUpdates).toContainEqual({ defaultOrchestratorAgent: 'codex' });
  await expect(page.getByText('Roadmap context stays here.', { exact: true })).toHaveCount(0);

  // The sidebar is open here too, as it was left.
  await expect(page.getByRole('button', { name: 'Hide details', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Rename Session' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Release checklist renamed');
  await page.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Release checklist renamed', exact: true, level: 1 })).toBeAttached();
  await expect(page.getByRole('button', { name: 'Open Session Release checklist renamed', exact: true })).toBeVisible();

  await page.getByTestId('new-orchestration-session').click();
  const namedCreateDialog = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Create Session', exact: true }) });
  await namedCreateDialog.getByLabel('Session name (optional)', { exact: true }).fill('  Custom named chat  ');
  await expect(namedCreateDialog.getByRole('radio', { name: 'Codex', exact: true })).toBeChecked();
  await namedCreateDialog.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Custom named chat', exact: true })).toBeAttached();
  await expect(page.getByTestId('pane-chat-agent-badge')).toHaveCount(0);

  await page.getByRole('button', { name: 'Open Session Onboarding', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Onboarding', exact: true })).toBeAttached();
  const onboardingOverview = await showOverview(page);
  await expect(onboardingOverview.getByRole('heading', { name: 'Onboarding', exact: true })).toBeVisible();
  await openOverviewFold(page, 'Goal and activity');
  await expect(onboardingOverview.getByRole('heading', { name: 'Activity', exact: true })).toBeVisible();
  await expect(onboardingOverview.getByText('Onboarding context stays here.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Checklist context stays here.', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Open Session Release checklist renamed', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Release checklist renamed', exact: true })).toBeAttached();
  await expect(page.getByText('Checklist context stays here.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Onboarding context stays here.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
});

test('the sidebar and the terminal stay as they were left, in every Session and after a restart', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('roadmap', 'Roadmap', '', '', '2026-09-16T12:00:00.000Z'),
    sessionFixture('onboarding', 'Onboarding', '', '', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-roadmap').click();
  await page.getByRole('button', { name: 'Show details', exact: true }).click();
  await page.getByRole('button', { name: 'Expand terminal', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Collapse terminal', exact: true })).toBeVisible();

  await page.getByTestId('orchestration-session-onboarding').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Onboarding', exact: true })).toBeAttached();
  await expect(page.getByRole('button', { name: 'Hide details', exact: true })).toBeVisible();
  // Its own terminal was never opened: none starts by itself.
  await expect(page.getByRole('button', { name: 'Expand terminal', exact: true })).toBeVisible();

  await page.reload();
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-roadmap').click();
  await expect(page.getByRole('button', { name: 'Hide details', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Hide details', exact: true }).click();
  await page.getByTestId('orchestration-session-onboarding').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Onboarding', exact: true })).toBeAttached();
  await expect(page.getByRole('button', { name: 'Show details', exact: true })).toBeVisible();
});

test('Session creation agent picker supports native radio keyboard semantics', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Linux' });
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('keyboard', 'Keyboard chat', 'Keyboard goal.', 'Keyboard context.', '2026-09-16T12:00:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);

  await page.getByTestId('new-orchestration-session').click();
  const dialog = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Create Session', exact: true }) });
  const radios = dialog.getByRole('radio');
  // Claude, Codex, Cursor, OpenCode, Pi and Antigravity.
  await expect(radios).toHaveCount(6);
  await expect(dialog.getByRole('radio', { name: 'Claude', exact: true })).toBeChecked();

  await radios.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(radios.nth(1)).toBeFocused();
  await expect(radios.nth(1)).toBeChecked();
  await page.keyboard.press('ArrowRight');
  await expect(radios.nth(2)).toBeFocused();
  await expect(radios.nth(2)).toBeChecked();
  await page.keyboard.press('Space');
  await expect(radios.nth(2)).toBeChecked();
});

test('Session creation hides unsupported Cursor on Windows', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Win32' });
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('windows', 'Windows chat', 'Windows goal.', 'Windows context.', '2026-09-16T12:00:00.000Z'),
  ], [], { defaultOrchestratorAgent: 'cursor' });
  await gotoApp(page);
  await dismissStartupDialogs(page);

  await page.getByTestId('new-orchestration-session').click();
  const dialog = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Create Session', exact: true }) });
  // Claude, Codex, OpenCode, Pi and Antigravity.
  await expect(dialog.getByRole('radio')).toHaveCount(5);
  await expect(dialog.getByRole('radio', { name: 'Cursor', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('radio', { name: 'Claude', exact: true })).toBeChecked();
  await dialog.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'New chat', exact: true })).toBeAttached();
  await expect(page.getByTestId('pane-chat-agent-badge')).toHaveCount(0);
});

test('Session metadata refresh stays quiet and cannot steal a later selection', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('alpha', 'Alpha', 'Alpha goal.', 'Alpha context.', '2026-09-16T12:00:00.000Z'),
    sessionFixture('beta', 'Beta', 'Beta goal.', 'Beta context.', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);

  const firstSessionRow = page.getByTestId('orchestration-session-alpha');
  await expect(firstSessionRow).toBeVisible({ timeout: 10_000 });
  await firstSessionRow.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toBeAttached({ timeout: 10_000 });
  const sessionsHeader = page.getByTestId('sessions-section-header');
  const beforeHeaderBox = await layoutBox(sessionsHeader);
  const beforeFirstRowBox = await layoutBox(firstSessionRow);
  const selectCalls = () => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationSelectCalls: () => number } };
    return mockWindow.__paneTestElectronMock.getOrchestrationSelectCalls();
  });
  // Clicking the Session already shown selects it once, or (arrow keys opening Sessions, T-87) not again.
  const selectedByClick = await selectCalls();
  await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & {
      __paneTestElectronMock: {
        setOrchestrationListDelay: (delayMs: number) => void;
        emitOrchestrationChanged: (kind?: string) => void;
      };
    };
    mockWindow.__paneTestElectronMock.setOrchestrationListDelay(50);
    for (let index = 0; index < 10; index += 1) {
      mockWindow.__paneTestElectronMock.emitOrchestrationChanged('updated');
    }
  });
  await page.waitForTimeout(150);
  // A list refresh must not swap the open Session back to its opening skeleton.
  await expect(page.getByRole('status', { name: /^Opening / })).toHaveCount(0);
  await expect(page.getByTestId('session-workspace-skeleton')).toHaveCount(0);
  // The refreshes select nothing.
  expect(await selectCalls()).toBe(selectedByClick);

  await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & {
      __paneTestElectronMock: {
        setOrchestrationListDelay: (delayMs: number) => void;
        emitOrchestrationChanged: (kind?: string) => void;
      };
    };
    mockWindow.__paneTestElectronMock.setOrchestrationListDelay(300);
    mockWindow.__paneTestElectronMock.emitOrchestrationChanged('updated');
  });
  await page.getByRole('button', { name: 'Open Session Beta', exact: true }).click();
  // Switching Session no longer reloads the whole list — each tile fetches its
  // own Session — so the sidebar spinner only appears for a refresh already in
  // flight. What matters here is unchanged: the delayed refresh lands without
  // moving the sidebar or stealing the newer selection.
  const loadingStatus = page.getByRole('status', { name: 'Loading Sessions', exact: true });
  expect(await layoutBox(sessionsHeader)).toEqual(beforeHeaderBox);
  expect(await layoutBox(firstSessionRow)).toEqual(beforeFirstRowBox);
  await expect(page.getByRole('heading', { level: 1, name: 'Beta', exact: true })).toBeAttached();
  await page.waitForTimeout(400);
  await expect(loadingStatus).toHaveCount(0);
  expect(await layoutBox(sessionsHeader)).toEqual(beforeHeaderBox);
  expect(await layoutBox(firstSessionRow)).toEqual(beforeFirstRowBox);
  await expect(page.getByRole('heading', { level: 1, name: 'Beta', exact: true })).toBeAttached();
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toHaveCount(0);
  // Beta's click is the one selection since.
  await expect.poll(selectCalls).toBe(selectedByClick + 1);
});

test('Session view follows an external agent switch without selecting again or reloading on event bursts', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('alpha', 'Alpha', 'Alpha goal.', 'Alpha context.', '2026-09-16T12:00:00.000Z'),
    sessionFixture('beta', 'Beta', 'Beta goal.', 'Beta context.', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);

  const alphaRow = page.getByTestId('orchestration-session-alpha');
  await expect(alphaRow).toBeVisible({ timeout: 10_000 });
  await alphaRow.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toBeAttached({ timeout: 10_000 });
  await expect(page.getByTestId('pane-chat-agent-badge')).toHaveCount(0);
  const initialViewRequests = await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & {
      __paneTestElectronMock: { getOrchestrationViewRequests: () => Array<{ sessionId: string; agent: string; panelId: string }> };
    };
    return mockWindow.__paneTestElectronMock.getOrchestrationViewRequests();
  });
  const initialSelectCalls = await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationSelectCalls: () => number } };
    return mockWindow.__paneTestElectronMock.getOrchestrationSelectCalls();
  });

  await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & {
      __paneTestElectronMock: {
        setExternalOrchestrationAgent: (agent: 'claude' | 'codex' | 'cursor', sessionId?: string) => void;
      };
    };
    mockWindow.__paneTestElectronMock.setExternalOrchestrationAgent('codex', 'alpha');
  });
  await expect(page.getByTestId('pane-chat-agent-badge')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & {
      __paneTestElectronMock: { getOrchestrationViewRequests: () => Array<{ sessionId: string; agent: string; panelId: string }> };
    };
    return mockWindow.__paneTestElectronMock.getOrchestrationViewRequests().length;
  })).toBe(initialViewRequests.length + 1);
  const switchedViewRequests = await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & {
      __paneTestElectronMock: { getOrchestrationViewRequests: () => Array<{ sessionId: string; agent: string; panelId: string }> };
    };
    return mockWindow.__paneTestElectronMock.getOrchestrationViewRequests();
  });
  expect(switchedViewRequests.at(-1)).toEqual({
    sessionId: 'alpha',
    agent: 'codex',
    panelId: '__orchestration_panel_alpha_codex',
  });
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationSelectCalls: () => number } };
    return mockWindow.__paneTestElectronMock.getOrchestrationSelectCalls();
  })).toBe(initialSelectCalls);

  await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & {
      __paneTestElectronMock: { emitOrchestrationChanged: (kind?: string) => void };
    };
    for (let index = 0; index < 10; index += 1) {
      mockWindow.__paneTestElectronMock.emitOrchestrationChanged('updated');
    }
  });
  await page.waitForTimeout(150);
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & {
      __paneTestElectronMock: { getOrchestrationViewRequests: () => Array<{ sessionId: string; agent: string; panelId: string }> };
    };
    return mockWindow.__paneTestElectronMock.getOrchestrationViewRequests().length;
  })).toBe(initialViewRequests.length + 1);
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationSelectCalls: () => number } };
    return mockWindow.__paneTestElectronMock.getOrchestrationSelectCalls();
  })).toBe(initialSelectCalls);
});

test('Sessions group live managed Panes while preserving the focused Pane rows', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture(
      'evolution',
      'Pane evolution',
      'Track the Pane sidebar evolution.',
      'Evolution context.',
      '2026-09-16T12:00:00.000Z',
      [
        { paneId: 'pane-evolution-worker', panelIds: [], attachedAt: '2026-09-16T12:00:00.000Z' },
        { paneId: 'missing-pane', panelIds: [], attachedAt: '2026-09-16T12:00:00.000Z' },
      ],
    ),
    sessionFixture(
      'doozy',
      'Doozy fixes',
      'Track Doozy fixes.',
      'Doozy context.',
      '2026-09-16T12:01:00.000Z',
      [{ paneId: 'pane-doozy-worker', panelIds: [], attachedAt: '2026-09-16T12:01:00.000Z' }],
    ),
  ], [
    paneFixture('pane-evolution-worker', 'Pane/pane chat to session'),
    paneFixture('pane-doozy-worker', 'Pane/managed pane sidebar'),
    paneFixture('pinned-pane', 'Pinned pane', true),
  ], {
    overviewPanes: {
      evolution: [{
        paneId: 'pane-evolution-worker',
        name: 'Pane/pane chat to session',
        branch: 'feature/sidebar',
        archived: false,
        missing: false,
        git: { state: 'dirty', hasUncommittedChanges: true, ahead: 2 },
        panels: [
          { panelId: 'unstarted-terminal', title: 'Unstarted terminal', state: 'unknown', initialized: false },
          { panelId: 'initialized-terminal', title: 'Initialized terminal', state: 'unknown', initialized: true },
          { panelId: 'working-terminal', title: 'Working terminal', state: 'working', initialized: true },
          { panelId: 'missing-terminal', title: 'Missing terminal', state: 'unknown', initialized: false, missing: true },
        ],
      }],
    },
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);

  await expect(page.getByTestId('sessions-section-header')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('usage-nav')).toHaveCount(0);
  const sessionsToggle = page.getByTestId('sessions-section-header').getByRole('button', { name: 'Sessions', exact: true });
  await expect(sessionsToggle).toHaveAttribute('aria-expanded', 'true');
  await sessionsToggle.click();
  await expect(sessionsToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('orchestration-session-evolution')).toBeHidden();
  await page.getByTestId('new-orchestration-session').click();
  const collapsedCreateDialog = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Create Session', exact: true }) });
  await expect(collapsedCreateDialog.getByRole('heading', { name: 'Create Session', exact: true })).toBeVisible();
  await collapsedCreateDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await sessionsToggle.click();
  await expect(sessionsToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('orchestration-session-evolution')).toContainText('Pane evolution');
  await expect(page.getByTestId('orchestration-session-evolution')).toContainText('1');
  await expect(page.getByTestId('orchestration-session-doozy')).toContainText('Doozy fixes');
  // Sessions start collapsed until you open them.
  await expect(page.getByRole('button', { name: 'Expand Pane evolution Panes' })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Expand Doozy fixes Panes' })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('sidebar').getByRole('button', { name: 'Pane/pane chat to session', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Pane/managed pane sidebar', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('sidebar').getByRole('group', { name: 'Pinned', exact: true }).getByText('Pinned pane', { exact: true })).toBeVisible();

  const evolutionRow = page.getByTestId('orchestration-session-evolution');
  const childrenToggle = page.getByRole('button', { name: 'Collapse Pane evolution Panes' });
  // Opening a Session's view does not expand it; only its chevron does.
  await evolutionRow.click();
  await expect(page.getByRole('button', { name: 'Expand Pane evolution Panes' })).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: 'Expand Pane evolution Panes' }).press('Enter');
  await expect(childrenToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('sidebar').getByRole('button', { name: 'Pane/pane chat to session', exact: true })).toBeVisible();
  await expect(page.getByText('missing-pane', { exact: true })).toHaveCount(0);
  await evolutionRow.click();
  await expect(childrenToggle).toHaveAttribute('aria-expanded', 'true');
  await childrenToggle.click();
  await expect(page.getByRole('button', { name: 'Expand Pane evolution Panes' })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('sidebar').getByRole('button', { name: 'Pane/pane chat to session', exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'Expand Pane evolution Panes' }).click();
  await expect(childrenToggle).toHaveAttribute('aria-expanded', 'true');

  // Expansion choices survive the sidebar switching to the compact rail and back.
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Expand Doozy fixes Panes' })).toHaveAttribute('aria-expanded', 'false');
  await expect(childrenToggle).toHaveAttribute('aria-expanded', 'true');
  await sessionsToggle.click();
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
  await expect(sessionsToggle).toHaveAttribute('aria-expanded', 'false');
  await sessionsToggle.click();

  await expect(page.getByRole('heading', { level: 1, name: 'Pane evolution', exact: true })).toBeAttached();
  const evolutionOverview = await showOverview(page);
  await openOverviewFold(page, 'Panes');
  await openOverviewFold(page, 'Goal and activity');
  await expect(evolutionOverview.getByText('Unstarted terminal', { exact: true })).toBeVisible();
  await expect(evolutionOverview.getByText('Initialized terminal', { exact: true })).toBeVisible();
  await expect(evolutionOverview.getByText('Working', { exact: true })).toBeVisible();
  await expect(evolutionOverview.getByText('Missing', { exact: true })).toBeVisible();
  await expect(evolutionOverview.getByText('Unknown', { exact: true })).toHaveCount(0);
  await expect(evolutionOverview.getByText('Not started', { exact: true })).toHaveCount(0);
  await expect(evolutionOverview.getByText('Status unavailable', { exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Changes', exact: true }).click();
  const sessionChanges = page.getByRole('complementary', { name: 'Session changes' });
  await expect(sessionChanges).toContainText('Pane/pane chat to session');
  await expect(sessionChanges).toContainText('Uncommitted changes');
  await expect(sessionChanges).toContainText('2 ahead');
  await page.getByRole('tab', { name: 'Overview', exact: true }).click();

  await page.evaluate(async () => {
    await window.electronAPI.orchestrationSessions.update(
      { sessionId: 'evolution' },
      { context: 'Updated evolution context.' },
    );
  });
  await expect(evolutionOverview.getByText('Updated Session context.', { exact: true })).toBeVisible();

  const doozyRow = page.getByTestId('orchestration-session-doozy');
  await doozyRow.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Doozy fixes', exact: true })).toBeAttached();
  await page.getByRole('button', { name: 'Expand Doozy fixes Panes' }).click();
  await page.getByRole('button', { name: 'Pane/managed pane sidebar', exact: true }).click();
  await doozyRow.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Doozy fixes', exact: true })).toBeAttached();

  await page.evaluate(async () => {
    await window.electronAPI.orchestrationSessions.associate(
      { sessionId: 'evolution' },
      { paneId: 'pinned-pane' },
    );
  });
  await expect(page.getByTestId('orchestration-session-evolution')).toContainText('2');
  await expect(page.locator('#orchestration-session-panes-sessions-evolution').getByRole('button', { name: 'Pinned pane', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Expand project Pane fixtures', exact: true }).click();
  const child = page.locator('#orchestration-session-panes-sessions-doozy').getByRole('button', { name: 'Pane/managed pane sidebar', exact: true });
  const repository = page.locator('#project-sessions-1').getByRole('button', { name: 'Pane/managed pane sidebar', exact: true });
  const selectedRow = (button: typeof child) => button.locator('xpath=ancestor::div[contains(@class,"group/session")][1]');
  await child.click();
  await expect(selectedRow(child)).toHaveClass(/bg-surface-selected/);
  await expect(selectedRow(repository)).not.toHaveClass(/bg-surface-selected/);
  await repository.click();
  await expect(selectedRow(repository)).toHaveClass(/bg-surface-selected/);
  await expect(selectedRow(child)).not.toHaveClass(/bg-surface-selected/);
  await doozyRow.click();
  await expect(selectedRow(repository)).not.toHaveClass(/bg-surface-selected/);
  await expect(selectedRow(child)).not.toHaveClass(/bg-surface-selected/);
});

test('Sessions stay collapsed until you open one, and this computer remembers it per host', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  // The window title bar renders on macOS without the overlay flag.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' });
  });
  const association = (paneId: string) => [{ paneId, panelIds: [], attachedAt: '2026-09-16T12:00:00.000Z' }];
  await installSessionsFixture(page, [
    sessionFixture('alpha', 'Alpha', 'Goal.', 'Context.', '2026-09-16T12:00:00.000Z', association('pane-alpha'), false, true),
    sessionFixture('beta', 'Beta', 'Goal.', 'Context.', '2026-09-16T12:01:00.000Z', association('pane-beta')),
    sessionFixture('charlie', 'Charlie', 'Goal.', 'Context.', '2026-09-16T12:02:00.000Z', association('pane-charlie')),
  ], [
    paneFixture('pane-alpha', 'Alpha worker'),
    paneFixture('pane-beta', 'Beta worker'),
    paneFixture('pane-charlie', 'Charlie worker'),
    paneFixture('pane-charlie-new', 'Charlie new worker'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const pinnedAlpha = page.locator('#orchestration-session-panes-pinned-alpha');
  const pinnedToggle = page.locator('[aria-controls="orchestration-session-panes-pinned-alpha"]');
  const listedToggle = (name: string) => page.locator(`[aria-controls="orchestration-session-panes-sessions-${name.toLowerCase()}"]`);

  // Collapsed, pinned or not, until opened.
  await expect(listedToggle('Beta')).toHaveAttribute('aria-expanded', 'false', { timeout: 10_000 });
  await expect(pinnedToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: /^(Alpha|Beta|Charlie) worker$/ })).toHaveCount(0);

  // A pinned Session opens and collapses in place.
  await pinnedToggle.click();
  await expect(pinnedAlpha.getByText('Alpha worker')).toBeVisible();
  await pinnedToggle.click();
  await expect(pinnedToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Alpha worker', exact: true })).toHaveCount(0);

  // Open Alpha by mouse and Beta by keyboard; a reload keeps both, and Charlie stays collapsed.
  await pinnedToggle.click();
  await listedToggle('Beta').press('Enter');
  await expect(listedToggle('Beta')).toHaveAttribute('aria-expanded', 'true');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await dismissStartupDialogs(page);
  await expect(pinnedToggle).toHaveAttribute('aria-expanded', 'true', { timeout: 10_000 });
  await expect(listedToggle('Beta')).toHaveAttribute('aria-expanded', 'true');
  await expect(listedToggle('Charlie')).toHaveAttribute('aria-expanded', 'false');

  // An agent adding a Pane, runpane focusing it, and a resync leave Charlie collapsed.
  await page.evaluate(async () => {
    await window.electronAPI.orchestrationSessions.associate({ sessionId: 'charlie' }, { paneId: 'pane-charlie-new' });
    // SAFETY: installSessionsFixture and installElectronApiMock add these controls before the app loads.
    const mock = (window as typeof window & { __paneTestElectronMock: {
      emitPaneFocusRequested: (paneId: string) => void;
      emitRemoteDaemonResyncRequested: (event: { hostChanged: boolean }) => void;
    } }).__paneTestElectronMock;
    mock.emitPaneFocusRequested('pane-charlie-new');
    mock.emitRemoteDaemonResyncRequested({ hostChanged: false });
  });
  await expect(page.getByTestId('orchestration-session-charlie')).toContainText('2');
  await expect(page.getByTestId('window-title-bar-label')).toContainText('Charlie new worker');
  await expect(listedToggle('Charlie')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#orchestration-session-panes-sessions-charlie')).toBeHidden();

  // Another host starts collapsed and keeps its own choice; coming back restores this computer's.
  const switchHost = (profileId: string | null) => page.evaluate((id) => {
    // SAFETY: installElectronApiMock adds these controls before the app loads.
    const mock = (window as typeof window & { __paneTestElectronMock: {
      setActiveRemoteProfileId: (profileId: string | null) => void;
      emitRemoteDaemonResyncRequested: (event: { hostChanged: boolean }) => void;
    } }).__paneTestElectronMock;
    mock.setActiveRemoteProfileId(id);
    mock.emitRemoteDaemonResyncRequested({ hostChanged: true });
  }, profileId);
  await switchHost('host-b');
  await expect(pinnedToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(listedToggle('Beta')).toHaveAttribute('aria-expanded', 'false');
  await listedToggle('Charlie').click();
  await expect(listedToggle('Charlie')).toHaveAttribute('aria-expanded', 'true');
  await switchHost(null);
  await expect(pinnedToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(listedToggle('Beta')).toHaveAttribute('aria-expanded', 'true');
  await expect(listedToggle('Charlie')).toHaveAttribute('aria-expanded', 'false');
});

test('a banner explains the folder-trust prompt only while the Session agent shows it', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [sessionFixture('alpha', 'Alpha', '', '', '2026-09-16T12:00:00.000Z')]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-alpha').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toBeAttached({ timeout: 10_000 });
  const emit = (state: string, reason: string) => page.evaluate(({ state, reason }) => {
    // SAFETY: installElectronApiMock adds these controls before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { emitPanelAgentStatus: (panelId: string, sessionId: string, state: string, reason: string) => void } };
    mockWindow.__paneTestElectronMock.emitPanelAgentStatus('__orchestration_panel_alpha_claude', '__orchestration_session_alphaterminal__', state, reason);
  }, { state, reason });
  const banner = page.getByRole('status').filter({ hasText: 'asking whether to trust this folder' });

  await emit('blocked', 'live_selection_menu');
  await expect(banner).toHaveCount(0);
  await emit('blocked', 'workspace_trust_prompt');
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute('title', /Pane's own folder for this Session's notes/);
  await emit('idle', 'live_prompt_box');
  await expect(banner).toHaveCount(0);
});

test('Sessions can be pinned, persist across reload, and unpin back to the normal list', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('alpha', 'Alpha', 'Alpha goal.', 'Alpha context.', '2026-09-16T12:00:00.000Z'),
    sessionFixture('beta', 'Beta', 'Beta goal.', 'Beta context.', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);

  const alphaRow = page.getByTestId('orchestration-session-alpha');
  await expect(alphaRow).toBeVisible({ timeout: 10_000 });
  // A Session without Panes has nothing to expand.
  await expect(page.getByRole('button', { name: /Alpha children/ })).toHaveCount(0);
  await expect(page.locator('#orchestration-session-panes-sessions-alpha')).toHaveCount(0);
  await alphaRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Pin Session', exact: true }).click();

  const pinnedRow = page.getByTestId('orchestration-pinned-session-alpha');
  await expect(pinnedRow).toBeVisible();
  const sectionOrder = await page.locator('[data-testid="orchestration-pinned-section-header"], [data-testid="sessions-section-header"]').evaluateAll(nodes => (
    nodes.map(node => node.getAttribute('data-testid'))
  ));
  expect(sectionOrder).toEqual(['orchestration-pinned-section-header', 'sessions-section-header']);
  // Listed once, as in All machines.
  await expect(alphaRow).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationRecord: (sessionId: string) => UiSessionFixture | null } };
    return mockWindow.__paneTestElectronMock.getOrchestrationRecord('alpha')?.isPinned;
  })).toBe(true);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(pinnedRow).toBeVisible({ timeout: 10_000 });
  await pinnedRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Unpin Session', exact: true }).click();
  await expect(pinnedRow).toHaveCount(0);
  await expect(alphaRow).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationRecord: (sessionId: string) => UiSessionFixture | null } };
    return mockWindow.__paneTestElectronMock.getOrchestrationRecord('alpha')?.isPinned;
  })).toBe(false);
});

test('Start pinned creates the Session pinned and is remembered for the next Session', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await installSessionsFixture(page, []);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const dialog = page.getByRole('dialog', { name: 'Create Session', exact: true });
  const startPinned = dialog.getByRole('switch', { name: 'Start pinned', exact: true });

  await page.getByTestId('new-orchestration-session').click();
  await expect(startPinned).not.toBeChecked();
  await startPinned.click();
  await dialog.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(page.getByTestId('orchestration-pinned-session-created-session-1')).toBeVisible();

  await page.getByTestId('new-orchestration-session').click();
  await expect(startPinned).toBeChecked();
  await startPinned.click();
  await dialog.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(page.getByTestId('orchestration-session-created-session-2')).toBeVisible();
  await expect(page.getByTestId('orchestration-pinned-session-created-session-2')).toHaveCount(0);
});

test('Start pinned starts on when the saved config says so', async ({ page }) => {
  await installSessionsFixture(page, [], [], { initialConfig: { defaultSessionPinned: true } });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('new-orchestration-session').click();
  await expect(page.getByRole('dialog', { name: 'Create Session', exact: true }).getByRole('switch', { name: 'Start pinned', exact: true })).toBeChecked();
});

test('switching hosts replaces the Sessions and pinned Sessions in the sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('local-pinned', 'Local pinned', 'Goal.', 'Context.', '2026-09-16T12:00:00.000Z', [], false, true),
    sessionFixture('local', 'Local', 'Goal.', 'Context.', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await expect(page.getByTestId('orchestration-pinned-session-local-pinned')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('orchestration-session-local')).toBeVisible();
  // An archive Undo belongs to the host that archived the Session.
  await page.getByTestId('orchestration-session-local').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive Session', exact: true }).click();
  await page.getByRole('dialog', { name: 'Archive Local?' }).getByRole('button', { name: 'Archive', exact: true }).click();
  const undoToast = page.getByRole('status').filter({ hasText: 'Archived Local' });
  await expect(undoToast).toBeVisible();

  await page.evaluate((remoteSessions) => {
    // SAFETY: installSessionsFixture and installElectronApiMock add these controls before the app loads.
    const mock = (window as typeof window & { __paneTestElectronMock: {
      replaceOrchestrationSessions: (sessions: UiSessionFixture[]) => void;
      emitRemoteDaemonResyncRequested: (event: { hostChanged: boolean }) => void;
    } }).__paneTestElectronMock;
    mock.replaceOrchestrationSessions(remoteSessions);
    mock.emitRemoteDaemonResyncRequested({ hostChanged: true });
  }, [
    sessionFixture('remote-pinned', 'Remote pinned', 'Goal.', 'Context.', '2026-09-16T12:00:00.000Z', [], false, true),
    sessionFixture('remote', 'Remote', 'Goal.', 'Context.', '2026-09-16T12:01:00.000Z'),
  ]);

  // Gone with the host, well before the toast's own timer would close it.
  await expect(undoToast).toHaveCount(0, { timeout: 2_000 });
  await expect(page.getByTestId('orchestration-pinned-session-remote-pinned')).toBeVisible();
  await expect(page.getByTestId('orchestration-session-remote')).toBeVisible();
  await expect(page.getByTestId('orchestration-pinned-session-local-pinned')).toHaveCount(0);
  await expect(page.getByTestId('orchestration-session-local')).toHaveCount(0);
});

test('an Undo still refreshing when the host changes does not reopen the Session on the new host', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('shared-id', 'Local', 'Goal.', 'Context.', '2026-09-16T12:00:00.000Z'),
    sessionFixture('local-other', 'Local other', 'Goal.', 'Context.', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const localRow = page.getByTestId('orchestration-session-shared-id');
  await expect(localRow).toBeVisible({ timeout: 10_000 });
  await localRow.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Local', exact: true })).toBeAttached({ timeout: 10_000 });
  await localRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive Session', exact: true }).click();
  await page.getByRole('dialog', { name: 'Archive Local?' }).getByRole('button', { name: 'Archive', exact: true }).click();
  const home = page.getByRole('heading', { name: 'Preferences', exact: true });
  await expect(home).toBeVisible();
  // Navigation memory is written after a short debounce; let Home land before the host changes,
  // or the Session opened a moment ago is still this desktop's remembered one.
  await expect.poll(() => page.evaluate(async () => (await window.electronAPI.uiState.getNavigationMemory(null)).data?.orchestrationSessionId ?? null)).toBeNull();

  type HostSwitchMock = {
    holdOrchestrationLists: () => void;
    releaseOrchestrationLists: () => void;
    getOrchestrationSelectedIds: () => string[];
    getOrchestrationRecord: (sessionId: string) => UiSessionFixture | null;
    replaceOrchestrationSessions: (sessions: UiSessionFixture[]) => void;
    emitRemoteDaemonResyncRequested: (event: { hostChanged: boolean }) => void;
  };
  // SAFETY: installSessionsFixture and installElectronApiMock add these controls before the app loads.
  const selectedIds = () => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: HostSwitchMock }).__paneTestElectronMock.getOrchestrationSelectedIds());
  const selectionsBeforeUndo = (await selectedIds()).length;
  await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    (window as typeof window & { __paneTestElectronMock: HostSwitchMock }).__paneTestElectronMock.holdOrchestrationLists();
  });
  await page.getByRole('status').filter({ hasText: 'Archived Local' }).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    return (window as typeof window & { __paneTestElectronMock: HostSwitchMock }).__paneTestElectronMock.getOrchestrationRecord('shared-id')?.archived;
  })).toBe(false);

  // The new host has an active Session with the same id, so a stale reopen would land on it.
  await page.evaluate((remoteSessions) => {
    // SAFETY: installSessionsFixture and installElectronApiMock add these controls before the app loads.
    const mock = (window as typeof window & { __paneTestElectronMock: HostSwitchMock }).__paneTestElectronMock;
    mock.replaceOrchestrationSessions(remoteSessions);
    mock.emitRemoteDaemonResyncRequested({ hostChanged: true });
    mock.releaseOrchestrationLists();
  }, [
    sessionFixture('remote', 'Remote', 'Goal.', 'Context.', '2026-09-16T12:00:00.000Z'),
    sessionFixture('shared-id', 'Remote twin', 'Goal.', 'Context.', '2026-09-16T12:01:00.000Z'),
  ]);

  await expect(page.getByTestId('orchestration-session-remote')).toBeVisible();
  await expect(page.getByTestId('orchestration-session-shared-id')).toBeVisible();
  await page.waitForTimeout(500);
  // The app may auto-select another Session; it must never select the restored id on the new host.
  expect((await selectedIds()).slice(selectionsBeforeUndo)).not.toContain('shared-id');
  await expect(home).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Remote twin', exact: true })).toHaveCount(0);
});

test('Undo restores an archived Session without pulling the person off where they went next', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('alpha', 'Alpha', 'Alpha goal.', 'Alpha context.', '2026-09-16T12:00:00.000Z'),
    sessionFixture('beta', 'Beta', 'Beta goal.', 'Beta context.', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);

  const alphaRow = page.getByTestId('orchestration-session-alpha');
  await expect(alphaRow).toBeVisible({ timeout: 10_000 });
  await alphaRow.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toBeAttached({ timeout: 10_000 });
  await alphaRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive Session', exact: true }).click();
  await page.getByRole('dialog', { name: 'Archive Alpha?' }).getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Preferences', exact: true })).toBeVisible();

  await page.getByTestId('orchestration-session-beta').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Beta', exact: true })).toBeAttached();
  await page.getByRole('status').filter({ hasText: 'Archived Alpha' }).getByRole('button', { name: 'Undo', exact: true }).click();

  await expect(page.getByTestId('orchestration-session-alpha')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole('heading', { level: 1, name: 'Beta', exact: true })).toBeAttached();
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toHaveCount(0);
});

test('Session rows archive and restore without losing selection or associated Panes', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture(
      'alpha',
      'Alpha',
      'Alpha goal.',
      'Alpha context.',
      '2026-09-16T12:00:00.000Z',
      [{ paneId: 'pane-alpha', panelIds: [], attachedAt: '2026-09-16T12:00:00.000Z' }],
    ),
    sessionFixture('beta', 'Beta', 'Beta goal.', 'Beta context.', '2026-09-16T12:01:00.000Z'),
  ], [paneFixture('pane-alpha', 'Associated Alpha Pane')]);
  await gotoApp(page);
  await dismissStartupDialogs(page);

  const alphaRow = page.getByTestId('orchestration-session-alpha');
  await expect(alphaRow).toBeVisible({ timeout: 10_000 });
  await alphaRow.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toBeAttached({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Expand Alpha Panes' }).click();
  await expect(page.getByRole('button', { name: 'Associated Alpha Pane', exact: true })).toBeVisible();

  // Archive asks first: Escape keeps the Session, and Enter archives both from the focused button.
  const confirmArchive = page.getByRole('dialog', { name: 'Archive Alpha?' });
  await alphaRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive Session', exact: true }).click();
  await expect(confirmArchive).toContainText('This Session has 1 Pane inside it: pane-alpha. Archive the Pane too, or keep it under its project? You can undo right after.');
  await expect(confirmArchive.getByRole('button', { name: /^(Cancel|Session only|Archive)/ })).toHaveText(['Cancel', 'Session only', 'Archive both']);
  await page.keyboard.press('Escape');
  await expect(confirmArchive).toBeHidden();
  await expect(alphaRow).toBeVisible();

  await alphaRow.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Archive Session', exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Archive Session', exact: true }).click();
  await expect(confirmArchive.getByRole('button', { name: 'Archive both', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(alphaRow).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Archived Alpha' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Preferences', exact: true })).toBeVisible();
  // Home holds even after the app auto-selects another active Session (Beta) for the chat view.
  await page.waitForTimeout(1_000);
  await expect(page.getByRole('heading', { name: 'Preferences', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Beta', exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationSelectedSessionId: () => string | undefined } };
    return mockWindow.__paneTestElectronMock.getOrchestrationSelectedSessionId();
  })).toBe('beta');

  // Archived Sessions live in the archive icon's popover at the bottom of the sidebar.
  await page.getByTestId('sidebar-archive-button').click();
  const archivedAlpha = page.getByTestId('archived-orchestration-session-alpha');
  await expect(archivedAlpha).toBeVisible();
  const archivedList = page.getByTestId('archived-orchestration-sessions').locator('..');
  await expect(archivedList.getByText('Panes', { exact: true })).toBeVisible();
  await expect(page.getByText('No archived Panes', { exact: true })).toBeVisible();
  await archivedAlpha.getByRole('button', { name: 'Restore Session Alpha', exact: true }).click();
  await expect(archivedAlpha).toHaveCount(0);
  await expect(page.getByText('No archived Sessions', { exact: true })).toBeVisible();
  await expect(page.getByTestId('orchestration-session-alpha')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Associated Alpha Pane', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationSelectedSessionId: () => string | undefined; getOrchestrationRecord: (sessionId: string) => UiSessionFixture | null } };
    return {
      selected: mockWindow.__paneTestElectronMock.getOrchestrationSelectedSessionId(),
      record: mockWindow.__paneTestElectronMock.getOrchestrationRecord('alpha'),
    };
  })).toMatchObject({
    selected: 'beta',
    record: { archived: false, associations: [{ paneId: 'pane-alpha' }] },
  });
});

test('archiving a Session asks first when one of its Panes has work in progress, and Undo restores the Panes it archived', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const attachedAt = '2026-09-16T12:00:00.000Z';
  await installSessionsFixture(page, [
    sessionFixture('alpha', 'Alpha', 'Alpha goal.', 'Alpha context.', attachedAt, [
      { paneId: 'pane-safe', panelIds: [], attachedAt },
      { paneId: 'pane-busy', panelIds: [], attachedAt },
    ]),
    sessionFixture('beta', 'Beta', 'Beta goal.', 'Beta context.', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  type ArchiveMock = {
    blockPaneArchive: (paneId: string, code: string) => void;
    makePaneBusyAtArchive: (paneId: string) => void;
    getOrchestrationArchiveSelections: () => Array<{ archivePaneIds: string[]; forcePaneIds: string[] }>;
    getSessionRestoreCalls: () => string[];
  };
  // SAFETY: installSessionsFixture adds this control before the app loads.
  await page.evaluate(() => (window as typeof window & { __paneTestElectronMock: ArchiveMock }).__paneTestElectronMock.blockPaneArchive('pane-busy', 'agent-busy'));
  // SAFETY: installSessionsFixture adds these controls before the app loads.
  const archiveSelections = () => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: ArchiveMock }).__paneTestElectronMock.getOrchestrationArchiveSelections());
  const alphaRow = page.getByTestId('orchestration-session-alpha');
  await expect(alphaRow).toBeVisible({ timeout: 10_000 });
  const archiveAlpha = async () => {
    await alphaRow.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Archive Session', exact: true }).click();
  };
  const dialog = page.getByRole('dialog', { name: 'Archive Alpha?' });

  await archiveAlpha();
  await expect(dialog).toContainText('This Session has 2 Panes inside it. Archive them too, or only the Session? This one has work in progress:');
  await expect(dialog).toContainText('pane-busy · An agent is working or waiting for an answer');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(alphaRow).toBeVisible();
  expect(await archiveSelections()).toEqual([]);

  // Session only archives no Pane, and Undo brings back just the Session.
  await archiveAlpha();
  await dialog.getByRole('button', { name: 'Session only', exact: true }).click();
  await expect(alphaRow).toHaveCount(0);
  expect(await archiveSelections()).toEqual([{ archivePaneIds: [], forcePaneIds: [] }]);
  await page.getByRole('status').filter({ hasText: /^Archived Alpha(?! and)/ }).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(alphaRow).toBeVisible();

  // Keep sends only the Pane the person approved, so the host can never archive the kept one.
  await archiveAlpha();
  await dialog.getByRole('button', { name: 'Keep it open', exact: true }).click();
  await expect(alphaRow).toHaveCount(0);
  expect((await archiveSelections()).at(-1)).toEqual({ archivePaneIds: ['pane-safe'], forcePaneIds: [] });
  await page.getByRole('status').filter({ hasText: 'Archived Alpha and its Pane' }).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(alphaRow).toBeVisible();
  // SAFETY: installElectronApiMock adds this control before the app loads.
  await expect.poll(() => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: ArchiveMock }).__paneTestElectronMock.getSessionRestoreCalls())).toEqual(['pane-safe']);

  // The toast and Undo follow what the host archived: pane-safe turned busy after the preview and stayed open.
  // SAFETY: installSessionsFixture adds this control before the app loads.
  await page.evaluate(() => (window as typeof window & { __paneTestElectronMock: ArchiveMock }).__paneTestElectronMock.makePaneBusyAtArchive('pane-safe'));
  await archiveAlpha();
  await dialog.getByRole('button', { name: 'Archive all', exact: true }).click();
  expect((await archiveSelections()).at(-1)).toEqual({ archivePaneIds: ['pane-safe'], forcePaneIds: ['pane-busy'] });
  await page.getByRole('status').filter({ hasText: 'Archived Alpha and its Pane · kept pane-safe open' }).getByRole('button', { name: 'Undo', exact: true }).click();
  // SAFETY: installElectronApiMock adds this control before the app loads.
  await expect.poll(() => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: ArchiveMock }).__paneTestElectronMock.getSessionRestoreCalls())).toEqual(['pane-safe', 'pane-busy']);
});

test('the Session actions menu works by keyboard, and its archive Undo survives collapsing the sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('alpha', 'Alpha', 'Alpha goal.', 'Alpha context.', '2026-09-16T12:00:00.000Z'),
    sessionFixture('beta', 'Beta', 'Beta goal.', 'Beta context.', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await expect(page.getByTestId('orchestration-session-alpha')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('orchestration-session-alpha').click();
  const alphaChat = page.getByRole('heading', { level: 1, name: 'Alpha', exact: true });
  await expect(alphaChat).toBeAttached({ timeout: 10_000 });
  // Opening the Session ends with its terminal taking focus once the activation refresh lands;
  // wait for that so it cannot pull focus out of the menu below.
  await expect(page.locator('.xterm-helper-textarea:focus')).toHaveCount(1);

  const actions = page.getByRole('button', { name: 'Actions for Alpha', exact: true });
  await actions.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Pin Session', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('menuitem', { name: 'Archive Session', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Pin Session', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(actions).toBeFocused();
  // Tab leaves the menu closed behind it.
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Pin Session', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await actions.focus();

  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  // The confirm dialog opens on its Archive button, so one more Enter archives.
  await expect(page.getByRole('dialog', { name: 'Archive Alpha?' }).getByRole('button', { name: 'Archive', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('orchestration-session-alpha')).toHaveCount(0);
  // Archiving the open Session lands on Home.
  await expect(page.getByRole('heading', { name: 'Preferences', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  const toast = page.getByRole('status').filter({ hasText: 'Archived Alpha' });
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(toast).toHaveCount(0);
  await expect(page.getByTestId('compact-orchestration-session-alpha')).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationRecord: (sessionId: string) => UiSessionFixture | null } };
    return mockWindow.__paneTestElectronMock.getOrchestrationRecord('alpha')?.archived;
  })).toBe(false);
  // Undo reopens the Session that was open when it was archived.
  await expect(alphaChat).toBeAttached();
  await expect(page.getByRole('heading', { name: 'Preferences', exact: true })).toHaveCount(0);
});

test('a Pane opened from a Session names it in the title bar as a way back, and names the Pane\'s project', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  // The window title bar renders on macOS without the overlay flag.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' });
  });
  await installSessionsFixture(page, [
    sessionFixture(
      'launch',
      'Checkout launch',
      '',
      '',
      '2026-09-16T12:00:00.000Z',
      [{ paneId: 'pane-checkout', panelIds: [], attachedAt: '2026-09-16T12:00:00.000Z' }],
    ),
  ], [paneFixture('pane-checkout', 'checkout-redesign')]);
  await gotoApp(page);
  await dismissStartupDialogs(page);

  await page.getByRole('button', { name: 'Expand Checkout launch Panes' }).click();
  const paneRow = page.getByRole('button', { name: 'checkout-redesign', exact: true });
  // The row's button is an empty overlay; its name and project render beside it.
  await expect(page.locator('[data-pane-part="sidebar-pane"]').filter({ has: paneRow })).toContainText('Pane fixtures');
  await paneRow.click();
  const label = page.getByTestId('window-title-bar-label');
  await expect(label).toHaveText('Checkout launch›checkout-redesignPane fixtures');
  await expect(label).toHaveAttribute('title', 'Checkout launch › checkout-redesign (Pane fixtures)');
  await expect(label.getByTestId('window-title-bar-project')).toHaveCSS('font-size', '11px');
  const back = label.getByRole('button', { name: 'Back to Session Checkout launch', exact: true });
  await expect(back).toHaveCSS('-webkit-app-region', 'no-drag');

  await back.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Checkout launch', exact: true })).toBeAttached({ timeout: 10_000 });
  await expect(label).toHaveText('Session·Checkout launch');
});

test('a Pane row menu adds the Pane to a Session and removes it again', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('beta', 'Beta', 'Beta goal.', 'Beta context.', '2026-09-16T12:01:00.000Z'),
  ], [paneFixture('pane-loose', 'Loose Pane')]);
  await gotoApp(page);
  await dismissStartupDialogs(page);

  const betaRow = page.getByTestId('orchestration-session-beta');
  await expect(betaRow).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Expand project Pane fixtures', exact: true }).click();
  const paneRows = page.getByTestId('sidebar').getByRole('button', { name: 'Loose Pane', exact: true });
  // A lost transport reports the failure instead of failing silently.
  await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { rejectNextOrchestrationMembership: (message: string) => void } };
    mockWindow.__paneTestElectronMock.rejectNextOrchestrationMembership('Review transport disconnected');
  });
  await paneRows.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add to Session', exact: true }).click();
  await page.getByRole('menu', { name: 'Add Loose Pane to a Session' }).getByRole('menuitem', { name: 'Beta', exact: true }).click();
  const failure = page.getByRole('dialog').filter({ hasText: 'Session update failed' });
  await expect(failure).toContainText('Review transport disconnected');
  await failure.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(paneRows).toHaveCount(1);

  await paneRows.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add to Session', exact: true }).click();
  await page.getByRole('menu', { name: 'Add Loose Pane to a Session' }).getByRole('menuitem', { name: 'Beta', exact: true }).click();
  // The Session's first Pane gives it a chevron but leaves it collapsed.
  await expect(page.getByRole('button', { name: 'Expand Beta Panes' })).toHaveAttribute('aria-expanded', 'false');
  await expect(paneRows).toHaveCount(1);
  await page.getByRole('button', { name: 'Expand Beta Panes' }).click();
  await expect(paneRows).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationRecord: (sessionId: string) => UiSessionFixture | null } };
    return mockWindow.__paneTestElectronMock.getOrchestrationRecord('beta')?.associations.map(association => association.paneId);
  })).toEqual(['pane-loose']);

  await paneRows.first().click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Add to Session', exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Remove from Beta', exact: true }).click();
  await expect(paneRows).toHaveCount(1);
});

test('the Add to Session picker fits the window when opened near its bottom', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  const names = Array.from({ length: 20 }, (_, index) => `Session ${String(index + 1).padStart(2, '0')}`);
  await installSessionsFixture(
    page,
    names.map((name, index) => sessionFixture(`s${index}`, name, 'Goal.', 'Context.', `2026-09-16T12:${String(index).padStart(2, '0')}:00.000Z`)),
    [paneFixture('pane-loose', 'Loose Pane')],
  );
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await expect(page.getByTestId('orchestration-session-s0')).toBeVisible({ timeout: 10_000 });

  await page.getByRole('button', { name: 'Expand project Pane fixtures', exact: true }).click();
  // Right-click near the bottom of the window, where the short actions menu flips up.
  const pane = page.getByTestId('sidebar').getByRole('button', { name: 'Loose Pane', exact: true });
  await pane.evaluate(element => element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 740 })));
  await page.getByRole('menuitem', { name: 'Add to Session', exact: true }).click();

  const last = page.getByRole('menu', { name: 'Add Loose Pane to a Session' }).getByRole('menuitem', { name: 'Session 20', exact: true });
  const box = await last.boundingBox();
  if (!box) throw new Error('The last Session in the picker has no box');
  expect(box.y + box.height).toBeLessThanOrEqual(800);
  await last.click();
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationRecord: (sessionId: string) => UiSessionFixture | null } };
    return mockWindow.__paneTestElectronMock.getOrchestrationRecord('s19')?.associations.map(association => association.paneId);
  })).toEqual(['pane-loose']);
});

test('Archiving a Session during a delayed chat load cannot reinstall its view', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('alpha', 'Alpha', 'Alpha goal.', 'Alpha context.', '2026-09-16T12:00:00.000Z'),
    sessionFixture('beta', 'Beta', 'Beta goal.', 'Beta context.', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);

  const alphaRow = page.getByTestId('orchestration-session-alpha');
  await expect(alphaRow).toBeVisible({ timeout: 10_000 });
  await alphaRow.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toBeAttached({ timeout: 10_000 });
  const initialViewRequestCount = await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationViewRequests: () => Array<unknown> } };
    return mockWindow.__paneTestElectronMock.getOrchestrationViewRequests().length;
  });

  await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & {
      __paneTestElectronMock: {
        setOrchestrationGetDelay: (delayMs: number) => void;
        setExternalOrchestrationAgent: (agent: 'claude' | 'codex' | 'cursor', sessionId?: string) => void;
      };
    };
    mockWindow.__paneTestElectronMock.setOrchestrationGetDelay(250);
    mockWindow.__paneTestElectronMock.setExternalOrchestrationAgent('codex', 'alpha');
  });
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationViewRequests: () => Array<unknown> } };
    return mockWindow.__paneTestElectronMock.getOrchestrationViewRequests().length;
  })).toBe(initialViewRequestCount + 1);

  await page.evaluate(async () => {
    await window.electronAPI.orchestrationSessions.update(
      { sessionId: 'alpha' },
      { archived: true },
    );
  });
  await expect(page.getByRole('heading', { level: 1, name: 'Beta', exact: true })).toBeAttached({ timeout: 10_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationSelectedSessionId: () => string | undefined } };
    return mockWindow.__paneTestElectronMock.getOrchestrationSelectedSessionId();
  })).toBe('beta');
});

test('Session overview refreshes for associated Pane activity without reacting to unrelated events', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture(
      'tracked-session',
      'Tracked Session',
      'Track the associated Pane.',
      'Tracked context.',
      '2026-09-16T12:00:00.000Z',
      [{ paneId: 'tracked-pane', panelIds: ['tracked-panel'], attachedAt: '2026-09-16T12:00:00.000Z' }],
    ),
  ], [], {
    overviewPanes: {
      'tracked-session': [{
        paneId: 'tracked-pane',
        name: 'Tracked Pane',
        branch: 'feature/tracked',
        archived: false,
        missing: false,
        panels: [{ panelId: 'tracked-panel', title: 'Tracked terminal', state: 'idle', initialized: true }],
      }],
    },
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);

  const trackedSessionRow = page.getByTestId('orchestration-session-tracked-session');
  await expect(trackedSessionRow).toBeVisible({ timeout: 10_000 });
  await trackedSessionRow.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Tracked Session', exact: true })).toBeAttached({ timeout: 10_000 });
  const overview = await showOverview(page);
  await openOverviewFold(page, 'Panes');
  const panes = overview.locator('details').filter({ has: page.locator('summary', { hasText: 'Panes' }) });
  await expect(panes.getByText('Tracked Pane', { exact: true })).toBeVisible();
  await expect(overview.getByText('feature/tracked', { exact: true })).toBeVisible();
  await expect(overview.getByText('Tracked terminal', { exact: true })).toBeVisible();
  const initialOverviewCalls = await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationOverviewCalls: () => number } };
    return mockWindow.__paneTestElectronMock.getOrchestrationOverviewCalls();
  });

  await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & {
      __paneTestElectronMock: {
        setOrchestrationOverviewPanes: (sessionId: string, panes: UiPaneOverviewFixture[]) => void;
        emitSessionUpdated: (session: { id: string }) => void;
        emitSessionDeleted: (sessionId: string) => void;
        emitPanelCreated: (panel: { id: string; sessionId: string; title: string }) => void;
        emitPanelUpdated: (panel: { id: string; sessionId: string; title: string }) => void;
        emitPanelDeleted: (panelId: string, sessionId: string) => void;
        emitGitStatusUpdated: (sessionId: string, gitStatus: { state: string }) => void;
        emitGitStatusUpdatedBatch: (updates: Array<{ sessionId: string; status: { state: string } }>) => void;
      };
    };
    mockWindow.__paneTestElectronMock.setOrchestrationOverviewPanes('tracked-session', [{
      paneId: 'tracked-pane',
      name: 'Renamed Tracked Pane',
      branch: 'feature/renamed',
      archived: true,
      missing: false,
      panels: [{ panelId: 'tracked-panel', title: 'Renamed terminal', state: 'working', initialized: true }],
      git: { state: 'modified', hasUncommittedChanges: true },
    }]);
    mockWindow.__paneTestElectronMock.emitSessionUpdated({ id: 'tracked-pane' });
    mockWindow.__paneTestElectronMock.emitSessionDeleted('tracked-pane');
    mockWindow.__paneTestElectronMock.emitPanelCreated({ id: 'tracked-panel', sessionId: 'tracked-pane', title: 'Renamed terminal' });
    mockWindow.__paneTestElectronMock.emitPanelUpdated({ id: 'tracked-panel', sessionId: 'tracked-pane', title: 'Renamed terminal' });
    mockWindow.__paneTestElectronMock.emitPanelDeleted('tracked-panel', 'tracked-pane');
    mockWindow.__paneTestElectronMock.emitGitStatusUpdated('tracked-pane', { state: 'modified' });
    mockWindow.__paneTestElectronMock.emitGitStatusUpdatedBatch([
      { sessionId: 'unrelated-pane', status: { state: 'clean' } },
      { sessionId: 'tracked-pane', status: { state: 'modified' } },
    ]);
  });
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationOverviewCalls: () => number } };
    return mockWindow.__paneTestElectronMock.getOrchestrationOverviewCalls();
  })).toBe(initialOverviewCalls + 1);
  await expect(panes.getByText('Renamed Tracked Pane', { exact: true })).toBeVisible();
  await expect(overview.getByText('feature/renamed · archived', { exact: true })).toBeVisible();
  await expect(overview.getByText('Renamed terminal', { exact: true })).toBeVisible();
  await expect(overview.getByText('Uncommitted changes', { exact: true })).toBeVisible();

  const callsAfterAssociatedEvents = await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationOverviewCalls: () => number } };
    return mockWindow.__paneTestElectronMock.getOrchestrationOverviewCalls();
  });
  await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & {
      __paneTestElectronMock: {
        setOrchestrationOverviewPanes: (sessionId: string, panes: UiPaneOverviewFixture[]) => void;
        emitSessionUpdated: (session: { id: string }) => void;
        emitSessionDeleted: (sessionId: string) => void;
        emitPanelCreated: (panel: { id: string; sessionId: string; title: string }) => void;
        emitPanelUpdated: (panel: { id: string; sessionId: string; title: string }) => void;
        emitPanelDeleted: (panelId: string, sessionId: string) => void;
        emitGitStatusUpdated: (sessionId: string, gitStatus: { state: string }) => void;
        emitGitStatusUpdatedBatch: (updates: Array<{ sessionId: string; status: { state: string } }>) => void;
      };
    };
    mockWindow.__paneTestElectronMock.setOrchestrationOverviewPanes('tracked-session', [{
      paneId: 'tracked-pane',
      name: 'Should stay visible',
      branch: 'feature/unexpected',
      archived: false,
      missing: false,
      panels: [{ panelId: 'tracked-panel', title: 'Unexpected terminal', state: 'idle', initialized: true }],
    }]);
    mockWindow.__paneTestElectronMock.emitSessionUpdated({ id: 'unrelated-pane' });
    mockWindow.__paneTestElectronMock.emitSessionDeleted('unrelated-pane');
    mockWindow.__paneTestElectronMock.emitPanelCreated({ id: 'unrelated-panel', sessionId: 'unrelated-pane', title: 'Unrelated terminal' });
    mockWindow.__paneTestElectronMock.emitPanelUpdated({ id: 'unrelated-panel', sessionId: 'unrelated-pane', title: 'Unrelated terminal' });
    mockWindow.__paneTestElectronMock.emitPanelDeleted('unrelated-panel', 'unrelated-pane');
    mockWindow.__paneTestElectronMock.emitGitStatusUpdated('unrelated-pane', { state: 'clean' });
    mockWindow.__paneTestElectronMock.emitGitStatusUpdatedBatch([{ sessionId: 'unrelated-pane', status: { state: 'clean' } }]);
  });
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds these controls before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationOverviewCalls: () => number } };
    return mockWindow.__paneTestElectronMock.getOrchestrationOverviewCalls();
  })).toBe(callsAfterAssociatedEvents);
  await expect(panes.getByText('Renamed Tracked Pane', { exact: true })).toBeVisible();
  await expect(overview.getByText('Should stay visible', { exact: true })).toHaveCount(0);
});

test('Session launch settings preserve custom arguments, profile, and agent across reload', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const mode = page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByLabel('Orchestration instructions');
  const savedCommand = 'af run orchestrator --model "large model"';
  const launchCommand = `${savedCommand} --label 'release planning'`;
  await installSessionsFixture(page, [], [], {
    defaultOrchestratorAgent: 'codex',
    initialConfig: {
      defaultSessionCommand: 'codex --model default-model',
      defaultSessionProfile: 'Discuss the goal before delegating.',
      defaultSessionInstructionMode: 'minimal',
      customCommands: [{ name: 'Agent Farm', command: savedCommand }],
    },
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('new-orchestration-session').click();
  const createDialog = page.getByRole('dialog', { name: 'Create Session', exact: true });
  await page.setViewportSize({ width: 1100, height: 700 });
  await createDialog.getByLabel('Session name (optional)').fill('Launch settings');
  await createDialog.getByText('Launch command and behavior', { exact: true }).click();
  await expect(createDialog.getByRole('button', { name: 'Create Session', exact: true })).toBeInViewport();
  await expect(createDialog.getByLabel('Session behavior', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: '/tmp/pane-session-create-compact.png' });
  await expect(createDialog.getByRole('radio', { name: 'Codex', exact: true })).toBeChecked();
  await expect(createDialog.getByLabel('Custom command and arguments')).toHaveValue('codex --model default-model');
  await createDialog.getByRole('button', { name: 'Edit behavior…', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByLabel('Session behavior', { exact: true })).toHaveValue('Discuss the goal before delegating.');
  await expect(mode).toHaveValue('minimal');
  await mode.selectOption('standard');
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByLabel('Session behavior', { exact: true }).fill('Discard this draft.');
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByRole('button', { name: 'Back', exact: true }).click();
  await createDialog.getByLabel('Launch command', { exact: true }).selectOption({ label: 'Agent Farm' });
  await expect(createDialog.getByLabel('Custom command and arguments')).toHaveValue(savedCommand);
  await createDialog.getByLabel('Custom command and arguments').fill(launchCommand);
  await createDialog.getByRole('button', { name: 'Edit behavior…', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByLabel('Session behavior', { exact: true })).toHaveValue('Discuss the goal before delegating.');
  await expect(mode).toHaveValue('minimal');
  await expect(mode.getByRole('option')).toHaveText(['Standard', 'Minimal']);
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByLabel('Session behavior', { exact: true }).fill('Use the requested workflow.\nReport blockers.');
  await expect(page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByRole('button', { name: 'Save behavior' })).toBeInViewport();
  await page.screenshot({ path: '/tmp/pane-session-behavior-editor.png' });
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByRole('button', { name: 'Save behavior', exact: true }).click();
  await createDialog.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Launch settings', exact: true })).toBeAttached();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByTestId('orchestration-session-created-session-1').click();
  await expect(page.getByTestId('pane-chat-agent-badge')).toHaveCount(0);
  await page.getByRole('button', { name: 'Session settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Session settings', exact: true });
  await expect(settings.getByLabel('Custom command and arguments')).toHaveValue(launchCommand);
  await settings.getByRole('button', { name: 'Edit behavior…', exact: true }).click();
  await expect(mode).toHaveValue('minimal');
  await expect(page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByLabel('Session behavior', { exact: true })).toHaveValue('Use the requested workflow.\nReport blockers.');
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByRole('button', { name: 'Back', exact: true }).click();
  await expect(settings.getByText(/Saved changes apply the next time/)).toBeVisible();
  await settings.getByLabel('Launch command', { exact: true }).selectOption('builtin');
  await expect(settings.getByLabel('Custom command and arguments')).toHaveValue('');
  await settings.getByRole('button', { name: 'Edit behavior…', exact: true }).click();
  await mode.selectOption('standard');
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByLabel('Session behavior', { exact: true }).fill('Keep implementation in associated Panes.');
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByRole('button', { name: 'Save behavior', exact: true }).click();
  await settings.getByRole('button', { name: 'Save for next launch', exact: true }).click();
  await expect(settings).not.toBeVisible();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByTestId('orchestration-session-created-session-1').click();
  await expect(page.getByTestId('pane-chat-agent-badge')).toHaveCount(0);
  await page.getByRole('button', { name: 'Session settings', exact: true }).click();
  await expect(settings.getByLabel('Custom command and arguments')).toHaveValue('');
  await settings.getByRole('button', { name: 'Edit behavior…', exact: true }).click();
  await expect(mode).toHaveValue('standard');
  await expect(page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByLabel('Session behavior', { exact: true })).toHaveValue('Keep implementation in associated Panes.');
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByRole('button', { name: 'Back', exact: true }).click();
});

test('new Sessions remember the last launch arguments and allow clearing them', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await installSessionsFixture(page, []);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const dialog = page.getByRole('dialog', { name: 'Create Session', exact: true });
  const command = 'agent-farm run coordinator --label "release planning" --quiet';
  const open = async () => {
    await page.getByTestId('new-orchestration-session').click();
    await dialog.getByText('Launch command and behavior', { exact: true }).click();
  };
  await open();
  await dialog.getByLabel('Custom command and arguments').fill(command);
  await dialog.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await open();
  await expect(dialog.getByLabel('Custom command and arguments')).toHaveValue(command);
  await dialog.getByLabel('Custom command and arguments').fill('discard this draft');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await open();
  await expect(dialog.getByLabel('Custom command and arguments')).toHaveValue(command);
  await dialog.getByLabel('Launch command', { exact: true }).selectOption('builtin');
  await dialog.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await open();
  await expect(dialog.getByLabel('Custom command and arguments')).toHaveValue('');
});

test('custom Session resume settings persist, seed the next Session, and can be disabled', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await installSessionsFixture(page, []);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('new-orchestration-session').click();
  const create = page.getByRole('dialog', { name: 'Create Session', exact: true });
  await create.getByLabel('Session name (optional)').fill('Wrapper resume');
  await create.getByText('Launch command and behavior', { exact: true }).click();
  await create.getByLabel('Custom command and arguments').fill('my-launcher run profile');
  await create.getByLabel('Enable custom command resume').check();
  await create.getByLabel('Session ID source').selectOption('claude');
  await create.getByLabel('First launch template').fill('{command} -- --session-id {sessionId}');
  await create.getByLabel('Resume template', { exact: true }).fill('{command} -- --resume {sessionId}');
  await create.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(create).toBeHidden();
  await page.getByTestId('new-orchestration-session').click();
  await create.getByText('Launch command and behavior', { exact: true }).click();
  await expect(create.getByLabel('Resume template', { exact: true })).toHaveValue('{command} -- --resume {sessionId}');
  await create.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.reload();
  await page.getByTestId('orchestration-session-created-session-1').click();
  await page.getByRole('button', { name: 'Session settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Session settings', exact: true });
  await expect(settings.getByLabel('Enable custom command resume')).toBeChecked();
  await expect(settings.getByLabel('Session ID source')).toHaveValue('claude');
  await settings.getByLabel('Enable custom command resume').uncheck();
  await settings.getByRole('button', { name: 'Save for next launch', exact: true }).click();
  await page.getByRole('button', { name: 'Session settings', exact: true }).click();
  await expect(settings.getByLabel('Enable custom command resume')).not.toBeChecked();
});

test('Session app defaults save for new Sessions without changing existing launch settings', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const existing = sessionFixture('existing', 'Existing Session', '', '', '2026-09-16T12:00:00.000Z');
  existing.launchCommand = 'codex --model existing';
  existing.profile = 'Keep this Session profile.';
  await installSessionsFixture(page, [existing]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const appSettings = page.getByTestId('settings-page');
  await appSettings.getByRole('button', { name: 'AI & Agents', exact: true }).click();
  // First launch no longer says it, so Settings does (D-19, D-123).
  await expect(appSettings.getByText('Pane runs the agent with its permission prompts off.', { exact: false })).toBeVisible();
  await appSettings.getByLabel('Custom command and arguments').fill('af run coordinator --quiet');
  await appSettings.getByRole('button', { name: 'Edit behavior…', exact: true }).click();
  const mode = page.getByRole('dialog', { name: 'Edit Session behavior' }).getByLabel('Orchestration instructions');
  await mode.selectOption('minimal');
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByLabel('Session behavior', { exact: true }).fill('Coordinate only the requested work.');
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByRole('button', { name: 'Save behavior', exact: true }).click();
  const applyCommand = appSettings.getByRole('button', { name: 'Apply launch command', exact: true });
  await expect(applyCommand).toBeEnabled();
  await applyCommand.click();
  await expect(applyCommand).toBeDisabled();
  await appSettings.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(appSettings).not.toBeVisible();
  await page.getByTestId('new-orchestration-session').click();
  const createDialog = page.getByRole('dialog', { name: 'Create Session', exact: true });
  await createDialog.getByText('Launch command and behavior', { exact: true }).click();
  await expect(createDialog.getByLabel('Custom command and arguments')).toHaveValue('af run coordinator --quiet');
  await createDialog.getByRole('button', { name: 'Edit behavior…', exact: true }).click();
  await expect(mode).toHaveValue('minimal');
  await expect(page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByLabel('Session behavior', { exact: true })).toHaveValue('Coordinate only the requested work.');
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByRole('button', { name: 'Back', exact: true }).click();
  await createDialog.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'New chat', exact: true })).toBeAttached();
  await page.getByRole('button', { name: 'Session settings', exact: true }).click();
  const sessionSettings = page.getByRole('dialog', { name: 'Session settings', exact: true });
  await expect(sessionSettings.getByLabel('Custom command and arguments')).toHaveValue('af run coordinator --quiet');
  await sessionSettings.getByRole('button', { name: 'Edit behavior…', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByLabel('Session behavior', { exact: true })).toHaveValue('Coordinate only the requested work.');
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByRole('button', { name: 'Back', exact: true }).click();
  await sessionSettings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByTestId('orchestration-session-existing').click();
  await page.getByRole('button', { name: 'Session settings', exact: true }).click();
  await expect(sessionSettings.getByLabel('Custom command and arguments')).toHaveValue('codex --model existing');
  await sessionSettings.getByRole('button', { name: 'Edit behavior…', exact: true }).click();
  await expect(mode).toHaveValue('standard');
  await expect(page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByLabel('Session behavior', { exact: true })).toHaveValue('Keep this Session profile.');
  await page.getByRole('dialog', { name: 'Edit Session behavior', exact: true }).getByRole('button', { name: 'Back', exact: true }).click();
});

test('Sessions open persistent shell and Files panels in their own workspace', async ({ page }, testInfo) => {
  // This journey asserts controls in the macOS title bar.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' });
  });
  await installSessionsFixture(page, [
    sessionFixture('tools', 'Tools', '', '', new Date(0).toISOString()),
    sessionFixture('other', 'Other', '', '', new Date(0).toISOString()),
  ]);
  await page.addInitScript(() => {
    const originalInvoke = window.electronAPI.invoke;
    Object.assign(window.electronAPI, {
      invoke: (channel: string, ...args: unknown[]) => {
        if (channel === 'file:list') return Promise.resolve({ success: true, files: [
          { name: 'notes.txt', path: 'notes.txt', isDirectory: false },
        ] });
        if (channel === 'file:read') return Promise.resolve({ success: true, content: 'Session notes' });
        return originalInvoke(channel, ...args);
      },
    });
  });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-tools').click();
  // The window title bar names the Session; its conversation starts right under it.
  const workspaceTabs = sideStrip(page);
  await expectChatAlone(page);
  const titleBar = page.getByTestId('window-title-bar');
  await expect(titleBar.getByTestId('window-title-bar-label')).toContainText('Tools');
  const [chatBounds, titleBarBounds] = [await layoutBox(conversation(page)), await layoutBox(titleBar)];
  expect(chatBounds.y).toBe(titleBarBounds.y + titleBarBounds.height);
  await expect(page.getByTestId('sidebar').getByRole('button', { name: 'More', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Session settings', exact: true })).toBeVisible();
  const titleBarControls = page.getByTestId('window-title-bar-trailing-controls');
  await expect(titleBarControls.getByRole('button', { name: 'Session settings' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toHaveCSS('-webkit-app-region', 'no-drag');
  await expect(page.getByRole('button', { name: 'Show details', exact: true })).toHaveCSS('-webkit-app-region', 'no-drag');
  // The whole title bar drags the window; its controls opt out.
  await expect(titleBar).toHaveCSS('-webkit-app-region', 'drag');
  await page.getByRole('button', { name: 'Expand terminal', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Collapse terminal', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show details', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Changes', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Session changes' })).toContainText('No Panes in this Session yet.');
  await page.getByRole('tab', { name: 'Files', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Session files' })).toBeVisible();
  await expect(page.getByTestId('window-title-bar').getByRole('button', { name: 'Hide details', exact: true })).toBeVisible();
  const sessionSettingsButton = page.getByRole('button', { name: 'Session settings', exact: true });
  const [settingsBox, workspaceBox] = await Promise.all([
    sessionSettingsButton.boundingBox(), page.locator('.pane-chat-shell').boundingBox(),
  ]);
  expect(settingsBox && workspaceBox && settingsBox.x).toBeGreaterThan(workspaceBox!.x + workspaceBox!.width / 2);
  expect(settingsBox?.y).toBe(3);
  await expect(sessionSettingsButton).toHaveText('');
  await expect(page.getByTestId('pane-chat-agent-badge')).toHaveCount(0);
  await sessionSettingsButton.hover();
  await expect(page.getByRole('tooltip')).toContainText('Session settings');
  await expect(page.getByRole('complementary', { name: 'Session files' })).toBeVisible();
  const readPanels = () => page.evaluate(async () => {
    const response = await window.electronAPI.panels.getSessionPanels('__orchestration_session_toolsterminal__');
    return response.data?.map(panel => ({ id: panel.id, type: panel.type, title: panel.title }));
  });
  await expect.poll(readPanels).toEqual([
    { id: 'mock-panel-1', type: 'terminal', title: 'Terminal' },
    { id: 'mock-panel-2', type: 'explorer', title: 'Files' },
  ]);
  await page.getByRole('complementary', { name: 'Session files' }).getByText('notes.txt', { exact: true }).click();
  const fileTab = workspaceTabs.getByRole('tab', { name: 'notes.txt', exact: true });
  await expect(fileTab).toBeVisible();
  await expect(fileTab).toHaveAttribute('aria-selected', 'true');
  const closeFile = workspaceTabs.getByRole('button', { name: 'Close notes.txt' });
  await expect(closeFile).toHaveCSS('opacity', '1');
  // The conversation stays beside it.
  await expect(conversation(page)).toBeVisible();
  await expect(fileTab).toHaveAttribute('aria-selected', 'true');
  await expect.poll(readPanels).toHaveLength(3);
  const editorLines = page.locator('.monaco-editor .view-lines').filter({ visible: true });
  // The editor loads Monaco from jsDelivr (frontend/vite.config.ts), a fetch as large as the app, so it gets gotoApp's start-up bound.
  await expect(editorLines).toContainText('Session notes', { timeout: 30_000 });
  await page.evaluate(async () => {
    const originalInvoke = window.electronAPI.invoke;
    Object.assign(window.electronAPI, {
      invoke: (channel: string, ...args: unknown[]) => channel === 'file:read'
        ? Promise.resolve({ success: true, content: 'Updated Session notes' })
        : originalInvoke(channel, ...args),
    });
    const response = await window.electronAPI.panels.getSessionPanels('__orchestration_session_toolsterminal__');
    const editor = response.data?.find(panel => panel.type === 'editor');
    if (!editor) throw new Error('Expected the open notes editor');
    // SAFETY: installElectronApiMock installs the same event the desktop receives.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { emitPanelUpdated: (panel: ToolPanel) => void } };
    mockWindow.__paneTestElectronMock.emitPanelUpdated({
      ...editor,
      state: { ...editor.state, customState: { ...editor.state.customState, reopenedAt: '2026-09-28T12:00:00.000Z' } },
    });
  });
  await expect(editorLines).toContainText('Updated Session notes');
  await page.evaluate(async () => {
    const originalInvoke = window.electronAPI.invoke;
    // SAFETY: the fixture installs these event controls; this test owns the read resolver.
    const controls = window as typeof window & {
      __finishEditorRead?: () => void;
      __paneTestElectronMock: { emitPanelUpdated: (panel: ToolPanel) => void };
    };
    Object.assign(window.electronAPI, {
      invoke: (channel: string, ...args: unknown[]) => {
        if (channel === 'file:read') return new Promise(resolve => {
          controls.__finishEditorRead = () => resolve({ success: true, content: 'External replacement' });
        });
        return originalInvoke(channel, ...args);
      },
    });
    const response = await window.electronAPI.panels.getSessionPanels('__orchestration_session_toolsterminal__');
    const editor = response.data?.find(panel => panel.type === 'editor');
    if (!editor) throw new Error('Expected the open notes editor');
    controls.__paneTestElectronMock.emitPanelUpdated({
      ...editor,
      state: { ...editor.state, customState: { ...editor.state.customState, reopenedAt: '2026-09-28T12:01:00.000Z' } },
    });
  });
  await expect.poll(() => page.evaluate(() => '__finishEditorRead' in window)).toBe(true);
  const editorInput = page.locator('.monaco-editor textarea.inputarea').filter({ visible: true });
  await editorInput.focus();
  // The update above left the cursor where it was, and the line wraps here: End would stop at the end of its first row.
  await editorInput.press('ControlOrMeta+A');
  await editorInput.press('ArrowRight');
  await page.keyboard.type(' local edit');
  await page.evaluate(() => {
    // SAFETY: the preceding poll confirmed that the pending file read installed this resolver.
    (window as typeof window & { __finishEditorRead: () => void }).__finishEditorRead();
  });
  await expect(editorLines).toContainText('Updated Session notes local edit');
  // Restore immediate reads for the close/reopen checks below.
  await page.evaluate(() => {
    const originalInvoke = window.electronAPI.invoke;
    Object.assign(window.electronAPI, {
      invoke: (channel: string, ...args: unknown[]) => channel === 'file:read'
        ? Promise.resolve({ success: true, content: 'Updated Session notes local edit' })
        : originalInvoke(channel, ...args),
    });
  });
  const path = testInfo.outputPath('session-tools.png');
  await page.screenshot({ path });
  await testInfo.attach('session-tools.png', { path, contentType: 'image/png' });
  await closeFile.click();
  await expect(fileTab).toHaveCount(0);
  // Its last tab closed: the right side stays open, empty, beside the conversation.
  await expect(page.getByTestId('held-split-placeholder')).toBeVisible();
  await expect(conversation(page)).toBeVisible();
  await expect.poll(readPanels).toHaveLength(2);
  await page.getByRole('complementary', { name: 'Session files' }).getByText('notes.txt', { exact: true }).click();
  await expect(fileTab).toHaveAttribute('aria-selected', 'true');
  await expect.poll(readPanels).toHaveLength(3);
  await page.getByRole('button', { name: 'Collapse terminal', exact: true }).click();
  await page.getByTestId('orchestration-session-other').click();
  await expect(page.getByRole('complementary', { name: 'Session files' })).toHaveCount(0);
  await page.getByTestId('orchestration-session-tools').click();
  await page.getByRole('button', { name: 'Expand terminal', exact: true }).click();
  // The sidebar is open here still, on the Files it was left on.
  await expect(page.getByRole('button', { name: 'Hide details', exact: true })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Session files' })).toBeVisible();
  await expect.poll(readPanels).toHaveLength(3);
  await closeFile.click();
  await expect(fileTab).toHaveCount(0);
  // Its last tab closed: the right side stays open, empty, beside the conversation.
  await expect(page.getByTestId('held-split-placeholder')).toBeVisible();
  await expect(conversation(page)).toBeVisible();
  await expect.poll(readPanels).toHaveLength(2);
  await page.getByRole('complementary', { name: 'Session files' }).getByText('notes.txt', { exact: true }).click();
  await expect(fileTab).toHaveAttribute('aria-selected', 'true');
  await expect.poll(readPanels).toHaveLength(3);
});

test('Sessions can be renamed from their right-click menu', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('rename-menu', 'Original', '', '', new Date(0).toISOString())]);
  await gotoApp(page);
  await page.getByTestId('orchestration-session-rename-menu').click();
  await page.getByTestId('orchestration-session-rename-menu').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename Session…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Rename Session', exact: true });
  await expect(dialog.getByRole('textbox', { name: 'Session name' })).toHaveValue('Original');
  await dialog.getByRole('textbox', { name: 'Session name' }).fill('New name');
  await dialog.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Open Session New name', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'New name', exact: true, level: 1 })).toBeAttached();
});

test('a new name typed while the Session\'s terminal is still loading stays in the dialog', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('rename-loading', 'Original', '', '', new Date(0).toISOString())]);
  await gotoApp(page);
  const terminalLoads = await holdTerminalLoading(page);
  await page.getByTestId('orchestration-session-rename-loading').click();
  await page.getByTestId('orchestration-session-rename-loading').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename Session…' }).click();
  const name = page.getByRole('dialog', { name: 'Rename Session', exact: true }).getByRole('textbox', { name: 'Session name' });
  await expect(name).toBeFocused();
  await name.selectText();
  await terminalLoads();
  await page.keyboard.type('New name');
  await expect(name).toHaveValue('New name');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Open Session New name', exact: true })).toBeVisible();
});

test('the Session "+" menu opens terminals and browsers as tabs, apart from the terminal dock', async ({ page }) => {
  // The window title bar renders on macOS without the overlay flag.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' });
  });
  await installSessionsFixture(page, [sessionFixture('addtool', 'Add tool demo', '', '', new Date(0).toISOString())]);
  await gotoApp(page);
  await page.getByTestId('orchestration-session-addtool').click();
  const workspaceTabs = sideStrip(page);
  await expectChatAlone(page);
  const addTool = addToolButton(page);
  await expect(page.getByTestId('window-title-bar-trailing-controls').getByRole('button', { name: 'Add tool', exact: true })).toBeEnabled();

  await addTool.click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Terminal' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Browser' })).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Browser' }).click();
  await expect(workspaceTabs.getByRole('tab', { name: 'Browser' })).toHaveAttribute('aria-selected', 'true');
  await expect(conversation(page)).toBeVisible();

  // The "+" is in the right side's tab row now, and no longer in the title bar.
  await expect(workspaceTabs.getByRole('button', { name: 'Add tool', exact: true })).toBeVisible();
  await addTool.click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Terminal' }).click();
  await expect(workspaceTabs.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
  await expect(workspaceTabs.getByRole('tab')).toHaveCount(2);

  // The bottom terminal dock stays its own shell, not the new tab.
  await page.getByRole('button', { name: 'Expand terminal', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Collapse terminal', exact: true })).toBeVisible();
  await expect(workspaceTabs.getByRole('tab')).toHaveCount(2);

  // Over the sidebar the title bar takes the sidebar's colour and width.
  const segment = page.getByTestId('window-title-bar-sidebar-segment');
  const sidebar = page.getByTestId('sidebar');
  const [segmentBox, sidebarBox] = [await layoutBox(segment), await layoutBox(sidebar)];
  expect(segmentBox.width).toBe(sidebarBox.width);
  const colours = await page.evaluate(() => ({
    segment: getComputedStyle(document.querySelector('[data-testid="window-title-bar-sidebar-segment"]')!).backgroundColor,
    sidebar: getComputedStyle(document.querySelector('[data-testid="sidebar"]')!).backgroundColor,
  }));
  expect(colours.segment).toBe(colours.sidebar);
});

/** The Session's one conversation, on the left: no tab row, so it is found by its own name. */
const conversation = (page: Page) => page.getByRole('tabpanel', { name: / · claude( code)?$/i });
/** The tab row, which only the right side has. */
const sideStrip = (page: Page) => page.locator('.panel-group-tab-bar');
/** The one "+" on screen: with the Session's controls while the chat is alone, in the right side's tab row once it is open. */
const addToolButton = (page: Page) => page.getByRole('button', { name: 'Add tool', exact: true });
/** The conversation has the whole stage: nothing beside it, and no row of tabs above it. */
async function expectChatAlone(page: Page): Promise<void> {
  await expect(conversation(page)).toBeVisible();
  await expect(page.locator('[data-focus-region="main"] [data-panel-group-id]')).toHaveCount(1);
  await expect(sideStrip(page)).toHaveCount(0);
}

/** The Session's chat and one page, side by side, as saved when the Overview was still a tab in the split. */
function savedWithOverviewTab(key: string, sideIds: string[], activeId: string): JsonObject {
  const chat = `__orchestration_panel_${key}_claude`;
  return { version: 1, root: { type: 'split', id: 's1', direction: 'row', sizes: [60, 40], children: [
    { type: 'group', id: 'g1', panelIds: [chat], activePanelId: chat },
    { type: 'group', id: 'g2', panelIds: [`session-overview:__orchestration_session_${key}terminal__`, ...sideIds], activePanelId: activeId },
  ] }, focusedGroupId: 'g2' };
}

function savedPage(key: string, id: string, title: string): JsonObject {
  const now = new Date(0).toISOString();
  return { id, sessionId: `__orchestration_session_${key}terminal__`, type: 'browser', title, state: { isActive: true, hasBeenViewed: true, customState: { currentUrl: 'about:blank' } }, metadata: { createdAt: now, lastActiveAt: now, position: 5 } };
}

const inspectorTabs = (page: Page) => page.getByRole('tablist', { name: 'Session inspector' }).getByRole('tab');

test('the Overview is the first tab of the Session\'s right sidebar, and the split opens only for a page', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('roadmap', 'Roadmap', 'Plan the next release.', '', new Date(0).toISOString())], [], { rememberPaneLayouts: true, initialConfig: { todosEnabled: false } });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-roadmap').click();
  const groupStrips = page.locator('.panel-group-tab-bar');
  // The conversation has the whole stage, and the sidebar starts closed.
  await expectChatAlone(page);
  await expect(page.getByRole('button', { name: 'Show details', exact: true })).toBeVisible();

  const overview = await showOverview(page);
  await expect(inspectorTabs(page)).toHaveText(['Overview', 'Files', 'Changes']);
  await expect(overview.getByTestId('session-board')).toBeVisible();

  // Another tab and back keeps a half-typed name.
  await overview.getByRole('button', { name: 'Rename Session' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Roadmap 2027');
  await inspectorTabs(page).filter({ hasText: 'Changes' }).click();
  await expect(page.getByRole('complementary', { name: 'Session changes' })).toContainText('No Panes in this Session yet.');
  await expect(page.getByTestId('session-board')).toBeHidden();
  await inspectorTabs(page).filter({ hasText: 'Overview' }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Roadmap 2027');

  // A page the agent opens beside the chat makes a split, as ever.
  await openAgentPage(page, 'roadmap', 'plan-page', 'plan.html');
  await expect.poll(() => tabNames(groupStrips)).toEqual(['plan.html']);
  await expect(overview).toBeVisible();
  // Closing it leaves the split open and empty.
  await groupStrips.getByRole('button', { name: 'Close plan.html' }).click();
  await expect(page.getByTestId('held-split-placeholder')).toBeVisible();
});

test('a saved layout whose split held only the Overview opens with the conversation across the stage', async ({ page }) => {
  const overviewId = 'session-overview:__orchestration_session_plansterminal__';
  // Maximized, as it can be saved: with one group left there is nothing to restore.
  const layout = { ...savedWithOverviewTab('plans', [], overviewId), zoomedGroupId: 'g1', focusedGroupId: 'g1' };
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { initialLayout: layout, rememberPaneLayouts: true, initialConfig: { todosEnabled: false } });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expectChatAlone(page);
  await expect(page.getByTestId('restore-region')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show details', exact: true })).toBeVisible();
  // What this desktop saves from here has no Overview either.
  await expect.poll(() => rememberedFocusedGroup(page, '__orchestration_session_plansterminal__')).toEqual(['__orchestration_panel_plans_claude']);
  expect(await page.evaluate(() => window.localStorage.getItem('__pane_test_pane_layouts__'))).not.toContain(overviewId);
});

for (const zoomed of ['g1', 'g2']) {
  test(`a saved layout whose split held only To-dos opens without it, with ${zoomed === 'g1' ? 'the conversation' : 'the split'} maximized`, async ({ page }) => {
    const internal = '__orchestration_session_plansterminal__';
    const todosId = `session-todos:${internal}`;
    const layout = { ...savedWithOverviewTab('plans', [todosId], todosId), zoomedGroupId: zoomed, focusedGroupId: zoomed };
    await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { initialLayout: layout, rememberPaneLayouts: true, initialConfig: { todosEnabled: true } });
    await gotoApp(page);
    await page.getByTestId('orchestration-session-plans').click();
    await expectChatAlone(page);
    await expect(page.getByTestId('restore-region')).toHaveCount(0);
    await expect(page.locator('[data-panel-group-id] .xterm-helper-textarea').first()).toBeFocused();
    await expect.poll(() => rememberedFocusedGroup(page, internal)).toEqual(['__orchestration_panel_plans_claude']);
    expect(await page.evaluate(() => window.localStorage.getItem('__pane_test_pane_layouts__'))).not.toContain('session-todos:');
  });
}

test('a saved split drops only To-dos: its real tab stays and shows', async ({ page }) => {
  const todosId = 'session-todos:__orchestration_session_plansterminal__';
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], {
    initialPanels: [savedPage('plans', 'plan-page', 'plan.html')],
    initialLayout: savedWithOverviewTab('plans', [todosId, 'plan-page'], todosId), initialConfig: { todosEnabled: true },
  });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  const groupStrips = page.locator('.panel-group-tab-bar');
  await expect(groupStrips).toHaveCount(1);
  await expect.poll(() => tabNames(groupStrips)).toEqual(['plan.html']);
  await expect(groupStrips.getByRole('tab', { name: 'plan.html' })).toHaveAttribute('aria-selected', 'true');
});

test('a saved split drops only the Overview: its other tabs, the one shown and its width stay', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], {
    initialPanels: [savedPage('plans', 'plan-page', 'plan.html'), savedPage('plans', 'report-page', 'report.html')],
    initialLayout: savedWithOverviewTab('plans', ['plan-page', 'report-page'], 'report-page'), initialConfig: { todosEnabled: false },
  });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  const groupStrips = page.locator('.panel-group-tab-bar');
  await expect(groupStrips).toHaveCount(1);
  await expect.poll(() => tabNames(groupStrips)).toEqual(['plan.html', 'report.html']);
  await expect(groupStrips.getByRole('tab', { name: 'report.html' })).toHaveAttribute('aria-selected', 'true');
  const [chat, side] = [await layoutBox(conversation(page)), await layoutBox(groupStrips)];
  expect(chat.width / (chat.width + side.width)).toBeCloseTo(0.6, 1);
});

test('a Session link opens the sidebar on the Overview, from another Session and when already open', async ({ page }) => {
  const now = new Date(0).toISOString();
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', now), sessionFixture('other', 'Other work', '', '', now)], [], {
    initialPanels: [savedPage('plans', 'plan-page', 'plan.html')], initialLayout: savedWithOverviewTab('plans', ['plan-page'], 'plan-page'),
  });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-other').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Other work', exact: true })).toBeAttached();
  const openLink = () => page.evaluate(() => {
    // SAFETY: installElectronApiMock adds these controls before the app loads.
    (window as typeof window & { __paneTestElectronMock: { emitPaneOpenLink: (target: { kind: 'session'; sessionId: string }) => void } }).__paneTestElectronMock.emitPaneOpenLink({ kind: 'session', sessionId: 'plans' });
  });
  await openLink();
  await expect(page.getByRole('heading', { level: 1, name: 'Plan demo', exact: true })).toBeAttached();
  const overview = page.getByRole('complementary', { name: 'Session overview' });
  await expect(overview.getByRole('heading', { name: 'Plan demo', exact: true })).toBeVisible();
  // The split keeps the tab it showed.
  await expect.poll(() => tabNames(sideStrip(page))).toEqual(['plan.html']);
  await expect(sideStrip(page).getByRole('tab', { name: 'plan.html' })).toHaveAttribute('aria-selected', 'true');
  // Already open on another sidebar tab, the link brings the Overview back.
  await inspectorTabs(page).filter({ hasText: 'Changes' }).click();
  await expect(overview).toHaveCount(0);
  await openLink();
  await expect(overview).toBeVisible();
});

test('F6 reaches the Overview in the sidebar', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('focusproof', 'Focus proof', 'Review proof', '', new Date(0).toISOString())], [], { initialConfig: { todosEnabled: false } });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-focusproof').click();
  await expect(page.locator('[data-panel-group-id] .xterm-helper-textarea').first()).toBeFocused();
  const overview = await showOverview(page);
  await conversation(page).click();
  await expect(async () => {
    await page.keyboard.press('F6');
    await expect(overview.locator(':focus')).toHaveCount(1, { timeout: 300 });
  }).toPass();
});

test('agent-opened pages open as tabs in a split beside the Session conversation', async ({ page }, testInfo) => {
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())]);
  await page.addInitScript(() => {
    const invoke = window.electronAPI.invoke;
    window.electronAPI.invoke = async (channel, ...args) => {
      if (channel === 'panels:checkInitialized' || channel === 'terminal:getState') {
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      return invoke(channel, ...args);
    };
  });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expect(conversation(page)).toBeVisible();
  await expect(page.locator('.xterm-screen')).toHaveCount(1);
  await expect(page.locator('.xterm-screen').first()).toBeVisible();
  await page.evaluate(() => {
    // SAFETY: the IPC fixture exposes the host's one-shot CLI-ready event.
    const mock = (window as typeof window & { __paneTestElectronMock: { emitTerminalCliReady: (id: string) => void } }).__paneTestElectronMock;
    mock.emitTerminalCliReady('__orchestration_panel_plans_claude');
  });
  await expect(page.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
  const openPage = (id: string, title: string, active = true, reused = false) => page.evaluate(({ id, title, active, reused }) => {
    // SAFETY: installElectronApiMock adds these controls before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { emitPanelCreated: (panel: ToolPanel) => void; emitPanelUpdated: (panel: ToolPanel) => void; emitPanelActivation: (request: PanelActivationRequest) => void } };
    const mock = mockWindow.__paneTestElectronMock;
    const now = new Date(0).toISOString();
    const sessionId = '__orchestration_session_plansterminal__';
    // As the host does: the tab is created or reopened, then brought forward when the agent asked for focus.
    (reused ? mock.emitPanelUpdated : mock.emitPanelCreated)({
      id, sessionId, type: 'browser', title,
      state: { isActive: active, hasBeenViewed: false, customState: { currentUrl: 'about:blank', reopenedAt: reused ? new Date().toISOString() : undefined } },
      metadata: { createdAt: now, lastActiveAt: now, position: 5, openPlacement: 'split' },
    });
    if (active) mock.emitPanelActivation({ sessionId, panelId: id, placement: 'split' });
  }, { id, title, active, reused });

  await openPage('plan-page', 'plan.html');
  const groupStrips = page.locator('.panel-group-tab-bar');
  await expect(groupStrips).toHaveCount(1);
  await expect(page.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
  // Opened pages sit in the side strip; the conversation has no tab, and starts level with that strip.
  expect(await tabNames(groupStrips)).toEqual(['plan.html']);
  await expect(groupStrips.getByRole('tab', { name: 'plan.html' })).toHaveAttribute('aria-selected', 'true');
  const [chat, pageStrip] = [await layoutBox(conversation(page)), await layoutBox(groupStrips)];
  expect(pageStrip.y).toBe(chat.y);
  expect(pageStrip.x).toBeGreaterThanOrEqual(chat.x + chat.width);
  // Linux uses native window decorations rather than the renderer title bar.
  const titleBar = page.getByTestId('window-title-bar');
  if (await titleBar.count()) {
    const titleBarBox = await layoutBox(titleBar);
    expect(chat.y).toBe(titleBarBox.y + titleBarBox.height);
  }

  await openPage('report-page', 'report.html', false);
  await expect(groupStrips.getByRole('tab', { name: 'plan.html' })).toHaveAttribute('aria-selected', 'true');
  await openPage('report-page', 'report.html', true, true);
  await expect(groupStrips).toHaveCount(1);
  await expect(groupStrips.getByRole('tab')).toHaveCount(2);
  await expect(groupStrips.getByRole('tab', { name: 'report.html' })).toHaveAttribute('aria-selected', 'true');
  await page.evaluate(() => {
    // SAFETY: the fixture installs these event controls; this test owns the read resolver.
    const controls = window as typeof window & { __paneTestElectronMock: { emitPanelUpdated: (panel: ToolPanel) => void } };
    const now = new Date().toISOString();
    controls.__paneTestElectronMock.emitPanelUpdated({
      id: 'plan-page', sessionId: '__orchestration_session_plansterminal__', type: 'browser', title: 'plan.html',
      state: { isActive: true, hasBeenViewed: true, customState: { currentUrl: 'about:blank', reopenedAt: now } },
      metadata: { createdAt: now, lastActiveAt: now, position: 5, openPlacement: 'split' },
    });
  });
  await expect(groupStrips.getByRole('tab', { name: 'report.html' })).toHaveAttribute('aria-selected', 'true');
  const screenshot = testInfo.outputPath('session-split-tabs.png');
  await page.screenshot({ path: screenshot });
  await testInfo.attach('session-split-tabs.png', { path: screenshot, contentType: 'image/png' });

  await groupStrips.getByRole('button', { name: 'Close report.html' }).click();
  await groupStrips.getByRole('button', { name: 'Close plan.html' }).click();
  // Nothing is left beside the conversation; the split stays, empty.
  await expect(page.getByTestId('held-split-placeholder')).toBeVisible();
  await expect(groupStrips.getByRole('tab')).toHaveCount(0);
  await expect(conversation(page)).toBeVisible();
});

/**
 * Drag a Session workspace tab by hand, the way the browser would.
 *
 * Like dragSessionOntoTile, one DataTransfer carries the gesture: dragstart on
 * the tab, then dragover (and, unless `drop` is false, drop) on whatever is
 * under each point, then dragend back on the tab. Returns whether each
 * dragover was accepted, which is how the page tells the browser it is a drop
 * target there (an unaccepted drop is refused and the tab snaps back).
 */
async function dragTab(
  page: Page,
  tab: Locator,
  points: Array<{ x: number; y: number }>,
  { drop = true }: { drop?: boolean } = {},
): Promise<boolean[]> {
  await tab.evaluate(source => {
    const transfer = new DataTransfer();
    // SAFETY: only this helper reads or writes that window property, as the DataTransfer it just created.
    const store = window as typeof window & { __paneTabDrag?: { transfer: DataTransfer; source: Element } };
    store.__paneTabDrag = { transfer, source };
    source.dispatchEvent(new DragEvent('dragstart', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  });
  // The page gets a frame to mount its drop targets, as a real drag gives it.
  await page.waitForTimeout(50);
  const accepted: boolean[] = [];
  const dispatchAt = (point: { x: number; y: number }, eventType: 'dragover' | 'drop') => page.evaluate(({ x, y, eventType }) => {
    // SAFETY: the dragstart above parked the gesture on that window property.
    const drag = (window as typeof window & { __paneTabDrag?: { transfer: DataTransfer } }).__paneTabDrag;
    if (!drag) throw new Error('Missing drag payload');
    const over = document.elementFromPoint(x, y);
    if (!over) throw new Error('Nothing under the drop point');
    return !over.dispatchEvent(new DragEvent(eventType, { dataTransfer: drag.transfer, bubbles: true, cancelable: true, clientX: x, clientY: y }));
  }, { ...point, eventType });
  for (const point of points) {
    accepted.push(await dispatchAt(point, 'dragover'));
    await page.waitForTimeout(50);
  }
  if (drop) {
    const last = points[points.length - 1];
    if (accepted[accepted.length - 1]) await dispatchAt(last, 'drop');
  }
  await page.evaluate(() => {
    // SAFETY: the dragstart above parked the gesture on that window property.
    const store = window as typeof window & { __paneTabDrag?: { transfer: DataTransfer; source: Element } };
    const drag = store.__paneTabDrag;
    delete store.__paneTabDrag;
    drag?.source.dispatchEvent(new DragEvent('dragend', { dataTransfer: drag.transfer, bubbles: true }));
  });
  return accepted;
}

/** The middle of a box, or a point `inset` px in from one of its edges. */
function pointIn(box: { x: number; y: number; width: number; height: number }, edge?: 'left' | 'right') {
  const y = box.y + box.height / 2;
  if (edge === 'left') return { x: box.x + 12, y };
  if (edge === 'right') return { x: box.x + box.width - 12, y };
  return { x: box.x + box.width / 2, y };
}

test('a Session dropped on another tiles beside it, survives a reload, and closes back to one', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('alpha', 'Alpha', 'Alpha goal.', 'Alpha context.', '2026-09-16T12:00:00.000Z'),
    sessionFixture('beta', 'Beta', 'Beta goal.', 'Beta context.', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);

  await page.getByTestId('orchestration-session-alpha').click();
  const tiles = page.getByTestId('session-tile-header');
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toBeAttached();

  // Drop Beta on the right quarter of Alpha's tile: an edge drop splits.
  const stage = await layoutBox(page.getByTestId('session-tile-layout'));
  await dragSessionOntoTile(page, 'orchestration-session-beta', {
    x: stage.x + stage.width - 20,
    y: stage.y + stage.height / 2,
  });

  await expect(tiles).toHaveCount(2);
  await expect(tiles.nth(0)).toBeVisible();
  await expect(tiles.nth(1)).toBeVisible();
  await expect(tiles.nth(0)).toContainText('Alpha');
  await expect(tiles.nth(1)).toContainText('Beta');
  // Both tiles stay mounted and live; neither is a placeholder for the other.
  await expect(page.locator('[data-session-content-id]')).toHaveCount(2);

  // The layout is remembered per host, so reopening Sessions brings it back
  // whole rather than dropping to the one Session that was selected. Writes are
  // debounced like every other layout write, so wait for it to land.
  await expect.poll(() => page.evaluate(
    () => window.localStorage.getItem('__pane_test_session_workspace_layouts__') !== null,
  )).toBe(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-alpha').click();
  await expect(tiles).toHaveCount(2, { timeout: 10_000 });
  await expect(tiles.nth(0)).toContainText('Alpha');
  await expect(tiles.nth(1)).toContainText('Beta');

  // Closing a tile stops tiling that Session without touching the Session.
  await page.getByRole('button', { name: 'Stop tiling Beta', exact: true }).click();
  await expect(page.locator('[data-session-content-id]')).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toBeAttached();
  await expect(page.getByTestId('orchestration-session-beta')).toBeVisible();
});

test('a focused tab has no box around it: nothing extra after a click, a thicker line from the keyboard', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { initialConfig: { todosEnabled: false } });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await openAgentPage(page, 'plans', 'plan-page', 'plan.html');
  await openAgentPage(page, 'plans', 'notes-page', 'notes.html');
  const look = (tab: Locator) => tab.evaluate(element => {
    const { boxShadow, outlineStyle, outlineColor, backgroundImage, backgroundSize } = getComputedStyle(element);
    return { ring: /0px 0px 0px [1-9]/.test(boxShadow), outlined: outlineStyle !== 'none' && outlineColor !== 'rgba(0, 0, 0, 0)', marked: backgroundImage !== 'none' && backgroundSize === '100% 3px' };
  });
  const plan = page.getByRole('tab', { name: 'plan.html' });
  await plan.click();
  await expect(plan).toBeFocused();
  expect(await look(plan)).toEqual({ ring: false, outlined: false, marked: false });
  await page.keyboard.press('ArrowRight');
  const notes = page.getByRole('tab', { name: 'notes.html' });
  await expect(notes).toBeFocused();
  expect(await look(notes)).toEqual({ ring: false, outlined: false, marked: true });
});

test('a tab is refused when dropped on the conversation, and dropped on its own side\'s edge splits that side', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('tabdrag', 'Tab drag demo', '', '', new Date(0).toISOString())]);
  await gotoApp(page);
  const { groupStrips, stages } = await openSplitSession(page, 'tabdrag', ['plan.html']);
  const chat = await layoutBox(conversation(page));
  const browserTab = groupStrips.getByRole('tab', { name: 'Browser' });

  // Nowhere on the conversation takes it: not its middle, not an edge, not where its tab row was.
  const accepted = await dragTab(page, browserTab, [pointIn(chat), pointIn(chat, 'left'), pointIn(chat, 'right'), { x: chat.x + chat.width / 2, y: chat.y + 8 }]);
  expect(accepted).toEqual([false, false, false, false]);
  expect(await tabNames(groupStrips)).toEqual(['Browser', 'plan.html']);
  expect(await layoutBox(conversation(page))).toEqual(chat);

  // The bottom of its own side splits it below, beside the conversation.
  const side = await layoutBox(stages.nth(1));
  expect(await dragTab(page, browserTab, [{ x: side.x + side.width / 2, y: side.y + side.height - 12 }])).toEqual([true]);
  await expect(groupStrips).toHaveCount(2);
  expect(await tabNames(groupStrips.nth(0))).toEqual(['plan.html']);
  expect(await tabNames(groupStrips.nth(1))).toEqual(['Browser']);
  expect(await layoutBox(conversation(page))).toEqual(chat);
});

let agentPagesShown = 0;
/** As the host does when an agent opens a page (or opens it again): the tab is saved, then brought forward unless it asked for `--no-focus`. */
async function openAgentPage(page: Page, sessionKey: string, id: string, title: string, { placement = 'split', again = false, focus = true }: { placement?: 'split' | 'tab'; again?: boolean; focus?: boolean } = {}): Promise<void> {
  const shownAt = focus && placement === 'split' ? new Date(Date.UTC(2026, 0, 1) + ++agentPagesShown).toISOString() : undefined;
  await page.evaluate(({ sessionKey, id, title, placement, again, focus, shownAt }) => {
    // SAFETY: installElectronApiMock adds these controls before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { emitPanelCreated: (panel: ToolPanel) => void; emitPanelUpdated: (panel: ToolPanel) => void; emitPanelActivation: (request: PanelActivationRequest) => void } };
    const mock = mockWindow.__paneTestElectronMock;
    const now = new Date(0).toISOString();
    const sessionId = `__orchestration_session_${sessionKey}terminal__`;
    (again ? mock.emitPanelUpdated : mock.emitPanelCreated)({
      id, sessionId, type: 'browser', title,
      state: { isActive: focus, hasBeenViewed: false, customState: { currentUrl: 'about:blank' } },
      metadata: { createdAt: now, lastActiveAt: now, position: 5, openPlacement: placement, shownAt },
    });
    if (focus) mock.emitPanelActivation({ sessionId, panelId: id, placement });
  }, { sessionKey, id, title, placement, again, focus, shownAt });
}

test('a split open in one Session holds in another, empty, so the chat stays put until the person closes it', async ({ page }, testInfo) => {
  const now = new Date(0).toISOString();
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', now), sessionFixture('other', 'Other work', '', '', now)], [], { initialConfig: { todosEnabled: false } });
  await gotoApp(page);
  const groupStrips = page.locator('.panel-group-tab-bar');
  const chatColumn = async () => layoutBox(page.locator('[data-focus-region="main"] [data-panel-group-id]').first());
  const shot = async (name: string) => {
    const path = testInfo.outputPath(name);
    await page.screenshot({ path });
    await testInfo.attach(name, { path, contentType: 'image/png' });
  };

  await page.getByTestId('orchestration-session-plans').click();
  await openAgentPage(page, 'plans', 'plan-page', 'plan.html');
  await expect.poll(() => tabNames(groupStrips)).toEqual(['plan.html']);
  const withSplit = await chatColumn();
  await shot('split-session.png');

  // The other Session has nothing to show on the right: an empty split of the same width.
  await page.getByTestId('orchestration-session-other').click();
  const placeholder = page.getByTestId('held-split-placeholder');
  await expect(placeholder).toBeVisible();
  expect(await chatColumn()).toEqual(withSplit);
  // With no tabs its row is as tall as one with tabs, and holds the only "+".
  expect((await layoutBox(groupStrips)).height).toBe(38);
  await expect(addToolButton(page)).toHaveCount(1);
  await expect(groupStrips.getByRole('button', { name: 'Add tool' })).toBeVisible();
  await shot('held-split-session.png');

  // Its "+" opens a tool there, at the same width.
  await groupStrips.getByRole('button', { name: 'Add tool' }).click();
  await page.getByRole('menuitem', { name: 'Browser' }).click();
  await expect.poll(() => tabNames(groupStrips)).toEqual(['Browser']);
  expect(await chatColumn()).toEqual(withSplit);

  // Closing its last tab leaves the split there, empty, at the same width.
  await groupStrips.getByRole('button', { name: 'Close Browser' }).click();
  await expect(placeholder).toBeVisible();
  expect(await chatColumn()).toEqual(withSplit);

  // The toggle closes it for every Session, and it stays closed after a restart.
  await page.getByRole('button', { name: 'Close split', exact: true }).click();
  await expect(groupStrips).toHaveCount(0);
  await page.getByTestId('orchestration-session-plans').click();
  await expectChatAlone(page);
  await page.reload();
  await page.getByTestId('orchestration-session-other').click();
  await expectChatAlone(page);
  await expect(placeholder).toHaveCount(0);
  await page.getByRole('button', { name: 'Open split', exact: true }).click();
  await expect(placeholder).toBeVisible();
  expect(await chatColumn()).toEqual(withSplit);
});

test('a closed split keeps its tabs; the palette opens it, and so does a page that arrives there', async ({ page }) => {
  const now = new Date(0).toISOString();
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', now)], [], { initialConfig: { todosEnabled: false } });
  await gotoApp(page);
  const groupStrips = page.locator('.panel-group-tab-bar');
  await page.getByTestId('orchestration-session-plans').click();
  await openAgentPage(page, 'plans', 'plan-page', 'plan.html');
  await openAgentPage(page, 'plans', 'notes-page', 'notes.html');
  await expect.poll(() => tabNames(groupStrips)).toEqual(['plan.html', 'notes.html']);
  const chat = page.locator('[data-focus-region="main"] [data-panel-group-id]').first();
  // The person's own width, from the divider.
  const start = await layoutBox(chat);
  await page.mouse.move(start.x + start.width, start.y + 300);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width - 120, start.y + 300, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await layoutBox(chat)).width)).toBe(Math.round(start.width - 120));
  const dragged = await layoutBox(chat);

  const toggle = page.getByRole('button', { name: 'Close split', exact: true });
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(groupStrips).toHaveCount(0);
  // Keyboard focus stays on the toggle as it moves.
  await expect(page.getByRole('button', { name: 'Open split', exact: true })).toBeFocused();

  await page.keyboard.press('ControlOrMeta+Shift+p');
  await page.getByRole('combobox').fill('Open or Close Split');
  await page.getByRole('option', { name: /Open or Close Split/ }).click();
  await expect.poll(() => tabNames(groupStrips)).toEqual(['plan.html', 'notes.html']);
  await expect.poll(async () => Math.round((await layoutBox(chat)).width)).toBe(Math.round(dragged.width));

  await toggle.click();
  await expect(groupStrips).toHaveCount(0);
  await openAgentPage(page, 'plans', 'third-page', 'third.html');
  await expect.poll(() => tabNames(groupStrips)).toEqual(['plan.html', 'notes.html', 'third.html']);
});

test('with an approval open the divider is drawn full height and drags; the toggle closes both', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { notifySnapshot: sessionApprovalsSnapshot(), initialConfig: { todosEnabled: false } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await page.getByTestId('session-approvals-button').click();
  const overlay = page.getByTestId('session-approval-overlay');
  await expect(overlay).toBeVisible();
  const stage = await layoutBox(page.locator('[data-expand-stage] [data-focus-region="main"]'));
  const before = await layoutBox(overlay);
  expect(before.y).toBe(stage.y);
  expect(before.height).toBe(stage.height);
  const line = await overlay.evaluate(element => { const style = getComputedStyle(element); return { width: style.borderLeftWidth, color: style.borderLeftColor }; });
  expect(line).toEqual({ width: '1px', color: 'rgba(128, 128, 128, 0.35)' });
  // Grabbed on the approval's own side of the line.
  await page.mouse.move(before.x + 2, before.y + 400);
  await page.mouse.down();
  await page.mouse.move(before.x + 102, before.y + 400, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await layoutBox(overlay)).x - before.x)).toBeGreaterThan(90);
  await page.getByRole('button', { name: 'Close split', exact: true }).and(page.locator('[aria-expanded]')).click();
  await expect(overlay).toHaveCount(0);
  await expect(page.locator('.panel-group-tab-bar')).toHaveCount(0);
});

test('the tab rows are one band: same height, colour and centre line in the split and an approval, with no fill on the open tab', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { notifySnapshot: sessionApprovalsSnapshot(), initialConfig: { todosEnabled: false } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await openAgentPage(page, 'plans', 'plan-page', 'plan.html');
  const strips = page.locator('.panel-group-tab-bar');
  await expect(strips).toHaveCount(1);
  const measure = (row: Locator) => row.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const centre = (part: Element) => { const box = part.getBoundingClientRect(); return box.top + box.height / 2 - rect.top; };
    const parts = [...element.querySelectorAll('svg, [data-testid="approval-pager"], [role="tab"] span, [role="tab"] ~ span span')].filter(part => part.getBoundingClientRect().height > 0);
    const tab = element.querySelector('[role="tab"][aria-selected="true"]')!;
    const style = getComputedStyle(tab);
    return { top: rect.top, height: rect.height, background: getComputedStyle(element).backgroundColor, off: Math.max(...parts.map(part => Math.abs(centre(part) - rect.height / 2))), parts: parts.length,
      fill: style.backgroundColor, underline: style.boxShadow.endsWith(' 0px -2px 0px 0px inset') };
  });
  const chatTop = (await layoutBox(conversation(page))).y;
  const side = await measure(strips);
  await page.getByTestId('session-approvals-button').click();
  const approval = await measure(page.getByTestId('approval-column-header'));
  const content = await page.getByTestId('approval-column').evaluate(element => getComputedStyle(element).backgroundColor);
  for (const row of [side, approval]) {
    expect(row).toMatchObject({ top: chatTop, height: 38, background: side.background, fill: 'rgba(0, 0, 0, 0)', underline: true });
    expect(row.parts).toBeGreaterThan(2);
    expect(row.off).toBeLessThanOrEqual(0.5);
  }
  expect(side.background).not.toBe(content);
});

/** Shows "Other work" with nothing on its right side, held open by a page in "Plan demo". */
async function openEmptySide(page: Page, options: Parameters<typeof installSessionsFixture>[3] = {}): Promise<Locator> {
  const now = new Date(0).toISOString();
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', now), sessionFixture('other', 'Other work', '', '', now)], [], {
    ...options, initialConfig: { todosEnabled: false, ...options.initialConfig },
  });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await openAgentPage(page, 'plans', 'plan-page', 'plan.html');
  await expect(page.locator('.panel-group-tab-bar')).toHaveCount(1);
  await page.getByTestId('orchestration-session-other').click();
  const side = page.getByTestId('held-split-placeholder');
  await expect(side).toBeVisible();
  // An opening Session's terminal takes focus last, from a button focused before it.
  await expect(page.locator('[data-panel-group-id] .xterm-helper-textarea').first()).toBeFocused();
  return side;
}

for (const [name, command] of [['Browser', undefined], ['Terminal', undefined], ['Codex', 'codex']] as const) {
  test(`the empty right side: ${name} opens one tab there, even on a double click`, async ({ page }) => {
    const side = await openEmptySide(page);
    if (command) {
      await side.getByRole('button', { name: 'Agent', exact: true }).click();
      await page.getByRole('menuitem', { name }).dblclick();
    } else await side.getByRole('button', { name, exact: true }).dblclick();
    const strips = page.locator('.panel-group-tab-bar');
    await expect.poll(() => tabNames(strips)).toEqual([expect.stringContaining(name)]);
    await expect(conversation(page)).toBeVisible();
    await expect(side).toHaveCount(0);
    const creates = await page.evaluate(() => {
      // SAFETY: installElectronApiMock adds this control before the app loads.
      const mockWindow = window as typeof window & { __paneTestElectronMock: { getPanelCreates: () => ToolPanel[] } };
      return JSON.stringify(mockWindow.__paneTestElectronMock.getPanelCreates());
    });
    expect(creates.match(/"id":/g)).toHaveLength(1);
    if (command) expect(creates).toContain(`"initialCommand":"${command}`);
  });
}

test('the empty right side: its buttons show their names and its agents are those of the "+" menu', async ({ page }) => {
  const side = await openEmptySide(page);
  await side.getByRole('button', { name: 'Browser', exact: true }).hover();
  await expect(page.getByRole('tooltip')).toHaveText('Browser');
  await sideStrip(page).getByRole('button', { name: 'Add tool' }).click();
  const all = await page.getByRole('menuitem').allInnerTexts();
  await page.keyboard.press('Escape');
  await side.getByRole('button', { name: 'Terminal', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('tooltip')).toHaveText('Agent');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem').first()).toBeFocused();
  expect(await page.getByRole('menuitem').allInnerTexts()).toEqual(all.filter(name => !['Notes', 'Terminal', 'Browser'].includes(name)));
});

test('the empty right side: the quote changes after midnight, and a view-only connection keeps it without the tools', async ({ page }) => {
  await page.clock.install({ time: new Date(2026, 11, 23, 23, 58) });
  const side = await openEmptySide(page);
  const quote = side.getByRole('blockquote');
  const before = await quote.innerText();
  await page.clock.runFor(60_000);
  await expect(quote).toHaveText(before);
  await page.clock.runFor(120_000);
  await expect(quote).not.toHaveText(before);
  await page.evaluate(() => {
    // SAFETY: installElectronApiMock adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { setConnectionState: (state: { mode: 'remote'; status: 'connected'; access: 'read' }) => void } };
    mockWindow.__paneTestElectronMock.setConnectionState({ mode: 'remote', status: 'connected', access: 'read' });
  });
  await expect(side.getByRole('button', { name: 'Browser', exact: true })).toHaveCount(0);
  await expect(quote).toBeVisible();
});

test('the empty right side: the arrows go through every quote and nothing but the words moves', async ({ page }) => {
  // The tallest quotes are in the narrowest split.
  await page.setViewportSize({ width: 900, height: 720 });
  const side = await openEmptySide(page);
  const quote = side.getByRole('blockquote');
  const first = await quote.innerText();
  await side.getByRole('button', { name: 'Previous quote' }).focus();
  await page.keyboard.press('Enter');
  await expect(quote).not.toHaveText(first);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(side.getByRole('button', { name: 'Next quote' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(quote).toHaveText(first);

  const seen = await side.evaluate(async element => {
    const places = new Set<string>();
    const texts = new Set<string>();
    const next = element.querySelector<HTMLButtonElement>('[aria-label="Next quote"]')!;
    do {
      texts.add(element.querySelector('blockquote')!.textContent!);
      places.add(JSON.stringify([...element.querySelectorAll('button')].map(button => { const { x, y } = button.getBoundingClientRect(); return [x, y]; })));
      if (element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth) places.add('overflows');
      next.click();
      await new Promise(requestAnimationFrame);
    } while (!texts.has(element.querySelector('blockquote')!.textContent!));
    return { places: [...places], texts: texts.size };
  });
  expect(seen).toEqual({ places: [expect.any(String)], texts: QUOTES.length });
  await expect(quote).toHaveText(first);
});

test('the empty right side: the name opens the person’s X page like any other link', async ({ page }) => {
  await page.clock.install({ time: new Date(2026, 11, 23, 12) });
  const side = await openEmptySide(page, { initialConfig: { browser: { ...DEFAULT_BROWSER_SETTINGS, openLinksIn: 'system' } } });
  const { who, handle } = quoteForDay(new Date(2026, 11, 23, 12).getTime());
  const link = side.getByRole('link', { name: `${who} on X` });
  await expect(link).toHaveAttribute('href', `https://x.com/${handle}`);
  await page.evaluate(() => {
    window.qaOpened = [];
    window.electronAPI.openExternal = url => { window.qaOpened.push(url); return Promise.resolve({ success: true }); };
  });
  await link.click();
  await expect.poll(() => page.evaluate(() => window.qaOpened)).toEqual([`https://x.com/${handle}`]);
});

test('the empty right side: waiting approvals take the quote’s place, and the button opens the first', async ({ page }) => {
  // The newest opens first.
  const now = Date.now();
  const item = (id: string, title: string, createdAt: number): NotifyItem => ({
    id, ui: 'options', title, state: 'waiting', createdAt, choices: [{ label: 'Yes' }, { label: 'No' }],
    source: { name: 'Other work', agent: 'Claude', session: { id: 'other', name: 'Other work' } },
  });
  const side = await openEmptySide(page, {
    notifySnapshot: {
      settings: { ...DEFAULT_NOTIFY_SETTINGS }, items: [item('q-banner', 'Which photo goes on the banner?', now - 60_000), item('q-email', 'Send the email?', now - 120_000)], queue: ['q-banner', 'q-email'],
      hidden: [], strip: null, stripSurface: 'pane', pausedUntil: null, shortcutRegistered: true, showOutsideSupported: true,
      instructionFiles: [], firstRun: false, cardsOn: { kind: 'any' }, thisMachine: { id: '6f1c2a40-0000-4000-8000-00000000mac1', name: 'studio' },
    },
  });
  await expect(side.getByRole('blockquote')).toHaveCount(0);
  await side.getByRole('button', { name: '2 approvals waiting' }).click();
  const column = page.getByTestId('session-approval-overlay');
  await expect(column).toBeVisible();
  await expect(column).toContainText('Which photo goes on the banner?');
});

/** Opens a Session with a Browser tab and an agent's pages beside its conversation. */
async function openSplitSession(page: Page, key: string, pages: string[]): Promise<{ groupStrips: Locator; stages: Locator }> {
  await page.getByTestId(`orchestration-session-${key}`).click();
  await expect(addToolButton(page)).toBeEnabled();
  await addToolButton(page).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Browser' }).click();
  await expect(sideStrip(page).getByRole('tab', { name: 'Browser' })).toHaveAttribute('aria-selected', 'true');
  for (const title of pages) await openAgentPage(page, key, title.replace('.html', '-page'), title);
  await expect(sideStrip(page).getByRole('tab')).toHaveCount(pages.length + 1);
  return { groupStrips: sideStrip(page), stages: page.locator('.pane-chat-shell [role="tabpanel"]:visible') };
}

async function tabNames(strip: Locator): Promise<string[]> {
  return strip.getByRole('tab').evaluateAll(tabs => tabs.map(tab => tab.getAttribute('aria-label') ?? ''));
}

/** Drops the Browser tab at the bottom of the right side, so that side has two groups: the pages, and the Browser below. */
async function splitSideBelow(page: Page, groupStrips: Locator, stages: Locator): Promise<void> {
  const side = await layoutBox(stages.nth(1));
  expect(await dragTab(page, groupStrips.getByRole('tab', { name: 'Browser' }), [{ x: side.x + side.width / 2, y: side.y + side.height - 12 }])).toEqual([true]);
  await expect(groupStrips).toHaveCount(2);
}

test('dragging a Session tab onto the split below it moves it there and survives leaving the Session', async ({ page }) => {
  await installSessionsFixture(page, [
    sessionFixture('movetab', 'Move tab demo', '', '', '2026-09-16T12:00:00.000Z'),
    sessionFixture('elsewhere', 'Elsewhere', '', '', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  const { groupStrips, stages } = await openSplitSession(page, 'movetab', ['plan.html', 'notes.html']);
  await splitSideBelow(page, groupStrips, stages);

  const accepted = await dragTab(page, groupStrips.nth(0).getByRole('tab', { name: 'plan.html' }), [pointIn(await layoutBox(stages.nth(2)))]);
  expect(accepted).toEqual([true]);
  await expect(groupStrips.nth(1).getByRole('tab', { name: 'plan.html' })).toHaveAttribute('aria-selected', 'true');
  expect(await tabNames(groupStrips.nth(1))).toEqual(['Browser', 'plan.html']);
  expect(await tabNames(groupStrips.nth(0))).toEqual(['notes.html']);
  await expect(groupStrips.nth(0).getByRole('tab')).toHaveAttribute('aria-selected', 'true');

  // Leaving flushes the layout; coming back shows the tab where it was dropped.
  await page.getByTestId('orchestration-session-elsewhere').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Elsewhere', exact: true })).toBeAttached();
  await page.getByTestId('orchestration-session-movetab').click();
  await expect(groupStrips).toHaveCount(2);
  expect(await tabNames(groupStrips.nth(0))).toEqual(['notes.html']);
  expect(await tabNames(groupStrips.nth(1))).toEqual(['Browser', 'plan.html']);
});

test('a Session tab dropped on a strip lands at the marked slot, and reorders within its own strip', async ({ page }) => {
  // Wide enough for the strip's three tabs to fit without scrolling.
  await page.setViewportSize({ width: 1800, height: 900 });
  await installSessionsFixture(page, [sessionFixture('striptab', 'Strip demo', '', '', new Date(0).toISOString())]);
  await gotoApp(page);
  const { groupStrips, stages } = await openSplitSession(page, 'striptab', ['one.html', 'two.html']);
  await splitSideBelow(page, groupStrips, stages);
  const top = groupStrips.nth(0);
  expect(await tabNames(top)).toEqual(['one.html', 'two.html']);

  // The left half of a tab inserts before it. Its own group empties, so the side is one group again.
  const two = await layoutBox(top.getByRole('tab', { name: 'two.html' }));
  expect(await dragTab(page, groupStrips.nth(1).getByRole('tab', { name: 'Browser' }), [{ x: two.x + 6, y: two.y + two.height / 2 }])).toEqual([true]);
  await expect(groupStrips).toHaveCount(1);
  expect(await tabNames(top)).toEqual(['one.html', 'Browser', 'two.html']);
  await expect(top.getByRole('tab', { name: 'Browser' })).toHaveAttribute('aria-selected', 'true');

  // The empty space after the last tab appends.
  const last = await layoutBox(top.getByRole('tab', { name: 'two.html' }));
  expect(await dragTab(page, top.getByRole('tab', { name: 'Browser' }), [{ x: last.x + last.width + 8, y: last.y + last.height / 2 }])).toEqual([true]);
  expect(await tabNames(top)).toEqual(['one.html', 'two.html', 'Browser']);

  // Past the second tab's midpoint reorders without splitting.
  const second = await layoutBox(top.getByRole('tab', { name: 'two.html' }));
  expect(await dragTab(page, top.getByRole('tab', { name: 'one.html' }), [{ x: second.x + second.width - 6, y: second.y + second.height / 2 }])).toEqual([true]);
  expect(await tabNames(top)).toEqual(['two.html', 'one.html', 'Browser']);
  await expect(groupStrips).toHaveCount(1);
});

test('a group\'s only tab dropped on its own stage changes nothing, and emptying the right side keeps it open', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('emptytab', 'Empty group demo', '', '', new Date(0).toISOString())]);
  await gotoApp(page);
  const { groupStrips, stages } = await openSplitSession(page, 'emptytab', []);
  await dragTab(page, groupStrips.getByRole('tab', { name: 'Browser' }), [pointIn(await layoutBox(stages.nth(1)), 'left')]);
  await expect(groupStrips).toHaveCount(1);
  expect(await tabNames(groupStrips)).toEqual(['Browser']);

  await groupStrips.getByRole('button', { name: 'Close Browser' }).click();
  await expect(page.getByTestId('held-split-placeholder')).toBeVisible();
  await expect(conversation(page)).toBeVisible();
  await page.getByRole('button', { name: 'Close split', exact: true }).click();
  await expectChatAlone(page);
});

test('a cancelled Session tab drag leaves the layout and the stage as they were', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('canceltab', 'Cancel demo', '', '', new Date(0).toISOString())]);
  await gotoApp(page);
  const { groupStrips, stages } = await openSplitSession(page, 'canceltab', ['plan.html']);
  const browserTab = groupStrips.getByRole('tab', { name: 'Browser' });
  const rightStage = await layoutBox(stages.nth(1));

  // Hovered, then released without a drop: only dragend arrives.
  expect(await dragTab(page, browserTab, [pointIn(rightStage, 'right')], { drop: false })).toEqual([true]);
  await expect(groupStrips).toHaveCount(1);
  expect(await tabNames(groupStrips)).toEqual(['Browser', 'plan.html']);
  // No drop target is left mounted: the stage takes clicks again and refuses a stray dragover.
  const stray = await page.evaluate(({ x, y }) => {
    const over = document.elementFromPoint(x, y);
    return over ? !over.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x, clientY: y })) : null;
  }, pointIn(rightStage));
  expect(stray).toBe(false);
  await expect(browserTab.locator('xpath=ancestor-or-self::*[@draggable="true"][1]')).not.toHaveClass(/opacity-50/);
});

test('a tab dragged over a tiled neighbour Session is refused there and moves nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('alpha', 'Alpha', 'Alpha goal.', 'Alpha context.', '2026-09-16T12:00:00.000Z'),
    sessionFixture('beta', 'Beta', 'Beta goal.', 'Beta context.', '2026-09-16T12:01:00.000Z'),
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-alpha').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toBeAttached();
  const tileLayout = await layoutBox(page.getByTestId('session-tile-layout'));
  await dragSessionOntoTile(page, 'orchestration-session-beta', { x: tileLayout.x + tileLayout.width - 20, y: tileLayout.y + tileLayout.height / 2 });
  const tiles = page.getByTestId('session-tile-header');
  await expect(tiles).toHaveCount(2);
  // Each tile is split: its conversation, and a page beside it.
  await openAgentPage(page, 'alpha', 'alpha-page', 'alpha.html');
  await openAgentPage(page, 'beta', 'beta-page', 'beta.html');
  const [alpha, beta] = [page.locator('[data-session-content-id]').nth(0), page.locator('[data-session-content-id]').nth(1)];
  const [alphaStrips, betaStrips] = [alpha.locator('.panel-group-tab-bar'), beta.locator('.panel-group-tab-bar')];
  await expect(alphaStrips).toHaveCount(1);
  await expect(betaStrips).toHaveCount(1);

  // The drag is live over Alpha's own right side, but Beta's stage and strip both
  // refuse Alpha's tab: no target there, and nothing moves.
  const alphaStage = await layoutBox(alpha.locator('[role="tabpanel"]:visible').nth(1));
  const betaStage = await layoutBox(beta.locator('[role="tabpanel"]:visible').nth(1));
  const betaTab = await layoutBox(betaStrips.getByRole('tab'));
  const accepted = await dragTab(page, alphaStrips.getByRole('tab'), [
    pointIn(alphaStage), pointIn(betaStage, 'right'), pointIn(betaStage), { x: betaTab.x + betaTab.width + 8, y: betaTab.y + betaTab.height / 2 },
  ]);
  expect(accepted).toEqual([true, false, false, false]);
  expect(await tabNames(alphaStrips)).toEqual(['alpha.html']);
  expect(await tabNames(betaStrips)).toEqual(['beta.html']);
  await expect(tiles).toHaveCount(2);
});

/** "Plan demo" with its agent in a chat tab. */
const chatAgent: JsonObject = { id: '__orchestration_panel_plans_claude', sessionId: '__orchestration_session_plansterminal__', type: 'chat', title: 'Plan demo · Claude Code',
  state: { isActive: true, hasBeenViewed: true, customState: { agent: 'claude', launch: { kind: 'new' }, cwd: '/tmp/pane-fixtures', status: 'idle', orchestrationSessionId: 'plans' } },
  metadata: { createdAt: new Date(0).toISOString(), lastActiveAt: new Date(0).toISOString(), position: 0 } };

/** The same agent in a terminal tab, as the host lists it. */
const terminalAgent: JsonObject = { ...chatAgent, type: 'terminal', state: { isActive: true, hasBeenViewed: true, customState: { isInitialized: true, isCliPanel: true, agentType: 'claude' } } };

test('a saved layout with tabs beside the conversation moves them to the right and opens that side once', async ({ page }) => {
  const chatId = '__orchestration_panel_plans_claude';
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], {
    initialPanels: [savedPage('plans', 'plan-page', 'plan.html'), savedPage('plans', 'notes-page', 'notes.html')],
    initialLayout: { version: 1, root: { type: 'group', id: 'g1', panelIds: ['plan-page', chatId, 'notes-page'], activePanelId: 'notes-page' }, focusedGroupId: 'g1' },
    rememberPaneLayouts: true, initialConfig: { todosEnabled: false },
  });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expect.poll(() => tabNames(sideStrip(page))).toEqual(['plan.html', 'notes.html']);
  await expect(sideStrip(page).getByRole('tab', { name: 'notes.html' })).toHaveAttribute('aria-selected', 'true');
  await expect(conversation(page)).toBeVisible();

  // Closed by the person, that side stays closed: nothing moves a second time.
  const saved = () => page.evaluate(() => window.localStorage.getItem('__pane_test_pane_layouts__'));
  await expect.poll(saved).toContain('plan-page');
  await page.getByRole('button', { name: 'Close split', exact: true }).click();
  await expectChatAlone(page);
  // Layouts save 300 ms after a change: this one once focus is back with the conversation.
  await expect.poll(saved).toContain('"focusedGroupId":"g1"');
  const before = await saved();
  await page.reload();
  await page.getByTestId('orchestration-session-plans').click();
  await expectChatAlone(page);
  await page.waitForTimeout(500);
  expect(await saved()).toBe(before);
  await page.getByRole('button', { name: 'Open split', exact: true }).click();
  await expect.poll(() => tabNames(sideStrip(page))).toEqual(['plan.html', 'notes.html']);
});

/** A tab as the host announces one: made in the background, or with `split` a page to show beside the chat. */
const announceTab = (page: Page, id: string, split = false) => page.evaluate(({ id, split }) => {
  // SAFETY: installElectronApiMock adds this control before the app loads.
  const mock = (window as typeof window & { __paneTestElectronMock: { emitPanelCreated: (panel: JsonObject) => void } }).__paneTestElectronMock;
  const now = new Date(0).toISOString();
  mock.emitPanelCreated({ id, sessionId: '__orchestration_session_plansterminal__', type: 'browser', title: id,
    state: { isActive: false, hasBeenViewed: false, customState: { currentUrl: 'about:blank' } },
    metadata: { createdAt: now, lastActiveAt: now, position: 6, openedBy: { source: 'agent' }, ...(split && { openPlacement: 'split' }) } });
}, { id, split });

/** "Plan demo" with one page on its right side, which the person has closed. */
async function openWithSideClosed(page: Page): Promise<void> {
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString()), sessionFixture('other', 'Other', '', '', new Date(0).toISOString())], [], {
    initialPanels: [savedPage('plans', 'plan-page', 'plan.html')],
    initialLayout: { version: 1, focusedGroupId: 'g1', root: { type: 'split', id: 's1', direction: 'row', sizes: [50, 50], children: [
      { type: 'group', id: 'g1', panelIds: ['__orchestration_panel_plans_claude'], activePanelId: '__orchestration_panel_plans_claude' },
      { type: 'group', id: 'g2', panelIds: ['plan-page'], activePanelId: 'plan-page' },
    ] } },
    rememberPaneLayouts: true, initialConfig: { todosEnabled: false },
  });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await page.getByRole('button', { name: 'Close split', exact: true }).click();
  await expectChatAlone(page);
}

/** The tab is saved as placed on the right, and that side is still closed. */
async function expectPlacedUnseen(page: Page, id: string): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem('__pane_test_pane_layouts__'))).toContain(id);
  await expectChatAlone(page);
}

test('tabs an agent makes in the background leave a closed right side closed, each time', async ({ page }) => {
  await openWithSideClosed(page);
  await announceTab(page, 'first-run');
  await expectPlacedUnseen(page, 'first-run');
  await announceTab(page, 'second-run');
  await expectPlacedUnseen(page, 'second-run');
  // They are there, behind the tab the person left showing, once the person opens it.
  await page.getByRole('button', { name: 'Open split', exact: true }).click();
  await expect.poll(() => tabNames(sideStrip(page))).toEqual(['plan.html', 'first-run', 'second-run']);
  await expect(sideStrip(page).getByRole('tab', { name: 'plan.html' })).toHaveAttribute('aria-selected', 'true');
});

for (const split of [false, true]) {
  test(`${split ? 'a page to show, opened' : 'a background tab made'} while another Session is on screen ${split ? 'opens' : 'leaves'} the closed right side ${split ? 'on the way back' : 'closed'}`, async ({ page }) => {
    await openWithSideClosed(page);
    await page.getByTestId('orchestration-session-other').click();
    await expect(page.locator('[data-session-content-id]:visible')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1, name: 'Other', exact: true })).toBeAttached();
    await announceTab(page, 'made-away', split);
    await expectChatAlone(page);
    await page.getByTestId('orchestration-session-plans').click();
    if (split) await expect.poll(() => tabNames(sideStrip(page))).toEqual(['plan.html', 'made-away']);
    else await expectPlacedUnseen(page, 'made-away');
  });
}

test('a page an agent opens without focus, and a tab the person adds, still open a closed right side', async ({ page }) => {
  await openWithSideClosed(page);
  await announceTab(page, 'report-page', true);
  await expect.poll(() => tabNames(sideStrip(page))).toEqual(['plan.html', 'report-page']);
  await page.getByRole('button', { name: 'Close split', exact: true }).click();
  await expectChatAlone(page);
  await addToolButton(page).click();
  await page.getByRole('menuitem', { name: 'Browser', exact: true }).click();
  await expect(sideStrip(page).getByRole('tab', { name: 'Browser' })).toHaveAttribute('aria-selected', 'true');
});

test('a saved layout with a tab beside the conversation opens a right side that was closed, once', async ({ page }) => {
  await page.addInitScript(() => { if (!window.localStorage.getItem('pane-session-split')) window.localStorage.setItem('pane-session-split', 'closed 0.5'); });
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], {
    initialPanels: [savedPage('plans', 'plan-page', 'plan.html')],
    initialLayout: { version: 1, root: { type: 'group', id: 'g1', panelIds: ['__orchestration_panel_plans_claude', 'plan-page'], activePanelId: 'plan-page' }, focusedGroupId: 'g1' },
    rememberPaneLayouts: true, initialConfig: { todosEnabled: false },
  });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expect.poll(() => tabNames(sideStrip(page))).toEqual(['plan.html']);
  await page.getByRole('button', { name: 'Close split', exact: true }).click();
  await expectPlacedUnseen(page, 'plan-page');
  await page.reload();
  await page.getByTestId('orchestration-session-plans').click();
  await expectChatAlone(page);
});

test('a file opened from the chat opens a closed right side, and the conversation stays', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], {
    initialPanels: [chatAgent], initialConfig: { todosEnabled: false },
    chatMessages: { '__orchestration_panel_plans_claude': [{ id: 'm1', role: 'user', text: 'Read @notes.txt first' }] },
  });
  await page.addInitScript(() => {
    const invoke = window.electronAPI.invoke;
    window.electronAPI.invoke = (channel, ...args) => channel === 'file:exists' ? Promise.resolve(true) : invoke(channel, ...args);
  });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expectChatAlone(page);
  await conversation(page).getByRole('button', { name: 'notes.txt' }).click();
  await expect(sideStrip(page).getByRole('tab', { name: 'notes.txt', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(conversation(page)).toBeVisible();
  // Closed again, the same link opens it on the tab it already has.
  await page.getByRole('button', { name: 'Close split', exact: true }).click();
  await expectChatAlone(page);
  await conversation(page).getByRole('button', { name: 'notes.txt' }).click();
  await expect.poll(() => tabNames(sideStrip(page))).toEqual(['notes.txt']);
});

test('the Session\'s name in the title bar opens its conversation\'s menu, and a double-click still renames', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' }));
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], {
    initialPanels: [chatAgent], initialConfig: { todosEnabled: false, sessionProfilesEnabled: true },
  });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expectChatAlone(page);
  const name = page.getByTestId('window-title-bar-name');
  const menu = page.getByRole('menu', { name: 'Plan demo actions' });
  for (const button of ['left', 'right'] as const) {
    await name.click({ button });
    await expect(menu.getByRole('menuitem', { name: 'Copy conversation' })).toBeVisible();
    // Nothing that makes no sense for a chat that can't close or move.
    await expect(menu.getByRole('menuitem', { name: /Close|Rename|Switch to chat/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  }
  await name.dblclick();
  await expect(page.getByRole('dialog', { name: 'Rename Session' }).getByRole('textbox')).toHaveValue('Plan demo');
  await expect(menu).toHaveCount(0);
});

test('without a Pane title bar the Session\'s name, "+" and split sit in one row above the chat', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Linux x86_64' }));
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { initialPanels: [chatAgent], initialConfig: { todosEnabled: false } });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expect(page.getByTestId('window-title-bar')).toHaveCount(0);
  await expectChatAlone(page);
  const row = page.getByTestId('session-chat-bar');
  const [bar, chat] = [await layoutBox(row), await layoutBox(conversation(page))];
  expect(bar.height).toBe(38);
  expect(chat.y).toBe(bar.y + bar.height);
  await expect(row.getByRole('button', { name: 'Add tool', exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Session settings', exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'Plan demo', exact: true }).click();
  await expect(page.getByRole('menu', { name: 'Plan demo actions' })).toBeVisible();
  await page.keyboard.press('Escape');
  await row.getByRole('button', { name: 'Open split', exact: true }).click();
  await expect(addToolButton(page)).toHaveCount(1);
  await expect(sideStrip(page).getByRole('button', { name: 'Add tool', exact: true })).toBeVisible();
});

test('a tiled Session has one header row, with its name, "+" and close, and no tab row over its chat', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const now = new Date(0).toISOString();
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', now), sessionFixture('beta', 'Beta', '', '', now)], [], { initialPanels: [terminalAgent], initialConfig: { todosEnabled: false } });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-plans').click();
  const stage = await layoutBox(page.getByTestId('session-tile-layout'));
  await dragSessionOntoTile(page, 'orchestration-session-beta', { x: stage.x + stage.width - 20, y: stage.y + stage.height / 2 });
  const headers = page.getByTestId('session-tile-header');
  await expect(headers).toHaveCount(2);
  await expect(page.getByTestId('session-chat-bar')).toHaveCount(0);
  for (const [index, name] of ['Plan demo', 'Beta'].entries()) {
    const header = headers.nth(index);
    await expect(header.getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(header.getByRole('button', { name: `Stop tiling ${name}` })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Add tool', exact: true })).toBeVisible();
    const [box, chat] = [await layoutBox(header), await layoutBox(conversation(page).nth(index))];
    expect(chat.y).toBe(box.y + box.height);
  }
  // Its name opens the menu, which can pause an agent in a terminal.
  await headers.first().getByRole('button', { name: 'Plan demo', exact: true }).click();
  await expect(page.getByRole('menu', { name: 'Plan demo actions' }).getByRole('menuitem', { name: 'Pause agent' })).toBeVisible();
  await page.keyboard.press('Escape');
  // Its "+" opens a tab beside its own chat, and moves into that tab row.
  await headers.first().getByRole('button', { name: 'Add tool', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Browser' }).click();
  await expect.poll(() => tabNames(sideStrip(page))).toEqual(['Browser']);
  await expect(headers.first().getByRole('button', { name: 'Add tool', exact: true })).toHaveCount(0);
});

for (const moved of [false, true]) {
  test(`Switch to chat that can't finish loses neither tab: the one that isn't the conversation is on the right (the Session ${moved ? 'moved' : 'did not move'} to the chat)`, async ({ page }) => {
    const chat = { ...chatAgent, id: 'switched-chat', title: 'Plan demo, switched', metadata: { createdAt: new Date(0).toISOString(), lastActiveAt: new Date(0).toISOString(), position: 0, replacesPanelId: '__orchestration_panel_plans_claude' } };
    await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { initialPanels: [terminalAgent], initialConfig: { todosEnabled: false, chatTabsEnabled: true } });
    await page.addInitScript(({ chat, moved }) => {
      let adopted = false;
      type Session = { panelIds: JsonObject };
      type Answer = { data: { session: Session; sessions: Session[] } };
      const onChat = (session: Session) => ({ ...session, panelIds: { ...session.panelIds, claude: chat.id } });
      // SAFETY: the Session fixture serves these two reads with `data` of these shapes.
      const sessions = (window as typeof window & { electronAPI: { orchestrationSessions: Record<'get' | 'list', (input: JsonValue) => Promise<Answer>> } }).electronAPI.orchestrationSessions;
      const { get, list } = sessions;
      sessions.get = async input => {
        const answer = await get(input);
        return adopted ? { ...answer, data: { ...answer.data, panel: chat, session: onChat(answer.data.session) } } : answer;
      };
      sessions.list = async input => {
        const answer = await list(input);
        return adopted ? { ...answer, data: { ...answer.data, sessions: answer.data.sessions.map(onChat) } } : answer;
      };
      const view = { panelId: chat.id, agent: 'claude', generation: 1, status: 'idle', canAttachImages: false, controls: [], commands: [], permissions: [], questions: [], queue: [], messageCount: 0,
        transcript: { panelId: chat.id, generation: 1, revision: 0, start: 0, messages: [] } };
      Object.assign(window.electronAPI, { chatTab: {
        agents: async () => [{ id: 'claude', label: 'Claude Code', icon: 'claude', source: 'config', installed: true, fullAccess: 'agent', switchFromTerminal: { ok: true } }],
        get: async () => view, history: async () => [], conversations: async () => [], files: async () => [], receipt: async () => undefined,
        onEvent: () => () => undefined, onState: () => () => undefined,
        switch: async () => {
          // SAFETY: the fixtures add these controls before the app loads.
          const mock = (window as typeof window & { __paneTestElectronMock: { emitPanelCreated: (panel: JsonObject) => void; emitOrchestrationChanged: () => void } }).__paneTestElectronMock;
          mock.emitPanelCreated(chat);
          adopted = moved;
          if (moved) mock.emitOrchestrationChanged();
          return { panelId: chat.id, terminalKept: true, outcome: 'known', reason: 'The other tab could not be closed.' };
        },
      } });
    }, { chat, moved });
    await gotoApp(page);
    await page.getByTestId('orchestration-session-plans').click();
    await expectChatAlone(page);
    await page.getByRole('button', { name: 'Plan demo', exact: true }).last().click();
    await page.getByRole('menuitem', { name: 'Switch to chat…' }).click();
    await page.getByRole('dialog', { name: 'Switch to chat' }).getByRole('button', { name: 'Switch to chat' }).click();
    await expect(page.getByText('Both tabs stayed open')).toBeVisible();
    await page.keyboard.press('Escape');
    const [left, right] = moved ? ['Plan demo, switched', 'Plan demo · Claude Code'] : ['Plan demo · Claude Code', 'Plan demo, switched'];
    await expect(page.locator('[data-panel-group-id]').first().getByRole('tabpanel', { name: left })).toBeVisible();
    await expect.poll(() => tabNames(sideStrip(page))).toEqual([right]);
  });
}

/** The base mock's machine controls (T-45): another machine's events, navigation memory and host switches. */
type MachinesMock = {
  emitMachineEvent: (event: JsonObject, reads?: Record<string, Record<string, JsonObject | null>>) => void;
  getNavigationMemory: (hostId: string | null) => JsonObject | null;
  emitNotifySnapshot: (snapshot: NotifySnapshot) => void;
  emitRemoteDaemonResyncRequested: (event: { hostChanged: boolean }) => void;
};
const machinesMock = (page: Page) => page.evaluateHandle(() => {
  // SAFETY: installElectronApiMock defines this test-only object before the app loads.
  return (window as typeof window & { __paneTestElectronMock: MachinesMock }).__paneTestElectronMock;
});

for (const neighbour of ['terminal', 'chat'] as const) {
  test(`Enter on a highlighted sidebar Session opens that Session, not the first tile's, while Sessions are tiled (T-45, neighbour shows a ${neighbour})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const now = new Date(0).toISOString();
    // Alpha's tile shows a chat in the second case: its message box is the first one on screen.
    const alphaChat = { id: '__orchestration_panel_alpha_claude', sessionId: '__orchestration_session_alphaterminal__', type: 'chat', title: 'Alpha · Claude Code',
      state: { isActive: true, hasBeenViewed: true, customState: { agent: 'claude', launch: { kind: 'new' }, cwd: '/tmp/pane-fixtures', status: 'idle', orchestrationSessionId: 'alpha' } },
      metadata: { createdAt: now, lastActiveAt: now, position: 0 } };
    const sessions = [
      ['delta', 'Delta'],
      ['gamma', 'Gamma'],
      ['epsilon', 'Epsilon'],
      ['alpha', 'Alpha'],
      ['zeta', 'Zeta'],
      ['beta', 'Beta'],
      ['eta', 'Eta'],
    ].map(([id, name], index) => sessionFixture(id, name, `${name} goal.`, '', `2026-09-16T12:0${index}:00.000Z`));
    await installSessionsFixture(page, sessions, [], neighbour === 'chat' ? { initialPanels: [alphaChat] } : {});
    await gotoApp(page);
    await dismissStartupDialogs(page);
    await expect.poll(() => listedSessions(page, 'orchestration-sessions-list'))
      .toEqual(['Delta', 'Gamma', 'Epsilon', 'Alpha', 'Zeta', 'Beta', 'Eta']);
    await page.getByTestId('orchestration-session-alpha').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toBeAttached();
    if (neighbour === 'chat') await expect(page.locator('[data-session-tile="alpha"] [data-chat-composer]')).toBeVisible();
    // Beta tiled beside Alpha, and focused: the right-hand tile is the one a new Session takes over.
    const tileLayout = await layoutBox(page.getByTestId('session-tile-layout'));
    await dragSessionOntoTile(page, 'orchestration-session-beta', { x: tileLayout.x + tileLayout.width - 20, y: tileLayout.y + tileLayout.height / 2 });
    await expect(page.getByTestId('session-tile-header')).toHaveCount(2);
    await expect(page.locator('[data-session-tile]').first()).toHaveAttribute('data-session-tile', 'alpha');
    await page.locator('[data-session-tile="beta"]').click({ position: { x: 40, y: 10 } });
    await expect(page.locator('[data-session-tile="beta"]')).toHaveAttribute('data-session-focused', 'true');
    await expect(page.locator('[data-session-tile="beta"] [data-panel-group-id]').first()).toBeVisible();

    // A real host answers over IPC: Gamma's workspace stays loading until the test lets it.
    await page.evaluate(() => {
      const api = window.electronAPI.orchestrationSessions;
      const get = api.get.bind(api);
      const released = new Promise<void>(resolve => { window.__releaseGamma = resolve; });
      api.get = async (selector) => {
        if (selector.sessionId === 'gamma') await released;
        return get(selector);
      };
    });

    // An opening terminal can take focus before Enter reaches the row. Wait for the row
    // to receive the click, then check separately which Session survives the focus handoff.
    const gamma = page.getByTestId('orchestration-session-gamma');
    await gamma.evaluate(row => row.addEventListener('click', () => row.setAttribute('data-enter-clicked', 'true'), { once: true }));
    await expect(async () => {
      await page.getByTestId('orchestration-session-delta').focus();
      await page.keyboard.press('j');
      await expect(gamma).toBeFocused({ timeout: 500 });
      await page.keyboard.press('Enter');
      await expect(gamma).toHaveAttribute('data-enter-clicked', 'true', { timeout: 500 });
    }).toPass();
    // Let the two-frame handoff finish while Gamma is still loading.
    await page.evaluate(() => new Promise<void>(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    }));
    await page.screenshot({ path: testInfo.outputPath('after-enter-while-loading.png') });
    const selected = page.locator('#orchestration-sessions-list [aria-current="page"]');
    expect(await selected.getAttribute('aria-label')).toBe('Open Session Gamma');

    const focusedTile = () => page.evaluate(() => document.activeElement?.closest('[data-session-tile]')?.getAttribute('data-session-tile') ?? null);
    await expect.poll(focusedTile).toBe('gamma');
    await page.waitForTimeout(400);
    expect(await focusedTile()).toBe('gamma');
    await expect(page.getByTestId('orchestration-session-gamma')).toHaveAttribute('aria-current', 'page');

    // Once Gamma's workspace shows, Gamma is still the selected Session and holds focus.
    await page.evaluate(() => window.__releaseGamma?.());
    await expect(page.locator('[data-session-tile="gamma"] [data-panel-group-id]').first()).toBeVisible();
    await expect(page.locator('[data-session-tile="gamma"]')).toHaveAttribute('data-session-focused', 'true');
    await expect.poll(focusedTile).toBe('gamma');
    await expect(page.getByTestId('orchestration-session-gamma')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('orchestration-session-alpha')).not.toHaveAttribute('aria-current', 'page');
  });
}

const allMachinesEnterCases = [
  { layout: 'single', origin: 'local' },
  { layout: 'single', origin: 'remote' },
  { layout: 'tiled', origin: 'local' },
  { layout: 'tiled', origin: 'remote' },
] as const;
for (const { layout, origin } of allMachinesEnterCases) test(`In All machines, Enter opens the highlighted ${origin} Session during updates (T-45, ${layout})`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const local = [
    sessionFixture('alpha', 'Alpha', 'Alpha goal.', '', '2026-09-16T12:00:00.000Z'),
    sessionFixture('beta', 'Beta', 'Beta goal.', '', '2026-09-16T12:01:00.000Z'),
    sessionFixture('gamma', 'Gamma', 'Gamma goal.', '', '2026-09-16T12:02:00.000Z'),
  ];
  const remote = [
    sessionFixture('rotate', 'Backup rotation', '', '', '2026-09-16T11:00:00.000Z'),
    sessionFixture('nightly', 'Nightly rebuild', '', '', '2026-09-16T11:30:00.000Z'),
  ];
  const lists = (sessions: UiSessionFixture[]) => ({
    'sessions:get-all-with-projects': { success: true, data: [] },
    'orchestration-sessions:list': { success: true, data: { sessions } },
    'panels:agent-statuses': { success: true, data: [] },
    'permission:getPending': { success: true, data: [] },
    'notify:remote-snapshot': null,
  });
  // The mock answers one Session list whichever machine the app is on, so build-box's Sessions are in it too.
  await installSessionsFixture(page, [...local, ...remote], [], {
    machines: {
      platform: 'darwin',
      workspaceAccess: { machineName: 'studio-mac' },
      machineConnections: {
        machines: [
          { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
          { id: 'build', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null },
        ],
        reads: { local: lists(local), build: lists([remote[0]]) },
      },
    },
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.evaluate(() => window.electronAPI.remoteDaemon.upsertConnectionProfile({
    id: 'build', label: 'build-box', baseUrl: 'https://build-box.tail1234.ts.net:8443', token: '', transport: 'http+sse',
    tailnetMachine: 'build-box', tailnetDomain: 'tail1234.ts.net',
  }));

  // Alpha shown; when tiled, Beta beside it with Beta's tile focused, as in the Sessions sidebar.
  await page.getByTestId('orchestration-session-alpha').click();
  await expect(page.locator('[data-session-tile="alpha"] [data-panel-group-id]').first()).toBeVisible();
  if (layout === 'tiled') {
    const tileLayout = await layoutBox(page.getByTestId('session-tile-layout'));
    await dragSessionOntoTile(page, 'orchestration-session-beta', { x: tileLayout.x + tileLayout.width - 20, y: tileLayout.y + tileLayout.height / 2 });
    await expect(page.getByTestId('session-tile-header')).toHaveCount(2);
    await expect(page.locator('[data-session-tile="beta"] [data-panel-group-id]').first()).toBeVisible();
    await page.locator('[data-session-tile="beta"]').click({ position: { x: 40, y: 10 } });
  }

  await page.getByRole('button', { name: /Switch machine$/ }).click();
  await page.getByRole('menuitemradio', { name: /All machines/ }).click();
  await expect(page.getByTestId('all-machines-sidebar')).toBeVisible();
  const row = (name: string, machine: string) => page.getByRole('button', { name: `Session ${name} on ${machine}`, exact: true });
  await expect(row('Backup rotation', 'build-box')).toBeVisible();

  // Gamma's workspace stays loading until the test lets it, as a real host's reply would.
  await page.evaluate(() => {
    const api = window.electronAPI.orchestrationSessions;
    const get = api.get.bind(api);
    const released = new Promise<void>(resolve => { window.__releaseGamma = resolve; });
    api.get = async (selector) => {
      if (selector.sessionId === 'gamma') await released;
      return get(selector);
    };
  });
  const mockApi = await machinesMock(page);
  // Wait for each machine's activity update before starting the churn.
  await mockApi.evaluate(api => {
    for (const [machineId, sessionId] of [['local', 'alpha'], ['build', 'rotate']]) {
      api.emitMachineEvent({ type: 'event', machineId, channel: 'orchestration-sessions:activity', args: [] }, {
        [machineId]: { 'orchestration-sessions:activity-list': { success: true, data: [{ sessionId, state: 'working', workingPanes: 1 }] } },
      });
    }
  });
  for (const key of ['local:alpha', 'build:rotate']) {
    await expect(page.locator(`[data-row-key="${key}"]`).getByTestId('session-activity-icon')).toHaveAttribute('data-state', 'working');
  }

  // Change both machines' statuses and let a new remote Session join the merged list.
  await mockApi.evaluate((api, { local, remote }) => {
    let tick = 0;
    setInterval(() => {
      tick += 1;
      for (const [machineId, sessions] of [['local', local], ['build', tick < 4 ? remote.slice(0, 1) : remote]] as const) {
        const activity = sessions.map(({ id }, index) => {
          const working = (tick + index) % 2 === 0;
          return { sessionId: id, state: working ? 'working' : 'idle', workingPanes: working ? 1 : 0 };
        });
        api.emitMachineEvent({ type: 'event', machineId, channel: 'orchestration-sessions:activity', args: [] }, {
          [machineId]: { 'orchestration-sessions:activity-list': { success: true, data: activity } },
        });
        if (machineId === 'build' && tick === 4) {
          api.emitMachineEvent({ type: 'event', machineId, channel: 'orchestration-sessions:changed', args: [] }, {
            build: { 'orchestration-sessions:list': { success: true, data: { sessions } } },
          });
        }
      }
    }, 150);
  }, { local, remote });

  const order = () => page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="all-machines-sidebar"] [data-sidebar-item]'))
    .map(element => element.getAttribute('aria-label') ?? ''));
  const walk = async (from: string, to: string) => {
    await expect(async () => {
      const labels = await order();
      const [start, end] = [labels.indexOf(from), labels.indexOf(to)];
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThanOrEqual(0);
      await page.getByRole('button', { name: from, exact: true }).focus();
      for (let step = 0; step < Math.abs(end - start); step += 1) await page.keyboard.press(end > start ? 'j' : 'k');
      await expect(page.getByRole('button', { name: to, exact: true })).toBeFocused({ timeout: 500 });
    }).toPass();
  };
  if (origin === 'local') {
    await walk('Session Alpha on studio-mac', 'Session Gamma on studio-mac');
    await page.screenshot({ path: testInfo.outputPath('01-highlighted-gamma.png') });
    if (!(await row('Gamma', 'studio-mac').evaluate(element => element === document.activeElement))) {
      await walk('Session Alpha on studio-mac', 'Session Gamma on studio-mac');
    }
    await page.keyboard.press('Enter');
    // Let the two-frame focus handoff run while Gamma's workspace is still loading.
    await page.evaluate(() => new Promise<void>(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    }));
    await page.screenshot({ path: testInfo.outputPath('02-after-enter.png') });
    const selectedSession = () => page.locator('[data-testid="all-machines-sidebar"] [aria-current="page"]').getAttribute('aria-label');
    expect(await selectedSession()).toBe('Session Gamma on studio-mac');
    await page.evaluate(() => window.__releaseGamma?.());
    await expect(page.locator('[data-session-tile="gamma"] [data-panel-group-id]').first()).toBeVisible();
    expect(await selectedSession()).toBe('Session Gamma on studio-mac');
    await page.screenshot({ path: testInfo.outputPath('03-opened-gamma.png') });
    return;
  }

  const priorMemory = { view: 'pane-chat', projectId: null, paneId: null, orchestrationSessionId: 'rotate' } as const;
  const saved = await page.evaluate(memory => window.electronAPI.uiState.saveNavigationMemory('build', memory), priorMemory);
  expect(saved.success).toBe(true);
  expect(await mockApi.evaluate(api => api.getNavigationMemory('build'))).toMatchObject(priorMemory);

  await walk('Session Alpha on studio-mac', 'Session Backup rotation on build-box');
  await expect(row('Nightly rebuild', 'build-box')).toBeVisible();
  await walk('Session Backup rotation on build-box', 'Session Nightly rebuild on build-box');
  await page.screenshot({ path: testInfo.outputPath('01-highlighted-nightly.png') });
  if (!(await row('Nightly rebuild', 'build-box').evaluate(element => element === document.activeElement))) {
    await walk('Session Backup rotation on build-box', 'Session Nightly rebuild on build-box');
  }
  await page.keyboard.press('Enter');
  // The switch saves the requested Session in build-box's navigation memory.
  await expect.poll(() => mockApi.evaluate(api => api.getNavigationMemory('build')))
    .toMatchObject({ view: 'pane-chat', orchestrationSessionId: 'nightly' });
  await mockApi.evaluate(api => api.emitRemoteDaemonResyncRequested({ hostChanged: true }));
  await expect(row('Nightly rebuild', 'build-box')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { level: 1, name: 'Nightly rebuild', exact: true })).toBeAttached();
  await page.screenshot({ path: testInfo.outputPath('02-opened-nightly.png') });
});

test('Single layout Enter follows the focused Session through a reorder and key repeat (T-45)', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, fourSessions());
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const alpha = page.getByTestId('orchestration-session-a');
  const bravo = page.getByTestId('orchestration-session-b');
  await alpha.click();
  // The terminal takes focus when its activation refresh lands. Start keyboard
  // navigation after that handoff so the reorder is the only focus change under test.
  await expect(page.locator('[data-session-tile="a"] .xterm-helper-textarea')).toBeFocused();

  await alpha.focus();
  await page.keyboard.press('j');
  await expect(bravo).toBeFocused();
  await page.keyboard.press('k');
  await expect(alpha).toBeFocused();
  await page.keyboard.press('j');
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => listedSessions(page, 'orchestration-sessions-list')).toEqual(['Alpha', 'Charlie', 'Bravo', 'Delta']);
  await expect(bravo).toBeFocused();
  await expect(page.locator('#orchestration-sessions-list [data-sidebar-item]:focus-visible')).toHaveAttribute('data-testid', 'orchestration-session-b');
  await expect(alpha).toHaveAttribute('aria-current', 'page');

  // Record the click targets, including native defaults if Enter were handled twice.
  await page.evaluate(() => {
    const list = document.getElementById('orchestration-sessions-list');
    list?.addEventListener('click', event => {
      if (!(event.target instanceof Element)) return;
      const row = event.target.closest('[data-sidebar-item]');
      list.dataset.activations = (list.dataset.activations ?? '') + `${row?.getAttribute('aria-label')},`;
    });
  });
  await page.keyboard.down('Enter');
  await expect(bravo).toHaveAttribute('aria-current', 'page');
  const list = page.locator('#orchestration-sessions-list');
  await expect(list).toHaveAttribute('data-activations', 'Open Session Bravo,');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(page.locator('[data-session-tile="b"] [data-panel-group-id]').first()).toBeVisible();
  await expect(page.locator('[data-session-tile]')).toHaveCount(1);
  await expect(bravo).toHaveAttribute('aria-current', 'page');
  await expect(list).toHaveAttribute('data-activations', /^(Open Session Bravo,)+$/);
});

for (const [up, destination] of [['k', 'remote'], ['ArrowUp', 'remote'], ['k', 'local'], ['ArrowUp', 'local']] as const) {
  test(`T-45 All machines cursor moving up opens the ${destination} Session with ${up} during terminal refresh`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    const names = ['Sprint Planning', 'Financial Planning', 'Omni Chat', 'Workspaces', 'Agent Farm Updates',
      'Customer Support', 'Firecracker Grain', 'Pane Development', 'Video Podcast', 'Questionnaire', 'Grain Branding',
      'Sales Follow Ups', 'Company Reset', 'Security Fixes', 'Doozy Recovery', 'Subscriptions', 'GCP Alerts',
      'Frontend Refactor', 'Improvements', 'Bloom Refactor', 'Bloom Bugs', 'Mobile Pipeline', 'Doozy Computer Use', 'Grain Fixes'];
    const localIndexes = new Set([2, 5, 6, 7, 10, 17, 19, 21, 22]);
    const sessions = names.map((name, index) => sessionFixture(`s${index}`, name, '', '', new Date(index * 1000).toISOString()));
    const local = sessions.filter((_, index) => localIndexes.has(index));
    const remote = sessions.filter((_, index) => !localIndexes.has(index));
    const machineId = (index: number) => localIndexes.has(index) ? 'local' : 'build';
    const layout = { sessions: sessions.map((session, index) => `${machineId(index)}:${session.id}`),
      open: ['section:sessions', 'section:projects'], seeded: ['sessions:local', 'sessions:build'], panes: {} };
    const lists = (rows: UiSessionFixture[]) => ({
      'orchestration-sessions:list': { success: true, data: { sessions: rows } },
      'orchestration-sessions:activity-list': { success: true, data: rows.filter(row => Number(row.id.slice(1)) < 7)
        .map(row => ({ sessionId: row.id, state: 'working', workingPanes: row.id === 's3' ? 2 : 1 })) },
    });
    const approvals = sessionApprovalsSnapshot();
    await installSessionsFixture(page, sessions, [], { notifySnapshot: { ...approvals, items: [], queue: [] }, machines: {
      platform: 'darwin',
      workspaceAccess: { machineName: 'TM' },
      initialPreferences: { sidebar_all_machines_layout: JSON.stringify(layout) },
      machineConnections: {
        machines: [
          { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
          { id: 'build', label: 'TP', kind: 'remote', status: 'online', offlineSince: null },
        ],
        reads: { local: lists(local), build: lists(remote) },
      },
    } });
    await gotoApp(page);
    await dismissStartupDialogs(page);
    const refresh = await page.evaluateHandle(() => {
      const invoke = window.electronAPI.invoke;
      const gate = { requested: false, settled: false, release: () => {} };
      let activation = false;
      const hold = new Promise<void>(resolve => { gate.release = resolve; });
      window.electronAPI.invoke = async (channel: string, ...args: unknown[]) => {
        if (channel === 'console:log') {
          const message = JSON.stringify(args);
          if (message.includes('Activation depth for panel __orchestration_panel_s7_')) activation = true;
          if (message.includes('Delayed activation refresh for panel __orchestration_panel_s7_')) gate.settled = true;
        }
        if (channel === 'terminal:getState' && activation) {
          gate.requested = true;
          await hold;
        }
        return invoke(channel, ...args);
      };
      return gate;
    });
    await page.evaluate(async () => {
      await window.electronAPI.remoteDaemon.upsertConnectionProfile({
        id: 'build', label: 'TP', baseUrl: 'https://test-host.example:8443', token: '', transport: 'http+sse',
        tailnetMachine: 'tp', tailnetDomain: 'test.example',
      });
      await window.electronAPI.uiState.saveNavigationMemory('build', {
        view: 'pane-chat', projectId: null, paneId: null, orchestrationSessionId: 's8',
      });
    });
    await page.getByTestId('orchestration-session-s7').click();
    await expect.poll(() => refresh.evaluate(gate => gate.requested)).toBe(true);
    await page.getByRole('button', { name: /Switch machine$/ }).click();
    await page.getByRole('menuitemradio', { name: /All machines/ }).click();
    const rows = page.getByTestId('all-machines-session-row');
    await expect(rows).toHaveCount(24);
    await expect(rows.nth(7)).toContainText('Pane Development');
    await expect(rows.nth(3).getByTestId('session-activity-icon')).toHaveAccessibleName('2 agents working');
    const current = page.getByRole('button', { name: 'Session Pane Development on TM' });
    const target = destination === 'remote'
      ? page.getByRole('button', { name: 'Session Agent Farm Updates on TP' })
      : page.getByRole('button', { name: 'Session Firecracker Grain on TM' });
    await expect(current).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('[data-session-tile]')).toHaveCount(1);

    await current.focus();
    for (let step = 0; step < (destination === 'remote' ? 3 : 1); step += 1) await page.keyboard.press(up);
    await expect(target).toBeFocused();
    const mock = await machinesMock(page);
    await mock.evaluate((api, { remote, approvals }) => {
      // A real pin update moves the row above the keyboard cursor. Activity and
      // approval counts can change in the same feed batch.
      api.emitMachineEvent({ type: 'event', machineId: 'build', channel: 'orchestration-sessions:changed', args: [] }, { build: {
        'orchestration-sessions:list': { success: true, data: { sessions: remote.map(row => row.id === 's11' ? { ...row, isPinned: true } : row) } },
        'orchestration-sessions:activity-list': { success: true, data: [{ sessionId: 's4', state: 'working', workingPanes: 2 }] },
      } });
      api.emitNotifySnapshot({ ...approvals, items: approvals.items.map(item => ({
        ...item, machineId: 'build', source: { ...item.source, session: { id: 's3', name: 'Workspaces', paneId: '__orchestration_session_s3terminal__' } },
      })) });
    }, { remote, approvals });
    await expect(rows.first()).toContainText('Sales Follow Ups');
    await expect(rows.filter({ hasText: 'Agent Farm Updates' }).getByTestId('session-activity-icon')).toHaveAccessibleName('2 agents working');
    await expect(rows.filter({ hasText: 'Workspaces' }).getByTestId('session-approvals-count')).toHaveText('2');
    await expect(target).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('01-highlighted-before-refresh.png') });

    await refresh.evaluate(gate => gate.release());
    await expect.poll(() => refresh.evaluate(gate => gate.settled)).toBe(true);
    const enterTarget = await page.evaluate(() => document.activeElement?.getAttribute('aria-label')
      ?? document.activeElement?.className ?? '');
    await page.keyboard.press('Enter');
    if (destination === 'remote') {
      const intended = await mock.evaluate(api => api.getNavigationMemory('build'));
      if (intended?.orchestrationSessionId === 's4') {
        await mock.evaluate(api => api.emitRemoteDaemonResyncRequested({ hostChanged: true }));
      }
    }
    const targetId = destination === 'remote' ? 's4' : 's6';
    await page.screenshot({ path: testInfo.outputPath('02-after-enter.png') });
    const selected = page.locator('[data-testid="all-machines-sidebar"] [aria-current="page"]');
    await expect(selected, `Enter was delivered to ${enterTarget}`).toHaveAttribute('aria-label', await target.getAttribute('aria-label') ?? '');
    await expect(page.locator(`[data-session-tile="${targetId}"] [data-panel-group-id]`).first()).toBeVisible();
    await expect(page.locator('[data-session-tile]')).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath('03-opened-session.png') });
  });
}

test('New offers Session and Pane in one dialog and restores keyboard focus', async ({ page }) => {
  await installSessionsFixture(page, []);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const newButton = page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true });
  await newButton.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveCount(1);
  await expect(dialog.getByRole('radio', { name: 'Session', exact: true })).toBeChecked();
  await expect(dialog.getByLabel('Session name (optional)')).toBeFocused();
  await expect(dialog.getByLabel('Run agent in')).toHaveCount(0);
  // One machine: no picker, and the Create button names no machine.
  await expect(dialog.getByRole('radiogroup', { name: 'Machine' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Create Session', exact: true })).toBeVisible();
  await dialog.getByRole('radio', { name: 'Pane', exact: true }).click();
  await expect(dialog.getByLabel('Repository', { exact: true })).toHaveValue('1');
  await dialog.getByRole('radio', { name: 'Session', exact: true }).click();
  await expect(dialog.getByLabel('Session name (optional)')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(newButton).toBeFocused();
  await page.getByTestId('new-project').click();
  await expect(page.getByRole('dialog').getByText('Add New Repository')).toBeVisible();
});

test('New creates a Session with its selected WSL runtime and agent', async ({ page }) => {
  await installSessionsFixture(page, [], [], { distributions: ['Ubuntu-24.04'] });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await page.getByLabel('Run agent in').selectOption('Ubuntu-24.04');
  await page.getByTestId('create-session-agent-cursor').click();
  await page.getByLabel('Session name (optional)').fill('Coordinate new work');
  await page.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Coordinate new work', exact: true })).toBeAttached();
  const result = await page.evaluate(() => window.electronAPI.orchestrationSessions.list());
  expect(result.data?.sessions.find(session => session.name === 'Coordinate new work')).toMatchObject({ agent: 'cursor', runtime: 'wsl', wslDistribution: 'Ubuntu-24.04' });
});

test('New defaults to the active repository and creates a Pane from the changed repository branch', async ({ page }) => {
  await installSessionsFixture(page, [], [], { projects: [
    { id: 1, name: 'First repository', path: '/tmp/first' },
    { id: 2, name: 'Active repository', path: '/tmp/active' },
  ], activeProjectId: 2 });
  await page.addInitScript(() => {
    window.electronAPI.projects.listBranches = async projectId => ({ success: true, data: [{ name: projectId === '1' ? 'origin/other' : 'origin/main', isCurrent: true, hasWorktree: false, isRemote: true }] });
    window.electronAPI.sessions.create = async request => {
      localStorage.setItem('__newPaneRequest', JSON.stringify(request));
      return { success: true, data: [] };
    };
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('radio', { name: 'Pane', exact: true }).click();
  await expect(page.getByLabel('Repository', { exact: true })).toHaveValue('2');
  await expect(page.getByRole('combobox', { name: 'Base Branch' })).toHaveValue('origin/main');
  await page.getByRole('button', { name: 'Advanced', exact: true }).click();
  await page.getByRole('switch', { name: 'Use worktree', exact: true }).click();
  await page.locator('#worktreeTemplate').fill('unified-new');
  await page.getByLabel('Repository', { exact: true }).selectOption('1');
  await expect(page.getByRole('combobox', { name: 'Base Branch' })).toHaveValue('origin/other');
  await expect(page.getByRole('switch', { name: 'Use worktree', exact: true })).not.toBeChecked();
  await expect(page.locator('#worktreeTemplate')).toHaveValue('unified-new');
  await page.getByRole('button', { name: /^Create/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const request: unknown = await page.evaluate(() => JSON.parse(localStorage.getItem('__newPaneRequest') ?? 'null'));
  expect(request).toMatchObject({ projectId: 1, baseBranch: 'origin/other', worktreeTemplate: 'unified-new', toolType: 'none', isMainRepo: true });
});

test('New explains the missing repository and remains available from the compact rail', async ({ page }) => {
  await installSessionsFixture(page, [], [], { projects: [] });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Expand sidebar', exact: true })).toBeVisible();
  const newButton = page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true });
  await newButton.click();
  await page.getByRole('radio', { name: 'Pane', exact: true }).click();
  await expect(page.getByText('A Pane needs a repository. Add one with the + beside Projects.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Create/ })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Session', exact: true }).click();
  await expect(page.getByLabel('Session name (optional)')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(newButton).toBeFocused();
});

test('New can show Session settings when an older host has no Session API', async ({ page }) => {
  await installElectronApiMock(page);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await expect(page.getByLabel('Session name (optional)')).toBeVisible();
  await expect(page.getByLabel('Run agent in')).toHaveCount(0);
  await page.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('This host does not support Sessions.');
});

test('New keeps a pending Session creation in its dialog and enables retry after failure', async ({ page }) => {
  await installSessionsFixture(page, []);
  await page.addInitScript(() => {
    window.electronAPI.orchestrationSessions.create = async () => {
      await new Promise<void>(resolve => document.addEventListener('test-release-create', () => resolve(), { once: true }));
      return { success: false, error: 'Creation unavailable; retry.' };
    };
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Create Session', exact: true }).click();
  await expect(dialog.getByRole('radio', { name: 'Pane', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Close modal', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.evaluate(() => document.dispatchEvent(new Event('test-release-create')));
  await expect(dialog.getByRole('alert')).toHaveText('Creation unavailable; retry.');
  await expect(dialog.getByRole('radio', { name: 'Pane', exact: true })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
});

test('New preserves multiple-Pane options while switching repositories', async ({ page }) => {
  await installSessionsFixture(page, [], [], { projects: [
    { id: 1, name: 'First repository', path: '/tmp/first' },
    { id: 2, name: 'Second repository', path: '/tmp/second' },
  ] });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('radio', { name: 'Pane', exact: true }).click();
  await page.getByRole('button', { name: 'Advanced', exact: true }).click();
  await page.getByRole('button', { name: 'Create multiple panes', exact: true }).click();
  await page.locator('#count').fill('3');
  await page.getByRole('switch', { name: 'Start pinned', exact: true }).click();
  await page.getByLabel('Repository', { exact: true }).selectOption('2');
  await expect(page.getByRole('combobox', { name: 'Base Branch' })).toHaveValue('origin/main');
  await expect(page.locator('#count')).toHaveValue('3');
  await expect(page.getByRole('switch', { name: 'Start pinned', exact: true })).toBeChecked();
  await expect(page.getByRole('button', { name: /Create 3 Panes/ })).toBeEnabled();
});

test('first Session load uses persisted readiness when the ready event precedes the terminal', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('early-ready', 'Already ready', '', '', new Date(0).toISOString())]);
  await page.addInitScript(() => {
    const invoke = window.electronAPI.invoke;
    const panel: ToolPanel = {
      id: '__orchestration_panel_early-ready_claude',
      sessionId: '__orchestration_session_early-readyterminal__',
      type: 'terminal', title: 'Already ready · claude',
      state: { isActive: true, hasBeenViewed: true, customState: { isCliPanel: true, isCliReady: false, isInitialized: true } },
      metadata: { createdAt: new Date(0).toISOString(), lastActiveAt: new Date(0).toISOString(), position: 0, permanent: true },
    };
    window.electronAPI.panels.getSessionPanels = async () => ({ success: true, data: [panel] });
    window.electronAPI.invoke = async (channel, ...args) => {
      if (channel === 'panels:get-layout') {
        // The host is already running the agent while the client loads its layout.
        // SAFETY: these are the fixture's public host-event controls.
        const mock = (window as typeof window & { __paneTestElectronMock: {
          emitPanelUpdated: (panel: ToolPanel) => void;
          emitTerminalCliReady: (id: string) => void;
        } }).__paneTestElectronMock;
        mock.emitPanelUpdated({ ...panel, state: { ...panel.state, customState: { isCliPanel: true, isCliReady: true, isInitialized: true } } });
        mock.emitTerminalCliReady(panel.id);
      }
      return invoke(channel, ...args);
    };
  });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-early-ready').click();
  await expect(page.locator('.xterm-screen')).toHaveCount(1);
  await expect(page.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
});

for (const failure of ['stalled', 'rejected', 'font-stalled'] as const) {
test(`a ${failure} terminal load offers Retry and recovers without switching Sessions`, async ({ page }) => {
  await page.clock.install();
  await installSessionsFixture(page, [sessionFixture('retry', 'Retry demo', '', '', new Date(0).toISOString())]);
  await page.addInitScript((failure) => {
    const invoke = window.electronAPI.invoke;
    let stall = true;
    window.addEventListener('test-host-recovered', () => { stall = false; });
    const loadFont = document.fonts.load.bind(document.fonts);
    if (failure === 'font-stalled') document.fonts.load = (...args) => stall ? new Promise(() => {}) : loadFont(...args);
    window.electronAPI.invoke = async (channel, ...args) => {
      if (channel === 'panels:checkInitialized' && stall && failure !== 'font-stalled') {
        if (failure === 'rejected') throw new Error('Host unavailable');
        return new Promise(() => {});
      }
      return invoke(channel, ...args);
    };
  }, failure);
  await gotoApp(page);
  await page.getByTestId('orchestration-session-retry').click();
  if (failure !== 'rejected') {
    await expect(page.getByRole('status', { name: 'Loading terminal' })).toBeVisible();
    await page.clock.fastForward(31_000);
  }
  await expect(page.getByRole('alert').filter({ hasText: 'Terminal' })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('test-host-recovered')));
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('.xterm-screen')).toHaveCount(1);
  await expect(page.locator('.xterm-screen').first()).toBeVisible();
  await page.evaluate(() => {
    // SAFETY: the IPC fixture exposes the host's one-shot CLI-ready event.
    const mock = (window as typeof window & { __paneTestElectronMock: { emitTerminalCliReady: (id: string) => void } }).__paneTestElectronMock;
    mock.emitTerminalCliReady('__orchestration_panel_retry_claude');
  });
  await expect(page.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
});

}

/** The group this desktop remembers as focused for a Pane or Session, as its panel ids. */
async function rememberedFocusedGroup(page: Page, paneId: string): Promise<string[] | null> {
  return page.evaluate(paneId => {
    // SAFETY: installElectronApiMock's rememberPaneLayouts keeps layouts under this key, keyed `${hostId}/${paneId}`.
    const layouts = JSON.parse(window.localStorage.getItem('__pane_test_pane_layouts__') ?? '{}') as Record<string, SessionPanelLayout>;
    const layout = Object.entries(layouts).find(([key]) => key.endsWith(`/${paneId}`))?.[1];
    if (!layout) return null;
    const find = (node: PanelLayoutNode): string[] | null => node.type === 'group'
      ? (node.id === layout.focusedGroupId ? node.panelIds : null)
      : node.children.map(find).find(Boolean) ?? null;
    return find(layout.root);
  }, paneId);
}

test('a page an agent opens while you are in another Session lands beside the conversation when you return', async ({ page }) => {
  await installSessionsFixture(page, [
    sessionFixture('away', 'Away demo', '', '', '2026-09-16T12:00:00.000Z'),
    sessionFixture('elsewhere', 'Elsewhere', '', '', '2026-09-16T12:01:00.000Z'),
  ], [], { rememberPaneLayouts: true });
  await gotoApp(page);
  // Visit the Session once, so this desktop remembers its layout.
  await page.getByTestId('orchestration-session-away').click();
  await expectChatAlone(page);
  await page.getByTestId('orchestration-session-elsewhere').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Elsewhere', exact: true })).toBeAttached();
  await expect.poll(() => rememberedFocusedGroup(page, '__orchestration_session_awayterminal__')).not.toBeNull();

  await openAgentPage(page, 'away', 'report-page', 'report.html');
  await page.getByTestId('orchestration-session-away').click();

  const groupStrips = page.locator('.panel-group-tab-bar');
  await expect(groupStrips).toHaveCount(1);
  await expect(conversation(page)).toBeVisible();
  expect(await tabNames(groupStrips)).toEqual(['report.html']);
  // The conversation keeps the focus this desktop remembered.
  await expect.poll(() => rememberedFocusedGroup(page, '__orchestration_session_awayterminal__')).toEqual(['__orchestration_panel_away_claude']);
});

test('a page an agent opens or reopens while you are away is the selected tab on the right when you return, and the keys stay in the chat', async ({ page }) => {
  await installSessionsFixture(page, [
    sessionFixture('away', 'Away demo', '', '', '2026-09-16T12:00:00.000Z'),
    sessionFixture('elsewhere', 'Elsewhere', '', '', '2026-09-16T12:01:00.000Z'),
  ], [], { rememberPaneLayouts: true, initialConfig: { todosEnabled: false } });
  await gotoApp(page);
  const strips = page.locator('.panel-group-tab-bar');
  const right = strips;
  const selected = (name: string) => expect(right.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
  const visit = async (key: string, heading: string) => {
    await page.getByTestId(`orchestration-session-${key}`).click();
    await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeAttached();
  };
  const awayWhile = async (open: () => Promise<void>) => {
    await visit('elsewhere', 'Elsewhere');
    await open();
    await visit('away', 'Away demo');
  };
  await visit('away', 'Away demo');
  const chat = page.locator('[data-panel-group-id] .xterm-helper-textarea').first();
  await openAgentPage(page, 'away', 'plan-page', 'plan.html');
  await selected('plan.html');

  // A new page is in front of the one that was there.
  await awayWhile(() => openAgentPage(page, 'away', 'report-page', 'report.html'));
  await selected('report.html');
  await expect(chat).toBeFocused();
  // One that was behind comes forward when it is opened again.
  await awayWhile(() => openAgentPage(page, 'away', 'plan-page', 'plan.html', { again: true }));
  await selected('plan.html');
  // With --no-focus it waits behind.
  await awayWhile(() => openAgentPage(page, 'away', 'quiet-page', 'quiet.html', { focus: false }));
  await selected('plan.html');
  // What the person selects since then stays selected.
  await right.getByRole('tab', { name: 'report.html' }).click();
  await selected('report.html');
  await awayWhile(async () => {});
  await selected('report.html');
  // The side the person closed opens again for a page that is already a tab there.
  await page.getByRole('button', { name: 'Close split', exact: true }).click();
  await expect(strips).toHaveCount(0);
  await awayWhile(() => openAgentPage(page, 'away', 'plan-page', 'plan.html', { again: true }));
  await selected('plan.html');
  await expect(chat).toBeFocused();
});

test('a page opened as a tab, then reopened beside the chat, is one tab on the right both times', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('reopen', 'Reopen demo', '', '', new Date(0).toISOString())]);
  await gotoApp(page);
  await page.getByTestId('orchestration-session-reopen').click();
  await expectChatAlone(page);
  const open = (placement: 'split' | 'tab', reused: boolean) => page.evaluate(({ placement, reused }) => {
    // SAFETY: installElectronApiMock adds these controls before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { emitPanelCreated: (panel: ToolPanel) => void; emitPanelUpdated: (panel: ToolPanel) => void; emitPanelActivation: (request: PanelActivationRequest) => void } };
    const mock = mockWindow.__paneTestElectronMock;
    const now = new Date(0).toISOString();
    const sessionId = '__orchestration_session_reopenterminal__';
    // As the host does for `panels open --file notes.html [--tab]`: create or reopen, then bring forward.
    (reused ? mock.emitPanelUpdated : mock.emitPanelCreated)({
      id: 'notes-page', sessionId, type: 'browser', title: 'notes.html',
      state: { isActive: true, hasBeenViewed: false, customState: { currentUrl: 'about:blank', reopenedAt: reused ? new Date().toISOString() : undefined } },
      metadata: { createdAt: now, lastActiveAt: now, position: 5, openPlacement: placement },
    });
    mock.emitPanelActivation({ sessionId, panelId: 'notes-page', placement });
  }, { placement, reused });

  await open('tab', false);
  const groupStrips = page.locator('.panel-group-tab-bar');
  await expect(groupStrips.getByRole('tab', { name: 'notes.html' })).toHaveAttribute('aria-selected', 'true');
  await expect(conversation(page)).toBeVisible();

  await open('split', true);
  await expect(groupStrips).toHaveCount(1);
  await expect(conversation(page)).toBeVisible();
  expect(await tabNames(groupStrips)).toEqual(['notes.html']);
  await expect(groupStrips.getByRole('tab', { name: 'notes.html' })).toHaveAttribute('aria-selected', 'true');

  // Already beside the conversation: it stays there and stays shown.
  await open('split', true);
  await expect(groupStrips).toHaveCount(1);
  expect(await tabNames(groupStrips)).toEqual(['notes.html']);
  await expect(groupStrips.getByRole('tab', { name: 'notes.html' })).toHaveAttribute('aria-selected', 'true');
});

type ReorderFixtureWindow = typeof window & {
  __paneTestElectronMock: {
    getOrchestrationReorderCalls: () => string[][];
    failNextOrchestrationReorder: (message: string, thrown?: boolean) => void;
  };
};

const fourSessions = () => [
  sessionFixture('a', 'Alpha', '', '', '2026-09-16T12:00:00.000Z'),
  sessionFixture('b', 'Bravo', '', '', '2026-09-16T12:01:00.000Z'),
  sessionFixture('c', 'Charlie', '', '', '2026-09-16T12:02:00.000Z'),
  sessionFixture('d', 'Delta', '', '', '2026-09-16T12:03:00.000Z'),
];

/** The Session names a sidebar list shows, top to bottom. */
async function listedSessions(page: Page, listId: 'orchestration-sessions-list' | 'orchestration-pinned-list'): Promise<string[]> {
  return page.locator(`#${listId} button[aria-label^="Open Session "]`).evaluateAll(nodes => (
    nodes.map(node => (node.getAttribute('aria-label') ?? '').replace('Open Session ', ''))
  ));
}

async function reorderCalls(page: Page): Promise<string[][]> {
  // SAFETY: installSessionsFixture adds this control before the app loads.
  return page.evaluate(() => (window as ReorderFixtureWindow).__paneTestElectronMock.getOrchestrationReorderCalls());
}

/**
 * Drags a Session row onto the top or bottom edge of another element, the way a real drag reaches
 * the page: dragstart, a dragover (then a frame for the drop line), the drop, and dragend.
 */
async function dragSessionOnto(
  page: Page,
  sourceTestId: string,
  target: Locator,
  edge: 'top' | 'bottom',
  whileOver?: () => Promise<void>,
): Promise<void> {
  const box = await layoutBox(target);
  const point = { x: box.x + box.width / 2, y: edge === 'top' ? box.y + 3 : box.y + box.height - 3 };
  await page.evaluate((sourceId: string) => {
    const source = document.querySelector(`[data-testid="${sourceId}"]`);
    if (!source) throw new Error(`Missing drag source ${sourceId}`);
    const transfer = new DataTransfer();
    // SAFETY: only this helper reads or writes that window property, as the DataTransfer it just created.
    (window as typeof window & { __paneDragTransfer?: DataTransfer }).__paneDragTransfer = transfer;
    source.dispatchEvent(new DragEvent('dragstart', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, sourceTestId);
  const dispatchAt = async (eventType: 'dragover' | 'drop') => {
    await page.evaluate(({ x, y, type }: { x: number; y: number; type: string }) => {
      // SAFETY: the dragstart above parked this DataTransfer on that window property.
      const transfer = (window as typeof window & { __paneDragTransfer?: DataTransfer }).__paneDragTransfer;
      const over = document.elementFromPoint(x, y);
      if (!transfer || !over) throw new Error('Missing drag payload or drop point');
      over.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true, clientX: x, clientY: y }));
    }, { ...point, type: eventType });
  };
  await dispatchAt('dragover');
  await page.waitForTimeout(50);
  await dispatchAt('dragover');
  if (whileOver) await whileOver();
  await dispatchAt('drop');
  await page.evaluate((sourceId: string) => {
    // SAFETY: the dragstart above parked this DataTransfer on that window property.
    const transfer = (window as typeof window & { __paneDragTransfer?: DataTransfer }).__paneDragTransfer;
    document.querySelector(`[data-testid="${sourceId}"]`)?.dispatchEvent(new DragEvent('dragend', { dataTransfer: transfer, bubbles: true }));
  }, sourceTestId);
}

test('a Session dragged in the Sessions list stays where it is dropped, across a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, fourSessions());
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await expect(page.getByTestId('orchestration-session-a')).toBeVisible({ timeout: 10_000 });
  expect(await listedSessions(page, 'orchestration-sessions-list')).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);

  await dragSessionOnto(page, 'orchestration-session-d', page.getByTestId('orchestration-session-b'), 'top', async () => {
    const line = page.getByTestId('session-drop-indicator');
    await expect(line).toBeVisible();
    await page.screenshot({ path: 'tmp/verify/session-reorder/01-drop-line.png' });
    // The line sits between Alpha and Bravo without moving either row.
    const alpha = await layoutBox(page.getByTestId('orchestration-session-a'));
    const bravo = await layoutBox(page.getByTestId('orchestration-session-b'));
    const drawn = await layoutBox(line);
    expect(drawn.y).toBeGreaterThanOrEqual(alpha.y + alpha.height - 3);
    expect(drawn.y + drawn.height).toBeLessThanOrEqual(bravo.y + 3);
    // One 36px row and the 3px gap.
    expect(bravo.y - alpha.y).toBe(39);
  });

  await expect.poll(() => listedSessions(page, 'orchestration-sessions-list')).toEqual(['Alpha', 'Delta', 'Bravo', 'Charlie']);
  await expect(page.getByTestId('session-drop-indicator')).toHaveCount(0);
  expect(await reorderCalls(page)).toEqual([['a', 'd', 'b', 'c']]);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('orchestration-session-a')).toBeVisible({ timeout: 10_000 });
  expect(await listedSessions(page, 'orchestration-sessions-list')).toEqual(['Alpha', 'Delta', 'Bravo', 'Charlie']);
});

test('Pinned Sessions reorder among themselves, and a drag across the Pinned line does nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const [alpha, bravo, charlie, delta] = fourSessions();
  await installSessionsFixture(page, [alpha, { ...delta, isPinned: true }, { ...bravo, isPinned: true }, charlie]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await expect(page.getByTestId('orchestration-pinned-session-b')).toBeVisible({ timeout: 10_000 });
  expect(await listedSessions(page, 'orchestration-pinned-list')).toEqual(['Delta', 'Bravo']);

  await dragSessionOnto(page, 'orchestration-pinned-session-b', page.getByTestId('orchestration-pinned-session-d'), 'top');

  await expect.poll(() => listedSessions(page, 'orchestration-pinned-list')).toEqual(['Bravo', 'Delta']);
  expect(await listedSessions(page, 'orchestration-sessions-list')).toEqual(['Alpha', 'Charlie']);
  expect(await reorderCalls(page)).toEqual([['b', 'd']]);

  // Across the Pinned line, either way: no drop line, no request, no pin change.
  await dragSessionOnto(page, 'orchestration-pinned-session-b', page.getByTestId('orchestration-session-c'), 'bottom', async () => {
    await expect(page.getByTestId('session-drop-indicator')).toHaveCount(0);
  });
  await dragSessionOnto(page, 'orchestration-session-c', page.getByTestId('orchestration-pinned-session-b'), 'top', async () => {
    await expect(page.getByTestId('session-drop-indicator')).toHaveCount(0);
  });
  await page.screenshot({ path: 'tmp/verify/session-reorder/02-pinned.png' });
  expect(await reorderCalls(page)).toHaveLength(1);
  expect(await listedSessions(page, 'orchestration-pinned-list')).toEqual(['Bravo', 'Delta']);
  expect(await listedSessions(page, 'orchestration-sessions-list')).toEqual(['Alpha', 'Charlie']);
});

test('a Session moves with its Panes, which stay under it as they were', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const [alpha, bravo, charlie] = fourSessions();
  await installSessionsFixture(page, [
    { ...alpha, associations: [{ paneId: 'pane-alpha-worker', panelIds: [], attachedAt: '2026-09-16T12:00:00.000Z' }] },
    bravo,
    charlie,
  ], [paneFixture('pane-alpha-worker', 'Alpha worker')]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const worker = page.locator('#orchestration-session-panes-sessions-a').getByText('Alpha worker');
  await page.getByRole('button', { name: 'Expand Alpha Panes' }).click();
  await expect(worker).toBeVisible({ timeout: 10_000 });

  await dragSessionOnto(page, 'orchestration-session-a', page.getByTestId('orchestration-session-c'), 'bottom');

  await expect.poll(() => listedSessions(page, 'orchestration-sessions-list')).toEqual(['Bravo', 'Charlie', 'Alpha']);
  await expect(worker).toBeVisible();
  const alphaRow = await layoutBox(page.getByTestId('orchestration-session-a'));
  const workerRow = await layoutBox(worker);
  expect(workerRow.y).toBeGreaterThan(alphaRow.y);
  await expect(page.getByRole('button', { name: 'Collapse Alpha Panes' })).toHaveAttribute('aria-expanded', 'true');
});

test('the compact rail reorders Sessions by drag, and the tree shows the same order', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, fourSessions());
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await expect(page.getByTestId('orchestration-session-a')).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await expect(page.getByTestId('compact-orchestration-session-c')).toBeVisible();

  await dragSessionOnto(page, 'compact-orchestration-session-c', page.getByTestId('compact-orchestration-session-a'), 'top', async () => {
    await page.screenshot({ path: 'tmp/verify/session-reorder/03-rail-drop.png' });
  });

  const railOrder = () => page.locator('[data-testid^="compact-orchestration-session-"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')?.replace('Open Session ', '')));
  await expect.poll(railOrder).toEqual(['Charlie', 'Alpha', 'Bravo', 'Delta']);
  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
  await expect.poll(() => listedSessions(page, 'orchestration-sessions-list')).toEqual(['Charlie', 'Alpha', 'Bravo', 'Delta']);
});

test('Alt+Up and Alt+Down move a focused Session one place and say where it went', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const [alpha, bravo, charlie, delta] = fourSessions();
  await installSessionsFixture(page, [alpha, { ...bravo, isPinned: true }, charlie, { ...delta, isPinned: true }]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const alphaRow = page.getByTestId('orchestration-session-a');
  await expect(alphaRow).toBeVisible({ timeout: 10_000 });

  await alphaRow.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => listedSessions(page, 'orchestration-sessions-list')).toEqual(['Charlie', 'Alpha']);
  await expect(alphaRow).toBeFocused();
  await expect(page.getByRole('status').filter({ hasText: 'Moved Alpha to position 2 of 2' })).toBeAttached();

  // The ends do nothing.
  await page.keyboard.press('Alt+ArrowDown');
  await page.getByTestId('orchestration-session-c').focus();
  await page.keyboard.press('Alt+ArrowUp');
  expect(await reorderCalls(page)).toHaveLength(1);

  // In Pinned, the keys move among pinned Sessions only.
  const pinnedDelta = page.getByTestId('orchestration-pinned-session-d');
  await pinnedDelta.focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => listedSessions(page, 'orchestration-pinned-list')).toEqual(['Delta', 'Bravo']);
  await expect(pinnedDelta).toBeFocused();
  expect((await reorderCalls(page)).at(-1)).toEqual(['d', 'b']);

  // The same keys work on a focused rail item.
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  const railAlpha = page.getByTestId('compact-orchestration-session-a');
  await railAlpha.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(railAlpha).toBeFocused();
  await expect.poll(() => page.locator('[data-testid^="compact-orchestration-session-"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')?.replace('Open Session ', ''))))
    .toEqual(['Charlie', 'Delta', 'Bravo', 'Alpha']);
});

test('a reorder the host does not save snaps back and says what to do', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, fourSessions());
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await expect(page.getByTestId('orchestration-session-a')).toBeVisible({ timeout: 10_000 });

  // SAFETY: installSessionsFixture adds this control before the app loads.
  await page.evaluate(() => (window as ReorderFixtureWindow).__paneTestElectronMock.failNextOrchestrationReorder('Could not write orchestration-sessions.json: disk full.'));
  await dragSessionOnto(page, 'orchestration-session-d', page.getByTestId('orchestration-session-a'), 'top');
  const banner = page.locator('#orchestration-sessions-list [role="alert"]');
  await expect(banner).toContainText('The Session order was not saved');
  await expect(banner).toContainText('disk full');
  expect(await listedSessions(page, 'orchestration-sessions-list')).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);

  // An older host refuses the request outright; the message names that host and the update.
  // SAFETY: installSessionsFixture adds this control before the app loads.
  await page.evaluate(() => (window as ReorderFixtureWindow).__paneTestElectronMock.failNextOrchestrationReorder(
    'Error invoking remote method \'daemon:invoke\': Error: Mac Mini runs an older Pane that does not have this command (orchestration-sessions:reorder). Nothing was changed. Next: Update Pane on Mac Mini (run `runpane update` there), then try again.',
    true,
  ));
  await page.getByTestId('orchestration-session-b').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(banner).toContainText('Mac Mini runs an older Pane');
  await expect(banner).toContainText('Update Pane on Mac Mini');
  await expect(banner).not.toContainText('Error invoking remote method');
  await page.screenshot({ path: 'tmp/verify/session-reorder/04-error-banner.png' });
  expect(await listedSessions(page, 'orchestration-sessions-list')).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);

  // The rail shows its error marker for the same failure.
  // SAFETY: installSessionsFixture adds this control before the app loads.
  await page.evaluate(() => (window as ReorderFixtureWindow).__paneTestElectronMock.failNextOrchestrationReorder('disk full'));
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await page.getByTestId('compact-orchestration-session-a').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(page.getByRole('alert', { name: /The Session order was not saved/ })).toBeVisible();
});

test('an archived Session restored with Undo returns to its place, and tiling a Session leaves the order alone', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const [alpha, bravo, charlie, delta] = fourSessions();
  await installSessionsFixture(page, [alpha, delta, bravo, charlie]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await expect(page.getByTestId('orchestration-session-b')).toBeVisible({ timeout: 10_000 });

  await page.getByTestId('orchestration-session-b').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive Session', exact: true }).click();
  await page.getByRole('dialog', { name: 'Archive Bravo?' }).getByRole('button', { name: 'Archive', exact: true }).click();
  await expect.poll(() => listedSessions(page, 'orchestration-sessions-list')).toEqual(['Alpha', 'Delta', 'Charlie']);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => listedSessions(page, 'orchestration-sessions-list')).toEqual(['Alpha', 'Delta', 'Bravo', 'Charlie']);

  // Tiling uses the same drag; dropping on the workspace tiles and the sidebar order stays.
  await page.getByTestId('orchestration-session-a').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toBeAttached();
  const stage = await layoutBox(page.getByTestId('session-tile-layout'));
  await dragSessionOntoTile(page, 'orchestration-session-c', { x: stage.x + stage.width - 20, y: stage.y + stage.height / 2 });
  await expect(page.getByTestId('session-tile-header')).toHaveCount(2);
  expect(await listedSessions(page, 'orchestration-sessions-list')).toEqual(['Alpha', 'Delta', 'Bravo', 'Charlie']);
  expect(await reorderCalls(page)).toEqual([]);
});

test('a real mouse drag reorders, in the tree and in the rail', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, fourSessions());
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await expect(page.getByTestId('orchestration-session-a')).toBeVisible({ timeout: 10_000 });

  // Browser-generated drag events, unlike dispatched ones, let React re-render between the
  // window's drop listener and the row's own drop handler.
  await page.getByTestId('orchestration-session-d').dragTo(page.getByTestId('orchestration-session-b'), { targetPosition: { x: 40, y: 3 } });
  await expect.poll(() => listedSessions(page, 'orchestration-sessions-list')).toEqual(['Alpha', 'Delta', 'Bravo', 'Charlie']);

  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await page.getByTestId('compact-orchestration-session-c').dragTo(page.getByTestId('compact-orchestration-session-a'), { targetPosition: { x: 18, y: 2 } });
  await expect.poll(() => page.locator('[data-testid^="compact-orchestration-session-"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')?.replace('Open Session ', ''))))
    .toEqual(['Charlie', 'Alpha', 'Delta', 'Bravo']);
});

function tailnetMachine(name: string, overrides: Partial<TailnetMachine> = {}): TailnetMachine {
  return { name, dnsName: `${name}.tail1234.ts.net`, url: `https://${name}.tail1234.ts.net:8443`, os: 'macOS', ownerLogin: 'tyler@github', mine: true, state: 'available', ...overrides };
}

/** Answers the Session agent's `runpane panels submit` and records what it was sent. */
async function recordAgentSubmissions(page: Page): Promise<() => Promise<unknown[]>> {
  await page.addInitScript(() => {
    const invoke = window.electronAPI.invoke;
    const submitted: unknown[] = [];
    Object.assign(window, { __moveSubmissions: submitted });
    window.electronAPI.invoke = async (channel, ...args) => {
      if (channel !== 'runpane:panels:submit') return invoke(channel, ...args);
      submitted.push(args[0]);
      return { ok: true, panelId: 'agent', inputBytes: 1, enter: 'cr', sequenceName: 'enter-cr', verifiedSubmitted: true, sentAt: new Date().toISOString() };
    };
  });
  return () => page.evaluate(() => {
    // SAFETY: recordAgentSubmissions' init script sets __moveSubmissions before the app loads.
    return (window as typeof window & { __moveSubmissions: unknown[] }).__moveSubmissions;
  });
}

test('Move to machine… sits between Rename and Archive in the Session menu, by mouse, keyboard and in the rail', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [sessionFixture('alpha', 'Alpha', 'Goal.', 'Context.', '2026-09-16T12:00:00.000Z')]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const row = page.getByTestId('orchestration-session-alpha');
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Session actions for Alpha' });
  // Chat tabs are off in this fixture, so Switch to chat says so and offers to turn them on (D-337).
  await expect(menu.getByRole('menuitem')).toHaveText(['Pin Session', 'Pause Session', 'Snooze…H', 'Triggers…', 'Rename Session…', 'Switch to chat…Chat tabs are off on this machine', 'Turn on chat tabs', 'Move to machine…', 'Archive Session']);
  await page.keyboard.press('Escape');

  await row.focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu.getByRole('menuitem', { name: 'Pin Session' })).toBeFocused();
  for (let step = 0; step < 7; step++) await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Move to machine…' })).toBeFocused();
  await page.screenshot({ path: 'tmp/verify/session-move-host/01-menu-keyboard.png' });
  // Closing the dialog returns focus to the row the menu was opened from, not the page.
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Move Session to another machine' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Move Session to another machine' })).toBeHidden();
  await expect(row).toBeFocused();

  // The same from a mouse right-click, which never focused the row.
  await page.getByRole('button', { name: 'New Session' }).first().focus();
  await row.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Move to machine…' }).click();
  await expect(page.getByRole('dialog', { name: 'Move Session to another machine' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Move Session to another machine' })).toBeHidden();
  await expect(row).toBeFocused();

  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await page.getByTestId('compact-orchestration-session-alpha').click({ button: 'right' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Pin Session', 'Pause Session', 'Snooze…H', 'Triggers…', 'Rename Session…', 'Switch to chat…Chat tabs are off on this machine', 'Turn on chat tabs', 'Move to machine…', 'Archive Session']);
  await page.screenshot({ path: 'tmp/verify/session-move-host/01b-menu-rail.png' });
});

test('Tab stops once on a Session\'s trigger, on the bolt that shows, and Enter opens the list', async ({ page }) => {
  const at = '2026-09-16T12:00:00.000Z';
  const triggers = [{ id: 't1', name: 'weekly-notes', prompt: 'Draft the notes.', cron: '0 9 * * 1-5', enabled: true, countedTo: at, runs: [], nextRunAt: '2099-01-05T09:00:00.000Z', scheduleText: 'Every weekday at 9:00 AM' }];
  await installSessionsFixture(page, [
    { ...sessionFixture('alpha', 'Alpha', 'Goal.', 'Context.', at), triggers },
    { ...sessionFixture('asleep', 'Asleep', 'Goal.', 'Context.', at), triggers, snooze: { at, until: '2099-01-01T09:00:00.000Z' } },
  ]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const row = page.getByTestId('orchestration-session-alpha');
  const focused = page.locator(':focus');
  await row.focus();
  await page.keyboard.press('Tab');
  await expect(focused).toHaveAttribute('data-testid', 'session-trigger');
  expect(await focused.evaluate(bolt => {
    const box = bolt.getBoundingClientRect();
    return bolt.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('trigger-list')).toContainText('weekly-notes');
  await page.keyboard.press('Escape');
  await expect(focused).toHaveAttribute('data-testid', 'session-trigger');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Actions for Alpha' })).toBeFocused();

  await page.getByRole('button', { name: /^Snoozed/ }).click();
  const snoozed = page.getByTestId('snoozed-session-asleep');
  await snoozed.getByRole('button', { name: /^Open Session Asleep/ }).focus();
  await page.keyboard.press('Tab');
  await expect(snoozed.getByTestId('session-trigger')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(snoozed.locator('[data-testid="session-trigger"]:focus')).toHaveCount(0);
});

for (const profilesOn of [false, true]) {
  test(`hovering a Session row puts its … where the bolt was and moves nothing else, Profiles ${profilesOn ? 'on' : 'off'}`, async ({ page }) => {
    const at = '2026-09-16T12:00:00.000Z';
    const triggers = [triggerFixture('t1', 'weekly-notes')];
    const assoc = (...ids: string[]) => ids.map(paneId => ({ paneId, panelIds: [], attachedAt: at }));
    const approvals = sessionApprovalsSnapshot();
    await installSessionsFixture(page, [
      { ...sessionFixture('plans', 'Plan demo', '', '', at), triggers, agentProfile: { ref: 'acme/planner', hash: 'h' }, agentProfileChanged: true },
      { ...sessionFixture('long', 'A Session whose name is far too long for the sidebar', '', '', at, assoc('p1', 'p2')), triggers, readState: { clock: 2, viewed: 1, replied: 2 } },
      { ...sessionFixture('pinned', 'Pinned one', '', '', at, assoc('p3'), false, true), triggers: [triggerFixture('t1', 'weekly-notes', { enabled: false, nextRunAt: undefined })] },
      sessionFixture('plain', 'No trigger', '', '', at, assoc('p4')),
    ], ['p1', 'p2', 'p3', 'p4'].map(id => paneFixture(id, `Pane ${id}`)), {
      notifySnapshot: approvals,
      sessionActivity: [{ sessionId: 'plans', state: 'working', workingPanes: 0 }],
      initialConfig: { sessionProfilesEnabled: profilesOn },
    });
    await gotoApp(page);
    await dismissStartupDialogs(page);
    const names = { plans: 'Plan demo', long: 'A Session whose name is far too long for the sidebar', pinned: 'Pinned one', plain: 'No trigger' };
    await expect(page.getByTestId('orchestration-session-plans').getByTestId('session-activity-icon')).toHaveAttribute('data-state', 'working');
    for (const [id, name] of Object.entries(names)) {
      const button = id === 'pinned' ? page.locator('#orchestration-pinned-list').getByRole('button', { name: `Open Session ${name}` }) : page.getByTestId(`orchestration-session-${id}`);
      const row = button.locator('xpath=ancestor::*[@data-sidebar-row]');
      const bolt = row.getByTestId('session-trigger');
      const actions = row.getByRole('button', { name: `Actions for ${name}` });
      await page.mouse.move(900, 600);
      await expect(actions).toHaveCSS('opacity', '0');
      const parts = await sessionRowParts(row);
      const slot = await layoutBox(actions);
      if (id === 'plain') await expect(bolt).toHaveCount(0);
      else {
        expect(await layoutBox(bolt)).toEqual(slot);
        // Slashed only where every trigger is paused.
        await expect(bolt.locator('.lucide-zap-off')).toHaveCount(id === 'pinned' ? 1 : 0);
      }

      await button.hover({ position: { x: 60, y: 10 } });
      await expect(actions).toHaveCSS('opacity', '1');
      await expect(bolt.filter({ visible: true })).toHaveCount(0);
      expect(await sessionRowParts(row), name).toEqual(parts);
      expect(await layoutBox(actions)).toEqual(slot);
      if (id === 'plans') expect(await layoutBox(row.getByTestId('session-approvals-count-button'))).toEqual(await layoutBox(row.getByTestId('session-approvals-count')));
      // Nothing sits under the … either: the name, spinner and count all end before it.
      for (const part of [...parts.name, ...parts.spinner, ...parts.count]) {
        expect(Number(part.x) + Number(part.width)).toBeLessThanOrEqual(slot.x);
      }
    }
    // Keyboard focus on the … does the same; focus on the bolt keeps the bolt.
    await page.mouse.move(900, 600);
    const row = page.getByTestId('orchestration-session-plans').locator('xpath=ancestor::*[@data-sidebar-row]');
    const parts = await sessionRowParts(row);
    await page.getByTestId('orchestration-session-plans').focus();
    await page.keyboard.press('Tab');
    await expect(row.getByTestId('session-approvals-count-button')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(row.getByTestId('session-trigger')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(row.getByRole('button', { name: 'Actions for Plan demo' })).toBeFocused();
    await expect(row.getByRole('button', { name: 'Actions for Plan demo' })).toHaveCSS('opacity', '1');
    await expect(row.getByTestId('session-trigger')).toBeHidden();
    expect(await sessionRowParts(row)).toEqual(parts);
  });
}

for (const { zoom, sidebar } of ROW_MARK_VIEWS) {
  test(`one computer's Session rows line up their counts (zoom ${zoom}, sidebar ${sidebar})`, async ({ browser }, testInfo) => {
    const page = await browser.newPage({ viewport: { width: Math.round(1280 / zoom), height: Math.round(1000 / zoom) }, deviceScaleFactor: 2 * zoom });
    await page.addInitScript(width => localStorage.setItem('pane-sidebar-width', String(width)), sidebar);
    const at = '2026-09-16T12:00:00.000Z';
    const paneIds = Array.from({ length: 21 }, (_, index) => `p${index}`);
    const row = (id: string, name: string, panes: string[] = [], rest: Partial<UiSessionFixture> = {}): UiSessionFixture => ({
      ...sessionFixture(id, name, '', '', at, panes.map(paneId => ({ paneId, panelIds: [], attachedAt: at }))),
      agentProfile: { ref: 'acme/planner', hash: 'h' }, agentProfileChanged: true, ...rest,
    });
    await installSessionsFixture(page, [
      row('three', 'Spring sale launch', paneIds.slice(0, 3), { isPinned: true }),
      row('none', 'Checkout copy'),
      row('many', 'Search tuning', paneIds.slice(3, 20), { triggers: [triggerFixture('t1', 'weekly-notes')] }),
      row('badge', 'Invoice export'),
      row('wide', 'Price import'),
      row('ready', 'Login page'),
      row('input', 'Release notes', paneIds.slice(20)),
    ], paneIds.map(id => paneFixture(id, `Pane ${id}`)), {
      sessionActivity: ['wide', 'ready'].map(sessionId => ({ sessionId, state: 'working', workingPanes: 0 })),
      notifySnapshot: { settings: { ...DEFAULT_NOTIFY_SETTINGS }, history: [], items: [
        ...waitingApprovals({ id: 'badge', name: 'Invoice export' }, 1), ...waitingApprovals({ id: 'wide', name: 'Price import' }, 12), ...waitingApprovals({ id: 'ready', name: 'Login page' }, 2, true),
      ] },
      initialConfig: { sessionProfilesEnabled: true },
    });
    await gotoApp(page);
    await dismissStartupDialogs(page);
    await page.evaluate(() => {
      // SAFETY: installElectronApiMock adds these controls before the app loads.
      const mockWindow = window as typeof window & { __paneTestElectronMock: { emitPanelAgentStatus: (panelId: string, sessionId: string, state: string, reason: string) => void } };
      mockWindow.__paneTestElectronMock.emitPanelAgentStatus('agent', 'p20', 'blocked', 'live_selection_menu');
    });
    const rows = page.locator('[data-sidebar-row]').filter({ has: page.getByRole('button', { name: /Profile changed since this Session took it/ }) });
    await expect(rows).toHaveCount(7);
    await expect(rows.filter({ hasText: 'Release notes' })).not.toContainText('input');
    await expect(rows.filter({ hasText: 'Release notes' }).getByRole('button', { name: /One of its Panes has stopped at a question/ })).toBeVisible();
    await expect(rows.getByTestId('session-approvals-count')).toHaveText(['1', '12', '2']);
    await expect(rows.getByRole('button', { name: /1 approval updated and ready again/ })).toHaveCount(1);
    await page.mouse.move(900, 600);
    await page.screenshot({ path: testInfo.outputPath('row-marks.png'), clip: { x: 0, y: 0, width: sidebar + 8, height: 800 } });
    const counts = await countColumns(rows);
    expect(counts).toHaveLength(6);
    expect(new Set(counts), `counts at ${counts.join(', ')}`).toHaveProperty('size', 1);
    // Hovering a row, which swaps its bolt for the …, moves no count.
    for (const hovered of await rows.all()) {
      await hovered.hover({ position: { x: 60, y: 10 } });
      expect(await countColumns(rows)).toEqual(counts);
    }
    // On hover the badge becomes a button, in the same place.
    const wide = rows.filter({ hasText: 'Price import' });
    await wide.hover({ position: { x: 60, y: 10 } });
    expect(await layoutBox(wide.getByTestId('session-approvals-count-button'))).toEqual(await layoutBox(wide.getByTestId('session-approvals-count')));
    await page.close();
  });
}

for (const profilesOn of [false, true]) {
  for (const zoom of [1, 1.1]) {
    test(`New, the rows under it and the Sessions are evenly spaced, with the same edges, on one computer (Profiles ${profilesOn ? 'on' : 'off'}, zoom ${zoom})`, async ({ browser }) => {
      const page = await browser.newPage({ viewport: { width: Math.round(1280 / zoom), height: Math.round(900 / zoom) }, deviceScaleFactor: 2 * zoom });
      const names = ['Spring sale launch', 'Checkout copy', 'Search tuning', 'Invoice export', 'Price import', 'Login page'];
      await installSessionsFixture(page, names.map((name, index) => sessionFixture(`e${index}`, name, '', '', '2026-09-16T12:00:00.000Z', [], false, index < 2)), [], {
        notifySnapshot: { settings: { ...DEFAULT_NOTIFY_SETTINGS }, history: [], items: [] },
        initialConfig: { sessionProfilesEnabled: profilesOn, missionControlEnabled: true },
      });
      await gotoApp(page);
      await dismissStartupDialogs(page);
      await expect(page.locator('[data-sidebar-row]')).toHaveCount(6);
      await expect(page.getByTestId('approvals-nav')).toBeVisible();
      await expect(page.getByTestId('mission-control-nav')).toBeVisible();
      await expectEvenRows(page);
      await page.close();
    });
  }
}

type TriggerCallsWindow = Window & typeof globalThis & { triggerCalls: Array<[string, JsonObject]> };

/** The triggers the app saved, turned on or off, ran or deleted, as its main process would get them. */
async function recordTriggerCalls(page: Page) {
  await page.addInitScript(() => {
    const calls: Array<[string, JsonObject]> = [];
    const record = (name: string) => (_selector: JsonObject, input: JsonObject) => { calls.push([name, input]); return Promise.resolve({ success: true }); };
    const byId = (name: string) => (selector: JsonObject, id: string) => record(name)(selector, { id });
    Object.assign(window, { triggerCalls: calls });
    Object.assign(window.electronAPI.orchestrationSessions, {
      saveTrigger: record('save'), deleteTrigger: byId('delete'), runTrigger: byId('run'), seeTrigger: byId('see'),
      previewSchedule: () => Promise.resolve({ success: true, data: { ok: true, scheduleText: '', nextRunAtMs: Date.now() + 3_600_000, nextRunsAtMs: [Date.now() + 3_600_000], stops: true, zone: Intl.DateTimeFormat().resolvedOptions().timeZone } }),
    });
  });
  // SAFETY: the init script above sets triggerCalls before the app loads.
  return () => page.evaluate(() => (window as TriggerCallsWindow).triggerCalls);
}

test('Triggers… lists a Session\'s triggers: pause, run, a failure, the agent\'s own and its check-back', async ({ page }) => {
  const at = '2026-09-16T12:00:00.000Z';
  await installSessionsFixture(page, [{
    ...sessionFixture('alpha', 'Alpha', '', '', at),
    triggers: [
      triggerFixture('t1', 'Morning check'),
      triggerFixture('t2', 'Weekly summary', { cron: '0 8 * * 1', enabled: false, nextRunAt: undefined, runs: [{ at, status: 'failed', detail: 'Claude needs you to sign in again.' }] }),
      triggerFixture('t3', 'Look at the build', { cron: undefined, at: '2099-01-05T09:00:00.000Z', setBy: { by: 'agent', at, agent: 'Claude', why: 'The build takes an hour.' } }),
      triggerFixture('t4', 'From the command line', { cron: '0 9 1 * 1' }),
    ],
    checkBack: { at: '2099-01-05T09:00:00.000Z', reason: 'CI run' },
  }]);
  const calls = await recordTriggerCalls(page);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const row = page.getByTestId('orchestration-session-alpha');
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Triggers…' }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  const list = page.getByRole('dialog', { name: 'Triggers' });
  const rows = list.getByTestId('trigger-row');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText('Every weekday at 9:00 AM');
  await expect(rows.nth(1)).toContainText('Weekly on Monday at 8:00 AM · paused');
  await expect(rows.nth(1)).toContainText('Claude needs you to sign in again.');
  await expect(rows.nth(2)).toContainText('Claude scheduled this');
  await expect(rows.nth(2)).toContainText('The build takes an hour.');
  // No cron in the app.
  await expect(rows.nth(3)).toContainText('Custom schedule');
  await expect(list.getByTestId('trigger-check-back')).toContainText('CI run');

  // Run now shows on hover and on keyboard focus.
  const run = list.getByRole('button', { name: 'Run now: Morning check' });
  await rows.nth(2).hover();
  await expect(run).toHaveCSS('opacity', '0');
  await rows.nth(0).hover();
  await expect(run).toHaveCSS('opacity', '1');
  await rows.nth(2).hover();
  await rows.nth(0).getByRole('button', { name: /^Morning check/ }).focus();
  await page.keyboard.press('Tab');
  await expect(run).toBeFocused();
  await expect(run).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await list.getByRole('button', { name: 'Run again: Weekly summary' }).click();
  expect((await calls()).filter(([name]) => name !== 'see')).toEqual([
    ['run', { id: 't1' }], ['save', expect.objectContaining({ id: 't1', cron: '0 9 * * 1-5', enabled: false })], ['run', { id: 't2' }],
  ]);
  // Opening the list is seeing what the agent set.
  expect(await calls()).toContainEqual(['see', { id: 't3' }]);
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
});

test('the / menu in a trigger\'s message box opens over the dialog, whole, and below the box when there is no room above', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installSessionsFixture(page, [sessionFixture('bravo', 'Bravo', '', '', '2026-09-16T12:00:00.000Z')]);
  await page.addInitScript(() => {
    const commands = Array.from({ length: 12 }, (_, index) => ({ name: `skill-${index}`, description: 'A made-up skill', skill: true }));
    Object.assign(window.electronAPI, { chatTab: { get: async () => ({ commands }), files: async () => [] } });
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-bravo').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Triggers…' }).click();
  const box = page.getByTestId('trigger-message');
  await box.fill('/');
  const menu = page.locator('.chat-commands');
  const list = page.getByRole('listbox', { name: 'Agent commands' });
  await expect(list).toBeVisible();
  // Nothing clips it: its corners are its own.
  const whole = () => menu.evaluate(element => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return [[left + 12, top + 12], [right - 12, bottom - 12]].every(([x, y]) => element.contains(document.elementFromPoint(x, y)));
  });
  await expect.poll(whole).toBe(true);
  const field = await layoutBox(box);
  // It pops open, so its size settles a moment later.
  await expect.poll(async () => (await layoutBox(menu)).width).toBe(field.width);
  const above = await layoutBox(menu);
  expect(above.y + above.height).toBeLessThanOrEqual(field.y);

  await page.setViewportSize({ width: 1000, height: 560 });
  await expect.poll(async () => (await layoutBox(menu)).y - (await layoutBox(box)).y).toBeGreaterThan(0);
  await expect.poll(whole).toBe(true);
  // Escape closes only the menu; a click picks.
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(box).toBeVisible();
  await box.fill('');
  await box.fill('/');
  await list.getByRole('option').nth(1).click();
  await expect(box).toHaveValue(/skill-1 $/);
});

test('changing a trigger\'s message keeps its schedule, whichever kind it is', async ({ page }) => {
  const at = '2099-01-05T09:00:30.000Z';
  const crons = ['15 * * * *', '30 9 * * *', '0 9 * * 1-5', '0 17 * * 1,3,5', '0 8 * * 1', '0 9 31 * *', '0 9 1 * 1'];
  await installSessionsFixture(page, [{
    ...sessionFixture('alpha', 'Alpha', '', '', '2026-09-16T12:00:00.000Z'),
    triggers: [...crons.map((cron, index) => triggerFixture(`t${index}`, `Trigger ${index}`, { cron })), triggerFixture('once', 'Only once', { cron: undefined, at })],
  }]);
  const calls = await recordTriggerCalls(page);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-alpha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Triggers…' }).click();
  for (const [index, cron] of [...crons, undefined].entries()) {
    const name = cron ? `Trigger ${index}` : 'Only once';
    await page.getByTestId('trigger-row').nth(index).getByRole('button', { name: new RegExp(`^${name}`) }).click();
    await page.getByTestId('trigger-message').fill('Something else.');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Triggers' })).toBeVisible();
    // Focus is back on its row.
    await expect(page.getByTestId('trigger-row').nth(index).getByRole('button', { name: new RegExp(`^${name}`) })).toBeFocused();
    const saved = (await calls()).at(-1)?.[1];
    expect(saved).toMatchObject({ prompt: 'Something else.', ...(cron ? { cron } : { at }) });
    expect(Object.keys(saved ?? {})).not.toContain(cron ? 'at' : 'cron');
  }
});

test('a Session with no triggers opens on a new one, and When says what it understood or why it can\'t', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('bravo', 'Bravo', '', '', '2026-09-16T12:00:00.000Z')]);
  const calls = await recordTriggerCalls(page);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-bravo').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Triggers…' }).click();
  const form = page.getByRole('dialog', { name: 'New trigger' });
  await expect(form.getByLabel('Name')).toBeFocused();
  await expect(form.getByRole('button', { name: 'Back to Triggers' })).toHaveCount(0);
  const schedule = form.getByRole('button', { name: 'Schedule', exact: true });
  await expect(schedule).toBeDisabled();
  await form.getByTestId('trigger-message').fill('Post the numbers.');
  // Enter with no time goes to the When box.
  await page.keyboard.press('Enter');
  const when = form.getByLabel('When');
  await expect(when).toBeFocused();
  const reading = form.getByTestId('trigger-when-reading');
  await form.getByRole('button', { name: 'mondays at 8' }).click();
  await expect(reading).toContainText('Weekly on Monday at 8:00 AM · next');
  await when.fill('every 10 minutes');
  await expect(reading).toContainText('at most once an hour');
  await expect(schedule).toBeDisabled();
  await when.fill('when things are quiet');
  await expect(reading).toContainText('Pane can’t read that as a time.');
  await page.keyboard.press('Enter');
  expect(await calls()).toEqual([]);
  await when.fill('weekdays at 9');
  await reading.getByRole('button', { name: 'or at 9:00 PM' }).click();
  await expect(reading).toContainText('Every weekday at 9:00 PM');
  await when.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Triggers' })).toBeVisible();
  expect(await calls()).toEqual([['save', { name: 'Post the numbers', prompt: 'Post the numbers.', cron: '0 21 * * 1-5', enabled: true, compact: false }]]);
});

test('a trigger gets a name, when it stops and what to keep, and keeps them all over the main area and back', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('bravo', 'Bravo', '', '', '2026-09-16T12:00:00.000Z')]);
  const calls = await recordTriggerCalls(page);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-bravo').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Triggers…' }).click();
  const dialog = page.getByRole('dialog', { name: 'New trigger' });
  expect((await layoutBox(dialog)).width).toBe(672);
  await dialog.getByTestId('trigger-message').fill('Look for the price file.');
  await dialog.getByLabel('Name').fill('Supplier file');
  const when = dialog.getByLabel('When');
  const stops = dialog.getByTestId('trigger-stops');
  const schedule = dialog.getByRole('button', { name: 'Schedule', exact: true });
  await when.fill('daily at 9am');
  await expect(stops).toContainText('Never stops');
  await stops.getByRole('button', { name: '4 times' }).click();
  await expect(when).toHaveValue('daily at 9am, 4 times');
  await expect(stops).toContainText('Stops after 4 runs');
  await stops.getByRole('button', { name: 'or until it’s done' }).click();
  await expect(stops).toContainText('Stops when Claude says it’s done, or after 4 runs');

  // A date is refused, not guessed, and the way out keeps the time and the count.
  await when.fill('daily at 9am, 4 times, until Friday');
  await expect(dialog.getByTestId('trigger-when-reading')).toContainText('Pane can’t read a date to stop at.');
  await expect(schedule).toBeDisabled();
  await dialog.getByTestId('trigger-when-reading').getByRole('button', { name: 'until it’s done' }).click();
  await expect(when).toHaveValue("daily at 9am, 4 times, until it's done");
  await when.fill('tomorrow at 9am, 4 times');
  await expect(dialog.getByTestId('trigger-when-reading')).toContainText('That runs once');
  await when.fill('daily at 9am, 4 times, until the file is here');

  // What to keep is offered only while the box is ticked, on a screen of its own.
  await expect(dialog.getByRole('button', { name: 'What to keep' })).toHaveCount(0);
  await dialog.getByLabel('Compact the conversation first').check({ force: true });
  await dialog.getByRole('button', { name: 'What to keep' }).click();
  const keep = page.getByRole('dialog', { name: 'What to keep' });
  await expect(keep.getByRole('textbox', { name: 'What to keep' })).toBeFocused();
  await page.keyboard.type('The supplier names.');
  await keep.getByRole('button', { name: 'Back to the trigger' }).click();
  // Esc goes back too, and drops nothing.
  await dialog.getByRole('button', { name: 'What to keep' }).click();
  await page.keyboard.press('Escape');
  await expect(when).toHaveValue('daily at 9am, 4 times, until the file is here');
  // Only Enter alone saves.
  for (const field of [dialog.getByLabel('Name'), when, dialog.getByTestId('trigger-message')]) {
    for (const key of ['Shift', 'Meta', 'Control', 'Alt']) await field.press(`${key}+Enter`);
  }
  expect(await calls()).toEqual([]);

  // The shortcut Pane's other pages use, then its button.
  await dialog.getByLabel('Name').press('ControlOrMeta+Shift+Enter');
  const page2 = page.getByRole('region', { name: 'Trigger, expanded' });
  await expect(page2).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('orchestration-session-bravo')).toBeVisible();
  await expect(page2.getByLabel('Name')).toHaveValue('Supplier file');
  await expect(page2.getByLabel('When')).toHaveValue('daily at 9am, 4 times, until the file is here');
  await page2.getByTestId('trigger-message').fill('Look for the price file in imports.');
  // In a small window the columns stack, and nothing sits on the message.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1000, height: 600 });
  const message = await layoutBox(page2.getByTestId('trigger-message'));
  expect((await layoutBox(page2.getByLabel('When'))).y).toBeGreaterThan(message.y + message.height);
  await page.setViewportSize(size);
  await page2.getByRole('button', { name: 'What to keep' }).click();
  await expect(page2.getByRole('textbox', { name: 'What to keep' })).toHaveValue('The supplier names.');
  await page.keyboard.press('Escape');
  for (const field of ['Name', 'When']) {
    await page2.getByLabel(field).press('ControlOrMeta+Shift+Enter');
    await expect(dialog).toBeVisible();
    expect(await calls()).toEqual([]);
    await dialog.getByRole('button', { name: /^Expand/ }).click();
  }
  await page2.getByRole('button', { name: /^Collapse/ }).click();
  await expect(dialog.getByTestId('trigger-message')).toHaveValue('Look for the price file in imports.');
  await schedule.click();
  expect(await calls()).toEqual([['save', {
    name: 'Supplier file', prompt: 'Look for the price file in imports.', cron: '0 9 * * *', limit: 4, until: 'the file is here',
    compact: true, compactMessage: 'The supplier names.', enabled: true,
  }]]);
});

test('a trigger that stopped folds away with why, leaves the bolt dark and starts again', async ({ page }) => {
  const at = '2026-09-16T12:00:00.000Z';
  const stopped = [
    triggerFixture('t1', 'Supplier file', { enabled: false, nextRunAt: undefined, limit: 4, until: 'the file is here', sentRuns: 3, stopped: { at, by: 'agent', agent: 'Claude', said: 'it has 212 prices' } }),
    triggerFixture('t2', 'Chart check', { enabled: false, nextRunAt: undefined, limit: 2, sentRuns: 2, stopped: { at, by: 'limit' } }),
  ];
  await installSessionsFixture(page, [
    { ...sessionFixture('alpha', 'Alpha', '', '', at), triggers: [triggerFixture('t0', 'Morning check', { limit: 4, sentRuns: 2 }), ...stopped] },
    { ...sessionFixture('bravo', 'Bravo', '', '', at), triggers: stopped },
  ]);
  const calls = await recordTriggerCalls(page);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const row = (id: string) => page.getByTestId(`orchestration-session-${id}`).locator('xpath=ancestor::*[@data-sidebar-row]');
  await expect(row('alpha').getByTestId('session-trigger')).toHaveCount(1);
  await expect(row('bravo').getByTestId('session-trigger')).toHaveCount(0);
  await page.getByTestId('orchestration-session-alpha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Triggers…' }).click();
  const list = page.getByRole('dialog', { name: 'Triggers' });
  await expect(list.getByTestId('trigger-row')).toHaveCount(1);
  await expect(list.getByTestId('trigger-row')).toContainText('Every weekday at 9:00 AM · 2 of 4 done');
  const rows = list.getByTestId('trigger-stopped-row');
  await expect(rows).toHaveCount(0);
  await list.getByRole('button', { name: '2 stopped' }).click();
  await expect(rows.nth(0)).toContainText(/Stopped .+, after 3 runs\. Claude said it’s done: it has 212 prices\./);
  await expect(rows.nth(1)).toContainText('after 2 of 2 runs.');
  await list.getByRole('button', { name: 'Start again: Supplier file' }).click();
  // The host keeps the limit: it isn't sent, only turned on.
  const [, sent] = (await calls()).at(-1) ?? [];
  expect(sent).toMatchObject({ id: 't1', enabled: true });
  expect(Object.keys(sent ?? {})).not.toContain('limit');

  // Opened, it says the same, and taking the limit off clears it.
  await rows.nth(1).getByRole('button', { name: /^Chart check/ }).click();
  const form = page.getByRole('dialog', { name: 'Edit trigger' });
  await expect(form.getByTestId('trigger-stopped')).toContainText('after 2 of 2 runs.');
  await expect(form.getByLabel('When')).toHaveValue(/, 2 times$/);
  await form.getByLabel('When').fill('weekdays at 9am');
  await form.getByRole('button', { name: 'Start again' }).click();
  expect((await calls()).at(-1)).toEqual(['save', expect.objectContaining({ id: 't2', enabled: true, limit: null })]);
});

/** Two Sessions, one with a saved trigger, and ways to open its triggers and answer Pane's question about leaving. */
async function openTriggerForms(page: Page) {
  const at = '2026-09-16T12:00:00.000Z';
  await installSessionsFixture(page, [
    { ...sessionFixture('bravo', 'Bravo', '', '', at), triggers: [triggerFixture('t1', 'weekly-notes', { compact: true })] },
    sessionFixture('delta', 'Delta', '', '', at),
  ], [], { initialConfig: { missionControlEnabled: true } });
  const calls = await recordTriggerCalls(page);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const list = page.getByRole('dialog', { name: 'Triggers' });
  const openList = async () => {
    await page.getByTestId('orchestration-session-bravo').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Triggers…' }).click();
    await expect(list).toBeVisible();
  };
  return {
    calls, list, openList,
    openNew: async () => { await openList(); await list.getByRole('button', { name: 'New trigger' }).click(); },
    openSaved: async () => { await openList(); await list.getByRole('button', { name: /^weekly-notes/ }).click(); },
    message: page.getByTestId('trigger-message'),
    expanded: page.getByRole('region', { name: 'Trigger, expanded' }),
    discardNew: page.getByRole('dialog', { name: 'Discard this trigger?' }),
    discardEdits: page.getByRole('dialog', { name: 'Discard your changes?' }),
  };
}

test('a new trigger opens with focus in Name, in the dialog and over the main area; a saved one in its message', async ({ page }) => {
  const { openNew, openSaved, message, expanded } = await openTriggerForms(page);
  await openNew();
  await expect(page.getByRole('dialog', { name: 'New trigger' }).getByLabel('Name')).toBeFocused();
  await page.getByRole('button', { name: /^Expand/ }).click();
  await expect(expanded.getByLabel('Name')).toBeFocused();
  await expanded.getByRole('button', { name: 'Close modal' }).click();
  await expect(expanded).toHaveCount(0);
  await openSaved();
  await expect(message).toBeFocused();
});

for (const [way, leave] of [
  ['Close', async (page: Page) => { await page.getByRole('button', { name: 'Close modal' }).first().click(); }],
  ['Escape', async (page: Page) => { await page.keyboard.press('Escape'); }],
  ['a click outside', async (page: Page) => { await page.mouse.click(4, 400); }],
  ['Back', async (page: Page) => { await page.getByRole('button', { name: 'Back to Triggers' }).click(); }],
] as const) {
  test(`${way} asks before it drops what was typed in a trigger, and not when nothing was`, async ({ page }) => {
    const { list, openNew, openSaved, message, discardNew, discardEdits } = await openTriggerForms(page);
    const left = async () => {
      if (way === 'Back') { await expect(list).toBeVisible(); await page.keyboard.press('Escape'); }
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByTestId('orchestration-session-bravo')).toBeFocused();
    };
    for (const [open, question, before] of [[openNew, discardNew, ''], [openSaved, discardEdits, 'Do it.']] as const) {
      await open();
      const saved = await message.inputValue();
      if (before === '') expect(saved).toBe('');
      await leave(page);
      await left();

      await open();
      await message.fill('Import the price list');
      await leave(page);
      await expect(question.getByRole('button', { name: 'Keep editing' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(question).toHaveCount(0);
      await expect(message).toHaveValue('Import the price list');
      await leave(page);
      await page.keyboard.press('Enter');
      await expect(question).toHaveCount(0);
      await expect(message).toHaveValue('Import the price list');
      await leave(page);
      await question.getByRole('button', { name: 'Discard', exact: true }).click();
      await left();
      // Discarded is gone.
      await open();
      await expect(message).toHaveValue(saved);
      await leave(page);
      await left();
    }
  });
}

test('Escape the moment Pane asks about a changed trigger keeps editing', async ({ page }) => {
  const { openSaved, message, discardEdits } = await openTriggerForms(page);
  await openSaved();
  await message.fill('Import the price list');
  // Listening before the click is sent: sent together, the click can reach the page first.
  const listening = await page.evaluateHandle(() => ({
    pressed: new Promise<void>(resolve => {
      document.addEventListener('focusin', function press({ target }) {
        if (!(target instanceof HTMLElement) || target.textContent !== 'Keep editing') return;
        document.removeEventListener('focusin', press);
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        resolve();
      });
    }),
  }));
  await page.mouse.click(4, 400);
  await listening.evaluate(({ pressed }) => pressed);
  await expect(discardEdits).toHaveCount(0);
  await expect(message).toHaveValue('Import the price list');
});

test('any field typed back to what it was is not a change, and What to keep is asked about too', async ({ page }) => {
  const { openSaved, message, discardEdits } = await openTriggerForms(page);
  await openSaved();
  const dialog = page.getByRole('dialog', { name: 'Edit trigger' });
  for (const field of [dialog.getByLabel('Name'), dialog.getByLabel('When'), message]) {
    const before = await field.inputValue();
    await field.fill('mondays at 8');
    await field.fill(before);
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await openSaved();
  await dialog.getByRole('button', { name: 'What to keep' }).click();
  await page.getByRole('textbox', { name: 'What to keep' }).fill('The supplier names.');
  await page.getByRole('button', { name: 'Close modal' }).click();
  await expect(discardEdits).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(discardEdits).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'What to keep' })).toHaveValue('The supplier names.');
});

test('saving, and going between the dialog and the main area, never ask', async ({ page }) => {
  const { calls, list, openNew, openSaved, message, expanded } = await openTriggerForms(page);
  await openNew();
  await message.fill('Import the price list');
  await page.getByRole('button', { name: /^Expand/ }).click();
  await expect(expanded.getByTestId('trigger-message')).toHaveValue('Import the price list');
  await expanded.getByRole('button', { name: /^Collapse/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(message).toHaveValue('Import the price list');
  await page.getByLabel('When').fill('weekdays at 9');
  await page.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(list).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await openSaved();
  await message.fill('Import the price list');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(list).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  expect((await calls()).filter(([name]) => name === 'save')).toHaveLength(2);
});

test('leaving a trigger over the main area for somewhere else asks first, once', async ({ page }) => {
  const { list, openNew, openSaved, message, expanded, discardNew, discardEdits } = await openTriggerForms(page);
  const expand = async () => { await page.getByRole('button', { name: /^Expand/ }).click(); await expect(expanded).toBeVisible(); };
  const delta = page.getByTestId('orchestration-session-delta');
  // Nothing typed: it goes at once.
  await openNew();
  await expand();
  await delta.click();
  await expect(expanded).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  for (const [open, question, away] of [
    [openNew, discardNew, () => delta.click()],
    [openSaved, discardEdits, () => page.getByTestId('mission-control-nav').click()],
    // A Session's list of triggers, from its bolt.
    [openNew, discardNew, () => page.getByTestId('session-trigger').press('Enter')],
  ] as const) {
    await open();
    await expand();
    await message.fill('Import the price list');
    await away();
    await expect(question).toBeVisible();
    await question.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(expanded.getByTestId('trigger-message')).toHaveValue('Import the price list');
    await away();
    await question.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(question).toHaveCount(0);
    await expect(expanded).toHaveCount(0);
    if (await list.isVisible()) await page.keyboard.press('Escape');
  }

  // Esc from the sidebar goes back to the dialog, with what was typed; Close on the page asks.
  await openNew();
  await expand();
  await message.fill('Import the price list');
  await delta.focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'New trigger' })).toBeVisible();
  await expect(message).toHaveValue('Import the price list');
  await expand();
  await expanded.getByRole('button', { name: 'Close modal' }).click();
  await discardNew.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(expanded).toHaveCount(0);
});

test('on a computer shown read-only, Enter in When sends nothing', async ({ page }) => {
  await installSessionsFixture(page, [{ ...sessionFixture('bravo', 'Bravo', '', '', '2026-09-16T12:00:00.000Z'), triggers: [triggerFixture('t1', 'weekly-notes')] }]);
  const calls = await recordTriggerCalls(page);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.evaluate(() => {
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { setConnectionState: (state: { mode: 'remote'; status: 'connected'; access: 'read' }) => void } };
    mockWindow.__paneTestElectronMock.setConnectionState({ mode: 'remote', status: 'connected', access: 'read' });
  });
  await page.getByTestId('session-trigger').click();
  await page.getByRole('dialog').getByRole('button', { name: /^weekly-notes/ }).click();
  const when = page.getByRole('dialog').getByLabel('When');
  await when.fill('jan 5 at 9am');
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Save' })).toBeHidden();
  await when.press('Enter');
  expect((await calls()).filter(([name]) => name === 'save')).toEqual([]);
});

test('archiving a Session says which triggers it pauses, and Undo resumes only those', async ({ page }) => {
  const at = '2026-09-16T12:00:00.000Z';
  const trigger = { prompt: 'Draft the notes.', cron: '0 9 * * 1', countedTo: at, runs: [], scheduleText: 'Mondays at 9:00 AM' };
  await installSessionsFixture(page, [{ ...sessionFixture('alpha', 'Alpha', 'Goal.', 'Context.', at), triggers: [
    { ...trigger, id: 't1', name: 'weekly notes', enabled: true, nextRunAt: '2099-01-05T09:00:00.000Z' },
    { ...trigger, id: 't2', name: 'daily check', enabled: true, nextRunAt: '2099-01-05T09:00:00.000Z' },
    { ...trigger, id: 't3', name: 'old report', enabled: false },
  ] }]);
  // The host resumes one trigger and refuses the other.
  await page.addInitScript(() => {
    const saved: Array<[string | undefined, boolean | undefined]> = [];
    Object.assign(window, { __savedTriggers: saved });
    window.electronAPI.orchestrationSessions.saveTrigger = async (_selector, input) => {
      saved.push([input.id, input.enabled]);
      return input.id === 't1' ? { success: true } : { success: false, error: 'The host is busy.' };
    };
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const row = page.getByTestId('orchestration-session-alpha');
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive Session', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Archive Alpha?' });
  await expect(dialog).toContainText('Its triggers “weekly notes” and “daily check” will be paused, and stay paused if you restore the Session later.');
  await dialog.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole('status').filter({ hasText: 'Archived Alpha' }).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(row).toBeVisible();
  // SAFETY: the init script above defines this list before the app loads.
  await expect.poll(() => page.evaluate(() => (window as typeof window & { __savedTriggers: Array<[string, boolean]> }).__savedTriggers)).toEqual([['t1', true], ['t2', true]]);
  // A trigger that could not be resumed is named, with where to resume it.
  await expect(page.getByText('Pane could not resume daily check (The host is busy.)')).toBeVisible();
});

test('Move to machine… lists only machines that can take the Session, and Hand off with a note asks its agent', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const session = { ...sessionFixture('alpha', 'Alpha', 'Goal.', 'Context.', '2026-09-16T12:00:00.000Z'), agent: 'codex' as const };
  await installSessionsFixture(page, [session], [], {
    tailnetMachines: { ok: true, tailnet: 'example.github', domain: 'tail1234.ts.net', machines: [
      tailnetMachine('tylers-mac-mini'),
      tailnetMachine('tylers-mac-mini-1', { state: 'offline' }),
      tailnetMachine('sams-laptop', { mine: false, ownerLogin: 'sam@github', visibility: 'tailnet' }),
      tailnetMachine('sams-desktop', { mine: false, ownerLogin: 'sam@github', state: 'refused' }),
    ] },
  });
  const submissions = await recordAgentSubmissions(page);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-alpha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to machine…' }).click();

  const dialog = page.getByRole('dialog', { name: 'Move Session to another machine' });
  await expect(dialog.getByRole('radio')).toHaveCount(4);
  // A whole-Session move never goes to a teammate's machine; a note handoff can.
  await expect(dialog.getByRole('radio', { name: 'sams-laptop' })).toBeDisabled();
  await expect(dialog.getByTestId('move-session-target-sams-laptop')).toContainText('a teammate’s machine: hand off with a note instead');
  await dialog.getByRole('button', { name: 'Hand off with a note…' }).click();
  await expect(dialog.getByRole('radio')).toHaveCount(4);
  await expect(dialog.getByRole('radio', { name: 'tylers-mac-mini', exact: true })).toBeEnabled();
  await expect(dialog.getByRole('radio', { name: 'tylers-mac-mini-1' })).toBeDisabled();
  await expect(dialog.getByTestId('move-session-target-tylers-mac-mini-1')).toContainText('Offline');
  // A teammate's machine that lets this login in (Everyone on tailnet) is a target, named with its owner.
  await expect(dialog.getByRole('radio', { name: 'sams-laptop' })).toBeEnabled();
  await expect(dialog.getByTestId('move-session-target-sams-laptop')).toContainText('sams-laptop · sam@github');
  await expect(dialog.getByRole('radio', { name: 'sams-desktop' })).toBeDisabled();
  await expect(dialog.getByTestId('move-session-target-sams-desktop')).toContainText('Accepts only its owner\'s Tailscale login; they can set Who can connect → Everyone on tailnet');
  // This computer runs the Session, and discovery never lists it.
  await expect(dialog.getByRole('radio', { name: 'devbox' })).toHaveCount(0);
  await page.screenshot({ path: 'tmp/verify/session-move-host/02-dialog.png' });

  await dialog.getByRole('radio', { name: 'tylers-mac-mini', exact: true }).check({ force: true });
  await dialog.getByRole('button', { name: 'Ask the agent to hand off' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await submissions()).toEqual([{
    panelId: '__orchestration_panel_alpha_codex',
    source: 'user',
    input: 'Hand this Session off to codex on tylers-mac-mini. Use the handoff skill: write the note from `runpane handoff --template`, '
      + 'check it with `--dry-run`, then run `runpane handoff "codex on tylers-mac-mini" --note-file <note>` from this Session\'s folder. '
      + 'Don\'t push anything. Tell me the Session it created.',
  }]);
});

test('Move to machine… viewing a Tailscale host offers this computer and leaves out the host', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('alpha', 'Alpha', 'Goal.', 'Context.', '2026-09-16T12:00:00.000Z')], [], {
    initialConfig: { remoteDaemon: { host: { config: { enabled: false, listenHost: '127.0.0.1', listenPort: 42137, pairingRequired: true, allowInsecureHttpOnLoopback: true }, clients: [] },
      client: { mode: 'remote', activeProfileId: 'mini', profiles: [{ id: 'mini', label: 'tylers-mac-mini', baseUrl: 'https://tylers-mac-mini.tail1234.ts.net:8443', token: '', transport: 'http+sse', tailnetMachine: 'tylers-mac-mini', tailnetDomain: 'tail1234.ts.net' }],
        computers: [{ id: 'mini', label: 'tylers-mac-mini', routes: [{ id: 'tailscale:https://tylers-mac-mini.tail1234.ts.net:8443', kind: 'tailscale', source: 'found', baseUrl: 'https://tylers-mac-mini.tail1234.ts.net:8443', token: '', tailnetMachine: 'tylers-mac-mini', tailnetDomain: 'tail1234.ts.net' }] }] } } },
    tailnetMachines: { ok: true, tailnet: 'example.github', domain: 'tail1234.ts.net', machines: [tailnetMachine('tylers-mac-mini')] },
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-alpha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to machine…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Move Session to another machine' });
  await expect(dialog.getByRole('radio')).toHaveCount(1);
  await expect(dialog.getByRole('radio', { name: 'devbox' })).toBeEnabled();
});

test('Move to machine… with nothing reachable says why, names the fix, and sends nothing', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('alpha', 'Alpha', 'Goal.', 'Context.', '2026-09-16T12:00:00.000Z')], [], {
    tailnetMachines: { ok: true, tailnet: 'example.github', domain: 'tail1234.ts.net', machines: [tailnetMachine('tylers-mac-mini', { state: 'offline' })] },
  });
  const submissions = await recordAgentSubmissions(page);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-alpha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to machine…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Move Session to another machine' });
  await expect(dialog).toContainText('No other machine can take this Session right now. Open Pane on the machine you want');
  await page.screenshot({ path: 'tmp/verify/session-move-host/03-nothing-reachable.png' });
  await expect(dialog.getByRole('button', { name: 'Move', exact: true })).toBeDisabled();
  expect(await submissions()).toEqual([]);
});

test('Move to machine… is unavailable, with the reason, on a host paired with a code', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('alpha', 'Alpha', 'Goal.', 'Context.', '2026-09-16T12:00:00.000Z')], [], {
    initialConfig: { remoteDaemon: { host: { config: { enabled: false, listenHost: '127.0.0.1', listenPort: 42137, pairingRequired: true, allowInsecureHttpOnLoopback: true }, clients: [] },
      client: { mode: 'remote', activeProfileId: 'studio', profiles: [{ id: 'studio', label: 'Studio', baseUrl: 'https://studio.example:8443', token: 'paired', transport: 'http+sse' }],
        computers: [{ id: 'studio', label: 'Studio', routes: [{ id: 'public:https://studio.example:8443', kind: 'public', source: 'manual', baseUrl: 'https://studio.example:8443', token: 'paired' }] }] } } },
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-alpha').click({ button: 'right' });
  const item = page.getByRole('menuitem', { name: 'Move to machine…' });
  await expect(item).toHaveAttribute('aria-disabled', 'true');
  await expect(item).toHaveText('Move to machine…Link Studio first, in Settings › Remote Access.');
  await item.click({ force: true });
  await expect(page.getByRole('dialog', { name: 'Move Session to another machine' })).toHaveCount(0);
});

test('Move to machine… with Tailscale signed out passes on the reason and the fix', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('alpha', 'Alpha', 'Goal.', 'Context.', '2026-09-16T12:00:00.000Z')], [], {
    tailnetMachines: { ok: false, reason: 'Tailscale is signed out', fix: 'Sign in to Tailscale, then try again.' },
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-alpha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to machine…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Move Session to another machine' });
  await expect(dialog).toContainText('Tailscale is signed out. Sign in to Tailscale, then try again.');
  await expect(dialog.getByRole('button', { name: 'Move', exact: true })).toBeDisabled();
});

/** How the first create fails: before anything is saved, or after main saved the Session but couldn't open it. */
type CreateFailure = 'before-save' | 'after-save';
type PaneChatOfferRecord = { preferences: string[]; creates: Array<{ name: string; openingPrompt?: string; launchCommand?: string }>; firstCreateFails: CreateFailure | null };
declare global {
  interface Window {
    __paneChatOffer?: PaneChatOfferRecord;
    /** T-45: lets the held-back Gamma Session answer its load. */
    __releaseGamma?: () => void;
  }
}

async function installPaneChatOfferFixture(page: Page, firstCreateFails: CreateFailure | null = 'before-save', openingPromptAtLaunch = true): Promise<void> {
  await installSessionsFixture(page, [], [paneFixture('pane-copy', 'checkout-copy'), paneFixture('pane-timeouts', 'api-timeouts')]);
  await page.addInitScript(({ failure, promptAtLaunch }: { failure: CreateFailure | null; promptAtLaunch: boolean }) => {
    const api = window.electronAPI;
    const record: PaneChatOfferRecord = { preferences: [], creates: [], firstCreateFails: failure };
    window.__paneChatOffer = record;
    api.paneChat.introOffer = async () => ({ success: true, data: { eligible: true, openingPromptAtLaunch: promptAtLaunch } });
    const setPreference = api.preferences.set;
    api.preferences.set = async (key: string, value: string) => {
      record.preferences.push(`${key}=${value}`);
      return setPreference(key, value);
    };
    const create = api.orchestrationSessions.create;
    api.orchestrationSessions.create = async input => {
      record.creates.push({ name: input.name, openingPrompt: input.openingPrompt, launchCommand: input.launchCommand });
      const failure = record.firstCreateFails;
      record.firstCreateFails = null;
      if (failure === null) return create(input);
      if (failure === 'after-save') await create(input);
      return { success: false, error: failure === 'after-save' ? 'Session saved but could not be opened' : 'Session storage is busy' };
    };
  }, { failure: firstCreateFails, promptAtLaunch: openingPromptAtLaunch });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByRole('button', { name: 'Expand project Pane fixtures', exact: true }).click();
}

function paneChatOfferRecord(page: Page) {
  return page.evaluate(() => {
    if (!window.__paneChatOffer) throw new Error('The Pane Chat offer fixture is not installed');
    return window.__paneChatOffer;
  });
}

test('the Pane Chat offer shows over a Pane, retries a failed start, and follows the user into the new Session', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installPaneChatOfferFixture(page);
  const offer = page.getByRole('region', { name: 'Pane Chat offer' });
  // Never on Home.
  await expect(page.getByRole('button', { name: 'checkout-copy', exact: true })).toBeVisible();
  await expect(offer).toHaveCount(0);

  await page.getByRole('button', { name: 'checkout-copy', exact: true }).click();
  await expect(offer).toBeVisible();
  await expect(offer).toContainText('NewLet an agent run your PanesPane Chat starts Panes, sends tasks and checks on them for you.');
  await expect.poll(async () => (await paneChatOfferRecord(page)).preferences).toContain('pane_chat_intro_offer_shown=true');

  await offer.getByRole('button', { name: 'Try it', exact: true }).click();
  await expect(offer.getByRole('alert')).toHaveText('Pane Chat could not start: Session storage is busy. No Session was opened. Try again.');
  await offer.getByRole('button', { name: 'Try it', exact: true }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Pane fixtures tasks', exact: true })).toBeAttached({ timeout: 10_000 });
  await expect(offer).toBeVisible();
  await expect(offer.getByRole('button', { name: 'Try it' })).toHaveCount(0);
  const creates = (await paneChatOfferRecord(page)).creates;
  expect(creates.map(input => input.name)).toEqual(['Pane fixtures tasks', 'Pane fixtures tasks']);
  expect(creates[1].openingPrompt).toMatch(/^Pane sent this once, to introduce Pane Chat .* repository Pane fixtures \(\/tmp\/pane-fixtures\)\./);

  await offer.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(offer).toHaveCount(0);
});

test('the Pane Chat offer opens a Session that was saved before its tab failed, instead of creating it again', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installPaneChatOfferFixture(page, 'after-save');
  const offer = page.getByRole('region', { name: 'Pane Chat offer' });
  await page.getByRole('button', { name: 'checkout-copy', exact: true }).click();
  await offer.getByRole('button', { name: 'Try it', exact: true }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Pane fixtures tasks', exact: true })).toBeAttached({ timeout: 10_000 });
  await expect(offer.getByRole('button', { name: 'Try it' })).toHaveCount(0);
  expect((await paneChatOfferRecord(page)).creates).toEqual([
    { name: 'Pane fixtures tasks', launchCommand: '', openingPrompt: expect.stringMatching(/^Pane sent this once/) },
  ]);
});

test('where the launch shell can\'t carry the opening prompt, Try it offers it to paste instead', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1400, height: 900 });
  await installPaneChatOfferFixture(page, null, false);
  const offer = page.getByRole('region', { name: 'Pane Chat offer' });
  await page.getByRole('button', { name: 'checkout-copy', exact: true }).click();
  await offer.getByRole('button', { name: 'Try it', exact: true }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Pane fixtures tasks', exact: true })).toBeAttached({ timeout: 10_000 });
  expect((await paneChatOfferRecord(page)).creates).toEqual([{ name: 'Pane fixtures tasks', launchCommand: '', openingPrompt: undefined }]);
  await expect(offer).toContainText('Paste its first message into Pane Chat to start.');
  await offer.getByRole('button', { name: 'Copy first message', exact: true }).click();
  await expect(offer.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^Pane sent this once, to introduce Pane Chat .* repository Pane fixtures \(\/tmp\/pane-fixtures\)\./);
});

test('Not now hides the Pane Chat offer for the rest of the run', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installPaneChatOfferFixture(page);
  const offer = page.getByRole('region', { name: 'Pane Chat offer' });
  await page.getByRole('button', { name: 'checkout-copy', exact: true }).click();
  await offer.getByRole('button', { name: 'Not now', exact: true }).click();
  await expect(offer).toHaveCount(0);
  await page.getByRole('button', { name: 'api-timeouts', exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(offer).toHaveCount(0);
  expect((await paneChatOfferRecord(page)).creates).toEqual([]);
});

// P3 and P4 in a Session (journeys 4 and 5): the window's focus, tab and
// maximize keys work in a Session's splits as they do in a worktree Pane.
test('in a Session, ⌘⌥+arrows move between splits, the tab keys work, and ⌘K ⌘M maximizes a split and restores', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('keys', 'Keys demo', '', '', '2026-09-16T12:00:00.000Z')]);
  await gotoApp(page);
  const { groupStrips } = await openSplitSession(page, 'keys', ['plan.html']);
  const groups = page.locator('.pane-chat-shell [data-panel-group-id]');
  await expect(groups).toHaveCount(2);
  const focusedGroup = () => page.evaluate(() => document.activeElement?.closest('[data-panel-group-id]')?.getAttribute('data-panel-group-id') ?? document.activeElement?.closest('[data-focus-region]')?.getAttribute('data-focus-region') ?? null);
  const [leftId, rightId] = await groups.evaluateAll(elements => elements.map(element => element.getAttribute('data-panel-group-id')));

  await page.keyboard.press('ControlOrMeta+0');
  await expect.poll(focusedGroup).toBe('sidebar');
  await page.keyboard.press('ControlOrMeta+Alt+ArrowRight');
  await expect.poll(focusedGroup).toBe(leftId);
  await page.keyboard.press('ControlOrMeta+Alt+ArrowRight');
  await expect.poll(focusedGroup).toBe(rightId);
  await page.keyboard.press('ControlOrMeta+Alt+ArrowLeft');
  await expect.poll(focusedGroup).toBe(leftId);

  // The conversation has no tabs of its own: from it, the tab keys move through the right side's.
  const selected = (name: string) => expect(groupStrips.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
  await selected('plan.html');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+BracketRight' : 'Control+PageDown');
  await selected('Browser');
  await page.keyboard.press('ControlOrMeta+Shift+Digit2');
  await selected('plan.html');
  // The keys stay in the conversation.
  await expect.poll(focusedGroup).toBe(leftId);

  // Maximize the split (⌘ held through both steps, as a terminal may have focus).
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(mod);
  await page.keyboard.press('k');
  await page.keyboard.press('m');
  await page.keyboard.up(mod);
  await expect(page.locator(`[data-panel-group-id="${rightId}"]`)).toBeHidden();
  // Maximized, the conversation still has no row of its own: the way back is with the Session's controls.
  const restore = page.getByTestId('restore-region').filter({ visible: true });
  await expect(restore).toHaveAttribute('aria-pressed', 'true');
  await restore.click();
  await expect(page.locator(`[data-panel-group-id="${rightId}"]`)).toBeVisible();
});

for (const [name, key, side] of [['right', 'Backslash', 'x'], ['down', 'Shift+Backslash', 'y']] as const) {
  test(`the split-${name} key pressed in the chat splits the right side and leaves the conversation alone`, async ({ page }) => {
    await installSessionsFixture(page, [sessionFixture('keys', 'Keys demo', '', '', '2026-09-16T12:00:00.000Z')]);
    await gotoApp(page);
    const { groupStrips, stages } = await openSplitSession(page, 'keys', ['plan.html']);
    await page.keyboard.press('ControlOrMeta+0');
    await page.keyboard.press('ControlOrMeta+Alt+ArrowRight');
    await expect(stages.first().locator(':focus')).toHaveCount(1);
    await page.keyboard.press(`ControlOrMeta+${key}`);
    await expect(groupStrips).toHaveCount(2);
    expect(await tabNames(groupStrips.nth(0))).toEqual(['Browser']);
    expect(await tabNames(groupStrips.nth(1))).toEqual(['plan.html']);
    const [chat, first, second] = [await layoutBox(stages.nth(0)), await layoutBox(stages.nth(1)), await layoutBox(stages.nth(2))];
    expect(first.x).toBeGreaterThan(chat.x);
    expect(second[side]).toBeGreaterThan(first[side]);
  });
}

test('a Session inspector opened later still minimizes and maximizes by key (F-3)', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('aside', 'Aside demo', '', '', '2026-09-16T12:00:00.000Z')]);
  await gotoApp(page);
  await page.getByTestId('orchestration-session-aside').click();
  // Opening the Session ends with its terminal taking focus once its activation refresh lands;
  // wait for that so it cannot pull focus out of the inspector below.
  await expect(page.locator('[data-panel-group-id] .xterm-helper-textarea').first()).toBeFocused();
  await page.getByRole('button', { name: 'Show details', exact: true }).click();
  const aside = page.getByRole('complementary', { name: 'Session overview' });
  await expect(aside).toBeVisible();
  await aside.getByRole('tab', { name: 'Overview', exact: true }).focus();
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(mod);
  await page.keyboard.press('k');
  await page.keyboard.press('m');
  await page.keyboard.up(mod);
  await expect(aside.getByTestId('restore-region')).toBeVisible();
  await aside.getByTestId('restore-region').click();
  await aside.getByRole('tab', { name: 'Overview', exact: true }).focus();
  await page.keyboard.press('ControlOrMeta+Shift+M');
  await expect(page.getByRole('complementary', { name: /Session (overview|files|changes)/ })).toHaveCount(0);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`Switch to chat on a Session lists what will switch and skip, then sums up (${scheme})`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: scheme });
    await installSessionsFixture(page, [
      sessionFixture('alpha', 'Alpha', 'Alpha goal.', 'Alpha context.', '2026-09-16T12:00:00.000Z'),
    ], [], { initialConfig: { chatTabsEnabled: true, appearanceMode: 'system' } });
    await page.addInitScript(() => {
      const items = [
        { panelId: 'orch', paneName: 'Session', title: 'Claude' },
        { panelId: 'a', paneName: 'auth-fix', title: 'Claude' },
        { panelId: 'b', paneName: 'auth-fix', title: 'Review' },
        { panelId: 'c', paneName: 'docs', title: 'Claude' },
        { panelId: 'd', paneName: 'docs', title: 'QA', skip: { kind: 'busy', reason: 'Claude is in the middle of a turn. Nothing was switched.' } },
      ];
      const calls: unknown[] = [];
      Object.assign(window, { __sessionSwitchCalls: calls });
      Object.assign(window.electronAPI, { chatTab: {
        previewSessionSwitch: async (sessionId: string) => ({ sessionId, items }),
        switchSession: async (sessionId: string, panelIds: string[]) => {
          calls.push({ sessionId, panelIds });
          return { sessionId, items: items.map(item => ({ ...item, result: item.skip ? 'skipped' : 'switched' })) };
        },
      } });
    });
    await gotoApp(page);
    await dismissStartupDialogs(page);

    await page.getByTestId('orchestration-session-alpha').click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Switch to chat…' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`session-switch-menu-${scheme}.png`) });
    await page.getByRole('menuitem', { name: 'Switch to chat…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Switch Session to chat' });
    await expect(dialog).toContainText('Will switch (4)');
    await expect(dialog).toContainText('busy: Claude is in the middle of a turn.');
    await page.screenshot({ path: testInfo.outputPath(`session-switch-confirm-${scheme}.png`) });
    await dialog.getByRole('button', { name: 'Switch 4 tabs' }).click();
    await expect(dialog.getByTestId('session-switch-summary')).toHaveText('4 switched, 1 skipped: busy');
    await page.screenshot({ path: testInfo.outputPath(`session-switch-summary-${scheme}.png`) });
    // SAFETY: the init script above defines it.
    expect(await page.evaluate(() => (window as typeof window & { __sessionSwitchCalls: unknown[] }).__sessionSwitchCalls))
      .toEqual([{ sessionId: 'alpha', panelIds: ['orch', 'a', 'b', 'c'] }]);
  });
}

test('Switch to chat is always in the Session menu: checking, then why nothing switches, or Turn on (D-337)', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('alpha', 'Alpha', 'Alpha goal.', 'Alpha context.', '2026-09-16T12:00:00.000Z'),
  ], [], { initialConfig: { chatTabsEnabled: false, appearanceMode: 'system' } });
  await page.addInitScript(() => {
    const items = [
      { panelId: 'orch', paneName: 'Session', title: 'Claude', skip: { kind: 'busy', reason: 'Claude is in the middle of a turn.' } },
      { panelId: 'a', paneName: 'auth-fix', title: 'Claude', skip: { kind: 'busy', reason: 'Claude is in the middle of a turn.' } },
      { panelId: 'b', paneName: 'docs', title: 'Codex', skip: { kind: 'no-conversation', reason: 'Pane isn\'t sure which conversation this tab is on.' } },
      { panelId: 'c', paneName: 'docs', title: 'Terminal', skip: { kind: 'not-agent', reason: 'Not an agent.' } },
    ];
    let release: (() => void) | null = null;
    Object.assign(window, { __releasePreview: () => release?.() });
    Object.assign(window.electronAPI, { chatTab: {
      // Held until the test releases it, so the menu's checking state can be seen.
      previewSessionSwitch: (sessionId: string) => new Promise(resolve => { release = () => resolve({ sessionId, items }); }),
    } });
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);

  const row = page.getByTestId('orchestration-session-alpha');
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Session actions for Alpha' });
  const item = menu.getByTestId('session-switch-to-chat');
  await expect(item).toHaveText('Switch to chat…Chat tabs are off on this machine');
  await expect(item).toHaveAttribute('aria-disabled', 'true');
  await page.screenshot({ path: testInfo.outputPath('switch-menu-chat-tabs-off.png') });

  // Turn on closes the menu, so Archive never slides under the pointer; reopened, it checks the Session.
  await menu.getByRole('menuitem', { name: 'Turn on chat tabs' }).click();
  await expect(menu).toHaveCount(0);
  // Focus goes back to the row, as after Escape, not to the page.
  await expect(row).toBeFocused();
  await row.click({ button: 'right' });
  await expect(item).toHaveText('Switch to chat…Checking…');
  await expect(item).toHaveAttribute('aria-busy', 'true');
  await page.screenshot({ path: testInfo.outputPath('switch-menu-checking.png') });

  // SAFETY: the init script above defines it.
  await page.evaluate(() => (window as typeof window & { __releasePreview: () => void }).__releasePreview());
  await expect(item).toHaveText('Switch to chat…Nothing to switch: 2 busy, 1 no saved conversation');
  await expect(item).toHaveAttribute('aria-disabled', 'true');
  await page.screenshot({ path: testInfo.outputPath('switch-menu-nothing.png') });
  // Playwright waits for an aria-disabled item to enable; the click must still do nothing.
  await item.click({ force: true });
  await expect(page.getByRole('dialog', { name: 'Switch Session to chat' })).toHaveCount(0);
  await expect(menu).toBeVisible();

  // Reopened, it checks again rather than showing the last answer.
  await page.keyboard.press('Escape');
  await row.click({ button: 'right' });
  await expect(item).toHaveText('Switch to chat…Checking…');
});

/** Q-20 and one more, waiting from the Plan demo Session (the approval card, P4). */
function sessionApprovalsSnapshot(): NotifySnapshot {
  const now = Date.now();
  const session = { id: 'plans', name: 'Plan demo', paneId: '__orchestration_session_plansterminal__' };
  const q20: NotifyItem = {
    id: 'q20', ui: 'options', title: 'Q-20: Turn on the new-agent switch for dev QA, and merge as one train?',
    context: 'One UPDATE in my status file keeps the person\'s test on the new agent.',
    questions: [
      { title: 'May I turn the new-agent switch on for the dev QA workspace?', choices: [{ label: 'Yes, turn it on', detail: 'One UPDATE on dev QA only.' }, { label: 'Not yet' }] },
      { title: 'Merge #2470–#2480 as one train, or gate each lower PR too?', choices: [{ label: 'One train', recommended: true }, { label: 'Gate each lower PR' }] },
    ],
    source: { paneId: 'pane-worker', panelId: 'panel-worker', name: 'doozy-overhaul', agent: 'Claude', session },
    state: 'waiting', createdAt: now - 4 * 60_000, originKind: 'worker',
  };
  const realUse: NotifyItem = {
    id: 'real-use', ui: 'options', title: 'Real use: how do you want to use the new build before everyone switches?',
    choices: [{ label: 'Switch for my workspace', recommended: true }, { label: 'Copy to dev' }],
    source: { paneId: session.paneId, panelId: '__orchestration_panel_plans_claude', name: 'Plan demo', agent: 'Claude', session: { ...session, orchestrator: true } },
    state: 'waiting', createdAt: now - 17 * 60_000, originKind: 'orchestrator',
  };
  return {
    settings: { ...DEFAULT_NOTIFY_SETTINGS }, items: [realUse, q20], queue: ['real-use', 'q20'], hidden: [], strip: null, stripSurface: null,
    pausedUntil: null, shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [],
  };
}

test('T-117: an approval leaves its Session unread; Go to Session opens and reads it, and a reply that lands there is read too', async ({ page }) => {
  const unread = { ...sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString()), readState: { clock: 2, viewed: 1, replied: 2 } };
  await installSessionsFixture(page, [unread], [], { notifySnapshot: sessionApprovalsSnapshot() });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  // SAFETY: installElectronApiMock adds this control before the app loads.
  const marks = () => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: { getSessionMarkViewedCalls: () => string[] } }).__paneTestElectronMock.getSessionMarkViewedCalls());
  const chatPane = '__orchestration_session_plansterminal__';

  // Home shows no Session: it stays unread, and nothing marked it viewed.
  await expect(page.getByTestId('orchestration-session-plans').locator('[data-unread]')).toHaveCount(1);
  expect(await marks()).toEqual([]);

  // Choosing the orchestrator's approval shows its question, not the Session: still unread.
  await page.getByTestId('approvals-nav').click();
  await page.getByRole('button', { name: /^Real use: how do you want to use the new build/ }).click();
  await page.waitForTimeout(500);
  expect(await marks()).toEqual([]);
  await page.getByRole('button', { name: 'Go to Session' }).click();
  await expect(page.locator('[data-session-tile="plans"]')).toBeVisible();
  await expect.poll(marks).toContain(chatPane);

  // SAFETY: installSessionsFixture adds this control before the app loads.
  const setReadState = (readState: { clock: number; viewed: number; replied: number }) => page.evaluate(next => (window as typeof window & { __paneTestElectronMock: { setOrchestrationReadState: (sessionId: string, value: typeof next) => void } }).__paneTestElectronMock.setOrchestrationReadState('plans', next), readState);
  // The host records the view: the bold clears.
  await setReadState({ clock: 3, viewed: 3, replied: 2 });
  await expect(page.getByTestId('orchestration-session-plans').locator('[data-unread]')).toHaveCount(0);

  // A reply arrives while the Session is shown there, with the window in focus: read at once.
  const before = (await marks()).length;
  await setReadState({ clock: 4, viewed: 3, replied: 4 });
  await expect.poll(async () => (await marks()).length).toBeGreaterThan(before);
});

test('T-117: a reply that lands behind the Overview or in a blurred window stays unread until the person sees it (review #1764 F-1)', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { initialConfig: { todosEnabled: false } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expectChatAlone(page);
  type ReadMock = {
    getSessionMarkViewedCalls: () => string[];
    setOrchestrationReadState: (sessionId: string, value: { clock: number; viewed: number; replied: number }) => void;
    emitWindowFocusChanged: (focused: boolean) => void;
  };
  // SAFETY: installElectronApiMock and installSessionsFixture add these controls before the app loads.
  const marks = () => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: ReadMock }).__paneTestElectronMock.getSessionMarkViewedCalls().length);
  // SAFETY: as above.
  const reply = (clock: number, viewed: number) => page.evaluate(([c, v]) => (window as typeof window & { __paneTestElectronMock: ReadMock }).__paneTestElectronMock.setOrchestrationReadState('plans', { clock: c, viewed: v, replied: c }), [clock, viewed] as const);
  // SAFETY: as above.
  const focus = (focused: boolean) => page.evaluate(value => (window as typeof window & { __paneTestElectronMock: ReadMock }).__paneTestElectronMock.emitWindowFocusChanged(value), focused);
  await expect.poll(marks).toBeGreaterThan(0);

  // The conversation on screen, the window focused: a new reply is read at once.
  let before = await marks();
  await reply(2, 1);
  await expect.poll(marks).toBeGreaterThan(before);
  await reply(3, 3);

  // Another tab maximized over the conversation: a reply that lands is left unread.
  await openAgentPage(page, 'plans', 'plan-page', 'plan.html');
  await sideStrip(page).getByRole('tab', { name: 'plan.html' }).click();
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(mod);
  await page.keyboard.press('k');
  await page.keyboard.press('m');
  await page.keyboard.up(mod);
  await expect(conversation(page)).toBeHidden();
  before = await marks();
  await reply(4, 3);
  await expect(page.getByTestId('orchestration-session-plans').locator('[data-unread]')).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(await marks()).toBe(before);
  // Back to the conversation: now it's read.
  await sideStrip(page).getByTestId('restore-region').click();
  await expect(conversation(page)).toBeVisible();
  await expect.poll(marks).toBeGreaterThan(before);
  await reply(5, 5);

  // The window loses focus (the document may still think it has it): a reply stays unread.
  await focus(false);
  before = await marks();
  await reply(6, 5);
  await expect(page.getByTestId('orchestration-session-plans').locator('[data-unread]')).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(await marks()).toBe(before);
  await focus(true);
  await expect.poll(marks).toBeGreaterThan(before);
});

test('1 picks in a Session\'s column, and ⌘↩ sends it and moves on to the next (D-653)', async ({ page }) => {
  const approvals = sessionApprovalsSnapshot();
  const [realUse, q20] = approvals.items;
  const q21: NotifyItem = { ...realUse, id: 'q21', title: 'Q-21: Rename the org setting?', choices: [{ label: 'Rename it', recommended: true }, { label: 'Keep the name' }], createdAt: Date.now() - 60_000 };
  const waiting = { ...approvals, items: [realUse, q20, q21], queue: ['q21', 'q20', 'real-use'] };
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { notifySnapshot: waiting, initialConfig: { todosEnabled: false } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expect(page.locator('.xterm-helper-textarea').first()).toBeAttached();
  await page.waitForTimeout(1_000);
  // SAFETY: installElectronApiMock adds these controls before the app loads.
  const emit = (next: NotifySnapshot) => page.evaluate(([snapshot]) => (window as typeof window & { __paneTestElectronMock: { emitNotifySnapshot: (value: NotifySnapshot) => void } }).__paneTestElectronMock.emitNotifySnapshot(snapshot), [next] as const);
  // SAFETY: installElectronApiMock adds these controls before the app loads.
  const answers = () => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: { getNotifyCommands: () => unknown[] } }).__paneTestElectronMock.getNotifyCommands());

  await page.getByTestId('session-approvals-button').click();
  const split = page.getByTestId('session-approval-overlay');
  await expect(split.getByTestId('approval-title')).toHaveText(q21.title);
  await expect(split.getByTestId('approval-recommended')).toHaveText('Recommended');
  await split.getByRole('radio', { name: /Keep the name/ }).focus();
  await page.keyboard.press('1');
  await expect(split.getByRole('radio', { name: /Rename it/ })).toHaveAttribute('aria-checked', 'true');
  expect(await answers()).toEqual([]);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(answers).toEqual([{ type: 'answer', id: 'q21', answer: { picks: ['Rename it'] }, version: 1 }]);
  await emit({ ...waiting, items: [realUse, q20, { ...q21, state: 'sent', answerSummary: 'Rename it' }], queue: ['q20', 'real-use'] });
  await expect(split.getByTestId('approval-title')).toHaveText(q20.title);
  await expect(split.getByTestId('approval-sent-before')).toContainText('Sent “Rename it” to Plan demo');
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="approval-column"]')))).toBe(true);
});

test('T-88: a Session\'s approvals open newest first, and the column moves on to the next after each Send, then closes with a toast (T-156)', async ({ page }, testInfo) => {
  const approvals = sessionApprovalsSnapshot();
  const [realUse, q20] = approvals.items;
  const q21: NotifyItem = { ...realUse, id: 'q21', title: 'Q-21: Rename the org setting?', choices: [{ label: 'Rename it', recommended: true }, { label: 'Keep the name' }], createdAt: Date.now() - 60_000 };
  const waiting = { ...approvals, items: [realUse, q20, q21], queue: ['q21', 'q20', 'real-use'] };
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { notifySnapshot: waiting, initialConfig: { todosEnabled: false } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expectChatAlone(page);
  // The Session's terminal focuses itself when its first activation finishes; let that happen
  // before typing, so the keys below land where the test puts them.
  await expect(page.locator('.xterm-helper-textarea').first()).toBeAttached();
  await page.waitForTimeout(1_000);
  // SAFETY: installElectronApiMock adds these controls before the app loads.
  const emit = (next: NotifySnapshot) => page.evaluate(([snapshot]) => (window as typeof window & { __paneTestElectronMock: { emitNotifySnapshot: (value: NotifySnapshot) => void } }).__paneTestElectronMock.emitNotifySnapshot(snapshot), [next] as const);
  // SAFETY: installElectronApiMock adds these controls before the app loads.
  const answers = () => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: { getNotifyCommands: () => unknown[] } }).__paneTestElectronMock.getNotifyCommands());

  // Newest first: asked 1, 4 and 17 minutes ago.
  await page.getByTestId('session-approvals-button').click();
  const split = page.getByTestId('session-approval-overlay');
  await expect(split.getByTestId('approval-title')).toHaveText(q21.title);
  await expect(split.getByTestId('approval-pager')).toHaveText('1 of 3');
  await page.screenshot({ path: testInfo.outputPath('t88-04-session-newest-first.png') });

  // 1 picks, ⌘↩ sends; the column stays open on the next one, with focus in it.
  await split.getByRole('radio', { name: /Rename it/ }).focus();
  await page.keyboard.press('1');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(answers).toEqual([{ type: 'answer', id: 'q21', answer: { picks: ['Rename it'] }, version: 1 }]);
  await emit({ ...waiting, items: [realUse, q20, { ...q21, state: 'sent', answerSummary: 'Rename it' }], queue: ['q20', 'real-use'] });
  await expect(split.getByTestId('approval-title')).toHaveText(q20.title);
  await expect(split.getByTestId('approval-sent-before')).toContainText('Sent “Rename it” to Plan demo');
  await expect(split.getByTestId('approval-sent-before')).toContainText('2 left');
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="approval-column"]')))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('t88-05-session-next-after-send.png') });

  // Two questions: a number for each, then send.
  await page.keyboard.press('1');
  await split.getByRole('radio', { name: /One train/ }).focus();
  await page.keyboard.press('1');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(answers).toHaveLength(2);
  await emit({ ...waiting, items: [realUse, { ...q20, state: 'sent', answerSummary: 'Yes, turn it on · One train' }, { ...q21, state: 'answered' }], queue: ['real-use'] });
  await expect(split.getByTestId('approval-title')).toHaveText(realUse.title);
  await page.keyboard.press('2');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(answers).toHaveLength(3);
  await emit({ ...waiting, items: [{ ...realUse, state: 'sent', answerSummary: 'Copy to dev' }, { ...q20, state: 'answered' }, { ...q21, state: 'answered' }], queue: [] });

  // None left: the column closes, back to what it covered, and a toast says what was sent (T-156).
  await expect(split).toHaveCount(0);
  await expect(page.getByTestId('approval-caught-up')).toHaveCount(0);
  await expect(page.getByTestId('approval-sent-toast')).toContainText('Sent “Copy to dev” to Plan demo');
  await page.screenshot({ path: testInfo.outputPath('t156-06-session-back-with-toast.png') });

  // A new approval for the Session opens its column again.
  const q22: NotifyItem = { ...q21, id: 'q22', title: 'Q-22: Ship the docs today?', createdAt: Date.now() };
  await emit({ ...waiting, items: [{ ...realUse, state: 'answered' }, q22], queue: ['q22'] });
  await expect(page.getByTestId('session-approval-overlay').getByTestId('approval-title')).toHaveText(q22.title);
});

test('D-121: Close, with a reason or none, moves a Session\'s column on as Send does: from the last card to the one above, then back with no toast', async ({ page }, testInfo) => {
  const approvals = sessionApprovalsSnapshot();
  const [realUse, q20] = approvals.items;
  const q21: NotifyItem = { ...realUse, id: 'q21', title: 'Q-21: Rename the org setting?', choices: [{ label: 'Rename it', recommended: true }, { label: 'Keep the name' }], createdAt: Date.now() - 60_000 };
  const waiting = { ...approvals, items: [realUse, q20, q21], queue: ['q21', 'q20', 'real-use'] };
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { notifySnapshot: waiting, initialConfig: { todosEnabled: false } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expectChatAlone(page);
  // SAFETY: installElectronApiMock adds these controls before the app loads.
  const emit = (next: NotifySnapshot) => page.evaluate(([snapshot]) => (window as typeof window & { __paneTestElectronMock: { emitNotifySnapshot: (value: NotifySnapshot) => void } }).__paneTestElectronMock.emitNotifySnapshot(snapshot), [next] as const);
  // SAFETY: installElectronApiMock adds these controls before the app loads.
  const commands = () => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: { getNotifyCommands: () => unknown[] } }).__paneTestElectronMock.getNotifyCommands());
  const closed = (item: NotifyItem, reason = ''): NotifyItem => ({ ...item, state: 'expired', closed: { by: 'you', reason, at: Date.now() } });

  await page.getByTestId('session-approvals-button').click();
  const split = page.getByTestId('session-approval-overlay');
  // The last card, 3 of 3, as in the report: closed with a reason.
  await split.getByRole('button', { name: 'Next approval' }).click();
  await split.getByRole('button', { name: 'Next approval' }).click();
  await expect(split.getByTestId('approval-pager')).toHaveText('3 of 3');
  await expect(split.getByTestId('approval-title')).toHaveText(realUse.title);
  await split.getByTestId('approval-close-item').click();
  await split.getByTestId('approval-composer').getByRole('textbox').fill('no longer relevant, I already handled it');
  await page.screenshot({ path: testInfo.outputPath('d121-01-closing-last-card.png') });
  await split.getByTestId('approval-close-send').click();
  await expect.poll(commands).toEqual([{ type: 'close', id: 'real-use', reason: 'no longer relevant, I already handled it' }]);
  await emit({ ...waiting, items: [closed(realUse, 'no longer relevant, I already handled it'), q20, q21], queue: ['q21', 'q20'] });
  // It moves on: the nearest card above it, never staying on the closed one.
  await expect(split.getByTestId('approval-title')).toHaveText(q20.title);
  await expect(split.getByTestId('approval-pager')).toHaveText('2 of 2');
  await expect(split.getByTestId('approval-sent-before')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('d121-02-moved-on-after-close.png') });

  // Closed with no reason: the same.
  await split.getByTestId('approval-close-item').click();
  await split.getByTestId('approval-close-send').click();
  await expect.poll(commands).toHaveLength(2);
  expect((await commands())[1]).toEqual({ type: 'close', id: 'q20' });
  await emit({ ...waiting, items: [closed(realUse), closed(q20), q21], queue: ['q21'] });
  await expect(split.getByTestId('approval-title')).toHaveText(q21.title);

  // The last one closed: the column goes back, and no toast says anything was sent.
  await split.getByTestId('approval-close-item').click();
  await split.getByTestId('approval-close-send').click();
  await expect.poll(commands).toHaveLength(3);
  await emit({ ...waiting, items: [closed(realUse), closed(q20), closed(q21)], queue: [] });
  await expect(split).toHaveCount(0);
  await expect(page.getByTestId('approval-sent-toast')).toHaveCount(0);
});

test('an approval covers the Session\'s right split exactly, and ✕ shows it again unchanged; with no split it opens one and ✕ collapses it', async ({ page }, testInfo) => {
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { notifySnapshot: sessionApprovalsSnapshot(), initialConfig: { todosEnabled: false } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expectChatAlone(page);

  // J3: no split open. The approval opens a split of its own, and ✕ collapses it.
  const stage = page.locator('.panel-group-tab-bar');
  await page.getByTestId('session-approvals-button').click();
  const split = page.getByTestId('session-approval-overlay');
  await expect(split).toBeVisible();
  await expect(split.getByTestId('approval-pager')).toHaveText('1 of 2');
  await expect(split.getByTestId('approval-column-close')).toHaveAccessibleName('Close split');
  const created = testInfo.outputPath('session-approval-created-split.png');
  await page.screenshot({ path: created });
  await testInfo.attach('session-approval-created-split.png', { path: created, contentType: 'image/png' });
  // Newest first (T-88): Q-20, then Real use. Paging keeps the same split.
  await expect(split.getByTestId('approval-title')).toContainText('Q-20');
  await expect(split.getByTestId('approval-question')).toHaveCount(2);
  await split.getByRole('button', { name: 'Next approval' }).click();
  await expect(split.getByTestId('approval-title')).toContainText('Real use');
  await split.getByTestId('approval-column-close').click();
  await expect(split).toHaveCount(0);
  await expect(stage).toHaveCount(0);

  // J1: a right split is open. The approval lays over it exactly; nothing under it moves.
  await page.evaluate(() => {
    // SAFETY: installElectronApiMock adds these controls before the app loads.
    const mock = (window as typeof window & { __paneTestElectronMock: { emitPanelCreated: (panel: ToolPanel) => void; emitPanelActivation: (request: PanelActivationRequest) => void } }).__paneTestElectronMock;
    const now = new Date(0).toISOString();
    const sessionId = '__orchestration_session_plansterminal__';
    mock.emitPanelCreated({ id: 'plan-page', sessionId, type: 'browser', title: 'plan.html', state: { isActive: true, hasBeenViewed: false, customState: { currentUrl: 'about:blank' } }, metadata: { createdAt: now, lastActiveAt: now, position: 5, openPlacement: 'split' } });
    mock.emitPanelActivation({ sessionId, panelId: 'plan-page', placement: 'split' });
  });
  await expect(stage).toHaveCount(1);
  const right = page.locator('[data-panel-group-id]').nth(1);
  const left = page.locator('[data-panel-group-id]').nth(0);
  const [rightBefore, leftBefore] = [await layoutBox(right), await layoutBox(left)];
  await page.getByTestId('session-approvals-button').click();
  const overlay = page.getByTestId('session-approval-overlay');
  await expect(overlay).toBeVisible();
  await expect(overlay.getByTestId('approval-column-close')).toHaveAccessibleName('Back to plan.html');
  const covered = await layoutBox(overlay);
  expect(covered).toEqual(rightBefore);
  // The split underneath stays mounted at its size, and the chat beside it doesn't move.
  expect(await layoutBox(right)).toEqual(rightBefore);
  expect(await layoutBox(left)).toEqual(leftBefore);
  // The approval covers that side's "+", so there is one with the Session's controls: its tab goes under the approval, which names it.
  await addToolButton(page).first().click();
  await page.getByRole('menuitem', { name: 'Browser', exact: true }).click();
  await expect(overlay.getByTestId('approval-column-close')).toHaveAccessibleName('Back to Browser');
  await stage.getByRole('tab', { name: 'plan.html', includeHidden: true }).evaluate((tab: HTMLElement) => tab.click());
  await expect(overlay.getByTestId('approval-column-close')).toHaveAccessibleName('Back to plan.html');
  const over = testInfo.outputPath('session-approval-over-split.png');
  await page.screenshot({ path: over });
  await testInfo.attach('session-approval-over-split.png', { path: over, contentType: 'image/png' });
  await overlay.getByTestId('approval-column-close').click();
  await expect(overlay).toHaveCount(0);
  await expect(stage.getByRole('tab', { name: 'plan.html' })).toHaveAttribute('aria-selected', 'true');
  expect(await layoutBox(right)).toEqual(rightBefore);
});

/** Which side of the Session has keyboard focus: the approval column, a split group, or neither. */
async function sessionFocusSide(page: Page): Promise<{ side: 'column' | 'group' | 'other'; group: string | null; tag: string | null }> {
  return page.evaluate(() => {
    const active = document.activeElement;
    const column = active?.closest('[data-testid="session-approval-overlay"]');
    const group = active?.closest('[data-panel-group-id]')?.getAttribute('data-panel-group-id') ?? null;
    return { side: column ? 'column' as const : group ? 'group' as const : 'other' as const, group, tag: active?.tagName ?? null };
  });
}

test('D-335: the split keys move focus between the Session chat and its approval column both ways, and the column carries the accent only while it has focus', async ({ page }, testInfo) => {
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', new Date(0).toISOString())], [], { notifySnapshot: sessionApprovalsSnapshot(), initialConfig: { todosEnabled: false } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await expectChatAlone(page);
  // The agent's terminal focuses itself once its first refresh finishes; let it, so it can't take focus back mid-test.
  await expect(page.locator('[data-panel-group-id] .xterm-helper-textarea').first()).toBeFocused({ timeout: 15_000 });
  const columnTab = (scope: Locator) => scope.getByTestId('approval-tab').and(page.locator('[aria-selected="true"]'));

  for (const placement of ['split', 'over'] as const) {
    if (placement === 'over') {
      // A right split is open: the approval lays over it, and focus must land in the approval, not the page under it.
      await page.evaluate(() => {
        // SAFETY: installElectronApiMock adds these controls before the app loads.
        const mock = (window as typeof window & { __paneTestElectronMock: { emitPanelCreated: (panel: ToolPanel) => void; emitPanelActivation: (request: PanelActivationRequest) => void } }).__paneTestElectronMock;
        const now = new Date(0).toISOString();
        const sessionId = '__orchestration_session_plansterminal__';
        mock.emitPanelCreated({ id: 'plan-page', sessionId, type: 'browser', title: 'plan.html', state: { isActive: true, hasBeenViewed: false, customState: { currentUrl: 'about:blank' } }, metadata: { createdAt: now, lastActiveAt: now, position: 5, openPlacement: 'split' } });
        mock.emitPanelActivation({ sessionId, panelId: 'plan-page', placement: 'split' });
      });
      await expect(page.locator('.panel-group-tab-bar')).toHaveCount(1);
    }
    await page.getByTestId('session-approvals-button').click();
    const column = page.getByTestId('session-approval-overlay');
    await expect(column).toBeVisible();

    // Start typing in the agent's tab on the left: the keys must work from a text field too.
    const left = page.locator('[data-panel-group-id]').first();
    const leftGroup = await left.getAttribute('data-panel-group-id');
    await left.locator('[role="tabpanel"]:not([aria-hidden="true"]) .xterm-helper-textarea').focus();
    await expect.poll(() => sessionFocusSide(page)).toMatchObject({ side: 'group', group: leftGroup });
    await expect(columnTab(column)).toHaveAttribute('data-focused', 'false');

    // Right: into the approval column, with the accent moving with it.
    await page.keyboard.press('ControlOrMeta+Alt+ArrowRight');
    await expect.poll(() => sessionFocusSide(page)).toMatchObject({ side: 'column' });
    await expect(columnTab(column)).toHaveAttribute('data-focused', 'true');
    const shot = testInfo.outputPath(`session-focus-column-${placement}.png`);
    await page.screenshot({ path: shot });
    await testInfo.attach(`session-focus-column-${placement}.png`, { path: shot, contentType: 'image/png' });

    // Left: back to the chat.
    await page.keyboard.press('ControlOrMeta+Alt+ArrowLeft');
    await expect.poll(() => sessionFocusSide(page)).toMatchObject({ side: 'group', group: leftGroup });
    await expect(columnTab(column)).toHaveAttribute('data-focused', 'false');

    // F6 reaches the column too.
    await page.keyboard.press('F6');
    await expect.poll(() => sessionFocusSide(page)).toMatchObject({ side: 'column' });
    await page.keyboard.press('Shift+F6');
    await expect.poll(() => sessionFocusSide(page)).toMatchObject({ side: 'group', group: leftGroup });

    await column.getByTestId('approval-column-close').click();
    await expect(column).toHaveCount(0);
  }
});

const PERSON_KEY_OVERRIDES = { 'cycle-tab-prev-a': 'mod+alt+[', 'cycle-tab-next-d': 'mod+alt+]', 'focus-group-left': 'mod+shift+[', 'focus-group-right': 'mod+shift+]', 'focus-sidebar': 'mod+e' };
const MAC = process.platform === 'darwin';
const JOURNEY_KEYS = [
  { name: 'the person\'s keys', config: { appearanceMode: 'fixed', theme: 'light-rounded', keyboardShortcutOverrides: PERSON_KEY_OVERRIDES },
    sidebar: 'ControlOrMeta+e', left: 'ControlOrMeta+Shift+BracketLeft', right: 'ControlOrMeta+Shift+BracketRight', prevTab: 'ControlOrMeta+Alt+BracketLeft', nextTab: 'ControlOrMeta+Alt+BracketRight' },
  { name: 'the default keys', config: { appearanceMode: 'fixed', theme: 'dark' },
    sidebar: 'ControlOrMeta+0', left: 'ControlOrMeta+Alt+ArrowLeft', right: 'ControlOrMeta+Alt+ArrowRight',
    prevTab: MAC ? 'Meta+Shift+BracketLeft' : 'Control+PageUp', nextTab: MAC ? 'Meta+Shift+BracketRight' : 'Control+PageDown' },
] as const;

for (const keys of JOURNEY_KEYS) {
  test(`D-336: the keyboard journey, sidebar → chat → approval column and back, with ${keys.name}`, async ({ page }, testInfo) => {
    const now = new Date(0).toISOString();
    const chatAgent = { id: '__orchestration_panel_plans_claude', sessionId: '__orchestration_session_plansterminal__', type: 'chat', title: 'Plan demo · Claude Code',
      state: { isActive: true, hasBeenViewed: true, customState: { agent: 'claude', launch: { kind: 'new' }, cwd: '/tmp/pane-fixtures', status: 'idle', orchestrationSessionId: 'plans' } },
      metadata: { createdAt: now, lastActiveAt: now, position: 0 } };
    await installSessionsFixture(page, [
      sessionFixture('alpha', 'Alpha work', '', '', now),
      sessionFixture('plans', 'Plan demo', '', '', now),
      sessionFixture('gamma', 'Gamma work', '', '', now),
    ], [], {
      notifySnapshot: sessionApprovalsSnapshot(), initialPanels: [chatAgent],
      initialConfig: { todosEnabled: false, ...keys.config },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page);
    // Where the person was: in the Session, its approval column open beside the chat.
    await page.getByTestId('orchestration-session-plans').click();
    await page.getByTestId('session-approvals-button').click();
    const column = page.getByTestId('session-approval-overlay');
    await expect(column).toBeVisible();
    const chatBox = page.getByRole('textbox', { name: 'Message Claude' });
    const columnTab = column.getByTestId('approval-tab').and(page.locator('[aria-selected="true"]'));
    const row = (name: string) => page.getByRole('button', { name: new RegExp(`^Open Session ${name}`) });

    /**
     * Which regions carry a focus mark, read from what is drawn, not from class names: the sidebar
     * (it has focus), the chat (it has focus: it has no tab to underline), an accent underline under the column's active tab.
     */
    const marks = () => page.evaluate(() => {
      // An unfocused side's open tab keeps a grey line, the theme's muted text colour; only the accent marks focus.
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.color = 'var(--color-text-muted)';
      const grey = getComputedStyle(probe).color;
      probe.remove();
      const quiet = (color: string) => color === grey;
      const underlined = (tab: Element) => {
        const style = getComputedStyle(tab);
        const inset = /(rgba?\([^)]*\)|oklch\([^)]*\)|color\([^)]*\)) 0px -2px 0px 0px inset/.exec(style.boxShadow);
        return Boolean(inset && !quiet(inset[1]));
      };
      const sidebar = Boolean(document.activeElement?.closest('[data-focus-region="sidebar"]'));
      const chat = document.activeElement?.closest('[data-panel-group-id]') ? 1 : 0;
      const column = Array.from(document.querySelectorAll('[data-approval-tab][aria-selected="true"]')).filter(underlined).length;
      return { sidebar: sidebar ? 1 : 0, chat, column };
    });
    let shot = 0;
    const step = async (name: string, marked: 'sidebar' | 'chat' | 'column') => {
      // Step 8, throughout: exactly one region is marked, and it is the one with focus.
      await expect.poll(marks).toEqual({ sidebar: 0, chat: 0, column: 0, [marked]: 1 });
      shot += 1;
      const path = testInfo.outputPath(`${String(shot).padStart(2, '0')}-${name}.png`);
      await page.screenshot({ path });
      await testInfo.attach(path.split('/').pop() ?? name, { path, contentType: 'image/png' });
    };

    // 1. The sidebar key puts the cursor on the open Session's row.
    await page.keyboard.press(keys.sidebar);
    await expect(row('Plan demo')).toBeFocused();
    await step('sidebar', 'sidebar');
    // 2. j/k (and ↓/↑) walk the Sessions.
    await page.keyboard.press('j');
    await expect(row('Gamma work')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('k');
    await expect(row('Alpha work')).toBeFocused();
    await step('sidebar-walk', 'sidebar');
    await page.keyboard.press('ArrowDown');
    await expect(row('Plan demo')).toBeFocused();
    // 3 and 4. Enter opens the Session and lands straight in its chat box; Enter again keeps it there.
    await page.keyboard.press('Enter');
    await expect(chatBox).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(chatBox).toBeFocused();
    await page.keyboard.type('draft');
    await step('chat', 'chat');
    // 5. Right: the approval column, its first tab marked.
    await page.keyboard.press(keys.right);
    await expect(column.getByTestId('approval-column')).toBeFocused();
    await expect(columnTab).toHaveText('Decide');
    await step('column', 'column');
    // The chat's card for the open approval: a neutral grey outline and an "Open" label, never blue (D-343).
    const cards = page.getByTestId('session-approval-card');
    const openCard = cards.and(page.locator('[data-open]'));
    await expect(openCard).toHaveCount(1);
    await expect(openCard.getByTestId('session-approval-card-open-label')).toHaveText('Open');
    await expect(cards.getByTestId('session-approval-card-open-label')).toHaveCount(1);
    const outline = await openCard.evaluate((card) => {
      const probe = (value: string) => {
        const el = document.createElement('span');
        el.style.color = value;
        document.body.append(el);
        const color = getComputedStyle(el).color;
        el.remove();
        return color;
      };
      const ring = /(rgba?\([^)]*\)) 0px 0px 0px 1px/.exec(getComputedStyle(card).boxShadow)?.[1];
      return { ring, grey: probe('var(--color-text-tertiary)'), accent: probe('var(--color-interactive-primary)') };
    });
    expect(outline.ring).toBe(outline.grey);
    expect(outline.ring).not.toBe(outline.accent);
    // 6. The tab keys walk the column's tabs while it has focus.
    await page.keyboard.press(keys.nextTab);
    await expect(columnTab).toHaveText('Explainer');
    await step('column-next-tab', 'column');
    await page.keyboard.press(keys.prevTab);
    await expect(columnTab).toHaveText('Decide');
    await expect(column.getByTestId('approval-column')).toBeFocused();
    // 7. Left: back in the chat box, the draft kept. The sidebar key goes back to the same row; Esc returns.
    await page.keyboard.press(keys.left);
    await expect(chatBox).toBeFocused();
    await expect(chatBox).toHaveValue('draft');
    await step('back-to-chat', 'chat');
    await page.keyboard.press(keys.sidebar);
    await expect(row('Plan demo')).toBeFocused();
    await step('sidebar-again', 'sidebar');
    await page.keyboard.press('Escape');
    await expect(chatBox).toBeFocused();
    // Esc in the column goes back to the chat it sits beside.
    await page.keyboard.press(keys.right);
    await expect(column.getByTestId('approval-column')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(chatBox).toBeFocused();
    await step('esc-from-column', 'chat');
    // Closing the column from the keyboard puts focus back in the chat, never on nothing.
    await page.keyboard.press(keys.right);
    await column.getByTestId('approval-column-close').focus();
    await page.keyboard.press('Enter');
    await expect(column).toHaveCount(0);
    await expect(chatBox).toBeFocused();
    await step('closed-column', 'chat');
  });
}

test('T-11: Dismissing the dock\'s first card shows the next one, after either pager moved the selection', async ({ page }) => {
  const base = sessionApprovalsSnapshot();
  const [, worker] = base.items;
  const now = Date.now();
  const items = (['A', 'B', 'C'] as const).map((name, at) => ({ ...worker, id: `q-${name}`, title: `Approval ${name}`, createdAt: now - (30 - at) * 60_000 }));
  const at = new Date(0).toISOString();
  // The Session's chat, where the dock sits above the composer.
  const chat = { id: '__orchestration_panel_plans_claude', sessionId: '__orchestration_session_plansterminal__', type: 'chat', title: 'Plan demo · Claude Code',
    state: { isActive: true, hasBeenViewed: true, customState: { agent: 'claude', launch: { kind: 'new' }, cwd: '/tmp/pane-fixtures', status: 'idle', orchestrationSessionId: 'plans' } },
    metadata: { createdAt: at, lastActiveAt: at, position: 0 } };
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', at)], [], {
    notifySnapshot: { ...base, items, queue: items.map(item => item.id) }, initialPanels: [chat],
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  const title = page.getByTestId('session-approval-card-title');
  const pager = page.getByTestId('session-approval-card-pager');
  // Newest first (T-88): C, B, A. The dock pages back to A and opens it; the column's pager then
  // wraps to C, which the dock follows.
  await page.getByTestId('session-approval-card-prev').click();
  await expect(title).toHaveText('Approval A');
  await page.getByTestId('session-approval-card-open').click();
  const column = page.getByTestId('approval-column');
  await expect(column.getByTestId('approval-pager')).toHaveText('3 of 3');
  await column.getByRole('button', { name: 'Next approval' }).click();
  await expect(title).toHaveText('Approval C');

  // Dismissing C shows B, the next one, with the focus on the card itself.
  await page.getByTestId('session-approval-card-dismiss').focus();
  await page.keyboard.press('Enter');
  await expect(title).toHaveText('Approval B');
  await expect(pager).toHaveText('1 of 2');
  await expect(page.getByTestId('session-approval-card')).toBeFocused();
});

test('a worker\'s approval in the Session column goes to its Pane, on the asking tab', async ({ page }) => {
  const now = new Date(0).toISOString();
  const workerTab = { id: 'panel-worker', sessionId: 'pane-worker', type: 'logs', title: 'doozy-overhaul logs', state: { isActive: true, hasBeenViewed: true }, metadata: { createdAt: now, lastActiveAt: now, position: 0 } };
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', now)], [paneFixture('pane-worker', 'doozy-overhaul')], { notifySnapshot: sessionApprovalsSnapshot(), initialPanels: [workerTab] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  await page.getByTestId('session-approvals-button').click();
  const column = page.getByTestId('approval-column');
  // Q-20 is the newest, so it opens first (T-88).
  await expect(column.getByTestId('approval-title')).toContainText('Q-20');
  await column.getByRole('button', { name: 'Go to Pane' }).click();
  await expect(column).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /doozy-overhaul logs/ })).toHaveAttribute('aria-selected', 'true');
});

test('F-8: opened cold from the sidebar count, the approval waits for the saved split and lays over it', async ({ page }) => {
  const sessionId = '__orchestration_session_plansterminal__';
  const now = new Date(0).toISOString();
  // A saved layout from before the restart: the conversation, and plan.html split to its right.
  const planPage = { id: 'plan-page', sessionId, type: 'browser', title: 'plan.html', state: { isActive: true, hasBeenViewed: true, customState: { currentUrl: 'about:blank' } }, metadata: { createdAt: now, lastActiveAt: now, position: 5 } };
  const savedLayout = { version: 1, root: { type: 'split', id: 's1', direction: 'row', sizes: [50, 50], children: [
    { type: 'group', id: 'g1', panelIds: ['__orchestration_panel_plans_claude'], activePanelId: '__orchestration_panel_plans_claude' },
    { type: 'group', id: 'g2', panelIds: ['plan-page'], activePanelId: 'plan-page' },
  ] }, focusedGroupId: 'g1' };
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', now)], [], { notifySnapshot: sessionApprovalsSnapshot(), rememberPaneLayouts: true, initialPanels: [planPage], initialLayout: savedLayout });
  // The Session's tools load slowly, as on a cold start, so the approval is open before its layout is.
  await page.addInitScript(() => {
    const invoke = window.electronAPI.invoke;
    window.electronAPI.invoke = async (channel, ...args) => {
      if (channel === 'panels:checkInitialized' || channel === 'panels:get-layout') await new Promise(resolve => setTimeout(resolve, 400));
      return invoke(channel, ...args);
    };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').hover();
  await page.getByTestId('session-approvals-count-button').click();
  await expect(page.locator('.panel-group-tab-bar')).toHaveCount(1);
  await expect(page.getByTestId('session-approval-overlay')).toBeVisible();
  await expect(page.getByTestId('session-approval-split')).toHaveCount(0);
});

// With arrow keys opening Sessions off: Pane reads a Session one call after another, behind
// a skeleton. On (the default, T-87), a Session not held keeps the previous one on screen, dimmed.
test('A Session opens behind one skeleton of its workspace: bones only past 150 ms, unbroken from record to layout', async ({ page }) => {
  // With Pane's title bar, as on macOS: a window without one has a row of controls above the chat.
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' }));
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    sessionFixture('alpha', 'Alpha', 'Alpha goal.', 'Alpha context.', '2026-09-16T12:00:00.000Z'),
    sessionFixture('beta', 'Beta', 'Beta goal.', 'Beta context.', '2026-09-16T12:01:00.000Z'),
  ], [], { initialConfig: { arrowKeysOpenSessions: false } });
  await page.clock.install();
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-alpha').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Alpha', exact: true })).toBeAttached({ timeout: 10_000 });

  // Beta's record takes 400 ms. Time only moves when the test moves it.
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.evaluate(() => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { setOrchestrationGetDelay: (delayMs: number) => void } };
    mockWindow.__paneTestElectronMock.setOrchestrationGetDelay(400);
    document.querySelector<HTMLElement>('[data-testid="orchestration-session-beta"]')?.click();
  });
  const bones = (state: 'waiting' | 'visible') => page.locator(`[data-testid="session-workspace-skeleton"] [data-skeleton="${state}"]`);

  await page.clock.runFor(140);
  // The chat and the terminal bar, with no tab row over the chat.
  await expect(bones('waiting')).toHaveCount(2);
  await expect(bones('visible')).toHaveCount(0);
  await expect(page.getByRole('status', { name: 'Opening Beta' })).toBeAttached();

  await page.clock.runFor(20);
  await expect(bones('visible')).toHaveCount(2);

  // The record arrives and the layout step draws the same skeleton: its bones stay up, with no 150 ms gap.
  await page.clock.runFor(260);
  await expect(page.locator('[data-session-content-id]')).toBeAttached();
  await expect(page.locator('[data-skeleton="waiting"]')).toHaveCount(0);
  await expect(page.locator('[data-skeleton="visible"]').first()).toBeAttached();
});

const profileCalls = (page: Page) => page.evaluate(() => {
  // SAFETY: installSessionsFixture adds this control before the app loads.
  const mockWindow = window as typeof window & { __paneTestElectronMock: { getProfileCalls: () => Array<{ action: string; sessionId: string; ref?: string }> } };
  return mockWindow.__paneTestElectronMock.getProfileCalls();
});

for (const theme of ['light', 'night-owl']) {
  test(`Switch profile switches at once with Undo, asks first across agents, and Reload clears its changed note (T-63, J7, J8, ${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const profile = (ref: string, harness: string, hidden = false) => ({ ref, plugin: ref.split('/')[0], version: '1.0.0', harness, hidden });
    await installSessionsFixture(page, [
      { ...sessionFixture('plan', 'Session profiles plan', '', '', '2026-09-16T12:00:00.000Z'), agentProfile: { ref: 'greenfield/orchestrator', hash: 'h' }, agentProfileChanged: true },
      { ...sessionFixture('blog', 'Weekend blog post', '', '', '2026-09-16T12:01:00.000Z'), agentProfile: { ref: 'pane/claude', hash: 'h' } },
    ], [], {
      initialConfig: { theme, chatTabsEnabled: true, sessionProfilesEnabled: true },
      agentFarmProfiles: { profiles: [
        profile('pane/claude', 'claude', true), profile('pane/codex', 'codex', true),
        profile('greenfield/orchestrator', 'claude'), profile('greenfield/planner', 'claude'), profile('greenfield/reviewer', 'codex'),
        // A default install has many profiles: the submenu must still fit the window (QA F1).
        ...Array.from({ length: 20 }, (_, index) => profile(`extra/p${index}`, 'claude')),
      ] },
    });
    await gotoApp(page);
    await dismissStartupDialogs(page);
    const row = page.getByTestId('orchestration-session-plan');
    const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}-${theme}.png`) });

    // A changed profile is said by the row's label and in the menu.
    await expect(row).toHaveAccessibleName(/Profile changed since this Session took it/);
    await row.click({ button: 'right' });
    const reload = page.getByTestId('session-reload-profile');
    await expect(reload).toContainText('Reload profile');
    await expect(reload.getByText('changed')).toHaveCount(1);
    await page.getByTestId('session-switch-profile').hover();
    const submenu = page.getByTestId('session-switch-profile-menu');
    await expect(submenu).toBeVisible();
    await expect(submenu.getByText('Profiles on this computer')).toBeVisible();
    await expect(submenu.getByRole('menuitemradio', { name: /Greenfield orchestrator/ })).toHaveAttribute('aria-checked', 'true');
    await expect(submenu.getByTestId('session-switch-choice-profile:greenfield/reviewer')).toContainText('greenfield/reviewer · new conversation');
    await expect(submenu.getByTestId('session-switch-choice-agent:codex')).toContainText('no profile · new conversation');
    await expect(submenu.getByTestId('session-switch-choice-profile:extra/p19')).toBeAttached();
    const fits = await page.getByTestId('session-switch-profile-menu').evaluate(node => {
      const box = node.closest('[data-terminal-popover]')!.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= window.innerHeight;
    });
    expect(fits).toBe(true);
    await shot('j15-switch-submenu');

    // A Claude profile: at once, with Undo.
    await submenu.getByRole('textbox', { name: 'Filter profiles' }).fill('plan');
    await expect(submenu.getByRole('menuitemradio')).toHaveCount(1);
    await submenu.getByRole('textbox', { name: 'Filter profiles' }).press('Enter');
    await expect(submenu).toHaveCount(0);
    const toast = page.getByRole('status').filter({ hasText: 'now runs Greenfield planner' });
    await expect(toast).toContainText('Session profiles plan now runs Greenfield planner · conversation kept');
    await expect(row.getByTestId('profile-avatar')).toHaveAttribute('aria-label', 'Profile Greenfield planner');
    await shot('j7-switch-undo-toast');
    await toast.getByRole('button', { name: 'Undo' }).click();
    // Undo names the agent the Session ran before, so a profile variant comes back too (review F-9).
    await expect.poll(() => profileCalls(page)).toEqual([
      { action: 'switch', sessionId: 'plan', ref: 'greenfield/planner', agent: 'claude' },
      { action: 'switch', sessionId: 'plan', ref: 'greenfield/orchestrator', agent: 'claude' },
    ]);
    await expect(row.getByTestId('profile-avatar')).toHaveAttribute('aria-label', 'Profile Greenfield orchestrator');

    // Codex: asks first, and Cancel changes nothing. By keyboard: Shift+F10, then → opens the submenu.
    await row.focus();
    await page.keyboard.press('Shift+F10');
    await page.getByTestId('session-switch-profile').focus();
    await page.keyboard.press('ArrowRight');
    await expect(submenu.getByRole('textbox', { name: 'Filter profiles' })).toBeFocused();
    await page.keyboard.type('review');
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Start a new Codex conversation?' });
    await expect(sheet).toContainText('Codex can\'t continue a Claude conversation, so a new one starts here and is given this transcript to read first.');
    await expect(sheet).toContainText('Same Session, folder and Panes.');
    await shot('j8-cross-agent-confirm');
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await expect(sheet).toHaveCount(0);
    expect((await profileCalls(page)).length).toBe(2);
    await row.click({ button: 'right' });
    await page.getByTestId('session-switch-profile').click();
    await page.keyboard.type('review');
    await page.keyboard.press('Enter');
    await sheet.getByRole('button', { name: 'Switch' }).click();
    await expect.poll(async () => (await profileCalls(page)).at(-1)).toEqual({ action: 'switch', sessionId: 'plan', ref: 'greenfield/reviewer', agent: 'codex' });
    // No Undo for a new conversation.
    await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);

    // Reload clears the changed mark; a Session with nothing new says "up to date".
    await expect(row).not.toHaveAccessibleName(/Profile changed/);
    const blog = page.getByTestId('orchestration-session-blog');
    await blog.click({ button: 'right' });
    await expect(page.getByTestId('session-reload-profile')).toContainText('up to date');
    // The icon keeps its width beside the note (QA F2).
    expect((await layoutBox(page.getByTestId('session-reload-profile').locator('svg'))).width).toBe(16);
    await shot('j15-session-menu');
    await page.getByTestId('session-reload-profile').click();
    await expect.poll(async () => (await profileCalls(page)).at(-1)).toEqual({ action: 'reload', sessionId: 'blog' });
  });
}

// T-218, T-220: switched to another computer, this sidebar lists that computer's Sessions, whose profiles change only if it lets this one.
const ON_STUDIO: JsonObject = { chatTabsEnabled: true, sessionProfilesEnabled: true, remoteDaemon: { host: { config: { enabled: false, listenHost: '127.0.0.1', listenPort: 42137, pairingRequired: true, allowInsecureHttpOnLoopback: true }, clients: [] },
      client: { mode: 'remote', activeProfileId: 'studio', profiles: [{ id: 'studio', label: 'Studio', baseUrl: 'https://studio.example:8443', token: 'paired', transport: 'http+sse' }],
        computers: [{ id: 'studio', label: 'Studio', routes: [{ id: 'public:https://studio.example:8443', kind: 'public', source: 'manual', baseUrl: 'https://studio.example:8443', token: 'paired' }] }] } } };

test('Switch and Reload profile are disabled, with the reason, while the window shows another computer with an older Pane (T-218)', async ({ page }) => {
  await installSessionsFixture(page, [
    { ...sessionFixture('plan', 'Session profiles plan', '', '', '2026-09-16T12:00:00.000Z'), agentProfile: { ref: 'greenfield/orchestrator', hash: 'h' }, agentProfileChanged: true },
  ], [], {
    initialConfig: ON_STUDIO,
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('orchestration-session-plan').click({ button: 'right' });
  for (const id of ['session-switch-profile', 'session-reload-profile']) {
    await expect(page.getByTestId(id)).toHaveAttribute('aria-disabled', 'true');
    await page.getByTestId(id).click({ force: true });
  }
  await expect(page.getByTestId('session-profile-blocked')).toHaveText('This Session runs on Studio, and its profile changes only there. Open Pane on Studio and right-click the Session.');
  await expect(page.getByTestId('session-switch-profile-menu')).toHaveCount(0);
  expect(await profileCalls(page)).toEqual([]);
});

test('Switch and Reload profile work on the owner\'s other computer while the window shows it (T-220)', async ({ page }) => {
  await installSessionsFixture(page, [
    { ...sessionFixture('plan', 'Session profiles plan', '', '', '2026-09-16T12:00:00.000Z'), agentProfile: { ref: 'greenfield/orchestrator', hash: 'h' }, agentProfileChanged: true },
  ], [], {
    initialConfig: ON_STUDIO,
    machines: {
      machineConnections: {
        machines: [{ id: 'studio', label: 'Studio', kind: 'remote', status: 'online', offlineSince: null, profileChanges: true }],
        reads: { studio: { 'chat-tab:profiles': { profiles: [{ ref: 'greenfield/reviewer', plugin: 'greenfield', version: '1.0.0', harness: 'codex', hidden: false }] } } },
      },
      machineRunAnswers: { studio: { 'reload-profile': { success: true, data: {} } } },
    },
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const row = page.getByTestId('orchestration-session-plan');
  await row.click({ button: 'right' });
  await page.getByTestId('session-switch-profile').click();
  await expect(page.getByTestId('session-switch-profile-menu').getByText('Profiles on Studio')).toBeVisible();
  await page.getByTestId('session-switch-choice-profile:greenfield/reviewer').click();
  const sheet = page.getByRole('dialog', { name: 'Start a new Codex conversation?' });
  await expect(sheet).toContainText('This Session runs on Studio. Codex (OpenAI) on Studio gets the transcript.');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await row.click({ button: 'right' });
  await page.getByTestId('session-reload-profile').click();
  // Sent to Studio by name, never to whichever computer the window shows by then.
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installSessionsFixture builds on the base mock, which has this control.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getMachineRuns: () => Array<{ machineId: string; command: { type: string } }> } };
    return mockWindow.__paneTestElectronMock.getMachineRuns().filter(run => run.command.type.endsWith('-profile'));
  })).toEqual([{ machineId: 'studio', command: { type: 'reload-profile', sessionId: 'plan', request: { expect: { agent: 'claude', ref: 'greenfield/orchestrator' } } } }]);
  expect(await profileCalls(page)).toEqual([]);
});

// A note appearing or clearing must not remount the row's button, or keyboard focus drops to <body>.
// The notes are in the row's name, so the tooltip doesn't describe the row too (read once, not twice).
test('a Session row keeps keyboard focus when its profile note appears and clears, and says the note once', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [
    { ...sessionFixture('plan', 'Session profiles plan', '', '', '2026-09-16T12:00:00.000Z'), agentProfile: { ref: 'greenfield/orchestrator', hash: 'h' } },
  ], [], {
    initialConfig: { chatTabsEnabled: true, sessionProfilesEnabled: true },
    agentFarmProfiles: { profiles: [{ ref: 'greenfield/orchestrator', plugin: 'greenfield', version: '1.0.0', harness: 'claude', hidden: false }] },
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const row = page.getByTestId('orchestration-session-plan');
  const setChanged = (value: boolean) => page.evaluate((changed) => {
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { setOrchestrationProfileChanged: (sessionId: string, value: boolean) => void } };
    mockWindow.__paneTestElectronMock.setOrchestrationProfileChanged('plan', changed);
  }, value);

  await expect(row).toHaveAccessibleName('Open Session Session profiles plan');
  await row.focus();
  await expect(row).toBeFocused();
  // Tags this button, so a remounted one (which wouldn't carry the tag) fails the checks below.
  await row.evaluate(node => { node.dataset.sameNode = 'yes'; });

  await setChanged(true);
  await expect(row).toHaveAccessibleName(/Profile changed since this Session took it/);
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute('data-same-node', 'yes');

  // Keyboard focus opens the tooltip; the note is in the name, so the tooltip isn't also the description.
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(row).toBeFocused();
  await expect(page.getByTestId('row-note-profile-changed')).toBeVisible();
  await expect(row).not.toHaveAttribute('aria-describedby', /.+/);
  await expect(row).toHaveAccessibleDescription('');

  await setChanged(false);
  await expect(row).toHaveAccessibleName('Open Session Session profiles plan');
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute('data-same-node', 'yes');
  await expect(page.getByTestId('row-note-profile-changed')).toHaveCount(0);
});

// Review F-10: another window turns Profiles off while a confirmation or an Undo waits.
test('a waiting Switch confirmation and Undo go away when Profiles turns off (T-63 PR 4)', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const profile = (ref: string, harness: string, hidden = false) => ({ ref, plugin: ref.split('/')[0], version: '1.0.0', harness, hidden });
  await installSessionsFixture(page, [
    { ...sessionFixture('plan', 'Session profiles plan', '', '', '2026-09-16T12:00:00.000Z'), agentProfile: { ref: 'greenfield/orchestrator', hash: 'h' } },
  ], [], {
    initialConfig: { chatTabsEnabled: true, sessionProfilesEnabled: true },
    agentFarmProfiles: { profiles: [profile('pane/claude', 'claude', true), profile('greenfield/orchestrator', 'claude'), profile('greenfield/planner', 'claude'), profile('greenfield/reviewer', 'codex')] },
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const row = page.getByTestId('orchestration-session-plan');
  const turnProfiles = (on: boolean) => page.evaluate(async (value) => {
    // SAFETY: installSessionsFixture builds on the base mock, which has these controls.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { emitHostClientsChanged: (clients: never[]) => void } };
    await window.electronAPI.config.update({ sessionProfilesEnabled: value });
    // Main announces the new config to every window.
    mockWindow.__paneTestElectronMock.emitHostClientsChanged([]);
  }, on);
  const pick = async (filter: string) => {
    await row.click({ button: 'right' });
    await page.getByTestId('session-switch-profile').click();
    await page.keyboard.type(filter);
    await page.keyboard.press('Enter');
  };

  await pick('review');
  const sheet = page.getByRole('dialog', { name: 'Start a new Codex conversation?' });
  await expect(sheet).toBeVisible();
  await turnProfiles(false);
  await expect(sheet).toHaveCount(0);

  await turnProfiles(true);
  await pick('plan');
  const toast = page.getByRole('status').filter({ hasText: 'now runs Greenfield planner' });
  await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
  await turnProfiles(false);
  await expect(toast).toHaveCount(0);
  expect((await profileCalls(page)).length).toBe(1);
});

for (const theme of ['light', 'night-owl']) {
  test(`Switch profile and Reload profile stay out of the Session menu with Profiles off, as on main (T-63 PR 4, ${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    // A Session that took a profile while Profiles was on, whose plugin has changed since.
    await installSessionsFixture(page, [
      { ...sessionFixture('plan', 'Session profiles plan', '', '', '2026-09-16T12:00:00.000Z'), agentProfile: { ref: 'greenfield/orchestrator', hash: 'h' }, agentProfileChanged: true },
    ], [], {
      initialConfig: { theme, chatTabsEnabled: true, sessionProfilesEnabled: false },
      agentFarmProfiles: { profiles: [{ ref: 'greenfield/orchestrator', plugin: 'greenfield', version: '1.0.0', harness: 'claude', hidden: false }] },
    });
    await gotoApp(page);
    await dismissStartupDialogs(page);
    const row = page.getByTestId('orchestration-session-plan');
    await expect(row).not.toHaveAccessibleName(/Profile changed/);
    await row.click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Session actions for Session profiles plan' });
    // Switch to chat carries a note under it (here, that the mock can't preview); only the item's start matters.
    await expect(menu.getByRole('menuitem')).toHaveText(['Pin Session', 'Pause Session', 'Snooze…H', 'Triggers…', 'Rename Session…', /^Switch to chat…/, 'Move to machine…', 'Archive Session']);
    await expect(page.getByTestId('session-switch-profile')).toHaveCount(0);
    await expect(page.getByTestId('session-reload-profile')).toHaveCount(0);
    // main's 192px menu.
    expect((await layoutBox(menu.locator('xpath=..'))).width).toBe(192);
    await page.screenshot({ path: testInfo.outputPath(`menu-profiles-off-${theme}.png`) });
    expect(await profileCalls(page)).toEqual([]);
  });

  // T-83 P3: greenfield 0.1.0 removed most profiles; a Session that ran one asks the person to pick again.
  test(`A Session whose profile is gone says so, can't Reload, and asks to pick a profile again (T-83 P3, ${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await installSessionsFixture(page, [
      { ...sessionFixture('old', 'Ran a removed profile', '', '', '2026-09-16T12:00:00.000Z'), agentProfile: { ref: 'greenfield/implementer', hash: 'h' }, agentProfileGone: true },
    ], [], {
      initialConfig: { theme, chatTabsEnabled: true, sessionProfilesEnabled: true },
      agentFarmProfiles: { profiles: [{ ref: 'greenfield/orchestrator', plugin: 'greenfield', version: '0.1.0', harness: 'claude', hidden: false, title: 'Orchestrator' }] },
    });
    await gotoApp(page);
    await dismissStartupDialogs(page);
    const row = page.getByTestId('orchestration-session-old');
    await expect(row).toHaveAccessibleName(/Profile gone from Agent Farm: .*Switch profile to pick one again/);
    await row.screenshot({ path: testInfo.outputPath(`row-profile-gone-${theme}.png`) });
    await row.click({ button: 'right' });
    await expect(page.getByTestId('session-switch-profile-pick-again')).toHaveText('pick again');
    const reload = page.getByTestId('session-reload-profile');
    await expect(reload).toContainText('profile gone');
    await expect(reload).toHaveAttribute('aria-disabled', 'true');
    await page.screenshot({ path: testInfo.outputPath(`menu-profile-gone-${theme}.png`) });
    // aria-disabled keeps it focusable; a click does nothing.
    await reload.dispatchEvent('click');
    expect(await profileCalls(page)).toEqual([]);
  });
}

// An approval that came back updated ("ready again") used to put a blue dot beside the count. The row's
// tooltip and accessible name say it now, and the count's name counts it.
for (const profilesOn of [false, true]) {
  test(`an approval ready again shows no dot on its Session row; the tooltip says it, Profiles ${profilesOn ? 'on' : 'off'}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await installSessionsFixture(page, [
      sessionFixture('reset', 'Company Reset', '', '', '2026-09-16T12:00:00.000Z'),
    ], [], {
      initialConfig: { chatTabsEnabled: true, sessionProfilesEnabled: profilesOn },
      notifySnapshot: { settings: { ...DEFAULT_NOTIFY_SETTINGS }, history: [], items: [
        { id: 'q-ready', ui: 'approve', title: 'Apply migration?', source: { name: 'checkout', agent: 'Claude', session: { id: 'reset', name: 'Company Reset' } }, state: 'waiting', createdAt: Date.now(), readyAgain: Date.now() },
      ] },
    });
    await gotoApp(page);
    await dismissStartupDialogs(page);
    const row = page.getByTestId('orchestration-session-reset');
    await expect(row.getByTestId('session-approvals-count')).toHaveText('1');
    await expect(row.getByTestId('session-approvals-count')).toHaveAccessibleName('1 approval waiting, 1 ready again');
    await expect(row.locator('.bg-status-info')).toHaveCount(0);
    await expect(row).toHaveAccessibleName('Open Session Company Reset. 1 approval waiting for you. 1 approval updated and ready again');
    await row.getByText('Company Reset').hover();
    await expect(page.getByTestId('row-note-ready-again')).toHaveText('1 approval updated and ready again');
    await page.screenshot({ path: testInfo.outputPath(`row-ready-again-${profilesOn ? 'profiles-on' : 'profiles-off'}.png`) });
  });
}

for (const profilesOn of [false, true]) {
  test(`a working Session's spinner opens its tooltip with Profiles ${profilesOn ? 'on' : 'off'}, the row's actions still work, and the row announces one status (T-163)`, async ({ page }) => {
    const attachedAt = '2026-11-30T10:00:00.000Z';
    const assoc = (...ids: string[]) => ids.map(paneId => ({ paneId, panelIds: [], attachedAt }));
    await installSessionsFixture(page, [
      sessionFixture('s2', 'Custom Pricing', '', '', '2026-11-30T10:02:00.000Z', assoc('p2', 'p3')),
    ], ['p2', 'p3'].map((id, index) => paneFixture(id, ['Pricing API', 'Old plans'][index])), profilesOn ? { initialConfig: { chatTabsEnabled: true, sessionProfilesEnabled: true } } : {});
    await page.addInitScript(() => {
      type ActivityList = () => Promise<{ success: true; data: Array<{ sessionId: string; state: 'working' | 'idle'; workingPanes: number }> }>;
      // SAFETY: installSessionsFixture defines orchestrationSessions before the app loads.
      const api = (window as typeof window & { electronAPI: { orchestrationSessions: { activityList?: ActivityList } } }).electronAPI;
      api.orchestrationSessions.activityList = async () => ({ success: true, data: [{ sessionId: 's2', state: 'working', workingPanes: 2 }] });
    });
    await gotoApp(page);
    await dismissStartupDialogs(page);
    await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only object before the app loads.
      const mock = (window as typeof window & { __paneTestElectronMock: { emitPanelAgentStatus: (panelId: string, sessionId: string, state: string) => void } }).__paneTestElectronMock;
      for (const id of ['p2', 'p3']) mock.emitPanelAgentStatus(`${id}-tab`, id, 'working');
    });
    const button = page.getByTestId('orchestration-session-s2').first();
    // The row: its open button and its hover slot.
    const row = button.locator('xpath=..');
    await button.getByText('Custom Pricing').hover();
    // With Profiles on the hover slot covers the row's spinner and shows a copy of it, which screen readers skip.
    await expect(row.getByRole('status')).toHaveCount(1);
    await expect(row.getByRole('status')).toHaveAccessibleName('2 agents working');
    const icon = row.getByTestId('session-activity-icon').last();
    await icon.hover();
    await expect(page.getByRole('tooltip')).toHaveText('2 agents workingPricing APIOld plans');
    await page.mouse.move(0, 0);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    // The actions button and the row itself still answer a click.
    await button.getByText('Custom Pricing').hover();
    await row.getByRole('button', { name: 'Actions for Custom Pricing' }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await button.getByText('Custom Pricing').click();
    await expect(button).toHaveAttribute('aria-current', 'page');
  });
}

test('⌘F after Open on a chat\'s approval card searches the column that opened, not the chat', async ({ page }) => {
  const base = sessionApprovalsSnapshot();
  const [, worker] = base.items;
  const now = Date.now();
  const items = (['A', 'B'] as const).map((name, at) => ({ ...worker, id: `q-${name}`, title: `Approval ${name} about the lighthouse`, createdAt: now - (30 - at) * 60_000 }));
  const at = new Date(0).toISOString();
  const chat = { id: '__orchestration_panel_plans_claude', sessionId: '__orchestration_session_plansterminal__', type: 'chat', title: 'Plan demo · Claude Code',
    state: { isActive: true, hasBeenViewed: true, customState: { agent: 'claude', launch: { kind: 'new' }, cwd: '/tmp/pane-fixtures', status: 'idle', orchestrationSessionId: 'plans' } },
    metadata: { createdAt: at, lastActiveAt: at, position: 0 } };
  await installSessionsFixture(page, [sessionFixture('plans', 'Plan demo', '', '', at)], [], {
    notifySnapshot: { ...base, items, queue: items.map(item => item.id) }, initialPanels: [chat],
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('orchestration-session-plans').click();
  const bar = (id: string) => page.locator(`[data-find-bar="${id}"]`);
  // The card in the chat is the chat's text: ⌘F there searches the chat, the card included.
  await page.getByTestId('session-approval-card').click();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(bar(chat.id).getByRole('textbox', { name: 'Find' })).toBeFocused();
  await page.keyboard.type('lighthouse');
  await expect(bar(chat.id)).toContainText('1 of 1');
  await page.keyboard.press('Escape');
  await expect(bar(chat.id)).toHaveCount(0);

  // Open puts the card in the column beside the chat; ⌘F then searches that column.
  await page.getByTestId('session-approval-card-open').click();
  await expect(page.getByTestId('approval-column').getByTestId('approval-title')).toHaveText(/lighthouse/);
  await page.keyboard.press('ControlOrMeta+f');
  const columnInput = bar('approval:session:plans').getByRole('textbox', { name: 'Find' });
  await expect(columnInput).toBeFocused();
  await page.keyboard.type('lighthouse');
  await expect(bar('approval:session:plans')).toContainText(/1 of [1-9]/);
  await expect(bar(chat.id)).toHaveCount(0);
  await page.keyboard.press('Escape');

  // The card's Explainer button, from the keyboard: the button stays in the chat, ⌘F searches the column.
  await page.getByTestId('session-approval-card-summary').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('approval-column').getByRole('tab', { name: /Explainer/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ControlOrMeta+f');
  await expect(columnInput).toBeFocused();
  await expect(bar(chat.id)).toHaveCount(0);
});

test('Session Groups stays out of the sidebar until its Experimental switch is on, while the Snooze item stays (D-673)', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installSessionsFixture(page, [sessionFixture('alpha', 'Checkout latency fix', 'Goal.', 'Context.', '2026-12-16T12:00:00.000Z')]);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const row = page.getByTestId('orchestration-session-alpha');
  await expect(row).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('session-group-tiles')).toHaveCount(0);
  await row.click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Session actions for Checkout latency fix' }).getByRole('menuitem', { name: /^Snooze…/ })).toBeVisible();
  await page.keyboard.press('Escape');

  const setSwitch = async (enabled: boolean) => {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await expect(page.getByTestId('settings-page')).toBeVisible();
    await page.getByRole('button', { name: 'Advanced', exact: true }).click();
    const toggle = page.getByRole('switch', { name: 'Session Groups' });
    await expect(toggle).toHaveAttribute('aria-checked', String(!enabled));
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', String(enabled));
    await page.getByRole('button', { name: 'Back', exact: true }).click();
  };
  await setSwitch(true);
  const tiles = page.getByTestId('session-group-tiles');
  await expect(tiles.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('session-group-new')).toBeVisible();

  await setSwitch(false);
  await expect(page.getByTestId('session-group-tiles')).toHaveCount(0);
  await expect(row).toBeVisible();
});
