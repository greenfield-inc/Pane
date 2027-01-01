import { test, expect, Page } from '@playwright/test';
import type { JsonObject } from '../shared/validation/boundaryDecoder';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import { dropRemoteConnection, openConnectedRemotePwa, reloadRemotePwa, restoreRemoteConnection } from './remotePwaMock';

test.beforeEach(async ({ page }) => {
  await installElectronApiMock(page, {
    initialProjects: [
      {
        id: 1,
        name: 'Mock Repo',
        path: '/tmp/mock-repo',
        system_prompt: null,
        run_script: null,
        build_script: null,
        archive_script: null,
        active: true,
        created_at: new Date(0).toISOString(),
        updated_at: new Date(0).toISOString(),
        open_ide_command: null,
        displayOrder: 0,
        worktree_folder: null,
      },
    ],
  });
});


async function dismissStartupDialogs(page: Page) {
  // Dismiss analytics consent dialog if present (shows before welcome)
  const analyticsDecline = page.locator('button:has-text("No thanks")');
  if (await analyticsDecline.isVisible({ timeout: 3000 }).catch(() => false)) {
    await analyticsDecline.click();
    await page.waitForTimeout(500);
  }

  // Dismiss welcome dialog if present (shows after analytics consent)
  const getStartedButton = page.locator('button:has-text("Get Started")');
  if (await getStartedButton.isVisible({ timeout: 2000 }).catch(() => false)) {
    await getStartedButton.click();
    await page.waitForTimeout(500);
  }
}

async function clickDomNode(locator: ReturnType<Page['locator']>) {
  await locator.evaluate((node: HTMLElement) => {
    node.click();
  });
}

