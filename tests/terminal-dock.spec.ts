import { expect, test, type Page } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';
import type { TerminalPanelState } from '../shared/types/panels';

const now = new Date(0).toISOString();
const project = { id: 814, name: 'Dock fixture', path: '/tmp/dock-fixture', active: true, created_at: now, updated_at: now };
const pane = {
  id: 'dock-pane', name: 'Agent pane', projectId: project.id,
  worktreePath: `${project.path}/agent`, isMainRepo: false, prompt: '', status: 'stopped',
  createdAt: now, lastActivity: now, output: [], jsonMessages: [], isRunning: false,
  permissionMode: 'ignore', toolType: 'none', archived: false, displayOrder: 0,
};
const otherPane = { ...pane, id: 'dock-other', name: 'Other pane', displayOrder: 1 };
const terminal = (id: string, title: string, customState: TerminalPanelState, isActive = false) => ({
  id, sessionId: pane.id, type: 'terminal', title,
  state: { isActive, customState },
  metadata: { createdAt: now, lastActiveAt: now, position: 0 },
});
const emptyLayout = {
  version: 1, focusedGroupId: 'empty',
  root: { type: 'group', id: 'empty', panelIds: [], activePanelId: null },
};

async function openPane(page: Page, name = pane.name) {
  const expand = page.getByRole('button', { name: `Expand project ${project.name}`, exact: true });
  await expect(page.getByRole('button', { name: `Project actions for ${project.name}`, exact: true })).toBeVisible();
  if (await expand.isVisible()) await expand.click();
  await page.getByRole('button', { name, exact: true }).click();
}

async function openTerminals(page: Page, offline = false) {
  await installElectronApiMock(page, {
    platform: 'linux', initialProjects: [project], initialSessions: [pane], activeProjectId: project.id,
    initialPanels: [
      terminal('dock', 'Terminal', {}),
      terminal('agent', 'Assistant', { isCliPanel: true, initialCommand: 'codex' }, true),
      terminal('shell', 'Shell', {}),
      { ...terminal('web', 'Preview', {}), type: 'browser' },
    ],
  });
  await gotoApp(page);
  await openPane(page);
  await expect(page.getByRole('tab', { name: 'Assistant', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.evaluate(unavailable => {
    const invoke = window.electronAPI.invoke;
    Object.assign(window.electronAPI, {
      invoke: (channel: string, ...args: unknown[]) => {
        if (channel !== 'terminal:close-check') return invoke(channel, ...args);
        if (unavailable) return Promise.reject(new Error('Inspection unavailable'));
        if (args[0] === 'shell') return Promise.resolve({ state: 'idle' });
        if (args[0] === 'agent') return Promise.resolve({ state: 'running', names: ['codex'] });
        return Promise.reject(new Error('Inspection unavailable'));
      },
    });
  }, offline);
}

test('the close button and shortcut ask before stopping an agent, with Cancel focused', async ({ page }, testInfo) => {
  await openTerminals(page);
  await page.getByRole('button', { name: 'Close Assistant' }).click();
  const dialog = page.getByRole('dialog', { name: /Close .*Assistant/ });
  await expect(dialog).toContainText('codex');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('confirm-close.png') });
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  const agent = page.getByRole('tab', { name: 'Assistant', exact: true });
  await expect(agent).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+w');
  await dialog.getByRole('button', { name: 'Close tab' }).click();
  await expect(agent).toBeHidden();
  await expect.poll(() => page.evaluate(async () =>
    (await window.electronAPI.panels.getSessionPanels('dock-pane')).data?.map(tab => tab.id)
  )).toEqual(['dock', 'shell', 'web']);
});

test('a failed inspection asks before closing, and Escape leaves the tab open', async ({ page }) => {
  await openTerminals(page, true);
  await page.getByRole('button', { name: 'Close Shell', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('couldn’t check');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tab', { name: 'Shell', exact: true })).toBeVisible();
});

test('idle terminals and browser tabs close directly, and the Terminal preference bypasses inspection', async ({ page }, testInfo) => {
  await openTerminals(page);
  for (const name of ['Shell', 'Preview']) {
    await page.getByRole('button', { name: `Close ${name}`, exact: true }).click();
    await expect(page.getByRole('tab', { name, exact: true })).toBeHidden();
  }
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  const toggle = page.getByRole('switch', { name: 'Confirm before closing a busy terminal' });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('terminal-settings.png') });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Close Assistant' }).click();
  await expect(page.getByRole('tab', { name: 'Assistant', exact: true })).toBeHidden();
});

// Closing a pane's shell (the main-repo view shows it as a tab) leaves only its agent.
for (const [label, customState] of [
  ['its launch command', { initialCommand: 'codex --yolo' }],
  ['runtime metadata only', { agentType: 'codex', isCliPanel: true }],
] as const) {
  test(`an agent-only pane keeps the agent in a tab (${label})`, async ({ page }) => {
    await installElectronApiMock(page, {
      initialProjects: [project], initialSessions: [pane], activeProjectId: project.id,
      initialPanels: [terminal('codex', 'Codex', customState, true)],
      // Old persisted layouts omitted the agent when it was mistaken for the dock.
      initialLayout: emptyLayout,
    });
    await gotoApp(page);
    await openPane(page);
    await expect(page.getByRole('tab', { name: 'Codex', exact: true })).toBeVisible();
    await expect(page.locator('.pane-terminal-dock')).toHaveCount(0);
  });
}

for (const split of [false, true]) {
  test(`deleting the dock shell promotes the next plain shell out of a ${split ? 'split' : 'single'} layout`, async ({ page }) => {
    const dockShell = terminal('dock-shell', 'Terminal', {});
    const extraShell = terminal('extra-shell', 'Extra shell', {}, true);
    const agent = terminal('codex', 'Codex', { initialCommand: 'codex --yolo' });
    await installElectronApiMock(page, {
      initialProjects: [project], initialSessions: [pane, otherPane], activeProjectId: project.id,
      initialPanels: [dockShell, extraShell, agent],
      initialLayout: split ? {
        version: 1, focusedGroupId: 'shell-group', zoomedGroupId: 'shell-group',
        root: {
          type: 'split', id: 'split', direction: 'row', sizes: [1, 1],
          children: [
            { type: 'group', id: 'shell-group', panelIds: [extraShell.id], activePanelId: extraShell.id },
            { type: 'group', id: 'agent-group', panelIds: [agent.id], activePanelId: agent.id },
          ],
        },
      } : {
        version: 1, focusedGroupId: 'agent-group',
        root: { type: 'group', id: 'agent-group', panelIds: [extraShell.id, agent.id], activePanelId: extraShell.id },
      },
    });
    await gotoApp(page);
    await openPane(page);
    await expect(page.getByRole('tab', { name: 'Extra shell', exact: true })).toBeVisible();

    await page.evaluate(id => window.electronAPI.panels.deletePanel(id), dockShell.id);

    const codexTab = page.getByRole('tab', { name: 'Codex', exact: true });
    await expect(codexTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { name: 'Extra shell', exact: true })).toHaveCount(0);
    await expect(page.locator('.pane-terminal-dock')).toBeVisible();
    await expect.poll(() => page.evaluate(async id => {
      return (await window.electronAPI.invoke('panels:get-layout', id)).data;
    }, pane.id)).toEqual({
      version: 1, focusedGroupId: 'agent-group', zoomedGroupId: null,
      root: { type: 'group', id: 'agent-group', panelIds: [agent.id], activePanelId: agent.id },
    });

    await openPane(page, otherPane.name);
    await openPane(page);
    await expect(codexTab).toHaveAttribute('aria-selected', 'true');
  });
}
