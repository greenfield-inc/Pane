import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import { agentInputInFlight, ALLOWED_CDP_METHODS, driverSendingKey, PageDriver, pageMayHaveTakenFocus, personLeftPage, type BrowserPageContents } from './pageDriver';

/** What a capture or a cleared size waits for before it answers. */
interface SlowAnswers { capture?: Promise<void>; clear?: Promise<void> }

/** A page whose debugger records every method sent to it and opens a confirm() on a click. */
function recordingPage() {
  const log: string[] = [];
  const sent: string[] = [];
  const zoom = { scale: 1 };
  const slow: SlowAnswers = {};
  const mouse: { type?: string; x?: number; y?: number }[] = [];
  const debug = Object.assign(new EventEmitter(), {
    attached: false,
    attach() { this.attached = true; },
    isAttached() { return this.attached; },
    detach() { this.attached = false; },
    sendCommand: async (method: string, params?: { type?: string; expression?: string; enabled?: boolean; pageScaleFactor?: number; clip?: object; x?: number; y?: number }) => {
      sent.push(method);
      if (method === 'Emulation.setPageScaleFactor') zoom.scale = params?.pageScaleFactor ?? 1;
      if (method === 'Input.dispatchMouseEvent') mouse.push({ type: params?.type, x: params?.x, y: params?.y });
      // As Chromium does: a capture of a box of the page puts a zoomed page back to 100%.
      if (method === 'Page.captureScreenshot' && params?.clip) { await slow.capture; zoom.scale = 1; }
      // Clearing the page's size does too.
      if (method === 'Emulation.clearDeviceMetricsOverride') { await slow.clear; zoom.scale = 1; }
      if (method === 'Emulation.setFocusEmulationEnabled') log.push(`emulation focus ${params?.enabled}`);
      if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') {
        debug.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Delete it?' });
        return new Promise(() => undefined);
      }
      if (method === 'Page.handleJavaScriptDialog') debug.emit('message', {}, 'Page.javascriptDialogClosed', {});
      if (method === 'Page.getLayoutMetrics') return { cssContentSize: { width: 800, height: 2000 }, cssLayoutViewport: { clientWidth: 800, clientHeight: 600 } };
      if (method === 'Page.captureScreenshot') return { data: Buffer.from('png').toString('base64') };
      if (method === 'Runtime.evaluate') return { result: { value: params?.expression?.includes('devicePixelRatio') ? { width: 800, height: 600, x: 0, y: 0, ratio: 1 } : 'Sign up' } };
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
    setVisualZoomLevelLimits: async () => undefined,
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
      if (code.includes('visualViewport; return')) return { scale: zoom.scale, left: 0, top: 0, width: 800 / zoom.scale, height: 600 / zoom.scale };
      return true;
    },
    debugger: debug,
  });
  return { page, sent, log, zoom, slow, mouse, reloads: () => reloads };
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
      { kind: 'zoom', step: 'in' },
    ]);
    await driver.stopScreencast();
    await driver.setPageSize(undefined);

    expect(sent.length).toBeGreaterThan(10);
    expect(sent.filter(method => !ALLOWED_CDP_METHODS.has(method))).toEqual([]);
    expect(sent.some(method => /^(Target|Browser|Storage|Network)\./.test(method) || method === 'Page.reload')).toBe(false);
    expect(reloads()).toBe(1);
  });

  it('lands clicks where they show on a zoomed page, an agent\'s and another screen\'s', async () => {
    const { page, mouse } = recordingPage();
    const driver = new PageDriver(page);
    await driver.personInput([{ kind: 'zoom', step: 'in' }, { kind: 'zoom', step: 'in' }, { kind: 'zoom', step: 'in' }]);
    expect(driver.zoom).toBe(2);
    // Chromium multiplies what the debugger sends by the zoom, so a point of the picture is divided by it.
    await driver.personInput([{ kind: 'mouse', action: 'down', x: 300, y: 200, button: 'left', clicks: 1, modifiers: 0 }]);
    expect(mouse.at(-1)).toEqual({ type: 'mousePressed', x: 150, y: 100 });
    await driver.hover(60, 40);
    expect(mouse.at(-1)).toEqual({ type: 'mouseMoved', x: 30, y: 20 });
    // A ref's point is already in the page's pixels; the agent's cursor is drawn where it shows.
    await driver.snapshot();
    const clicked = await driver.click({ ref: 'e1' }, 'left', false);
    expect(mouse.at(-1)).toEqual({ type: 'mouseReleased', x: 10, y: 20 });
    expect(clicked).toMatchObject({ x: 20, y: 40 });
  });

  it('gives a zoomed page its zoom back after a full-page screenshot', async () => {
    const { page, zoom } = recordingPage();
    const driver = new PageDriver(page);
    await driver.personInput([{ kind: 'zoom', step: 'in' }]);
    await driver.screenshot(true);
    expect(zoom.scale).toBe(1.25);
    expect(driver.zoom).toBe(1.25);
  });

  it('keeps a page\'s zoom when its size is cleared, and a click sent meanwhile lands where it shows', async () => {
    const { page, zoom, slow, mouse } = recordingPage();
    const driver = new PageDriver(page);
    await driver.setPageSize({ width: 900, height: 700, mobile: false });
    await driver.personInput([{ kind: 'zoom', step: 'in' }, { kind: 'zoom', step: 'in' }, { kind: 'zoom', step: 'in' }]);
    let cleared = () => {};
    slow.clear = new Promise(resolve => { cleared = resolve; });
    const clearing = driver.setPageSize(undefined);
    const scales: number[] = [];
    const clicking = driver.personInput([{ kind: 'mouse', action: 'down', x: 640, y: 320, button: 'left', clicks: 1, modifiers: 0 }]).then(() => scales.push(zoom.scale));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(mouse).toEqual([]);
    cleared();
    await Promise.all([clearing, clicking]);
    expect(scales).toEqual([2]);
    expect(driver.zoom).toBe(2);
    expect(mouse).toEqual([{ type: 'mousePressed', x: 320, y: 160 }]);
  });

  it('ends with the last size asked for when one was still waiting', async () => {
    const { page, sent } = recordingPage();
    const driver = new PageDriver(page);
    const desk = { width: 900, height: 700, mobile: false };
    await driver.setPageSize(desk);
    await Promise.all([driver.setPageSize(undefined), driver.setPageSize(desk)]);
    expect(sent.filter(method => method.endsWith('DeviceMetricsOverride')).at(-1)).toBe('Emulation.setDeviceMetricsOverride');
  });

  it.each(['still', 'full page'])('keeps a zoom asked for while a %s capture runs', async kind => {
    const { page, zoom, slow } = recordingPage();
    const driver = new PageDriver(page);
    let painted = () => {};
    slow.capture = new Promise(resolve => { painted = resolve; });
    const capture = kind === 'still' ? driver.still(60) : driver.screenshot(true);
    await new Promise(resolve => setTimeout(resolve, 20));
    const zooming = driver.personInput([{ kind: 'zoom', step: 'in' }]);
    await new Promise(resolve => setTimeout(resolve, 20));
    painted();
    await Promise.all([capture, zooming]);
    expect(zoom.scale).toBe(1.25);
    expect(driver.zoom).toBe(1.25);
  });

  it('gives the zoom back when a capture Pane gave up on ends late', async () => {
    const { page, zoom, slow } = recordingPage();
    const driver = new PageDriver(page, 30);
    const drops: number[] = [];
    let painted = () => {};
    slow.capture = new Promise(resolve => { painted = resolve; });
    await expect(driver.screenshot(true)).rejects.toMatchObject({ code: 'ERR_BROWSER_SCREENSHOT_TIMEOUT' });
    await driver.personInput([{ kind: 'zoom', step: 'in' }]);
    // What the page shows once the late capture ended, before Pane can answer it.
    void slow.capture.then(() => queueMicrotask(() => drops.push(zoom.scale)));
    painted();
    await vi.waitFor(() => expect(drops).toEqual([1]));
    await vi.waitFor(() => expect(zoom.scale).toBe(1.25));
    expect(driver.zoom).toBe(1.25);
  });

  it('resizes the window within one capture\'s limit, however many hung captures are ahead of it', async () => {
    const { page, slow } = recordingPage();
    const driver = new PageDriver(page, 200);
    await driver.listen();
    slow.capture = new Promise(() => undefined);
    const order: string[] = [];
    const captures = ['first', 'second', 'third'].map(name => driver.screenshot(true).catch(() => order.push(name)));
    await new Promise(resolve => setTimeout(resolve, 20));
    const stale = vi.fn();
    void driver.resizeWindow(stale);
    await driver.resizeWindow(() => order.push('resized'));
    await Promise.all(captures);
    // Once at the limit, and again behind the captures it could not wait for.
    await vi.waitFor(() => expect(order).toEqual(['first', 'resized', 'second', 'third', 'resized']));
    expect(stale).not.toHaveBeenCalled();
  });

  it('leaves the scale of a phone\'s layout alone', async () => {
    const { page, sent } = recordingPage();
    const driver = new PageDriver(page);
    await driver.setPageSize({ width: 390, height: 844, mobile: true });
    await driver.personInput([{ kind: 'zoom', step: 'in' }]);
    expect(sent).not.toContain('Emulation.setPageScaleFactor');
    expect(driver.zoom).toBeUndefined();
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

  it('sends an editing chord to the page itself and runs its command there, never through what has the window\'s focus', async () => {
    const { page, log, sent } = recordingPage();
    const calls: string[] = [];
    const answer = page.executeJavaScriptInIsolatedWorld.bind(page);
    page.executeJavaScriptInIsolatedWorld = (world, scripts) => {
      const call = /\.(armChord|chordDone)\([^)]*\)$/.exec(scripts[0].code)?.[0];
      if (call) { calls.push(call); log.push(call); return Promise.resolve(true); }
      return answer(world, scripts);
    };
    const driver = new PageDriver(page);
    await driver.press('Meta+A', undefined);
    expect(calls).toEqual(['.armChord("a", "selectAll", false)', '.chordDone()']);
    // The page listens before the key is sent.
    expect(log.indexOf(calls[0])).toBeLessThan(log.findIndex(line => line.startsWith('key keyDown A')));
    expect(sent).not.toContain('Input.dispatchKeyEvent');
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

  it('says an agent\'s click may have moved the window\'s focus into its page, for as long as the click lets the page focus itself', async () => {
    const { page } = recordingPage();
    Object.assign(page, { id: 78 });
    // A page no agent drives, or only reads, is the person's to focus however they like.
    expect(pageMayHaveTakenFocus(page.id)).toBe(false);
    const driver = new PageDriver(page);
    await driver.snapshot();
    expect(pageMayHaveTakenFocus(page.id)).toBe(false);
    await driver.click({ ref: 'e1' }, 'left', false);
    await driver.answerDialog(true, undefined);
    const now = Date.now();
    expect(pageMayHaveTakenFocus(page.id, now)).toBe(true);
    expect(pageMayHaveTakenFocus(page.id, now + 4_000)).toBe(true);
    expect(pageMayHaveTakenFocus(page.id, now + 7_000)).toBe(false);
    // The person's keys or wheel in the page move no focus, so they say nothing about who did.
    driver.notePersonInput(now);
    expect(pageMayHaveTakenFocus(page.id, now + 500)).toBe(true);
  });

  it('tells the person\'s press from the agent\'s own, right after it and even in the middle of it', async () => {
    const { page } = recordingPage();
    Object.assign(page, { id: 79 });
    const driver = new PageDriver(page);
    let person = false;
    const send = page.debugger.sendCommand.bind(page.debugger);
    page.debugger.sendCommand = (method: string, params?: { type?: string }) => {
      if (params?.type === 'mousePressed') {
        // Chromium reports the driver's press to the page before it answers the debugger.
        driver.notePress();
        if (person) driver.notePress();
      }
      return send(method, params);
    };
    await driver.click({ ref: 'e1' }, 'left', false);
    await driver.answerDialog(true, undefined);
    expect(pageMayHaveTakenFocus(page.id)).toBe(true);
    driver.notePress();
    expect(pageMayHaveTakenFocus(page.id)).toBe(false);
    // Once they leave the page, that press speaks for no later focus move.
    personLeftPage(page.id);
    expect(pageMayHaveTakenFocus(page.id)).toBe(true);
    person = true;
    await driver.click({ ref: 'e1' }, 'left', false);
    expect(pageMayHaveTakenFocus(page.id)).toBe(false);
  });

  it('never sends a chord that uses this computer\'s clipboard, for an agent or another screen', async () => {
    const { page, log } = recordingPage();
    const selections: string[] = [];
    const answer = page.executeJavaScriptInIsolatedWorld.bind(page);
    page.executeJavaScriptInIsolatedWorld = (world, scripts) => {
      const call = /\.selection\([^)]*\)$/.exec(scripts[0].code)?.[0];
      if (!call) return answer(world, scripts);
      selections.push(call);
      return Promise.resolve('picked');
    };
    const driver = new PageDriver(page);
    const command = process.platform === 'darwin' ? 'Meta' : 'Control';
    for (const key of ['C', 'X', 'V']) await expect(driver.press(`${command}+${key}`, undefined)).rejects.toMatchObject({ code: 'ERR_BROWSER_INVALID_REQUEST' });
    const modifiers = command === 'Meta' ? 4 : 2;
    // Another screen gets the text for its own clipboard, and pastes by sending text.
    expect((await driver.personInput([{ kind: 'key', key: 'c', modifiers }])).copied).toBe('picked');
    expect((await driver.personInput([{ kind: 'key', key: 'x', modifiers }])).copied).toBe('picked');
    await driver.personInput([{ kind: 'key', key: 'v', modifiers }]);
    expect(selections).toEqual(['.selection(false)', '.selection(true)']);
    expect(log.filter(line => line.startsWith('key '))).toEqual([]);
  });

  it('knows its own keys from the person\'s, even right after its click', async () => {
    const { page } = recordingPage();
    const during: boolean[] = [];
    Object.assign(page, { id: 79, sendInputEvent: () => { during.push(driverSendingKey(79)); } });
    const driver = new PageDriver(page);
    await driver.press('x');
    expect(during).toEqual([true, true, true]);
    expect(agentInputInFlight(79)).toBe(true);
    expect(driverSendingKey(79)).toBe(false);
  });
});