async function setInputValue(locator: ReturnType<Page['locator']>, value: string) {
  await locator.evaluate((node: HTMLElement, nextValue) => {
    if (!(node instanceof HTMLInputElement) && !(node instanceof HTMLTextAreaElement)) {
      throw new Error('Expected an input or textarea element');
    }
    const input = node;
    const prototype = input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');

    input.focus();
    descriptor?.set?.call(input, nextValue);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function openSettings(page: Page) {
  const collapseSidebarButton = page.getByRole('button', { name: 'Collapse sidebar' });
  await expect(collapseSidebarButton).toBeVisible({ timeout: 5000 });
  await collapseSidebarButton.click();
  // Wait for useSidebarDock's closing animation to finish and mount the compact rail before clicking
  // Settings, so the click never lands on the expanded sidebar's button right as it unmounts.
  const compactSidebar = page.getByRole('navigation', { name: 'Compact sidebar' });
  await expect(compactSidebar).toBeVisible({ timeout: 5000 });

  const settingsButton = page.getByRole('button', { name: 'Settings' });
  await expect(settingsButton).toBeVisible({ timeout: 5000 });
  await settingsButton.click();

  // Settings opens as a full page in place of the workspace.
  await expect(page.getByTestId('settings-page')).toBeVisible({ timeout: 5000 });
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
}

async function openRemotePaneSettings(page: Page) {
  const remoteAccessButton = page.getByRole('button', { name: 'Remote Access', exact: true });
  await expect(remoteAccessButton).toBeVisible({ timeout: 5000 });
  await clickDomNode(remoteAccessButton);
}

async function openAdvancedRemoteSetup(page: Page) {
  await clickDomNode(page.getByRole('tab', { name: 'Tailscale' }));
  const advancedRemoteSetupButton = page.getByTestId('settings-content').getByRole('button', { name: 'Advanced', exact: true });
  await expect(advancedRemoteSetupButton).toBeVisible({ timeout: 5000 });
  await clickDomNode(advancedRemoteSetupButton);
}

test.describe('Smoke Tests', () => {
  test('Application should start successfully', async ({ page }) => {
    // Navigate to the app
    await gotoApp(page);

    // Wait for any content to appear
    await page.waitForSelector('body', { timeout: 10000 });

    // Check that the page has loaded
    const title = await page.title();
    expect(title).toBe('Pane');
    await expect(page.getByText('Something went wrong')).toHaveCount(0);

    // Take a screenshot for debugging
    await page.screenshot({ path: 'test-results/smoke-test.png' });
  });

  test('Main UI elements should be visible', async ({ page }) => {
    await gotoApp(page);

    await dismissStartupDialogs(page);

    // Sidebar should be visible
    const sidebar = page.locator('[data-testid="sidebar"]').first();
    await expect(sidebar).toBeVisible({ timeout: 10000 });

    // The expanded sidebar's menu opens from its Home footer button.
    const sidebarMenuButton = page.getByRole('button', { name: 'More', exact: true });
    await expect(sidebarMenuButton).toBeVisible();
  });

  test('Settings menu item is clickable', async ({ page }) => {
    await gotoApp(page);

    await dismissStartupDialogs(page);

    await openSettings(page);

    // Small wait to ensure no errors are thrown
    await page.waitForTimeout(500);
  });

  test('Worktree file sync custom entries remain editable while typing', async ({ page }) => {
    await gotoApp(page);

    await dismissStartupDialogs(page);

    await openSettings(page);

    const worktreeFileSyncButton = page.getByRole('button', { name: 'Worktrees & Git', exact: true });
    await expect(worktreeFileSyncButton).toBeVisible({ timeout: 5000 });
    await clickDomNode(worktreeFileSyncButton);

    await clickDomNode(page.getByRole('button', { name: 'Add Entry' }));

    const customPathInput = page.getByPlaceholder('e.g. .env').last();
    await expect(customPathInput).toBeVisible();
    await customPathInput.pressSequentially('./venv/*');

    await expect(customPathInput).toHaveValue('./venv/*');
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
  });

  test('Repository menu opens Project Settings with editable Worktree Folder', async ({ page }) => {
    await gotoApp(page);

    await dismissStartupDialogs(page);

    const repoActionsButton = page.getByRole('button', { name: 'Project actions for Mock Repo' });
    await expect(repoActionsButton).toBeVisible({ timeout: 5000 });
    await clickDomNode(repoActionsButton);

    await clickDomNode(page.getByRole('menuitem', { name: 'Project Settings' }));

    await expect(page.getByRole('heading', { name: 'Project Settings' })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('Worktree Folder')).toBeVisible();

    const worktreeFolderInput = page.getByPlaceholder('worktrees');
    await setInputValue(worktreeFolderInput, '/tmp/pane-worktrees');
    await clickDomNode(page.getByRole('button', { name: 'Save Changes' }).first());

    const projectUpdates = await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const mock = (window as typeof window & {
        __paneTestElectronMock?: {
          getProjectUpdates: () => Array<{ projectId: string; updates: JsonObject }>;
        };
      }).__paneTestElectronMock;

      return mock?.getProjectUpdates() ?? [];
    });

    expect(projectUpdates).toEqual([{ projectId: '1', updates: { worktree_folder: '/tmp/pane-worktrees' } }]);
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
  });

  test('Remote daemon settings can pair a device and switch modes', async ({ page }) => {
    await gotoApp(page);

    await dismissStartupDialogs(page);

    await openSettings(page);
    await openRemotePaneSettings(page);
    await openAdvancedRemoteSetup(page);

    await setInputValue(page.getByLabel('Connection Label', { exact: true }), 'Office Mac mini');
    await setInputValue(page.getByLabel('Remote Base URL', { exact: true }), 'http://127.0.0.1:42137');
    await clickDomNode(page.getByRole('button', { name: 'Pair a device' }));

    await expect(page.getByText('Latest generated remote token')).toBeVisible();
    await clickDomNode(page.getByRole('button', { name: 'Back to Remote Access' }));
    await clickDomNode(page.getByRole('tab', { name: /^Computers/ }));
    const host = page.getByTestId('machine-Office Mac mini');
    await expect(host.getByLabel('Public URL', { exact: true })).toBeVisible();

    await clickDomNode(host.getByRole('button', { name: 'Switch to Office Mac mini' }));
    await expect(host).toContainText('Agents run here');

    const switchBack = page.getByTestId('machine-devbox').getByRole('button', { name: 'Switch to devbox' });
    await expect(switchBack).toBeEnabled();
    await clickDomNode(switchBack);

    await expect(host).not.toContainText('Agents run here');
    await expect(host.getByRole('button', { name: 'Switch to Office Mac mini' })).toBeEnabled();
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
  });

  test('Remote daemon settings can save an existing connection', async ({ page }) => {
    await gotoApp(page);

    await dismissStartupDialogs(page);

    await openSettings(page);
    await openRemotePaneSettings(page);
    await openAdvancedRemoteSetup(page);

    await setInputValue(page.getByLabel('Connection name'), 'Tunnel from laptop');
    await setInputValue(page.getByLabel('Existing Remote Base URL'), 'http://127.0.0.1:42137');
    await setInputValue(page.getByLabel('Existing Remote Token'), 'shared-host-token');
    await clickDomNode(page.getByRole('button', { name: 'Save connection' }));

    await clickDomNode(page.getByRole('button', { name: 'Back to Remote Access' }));
    await clickDomNode(page.getByRole('tab', { name: /^Computers/ }));
    await expect(page.getByText('Tunnel from laptop').first()).toBeVisible();
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
  });

  test('Remote daemon settings seed IPv6 loopback defaults with brackets', async ({ page }) => {
    await gotoApp(page);

    await dismissStartupDialogs(page);

    await page.evaluate(async () => {
      await window.electronAPI.remoteDaemon.updateHostConfig({
        listenHost: '::1',
        listenPort: 42137,
      });
    });

    await openSettings(page);
    await openRemotePaneSettings(page);
    await openAdvancedRemoteSetup(page);

    await expect(page.getByLabel('Existing Remote Base URL')).toHaveValue('http://[::1]:42137');
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
  });

  test('Permission dialog can approve a daemonized permission request', async ({ page }) => {
    await gotoApp(page);

    await dismissStartupDialogs(page);

    await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const mock = (window as typeof window & {
        __paneTestElectronMock?: { emitPermissionRequest: (request: JsonObject) => void };
      }).__paneTestElectronMock;

      mock?.emitPermissionRequest({
        id: 'permission-1',
        sessionId: 'session-1',
        toolName: 'Bash',
        input: { command: 'pwd' },
        timestamp: Date.now(),
      });
    });

    await expect(page.getByText('Permission Required')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('Execute shell commands')).toBeVisible();
    await expect(page.getByText('Bash')).toBeVisible();

    await page.getByRole('button', { name: 'Allow' }).click();

    await expect(page.getByText('Permission Required')).toHaveCount(0);
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
  });

  test('Remote daemon resync refreshes renderer config', async ({ page }) => {
    await gotoApp(page);

    await dismissStartupDialogs(page);

    const beforeCount = await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const mock = (window as typeof window & {
        __paneTestElectronMock?: {
          emitRemoteDaemonResyncRequested: () => void;
          getConfigReadCount: () => number;
        };
      }).__paneTestElectronMock;

      const count = mock?.getConfigReadCount() ?? 0;
      mock?.emitRemoteDaemonResyncRequested();
      return count;
    });

    await expect.poll(async () => page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const mock = (window as typeof window & {
        __paneTestElectronMock?: { getConfigReadCount: () => number };
      }).__paneTestElectronMock;

      return mock?.getConfigReadCount() ?? 0;
    })).toBeGreaterThan(beforeCount);
  });

  test('Remote daemon resync replaces stale renderer sessions', async ({ page }) => {
    await gotoApp(page);

    await dismissStartupDialogs(page);

    const staleSessionName = 'Remote stale pane';

    await page.evaluate((sessionName) => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const mock = (window as typeof window & {
        __paneTestElectronMock?: {
          emitRemoteDaemonResyncRequested: () => void;
          setSessions: (sessions: JsonObject[]) => void;
        };
      }).__paneTestElectronMock;

      mock?.setSessions([{
        id: 'remote-stale-session',
        name: sessionName,
        worktreePath: '/tmp/remote-stale-session',
        prompt: 'remote stale session',
        status: 'stopped',
        createdAt: new Date().toISOString(),
        lastActivity: new Date().toISOString(),
        output: [],
        jsonMessages: [],
      }]);
      mock?.emitRemoteDaemonResyncRequested();
    }, staleSessionName);

    await expect(page.getByText(staleSessionName)).toBeVisible({ timeout: 5000 });

    await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      const mock = (window as typeof window & {
        __paneTestElectronMock?: {
          emitRemoteDaemonResyncRequested: () => void;
          setSessions: (sessions: JsonObject[]) => void;
        };
      }).__paneTestElectronMock;

      mock?.setSessions([]);
      mock?.emitRemoteDaemonResyncRequested();
    });

    await expect(page.getByText(staleSessionName)).toHaveCount(0);
  });

});

