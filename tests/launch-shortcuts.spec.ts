import { expect, test, type Page } from '@playwright/test';
import type { JsonObject } from '../shared/validation/boundaryDecoder';
import { AGENT_LAUNCH_PRESETS } from '../shared/constants/agentLaunchPresets';
import { installElectronApiMock, gotoApp } from './electronApiMock';

type LaunchMock = {
  getPanelCreates: () => JsonObject[];
};

const project = {
  id: 610,
  name: 'Launch shortcut fixture',
  path: '/tmp/launch-shortcut-fixture',
  active: true,
  environment: 'linux',
  created_at: new Date(0).toISOString(),
  updated_at: new Date(0).toISOString(),
};

const baseSession = {
  prompt: 'Verify agent launch shortcuts',
  status: 'stopped',
  createdAt: new Date(0).toISOString(),
  lastActivity: new Date(0).toISOString(),
  output: [],
  jsonMessages: [],
  isRunning: false,
  permissionMode: 'ignore',
  projectId: project.id,
  isFavorite: false,
  toolType: 'none',
  archived: false,
};

const worktreeSession = { ...baseSession, id: 'launch-worktree', name: 'Launch worktree pane', worktreePath: `${project.path}/wt`, displayOrder: 0 };
const mainSession = { ...baseSession, id: 'launch-main', name: 'Launch main repo', worktreePath: project.path, isMainRepo: true, displayOrder: 1 };

// A pinned (permanent) bottom terminal plus one tab terminal, as the popover spec seeds.
const terminalPanels = (sessionId: string, prefix: string) => ['Bottom Terminal', 'Tab Terminal'].map((title, index) => ({
  id: `${prefix}-${index}`,
  sessionId,
  type: 'terminal',
  title,
  state: { isActive: index === 1, hasBeenViewed: true, customState: { isInitialized: true } },
  metadata: { createdAt: new Date(index).toISOString(), lastActiveAt: new Date(index).toISOString(), position: index, permanent: index === 0 },
}));
const allPanels = [...terminalPanels(worktreeSession.id, 'wt'), ...terminalPanels(mainSession.id, 'main')];

/** A catalog key such as `mod+alt+3` as a Playwright press: `mod` is Command on macOS and Control elsewhere. */
function pressFor(binding: string): string {
  return binding.split('+').map((part) => part === 'mod' ? 'ControlOrMeta' : part === 'alt' ? 'Alt' : part === 'shift' ? 'Shift' : part.toUpperCase()).join('+');
}

async function panelCreates(page: Page): Promise<JsonObject[]> {
  // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
  return page.evaluate(() => (window as typeof window & { __paneTestElectronMock: LaunchMock }).__paneTestElectronMock.getPanelCreates());
}

/** Opens a Pane from its sidebar row, or the repository view from its project's menu: the repository is never a row. */
async function openSession(page: Page, view: { name: string; isMainRepo?: boolean }) {
  await gotoApp(page);
  if (view.isMainRepo) {
    await page.getByRole('button', { name: `Project actions for ${project.name}`, exact: true }).click();
    await page.getByText('Open session on main', { exact: true }).click();
  } else {
    await page.getByRole('button', { name: /^Expand project Launch shortcut fixture$/ }).click();
    await page.getByRole('button', { name: view.name, exact: true }).click();
  }
  await expect(page.locator('.xterm-screen').filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });
  await page.mouse.click(120, 20);
}

