import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import { agentInputInFlight, ALLOWED_CDP_METHODS, PageDriver, type BrowserPageContents } from './pageDriver';

/** A page whose debugger records every method sent to it and opens a confirm() on a click. */
function recordingPage() {
  const log: string[] = [];
  const sent: string[] = [];
  const debug = Object.assign(new EventEmitter(), {
    attached: false,
    attach() { this.attached = true; },
    isAttached() { return this.attached; },
    detach() { this.attached = false; },
    sendCommand: async (method: string, params?: { type?: string; enabled?: boolean }) => {
      sent.push(method);
      if (method === 'Emulation.setFocusEmulationEnabled') log.push(`emulation focus ${params?.enabled}`);
      if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') {
        debug.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Delete it?' });
        return new Promise(() => undefined);
      }
      if (method === 'Page.handleJavaScriptDialog') debug.emit('message', {}, 'Page.javascriptDialogClosed', {});
      if (method === 'Page.getLayoutMetrics') return { cssContentSize: { width: 800, height: 2000 }, cssLayoutViewport: { clientWidth: 800, clientHeight: 600 } };
      if (method === 'Page.captureScreenshot') return { data: Buffer.from('png').toString('base64') };
      if (method === 'Runtime.evaluate') return { result: { value: 'Sign up' } };
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelector') return { nodeId: 3 };
      return {};
    },
  });
  let reloads = 0;
  const page: BrowserPageContents = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    getURL: () => 'http://localhost/',
    getTitle: () => 'Sign up',
    isLoading: () => false,
    isDevToolsOpened: () => false,
    devToolsWebContents: null,
    insertText: async (text: string) => { await new Promise(resolve => setTimeout(resolve, 20)); log.push(`insert ${text}`); },
    sendInputEvent: (event: { type: string; keyCode: string }) => { log.push(`key ${event.type} ${event.keyCode} agent=${agentInputInFlight(1)}`); },
    capturePage: async () => ({ toPNG: () => Buffer.from('png'), getSize: () => ({ width: 800, height: 600 }) }),
    loadURL: async () => undefined,
    reload: () => { reloads += 1; page.emit('did-stop-loading'); },
    navigationHistory: { canGoBack: () => true, goBack: () => page.emit('did-stop-loading'), canGoForward: () => false, goForward: () => undefined },
    executeJavaScriptInIsolatedWorld: async (_world: number, [{ code }]: { code: string }[]) => {
      const method = /\)\.(\w+)\([^()]*\)$/.exec(code)?.[1];
      if (method === 'focus') log.push(`focus ${/focus\("(\w+)"/.exec(code)?.[1]}`);
      if (method === 'snapshot') return { snapshot: '- button "Delete" [ref=e1]', truncated: false, url: 'http://localhost/', title: 'Sign up' };
      if (method === 'point') return { x: 10, y: 20 };
      if (method === 'select') return ['ca'];
      if (method === 'check') return { met: true };
      return true;
    },
    debugger: debug,
  });
  return { page, sent, log, reloads: () => reloads };
}