test('remote terminal ignores output that arrives after its panel is replaced', async ({ page }) => {
  test.setTimeout(60_000);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await openConnectedRemotePwa(page);

  let releaseOutput = () => {};
  const outputGate = new Promise<void>(resolve => { releaseOutput = resolve; });
  let reportOutputRequest = () => {};
  const outputRequested = new Promise<void>(resolve => { reportOutputRequest = resolve; });
  const deliveries: Promise<void>[] = [];
  await page.route('**/invoke', async route => {
    const body = route.request().postDataJSON();
    if (body.channel !== 'terminal:getState' || body.args[0] !== 'anim-panel-1') {
      await route.fallback();
      return;
    }
    reportOutputRequest();
    const delivery = outputGate.then(() => route.fulfill({
      json: { ok: true, result: { scrollbackBuffer: 'Output from the replaced terminal\r\n'.repeat(50) } },
    }));
    deliveries.push(delivery);
    await delivery;
  });

  try {
    await page.getByRole('tab', { name: 'shell', exact: true }).click();
    await outputRequested;
    await page.getByRole('tab', { name: 'claude', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'claude', exact: true })).toHaveAttribute('aria-selected', 'true');
  } finally {
    releaseOutput();
  }
  await Promise.all(deliveries);
  // Let xterm's queued rendering run after the stale response is consumed.
  await page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  expect(pageErrors).toEqual([]);
});

