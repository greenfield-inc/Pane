import { expect, test, type Page } from '@playwright/test';
import type { JsonObject } from '../shared/validation/boundaryDecoder';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import { THEME_CLASSES } from '../shared/types/appearance';
import type { ComputerRoute, RemoteComputer } from '../shared/types/remoteComputers';

type SettingsMock = {
  getConfig: () => JsonObject;
  setConnectionState: (updates: JsonObject) => void;
  getInvokeCalls: (channel: string) => Array<{ args: unknown[] }>;
  getProjectUpdates: () => Array<{ projectId: string; updates: JsonObject }>;
  getConfigUpdates: () => JsonObject[];
  getListenerCount: (channel: string) => number;
  getPreferenceWrites: () => Array<{ key: string; value: string }>;
  failNextConfigUpdate: (error: string) => void;
  failNextPreferenceSet: (error: string) => void;
  setConfigGetFailures: (count: number) => void;
  getBackgroundColorWrites: () => Array<{ theme: string; color: string }>;
};

async function bootSettings(page: Page, options: Parameters<typeof installElectronApiMock>[1] = {}) {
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
  return settingsButton;
}

test.describe('Settings', () => {
  test('a segmented control outlines its picked side in every theme, and hovering the other side never fills it', async ({ page }) => {
    await bootSettings(page);
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    const mode = page.getByRole('radiogroup', { name: 'Appearance mode' });
    await mode.getByRole('radio', { name: 'Fixed' }).hover();
    const faint = await mode.evaluate((group, themes) => {
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const picked = group.querySelector('[aria-checked="true"]');
      const other = group.querySelector('[aria-checked="false"]:hover');
      if (!context || !picked || !other) throw new Error('The control has no picked side, or no hovered one');
      const luminance = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map(channel => {
          const value = channel / 255;
          return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const style = document.createElement('style');
      style.textContent = '* { transition: none !important; }';
      document.head.append(style);
      return themes.flatMap(([theme, classes]) => {
        document.documentElement.className = classes.join(' ');
        const outline = /(?:rgba?|color)\([^)]*\)(?= 0px 0px 0px 1px inset)/.exec(getComputedStyle(picked).boxShadow)?.[0];
        if (!outline) return [`${theme}: no outline`];
        const [low, high] = [luminance(getComputedStyle(group).backgroundColor), luminance(outline)].sort((a, b) => a - b);
        const contrast = (high + 0.05) / (low + 0.05);
        const filled = getComputedStyle(other).backgroundColor !== 'rgba(0, 0, 0, 0)';
        return [...(contrast < 2.9 ? [`${theme}: outline ${contrast.toFixed(2)}`] : []), ...(filled ? [`${theme}: the hovered side is filled`] : [])];
      });
    }, Object.entries(THEME_CLASSES));
    expect(faint).toEqual([]);
  });

  test('pairs system palettes, preserves fixed selection, follows the OS, and rolls back failures', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await bootSettings(page);
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    const mode = page.getByRole('radiogroup', { name: 'Appearance mode' });
    await expect(mode.getByRole('radio', { name: 'System' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('combobox', { name: 'Light palette' })).toHaveText('Folio');
    await expect(page.getByRole('combobox', { name: 'Dark palette' })).toHaveText('Dusk (OLED)');
    await expect(page.getByText('Active now')).toBeVisible();

    // Both System pickers list every theme, whatever its own base.
    await page.getByRole('combobox', { name: 'Light palette' }).click();
    await expect(page.getByRole('option')).toHaveCount(28);
    await page.getByRole('option', { name: /^Abyss/ }).click();
    await expect(page.locator('html')).toHaveClass(/\bdark\b.*\babyss\b/);
    await page.getByRole('combobox', { name: 'Light palette' }).click();
    await page.getByRole('option', { name: /^Folio/ }).click();
    await expect(page.locator('html')).toHaveClass(/folio/);
    await page.getByRole('combobox', { name: 'Dark palette' }).click();
    await expect(page.getByRole('option')).toHaveCount(28);
    await page.getByRole('option', { name: /^Forge/ }).click();
    await expect(page.locator('html')).toHaveClass(/folio/);

    await mode.getByRole('radio', { name: 'Fixed' }).click();
    await expect(page.getByRole('combobox', { name: 'Theme' })).toHaveText('Folio');
    await page.getByRole('combobox', { name: 'Theme' }).click();
    await page.getByRole('option', { name: /^Night Owl(?! \(OLED\))/ }).click();
    await expect(page.locator('html')).toHaveClass(/night-owl/);
    await mode.getByRole('radio', { name: 'System' }).click();
    await expect(page.locator('html')).toHaveClass(/folio/);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveClass(/forge/);

    await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.failNextConfigUpdate('appearance save rejected');
    });
    await page.getByRole('combobox', { name: 'Dark palette' }).click();
    await page.getByRole('option', { name: /^Abyss/ }).click();
    await expect(page.getByRole('alert')).toContainText('appearance save rejected');
    await expect(page.locator('html')).toHaveClass(/forge/);
    await expect.poll(() => page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      return (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.getBackgroundColorWrites().at(-1)?.theme;
    })).toBe('forge');
    const config = await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      return (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.getConfig();
    });
    expect(config).toMatchObject({ theme: 'night-owl', systemLightTheme: 'folio', systemDarkTheme: 'forge' });
  });

  test('terminal font updates the live xterm only', async ({ page }) => {
    const now = new Date(0).toISOString();
    const project = {
      id: 913,
      name: 'Terminal font fixture',
      path: '/tmp/terminal-font-fixture',
      active: true,
      created_at: now,
      updated_at: now,
    };
    const session = {
      id: 'terminal-font-session',
      name: 'Live terminal font',
      worktreePath: project.path,
      prompt: '',
      status: 'stopped',
      createdAt: now,
      lastActivity: now,
      output: [],
      jsonMessages: [],
      isRunning: false,
      permissionMode: 'ignore',
      projectId: project.id,
      displayOrder: 0,
      isFavorite: false,
      toolType: 'none',
      archived: false,
      gitStatus: { state: 'clean', ahead: 0, behind: 0, hasUncommittedChanges: false, hasUntrackedFiles: false, filesChanged: 0 },
    };
    const dockPanel = {
      id: 'terminal-font-dock',
      sessionId: session.id,
      type: 'terminal',
      title: 'Terminal',
      state: { isActive: false, hasBeenViewed: true, customState: { isInitialized: false } },
      metadata: { createdAt: now, lastActiveAt: now, position: 0, permanent: true },
    };
    const panel = {
      id: 'terminal-font-panel',
      sessionId: session.id,
      type: 'terminal',
      title: 'Shell',
      state: { isActive: true, hasBeenViewed: true, customState: { isInitialized: true } },
      metadata: { createdAt: now, lastActiveAt: now, position: 1, permanent: false },
    };

    await installElectronApiMock(page, {
      platform: 'darwin',
      initialProjects: [project],
      initialSessions: [session],
      initialPanels: [dockPanel, panel],
      initialTerminalStates: { [panel.id]: { scrollbackBuffer: 'ready\r\n' } },
      activeProjectId: project.id,
    });
    await gotoApp(page);
    await page.getByRole('button', { name: /^Expand project Terminal font fixture$/ }).click();
    await page.getByRole('button', { name: session.name, exact: true }).click();
    await expect(page.locator('.xterm-screen')).toHaveCount(1, { timeout: 15_000 });

    const host = page.locator('[data-terminal-font]').first();
    await expect(host).toHaveAttribute('data-terminal-font', '"Geist Mono", "Symbols Nerd Font Mono", monospace');
    await expect.poll(() => page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const mock = (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock;
      return mock.getListenerCount('config:terminal-font-updated');
    })).toBeGreaterThan(0);
    const bodyFont = await page.locator('body').evaluate((element) => getComputedStyle(element).fontFamily);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.getByRole('button', { name: 'Terminal', exact: true }).click();
    const fontInput = page.getByRole('textbox', { name: 'Custom terminal font family' });
    await fontInput.fill('Menlo');
    await fontInput.blur();

    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect.poll(() => host.getAttribute('data-terminal-font')).toBe('"Menlo", "Symbols Nerd Font Mono", monospace');
    await expect(page.locator('body')).toHaveCSS('font-family', bodyFont);
    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    const updates = await page.evaluate(() => (
      window as typeof window & { __paneTestElectronMock: SettingsMock }
    ).__paneTestElectronMock.getConfigUpdates());
    expect(updates.at(-1)).toEqual({ terminalFontFamily: 'Menlo' });
  });

  test('suggestions start on and can be turned off independently of Chat tabs', async ({ page }) => {
    await bootSettings(page);
    await page.getByRole('button', { name: 'AI & Agents', exact: true }).click();
    const toggle = page.getByRole('switch', { name: 'Suggest next prompt' });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    // SAFETY: installElectronApiMock defines the settings bridge before the page loads.
    const updates = await page.evaluate(() => (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.getConfigUpdates());
    expect(updates.at(-1)).toEqual({ chatPromptSuggestions: false });
  });

  test('saving just the Session workflow persists it without a second Apply or a discard warning', async ({ page }) => {
    await bootSettings(page, { platform: 'win32' });
    const settings = page.getByTestId('settings-page');
    await settings.getByRole('button', { name: 'AI & Agents', exact: true }).click();
    await settings.getByRole('button', { name: 'Edit behavior…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit Session behavior' });
    await dialog.getByLabel('Orchestration instructions').selectOption('minimal');
    await dialog.getByRole('button', { name: 'Save behavior' }).click();
    await expect(dialog).toBeHidden();
    await settings.getByRole('button', { name: 'General', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Discard unsaved changes?' })).toHaveCount(0);
    await expect(settings.getByRole('heading', { name: 'General', exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'AI & Agents', exact: true }).click();
    await expect(settings.getByText('Minimal orchestration', { exact: true })).toBeVisible();
    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    const config = await page.evaluate(() => (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.getConfig());
    expect(config.defaultSessionInstructionMode).toBe('minimal');
  });

  test('editing behavior preserves a saved CLI workflow without offering Custom in the menu', async ({ page }) => {
    await bootSettings(page, { initialConfig: { defaultSessionInstructionMode: 'custom' } });
    const settings = page.getByTestId('settings-page');
    await settings.getByRole('button', { name: 'AI & Agents', exact: true }).click();
    await settings.getByRole('button', { name: 'Edit behavior…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit Session behavior' });
    const mode = dialog.getByLabel('Orchestration instructions');
    await expect(mode).toHaveValue('custom');
    await expect(mode.getByRole('option')).toHaveText(['Standard', 'Minimal']);
    await dialog.getByLabel('Session behavior', { exact: true }).fill('Keep my workflow.');
    await dialog.getByRole('button', { name: 'Save behavior' }).click();
    await expect(dialog).toBeHidden();
    const config = await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      return (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.getConfig();
    });
    expect(config.defaultSessionInstructionMode).toBe('custom');
    expect(config.defaultSessionProfile).toBe('Keep my workflow.');
  });

  test('a failed behavior save keeps the draft for retry and leaves pending command changes alone', async ({ page }) => {
    await bootSettings(page, { initialConfig: {
      defaultSessionResume: { mode: 'reported', initialTemplate: '{command}', resumeTemplate: '{command} --resume {sessionId}' },
    } });
    const settings = page.getByTestId('settings-page');
    await settings.getByRole('button', { name: 'AI & Agents', exact: true }).click();
    const resume = settings.getByLabel('Enable custom command resume');
    await resume.uncheck();
    await settings.getByRole('button', { name: 'Edit behavior…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit Session behavior' });
    const mode = dialog.getByLabel('Orchestration instructions');
    await mode.selectOption('minimal');
    await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.failNextConfigUpdate('Save rejected');
    });
    const save = dialog.getByRole('button', { name: 'Save behavior' });
    await save.click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(mode).toHaveValue('minimal');
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(resume).not.toBeChecked();
    await expect(settings.getByRole('button', { name: 'Apply launch command' })).toBeEnabled();
    await settings.getByRole('button', { name: 'General', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Discard unsaved changes?' })).toBeVisible();
  });

  test('hides unsupported Cursor as a default Pane Chat agent on Windows', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Win32' });
    });
    await bootSettings(page, { platform: 'win32' });

    await page.getByRole('button', { name: 'AI & Agents', exact: true }).click();
    const agentChoices = page.getByRole('radiogroup', { name: 'Default Pane Chat agent' });
    await expect(agentChoices.getByRole('radio')).toHaveCount(5);
    await expect(agentChoices.getByRole('radio', { name: 'Claude', exact: true })).toBeVisible();
    await expect(agentChoices.getByRole('radio', { name: 'Codex', exact: true })).toBeVisible();
    await expect(agentChoices.getByRole('radio', { name: 'OpenCode', exact: true })).toBeVisible();
    await expect(agentChoices.getByRole('radio', { name: 'Pi', exact: true })).toBeVisible();
    await expect(agentChoices.getByRole('radio', { name: 'Antigravity', exact: true })).toBeVisible();
    await expect(agentChoices.getByRole('radio', { name: 'Cursor' })).toHaveCount(0);
  });

  test('mounts every category from the settings catalog', async ({ page }) => {
    await bootSettings(page);
    const categories = [
      'General',
      'Appearance',
      'Terminal',
      'Links',
      'AI & Agents',
      'Worktrees & Git',
      'Notifications',
      'Remote Access',
      'Integrations',
      'Shortcuts',
      'Privacy',
      'Import & Export',
      'Advanced',
    ];
    const navigation = page.getByRole('navigation', { name: 'Settings categories' });

    for (const category of categories) {
      await navigation.getByRole('button', { name: category, exact: true }).click();
      await expect(page.getByRole('heading', { name: category, exact: true })).toBeVisible();
      await expect(page.getByText('Something went wrong')).toHaveCount(0);
    }
  });

  test('shows a loading state while configuration is pending', async ({ page }) => {
    await bootSettings(page, { configReadDelayMs: 5_000 });
    await expect(page.getByText('Loading settings')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'General', exact: true })).toBeVisible({ timeout: 10_000 });
  });

  test('navigates categories and keeps the last category for the renderer session', async ({ page }) => {
    await bootSettings(page);
    const settingsPage = page.getByTestId('settings-page');
    const initialHeight = (await settingsPage.boundingBox())?.height;

    await page.getByRole('button', { name: 'Terminal', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Terminal', exact: true })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Settings categories' }).locator('[aria-current="page"]')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Terminal', exact: true })).toHaveAttribute('aria-current', 'page');
    const terminalHeight = (await settingsPage.boundingBox())?.height;
    expect(Math.abs((terminalHeight ?? 0) - (initialHeight ?? 0))).toBeLessThan(1);
    expect(initialHeight).toBe(page.viewportSize()?.height);
    expect(await page.getByTestId('settings-content').evaluate(
      (content) => content.scrollHeight > content.clientHeight,
    )).toBe(true);
    await page.screenshot({ path: 'test-results/settings-normal.png' });

    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(settingsPage).toHaveCount(0);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Terminal', exact: true })).toBeVisible();
  });

  test('opens Keyboard Shortcuts with the two-step key ⌘K ⌘S (D-250)', async ({ page }) => {
    await installElectronApiMock(page);
    await gotoApp(page);
    await expect(page.locator('[data-testid="sidebar"]').first()).toBeVisible({ timeout: 10_000 });

    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.press('ControlOrMeta+s');

    await expect(page.getByTestId('settings-page')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Shortcuts', exact: true })).toBeVisible();
    await expect(page.locator('[data-setting-id="keyboard-shortcut-map"]')).toBeFocused();
  });

  test('disables Pane keyboard shortcut interception from shortcut settings', async ({ page }) => {
    await bootSettings(page);
    await page.getByRole('button', { name: 'Shortcuts', exact: true }).click();

    const toggle = page.getByRole('switch', { name: 'Enable Pane keyboard shortcuts' });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();

    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    const updates = await page.evaluate(() => (
      window as typeof window & { __paneTestElectronMock: SettingsMock }
    ).__paneTestElectronMock.getConfigUpdates());
    expect(updates).toContainEqual({ keyboardShortcutsEnabled: false });
  });

  test('configures the Search shortcut exception and opens the shortcut reference', async ({ page }) => {
    await bootSettings(page, {
      initialConfig: { keyboardShortcutsEnabled: false, commandPaletteShortcutEnabled: true },
    });
    await page.getByRole('button', { name: 'Shortcuts', exact: true }).click();

    await expect(page.getByText("When disabled, Pane shortcuts won't work, but native terminal and embedded app shortcuts will. The Search shortcut can remain enabled below.")).toBeVisible();
    const paletteToggle = page.getByRole('switch', { name: 'Keep Search shortcut enabled' });
    await expect(paletteToggle).toHaveAttribute('aria-checked', 'true');
    await paletteToggle.click();

    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    const updates = await page.evaluate(() => (
      window as typeof window & { __paneTestElectronMock: SettingsMock }
    ).__paneTestElectronMock.getConfigUpdates());
    expect(updates).toContainEqual({ commandPaletteShortcutEnabled: false });

    await page.getByRole('button', { name: 'View all Pane keyboard shortcuts' }).click();
    await expect(page.getByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeVisible();
    await expect(page.getByText('Open Search')).toBeVisible();
  });

  test('guards the shortcut reference when snippet edits are dirty', async ({ page }) => {
    await bootSettings(page);
    await page.getByRole('button', { name: 'Shortcuts', exact: true }).click();
    await page.getByRole('button', { name: 'Add Shortcut' }).click();
    await page.getByRole('button', { name: 'View all Pane keyboard shortcuts' }).click();

    const confirm = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Stay' }).click();
    await expect(page.getByTestId('settings-page')).toBeVisible();

    await page.getByRole('button', { name: 'View all Pane keyboard shortcuts' }).click();
    await confirm.getByRole('button', { name: 'Discard Changes' }).click();
    await expect(page.getByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeVisible();
  });

  test('persists immediate config and database preferences through their owners', async ({ page }) => {
    await bootSettings(page, { initialConfig: { autoCheckUpdates: true } });

    await page.getByRole('switch', { name: 'Check for updates automatically' }).click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'Single row' })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('radio', { name: 'Two rows' }).click();
    await expect(page.getByRole('radio', { name: 'Two rows' })).toHaveAttribute('aria-checked', 'true');

    const writes = await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const mock = (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock;
      return { config: mock.getConfigUpdates(), preferences: mock.getPreferenceWrites() };
    });
    expect(writes.config).toContainEqual({ autoCheckUpdates: false });
    expect(writes.preferences).toContainEqual({ key: 'sidebar_pane_row_layout', value: 'two-row' });
  });

  test('persists the keep-awake toggle and its power options to config', async ({ page }) => {
    await bootSettings(page, { initialConfig: { keepAwakeWhileSessionsActive: true } });

    const master = page.getByRole('switch', { name: 'Keep awake while sessions are active' });
    const pluggedIn = page.getByRole('checkbox', { name: /While plugged in/ });
    const onBattery = page.getByRole('checkbox', { name: /While on battery/ });
    await expect(master).toHaveAttribute('aria-checked', 'true');
    await expect(pluggedIn).toBeChecked();
    await expect(onBattery).not.toBeChecked();

    await onBattery.check();
    await pluggedIn.uncheck();
    await master.click();
    await expect(pluggedIn).toBeDisabled();
    await expect(onBattery).toBeDisabled();
    await expect(pluggedIn).not.toBeChecked();
    await expect(onBattery).toBeChecked();

    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    await expect.poll(() => page.evaluate(() => (
      window as typeof window & { __paneTestElectronMock: SettingsMock }
    ).__paneTestElectronMock.getConfigUpdates())).toEqual([
      { keepAwakeOnBattery: true },
      { keepAwakeWhilePluggedIn: false },
      { keepAwakeWhileSessionsActive: false },
    ]);
  });

  test('a failed keep-awake option save shows the error and the saved value', async ({ page }) => {
    await bootSettings(page);
    await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.failNextConfigUpdate('Disk is read-only');
    });

    const onBattery = page.getByRole('checkbox', { name: /While on battery/ });
    await onBattery.click();

    await expect(page.getByRole('alert')).toContainText('Disk is read-only');
    await expect(onBattery).not.toBeChecked();
    await expect(onBattery).toBeEnabled();
  });

  test('keep-awake options start open and the chevron hides them', async ({ page }) => {
    await bootSettings(page);

    const chevron = page.getByRole('button', { name: 'Keep-awake options' });
    await expect(chevron).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('checkbox', { name: /While plugged in/ })).toBeVisible();

    await chevron.click();
    await expect(chevron).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('checkbox', { name: /While plugged in/ })).toBeHidden();
    await expect(page.getByRole('checkbox', { name: /While on battery/ })).toBeHidden();

    await chevron.click();
    await expect(page.getByRole('checkbox', { name: /While on battery/ })).toBeVisible();
  });

  for (const { platform, battery, lid, otherLids } of [
    {
      platform: 'Win32',
      battery: 'Keeps the screen on and stops auto-lock. Uses more battery.',
      lid: 'Closing the lid still puts your PC to sleep.',
      otherLids: ['Closing the lid still puts your Mac to sleep', 'Closing the lid still suspends most systems.'],
    },
    {
      platform: 'MacIntel',
      battery: 'Keeps the screen on. Uses more battery.',
      lid: 'Closing the lid still puts your Mac to sleep',
      otherLids: ['Closing the lid still puts your PC to sleep.', 'Closing the lid still suspends most systems.'],
    },
    {
      platform: 'Linux x86_64',
      battery: 'Keeps the screen on. Uses more battery.',
      lid: 'Closing the lid still suspends most systems.',
      otherLids: ['Closing the lid still puts your PC to sleep.', 'Closing the lid still puts your Mac to sleep'],
    },
  ]) {
    test(`keep-awake shows only the ${platform} battery line and lid hint`, async ({ page }) => {
      await page.addInitScript((value) => {
        Object.defineProperty(Navigator.prototype, 'platform', { get: () => value, configurable: true });
      }, platform);
      await bootSettings(page);

      const options = page.locator('[data-setting-id="keep-awake"]');
      await expect(options.getByText(battery, { exact: true })).toBeVisible();
      await expect(options.getByText(lid)).toBeVisible();
      for (const other of otherLids) await expect(options.getByText(other)).toHaveCount(0);
    });
  }

  test('announces a failed save and restores the authoritative value', async ({ page }) => {
    await bootSettings(page, { initialConfig: { autoCheckUpdates: true } });
    await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const mock = (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock;
      mock.failNextConfigUpdate('Disk is read-only');
    });

    const toggle = page.getByRole('switch', { name: 'Check for updates automatically' });
    await toggle.click();

    await expect(page.getByRole('alert')).toContainText('Disk is read-only');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    const config = await page.evaluate(() => (
      window as typeof window & { __paneTestElectronMock: SettingsMock }
    ).__paneTestElectronMock.getConfig());
    expect(config.autoCheckUpdates).toBe(true);
  });

  test('recovers from config-load failure and preference-write failure', async ({ page }, testInfo) => {
    await bootSettings(page, { configGetFailures: 100 });
    await expect(page.getByRole('alert')).toContainText('Mock config read failed');
    await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const mock = (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock;
      mock.setConfigGetFailures(0);
    });
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('heading', { name: 'General', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const mock = (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock;
      mock.failNextPreferenceSet('Preference database is read-only');
    });
    await page.getByRole('radio', { name: 'Two rows' }).click();
    await expect(page.getByRole('alert')).toContainText('Preference database is read-only');
    await expect(page.getByRole('radio', { name: 'Single row' })).toHaveAttribute('aria-checked', 'true');
    await page.screenshot({ path: testInfo.outputPath('preference-write-rejected.png') });
  });

  test('applies a staged worktree editor without closing settings', async ({ page }) => {
    await bootSettings(page);
    await page.getByRole('button', { name: 'Worktrees & Git', exact: true }).click();
    await page.getByRole('button', { name: 'Add Entry' }).click();
    await page.getByPlaceholder('e.g. .env').last().fill('.env.local');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expect(page.getByTestId('settings-page')).toBeVisible();

    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    const updates = await page.evaluate(() => (
      window as typeof window & { __paneTestElectronMock: SettingsMock }
    ).__paneTestElectronMock.getConfigUpdates());
    expect(updates.at(-1)?.worktreeFileSync).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '.env.local', enabled: true }),
    ]));
  });

  test('applies a custom terminal link after trying it on sample text', async ({ page }) => {
    await bootSettings(page);
    await page.getByRole('button', { name: 'Links', exact: true }).click();
    await page.getByRole('button', { name: 'Add Link' }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Jira');
    await page.getByRole('textbox', { name: 'Pattern', exact: true }).fill('\\bPROJ-\\d+\\b');
    await page.getByRole('textbox', { name: 'Link', exact: true }).fill('https://example.atlassian.net/browse/$0');
    await page.getByRole('textbox', { name: 'Try it', exact: true }).fill('Fixes PROJ-12');
    await expect(page.getByRole('list', { name: 'Links found' }))
      .toHaveText('PROJ-12 → https://example.atlassian.net/browse/PROJ-12');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();

    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    const updates = await page.evaluate(() => (
      window as typeof window & { __paneTestElectronMock: SettingsMock }
    ).__paneTestElectronMock.getConfigUpdates());
    expect(updates.at(-1)?.customLinks).toEqual([expect.objectContaining({
      enabled: true,
      label: 'Jira',
      pattern: '\\bPROJ-\\d+\\b',
      urlTemplate: 'https://example.atlassian.net/browse/$0',
    })]);
  });

  test('guards category navigation when a staged form is dirty', async ({ page }) => {
    await bootSettings(page);

    await page.getByRole('button', { name: 'Worktrees & Git', exact: true }).click();
    await page.getByRole('button', { name: 'Add Entry' }).click();
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();

    const confirm = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
    await expect(confirm).toBeVisible();
    await expect(confirm.getByRole('button', { name: 'Discard Changes' })).toBeFocused();
    await confirm.getByRole('button', { name: 'Stay' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Worktrees & Git' })).toBeVisible();

    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Stay' }).click();
    await expect(page.getByTestId('settings-page')).toBeVisible();

    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await confirm.getByRole('button', { name: 'Discard Changes' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible();
  });

  test('discards remote subview drafts and rebaselines a completed host setup', async ({ page }) => {
    await bootSettings(page);
    const content = page.getByTestId('settings-content');

    await page.getByRole('button', { name: 'Remote Access', exact: true }).click();
    await content.getByRole('tab', { name: 'Tailscale' }).click();
    await content.getByRole('button', { name: 'Advanced', exact: true }).click();
    await page.getByLabel('Connection Label', { exact: true }).fill('Discard this label');
    await page.getByRole('button', { name: 'Back to Remote Access' }).click();
    await page.getByRole('dialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Discard Changes' }).click();

    await expect(content.getByRole('tab', { name: 'Tailscale' })).toHaveAttribute('aria-selected', 'true');
    await content.getByRole('button', { name: 'Advanced', exact: true }).click();
    await expect(page.getByLabel('Connection Label', { exact: true })).toHaveValue('');
    await page.getByRole('button', { name: 'Back to Remote Access' }).click();

    await content.getByRole('button', { name: 'Set Up Host' }).click();
    await page.getByLabel('This Machine Label').fill('Office host');
    await page.getByRole('button', { name: 'Create Connection Code' }).click();
    await expect(page.getByText('Remote host configured and connection code created.')).toBeVisible();
    await page.getByRole('button', { name: 'Back to Remote Access' }).click();
    await expect(page.getByRole('heading', { name: 'Remote Access' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Discard unsaved changes?' })).toHaveCount(0);
  });

  test('uses the category selector without horizontal overflow at narrow width', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 760 });
    await bootSettings(page);

    await expect(page.getByRole('navigation', { name: 'Settings categories' })).toBeHidden();
    const categorySelect = page.getByRole('combobox', { name: 'Settings category' });
    await categorySelect.click();
    await page.getByRole('option', { name: 'Terminal' }).click();
    await expect(page.getByRole('heading', { name: 'Terminal', exact: true })).toBeVisible();

    const overflows = await page.getByTestId('settings-page').evaluate(
      (dialog) => dialog.scrollWidth > dialog.clientWidth + 1,
    );
    expect(overflows).toBe(false);
    await page.screenshot({ path: 'test-results/settings-narrow.png' });
  });

  test('fills the window instead of opening a dialog', async ({ page }) => {
    for (const viewport of [{ width: 1280, height: 720 }, { width: 640, height: 760 }]) {
      await page.setViewportSize(viewport);
      await bootSettings(page);

      const box = await page.getByTestId('settings-page').boundingBox();
      expect(box).toMatchObject({ x: 0, y: 0, width: viewport.width, height: viewport.height });
      await expect(page.getByRole('dialog', { name: 'Pane Settings' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Back', exact: true }).click();
    }
  });

  test('shows Windows shell controls only when the platform supports them', async ({ page }) => {
    await bootSettings(page, {
      platform: 'win32',
      availableShells: [{ id: 'pwsh', name: 'PowerShell 7', path: 'C:\\Program Files\\PowerShell\\pwsh.exe' }],
    });

    await page.getByRole('button', { name: 'Terminal', exact: true }).click();
    await expect(page.getByText('Windows shell')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Default Windows terminal shell' })).toBeVisible();
  });

  test('hides Windows shell controls on macOS and presents unsupported notifications', async ({ page }) => {
    await bootSettings(page, { platform: 'darwin', notificationsSupported: false });

    await page.getByRole('button', { name: 'Terminal', exact: true }).click();
    await expect(page.getByText('Windows shell')).toHaveCount(0);
    await page.getByRole('button', { name: 'Notifications', exact: true }).click();
    await expect(page.getByText('Unsupported', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Enable', exact: true })).toHaveCount(0);
  });

  test('renders a dark theme without changing the settings layout', async ({ page }) => {
    await bootSettings(page, { initialConfig: { theme: 'light-rounded', appearanceMode: 'fixed' } });
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await page.getByRole('combobox', { name: 'Theme' }).click();
    // Options carry their picker description in the accessible name; match the label prefix (not the OLED variant).
    await page.getByRole('option', { name: /^Night Owl(?! \(OLED\))/ }).click();
    await expect(page.locator('html')).toHaveClass(/night-owl/);
    await expect(page.getByTestId('settings-page')).toBeVisible();
    await page.screenshot({ path: 'test-results/settings-dark.png' });
  });

  test.describe('turning on Sessions: Branches and Workers', () => {
    const machineConnections = (session: JsonObject) => ({
      machines: [{ id: 'local', label: 'This computer', kind: 'local' as const, status: 'online' as const, offlineSince: null }],
      reads: { local: { 'orchestration-sessions:list': { success: true, data: { sessions: [{ id: 'checkout', name: 'Checkout', ...session }] } } } },
    });
    const turnOn = async (page: Page, options: Parameters<typeof installElectronApiMock>[1]) => {
      await bootSettings(page, options);
      await page.getByRole('button', { name: 'Advanced', exact: true }).click();
      await page.getByRole('switch', { name: 'Sessions: Branches and Workers' }).click();
    };
    const existing = (page: Page) => page.getByRole('switch', { name: 'Use Branches and Workers in the Sessions I already have too' });
    const question = (page: Page) => page.getByRole('dialog', { name: 'Move the Sessions you already have too?' });

    test('asks about the Sessions you have, and moving them turns on the second setting', async ({ page }) => {
      await turnOn(page, { machineConnections: machineConnections({}) });
      await question(page).getByRole('button', { name: 'Move them too' }).click();
      await expect(question(page)).toHaveCount(0);
      await expect(existing(page)).toBeChecked();
    });

    test('keeping it to new Sessions, or closing the question, leaves the second setting off', async ({ page }) => {
      await turnOn(page, { machineConnections: machineConnections({}) });
      await question(page).getByRole('button', { name: 'Only new Sessions' }).click();
      await expect(question(page)).toHaveCount(0);
      await expect(existing(page)).not.toBeChecked();

      const first = page.getByRole('switch', { name: 'Sessions: Branches and Workers' });
      await first.click();
      await expect(existing(page)).toHaveCount(0);
      await first.click();
      await expect(question(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(question(page)).toHaveCount(0);
      await expect(first).toBeChecked();
      await expect(existing(page)).not.toBeChecked();
    });

    test('does not ask when the second setting is on, or no Session would move', async ({ page }) => {
      const reads = () => page.evaluate(() => {
        // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
        const bridge = (window as typeof window & { __paneTestElectronMock: { getMachineReads: () => Array<{ channel: string }> } }).__paneTestElectronMock;
        return bridge.getMachineReads().filter(read => read.channel === 'orchestration-sessions:list').length;
      });
      await turnOn(page, { machineConnections: machineConnections({}), initialConfig: { sessionWorkersInExistingEnabled: true } });
      await expect(existing(page)).toBeChecked();
      await expect(question(page)).toHaveCount(0);

      await turnOn(page, { machineConnections: machineConnections({ events: true }), initialConfig: { sessionWorkersInExistingEnabled: false } });
      await expect(existing(page)).not.toBeChecked();
      await expect.poll(reads).toBeGreaterThan(0);
      await expect(question(page)).toHaveCount(0);
    });
  });

  test('exports the kept sections, previews an import, cancels, then applies it', async ({ page }) => {
    await bootSettings(page, { platform: 'darwin' });
    const mock = () => page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const bridge = (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock;
      return {
        exports: bridge.getInvokeCalls('setup:export').map((call) => call.args[0]),
        previews: bridge.getInvokeCalls('setup:preview').length,
        configUpdates: bridge.getConfigUpdates(),
        preferenceWrites: bridge.getPreferenceWrites(),
        projectUpdates: bridge.getProjectUpdates(),
      };
    });
    await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Import & Export', exact: true }).click();
    const content = page.getByTestId('settings-content');

    await expect(content.getByText('Claude Code · Codex')).toBeVisible();
    await expect(content.getByText('· 1 left out')).toBeVisible();
    const shortcuts = content.getByRole('checkbox', { name: 'Terminal shortcuts' });
    await expect(shortcuts).toHaveAttribute('aria-checked', 'true');
    await shortcuts.click();
    await expect(shortcuts).toHaveAttribute('aria-checked', 'false');
    await content.getByRole('button', { name: 'Export…' }).click();
    await expect(content.getByText(/Saved pane-setup-2026-10-26\.json\. Left out deploy-prod because it looks like it contains a token\./)).toBeVisible();
    await expect(content.getByRole('button', { name: 'Show in Finder' })).toBeVisible();
    expect((await mock()).exports).toEqual([
      ['agentPresets', 'customCommands', 'runScripts', 'skills', 'customLinks', 'worktreeFileSync', 'appearance', 'preferences'],
    ]);

    await content.getByRole('button', { name: 'Import…' }).click();
    await expect(content.getByRole('heading', { name: 'Import pane-setup-2026-10-26.json' })).toBeVisible();
    await expect(content.getByText('From Pane 2.4.202 on macOS. Nothing is removed, and nothing changes until you import.')).toBeVisible();
    await expect(content.getByRole('checkbox', { name: 'Terminal shortcuts' })).toBeDisabled();
    await expect(content.getByText('1 of 2 repositories here')).toBeVisible();
    await content.getByRole('button', { name: 'Show Custom commands changes' }).click();
    await expect(content.getByText('claude "/review --strict"')).toBeVisible();
    await expect(content.getByText('was claude "/review"')).toBeVisible();
    await content.getByRole('button', { name: 'Cancel' }).click();
    await expect(content.getByRole('heading', { name: 'Export your Pane setup' })).toBeVisible();
    expect(await mock()).toMatchObject({ previews: 0, configUpdates: [], projectUpdates: [] });

    // Mounted Run buttons re-resolve their command on this event.
    await page.evaluate(() => {
      let updates = 0;
      window.addEventListener('project-settings-updated', () => { document.body.dataset.projectSettingsUpdates = String(++updates); });
    });
    await content.getByRole('button', { name: 'Import…' }).click();
    await content.getByRole('checkbox', { name: 'Preferences' }).click();
    await content.getByRole('button', { name: 'Import 2 sections' }).click();
    await expect(content.getByText("Imported 2 sections. Skipped marketing-site, which isn't in Pane on this computer.")).toBeVisible();
    await expect(content.getByRole('heading', { name: 'Export your Pane setup' })).toBeVisible();
    const applied = await mock();
    expect(applied.previews).toBe(1);
    expect(applied.configUpdates).toEqual([{
      customCommands: [
        { name: 'lint-fix', command: 'pnpm lint --fix' },
        { name: 'review', command: 'claude "/review --strict"' },
      ],
    }]);
    expect(applied.preferenceWrites.filter((write) => write.key === 'sidebar_pane_row_layout')).toEqual([]);
    expect(applied.projectUpdates).toEqual([{ projectId: '1', updates: { run_script: 'pnpm dev' } }]);
    await expect(page.locator('body')).toHaveAttribute('data-project-settings-updates', '1');
  });

  test('connected to a host, Import & Export says to switch to This computer and offers neither', async ({ page }) => {
    await bootSettings(page);
    await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Import & Export', exact: true }).click();
    const content = page.getByTestId('settings-content');
    await expect(content.getByRole('button', { name: 'Export…' })).toBeEnabled();

    await page.evaluate(() => {
      // SAFETY: installElectronApiMock installs this control before the app loads.
      (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.setConnectionState({
        mode: 'remote', status: 'connected', activeProfileId: 'build-box', activeProfileLabel: 'build-box',
      });
    });

    await expect(content.getByText("You're connected to build-box. Choose This computer in the sidebar's host switcher to export or import this computer's setup.")).toBeVisible();
    await expect(content.getByRole('button', { name: 'Export…' })).toBeDisabled();
    await expect(content.getByRole('button', { name: 'Import…' })).toBeDisabled();
  });

  test('says why a file was refused and changes nothing', async ({ page }) => {
    await bootSettings(page, {
      setupImportError: "Couldn't import notes.json: it isn't a Pane setup file. Nothing changed. Next: Choose a file exported from Settings › Import & Export.",
    });
    await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Import & Export', exact: true }).click();
    const content = page.getByTestId('settings-content');
    await content.getByRole('button', { name: 'Import…' }).click();
    await expect(content.getByRole('alert')).toHaveText("Couldn't import notes.json: it isn't a Pane setup file. Nothing changed. Choose a file exported from Settings › Import & Export.");
    await expect(content.getByRole('heading', { name: 'Export your Pane setup' })).toBeVisible();
  });

  test('returns to the workspace with Back', async ({ page }) => {
    await bootSettings(page);
    await expect(page.getByTestId('sidebar')).toBeHidden();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.getByTestId('settings-page')).toHaveCount(0);
    await expect(page.getByTestId('sidebar')).toBeVisible();
  });

  test('refuses a pasted paragraph as a Deepgram key, then saves a real one and shows what Deepgram said', async ({ page }) => {
    await bootSettings(page);
    await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Integrations', exact: true }).click();
    const key = page.getByRole('textbox', { name: 'Deepgram API key' });
    const apply = page.getByRole('button', { name: 'Apply Voice Settings' });
    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    const mock = () => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.getConfigUpdates().length);
    const updatesBefore = await mock();

    await key.fill('Here is the key Deepgram gave me:\n“dg_0123456789”');
    await apply.click();
    await expect(page.getByText("That isn't a Deepgram key: it has spaces or line breaks. Copy only the key from Deepgram and paste it again.")).toBeVisible();
    await expect(key).toHaveAttribute('aria-invalid', 'true');
    expect(await mock()).toBe(updatesBefore);

    await key.fill('dg-revoked-0123456789abcdef');
    await expect(key).toHaveAttribute('aria-invalid', 'false');
    await apply.click();
    await expect(page.getByText('Saved, but Deepgram rejected this key (HTTP 401).', { exact: false })).toBeVisible();
    expect(await mock()).toBe(updatesBefore + 1);

    await key.fill('dg-good-0123456789abcdef');
    await apply.click();
    await expect(page.getByText('Deepgram accepted this key.')).toBeVisible();
  });

  test.describe('Remote Access', () => {
    const route = (kind: ComputerRoute['kind'], address: string, extra: Partial<ComputerRoute> = {}): ComputerRoute => ({
      id: `${kind}:${address}`, kind, source: 'found', baseUrl: address, token: 'synthetic', ...extra,
    });
    const buildBox: RemoteComputer = {
      id: 'build-box', label: 'Build Box', os: 'Windows', linkedBy: "Sam's iPhone",
      routes: [
        route('lan', 'https://192.168.1.20:8443'),
        route('tailscale', 'https://build-box.tail1234.ts.net:8443', { tailnetMachine: 'build-box', tailnetDomain: 'tail1234.ts.net' }),
        route('relay', 'https://bb.runpane.net', { source: 'link', relay: { computerId: 'bb', fingerprint: 'f' } }),
      ],
    };
    const travelLaptop: RemoteComputer = {
      id: 'travel-laptop', label: 'Travel Laptop', os: 'Linux',
      routes: [route('tailscale', 'https://travel-laptop.tail1234.ts.net:8443', { tailnetMachine: 'travel-laptop', tailnetDomain: 'tail1234.ts.net' })],
    };

    async function openRemoteAccess(page: Page, options: Parameters<typeof installElectronApiMock>[1] = {}) {
      await bootSettings(page, { computers: [buildBox, travelLaptop], ...options });
      await page.getByRole('button', { name: 'Remote Access', exact: true }).click();
      return page.getByTestId('settings-content');
    }

    test('groups computers, phones and Tailscale in tabs, one row per computer with its routes', async ({ page }) => {
      const content = await openRemoteAccess(page);
      await expect(content.getByRole('tab')).toHaveText(['Computers · 3', 'Phones and glasses · 0', 'Tailscale']);
      await expect(content.getByRole('tab', { name: 'Computers · 3' })).toHaveAttribute('aria-selected', 'true');
      await expect(content.getByTestId('machine-Build Box').getByRole('list', { name: 'Routes' }).getByRole('listitem'))
        .toHaveText(['Same network', 'Tailscale', 'Pane relay']);

      await content.getByTestId('machine-Build Box').getByRole('button', { name: 'Switch to Build Box' }).click();
      await expect(content.getByTestId('machine-Build Box').getByLabel('Same network, in use')).toBeVisible();

      await content.getByRole('tab', { name: /^Phones and glasses/ }).click();
      await expect(content.getByRole('heading', { name: /^Devices/ })).toBeVisible();
      await content.getByRole('tab', { name: 'Tailscale' }).click();
      await expect(content.getByRole('heading', { name: /^Access/ })).toBeVisible();
    });

    test('an expanded row lists routes in order, reorders them, and adds a route through Add a device', async ({ page }) => {
      const content = await openRemoteAccess(page);
      const row = content.getByTestId('machine-Build Box');
      await row.getByRole('button', { name: 'Build Box routes and details' }).click();
      const routes = row.getByRole('list', { name: 'Build Box routes in order' }).getByRole('listitem');
      await expect(routes).toHaveText([/^Same network/, /^Tailscale/, /^Pane relay/]);
      await expect(row).toContainText("By Sam's iPhone, which paired with both computers");

      await row.getByRole('button', { name: /^Move Same network/ }).press('ArrowDown');
      await expect(routes).toHaveText([/^Tailscale/, /^Same network/, /^Pane relay/]);
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const calls = await page.evaluate(() => (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.getInvokeCalls('computers:reorder-routes'));
      expect(calls.map((call) => call.args)).toEqual([[{
        computerId: 'build-box',
        routeIds: ['tailscale:https://build-box.tail1234.ts.net:8443', 'lan:https://192.168.1.20:8443', 'relay:https://bb.runpane.net'],
      }]]);

      await row.getByRole('button', { name: 'Add route' }).click();
      await expect(page.getByRole('dialog', { name: 'Add a device' }).getByRole('tab', { name: 'Computer' })).toHaveAttribute('aria-selected', 'true');
    });

    test('"This is my computer" says whether a computer\'s chats are kept here, and wins over Tailscale until reset', async ({ page }) => {
      const content = await openRemoteAccess(page);
      const row = content.getByTestId('machine-Build Box');
      await row.getByRole('button', { name: 'Build Box routes and details' }).click();
      const mine = row.getByRole('switch', { name: 'This is my computer' });
      await expect(row.getByTestId('computer-mine')).toContainText('Not on your Tailscale login, so its chats are never kept here.');

      await mine.click();
      await expect(row.getByTestId('computer-mine')).toContainText('you turned it on, so its chats are kept here');
      await expect(row.getByTestId('computer-mine')).toContainText('To let it change the profiles of Sessions here, link it with this computer directly, not through another device.');
      await row.getByRole('button', { name: 'Use Tailscale' }).click();
      await expect(row.getByTestId('computer-mine')).toContainText('Not on your Tailscale login');
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const calls = await page.evaluate(() => (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.getInvokeCalls('computers:set-mine'));
      expect(calls.map((call) => call.args)).toEqual([[{ computerId: 'build-box', mine: true }], [{ computerId: 'build-box', mine: null }]]);
    });

    for (const scheme of ['light', 'dark'] as const) {
      test(`a computer kept only because "This is my computer" is off shows as not linked, and Forget removes it here (${scheme})`, async ({ page }, testInfo) => {
        await page.emulateMedia({ colorScheme: scheme });
        const route = buildBox.routes.find((candidate) => candidate.kind === 'relay');
        if (!route) throw new Error('Build Box has no relay route');
        const off: RemoteComputer = { ...buildBox, mineOverride: false, routes: [{ ...route, token: '' }] };
        const content = await openRemoteAccess(page, { computers: [off, travelLaptop] });
        const row = content.getByTestId('machine-Build Box');
        await expect(row).toContainText('Not linked');
        await expect(row.getByRole('button', { name: 'Link Build Box' })).toBeVisible();
        await expect(row.getByRole('button', { name: 'Switch to Build Box' })).toHaveCount(0);
        await expect(row.getByLabel('Pane relay')).toHaveCount(0);
        await row.getByRole('button', { name: 'Build Box routes and details' }).click();
        await expect(row).toContainText('Not linked. It stays here because you turned This is my computer off');
        await expect(row.getByRole('switch', { name: 'This is my computer' })).not.toBeChecked();
        await page.screenshot({ path: testInfo.outputPath(`computer-off-not-linked-${scheme}.png`) });
        await row.getByRole('button', { name: 'Forget Build Box' }).click();
        await expect(row).toContainText('Pane forgets Build Box on this computer.');
      });
    }

    const currentLink = { id: 'current-link', label: 'Build Box', createdAt: '2026-01-01T00:00:00.000Z', tokenHash: 'hash', kind: 'computer' as const, computerId: 'bb' };
    const earlierMark = { mineOverride: true, mineLink: { clientId: 'earlier-link', computerId: 'bb' } };
    const setMineCalls = async (page: Page) => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const calls = await page.evaluate(() => (window as typeof window & { __paneTestElectronMock: SettingsMock }).__paneTestElectronMock.getInvokeCalls('computers:set-mine'));
      return calls.map((call) => call.args);
    };
    for (const [who, saved, says, scheme] of [
      ['a computer Tailscale says is yours', { mine: 'tailscale' }, 'Signed in to Tailscale as you, so its chats are kept here. Your Tailscale login already lets it change the profiles of Sessions here, until you turn it off.', 'light'],
      ['a computer linked again since you marked it', earlierMark, 'You said this computer is yours, so its chats are kept here. Confirm its current link to let it change the profiles of Sessions here over that link.', 'dark'],
      ['a newly linked computer', {}, "Its chats aren't kept here. If it is yours, confirm it: its chats are then kept here, and it can change the profiles of Sessions here. Signed in to Tailscale as you, it can change them even unconfirmed, until you turn it off.", 'light'],
    ] satisfies Array<[string, Partial<RemoteComputer>, string, 'light' | 'dark']>) {
      test(`an unconfirmed link shows Not confirmed, never off, and one key press confirms it or turns it off: ${who} (T-220)`, async ({ page }, testInfo) => {
        await page.emulateMedia({ colorScheme: scheme });
        for (const mine of [true, false]) {
          const content = await openRemoteAccess(page, { computers: [{ ...buildBox, ...saved }, travelLaptop], hostClients: [currentLink] });
          const row = content.getByTestId('machine-Build Box');
          await row.getByRole('button', { name: 'Build Box routes and details' }).click();
          const sentence = row.getByTestId('computer-mine');
          const toggle = row.getByRole('switch', { name: 'This is my computer' });
          await expect(sentence).toContainText('Not confirmed');
          await expect(sentence).toContainText(says);
          await expect(toggle).toHaveCount(0);
          await page.screenshot({ path: testInfo.outputPath(`computer-not-confirmed-${scheme}.png`) });

          const confirm = row.getByRole('button', { name: 'This is my computer' });
          await confirm.focus();
          if (!mine) {
            await page.keyboard.press('Tab');
            await expect(row.getByRole('button', { name: 'Turn off' })).toBeFocused();
            await page.screenshot({ path: testInfo.outputPath(`computer-turn-off-focused-${scheme}.png`) });
          }
          await page.keyboard.press('Enter');
          if (mine) await expect(toggle).toBeChecked();
          else await expect(toggle).not.toBeChecked();
          await expect(toggle).toBeFocused();
          await expect(sentence).not.toContainText('Not confirmed');
          await expect(sentence).toContainText(mine ? 'It can change the profiles of Sessions here.' : 'You turned This is my computer off');
          await page.screenshot({ path: testInfo.outputPath(`computer-${mine ? 'on' : 'off'}-${scheme}.png`) });
          // Saved in one step, never by way of the other answer.
          expect(await setMineCalls(page)).toEqual([[{ computerId: 'build-box', mine }]]);
        }
      });
    }

    test('an unconfirmed link doesn\'t say the Tailscale login allows it while another computer is turned off (T-220)', async ({ page }) => {
      const content = await openRemoteAccess(page, { computers: [{ ...buildBox, mine: 'tailscale' }, { ...travelLaptop, mineOverride: false }], hostClients: [currentLink] });
      const row = content.getByTestId('machine-Build Box');
      await row.getByRole('button', { name: 'Build Box routes and details' }).click();
      await expect(row.getByTestId('computer-mine')).toContainText('Not confirmed');
      await expect(row.getByTestId('computer-mine')).not.toContainText('Your Tailscale login');
    });

    test('with Tailscale signed out here, "This is my computer" says Pane can\'t tell, not that the computer is someone else\'s', async ({ page }) => {
      const content = await openRemoteAccess(page, { tailnetMachines: { ok: false, reason: 'Tailscale is signed out', fix: 'Open Tailscale and sign in.' } });
      const row = content.getByTestId('machine-Build Box');
      await row.getByRole('button', { name: 'Build Box routes and details' }).click();
      await expect(row.getByTestId('computer-mine')).toContainText("Tailscale is signed out here, so Pane can't tell if this computer is yours");
      await expect(row.getByTestId('computer-mine')).not.toContainText('Not on your Tailscale login');
    });

    test('with Tailscale signed out here, a computer reached only over Tailscale asks for a link', async ({ page }) => {
      const content = await openRemoteAccess(page, { tailnetMachines: { ok: false, reason: 'Tailscale is signed out', fix: 'Open Tailscale and sign in.' } });
      await expect(content.getByTestId('machine-Build Box').getByLabel('Tailscale, not available here')).toBeVisible();
      await expect(content.getByTestId('machine-Build Box').getByRole('button', { name: 'Switch to Build Box' })).toBeVisible();
      const travel = content.getByTestId('machine-Travel Laptop');
      await expect(travel).toContainText('Linux · Only on Tailscale, which is signed out here');
      await travel.getByRole('button', { name: 'Link Travel Laptop' }).click();
      await expect(page.getByRole('dialog', { name: 'Add a device' }).getByRole('tab', { name: 'Computer' })).toHaveAttribute('aria-selected', 'true');
    });

    test('this computer\'s row saves its public URL and shows why one is refused', async ({ page }) => {
      const content = await openRemoteAccess(page);
      const here = content.getByTestId('machine-devbox');
      await here.getByRole('button', { name: 'devbox routes and details' }).click();
      const field = here.getByLabel('Public URL');
      await field.fill('http://pane.example.com');
      await here.getByRole('button', { name: 'Save' }).click();
      await expect(here.getByRole('alert')).toContainText('is not an HTTPS address');

      await field.fill('https://pane.example.com');
      await here.getByRole('button', { name: 'Save' }).click();
      await expect(here.getByRole('button', { name: 'Clear' })).toBeVisible();
      await expect(field).toHaveValue('https://pane.example.com');
      await expect(here).toContainText('Linked computers find it automatically.');
    });

    test('a link to a setting on another tab opens that tab and focuses the setting', async ({ page }) => {
      const content = await openRemoteAccess(page);
      await expect(content.getByRole('tab', { name: /^Computers/ })).toHaveAttribute('aria-selected', 'true');
      const openSetting = (setting: string) => page.evaluate((detail) => {
        window.dispatchEvent(new CustomEvent('pane:open-settings', { detail }));
      }, { category: 'remote-access', setting });

      await openSetting('remote-relay-address');
      await expect(content.getByRole('tab', { name: /^Phones and glasses/ })).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#settings-remote-relay-address')).toBeFocused();

      await openSetting('remote-visibility');
      await expect(content.getByRole('tab', { name: 'Tailscale' })).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#settings-remote-visibility')).toBeFocused();

      await content.getByRole('tab', { name: /^Computers/ }).click();
      await openSetting('remote-add-code');
      await expect(content.getByRole('tab', { name: 'Tailscale' })).toHaveAttribute('aria-selected', 'true');
      await expect(content.getByRole('textbox', { name: 'Connection Code' })).toBeFocused();
    });
  });
});
