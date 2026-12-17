import { expect, test, type Page } from '@playwright/test';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import { collapseSidebar, session } from './sidebarCompactFixture';
import type { JsonObject } from '../shared/validation/boundaryDecoder';

// Sidebar project groups and colours, renderer only. The mock keeps saved groups in localStorage,
// so a reload reads back what the previous page saved, as main does across a restart.

const SHOTS = process.env.PROJECT_GROUPS_SHOTS_DIR;
const at = '2026-12-01T00:00:00.000Z';
const project = (id: number, name: string) => ({ id, name, path: `/code/${name}`, active: id === 1, created_at: at, updated_at: at });
const projects = [project(1, 'acme-web'), project(2, 'billing'), project(3, 'docs')];

/** Project names in the order the full sidebar lists them. */
const projectOrder = (page: Page) => page.locator('[data-sidebar-key^="project-"]:not([data-sidebar-key^="project-group-"])')
  .evaluateAll(rows => rows.map(row => row.getAttribute('aria-label')?.replace(/^(Collapse|Expand) project /, '')));

const groupHeader = (page: Page, name: string) => page.getByTestId('project-group-header').filter({ hasText: name });

async function openProjectMenu(page: Page, name: string) {
  await page.getByRole('button', { name: `Project actions for ${name}`, exact: true }).click();
}

async function openGroupMenu(page: Page, name: string) {
  await page.getByRole('button', { name: `Group actions for ${name}`, exact: true }).click();
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.locator('[data-testid="sidebar"]').screenshot({ path: `${SHOTS}/${name}.png` });
}

test('groups are made, filled, coloured, folded, kept across a restart, emptied and deleted', async ({ page }) => {
  await page.setViewportSize({ width: 1_280, height: 900 });
  await installElectronApiMock(page, {
    initialProjects: projects,
    initialSessions: [session('fix-login', 'fix-login', 1), session('invoices', 'invoices', 2)],
    initialUiState: { expandedProjects: [1, 2, 3] },
  });
  await gotoApp(page);
  await expect(page.getByRole('button', { name: 'Collapse project docs' })).toBeVisible({ timeout: 15_000 });

  // No groups: the list as before, and no group rows or colours.
  expect(await projectOrder(page)).toEqual(['acme-web', 'billing', 'docs']);
  await expect(page.getByTestId('project-group-header')).toHaveCount(0);
  await expect(page.getByTestId('project-color-dot')).toHaveCount(0);
  await shot(page, '01-no-groups');

  // A new group from billing's menu: its name field opens, and groups list above the projects in none.
  await openProjectMenu(page, 'billing');
  await page.getByRole('menuitem', { name: 'Move to new group' }).click();
  const nameField = page.getByRole('textbox', { name: 'Group name' });
  await expect(nameField).toBeFocused();
  expect(await nameField.evaluate((field: HTMLInputElement) => field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0))).toBe('New group');
  await nameField.fill('Work');
  await nameField.press('Enter');
  await expect(groupHeader(page, 'Work')).toBeVisible();
  const work = page.getByRole('button', { name: 'Collapse group Work' });
  await expect(work).toBeFocused();
  await expect(work).toHaveCSS('outline-width', '2px');
  expect(await projectOrder(page)).toEqual(['billing', 'acme-web', 'docs']);
  await expect(page.getByRole('button', { name: 'invoices', exact: true })).toBeVisible();

  // Colours: the group from its menu, docs from its menu.
  await openGroupMenu(page, 'Work');
  // All seven swatches fit the menu: it does not scroll sideways.
  const swatches = page.getByTestId('project-color-swatches');
  expect(await swatches.evaluate(row => {
    const menu = row.parentElement;
    return menu ? menu.scrollWidth - menu.clientWidth : -1;
  })).toBe(0);
  if (SHOTS) await page.getByRole('menu').screenshot({ path: `${SHOTS}/07-group-colour-menu.png` });
  await page.getByRole('radio', { name: 'Cyan' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('project-group-bar')).toHaveAttribute('style', /--color-machine-2\)/);
  await openProjectMenu(page, 'docs');
  if (SHOTS) await page.getByRole('menu').screenshot({ path: `${SHOTS}/08-project-colour-menu.png` });
  await page.getByRole('radio', { name: 'Rose' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('img', { name: 'Rose project' })).toBeVisible();
  await shot(page, '02-group-and-colours');

  // Fold the group: billing and its Pane hide.
  await page.getByRole('button', { name: 'Collapse group Work' }).click();
  await expect(page.getByRole('button', { name: 'Expand group Work' })).toBeVisible();
  await expect(page.getByRole('button', { name: /project billing$/ })).toHaveCount(0);

  // A restart reads the same groups, membership, colours and folded state back.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('button', { name: 'Expand group Work' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: /project billing$/ })).toHaveCount(0);
  await expect(page.getByRole('img', { name: 'Rose project' })).toBeVisible();
  await page.getByRole('button', { name: 'Expand group Work' }).click();
  expect(await projectOrder(page)).toEqual(['billing', 'acme-web', 'docs']);

  // A second group from acme-web's menu, then billing moves over to it.
  await openProjectMenu(page, 'acme-web');
  await page.getByRole('menuitem', { name: 'Move to new group' }).click();
  await expect(nameField).toBeFocused();
  await nameField.fill('Side');
  await nameField.press('Enter');
  await openProjectMenu(page, 'billing');
  await page.getByRole('menuitem', { name: 'Move to Side' }).click();
  await expect(groupHeader(page, 'Work')).toContainText('0');
  await expect(page.getByText('No projects yet.')).toBeVisible();
  await expect(page.getByTestId('project-group-bar')).toHaveCount(2);
  expect(await projectOrder(page)).toEqual(['acme-web', 'billing', 'docs']);

  // Group order: Side moves above Work.
  await openGroupMenu(page, 'Side');
  await page.getByRole('menuitem', { name: 'Move group up' }).click();
  await expect(page.getByTestId('project-group-header')).toHaveText([/Side/, /Work/]);

  // A dragged project joins the group it is dropped on.
  await page.getByRole('button', { name: 'Collapse project docs' }).locator('..').dragTo(groupHeader(page, 'Work'));
  await expect(groupHeader(page, 'Work')).toContainText('1');
  expect(await projectOrder(page)).toEqual(['acme-web', 'billing', 'docs']);

  // Out of a group from its menu.
  await openProjectMenu(page, 'billing');
  await page.getByRole('menuitem', { name: 'Remove from Side' }).click();
  expect(await projectOrder(page)).toEqual(['acme-web', 'docs', 'billing']);
  await shot(page, '03-two-groups');

  // Rename, then delete: the projects stay, in no group.
  await openGroupMenu(page, 'Work');
  await page.getByRole('menuitem', { name: 'Rename group' }).click();
  await expect(nameField).toBeFocused();
  await nameField.fill('Docs');
  // An Enter that confirms an IME candidate leaves the name open: during composition, and the key
  // that ends one, which can come with isComposing false and keyCode 229.
  await nameField.evaluate(input => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    const ending = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
    Object.defineProperty(ending, 'keyCode', { value: 229 });
    input.dispatchEvent(ending);
  });
  await expect(nameField).toBeFocused();
  await nameField.press('Enter');
  await expect(groupHeader(page, 'Docs')).toBeVisible();
  for (const name of ['Docs', 'Side']) {
    await openGroupMenu(page, name);
    await page.getByRole('menuitem', { name: 'Delete group' }).click();
  }
  await expect(page.getByTestId('project-group-header')).toHaveCount(0);
  expect(await projectOrder(page)).toEqual(['acme-web', 'billing', 'docs']);
  await expect(page.getByRole('img', { name: 'Rose project' })).toBeVisible();
});

