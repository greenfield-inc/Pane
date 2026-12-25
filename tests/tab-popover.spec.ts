import { expect, test } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';
import { holdTerminalLoading } from './heldTerminal';

const now = new Date(0).toISOString();
const project = { id: 513, name: 'Popover', path: '/tmp/tab-popover', active: true, created_at: now, updated_at: now };
const session = {
  id: 'tab-popover-session', name: 'Tool menu', worktreePath: '/tmp/tab-popover/tool-menu', prompt: '',
  status: 'stopped', createdAt: now, lastActivity: now, output: [], jsonMessages: [], isRunning: false,
  permissionMode: 'ignore', projectId: project.id, displayOrder: 0, isFavorite: false, toolType: 'none', archived: false,
  gitStatus: { state: 'clean', ahead: 0, behind: 0, hasUncommittedChanges: false, hasUntrackedFiles: false, filesChanged: 0 },
};
const panel = {
  id: 'popover-terminal', sessionId: session.id, type: 'terminal', title: 'Terminal',
  state: { isActive: true, hasBeenViewed: true, customState: { isInitialized: false } },
  metadata: { createdAt: now, lastActiveAt: now, position: 0, permanent: true },
};
// The host's chat agent catalog (chat-tab:agents): Claude is installed and its terminal tabs can switch.
const claudeCatalog = [{
  id: 'claude', label: 'Claude', icon: 'claude', source: 'config', installed: true, fullAccess: 'agent', switchFromTerminal: { ok: true },
}];

