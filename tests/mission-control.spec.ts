import { expect, test, type Page } from '@playwright/test';
import type { JsonObject } from '../shared/validation/boundaryDecoder';
import { installElectronApiMock, gotoApp } from './electronApiMock';

const project = {
  id: 1,
  name: 'Alpha',
  path: '/tmp/alpha',
  active: true,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const session = {
  id: 'agent-session',
  name: 'Agent session',
  projectId: 1,
  worktreePath: '/tmp/alpha-agent',
  prompt: '',
  status: 'stopped',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastActivity: '2026-01-01T00:00:00.000Z',
  output: [],
  jsonMessages: [],
  permissionMode: 'ignore',
  toolType: 'none',
  archived: false,
  isHidden: false,
  isFavorite: false,
};

const agent = {
  panelId: 'agent-panel',
  sessionId: session.id,
  sessionName: session.name,
  projectId: 1,
  projectName: 'Alpha',
  worktreePath: session.worktreePath,
  worktreeName: 'alpha-agent',
  panelTitle: 'Claude',
  agentType: 'claude',
  isPermanent: false,
  isLive: true,
};

async function boot(page: Page, initialConfig: JsonObject = {}) {
  await installElectronApiMock(page, {
    initialConfig,
    initialProjects: [project],
    initialSessions: [session],
    initialMissionControlAgents: [agent],
    initialUiState: { expandedProjects: [1], repositoriesSectionExpanded: true },
  });
  await gotoApp(page);
  await expect(page.getByTestId('sidebar').first()).toBeVisible({ timeout: 10_000 });
}

async function setMissionControlSetting(page: Page, enabled: boolean) {
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await expect(page.getByTestId('settings-page')).toBeVisible();
  await page.getByRole('button', { name: 'Advanced', exact: true }).click();
  const toggle = page.getByRole('switch', { name: 'Mission Control' });
  await expect(toggle).toHaveAttribute('aria-checked', String(!enabled));
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(enabled));
  await page.getByRole('button', { name: 'Back', exact: true }).click();
}

const missionControlHeading = (page: Page) => page.getByRole('heading', { name: 'Mission Control', level: 1 });

test.describe('Mission Control experimental setting', () => {
  test('stays out of the sidebar until the setting is turned on', async ({ page }) => {
    await boot(page);
    await expect(page.getByText('Agent session').first()).toBeVisible();
    await expect(page.getByTestId('mission-control-nav')).toHaveCount(0);

    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(page.getByRole('navigation', { name: 'Compact sidebar' })).toBeVisible();
    await expect(page.getByTestId('compact-mission-control')).toHaveCount(0);

    await setMissionControlSetting(page, true);
    await page.getByTestId('compact-mission-control').click();
    await expect(missionControlHeading(page)).toBeVisible();
    await expect(page.getByText('snapshot for agent-panel')).toBeVisible();
  });

  test('leaves the grid when the setting is turned off', async ({ page }) => {
    await boot(page, { missionControlEnabled: true });
    await page.getByTestId('mission-control-nav').click();
    await expect(missionControlHeading(page)).toBeVisible();

    await setMissionControlSetting(page, false);
    await expect(missionControlHeading(page)).toHaveCount(0);
    await expect(page.getByTestId('mission-control-nav')).toHaveCount(0);
  });
});

/** A Pane for the board, with the agent tile Mission Control lists for it when it has one. */
function boardPane(id: string, name: string, gitStatus?: JsonObject) {
  const paneSession: JsonObject = { ...session, id, name, worktreePath: `/tmp/alpha-${id}` };
  if (gitStatus) paneSession.gitStatus = gitStatus;
  return {
    session: paneSession,
    agent: {
      ...agent,
      panelId: `${id}-agent`,
      sessionId: id,
      sessionName: name,
      worktreePath: `/tmp/alpha-${id}`,
      worktreeName: `alpha-${id}`,
    },
  };
}

const boardPanes = {
  blocked: boardPane('board-blocked', 'upgrade-orm'),
  working: boardPane('board-working', 'rate-limit'),
  review: boardPane('board-review', 'csv-export', { state: 'clean', prState: 'OPEN', prNumber: 412, prUrl: 'https://example.test/pull/412' }),
  done: boardPane('board-done', 'lockout-banner', { state: 'clean', prState: 'MERGED', prNumber: 409, prUrl: 'https://example.test/pull/409' }),
  idle: boardPane('board-idle', 'cleanup-flags'),
};

async function emitAgentStatus(page: Page, panelId: string, sessionId: string, state: string) {
  await page.evaluate(({ panelId, sessionId, state }) => {
    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    const mock = (window as typeof window & { __paneTestElectronMock: {
      emitPanelAgentStatus(panelId: string, sessionId: string, state: string): void;
    } }).__paneTestElectronMock;
    mock.emitPanelAgentStatus(panelId, sessionId, state);
  }, { panelId, sessionId, state });
}