test('remote terminal tells the host it shows a tab before it reads that tab\'s snapshot', async ({ page }) => {
  await openConnectedRemotePwa(page);
  // A host sends a device only the output of the terminals it said it shows, so what the tab
  // prints after a snapshot read first would reach nobody.
  const calls: string[] = [];
  await page.route('**/invoke', async route => {
    const body = route.request().postDataJSON();
    if (body.args?.[0] === 'anim-panel-1' && (body.channel === 'terminal:getState' || (body.channel === 'terminal:setVisibility' && body.args[1] === true))) {
      calls.push(body.channel);
    }
    await route.fallback();
  });

  await page.getByRole('tab', { name: 'shell', exact: true }).click();

  await expect.poll(() => calls).toContain('terminal:getState');
  expect(calls[0]).toBe('terminal:setVisibility');
});

test('remote terminal starts a shell that nobody has started since the computer restarted', async ({ page }) => {
  await openConnectedRemotePwa(page);
  // The computer restarted: the shell panel exists but its process doesn't run until a viewer starts it.
  let started = false;
  await page.route('**/invoke', async route => {
    const body = route.request().postDataJSON();
    if (body.args?.[0] !== 'anim-panel-1') {
      await route.fallback();
      return;
    }
    if (body.channel === 'panels:checkInitialized') {
      await route.fulfill({ json: { ok: true, result: started } });
      return;
    }
    if (body.channel === 'panels:initialize') started = true;
    await route.fallback();
  });

  await page.getByRole('tab', { name: 'shell', exact: true }).click();
  await expect.poll(() => started).toBe(true);

  // The computer restarts while the phone shows the shell; the reconnect starts it again.
  started = false;
  await dropRemoteConnection(page);
  await restoreRemoteConnection(page);
  await expect.poll(() => started, { timeout: 10_000 }).toBe(true);

  // Reopening the app on the shell tab mounts the terminal while the connection is still restoring.
  started = false;
  await reloadRemotePwa(page);
  await expect(page.getByRole('tab', { name: 'shell', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => started, { timeout: 10_000 }).toBe(true);
});
