import { expect, test, type Page } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';
import { readSnapshot } from './terminalXterm';

declare global {
  interface Window {
    __terminalInputMessages: string[];
    __holdFontLoads?: Promise<void>;
    __releaseFontLoads?: () => void;
    __releaseFirstSnapshot?: () => void;
  }
}

const project = {
  id: 381, name: 'Terminal input fixture', path: '/tmp/terminal-input-fixture',
  active: true, created_at: new Date(0).toISOString(), updated_at: new Date(0).toISOString(),
};
const session = {
  id: 'terminal-input-session', name: 'Terminal input pane', worktreePath: project.path,
  prompt: '', status: 'stopped', createdAt: new Date(0).toISOString(),
  lastActivity: new Date(0).toISOString(), output: [], jsonMessages: [], isRunning: false,
  permissionMode: 'ignore', projectId: project.id, displayOrder: 0, isFavorite: false,
  toolType: 'none', archived: false,
};
const panels = ['Bottom Terminal', 'Input Terminal'].map((title, index) => ({
  id: `input-terminal-${index}`, sessionId: session.id, type: 'terminal', title,
  state: { isActive: index === 1, hasBeenViewed: true, customState: { isInitialized: true } },
  metadata: {
    createdAt: new Date(index).toISOString(), lastActiveAt: new Date(index).toISOString(),
    position: index, permanent: index === 0,
  },
}));

// Exact messages passed by TerminalPanel to terminal:input. No byte joining:
// ESC in its own message must fail even if concatenating would look correct.
async function inputMessages(page: Page): Promise<string[]> {
  return page.evaluate(() => window.__terminalInputMessages);
}

const cases = [
  {
    key: 'Alt+ArrowUp', vt: '\x1b[1;3A',
    win32: ['\x1b[18;56;0;1;2;1_', '\x1b[38;72;0;1;258;1_', '\x1b[38;72;0;0;258;1_', '\x1b[18;56;0;0;0;1_'],
  },
  {
    key: 'Shift+ArrowLeft', vt: '\x1b[1;2D',
    win32: ['\x1b[16;42;0;1;16;1_', '\x1b[37;75;0;1;272;1_', '\x1b[37;75;0;0;272;1_', '\x1b[16;42;0;0;0;1_'],
  },
  {
    key: 'Shift+ArrowUp', vt: '\x1b[1;2A',
    win32: ['\x1b[16;42;0;1;16;1_', '\x1b[38;72;0;1;272;1_', '\x1b[38;72;0;0;272;1_', '\x1b[16;42;0;0;0;1_'],
  },
  // F6 is Pane's Focus Next Region (D-236), so the function-key check uses F5.
  { key: 'F5', vt: '\x1b[15~', win32: ['\x1b[116;63;0;1;0;1_', '\x1b[116;63;0;0;0;1_'] },
];