describe('page driver', () => {
  it('drives every verb with only its own debugger methods, and reloads through Electron', async () => {
    const { page, sent, reloads } = recordingPage();
    const driver = new PageDriver(page);
    await driver.snapshot();
    await driver.type('e1', 'ada@example.com', true, true);
    await driver.press('Meta+A', undefined);
    await driver.select('e1', ['Canada']);
    await driver.scroll(undefined, 0, 400);
    await driver.navigate({ history: 'back' });
    await driver.navigate({ history: 'reload' });
    await driver.wait({ text: 'Saved' }, 1_000);
    await driver.evaluate('document.title', undefined);
    await driver.upload('e1', ['/tmp/report.pdf']);
    await driver.screenshot(true);
    const clicked = await driver.click({ ref: 'e1' }, 'left', false);
    expect(clicked.dialog).toEqual({ type: 'confirm', message: 'Delete it?' });
    await driver.answerDialog(true, undefined);
    // Streaming to another screen: its size, its frames, and its person's input.
    await driver.setPageSize({ width: 390, height: 844, mobile: true });
    await driver.startScreencast({ maxWidth: 1170, maxHeight: 2532, quality: 70 }, () => undefined);
    await driver.still(70).catch(() => undefined);
    await driver.personInput([
      { kind: 'mouse', action: 'down', x: 1, y: 2, button: 'left', clicks: 1, modifiers: 0 },
      { kind: 'mouse', action: 'up', x: 1, y: 2, button: 'left', clicks: 1, modifiers: 0 },
      { kind: 'touch', action: 'start', x: 1, y: 2 },
      { kind: 'wheel', x: 1, y: 2, dx: 0, dy: 10 },
      { kind: 'key', key: 'c', modifiers: 4 },
    ]);
    await driver.stopScreencast();
    await driver.setPageSize(undefined);

    expect(sent.length).toBeGreaterThan(10);
    expect(sent.filter(method => !ALLOWED_CDP_METHODS.has(method))).toEqual([]);
    expect(sent.some(method => /^(Target|Browser|Storage|Network)\./.test(method) || method === 'Page.reload')).toBe(false);
    expect(reloads()).toBe(1);
  });

  it('holds a dialog: every other action fails until it is answered', async () => {
    const { page } = recordingPage();
    const driver = new PageDriver(page);
    await driver.snapshot();
    await driver.click({ ref: 'e1' }, 'left', false);
    await expect(driver.snapshot()).rejects.toMatchObject({ code: 'ERR_BROWSER_DIALOG_PENDING' });
    await expect(driver.type('e1', 'x', false, false)).rejects.toMatchObject({ code: 'ERR_BROWSER_DIALOG_PENDING' });
    await driver.answerDialog(false, undefined);
    await expect(driver.snapshot()).resolves.toMatchObject({ title: 'Sign up' });
  });

  it('revokes refs when the person takes over, until the next snapshot', async () => {
    const { page } = recordingPage();
    const driver = new PageDriver(page);
    await driver.snapshot();
    driver.revokeRefs();
    await expect(driver.type('e1', 'x', false, false)).rejects.toMatchObject({ code: 'ERR_BROWSER_STALE_REF' });
    await driver.snapshot();
    await expect(driver.type('e1', 'x', false, false)).resolves.toEqual({});
  });

  it('runs actions on one page one at a time, so two agents\' typing never interleaves', async () => {
    const { page, log } = recordingPage();
    const driver = new PageDriver(page);
    await driver.snapshot();
    await Promise.all([driver.type('e1', 'first', false, false), driver.type('e2', 'second', false, false)]);
    expect(log.filter(line => line.startsWith('focus') || line.startsWith('insert'))).toEqual(['focus e1', 'insert first', 'focus e2', 'insert second']);
  });

  it('marks an agent\'s keys as the agent\'s while they reach the page, so Pane never runs them as shortcuts', async () => {
    const { page, log } = recordingPage();
    const driver = new PageDriver(page);
    await driver.snapshot();
    expect(agentInputInFlight(1)).toBe(false);
    await driver.press('Meta+W', undefined);
    await driver.press('Escape', undefined);
    expect(log.filter(line => line.startsWith('key keyDown'))).toEqual(['key keyDown W agent=true', 'key keyDown Escape agent=true']);
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(agentInputInFlight(1)).toBe(false);
  });

  it('keeps the page focused across an agent\'s turns, and gives focus back after a minute without calls', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      const { page, log } = recordingPage();
      const driver = new PageDriver(page);
      await driver.snapshot();
      await driver.type('e1', 'ada', false, false);
      // An agent's turn between typing and clicking a suggestion: the typeahead menu stays open.
      await vi.advanceTimersByTimeAsync(30_000);
      await driver.click({ ref: 'e2' }, 'left', false);
      expect(log).not.toContain('emulation focus false');
      await vi.advanceTimersByTimeAsync(61_000);
      expect(log.filter(line => line.startsWith('emulation focus')).at(-1)).toBe('emulation focus false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a page that closed alone when its focus time runs out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      const { page, log } = recordingPage();
      const driver = new PageDriver(page);
      await driver.snapshot();
      await driver.type('e1', 'ada', false, false);
      page.emit('destroyed');
      // From then on, Electron throws on any call into the page's debugger.
      Object.assign(page, { isDestroyed: () => true });
      Object.assign(page.debugger, { isAttached: () => { throw new Error('Object has been destroyed'); } });
      await vi.advanceTimersByTimeAsync(61_000);
      expect(log).not.toContain('emulation focus false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('guards every filled secret value on the page until navigation, not just the most recent fill', async () => {
    const { page } = recordingPage();
    page.debugger.sendCommand = async (method: string, params?: { functionDeclaration?: string }) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'f1', loaderId: 'l1' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 2 };
      if (method === 'Runtime.evaluate') return { result: { objectId: 'w1' } };
      if (method === 'Runtime.callFunctionOn') {
        const fn = String(params?.functionDeclaration ?? '');
        if (fn.includes('this.check(')) return { result: { value: { origin: 'https://login.example' } } };
        return { result: { value: {} } };
      }
      return {};
    };
    const driver = new PageDriver(page);
    await driver.snapshot();

    await driver.fill('e1', {
      agent: 'Claude',
      key: 'app/USER_TOKEN',
      sites: ['https://login.example'],
      read: async () => ({ value: 'first-secret-alpha', sites: ['https://login.example'] }),
      record: async () => undefined,
    });
    await driver.fill('e2', {
      agent: 'Claude',
      key: 'app/PASS_TOKEN',
      sites: ['https://login.example'],
      read: async () => ({ value: 'second-secret-beta', sites: ['https://login.example'] }),
      record: async () => undefined,
    });

    const firstLeak = { url: 'https://login.example/?u=first-secret-alpha', preventDefault: vi.fn() };
    const secondLeak = { url: 'https://login.example/?p=second-secret-beta', preventDefault: vi.fn() };
    page.emit('will-navigate', firstLeak);
    page.emit('will-navigate', secondLeak);
    expect(firstLeak.preventDefault).toHaveBeenCalledTimes(1);
    expect(secondLeak.preventDefault).toHaveBeenCalledTimes(1);

    // After did-navigate, the previous document's guarded values are cleared.
    page.emit('did-navigate');
    const afterNav = { url: 'https://login.example/?u=first-secret-alpha', preventDefault: vi.fn() };
    page.emit('will-navigate', afterNav);
    expect(afterNav.preventDefault).not.toHaveBeenCalled();
  });
});