const boardColumn = (page: Page, column: string) => page.getByTestId(`mission-control-board-column-${column}`);
const boardCard = (page: Page, sessionId: string) =>
  page.locator(`[data-testid="mission-control-board-card"][data-session-id="${sessionId}"]`);

test.describe('Mission Control board', () => {
  test('sorts Panes into columns, remembers the layout, previews on hover and opens on click', async ({ page }, testInfo) => {
    const { blocked, working, review, done, idle } = boardPanes;
    await installElectronApiMock(page, {
      initialConfig: { missionControlEnabled: true },
      initialProjects: [project],
      // The idle Pane has no agent: it is a Pane on the board, not a tile in the grid.
      initialSessions: [blocked, working, review, done, idle].map(pane => pane.session),
      initialMissionControlAgents: [blocked, working, review, done].map(pane => pane.agent),
      initialUiState: { expandedProjects: [1], repositoriesSectionExpanded: true },
    });
    await gotoApp(page);
    await expect(page.getByTestId('sidebar').first()).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('mission-control-nav').click();
    await expect(missionControlHeading(page)).toBeVisible();
    await emitAgentStatus(page, blocked.agent.panelId, blocked.session.id, 'blocked');
    await emitAgentStatus(page, working.agent.panelId, working.session.id, 'working');
    for (const pane of [review, done]) await emitAgentStatus(page, pane.agent.panelId, pane.session.id, 'idle');

    // Grid is the default: one tile per agent, no board.
    const layout = page.getByRole('group', { name: 'Layout' });
    await expect(layout.getByRole('button', { name: 'Grid' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('mission-control-board')).toHaveCount(0);
    await expect(page.getByText(`snapshot for ${blocked.agent.panelId}`)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('01-grid.png') });

    await layout.getByRole('button', { name: 'Board' }).click();
    await expect(page.getByTestId('mission-control-board')).toBeVisible();
    // Grid-only controls leave the bar.
    await expect(page.getByRole('group', { name: 'Group agents by' })).toHaveCount(0);

    // Every Pane appears exactly once, in the column its state picks.
    await expect(page.getByTestId('mission-control-board-card')).toHaveCount(5);
    await expect(boardColumn(page, 'needs-you').getByTestId('mission-control-board-card')).toHaveCount(1);
    await expect(boardColumn(page, 'needs-you')).toContainText(blocked.session.name);
    await expect(boardColumn(page, 'working')).toContainText(working.session.name);
    await expect(boardColumn(page, 'working')).toContainText(idle.session.name);
    await expect(boardColumn(page, 'in-review')).toContainText(review.session.name);
    await expect(boardColumn(page, 'in-review')).toContainText('#412');
    await expect(boardColumn(page, 'done')).toContainText(done.session.name);
    // The idle Pane with no agent and no PR sits in Working, faded, below the running one.
    await expect(boardCard(page, idle.session.id)).toHaveClass(/opacity-60/);
    await expect(boardCard(page, working.session.id)).not.toHaveClass(/opacity-60/);
    await page.mouse.move(5, 5);
    await page.screenshot({ path: testInfo.outputPath('02-board.png') });

    // A Pane moves column live when its agent blocks.
    await emitAgentStatus(page, working.agent.panelId, working.session.id, 'blocked');
    await expect(boardColumn(page, 'needs-you')).toContainText(working.session.name);
    await expect(boardColumn(page, 'working').getByTestId('mission-control-board-card')).toHaveCount(1);
    await emitAgentStatus(page, working.agent.panelId, working.session.id, 'working');
    await expect(boardColumn(page, 'working')).toContainText(working.session.name);

    // The layout survives leaving Mission Control and coming back, and a reload.
    await page.getByRole('button', { name: idle.session.name, exact: true }).first().click();
    await expect(missionControlHeading(page)).toHaveCount(0);
    await page.getByTestId('mission-control-nav').click();
    await expect(page.getByTestId('mission-control-board')).toBeVisible();
    await expect(layout.getByRole('button', { name: 'Board' })).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(page.getByTestId('sidebar').first()).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('mission-control-nav').click();
    await expect(page.getByTestId('mission-control-board')).toBeVisible();
    await emitAgentStatus(page, blocked.agent.panelId, blocked.session.id, 'blocked');

    // Hovering a card shows its agent's screen; leaving hides it.
    const blockedCard = boardCard(page, blocked.session.id);
    await expect(blockedCard.getByText(`snapshot for ${blocked.agent.panelId}`)).toHaveCount(0);
    await blockedCard.hover();
    await expect(blockedCard.getByText(`snapshot for ${blocked.agent.panelId}`)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('03-board-hover.png') });
    await page.mouse.move(5, 5);
    await expect(blockedCard.getByText(`snapshot for ${blocked.agent.panelId}`)).toHaveCount(0);

    // Clicking a card opens its Pane.
    await blockedCard.getByRole('button').first().click();
    await expect(missionControlHeading(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: blocked.session.name, exact: true }).first()).toHaveAttribute('aria-current', 'page');
  });
});