test('add-tool popover supports keyboard navigation and dismissal', async ({ page }, testInfo) => {
  await installElectronApiMock(page, {
    platform: 'darwin', initialProjects: [project], initialSessions: [session], initialPanels: [panel], activeProjectId: project.id,
  });
  await gotoApp(page);
  await page.getByRole('button', { name: /^Expand project Popover$/ }).click();
  await page.getByRole('button', { name: 'Tool menu', exact: true }).click();

  const trigger = page.getByRole('button', { name: 'Add tool', exact: true });
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem').first()).toBeFocused();

  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem').nth(1)).toBeFocused();
  const path = testInfo.outputPath('tab-popover.png');
  await page.screenshot({ path });
  await testInfo.attach('tab-popover.png', { path, contentType: 'image/png' });

  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('Explorer in the add-tool menu creates a missing panel and opens the Files inspector', async ({ page }) => {
  await installElectronApiMock(page, {
    platform: 'darwin', initialProjects: [project], initialSessions: [session],
    initialPanels: [panel], activeProjectId: project.id,
  });
  await gotoApp(page);
  await page.getByRole('button', { name: /^Expand project Popover$/ }).click();
  await page.getByRole('button', { name: 'Tool menu', exact: true }).click();

  await page.getByRole('button', { name: 'Add tool', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Explorer', exact: false }).click();

  await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('agent presets create JSON-valid terminal state without a resume profile', async ({ page }) => {
  await installElectronApiMock(page, {
    platform: 'darwin', initialProjects: [project], initialSessions: [session],
    initialPanels: [panel], activeProjectId: project.id,
  });
  await gotoApp(page);
  await page.getByRole('button', { name: /^Expand project Popover$/ }).click();
  await page.getByRole('button', { name: 'Tool menu', exact: true }).click();
  await page.getByRole('button', { name: 'Add tool', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Claude Code/ }).click();

  await expect.poll(() => page.evaluate(async () => {
    const result = await window.electronAPI.panels.getSessionPanels('tab-popover-session');
    const created = result.data?.find(entry => entry.title === 'Claude Code');
    if (!created) return null;
    return {
      command: created.state.customState?.initialCommand,
      hasResumeKey: Object.hasOwn(created.state.customState ?? {}, 'customResume'),
    };
  })).toEqual({ command: 'claude --dangerously-skip-permissions', hasResumeKey: false });
});

test('a command typed while the terminal is still loading stays in the Add tool menu', async ({ page }) => {
  await installElectronApiMock(page, {
    platform: 'darwin', initialProjects: [project], initialSessions: [session],
    initialPanels: [panel], activeProjectId: project.id,
  });
  await gotoApp(page);
  const terminalLoads = await holdTerminalLoading(page);
  await page.getByRole('button', { name: /^Expand project Popover$/ }).click();
  await page.getByRole('button', { name: 'Tool menu', exact: true }).click();
  await page.getByRole('button', { name: 'Add tool', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Add custom command…' }).click();
  const name = page.getByRole('textbox', { name: 'Name (optional)' });
  await expect(name).toBeFocused();
  await terminalLoads();
  await page.keyboard.type('Planner');
  await expect(name).toHaveValue('Planner');
});

test('custom profiles keep their names and commands when renamed and launched', async ({ page }, testInfo) => {
  await installElectronApiMock(page, {
    platform: 'darwin', initialProjects: [project], initialSessions: [session],
    initialPanels: [panel], activeProjectId: project.id,
  });
  await gotoApp(page);
  await page.getByRole('button', { name: /^Expand project Popover$/ }).click();
  await page.getByRole('button', { name: 'Tool menu', exact: true }).click();
  const trigger = page.getByRole('button', { name: 'Add tool', exact: true });
  await trigger.click();
  await page.getByRole('menuitem', { name: 'Add custom command…' }).click();
  const name = page.getByRole('textbox', { name: 'Name (optional)' });
  await expect(name).toBeFocused();
  await name.fill('Planner');
  await name.press('Tab');
  const command = page.getByRole('textbox', { name: 'Command to run' });
  await expect(command).toBeFocused();
  await command.fill('agent-farm run planner');
  await page.getByRole('checkbox', { name: 'Enable custom command resume' }).check();
  await page.getByRole('textbox', { name: 'Resume template', exact: true }).fill('{command} -- --resume {sessionId}');
  await command.press('Enter');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect.poll(() => page.evaluate(async () => {
    const result = await window.electronAPI.panels.getSessionPanels('tab-popover-session');
    return result.data?.map(entry => entry.title);
  })).toContain('Planner');

  await trigger.click();
  await page.getByRole('button', { name: 'Rename Planner shortcut' }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Reviewer');
  await expect(command).toHaveValue('agent-farm run planner');
  await expect(page.getByRole('checkbox', { name: 'Enable custom command resume' })).toBeChecked();
  await expect(page.getByRole('textbox', { name: 'Resume template', exact: true })).toHaveValue('{command} -- --resume {sessionId}');
  await page.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: /^Reviewer/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^Planner/ })).toHaveCount(0);
  const path = testInfo.outputPath('named-custom-profile.png');
  await page.screenshot({ path });
  await testInfo.attach('named-custom-profile.png', { path, contentType: 'image/png' });
  await page.getByRole('menuitem', { name: /^Reviewer/ }).click();
  await expect.poll(() => page.evaluate(async () => {
    const result = await window.electronAPI.panels.getSessionPanels('tab-popover-session');
    return result.data?.map(entry => entry.title);
  })).toEqual(['Terminal', 'Planner', 'Reviewer']);
  expect(await page.evaluate(async () => {
    const result = await window.electronAPI.panels.getSessionPanels('tab-popover-session');
    return result.data?.filter(entry => entry.title !== 'Terminal').map(entry => entry.state.customState?.customResume);
  })).toEqual(Array(2).fill({ mode: 'reported', initialTemplate: '{command}', resumeTemplate: '{command} -- --resume {sessionId}' }));

  await trigger.click();
  await page.getByRole('button', { name: 'Rename Reviewer shortcut' }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Discarded');
  await page.getByRole('textbox', { name: 'Name', exact: true }).press('Escape');
  await expect(page.getByRole('menuitem', { name: /^Reviewer/ })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Add custom command…' }).click();
  await command.fill('npm run dev');
  await page.getByRole('button', { name: 'Save & launch' }).click();
  await trigger.click();
  await expect(page.getByRole('menuitem', { name: /^npm run dev/ })).toBeVisible();
});

test('chat promotion sends the selected chat and preserves it when the move is rejected', async ({ page }) => {
  await installElectronApiMock(page, {
    platform: 'darwin', initialProjects: [project], initialSessions: [session],
    initialPanels: [{ ...panel, title: 'Codex chat', state: { ...panel.state, customState: { agentType: 'codex', initialCommand: 'codex --yolo', agentSessionId: 'saved-chat' } } }], activeProjectId: project.id,
  });
  await page.addInitScript(() => {
    const original = window.electronAPI.invoke.bind(window.electronAPI);
    window.electronAPI.invoke = async (channel: string, ...args: unknown[]) => {
      if (channel === 'orchestration-sessions:promote') {
        sessionStorage.setItem('promotion-request', JSON.stringify(args[0]));
        return { success: false, error: 'Wait for the agent to finish before moving this chat' };
      }
      return original(channel, ...args);
    };
  });
  await gotoApp(page);
  await page.getByRole('button', { name: /^Expand project Popover$/ }).click();
  await page.getByRole('button', { name: 'Tool menu', exact: true }).click();
  await page.getByRole('button', { name: 'Move chat to Session', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Move chat to Session' });
  await expect(dialog.getByRole('textbox', { name: 'Session name' })).toHaveValue('Tool menu');
  await dialog.getByRole('textbox', { name: 'Session name' }).fill('Feature planning');
  await dialog.getByRole('button', { name: 'Move chat', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Wait for the agent');
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('promotion-request')!))).toEqual({ panelId: panel.id, name: 'Feature planning' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Move chat to Session', exact: true })).toBeVisible();
  expect(await page.evaluate(async () => (await window.electronAPI.panels.getSessionPanels('tab-popover-session')).data?.map(item => item.id))).toContain(panel.id);
});

test('inspector arrows move selection and focus through every tab', async ({ page }, testInfo) => {
  await installElectronApiMock(page, {
    initialProjects: [project], initialSessions: [session], activeProjectId: project.id,
    initialPanels: [panel, ...['explorer', 'diff'].map((type, index) => ({
      ...panel, id: `inspector-${type}`, type, title: type,
      metadata: { ...panel.metadata, position: index + 1 },
    }))],
  });
  await gotoApp(page);
  await page.getByRole('button', { name: /^Expand project Popover$/ }).click();
  await page.getByRole('button', { name: 'Tool menu', exact: true }).click();
  const tabs = page.getByRole('tablist', { name: 'Inspector' });
  await tabs.getByRole('tab', { name: 'Details' }).click();
  for (const name of ['Files', 'Changes', 'Details']) {
    await page.keyboard.press('ArrowRight');
    await expect(tabs.getByRole('tab', { name })).toBeFocused();
    await expect(tabs.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.locator('[tabindex="0"]')).toHaveCount(1);
  }
  await page.keyboard.press('ArrowLeft');
  await expect(tabs.getByRole('tab', { name: 'Changes' })).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('inspector-keyboard.png') });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`a terminal agent tab switches to chat from its right-click menu, with no button in the tab bar (${scheme})`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: scheme });
    await installElectronApiMock(page, {
      platform: 'darwin', initialProjects: [project], initialSessions: [session], activeProjectId: project.id,
      initialConfig: { chatTabsEnabled: true, appearanceMode: 'system' },
      initialPanels: [{ ...panel, title: 'Claude', metadata: { ...panel.metadata, permanent: false }, state: { ...panel.state, customState: { agentType: 'claude', agentSessionId: 'conv-1' } } }],
    });
    await page.addInitScript((catalog) => {
      const switched: string[] = [];
      Object.assign(window.electronAPI, { chatTab: {
        agents: async () => catalog,
        switch: async (panelId: string) => { switched.push(panelId); return { panelId: 'chat-1', terminalKept: false }; },
      } });
      Object.assign(window, { __switchedToChat: switched });
    }, claudeCatalog);
    await gotoApp(page);
    await page.getByRole('button', { name: /^Expand project Popover$/ }).click();
    await page.getByRole('button', { name: 'Tool menu', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Switch to chat' })).toHaveCount(0);

    await page.getByRole('tab', { name: 'Claude' }).click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Switch to chat…' })).toBeVisible();
    // The menu slides in; shoot it where it settles.
    await page.getByRole('menu').evaluate(menu => Promise.all(menu.getAnimations({ subtree: true }).map(animation => animation.finished)));
    await page.screenshot({ path: testInfo.outputPath(`tab-switch-to-chat-menu-${scheme}.png`) });
    await page.getByRole('menuitem', { name: 'Switch to chat…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Switch to chat' });
    await dialog.getByRole('button', { name: 'Switch to chat' }).click();
    await expect(dialog).toBeHidden();
    // SAFETY: the init script above defines it.
    expect(await page.evaluate(() => (window as typeof window & { __switchedToChat: string[] }).__switchedToChat)).toEqual([panel.id]);
  });
}

test('a terminal agent tab shows Switch to chat with chat tabs off, disabled, and Turn on brings it back (D-337)', async ({ page }, testInfo) => {
  await installElectronApiMock(page, {
    platform: 'darwin', initialProjects: [project], initialSessions: [session], activeProjectId: project.id,
    initialConfig: { chatTabsEnabled: false, appearanceMode: 'system' },
    initialPanels: [{ ...panel, title: 'Claude', metadata: { ...panel.metadata, permanent: false }, state: { ...panel.state, customState: { agentType: 'claude', agentSessionId: 'conv-1' } } }],
  });
  await page.addInitScript((catalog) => {
    Object.assign(window.electronAPI, { chatTab: { agents: async () => catalog } });
  }, claudeCatalog);
  await gotoApp(page);
  await page.getByRole('button', { name: /^Expand project Popover$/ }).click();
  await page.getByRole('button', { name: 'Tool menu', exact: true }).click();

  await page.getByRole('tab', { name: 'Claude' }).click({ button: 'right' });
  const item = page.getByRole('menuitem', { name: /^Switch to chat…/ });
  await expect(item).toContainText('Chat tabs are off on this machine');
  await expect(item).toBeDisabled();
  await page.getByRole('menu').evaluate(menu => Promise.all(menu.getAnimations({ subtree: true }).map(animation => animation.finished)));
  await page.screenshot({ path: testInfo.outputPath('tab-switch-to-chat-off.png') });

  // Turn on closes the menu, so nothing slides under the pointer; reopened, the item is enabled.
  await page.getByRole('menuitem', { name: 'Turn on chat tabs' }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Claude' }).click({ button: 'right' });
  await expect(item).toBeEnabled();
  await expect(page.getByRole('menuitem', { name: 'Turn on chat tabs' })).toHaveCount(0);
});