test('folded groups show the most urgent agent and keep the open Pane selected in both sidebars', async ({ page }) => {
  await page.setViewportSize({ width: 1_280, height: 900 });
  await installElectronApiMock(page, {
    initialProjects: projects,
    initialSessions: [session('fix-login', 'fix-login', 1), session('invoices', 'invoices', 2)],
    initialUiState: {
      expandedProjects: [1, 2, 3],
      projectGroups: { groups: [{ id: 'g-work', name: 'Work', color: null, collapsed: false, projectIds: [1, 2] }], projectColors: {} },
    },
  });
  await gotoApp(page);
  const pane = page.locator('[data-sidebar-key="pane-fix-login"]');
  const header = groupHeader(page, 'Work');
  const toggle = header.locator('[aria-expanded][data-sidebar-item]');
  await pane.click();
  await expect(pane).toHaveAttribute('aria-current', 'page');
  await expect(header.getByRole('status')).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-current', 'page');
  await expect(header.getByRole('status')).toHaveCount(0);
  const report = (id: string, state: string) => page.evaluate(({ id, state }) => {
    // SAFETY: installElectronApiMock installs the status event bridge before navigation.
    const mock = (window as typeof window & { __paneTestElectronMock: {
      emitPanelAgentStatus(panelId: string, sessionId: string, state: string): void;
    } }).__paneTestElectronMock;
    mock.emitPanelAgentStatus(`agent-${id}`, id, state);
  }, { id, state });
  await report('fix-login', 'working');
  await expect(header.getByRole('status', { name: 'Agent working' })).toBeVisible();
  await report('invoices', 'blocked');
  await expect(header.getByRole('status', { name: 'Agent blocked' })).toBeVisible();
  await shot(page, '09-folded');
  await toggle.click();
  await expect(toggle).not.toHaveAttribute('aria-current');
  await expect(pane).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('project-group-bar')).toHaveCount(1);
  await expect(header).toHaveCSS('height', '28px');
  await expect(page.getByTestId('project-group-bar')).toHaveCSS('width', '2px');
  await shot(page, '10-unfolded');

  await collapseSidebar(page);
  const folder = page.getByTestId('compact-project-group-g-work');
  await folder.click();
  await expect(folder).toHaveAttribute('aria-current', 'page');
  await expect(folder.locator('[aria-label="Agent blocked"]')).toBeVisible();
  await shot(page, '11-rail-folded');
  await report('invoices', 'idle');
  await expect(folder.locator('[aria-label="Agent working"]')).toBeVisible();
  await folder.click();
  await expect(folder).not.toHaveAttribute('aria-current');
  await expect(folder.locator('[aria-label^="Agent "]')).toHaveCount(0);
  await expect(page.getByTestId('compact-repository-pane-fix-login')).toBeVisible();
  await expect(page.getByTestId('project-group-bar')).toHaveCSS('left', '7px');
  await shot(page, '12-rail-unfolded');
});