for (const fullscreen of [false, true]) {
  for (const win32 of [false, true]) {
    test(`terminal input stays intact: fullscreen=${fullscreen}, win32=${win32}`, async ({ page }) => {
      const modes = (fullscreen ? '\x1b[?1049h' : '') + (win32 ? '\x1b[?9001h' : '');
      await installElectronApiMock(page, {
        initialProjects: [project], initialSessions: [session], initialPanels: panels,
        initialTerminalStates: { [panels[1].id]: { scrollbackBuffer: modes } },
        activeProjectId: project.id,
      });
      await gotoApp(page);
      await page.evaluate((isAlternateScreen) => {
        const calls: string[] = [];
        window.__terminalInputMessages = calls;
        const invoke = window.electronAPI.invoke;
        window.electronAPI.invoke = (channel: string, ...args: unknown[]) => {
          if (channel === 'terminal:getAltScreenState') return Promise.resolve({ isAlternateScreen });
          if (channel === 'terminal:input') calls.push(String(args[1]));
          return invoke(channel, ...args);
        };
      }, fullscreen);
      await page.getByRole('button', { name: 'Expand project Terminal input fixture', exact: true }).click();
      await page.getByRole('button', { name: session.name, exact: true }).click();
      const terminal = page.getByRole('tabpanel');
      const input = terminal.locator('.xterm-helper-textarea').first();
      await expect(input).toBeAttached();
      await expect(terminal.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
      await input.focus();
      if (!win32) {
        for (const [key, expected] of [
          ['Control+a', '\x01'], ['Control+d', '\x04'], ['Control+q', '\x11'],
        ]) {
          await page.evaluate(() => { window.__terminalInputMessages.length = 0; });
          await page.keyboard.press(key);
          expect.soft(await inputMessages(page), key).toEqual([expected]);
        }
      }
      for (const { key, vt, win32: records } of cases) {
        await page.evaluate(() => { window.__terminalInputMessages.length = 0; });
        await page.keyboard.press(key);
        // Pane owns Shift+Up for scrollback outside a fullscreen TUI. Modifier
        // transitions still pass through; the arrow itself must stay consumed.
        const paneOwnsKey = key === 'Shift+ArrowUp' && !fullscreen;
        const expected = paneOwnsKey
          ? (win32 ? [records[0], records[records.length - 1]] : [])
          : (win32 ? records : [vt]);
        expect(await inputMessages(page), key).toEqual(expected);
      }
      // Pane's navigation keys leave the shell and full-screen programs alike.
      await page.evaluate(() => { window.__terminalInputMessages.length = 0; });
      await page.keyboard.press('F6');
      expect(await inputMessages(page), 'F6').toEqual([]);
    });
  }
}

test('keys typed while the terminal is still opening reach the shell', async ({ page }) => {
  await installElectronApiMock(page, {
    initialProjects: [project], initialSessions: [session], initialPanels: panels,
    activeProjectId: project.id,
  });
  // TerminalPanel opens xterm, then awaits font loads before it subscribes to
  // input. Park it there so typing lands in that window.
  await page.addInitScript(() => {
    const load = document.fonts.load.bind(document.fonts);
    document.fonts.load = (...args) => (window.__holdFontLoads ?? Promise.resolve()).then(() => load(...args));
  });
  await gotoApp(page);
  await page.evaluate(() => {
    const calls: string[] = [];
    window.__terminalInputMessages = calls;
    window.__holdFontLoads = new Promise(resolve => { window.__releaseFontLoads = resolve; });
    const invoke = window.electronAPI.invoke;
    window.electronAPI.invoke = (channel: string, ...args: unknown[]) => {
      if (channel === 'terminal:input') calls.push(String(args[1]));
      return invoke(channel, ...args);
    };
  });
  await page.getByRole('button', { name: 'Expand project Terminal input fixture', exact: true }).click();
  await page.getByRole('button', { name: session.name, exact: true }).click();
  const terminal = page.getByRole('tabpanel');
  const input = terminal.locator('.xterm-helper-textarea').first();
  await expect(input).toBeAttached();
  await input.focus();
  await page.keyboard.type('pwd');

  await page.evaluate(() => window.__releaseFontLoads?.());
  await expect(terminal.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
  await expect.poll(() => inputMessages(page)).toEqual(['p', 'w', 'd']);
});

test('macOS Ctrl+Backslash sends SIGQUIT while Cmd+Backslash splits a multi-tab group', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' }));
  const extraPanel = {
    ...panels[1], id: 'input-terminal-2', title: 'Second Input Terminal',
    metadata: { ...panels[1].metadata, position: 2 },
  };
  await installElectronApiMock(page, {
    initialProjects: [project], initialSessions: [session], initialPanels: [...panels, extraPanel],
    activeProjectId: project.id,
  });
  await gotoApp(page);
  await page.evaluate(() => {
    window.__terminalInputMessages = [];
    const invoke = window.electronAPI.invoke;
    window.electronAPI.invoke = (channel: string, ...args: unknown[]) => {
      if (channel === 'terminal:input') window.__terminalInputMessages.push(String(args[1]));
      return invoke(channel, ...args);
    };
  });
  await page.getByRole('button', { name: 'Expand project Terminal input fixture', exact: true }).click();
  await page.getByRole('button', { name: session.name, exact: true }).click();
  const input = page.getByRole('tabpanel').locator('.xterm-helper-textarea').first();
  await expect(input).toBeAttached();
  await expect(page.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
  await input.focus();
  await page.keyboard.press('Control+Backslash');
  expect(await inputMessages(page)).toEqual(['\x1c']);
  await expect(page.getByRole('tabpanel')).toHaveCount(1);
  await page.keyboard.press('Meta+Backslash');
  await expect(page.getByRole('tabpanel')).toHaveCount(2);
});

async function dispatchTerminalPaste(page: Page, text: string): Promise<void> {
  await page.getByRole('tabpanel').locator('.xterm-helper-textarea').first().evaluate((element, pasted) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', pasted);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, text);
}

test('CLI panel in normal buffer preserves bracketed paste when ?2004h is active and falls back to Alt+Enter when ?2004h is off', async ({ page }) => {
  const cliPanels = [
    panels[0],
    {
      ...panels[1],
      state: {
        isActive: true,
        hasBeenViewed: true,
        customState: { isInitialized: true, isCliPanel: true, isCliReady: true },
      },
    },
  ];
  await installElectronApiMock(page, {
    initialProjects: [project],
    initialSessions: [session],
    initialPanels: cliPanels,
    initialTerminalStates: {
      [cliPanels[1].id]: {
        scrollbackBuffer: '\x1b[?1049h\x1b[?2004h\x1b[?1049l> ',
        isAlternateScreen: false,
      },
    },
    activeProjectId: project.id,
  });
  await gotoApp(page);
  await page.evaluate(() => {
    window.__terminalInputMessages = [];
    const invoke = window.electronAPI.invoke;
    window.electronAPI.invoke = (channel: string, ...args: unknown[]) => {
      if (channel === 'terminal:getAltScreenState') return Promise.resolve({ isAlternateScreen: false });
      if (channel === 'terminal:clipboard-paste-image') return Promise.resolve(null);
      if (channel === 'terminal:input') window.__terminalInputMessages.push(String(args[1]));
      return invoke(channel, ...args);
    };
  });
  await page.getByRole('button', { name: 'Expand project Terminal input fixture', exact: true }).click();
  await page.getByRole('button', { name: session.name, exact: true }).click();
  const terminal = page.getByRole('tabpanel');
  const input = terminal.locator('.xterm-helper-textarea').first();
  await expect(input).toBeAttached();
  await expect(terminal.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
  await input.focus();

  await dispatchTerminalPaste(page, 'Exception: boom\r\n\tat Foo.bar(Foo.java:215)\nline 3');
  await expect.poll(() => inputMessages(page)).toEqual([
    '\x1b[200~Exception: boom\r\tat Foo.bar(Foo.java:215)\rline 3\x1b[201~',
  ]);

  await page.evaluate(({ sessionId, panelId }) => {
    window.__terminalInputMessages = [];
    // SAFETY: installElectronApiMock defines __paneTestElectronMock before page load.
    const mock = (window as typeof window & {
      __paneTestElectronMock: { emitPanelTerminalOutput(s: string, p: string, output: string): void };
    }).__paneTestElectronMock;
    mock.emitPanelTerminalOutput(sessionId, panelId, '\x1b[?2004l');
  }, { sessionId: session.id, panelId: cliPanels[1].id });

  await dispatchTerminalPaste(page, 'Exception: boom\r\n\tat Foo.bar(Foo.java:215)');
  await expect.poll(() => inputMessages(page)).toEqual([
    'Exception: boom\x1b\r    at Foo.bar(Foo.java:215)',
  ]);
});

test('CLI panel alternate-screen refresh restores ?1049h and ?2004h so splash repaints stay off normal buffer and pastes stay bracketed', async ({ page }) => {
  const cliPanels = [
    panels[0],
    {
      ...panels[1],
      state: {
        isActive: true,
        hasBeenViewed: true,
        customState: { isInitialized: false, isCliPanel: true, isCliReady: true },
      },
    },
  ];
  await installElectronApiMock(page, {
    initialProjects: [project],
    initialSessions: [session],
    initialPanels: cliPanels,
    activeProjectId: project.id,
  });
  await gotoApp(page);
  await page.evaluate(({ sessionId, panelId }) => {
    window.__terminalInputMessages = [];
    const invoke = window.electronAPI.invoke;
    // SAFETY: installElectronApiMock defines __paneTestElectronMock before page load.
    const mock = (window as typeof window & {
      __paneTestElectronMock: { emitPanelTerminalOutput(s: string, p: string, output: string): void };
    }).__paneTestElectronMock;
    window.electronAPI.invoke = async (channel: string, ...args: unknown[]) => {
      if (channel === 'panels:checkInitialized' && args[0] === panelId) return false;
      if (channel === 'terminal:getState' && args[0] === panelId) {
        if (!window.__releaseFirstSnapshot) await new Promise<void>(resolve => { window.__releaseFirstSnapshot = resolve; });
        return {
          isAlternateScreen: true,
          serializedBuffer: '\x1b[?1049h\x1b[Hsplash\x1b[?2004h',
        };
      }
      if (channel === 'terminal:resize' && args[0] === panelId && args[3] instanceof Object && 'force' in args[3] && args[3].force === true) {
        mock.emitPanelTerminalOutput(sessionId, panelId, 'SPLASH_LINE_1\r\nSPLASH_LINE_2\r\n');
      }
      if (channel === 'terminal:getAltScreenState') return Promise.resolve({ isAlternateScreen: false });
      if (channel === 'terminal:clipboard-paste-image') return Promise.resolve(null);
      if (channel === 'terminal:input') window.__terminalInputMessages.push(String(args[1]));
      return invoke(channel, ...args);
    };
  }, { sessionId: session.id, panelId: cliPanels[1].id });
  await page.getByRole('button', { name: 'Expand project Terminal input fixture', exact: true }).click();
  await page.getByRole('button', { name: session.name, exact: true }).click();
  const terminal = page.getByRole('tabpanel');
  const input = terminal.locator('.xterm-helper-textarea').first();
  await expect(input).toBeAttached();
  await expect.poll(() => page.evaluate(() => Boolean(window.__releaseFirstSnapshot))).toBe(true);
  await input.focus();
  await dispatchTerminalPaste(page, 'while\nloading');
  await page.keyboard.press('Enter');
  expect(await inputMessages(page)).toEqual([]);
  await page.evaluate(() => { window.__releaseFirstSnapshot?.(); });
  await expect.poll(() => inputMessages(page)).toEqual(['\x1b[200~while\rloading\x1b[201~', '\r']);
  await page.evaluate(() => { window.__terminalInputMessages = []; });
  await expect(terminal.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
  await input.focus();

  await expect.poll(() => readSnapshot(terminal).then(snapshot => snapshot.lines.join('\n'))).toContain('SPLASH_LINE_1');

  await page.evaluate(({ sessionId, panelId }) => {
    // SAFETY: installElectronApiMock defines __paneTestElectronMock before page load.
    const mock = (window as typeof window & {
      __paneTestElectronMock: { emitPanelTerminalOutput(s: string, p: string, output: string): void };
    }).__paneTestElectronMock;
    mock.emitPanelTerminalOutput(sessionId, panelId, '\x1b[?1049l> ');
  }, { sessionId: session.id, panelId: cliPanels[1].id });

  await expect.poll(() => readSnapshot(terminal).then(snapshot => snapshot.lines.join('\n'))).toContain('>');
  expect((await readSnapshot(terminal)).lines.join('\n')).not.toContain('SPLASH_LINE_1');

  await dispatchTerminalPaste(page, 'first\nsecond');
  await expect.poll(() => inputMessages(page)).toEqual(['\x1b[200~first\rsecond\x1b[201~']);

  await page.evaluate(() => { window.__terminalInputMessages = []; });
  await dispatchTerminalPaste(page, 'single-line');
  await expect.poll(() => inputMessages(page)).toEqual(['\x1b[200~single-line\x1b[201~']);
});

test('remote-mode normal-buffer CLI panel tracks ?2004h toggles without ?1049h', async ({ page }) => {
  const cliPanels = [
    panels[0],
    {
      ...panels[1],
      state: {
        isActive: true,
        hasBeenViewed: true,
        customState: { isInitialized: true, isCliPanel: true, isCliReady: true },
      },
    },
  ];
  await installElectronApiMock(page, {
    initialConfig: {
      remoteDaemon: {
        host: { config: { enabled: false, listenHost: '127.0.0.1', listenPort: 42137, pairingRequired: true, allowInsecureHttpOnLoopback: true }, clients: [] },
        client: { profiles: [], activeProfileId: null, mode: 'remote' },
      },
    },
    initialProjects: [project],
    initialSessions: [session],
    initialPanels: cliPanels,
    initialTerminalStates: {
      [cliPanels[1].id]: {
        scrollbackBuffer: '$ custom-cli\r\n> ',
        isAlternateScreen: false,
      },
    },
    activeProjectId: project.id,
  });
  await gotoApp(page);
  await page.evaluate(() => {
    window.__terminalInputMessages = [];
    const invoke = window.electronAPI.invoke;
    window.electronAPI.invoke = (channel: string, ...args: unknown[]) => {
      if (channel === 'terminal:getAltScreenState') return Promise.resolve({ isAlternateScreen: false });
      if (channel === 'terminal:input') window.__terminalInputMessages.push(String(args[1]));
      return invoke(channel, ...args);
    };
  });
  await page.getByRole('button', { name: 'Expand project Terminal input fixture', exact: true }).click();
  await page.getByRole('button', { name: session.name, exact: true }).click();
  const terminal = page.getByRole('tabpanel');
  const input = terminal.locator('.xterm-helper-textarea').first();
  await expect(input).toBeAttached();
  await expect(terminal.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
  await input.focus();

  await dispatchTerminalPaste(page, 'line 1\n\tline 2');
  await expect.poll(() => inputMessages(page)).toEqual(['line 1\x1b\r    line 2']);

  await page.evaluate(({ sessionId, panelId }) => {
    window.__terminalInputMessages = [];
    // SAFETY: installElectronApiMock defines __paneTestElectronMock before page load.
    const mock = (window as typeof window & {
      __paneTestElectronMock: { emitPanelTerminalOutput(s: string, p: string, output: string): void };
    }).__paneTestElectronMock;
    mock.emitPanelTerminalOutput(sessionId, panelId, '\x1b[?2004h');
  }, { sessionId: session.id, panelId: cliPanels[1].id });

  await dispatchTerminalPaste(page, 'line 1\n\tline 2');
  await expect.poll(() => inputMessages(page)).toEqual(['\x1b[200~line 1\r\tline 2\x1b[201~']);

  await page.evaluate(({ sessionId, panelId }) => {
    window.__terminalInputMessages = [];
    // SAFETY: installElectronApiMock defines __paneTestElectronMock before page load.
    const mock = (window as typeof window & {
      __paneTestElectronMock: { emitPanelTerminalOutput(s: string, p: string, output: string): void };
    }).__paneTestElectronMock;
    mock.emitPanelTerminalOutput(sessionId, panelId, '\x1b[?2004l');
  }, { sessionId: session.id, panelId: cliPanels[1].id });

  await dispatchTerminalPaste(page, 'line 1\n\tline 2');
  await expect.poll(() => inputMessages(page)).toEqual(['line 1\x1b\r    line 2']);
});

test('a terminal in a Pane that has no folder yet still starts its shell', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await installElectronApiMock(page, {
    initialProjects: [project], initialSessions: [{ ...session, worktreePath: '' }], initialPanels: panels,
    activeProjectId: project.id,
  });
  await gotoApp(page);
  await page.getByRole('button', { name: 'Expand project Terminal input fixture', exact: true }).click();
  await page.getByRole('button', { name: session.name, exact: true }).click();

  // SAFETY: installElectronApiMock defines this test-only object before the app loads.
  await expect.poll(() => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: { getInvokeCalls(channel: string): Array<{ args: unknown[] }> } })
    .__paneTestElectronMock.getInvokeCalls('panels:initialize').map(call => call.args[0]))).toContain(panels[1].id);
  await expect(page.getByRole('tabpanel').getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});
