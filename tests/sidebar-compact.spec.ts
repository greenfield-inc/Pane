import { expect, test } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';
import { dismissStartupDialogs, installSessionsFixture, layoutBox, paneFixture, sessionFixture } from './orchestrationSessionsFixture';
import type { JsonObject } from '../shared/validation/boundaryDecoder';
import { collapseSidebar, projects, session } from './sidebarCompactFixture';

test.describe('compact sidebar', () => {
  for (const sessionProfilesEnabled of [true, false]) {
    test(`snoozed Sessions line up with the rows above (profiles: ${sessionProfilesEnabled})`, async ({ page }) => {
      const at = '2026-12-16T12:00:00.000Z';
      await installSessionsFixture(page, [
        sessionFixture('awake', 'Checkout speed', 'Goal.', 'Context.', at),
        { ...sessionFixture('asleep', 'Invoice export', 'Goal.', 'Context.', at), snooze: { at, until: '2099-01-01T09:00:00.000Z' } },
      ], [], { initialConfig: { theme: 'light', sessionProfilesEnabled } });
      await gotoApp(page);
      await dismissStartupDialogs(page);
      await page.getByRole('button', { name: /^Snoozed/ }).click();
      const awake = await layoutBox(page.getByTestId('sidebar').getByText('Checkout speed', { exact: true }));
      const asleep = await layoutBox(page.getByTestId('snoozed-section').getByText('Invoice export', { exact: true }));
      expect(asleep.x).toBe(awake.x);
    });
  }

  test('a scrollbar in the sidebar never changes the width of its rows', async ({ playwright, launchOptions, baseURL }) => {
    // Playwright hides scrollbars; the app does not.
    const browser = await playwright.chromium.launch({ ...launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] });
    const page = await browser.newPage({ baseURL, viewport: { width: 1200, height: 600 } });
    const at = '2026-12-16T12:00:00.000Z';
    await installSessionsFixture(page,
      Array.from({ length: 20 }, (_, index) => sessionFixture(`s${index}`, `Session ${index}`, 'Goal.', 'Context.', at)),
      [paneFixture('pane', 'Pane')], { initialConfig: { theme: 'light' } });
    await gotoApp(page);
    await dismissStartupDialogs(page);
    const list = page.getByTestId('sidebar').locator('.pane-sidebar-list');
    const measure = () => list.evaluate(element => ({ width: element.clientWidth, scrolls: element.scrollHeight > element.clientHeight }));
    const open = await measure();
    await page.getByRole('button', { name: 'Sessions', exact: true }).click();
    await expect(page.getByTestId('orchestration-session-s0')).toBeHidden();
    const closed = await measure();
    expect([open.scrolls, closed.scrolls]).toEqual([true, false]);
    expect(closed.width).toBe(open.width);
    await browser.close();
  });

  for (const [theme, layout] of [['night-owl', 'single'], ['light', 'single'], ['night-owl', 'two-row'], ['light', 'two-row']]) {
    test(`pane titles use the row width beneath quick actions (${theme}, ${layout})`, async ({ page }) => {
      const title = 'pictur-pr-web-component-sidebar-action-overlay';
      const evidence = `tmp/verify/sidebar-row-action-overlay/${theme}-${layout}`;
      await installElectronApiMock(page, {
        initialConfig: { theme },
        initialPreferences: { sidebar_pane_row_layout: layout },
        initialProjects: projects,
        initialSessions: [
          session('overlay', title, 1, { gitStatus: { prNumber: 123, prState: 'OPEN', additions: 12, deletions: 3 } }),
          session('pinned-overlay', `${title}-pinned`, 1, { isFavorite: true }),
        ],
        initialUiState: { expandedProjects: [1], repositoriesSectionExpanded: true, pinnedSectionExpanded: true },
      });
      await gotoApp(page);
      await expect(page.locator('html')).toHaveClass(new RegExp(theme));
      const pane = page.getByRole('button', { name: title, exact: true });
      const label = page.getByTestId('sidebar').getByText(title, { exact: true });
      await expect(pane).toBeVisible();
      await page.mouse.move(800, 500);
      await page.screenshot({ path: `${evidence}-idle.png` });
      const rowBox = await pane.boundingBox();
      const labelBox = await label.boundingBox();
      if (!rowBox || !labelBox) throw new Error('Pane title has no bounds');
      expect(rowBox.x + rowBox.width - labelBox.x - labelBox.width).toBeLessThanOrEqual(9);
      await pane.hover();
      const archive = page.getByRole('button', { name: `Archive ${title}`, exact: true });
      await expect(archive.locator('..')).toHaveCSS('opacity', '1');
      const actionBox = await archive.boundingBox();
      if (!actionBox) throw new Error('Archive has no bounds');
      expect(actionBox.x).toBeLessThan(labelBox.x + labelBox.width);
      const overlayBox = await archive.locator('..').boundingBox();
      if (!overlayBox) throw new Error('Action overlay has no bounds');
      expect(overlayBox.y).toBeLessThanOrEqual(labelBox.y);
      expect(overlayBox.y + overlayBox.height).toBeGreaterThanOrEqual(labelBox.y + labelBox.height);
      await page.screenshot({ path: `${evidence}-hover.png` });
      await page.evaluate(() => {
        // SAFETY: installElectronApiMock installs this event bridge before navigation.
        const mock = (window as typeof window & { __paneTestElectronMock: {
          emitPanelAgentStatus(panelId: string, sessionId: string, state: string): void;
        } }).__paneTestElectronMock;
        mock.emitPanelAgentStatus('overlay-agent', 'overlay', 'working');
        mock.emitPanelAgentStatus('overlay-agent', 'overlay', 'idle');
      });
      await expect(label).toHaveCSS('text-decoration-style', 'dashed');
      await page.screenshot({ path: `${evidence}-activity.png` });
      await pane.click();
      await expect(pane).toHaveAttribute('aria-current', 'page');
      await page.screenshot({ path: `${evidence}-active.png` });
      // The pinned Pane also has a row under its project; act on the Pinned group's row.
      const pinnedGroup = page.getByRole('group', { name: 'Pinned', exact: true });
      const unpin = pinnedGroup.getByRole('button', { name: `Unpin ${title}-pinned`, exact: true });
      await expect(unpin).toBeAttached();
      await page.mouse.move(800, 500);
      const pinnedArchive = pinnedGroup.getByRole('button', { name: `Archive ${title}-pinned`, exact: true });
      await expect(unpin.locator('..')).toHaveCSS('opacity', '1');
      await expect(pinnedArchive.locator('..')).toHaveCSS('opacity', '0');
      const pinBox = await unpin.boundingBox();
      const pinSurfaceBox = await unpin.locator('..').boundingBox();
      if (!pinBox || !pinSurfaceBox) throw new Error('Pinned action has no bounds');
      expect(pinSurfaceBox.width).toBe(pinBox.width);
      await page.screenshot({ path: `${evidence}-pinned-idle.png` });
      await unpin.hover();
      await expect(pinnedArchive.locator('..')).toHaveCSS('opacity', '1');
      await page.mouse.move(800, 500);
      await pinnedGroup.getByRole('button', { name: `${title}-pinned`, exact: true }).focus();
      await page.keyboard.press('Tab');
      await expect(pinnedArchive).toBeFocused();
      await expect(pinnedArchive.locator('..')).toHaveCSS('opacity', '1');
      await expect(pinnedArchive).toHaveCSS('outline-width', '2px');
    });
  }

  test('keeps Projects + direct while the top New button opens the chooser', async ({ page }) => {
    await installElectronApiMock(page, {
      initialProjects: projects,
      initialConfig: { theme: 'night-owl' },
    });
    await gotoApp(page);
    const projectsToggle = page.getByRole('button', { name: 'Projects', exact: true });
    await expect(projectsToggle).toBeVisible();
    await page.screenshot({ path: 'tmp/verify/sidebar-affordances/projects.png' });
    // The adjacent + stays available even when the project list is folded away.
    await projectsToggle.click();
    await projectsToggle.focus();
    await page.keyboard.press('Tab');
    const addProject = page.getByTestId('new-project');
    await expect(addProject).toBeFocused();
    await expect(addProject).toHaveAccessibleName('New project');
    await expect(addProject).toHaveCSS('outline-style', 'solid');
    await expect(addProject).toHaveCSS('outline-width', '2px');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Add New Repository' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Alpha', { exact: true })).toHaveCount(0);
    await projectsToggle.click();
    await addProject.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'New', exact: true })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Pane', exact: true })).toBeVisible();
  });

  for (const titleBar of [true, false]) {
    test(`keeps the keyboard expand control inside the rail (title bar: ${titleBar})`, async ({ page }) => {
      await installElectronApiMock(page, {
        platform: 'win32',
        windowControlsOverlayEnabled: titleBar,
        initialProjects: projects,
        initialConfig: { theme: 'night-owl' },
      });
      await gotoApp(page);
      await collapseSidebar(page);
      const expand = page.getByRole('button', { name: 'Expand sidebar', exact: true });
      await expect(expand).toHaveCount(1);
      const rail = page.getByTestId('sidebar');
      await page.screenshot({ path: `tmp/verify/sidebar-affordances/rail-${titleBar}.png` });
      await expect(rail.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
      const railBox = await rail.boundingBox();
      const buttonBox = await expand.boundingBox();
      if (!railBox || !buttonBox) throw new Error('Sidebar controls have no bounds');
      expect(buttonBox.x).toBeGreaterThanOrEqual(railBox.x);
      expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(railBox.x + railBox.width);
      expect(buttonBox.y).toBeGreaterThanOrEqual(railBox.y);
      expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(railBox.y + railBox.height);
      // Shift-Tab back from the next control proves the toggle is in the tab order.
      await expand.focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      await expect(expand).toBeFocused();
      await expect(expand).toHaveCSS('outline-style', 'solid');
      await expect(expand).toHaveCSS('outline-width', '2px');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    });
  }

  test('collapses repositories from the full sidebar using the shared section state', async ({ page }) => {
    await installElectronApiMock(page, {
      initialConfig: { theme: 'night-owl' },
      initialProjects: projects,
      initialSessions: [
        session('pinned', 'Pinned work', 1, {
          isFavorite: true,
          favoritePinnedAt: '2026-01-03T00:00:00.000Z',
        }),
        session('regular', 'Regular work', 1),
      ],
      initialUiState: {
        expandedProjects: [1],
        pinnedSectionExpanded: true,
        repositoriesSectionExpanded: true,
      },
    });

    await gotoApp(page);

    const pinnedToggle = page.getByRole('button', { name: 'Pinned', exact: true });
    // The pinned row also shows its project name, so match the project header.
    const alphaHeader = page.getByRole('button', { name: /^(Expand|Collapse) project Alpha$/ });
    const repositoriesToggle = page.getByRole('button', { name: 'Projects', exact: true });
    await expect(pinnedToggle).toBeVisible();
    await expect(repositoriesToggle).toBeVisible();
    await expect(alphaHeader).toBeVisible();

    const [pinnedBox, repositoriesBox] = await Promise.all([
      pinnedToggle.boundingBox(),
      repositoriesToggle.boundingBox(),
    ]);
    expect(repositoriesBox?.height).toBe(pinnedBox?.height);

    await repositoriesToggle.click();
    await expect(alphaHeader).toHaveCount(0);

    await collapseSidebar(page);
    await expect(page.getByTestId('compact-repositories-toggle')).toHaveAttribute('aria-expanded', 'false');
    await page.getByTestId('compact-repositories-toggle').click();
    await expect(page.getByTestId('compact-repository-1')).toBeVisible();
  });

  test('shows the full pane title when hovering a long sidebar label', async ({ page }) => {
    const longPaneTitle = 'TIP416A · Show the complete descriptive pane title in the sidebar hover popover';

    await installElectronApiMock(page, {
      initialConfig: { theme: 'night-owl' },
      initialProjects: projects,
      initialSessions: [session('pane416--show-full-pane-title-in-sidebar-hover', longPaneTitle, 1)],
      initialUiState: {
        expandedProjects: [1],
        pinnedSectionExpanded: true,
        repositoriesSectionExpanded: true,
      },
    });

    await gotoApp(page);

    await page.getByRole('button', { name: longPaneTitle, exact: true }).hover();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toBeVisible();
    await expect(tooltip.getByText(longPaneTitle, { exact: true })).toBeVisible();
    await expect(tooltip).toContainText('pane416--show-full-pane-title-in-sidebar-hover');

    await collapseSidebar(page);
    await page.getByTestId('compact-repository-pane-pane416--show-full-pane-title-in-sidebar-hover').hover();
    const compactTooltip = page.getByRole('tooltip');
    await expect(compactTooltip.getByText(longPaneTitle, { exact: true })).toHaveCount(1);
    await expect(compactTooltip).toContainText('pane416--show-full-pane-title-in-sidebar-hover');
  });

  test('keeps the hover background on the active pane in both sidebar modes', async ({ page }) => {
    await installElectronApiMock(page, {
      initialConfig: { theme: 'night-owl' },
      initialProjects: projects,
      initialSessions: [
        session('pinned', 'Pinned work', 1, {
          isFavorite: true,
          favoritePinnedAt: '2026-01-03T00:00:00.000Z',
        }),
        session('regular', 'Regular work', 1),
      ],
      initialUiState: {
        expandedProjects: [1],
        pinnedSectionExpanded: true,
        repositoriesSectionExpanded: true,
      },
    });

    await gotoApp(page);

    const repositoryButton = page.getByRole('button', { name: /project Alpha/ });
    await repositoryButton.click();
    await expect(repositoryButton).toHaveCSS('outline-style', 'none');
    await expect(repositoryButton).toHaveCSS('box-shadow', 'none');
    await repositoryButton.click();

    const fullSidebarPane = page.getByRole('button', { name: 'Regular work', exact: true });
    await fullSidebarPane.click();
    await expect(fullSidebarPane).toHaveAttribute('aria-current', 'page');
    await expect(fullSidebarPane.locator('..')).toHaveClass(/bg-surface-selected/);
    await expect(fullSidebarPane).toHaveCSS('outline-style', 'none');
    await expect(fullSidebarPane).toHaveCSS('box-shadow', 'none');
    // A pointer press shows shading only, but keyboard focus keeps a visible ring:
    // the rows are the one way to reach a Pane without a mouse. Sidebar rows are a
    // keyboard list, so their ring is 1px.
    await page.keyboard.press('Tab');
    await fullSidebarPane.focus();
    await expect(fullSidebarPane).toHaveCSS('outline-style', 'solid');
    await expect(fullSidebarPane).toHaveCSS('outline-width', '1px');
    await fullSidebarPane.evaluate(element => element.blur());
    await page.mouse.move(640, 360);
    await page.screenshot({
      path: 'test-results/sidebar-active-pane-full.png',
      clip: { x: 0, y: 0, width: 340, height: 720 },
    });

    await collapseSidebar(page);
    const compactSidebarPane = page.getByTestId('compact-repository-pane-regular');
    await expect(compactSidebarPane).toHaveClass(/bg-surface-selected/);
    await page.mouse.move(320, 180);
    await page.screenshot({
      path: 'test-results/sidebar-active-pane-compact.png',
      clip: { x: 0, y: 0, width: 180, height: 720 },
    });
  });

  test('offers archive and pin actions when a compact pane is right-clicked', async ({ page }) => {
    await installElectronApiMock(page, {
      initialConfig: { theme: 'night-owl' },
      initialProjects: projects,
      initialSessions: [
        session('pinned', 'Pinned work', 1, {
          isFavorite: true,
          favoritePinnedAt: '2026-01-03T00:00:00.000Z',
        }),
        session('regular', 'Regular work', 1),
      ],
      initialUiState: {
        expandedProjects: [1],
        pinnedSectionExpanded: true,
        repositoriesSectionExpanded: true,
      },
    });

    await gotoApp(page);
    await collapseSidebar(page);

    const regularPane = page.getByTestId('compact-repository-pane-regular');
    await regularPane.click({ button: 'right' });
    let menu = page.getByRole('menu', { name: 'Pane actions for Regular work' });
    expect((await menu.boundingBox())?.width).toBeLessThanOrEqual(230);
    await expect(menu.getByRole('menuitem').nth(0)).toHaveText('Pin');
    await expect(menu.getByRole('menuitem', { name: 'Archive', exact: true })).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Archive' }).click();
    await page.getByRole('dialog', { name: 'Archive Regular work?' }).getByRole('button', { name: 'Archive', exact: true }).click();

    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    await expect.poll(() => page.evaluate(() => (
      window as typeof window & {
        __paneTestElectronMock: { getSessionDeleteCalls: () => string[] };
      }
    ).__paneTestElectronMock.getSessionDeleteCalls())).toEqual(['regular']);

    await regularPane.click({ button: 'right' });
    menu = page.getByRole('menu', { name: 'Pane actions for Regular work' });
    await menu.getByRole('menuitem', { name: 'Pin', exact: true }).click();

    const pinnedPane = page.getByTestId('compact-pinned-pane-pinned');
    await pinnedPane.click({ button: 'right' });
    menu = page.getByRole('menu', { name: 'Pane actions for Pinned work' });
    await expect(menu.getByRole('menuitem').nth(0)).toHaveText('Unpin');
    await expect(menu.getByRole('menuitem', { name: 'Archive', exact: true })).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Unpin', exact: true }).click();

    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    await expect.poll(() => page.evaluate(() => (
      window as typeof window & {
        __paneTestElectronMock: { getSessionFavoriteToggleCalls: () => string[] };
      }
    ).__paneTestElectronMock.getSessionFavoriteToggleCalls())).toEqual(['regular', 'pinned']);
  });

  test('keeps the destructive menu item readable under the cursor', async ({ page }) => {
    await installElectronApiMock(page, {
      initialConfig: { theme: 'night-owl' },
      initialProjects: projects,
      initialSessions: [session('regular', 'Regular work', 1)],
      initialUiState: {
        expandedProjects: [1],
        pinnedSectionExpanded: true,
        repositoriesSectionExpanded: true,
      },
    });

    await gotoApp(page);
    await collapseSidebar(page);

    await page.getByTestId('compact-repository-pane-regular').click({ button: 'right' });
    const archive = page
      .getByRole('menu', { name: 'Pane actions for Regular work' })
      .getByRole('menuitem', { name: 'Archive' });

    // The menu opens under the cursor, so the item is hovered from the first frame:
    // its icon and label have to survive that state.
    await expect(archive).toHaveText('Archive');
    await expect(archive.locator('svg')).toBeVisible();
    await archive.hover();

    const painted = () => archive.evaluate((node) => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, color: style.color };
    });

    // Wait for the hover plate to finish transitioning in, then require the label
    // to still contrast with it: painting the destructive red as the background
    // swallowed the red text and left a blank slab.
    await expect
      .poll(async () => (await painted()).background)
      .not.toBe('rgba(0, 0, 0, 0)');
    const { background, color } = await painted();
    expect(background).not.toBe(color);
  });

  test('keeps the pane tooltip reachable across its whole height', async ({ page }) => {
    await installElectronApiMock(page, {
      initialConfig: { theme: 'night-owl' },
      initialProjects: projects,
      initialSessions: [session('regular', 'Regular work', 1, {
        gitStatus: {
          state: 'ahead',
          ahead: 2,
          prNumber: 474,
          prState: 'OPEN',
          prTitle: 'Compact sidebar nits',
          commitAdditions: 40,
          commitDeletions: 12,
          commitFilesChanged: 3,
        },
      })],
      initialUiState: {
        expandedProjects: [1],
        pinnedSectionExpanded: true,
        repositoriesSectionExpanded: true,
      },
    });

    await gotoApp(page);
    await collapseSidebar(page);

    await page.getByTestId('compact-repository-pane-regular').hover();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toBeVisible({ timeout: 10_000 });

    const box = await tooltip.boundingBox();
    if (!box) throw new Error('tooltip has no box');

    // Travel to the tooltip's top edge, then its bottom edge — both used to sit
    // outside the hover region and dismissed it on the way.
    await page.mouse.move(box.x + box.width / 2, box.y + 4);
    await expect(tooltip).toBeVisible();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 4);
    await expect(tooltip).toBeVisible();
    // Content that lives at the bottom of the tooltip, the part that used to be
    // unreachable: the PR state line.
    await expect(tooltip).toContainText('Open');

    // Leaving for good still dismisses it.
    await page.mouse.move(box.x + box.width + 200, box.y + box.height + 200);
    await expect(tooltip).toBeHidden({ timeout: 5_000 });
  });

  test('marks draft pull requests with the draft PR icon', async ({ page }) => {
    await installElectronApiMock(page, {
      initialConfig: { theme: 'night-owl' },
      initialProjects: projects,
      initialSessions: [
        session('draft', 'Draft work', 1, {
          gitStatus: { state: 'ahead', ahead: 1, prNumber: 501, prState: 'OPEN', prIsDraft: true },
        }),
        session('ready', 'Ready work', 1, {
          gitStatus: { state: 'ahead', ahead: 1, prNumber: 502, prState: 'OPEN', prIsDraft: false },
        }),
      ],
      initialUiState: {
        expandedProjects: [1],
        pinnedSectionExpanded: true,
        repositoriesSectionExpanded: true,
      },
    });

    await gotoApp(page);

    // The icon renders beside the row's button, so scope to the innermost row container.
    const row = (name: string) => page.locator('div')
      .filter({ has: page.getByRole('button', { name, exact: true }) })
      .last();
    const draftRow = row('Draft work');
    const readyRow = row('Ready work');
    await expect(draftRow.locator('svg.lucide-git-pull-request-draft')).toHaveCount(1);
    await expect(readyRow.locator('svg.lucide-git-pull-request-draft')).toHaveCount(0);
    await expect(readyRow.locator('svg.lucide-git-pull-request')).toHaveCount(1);
  });

  test('mirrors an expanded pinned section and collapsed repositories section', async ({ page }) => {
    await installElectronApiMock(page, {
      initialConfig: { theme: 'night-owl' },
      initialProjects: projects,
      initialSessions: [
        session('pinned', 'Pinned work', 1, {
          isFavorite: true,
          favoritePinnedAt: '2026-01-03T00:00:00.000Z',
        }),
        session('regular', 'Regular work', 1),
      ],
      initialUiState: {
        expandedProjects: [1],
        pinnedSectionExpanded: true,
        repositoriesSectionExpanded: false,
      },
    });

    await gotoApp(page);
    await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^(Expand|Collapse) project Alpha$/ })).toHaveCount(0);
    await collapseSidebar(page);

    await expect(page.getByTestId('compact-pinned-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('compact-pinned-pane-pinned')).toBeVisible();
    await expect(page.getByTestId('compact-pinned-pane-placeholder-pinned')).toBeVisible();
    await expect(page.getByTestId('compact-repositories-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('compact-repository-1')).toHaveCount(0);
    await expect(page.getByTestId('compact-repository-pane-regular')).toHaveCount(0);
    await page.mouse.move(320, 180);
    await page.screenshot({
      path: 'test-results/compact-sidebar-pinned-only.png',
      clip: { x: 0, y: 0, width: 260, height: 720 },
    });

    const paneChat = page.getByTestId('compact-pane-chat');
    await paneChat.click();
    await expect(page.getByRole('heading', { name: 'Pane Chat' })).toBeVisible();
    const activePaneChatSize = await paneChat.boundingBox();
    expect(activePaneChatSize?.width).toBe(36);
    expect(activePaneChatSize?.height).toBe(36);
    await page.mouse.move(320, 180);
    await page.screenshot({
      path: 'test-results/compact-sidebar-pane-chat-active.png',
      clip: { x: 0, y: 0, width: 360, height: 720 },
    });
  });

  test('uses repository expansion, shared filtering, and stable control sizing', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 360 });
    const extraSessions = Array.from({ length: 8 }, (_, index) =>
      session(`extra-${index}`, `Extra ${index}`, 1, {
        createdAt: `2026-01-${String(index + 10).padStart(2, '0')}T00:00:00.000Z`,
      }));

    await installElectronApiMock(page, {
      initialConfig: { theme: 'night-owl' },
      initialProjects: projects,
      initialSessions: [
        session('pinned', 'Pinned work', 1, {
          isFavorite: true,
          favoritePinnedAt: '2026-01-03T00:00:00.000Z',
        }),
        session('regular', 'Regular work', 1),
        session('beta', 'Beta work', 2),
        session('hidden', 'Hidden work', 1, { isHidden: true }),
        ...extraSessions,
      ],
      initialUiState: {
        expandedProjects: [1],
        pinnedSectionExpanded: false,
        repositoriesSectionExpanded: true,
      },
    });

    await gotoApp(page);
    await collapseSidebar(page);

    await expect(page.getByTestId('compact-pinned-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('compact-pinned-pane-pinned')).toHaveCount(0);
    await expect(page.getByTestId('compact-repository-1')).toBeVisible();
    await expect(page.getByTestId('compact-repository-pane-pinned')).toBeVisible();
    await expect(page.getByTestId('compact-repository-pane-regular')).toBeVisible();
    await expect(page.getByTestId('compact-repository-pane-beta')).toHaveCount(0);
    await expect(page.getByTestId('compact-repository-pane-hidden')).toHaveCount(0);

    await page.getByTestId('compact-repositories-toggle').click();
    await expect(page.getByTestId('compact-repositories-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('compact-repository-1')).toHaveCount(0);

    await page.getByTestId('compact-repositories-toggle').click();
    await page.getByTestId('compact-pinned-toggle').click();
    await expect(page.getByTestId('compact-pinned-pane-pinned')).toBeVisible();

    const itemSizes = await page.locator('[data-compact-rail-item]').evaluateAll(elements =>
      elements.map(element => {
        const rect = element.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      }));
    expect(itemSizes.length).toBeGreaterThan(10);
    expect(itemSizes.every(({ width, height }) => width === 36 && height === 36)).toBe(true);

    const paneChatSize = await page.getByTestId('compact-pane-chat').boundingBox();
    expect(paneChatSize?.width).toBe(36);
    expect(paneChatSize?.height).toBe(36);
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
    await page.getByTestId('compact-repository-1').scrollIntoViewIfNeeded();
    await page.mouse.move(320, 180);
    await page.screenshot({
      path: 'test-results/compact-sidebar-short-repositories.png',
      clip: { x: 0, y: 0, width: 180, height: 360 },
    });
  });

  test('pins the Projects header only when the rail has room for a row beside it', async ({ page }) => {
    const pinned = Array.from({ length: 12 }, (_, index) =>
      session(`pinned-${index}`, `Pinned ${index}`, 1, {
        isFavorite: true,
        favoritePinnedAt: `2026-01-${String(index + 10).padStart(2, '0')}T00:00:00.000Z`,
      }));
    await installElectronApiMock(page, {
      initialConfig: { theme: 'night-owl' },
      initialProjects: projects,
      initialSessions: pinned,
      initialUiState: { pinnedSectionExpanded: true, repositoriesSectionExpanded: true },
    });

    await gotoApp(page);
    await collapseSidebar(page);

    const rail = page.getByRole('navigation', { name: 'Compact sidebar' });
    const header = rail.locator('.pane-sidebar-projects-header');
    const headerPosition = () => header.evaluate(element => getComputedStyle(element).position);

    // Normal window: the pinned rows overflow, so the header rests on the rail's bottom edge.
    expect(await headerPosition()).toBe('sticky');
    const railBox = await rail.boundingBox();
    const headerBox = await header.boundingBox();
    expect(railBox && headerBox && Math.round(headerBox.y + headerBox.height)).toBe(railBox && Math.round(railBox.y + railBox.height));
    await page.getByTestId('compact-repositories-toggle').click();
    await expect(page.getByTestId('compact-repositories-toggle')).toHaveAttribute('aria-expanded', 'false');

    // Short window: the header scrolls with the rows, so the last pinned row comes fully into view.
    await page.setViewportSize({ width: 640, height: 360 });
    await expect.poll(headerPosition).toBe('static');
    const lastPinned = page.getByRole('group', { name: 'Pinned panes' }).getByRole('button').last();
    await lastPinned.scrollIntoViewIfNeeded();
    const lastBox = await lastPinned.boundingBox();
    const shortRailBox = await rail.boundingBox();
    // The rail's fixed controls leave the list less than a row here, so the list keeps one row of room.
    expect(shortRailBox?.height).toBeGreaterThanOrEqual(36);
    expect(lastBox && shortRailBox && lastBox.y + lastBox.height <= shortRailBox.y + shortRailBox.height).toBe(true);
    await lastPinned.click();
  });
});

test('rows and section headers are the same size with one computer and in All machines, and New keeps its gap', async ({ context }) => {
  const at = '2026-12-16T12:00:00.000Z';
  const sessions = [
    sessionFixture('pinned', 'Spring launch', '', '', at, [], false, true),
    ...Array.from({ length: 20 }, (_, index) => sessionFixture(`s${index}`, `Session ${index}`, '', '', at)),
    { ...sessionFixture('asleep', 'Invoice export', '', '', at), snooze: { at, until: '2099-01-01T09:00:00.000Z' } },
  ];
  const project = { id: 1, name: 'book-shelf', path: '/code/book-shelf', active: true, created_at: at, updated_at: at };
  const reads = (data: { projects: JsonObject[]; sessions: typeof sessions }) => ({
    'sessions:get-all-with-projects': { success: true, data: data.projects },
    'orchestration-sessions:list': { success: true, data: { sessions: data.sessions } },
    'panels:agent-statuses': { success: true, data: [] },
    'permission:getPending': { success: true, data: [] },
    'notify:remote-snapshot': null,
  });
  const measureView = async (allMachines: boolean, headers: string[]) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1200, height: 700 });
    await installSessionsFixture(page, sessions, [], {
      projects: [project],
      initialConfig: { theme: 'light', sessionProfilesEnabled: true },
      computers: [{ id: 'build', label: 'build-box', routes: [{ id: 'public:https://build.test', kind: 'public', source: 'manual', baseUrl: 'https://build.test', token: 't' }] }],
      machines: { initialPreferences: { sidebar_all_machines: String(allMachines) }, machineConnections: {
        machines: [
          { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
          { id: 'build', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null },
        ],
        reads: { local: reads({ projects: [{ ...project, sessions: [] }], sessions }), build: reads({ projects: [], sessions: [] }) },
      } },
    });
    await gotoApp(page);
    await dismissStartupDialogs(page);
    const sidebar = page.getByTestId('sidebar');
    const newRow = sidebar.getByRole('button', { name: 'New', exact: true });
    if (allMachines) await expect(page.getByTestId('all-machines-sidebar')).toBeVisible();
    const rows: Record<string, JsonObject> = {};
    for (const name of ['New', 'Session 0', 'Session 1', 'book-shelf']) {
      rows[name] = await sidebar.getByText(name, { exact: true }).first().evaluate(label => {
        const row = label.closest('.h-9');
        if (!row) throw new Error('The name is not in a sidebar row');
        return { height: row.getBoundingClientRect().height, left: label.getBoundingClientRect().left, font: getComputedStyle(label).fontSize };
      });
    }
    const carets: number[] = [];
    for (const name of headers) {
      const header = sidebar.getByRole('button', { name, exact: true });
      carets.push((await layoutBox(header.locator('[data-section-caret]'))).x);
    }
    const list = sidebar.locator('.pane-sidebar-list');
    const button = await layoutBox(newRow);
    const gap = (await layoutBox(list)).y - (button.y + button.height);
    return { rows, carets: [...new Set(carets)], gap };
  };
  const one = await measureView(false, ['Pinned', 'Sessions', 'Snoozed 1', 'Projects']);
  expect(one.rows['Session 0']).toMatchObject({ height: 36, font: '14.5px' });
  expect(one.carets).toHaveLength(1);
  // The list scrolls under New, so its own edge keeps the gap at every scroll position.
  expect(one.gap).toBe(8);

  expect(await measureView(true, ['Pinned', 'Sessions', 'Projects'])).toEqual(one);
});