test('a project dropped on a project in another group joins that group and keeps its new place after a restart', async ({ page }) => {
  await page.setViewportSize({ width: 1_280, height: 900 });
  await installElectronApiMock(page, {
    initialProjects: projects,
    initialUiState: {
      expandedProjects: [1, 2, 3],
      projectGroups: { groups: [{ id: 'g-work', name: 'Work', color: null, collapsed: false, projectIds: [1, 2] }], projectColors: {} },
    },
  });
  await gotoApp(page);
  await expect(groupHeader(page, 'Work')).toBeVisible({ timeout: 15_000 });
  expect(await projectOrder(page)).toEqual(['acme-web', 'billing', 'docs']);

  // docs, in no group, dropped on acme-web: it joins Work and takes acme-web's place.
  await page.getByRole('button', { name: 'Collapse project docs' }).locator('..')
    .dragTo(page.getByRole('button', { name: 'Collapse project acme-web' }).locator('..'));
  await expect(groupHeader(page, 'Work')).toContainText('3');
  expect(await projectOrder(page)).toEqual(['docs', 'acme-web', 'billing']);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(groupHeader(page, 'Work')).toContainText('3', { timeout: 15_000 });
  await expect(page.locator('#project-group-g-work [data-sidebar-key="project-3"]')).toHaveCount(1);
  expect(await projectOrder(page)).toEqual(['docs', 'acme-web', 'billing']);
});

test('a project dragged up the list lands above the project it is dropped on, whatever the stored order', async ({ page }) => {
  await page.setViewportSize({ width: 1_280, height: 900 });
  // Stored order docs, acme-web, billing; the group lists acme-web and billing above docs.
  await installElectronApiMock(page, {
    initialProjects: [projects[2], projects[0], projects[1]],
    initialUiState: {
      expandedProjects: [1, 2, 3],
      projectGroups: { groups: [{ id: 'g-work', name: 'Work', color: null, collapsed: false, projectIds: [1, 2] }], projectColors: {} },
    },
  });
  await gotoApp(page);
  await expect(groupHeader(page, 'Work')).toBeVisible({ timeout: 15_000 });
  expect(await projectOrder(page)).toEqual(['acme-web', 'billing', 'docs']);

  await page.getByRole('button', { name: 'Collapse project docs' }).locator('..')
    .dragTo(page.getByRole('button', { name: 'Collapse project acme-web' }).locator('..'));
  expect(await projectOrder(page)).toEqual(['docs', 'acme-web', 'billing']);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(groupHeader(page, 'Work')).toContainText('3', { timeout: 15_000 });
  expect(await projectOrder(page)).toEqual(['docs', 'acme-web', 'billing']);
});

test('a drop whose new order is not saved keeps the group change, leaves the order, and says so', async ({ page }) => {
  await page.setViewportSize({ width: 1_280, height: 900 });
  await installElectronApiMock(page, {
    initialProjects: projects,
    initialUiState: {
      expandedProjects: [1, 2, 3],
      projectGroups: { groups: [{ id: 'g-work', name: 'Work', color: null, collapsed: false, projectIds: [1, 2] }], projectColors: {} },
    },
  });
  await gotoApp(page);
  await expect(groupHeader(page, 'Work')).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => {
    window.electronAPI.projects.reorder = async () => ({ success: false, error: 'The host refused the new order.' });
  });

  await page.getByRole('button', { name: 'Collapse project docs' }).locator('..')
    .dragTo(page.getByRole('button', { name: 'Collapse project acme-web' }).locator('..'));
  await expect(page.getByText('docs moved to Work, but its new place was not saved')).toBeVisible();
  await expect(groupHeader(page, 'Work')).toContainText('3');
  await expect.poll(() => projectOrder(page)).toEqual(['acme-web', 'billing', 'docs']);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(groupHeader(page, 'Work')).toContainText('3', { timeout: 15_000 });
  expect(await projectOrder(page)).toEqual(['acme-web', 'billing', 'docs']);
});

const groupedLayout: JsonObject = {
  groups: [{ id: 'g-work', name: 'Work', color: 'Violet', collapsed: false, projectIds: [2] }],
  projectColors: { 2: 'Lime' },
};

test('project renames keep membership, removed projects disappear and new projects start ungrouped', async ({ page }) => {
  await installElectronApiMock(page, {
    initialProjects: projects,
    initialUiState: { expandedProjects: [1, 2, 3], projectGroups: groupedLayout },
  });
  await gotoApp(page);
  const refresh = (next: typeof projects) => page.evaluate(rows => {
    // SAFETY: installElectronApiMock exposes the same project refresh used by host switches.
    const mock = (window as typeof window & { __paneTestElectronMock: { setProjects(projects: JsonObject[]): void } }).__paneTestElectronMock;
    mock.setProjects(rows);
    window.dispatchEvent(new Event('project-changed'));
  }, next);
  const group = page.getByRole('button', { name: 'Collapse group Work, 1 project' });
  await expect(group).toBeVisible();
  await refresh([projects[0], project(2, 'ledger'), projects[2]]);
  await expect.poll(() => projectOrder(page)).toEqual(['ledger', 'acme-web', 'docs']);
  await expect(page.getByRole('img', { name: 'Lime project' })).toBeVisible();
  await refresh([projects[0], projects[2], project(4, 'ledger')]);
  await expect(page.getByRole('button', { name: 'Collapse group Work, 0 projects' })).toBeVisible();
  await expect(page.getByText('No projects yet.')).toBeVisible();
  expect(await projectOrder(page)).toEqual(['acme-web', 'docs', 'ledger']);
  await expect(page.getByTestId('project-color-dot')).toHaveCount(0);
  await shot(page, '04-empty-group');
});