for (const preset of AGENT_LAUNCH_PRESETS) {
  for (const view of [worktreeSession, mainSession]) {
    test(`remapped ${preset.title} launch creates exactly one terminal in ${view.isMainRepo ? 'the main-repo view' : 'a worktree pane'}`, async ({ page }) => {
      await installElectronApiMock(page, {
        platform: 'linux',
        initialConfig: { keyboardShortcutOverrides: { [preset.hotkeyId]: 'mod+alt+y' } },
        initialProjects: [project],
        initialSessions: [worktreeSession, mainSession],
        initialPanels: allPanels,
        initialTerminalStates: Object.fromEntries(allPanels.map((panel) => [panel.id, { scrollbackBuffer: 'ready\r\n' }])),
        activeProjectId: project.id,
      });
      await openSession(page, view);
      const before = (await panelCreates(page)).length;

      // The default chord no longer launches the agent.
      await page.keyboard.press(pressFor(preset.hotkey));
      await page.waitForTimeout(300);
      expect((await panelCreates(page)).length).toBe(before);

      await page.keyboard.press(pressFor('mod+alt+y'));
      await expect.poll(async () => (await panelCreates(page)).length).toBe(before + 1);
      const created = (await panelCreates(page)).at(-1);
      expect(created).toMatchObject({
        sessionId: view.id,
        type: 'terminal',
        title: preset.title,
        state: { customState: { initialCommand: preset.command } },
      });
      await page.waitForTimeout(300);
      expect((await panelCreates(page)).length).toBe(before + 1);
    });
  }
}

for (const alternateScreen of [false, true]) {
  // F6 is Focus Next Region by default, so the bare function-key remap uses the free F7.
  test(`Alt+F7 remap launches once with focus in ${alternateScreen ? 'a TUI' : 'a terminal'}`, async ({ page }) => {
    await installElectronApiMock(page, {
      platform: 'linux',
      initialConfig: { keyboardShortcutOverrides: { 'add-tool-terminal-claude': 'alt+F7' } },
      initialProjects: [project], initialSessions: [worktreeSession],
      initialPanels: terminalPanels(worktreeSession.id, 'wt'),
      initialTerminalStates: {
        'wt-0': { scrollbackBuffer: 'ready\r\n' },
        'wt-1': { scrollbackBuffer: alternateScreen ? '\x1b[?1049hready\r\n' : 'ready\r\n' },
      },
      activeProjectId: project.id,
    });
    await openSession(page, worktreeSession);
    await page.locator('.xterm-helper-textarea').last().focus();
    const before = (await panelCreates(page)).length;
    await page.keyboard.press('Alt+F7');
    await expect.poll(async () => (await panelCreates(page)).length).toBe(before + 1);
    expect((await panelCreates(page)).at(-1)).toMatchObject({
      title: AGENT_LAUNCH_PRESETS[0].title, state: { customState: { initialCommand: AGENT_LAUNCH_PRESETS[0].command } },
    });
  });
}

test('Add tool menu lists every built-in preset with its icon and launches Antigravity', async ({ page }) => {
  await installElectronApiMock(page, {
    platform: 'darwin',
    initialConfig: { customCommands: [{ name: 'claude-glm', command: 'claude-glm' }, { name: 'gemini', command: 'gemini' }] },
    initialProjects: [{ ...project, environment: 'darwin' }],
    initialSessions: [worktreeSession],
    initialPanels: terminalPanels(worktreeSession.id, 'wt'),
    initialTerminalStates: { 'wt-0': { scrollbackBuffer: 'ready\r\n' }, 'wt-1': { scrollbackBuffer: 'ready\r\n' } },
    activeProjectId: project.id,
  });
  await openSession(page, worktreeSession);
  const before = (await panelCreates(page)).length;

  await page.getByRole('button', { name: 'Add tool', exact: true }).first().click();
  const menu = page.getByRole('menu');
  await expect(menu.getByText('Presets', { exact: true })).toBeVisible();
  for (const preset of AGENT_LAUNCH_PRESETS) {
    const item = menu.getByRole('menuitem', { name: new RegExp(`^${preset.title}\\b`) });
    await expect(item).toBeVisible();
    await expect(item.locator('svg').first()).toBeVisible();
  }
  await menu.getByRole('menuitem', { name: /^Antigravity\b/ }).click();

  await expect.poll(async () => (await panelCreates(page)).length).toBe(before + 1);
  expect((await panelCreates(page)).at(-1)).toMatchObject({
    sessionId: worktreeSession.id,
    type: 'terminal',
    title: 'Antigravity',
    state: { customState: { initialCommand: 'agy --dangerously-skip-permissions' } },
  });
});