test('keyboard navigation reaches the group, cancels a rename and follows a moved project', async ({ page }) => {
  await installElectronApiMock(page, {
    initialProjects: projects,
    initialUiState: { expandedProjects: [1, 2, 3], projectGroups: groupedLayout },
  });
  await gotoApp(page);
  const group = page.getByRole('button', { name: 'Collapse group Work' });
  await group.focus();
  await page.keyboard.press('ArrowDown');
  const member = page.getByRole('button', { name: 'Collapse project billing' });
  await expect(member).toBeFocused();
  // Pane reorder keys must never take a project out of its group.
  await page.keyboard.press('Alt+ArrowDown');
  await expect(group).toHaveAccessibleName('Collapse group Work, 1 project');
  expect(await projectOrder(page)).toEqual(['billing', 'acme-web', 'docs']);
  // Collapse the project and go to its parent before the first key's deferred focus runs.
  await member.evaluate(async row => {
    const left = () => row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    left();
    await Promise.resolve();
    left();
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
  await expect(group).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Group actions for Work' })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Rename group' }).press('Enter');
  const field = page.getByRole('textbox', { name: 'Group name' });
  await field.fill('Discard');
  await field.press('Escape');
  await expect(group).toBeFocused();
  await openProjectMenu(page, 'billing');
  await page.getByRole('menuitem', { name: 'Remove from Work' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Expand project billing' })).toBeFocused();
  await openGroupMenu(page, 'Work');
  await page.getByRole('menuitem', { name: 'Delete group' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Collapse project acme-web' })).toBeFocused();
});

test('local groups stay separate from a read-only host with the same project ids', async ({ page }) => {
  await installElectronApiMock(page, { initialProjects: projects });
  await gotoApp(page);
  const switchHost = (id: string | null) => page.evaluate(host => {
    // SAFETY: These are the runtime events exposed by installElectronApiMock.
    const mock = (window as typeof window & { __paneTestElectronMock: {
      setConnectionState(state: JsonObject): void;
      emitRemoteDaemonResyncRequested(event: { hostChanged: boolean }): void;
    } }).__paneTestElectronMock;
    mock.setConnectionState({
      mode: host ? 'remote' : 'local', status: 'connected', activeProfileId: host,
      activeProfileLabel: host, access: host ? 'read' : 'full',
    });
    mock.emitRemoteDaemonResyncRequested({ hostChanged: true });
  }, id);
  await openProjectMenu(page, 'billing');
  await page.getByRole('menuitem', { name: 'Move to new group' }).click();
  const field = page.getByRole('textbox', { name: 'Group name' });
  await field.fill('Local');
  await field.press('Enter');
  await expect(groupHeader(page, 'Local')).toBeVisible();
  await switchHost('Lab');
  await expect(groupHeader(page, 'Local')).toHaveCount(0);
  await openProjectMenu(page, 'billing');
  await expect(page.getByRole('menuitem', { name: 'Project settings' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Delete project' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Move to new group' }).click();
  await field.fill('Remote');
  await field.press('Enter');
  await expect(groupHeader(page, 'Remote')).toBeVisible();
  await switchHost(null);
  await expect(groupHeader(page, 'Local')).toBeVisible();
  await expect(groupHeader(page, 'Remote')).toHaveCount(0);
  await switchHost('Lab');
  await expect(groupHeader(page, 'Remote')).toBeVisible();
  await expect(groupHeader(page, 'Local')).toHaveCount(0);
  await openProjectMenu(page, 'billing');
  await page.getByRole('menuitem', { name: 'Remove from Remote' }).click();
  await expect(page.getByText('No projects yet.')).toHaveText("No projects yet. Pick this group in a project's menu.");
});

test('repeated refresh failures leave the sidebar usable and Retry restores the saved groups', async ({ page }) => {
  await installElectronApiMock(page, { initialProjects: projects, initialUiState: { projectGroups: groupedLayout } });
  await gotoApp(page);
  await expect(groupHeader(page, 'Work')).toBeVisible();
  await page.evaluate(() => {
    const ui = window.electronAPI.uiState;
    const read = ui.getProjectGroups;
    let failures = 2;
    ui.getProjectGroups = async host => {
      if (failures > 0) throw new Error(`Read failure ${failures--}`);
      return read(host);
    };
    // SAFETY: A host change clears the loaded groups before the project list refreshes.
    const mock = (window as typeof window & { __paneTestElectronMock: {
      emitRemoteDaemonResyncRequested(event: { hostChanged: boolean }): void;
    } }).__paneTestElectronMock;
    mock.emitRemoteDaemonResyncRequested({ hostChanged: true });
  });
  await expect(page.getByText(/Read failure 2/)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.evaluate(() => { window.dispatchEvent(new Event('project-sessions-refresh')); });
  await expect(page.getByText(/Read failure 1/)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Project actions for billing' })).toBeVisible();
  await page.getByRole('button', { name: 'Retry', exact: true }).press('Enter');
  await expect(groupHeader(page, 'Work')).toBeVisible();
  await expect(page.getByText(/Read failure/)).toHaveCount(0);
  await expect(page.locator('[data-sidebar-key="projects"]')).toBeFocused();
});

for (const compact of [false, true]) {
  test(`only creating a Pane from this desktop reveals it in the ${compact ? 'compact' : 'expanded'} sidebar`, async ({ page }) => {
    await installElectronApiMock(page, {
      initialProjects: projects, initialUiState: { expandedProjects: [2], projectGroups: groupedLayout },
    });
    await gotoApp(page);
    await page.getByRole('button', { name: 'Collapse project billing' }).click();
    await page.getByRole('button', { name: 'Collapse group Work' }).click();
    if (compact) await collapseSidebar(page);
    const folded = page.getByRole('button', { name: 'Expand group Work' });
    await expect(folded).toBeVisible();
    await page.evaluate(pane => {
      // SAFETY: addSession emits the session:created event in the mock.
      const mock = (window as typeof window & { __paneTestElectronMock: { addSession(row: JsonObject): void } }).__paneTestElectronMock;
      mock.addSession(pane);
    }, session('another', 'another', 2, { clientRequestId: 'another-desktop' }));
    await expect(folded).toBeVisible();
    await page.evaluate(async ({ modulePath, pane }) => {
      const { API }: typeof import('../frontend/src/utils/api') = await import(modulePath);
      // SAFETY: Echo this desktop's real request id through the mock as main does.
      const mock = (window as typeof window & { __paneTestElectronMock: { addSession(row: JsonObject): void } }).__paneTestElectronMock;
      window.electronAPI.sessions.create = async request => {
        if (!request.clientRequestId) throw new Error('Missing client request id');
        mock.addSession({ ...pane, clientRequestId: request.clientRequestId });
        return { success: true };
      };
      await API.sessions.create({ projectId: pane.projectId, prompt: '' });
    }, { modulePath: '/src/utils/api.ts', pane: session('mine', 'mine', 2) });
    await expect(page.getByRole('button', { name: 'Collapse group Work' })).toBeVisible();
    const mine = compact ? page.getByTestId('compact-repository-pane-mine') : page.locator('[data-sidebar-key="pane-mine"]');
    await expect(mine).toBeVisible();
  });
}

test('a failed colour save restores the last saved choice and shows the reason', async ({ page }) => {
  await installElectronApiMock(page, { initialProjects: projects, initialUiState: { projectGroups: groupedLayout } });
  await gotoApp(page);
  await openProjectMenu(page, 'billing');
  await page.evaluate(() => {
    window.electronAPI.uiState.saveProjectGroups = async () => ({ success: false, error: 'The disk is full.' });
  });
  await page.getByRole('radio', { name: 'Pink' }).click();
  await expect(page.getByText('The disk is full.')).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Lime project' })).toBeVisible();
});

test('Pane hotkey numbers, pinned Panes and the compact rail follow the groups', async ({ page }) => {
  await page.setViewportSize({ width: 1_280, height: 900 });
  await installElectronApiMock(page, {
    initialProjects: projects,
    initialSessions: [
      session('fix-login', 'fix-login', 1),
      session('invoices', 'invoices', 2, { isFavorite: true, favoritePinnedAt: at }),
      session('guide', 'guide', 3),
    ],
    initialUiState: {
      expandedProjects: [1, 2, 3],
      projectGroups: { groups: [{ id: 'g-docs', name: 'Writing', color: 'Orange', collapsed: false, projectIds: [3] }], projectColors: { 1: 'Pink' } },
    },
  });
  await gotoApp(page);
  await expect(groupHeader(page, 'Writing')).toBeVisible({ timeout: 15_000 });

  // The pinned Pane stays pinned, whatever group its project is in.
  await expect(page.getByTestId('orchestration-pinned-pane-invoices').or(page.locator('[data-sidebar-key="pane-invoices"]').first())).toBeVisible();

  // Mod+1 opens the first Pane the list shows: the grouped docs project's, not acme-web's.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+1' : 'Control+1');
  await expect(page.locator('[data-sidebar-key="pane-guide"][aria-current="page"]')).toBeVisible();

  // Fold the group: Mod+1 now opens acme-web's Pane.
  await page.getByRole('button', { name: 'Collapse group Writing' }).click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+1' : 'Control+1');
  await expect(page.locator('[data-sidebar-key="pane-fix-login"][aria-current="page"]')).toBeVisible();

  // The rail shows the group folded, with the projects in no group, and unfolds it.
  await collapseSidebar(page);
  const rail = page.getByRole('navigation', { name: 'Compact sidebar' });
  await expect(rail.getByTestId('compact-project-group-g-docs')).toHaveAttribute('aria-expanded', 'false');
  await expect(rail.getByTestId('compact-repository-3')).toHaveCount(0);
  await expect(rail.getByTestId('compact-repository-1')).toBeVisible();
  await rail.getByTestId('compact-project-group-g-docs').click();
  await expect(rail.getByTestId('compact-repository-3')).toBeVisible();
  const ids = await rail.locator('[data-testid^="compact-repository-"]:not([data-testid*="pane"])').evaluateAll(rows => rows.map(row => row.getAttribute('data-testid')));
  expect(ids).toEqual(['compact-repository-3', 'compact-repository-1', 'compact-repository-2']);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/06-compact-rail.png` });
});

for (const target of ['project', 'group']) {
  test(`a drag started on another machine cannot move a project onto a ${target}`, async ({ page }) => {
    await installElectronApiMock(page, { initialProjects: projects, initialUiState: { projectGroups: groupedLayout } });
    await gotoApp(page);
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await page.locator('[data-sidebar-key="project-3"]').locator('..').dispatchEvent('dragstart', { dataTransfer });
    await page.evaluate(rows => {
      // SAFETY: the mock exposes host switching and project updates to renderer tests.
      const mock = (window as typeof window & { __paneTestElectronMock: {
        setProjects(projects: JsonObject[]): void;
        setConnectionState(state: JsonObject): void;
        emitRemoteDaemonResyncRequested(event: { hostChanged: boolean }): void;
      } }).__paneTestElectronMock;
      mock.setProjects(rows);
      mock.setConnectionState({ mode: 'remote', status: 'connected', activeProfileId: 'lab', access: 'full' });
      mock.emitRemoteDaemonResyncRequested({ hostChanged: true });
    }, [projects[0], projects[1], project(3, 'unrelated')]);
    await expect(page.getByRole('button', { name: 'Project actions for unrelated' })).toBeVisible();
    const destination = target === 'project' ? page.locator('[data-sidebar-key="project-2"]').locator('..') : groupHeader(page, 'Work');
    await destination.dispatchEvent('dragover', { dataTransfer });
    await destination.dispatchEvent('drop', { dataTransfer });
    await dataTransfer.dispose();
    await expect(groupHeader(page, 'Work')).toContainText('1');
    expect(await projectOrder(page)).toEqual(['billing', 'acme-web', 'unrelated']);
  });
}

test('a background refresh keeps a pending reorder failure visible', async ({ page }) => {
  await installElectronApiMock(page, { initialProjects: projects });
  await gotoApp(page);
  await page.evaluate(() => {
    window.electronAPI.projects.reorder = () => new Promise(resolve => {
      window.addEventListener('reject-order', () => resolve({ success: false, error: 'Order rejected by host.' }), { once: true });
    });
  });
  await page.locator('[data-sidebar-key="project-3"]').locator('..')
    .dragTo(page.locator('[data-sidebar-key="project-1"]').locator('..'));
  await expect.poll(() => projectOrder(page)).toEqual(['docs', 'acme-web', 'billing']);
  await page.evaluate(() => { window.dispatchEvent(new Event('project-sessions-refresh')); });
  await expect.poll(() => projectOrder(page)).toEqual(['acme-web', 'billing', 'docs']);
  await page.evaluate(() => { window.dispatchEvent(new Event('reject-order')); });
  await expect(page.getByText('Order rejected by host.')).toBeVisible();
});

test('a failed membership save leaves the host order untouched', async ({ page }) => {
  await installElectronApiMock(page, { initialProjects: projects, initialUiState: { projectGroups: groupedLayout } });
  await gotoApp(page);
  await page.evaluate(() => {
    window.electronAPI.uiState.saveProjectGroups = async () => ({ success: false, error: 'No space for groups.' });
  });
  await page.locator('[data-sidebar-key="project-3"]').locator('..')
    .dragTo(page.locator('[data-sidebar-key="project-2"]').locator('..'));
  await expect(page.getByText('No space for groups.')).toBeVisible();
  const order = await page.evaluate(async () => (await window.electronAPI.projects.getAll()).data?.map(project => project.id));
  expect(order).toEqual([1, 2, 3]);
  expect(await projectOrder(page)).toEqual(['billing', 'acme-web', 'docs']);
});

async function openWithHiddenRun(page: Page) {
  await installElectronApiMock(page, {
    initialProjects: projects,
    initialUiState: { expandedProjects: [2], projectGroups: groupedLayout },
    initialSessions: [session('run', 'hidden-run', 2), session('manual', 'manual', 2)],
    initialLoops: [{
      id: 'daily', name: 'Daily', projectId: 2, cron: '0 3 * * *', toolCommand: 'echo check', enabled: false,
      createdAtMs: 1, nextRunAtMs: null, scheduleText: 'Daily at 3:00 AM',
      runs: [{ id: 'r', loopId: 'daily', slotAtMs: 2, trigger: 'schedule', status: 'started', error: null, sessionId: 'run' }],
    }],
  });
  await gotoApp(page);
}

for (const compact of [false, true]) {
  test(`opening a loop run reveals its collapsed project in the ${compact ? 'compact' : 'expanded'} sidebar`, async ({ page }) => {
    await openWithHiddenRun(page);
    await page.getByRole('button', { name: 'Collapse project billing' }).click();
    await expect(page.getByRole('button', { name: 'Expand project billing' })).toBeVisible();
    if (compact) {
      await collapseSidebar(page);
      await page.getByRole('button', { name: 'Loops', exact: true }).click();
    } else {
      await page.getByTestId('loops-nav').click();
    }
    await page.getByTestId('loop-detail').getByRole('button', { name: /^Open run / }).click();
    const run = compact ? page.getByTestId('compact-repository-pane-run') : page.locator('[data-sidebar-key="pane-run"]');
    await expect(run).toBeVisible();
  });
}

test('a hidden loop run affects neither compact group status nor the project list', async ({ page }) => {
  await openWithHiddenRun(page);
  await expect(page.locator('[data-sidebar-key="pane-manual"]')).toBeVisible();
  await expect(page.locator('[data-sidebar-key="pane-run"]')).toHaveCount(0);
  await page.evaluate(() => {
    // SAFETY: these are the panel events exposed by installElectronApiMock.
    const mock = (window as typeof window & { __paneTestElectronMock: {
      emitPanelAgentStatus(panelId: string, sessionId: string, state: string): void;
    } }).__paneTestElectronMock;
    mock.emitPanelAgentStatus('manual-agent', 'manual', 'working');
    mock.emitPanelAgentStatus('run-agent', 'run', 'blocked');
  });
  await page.getByRole('button', { name: 'Collapse group Work' }).click();
  await expect(groupHeader(page, 'Work').getByRole('status', { name: 'Agent working' })).toBeVisible();
  await collapseSidebar(page);
  const folder = page.getByTestId('compact-project-group-g-work');
  await expect.soft(folder.locator('[aria-label^="Agent "]')).toHaveAttribute('aria-label', 'Agent working');
  await folder.click();
  await expect(page.getByTestId('compact-repository-pane-manual')).toBeVisible();
  await expect(page.getByTestId('compact-repository-pane-run')).toHaveCount(0);
  await expect(page.getByTestId('compact-repository-2').locator('[aria-label="Agent working"]')).toBeVisible();
});

test('duplicate group names have distinct menu destinations in sidebar order', async ({ page }) => {
  await installElectronApiMock(page, { initialProjects: projects, initialUiState: {
    projectGroups: {
      groups: [1, 2].map(id => ({ id: String(id), name: 'Work', color: null, collapsed: false, projectIds: [id] })),
      projectColors: {},
    },
  } });
  await gotoApp(page);
  await openProjectMenu(page, 'docs');
  const choices = page.getByRole('menuitem', { name: /Move to Work/ });
  await expect(choices).toHaveCount(2);
  expect(await choices.allTextContents()).toEqual(['Move to Work (1 of 2)', 'Move to Work (2 of 2)']);
  await choices.nth(1).click();
  await expect(page.locator('#project-group-2 [data-sidebar-key="project-3"]')).toBeVisible();
  await openProjectMenu(page, 'docs');
  await expect(page.getByRole('menuitem', { name: 'Move to Work (1 of 2)' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Remove from Work (2 of 2)' })).toBeVisible();
});

const destinations = [
  { id: 'web', name: 'Web', color: 'Violet', collapsed: false, projectIds: [1] },
  { id: 'work', name: 'Work', color: 'Cyan', collapsed: false, projectIds: [2] },
  { id: 'work-2', name: 'Work', color: 'Rose', collapsed: false, projectIds: [] },
];

async function openWithGroups(page: Page, groups = destinations) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installElectronApiMock(page, {
    initialProjects: projects,
    initialUiState: { projectGroups: { groups, projectColors: {} } },
  });
  await gotoApp(page);
}

test('two groups keep the destinations in the project menu', async ({ page }) => {
  await openWithGroups(page, destinations.slice(0, 2));
  await openProjectMenu(page, 'docs');
  await expect(page.getByRole('menuitem', { name: 'Move to group' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: /^Move to / })).toHaveText([
    'Move to new group', 'Move to Web', 'Move to Work',
  ]);
});

test('three groups open a fly-out to the right with distinct destinations in sidebar order', async ({ page }) => {
  await openWithGroups(page);
  await openProjectMenu(page, 'docs');
  const parent = page.getByRole('menu');
  const trigger = page.getByRole('menuitem', { name: 'Move to group', exact: true });
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('menuitem', { name: 'Move to Work' })).toHaveCount(0);
  const bounds = await parent.boundingBox();
  await trigger.hover();
  const submenu = page.getByRole('menu', { name: 'Move to group' });
  await expect(submenu.getByRole('menuitem')).toHaveText(['Web', 'Work (1 of 2)', 'Work (2 of 2)']);
  const flyout = await submenu.boundingBox();
  if (!bounds || !flyout) throw new Error('Both menus should be visible');
  expect(flyout.x).toBeGreaterThanOrEqual(bounds.x + bounds.width);
  const choice = submenu.getByRole('menuitem', { name: 'Work (2 of 2)' });
  await choice.hover();
  if (SHOTS) {
    const top = Math.min(bounds.y, flyout.y);
    await page.screenshot({ path: `${SHOTS}/13-group-destinations.png`, clip: {
      x: bounds.x - 12, y: top - 12, width: flyout.x + flyout.width - bounds.x + 24,
      height: Math.max(bounds.y + bounds.height, flyout.y + flyout.height) - top + 24,
    } });
  }
  await choice.click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.locator('#project-group-work-2 [data-sidebar-key="project-3"]')).toBeVisible();
});

test('the fly-out counts the current group, skips it as a destination and returns keyboard focus', async ({ page }) => {
  await openWithGroups(page);
  const actions = page.getByRole('button', { name: 'Project actions for billing' });
  await actions.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Remove from Work (1 of 2)' })).toBeVisible();
  const trigger = page.getByRole('menuitem', { name: 'Move to group', exact: true });
  for (let index = 0; index < 3; index++) await page.keyboard.press('ArrowDown');
  await expect(trigger).toBeFocused();
  const submenu = page.getByRole('menu', { name: 'Move to group' });
  for (const [open, back] of [['ArrowRight', 'ArrowLeft'], ['Enter', 'Escape']]) {
    await page.keyboard.press(open);
    await expect(submenu.getByRole('menuitem')).toHaveText(['Web', 'Work (2 of 2)']);
    await expect(submenu.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press(back);
    await expect(submenu).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
  await actions.press('Enter');
  await trigger.press('ArrowRight');
  await page.keyboard.press('ArrowUp');
  await expect(submenu.getByRole('menuitem').last()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.locator('#project-group-work-2 [data-sidebar-key="project-2"]')).toBeFocused();
});

test('click opens a scrollable group fly-out and an outside click dismisses both menus', async ({ page }) => {
  await openWithGroups(page, Array.from({ length: 36 }, (_, i) => ({
    id: String(i), name: `Folder ${i}`, color: 'Violet', collapsed: i !== 0, projectIds: i === 0 ? [1] : [],
  })));
  await openProjectMenu(page, 'acme-web');
  const trigger = page.getByRole('menuitem', { name: 'Move to group', exact: true });
  await trigger.click();
  const submenu = page.getByRole('menu', { name: 'Move to group' });
  await expect(submenu.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  const last = submenu.getByRole('menuitem').last();
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport();
  await page.mouse.click(850, 150);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.locator('#project-group-0 [data-sidebar-key="project-1"]')).toBeVisible();
});

async function dragOutOfGroup(page: Page, gap: number, capture = false) {
  const source = page.locator('[data-sidebar-key="project-1"]').locator('..');
  const bounds = await source.boundingBox();
  if (!bounds) throw new Error('Expected a grouped project to drag');
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 16, y, { steps: 4 });
  const target = page.getByTestId('project-group-gap').nth(gap);
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  if (!box) throw new Error('Expected a gap beside the group');
  await page.mouse.move(x, box.y + box.height / 2, { steps: 6 });
  await page.mouse.move(x + 1, box.y + box.height / 2);
  await expect(target.getByText('Remove from group')).toBeVisible();
  if (capture) await shot(page, '14-drag-out');
  await page.mouse.up();
  await expect(page.getByTestId('project-group-gap')).toHaveCount(0);
}

const allGrouped = [destinations[0], { ...destinations[1], projectIds: [2, 3] }];

for (const [gap, location] of ['above the first group', 'between groups', 'below the last group'].entries()) {
  test(`dragging ${location} ungroups a project even when every project is grouped`, async ({ page }) => {
    await openWithGroups(page, allGrouped);
    await expect(page.locator('#project-group-web [data-sidebar-key="project-1"]')).toBeVisible();
    await expect(page.getByTestId('project-group-gap')).toHaveCount(0);
    await dragOutOfGroup(page, gap, gap === 1);
    await expect(groupHeader(page, 'Web')).toContainText('0');
    expect(await projectOrder(page)).toEqual(['billing', 'docs', 'acme-web']);
    const order = await page.evaluate(async () => (await window.electronAPI.projects.getAll()).data?.map(project => project.id));
    expect(order).toEqual([1, 2, 3]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(groupHeader(page, 'Web')).toContainText('0');
    expect(await projectOrder(page)).toEqual(['billing', 'docs', 'acme-web']);
  });
}

test('a failed drag out of a group restores membership and reports the failed save', async ({ page }) => {
  await openWithGroups(page, allGrouped);
  await expect(groupHeader(page, 'Web')).toContainText('1');
  await page.evaluate(() => {
    window.electronAPI.uiState.saveProjectGroups = async () => ({ success: false, error: 'No space for groups.' });
  });
  await dragOutOfGroup(page, 1);
  await expect(page.getByText('No space for groups.')).toBeVisible();
  await expect(page.locator('#project-group-web [data-sidebar-key="project-1"]')).toBeVisible();
});

test('a grouped project can still land on a group header or a project beside a gap', async ({ page }) => {
  await openWithGroups(page, allGrouped);
  const row = (id: number) => page.locator(`[data-sidebar-key="project-${id}"]`).locator('..');
  await row(1).dragTo(groupHeader(page, 'Work'));
  await expect(groupHeader(page, 'Work')).toContainText('3');
  await row(1).dragTo(row(3));
  await expect.poll(() => projectOrder(page)).toEqual(['billing', 'docs', 'acme-web']);
  await expect(groupHeader(page, 'Work')).toContainText('3');
});
