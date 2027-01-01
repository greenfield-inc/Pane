import { EventEmitter } from 'events';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { PaneError } from '../../../shared/paneError';
import type { PaneDaemonCaller } from '../../../shared/types/daemon';
import type { BrowserPanelState, ToolPanel } from '../../../shared/types/panels';
import { PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import { WAIT_DEFAULT_MS, type BrowserPageContents } from '../services/browser/pageDriver';
import { registerBrowserHandlers, TOUCH_HOLD_MS, type BrowserHoldSettings, type BrowserHost, type BrowserLogins, type BrowserServices, type TabDownload } from './browser';
import { readFileSync } from 'fs';
import type { PaneLoginUse } from '../../../shared/types/paneSecrets';
import { RUNPANE_CONTRACT } from '../../../shared/types/generatedRunpaneContract';
import { decodeBoundary, type JsonObject } from '../../../shared/validation/boundaryDecoder';
import { browserFrameAnswerSchema, browserTabViewSchema } from '../../../shared/validation/browserStreamSchemas';

/** The start of a PNG of `width` by `height` pixels: its signature and IHDR chunk, which hold its size. */
function pngOf(width: number, height: number): Buffer {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

interface PageBox { width: number; height: number }

/** A page that answers the page script and the debugger the way a simple form page would. */
function fakePage(id: number, url: string): BrowserPageContents & EventEmitter & { sent: string[]; files: string[]; params: Map<string, unknown>; throttled: boolean; muted: boolean; laidOut: PageBox; window: PageBox; held: boolean; capturing: number; reads: number; answers?: Promise<void>; painted?: Promise<void> } {
  const events = new EventEmitter();
  const sent: string[] = [];
  const files: string[] = [];
  const params = new Map<string, unknown>();
  let attached = false;
  let scale = 1;
  const page: ReturnType<typeof fakePage> = Object.assign(events, {
    id,
    sent,
    files,
    params,
    throttled: true,
    muted: false,
    /**
     * The sizes of the page and its window. As in Chromium, a capture holds the page at its size until
     * it ends, or until the size override is cleared. Each capture waits for `painted`.
     */
    laidOut: { width: 800, height: 600 },
    window: { width: 800, height: 600 },
    held: false,
    capturing: 0,
    /** Reads of the page's size so far; each waits for `answers`, as on a page that is loading or busy. */
    reads: 0,
    setBackgroundThrottling: (allowed: boolean) => { page.throttled = allowed; },
    setAudioMuted: (muted: boolean) => { page.muted = muted; },
    isDestroyed: () => false,
    getURL: () => url,
    getTitle: () => 'Sign up',
    isLoading: () => false,
    isDevToolsOpened: () => false,
    setVisualZoomLevelLimits: async () => undefined,
    devToolsWebContents: null,
    insertText: async () => undefined,
    sendInputEvent: () => undefined,
    capturePage: async () => ({ toPNG: () => Buffer.from('png'), getSize: () => ({ width: 800, height: 600 }) }),
    loadURL: async (next: string) => { url = next; },
    reload: () => undefined,
    navigationHistory: { canGoBack: () => false, goBack: () => undefined, canGoForward: () => false, goForward: () => undefined },
    executeJavaScriptInIsolatedWorld: async (_world: number, [{ code }]: { code: string }[]) => {
      const method = /\)\.(\w+)\([^()]*\)$/.exec(code)?.[1];
      if (method === 'snapshot') return { snapshot: '- textbox "Email" [ref=e1]\n- button "Sign up" [ref=e2]', truncated: false, url, title: 'Sign up' };
      if (method === 'point') return { x: 40, y: 80 };
      if (method === 'check') return { met: true };
      if (code.includes('innerWidth')) { page.reads += 1; await page.answers; return { ...page.laidOut }; }
      if (code.includes('visualViewport; return')) return { scale, left: 0, top: 0, width: 800 / scale, height: 600 / scale };
      return true;
    },
    debugger: Object.assign(new EventEmitter(), {
      attach: () => { attached = true; },
      isAttached: () => attached,
      detach: () => { attached = false; },
      sendCommand: async (method: string, given?: { files?: string[]; expression?: string; pageScaleFactor?: number }) => {
        if (method === 'Emulation.setPageScaleFactor') scale = given?.pageScaleFactor ?? 1;
        sent.push(method);
        params.set(method, given);
        if (method === 'DOM.setFileInputFiles') files.push(...(given?.files ?? []));
        if (method === 'Page.captureScreenshot') {
          const before = page.laidOut;
          page.capturing += 1;
          page.held = true;
          try { await page.painted; } finally { page.capturing -= 1; page.held = false; page.laidOut = before; }
          return { data: pngOf(780, 1688).toString('base64') };
        }
        if (method === 'Runtime.evaluate' && JSON.stringify(given).includes('innerWidth')) return { result: { value: { width: 800, height: 600, x: 0, y: 120, ratio: 2 } } };
        if (method === 'Page.getLayoutMetrics') return { cssContentSize: { width: 800, height: 600 }, cssLayoutViewport: { clientWidth: 800, clientHeight: 600 } };
        if (method === 'Emulation.clearDeviceMetricsOverride') { page.held = false; page.laidOut = page.window; }
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'load-1' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 9 };
        if (method === 'Runtime.evaluate') return { result: { objectId: 'login-world' } };
        if (method === 'Runtime.callFunctionOn') return { result: { value: JSON.stringify(given).includes('this.check') ? { origin: new URL(url).origin } : {} } };
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
        if (method === 'DOM.querySelector') return { nodeId: 7 };
        return {};
      },
    }),
  });
  return page;
}

class TestCookies extends EventEmitter {
  readonly entries: Array<Pick<Electron.Cookie, 'domain' | 'name' | 'value' | 'expirationDate'>> = [];
  async get() { return this.entries; }
}

interface Fixture {
  registry: PaneCommandRegistry;
  tabs: ToolPanel[];
  pages: Map<string, ReturnType<typeof fakePage>>;
  setTools(on: boolean): void;
  worktree: string;
  /** A page in `tabId` starts downloading `filename`; resolves with where it saved, once the file is written and done. */
  download(tabId: string, filename: string, content: string): Promise<string>;
  /** The tabs that said "Downloaded …", with the file. */
  shownDownloads: Array<[string, string]>;
  /** The fills the tabs showed. */
  shownLogins: Array<{ panelId: string; login: string; site: string; agent: string }>;
  /** Archives a Pane, as Pane does: it is marked archived, then the host hears it went. */
  archive(paneId: string): void;
  /** The tab's page stopped a sign-in that refuses to run inside apps, as the host reports it. */
  refuseSignIn(tabId: string, site: string, url: string): void;
  /** The tab's page reports that the person typed (IME, composition or a paste), as its preload tells main. */
  pageInput(tabId: string): void;
  host: BrowserHost;
}

function browserTab(id: string, paneId: string, openedByPanel?: string, url = 'http://localhost:4173/'): ToolPanel {
  const customState: BrowserPanelState = { currentUrl: url };
  const tab: ToolPanel = { id, sessionId: paneId, type: 'browser', title: id, state: { isActive: true, customState }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
  if (openedByPanel) tab.metadata.openedBy = { source: 'agent', panelId: openedByPanel };
  return tab;
}

function agentTab(id: string, paneId: string, agent: string): ToolPanel {
  return { id, sessionId: paneId, type: 'terminal', title: agent, state: { isActive: false, customState: { agent } }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
}

function setup(initial: ToolPanel[] = [], options: { cursors?: string[]; held?: string[]; painting?: string[]; holds?: Partial<BrowserHoldSettings>; loading?: boolean; window?: { open: boolean; mountsTabs?: boolean | 'unreported'; neverMounts?: boolean }; mounted?: string[]; sized?: string[]; released?: string[]; openers?: Record<string, string>; logins?: BrowserLogins; cookies?: TestCookies } = {}): Fixture {
  const archived = new Set<string>();
  const goneListeners: Array<() => void> = [];
  const worktree = mkdtempSync(path.join(os.tmpdir(), 'pane-browser-tools-'));
  let tools = true;
  const tabs = [agentTab('claude-a', 'pane-a', 'claude'), agentTab('codex-a', 'pane-a', 'codex'), ...initial];
  const pages = new Map<string, ReturnType<typeof fakePage>>();
  let nextPage = 1;
  let downloadListener: ((download: TabDownload) => void) | undefined;
  const signInListeners: Array<(panelId: string, signIn: { site: string; url: string }) => void> = [];
  const pageInputListeners = new Set<(panelId: string) => void>();
  const shownDownloads: Array<[string, string]> = [];
  const shownLogins: Fixture['shownLogins'] = [];
  for (const tab of initial) {
    if (tab.type !== 'browser') continue;
    // SAFETY: browserTab builds every initial tab's customState as a BrowserPanelState.
    const state = tab.state.customState as BrowserPanelState | undefined;
    pages.set(tab.id, fakePage(nextPage++, state?.currentUrl ?? 'http://localhost:4173/'));
  }
  const host: BrowserHost = {
    tabs: (paneId) => tabs.filter(tab => tab.sessionId === paneId && tab.type === 'browser'),
    tab: (id) => tabs.find(tab => tab.id === id),
    open: async (paneId, url, callerPanelId) => {
      const tab = browserTab(`tab-${tabs.length}`, paneId, callerPanelId, url);
      tabs.push(tab);
      const page = fakePage(nextPage++, url);
      if (options.loading) Object.assign(page, { isLoading: () => true });
      pages.set(tab.id, page);
      return tab;
    },
    close: async (tab) => { tabs.splice(tabs.indexOf(tab), 1); },
    update: async (tab, state) => { tab.state = { ...tab.state, customState: state }; },
    page: (id) => pages.get(id),
    hasWindow: () => options.window?.open ?? true,
    windowMountsTabs: () => {
      if (!(options.window?.open ?? true)) return false;
      const mounts = options.window?.mountsTabs ?? true;
      return mounts === 'unreported' ? undefined : mounts;
    },
    // As main does: the hosted page goes, and a window that mounts tabs loads the tab's own view.
    release: (id) => {
      options.released?.push(id);
      options.mounted?.splice(options.mounted.indexOf(id), 1);
      pages.delete(id);
    },
    hosts: (id) => options.mounted?.includes(id) ?? false,
    // As main does: a hidden page of its own for the tab, there at once.
    mount: (tab) => {
      options.mounted?.push(tab.id);
      // SAFETY: browserTab builds every tab's customState as a BrowserPanelState.
      const state = tab.state.customState as BrowserPanelState | undefined;
      const page = fakePage(nextPage++, state?.currentUrl ?? 'http://localhost:4173/');
      pages.set(tab.id, page);
      return page;
    },
    shotsDirectory: async () => path.join(worktree, '.shots'),
    showCursor: (panelId) => { options.cursors?.push(panelId); },
    name: () => 'studio-mac',
    uploadsFor: async () => { const folder = path.join(worktree, '.uploads'); mkdirSync(folder, { recursive: true }); return folder; },
    // As Chromium does: a page whose window is resized while it is captured never hears the new size.
    sizeHidden: (id, size) => {
      const page = pages.get(id);
      if (!page || !options.mounted?.includes(id)) return;
      const { width, height } = size ?? { width: 1280, height: 800 };
      options.sized?.push(`${width}x${height}`);
      page.window = { width, height };
      if (!page.held) page.laidOut = page.window;
    },
    // As the window does: a tab whose hold ends loses its page; a newly held tab gets one.
    setHeld: (tabIds, painting) => {
      for (const id of options.held ?? []) if (!tabIds.includes(id)) pages.delete(id);
      for (const id of tabIds) {
        const tab = tabs.find(candidate => candidate.id === id);
        // A window whose renderer mounts nothing (it shows another computer, or is frozen) adds no page.
        if (!tab || pages.has(id) || options.window?.neverMounts) continue;
        // SAFETY: browserTab builds every tab's customState as a BrowserPanelState.
        const state = tab.state.customState as BrowserPanelState | undefined;
        pages.set(id, fakePage(nextPage++, state?.currentUrl ?? 'http://localhost:4173/'));
      }
      options.held?.splice(0, Infinity, ...tabIds);
      options.painting?.splice(0, Infinity, ...painting);
    },
    onGone: (listener) => { goneListeners.push(listener); },
    onPageInput: (listener) => { pageInputListeners.add(listener); return () => pageInputListeners.delete(listener); },
    setBusy: () => undefined,
    onDownload: (listener) => { downloadListener = listener; },
    onSignInRefused: (listener) => { signInListeners.push(listener); },
    personDownloads: () => path.join(worktree, 'Downloads'),
    agentDownloads: async () => path.join(worktree, '.scratch', 'browser-downloads'),
    showDownload: (panelId, file) => { shownDownloads.push([panelId, file]); },
    showLogin: (panelId, login) => { shownLogins.push({ panelId, ...login }); },
    openerTab: (panelId) => options.openers?.[panelId],
  };
  mkdirSync(path.join(worktree, 'Downloads'));
  const download = async (tabId: string, filename: string, content: string): Promise<string> => {
    let saveAt = '';
    let finish: (done: boolean) => void = () => undefined;
    const finished = new Promise<boolean>(resolve => { finish = resolve; });
    downloadListener?.({ pageId: pages.get(tabId)?.id ?? 0, tabId, filename, saveAs: (file) => { saveAt = file; }, finished });
    // Electron writes the file, then reports it done.
    writeFileSync(saveAt, content);
    finish(true);
    return saveAt;
  };
  const services: BrowserServices = {
    cookies: options.cookies ?? new TestCookies(),
    databaseService: { getActivePanels: type => tabs.filter(tab => tab.type === type && !archived.has(tab.sessionId)) },
    sessionManager: {
      getAllSessions: () => ['pane-a', 'pane-b'].filter(id => !archived.has(id)).map(id => ({ id, name: id })),
      getSession: (id: string) => (id === 'pane-a' || id === 'pane-b' ? { name: id, worktreePath: worktree, archived: archived.has(id) } : undefined),
    },
    configManager: { getConfig: () => ({ browser: { agentTools: tools } }) },
  };
  const registry = new PaneCommandRegistry();
  onTestFinished(registerBrowserHandlers(services, registry, host, options.holds, options.logins));
  const archive = (paneId: string) => { archived.add(paneId); for (const listener of goneListeners) listener(); };
  const refuseSignIn = (tabId: string, site: string, url: string) => { for (const listener of signInListeners) listener(tabId, { site, url }); };
  const pageInput = (tabId: string) => { for (const listener of pageInputListeners) listener(tabId); };
  return { registry, tabs, pages, setTools: (on) => { tools = on; }, worktree, download, shownDownloads, shownLogins, archive, refuseSignIn, pageInput, host };
}

const signal = new AbortController().signal;
const claudeInA: PaneDaemonCaller = { paneId: 'pane-a', panelId: 'claude-a' };
const codexInA: PaneDaemonCaller = { paneId: 'pane-a', panelId: 'codex-a' };

/** `null` calls from outside any Pane tab. */
async function call(fixture: Fixture, verb: string, request: JsonObject, caller: PaneDaemonCaller | null = claudeInA): Promise<PaneCommandValue> {
  return fixture.registry.invokeConnected(`runpane:browser:${verb}`, [request], signal, caller ?? undefined);
}

async function code(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return 'ok';
  } catch (cause) {
    return cause instanceof PaneError ? cause.code : String(cause);
  }
}

/** The person's input from a screen, as `browser:input` receives it. */
function screenInput(fixture: Fixture, tab: string, batch: JsonObject[]): Promise<PaneCommandValue> {
  return fixture.registry.invokeRemote('browser:input', [tab, 'phone-1', batch], { caller: undefined });
}

describe('browser tools: who may call', () => {
  it('refuses a call from outside any Pane tab', async () => {
    const fixture = setup([browserTab('person-tab', 'pane-a')]);
    await expect(call(fixture, 'tabs', {}, null)).rejects.toMatchObject({
      code: 'ERR_BROWSER_NO_PANE',
      next: expect.stringMatching(/pane-a.*pane-b.*panels create --pane.*agents start --pane.*browser signed-in/),
    });
    await expect(call(fixture, 'tabs', {}, null)).rejects.not.toMatchObject({ next: expect.stringContaining('exec -- runpane browser') });
    expect(await code(call(fixture, 'tabs', {}, { paneId: 'gone' }))).toBe('ERR_BROWSER_NO_PANE');
  });

  it('refuses every tool while Settings > Browser has them off', async () => {
    const fixture = setup([browserTab('person-tab', 'pane-a')]);
    fixture.setTools(false);
    for (const verb of ['tabs', 'snapshot', 'click', 'open']) {
      expect(await code(call(fixture, verb, verb === 'open' ? { url: 'http://localhost:1/' } : { ref: 'e1' }))).toBe('ERR_BROWSER_TOOLS_OFF');
    }
  });

  it('refuses a call that came from another computer', async () => {
    const fixture = setup([browserTab('person-tab', 'pane-a')]);
    expect(await code(fixture.registry.invokeRemote('runpane:browser:tabs', [{}], { caller: claudeInA }))).toBe('ERR_BROWSER_LOCAL_ONLY');
  });
});

describe('browser signed-in', () => {
  it('checks a whole site locally or for a paired owner, even outside a Pane', async () => {
    const cookies = new TestCookies();
    const fixture = setup([
      browserTab('www', 'pane-a', undefined, 'https://www.example.co.uk/private'),
      browserTab('account', 'pane-b', undefined, 'https://account.example.co.uk/'),
      browserTab('other', 'pane-b', undefined, 'https://other.co.uk/'),
    ], { cookies });
    fixture.pages.delete('account');
    const { registry } = fixture;
    const request = { site: 'shop.example.co.uk' };
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    onTestFinished(() => { now.mockRestore(); });
    cookies.entries.push(
      { domain: '.example.co.uk', expirationDate: 1_699_999_999, name: 'expired', value: 'private' },
      { domain: 'notexample.co.uk', name: 'lookalike', value: 'private' },
    );
    await expect(call(fixture, 'signed-in', request, null)).resolves.toEqual({
      hasCookie: false, newestCookieAgeSeconds: null, tabIds: ['www', 'account'],
    });
    const first = { domain: '.example.co.uk', name: 'private-key', value: 'private-data' };
    const last = { domain: 'www.example.co.uk', name: 'private-key-2', value: 'private-data-2' };
    cookies.entries.push(first, last);
    cookies.emit('changed', {}, first, 'inserted', false);
    now.mockReturnValue(1_700_000_030_000);
    cookies.emit('changed', {}, last, 'inserted', false);
    now.mockReturnValue(1_700_000_042_000);
    await expect(registry.invokeRemote('runpane:browser:signed-in', [request], { owner: 'own' })).resolves.toEqual({
      hasCookie: true, newestCookieAgeSeconds: 12, tabIds: ['www', 'account'],
    });
  });

  it('keeps the check behind the browser switch and owner access', async () => {
    const fixture = setup();
    const request = { site: 'instagram.com' };
    await expect(fixture.registry.invokeRemote('runpane:browser:signed-in', [request], { teammate: 'other' }))
      .rejects.toMatchObject({ code: 'ERR_BROWSER_OWNER_REQUIRED' });
    const agent = fixture.tabs.find(tab => tab.id === 'claude-a');
    if (agent) agent.metadata.teammate = 'other';
    await expect(call(fixture, 'signed-in', request)).rejects.toMatchObject({ code: 'ERR_BROWSER_OWNER_REQUIRED' });
    fixture.setTools(false);
    await expect(call(fixture, 'signed-in', request)).rejects.toMatchObject({ code: 'ERR_BROWSER_OWNER_REQUIRED' });
    await expect(call(fixture, 'signed-in', request, null)).rejects.toMatchObject({ code: 'ERR_BROWSER_TOOLS_OFF' });
  });
});

describe('browser tools: which tabs', () => {
  it('lists only the calling Pane\'s tabs, and refuses another Pane\'s tab by id', async () => {
    const fixture = setup([browserTab('a-tab', 'pane-a'), browserTab('b-tab', 'pane-b')]);
    const listed = await call(fixture, 'tabs', {});
    expect(JSON.stringify(listed)).toContain('a-tab');
    expect(JSON.stringify(listed)).not.toContain('b-tab');
    expect(await code(call(fixture, 'snapshot', { tab: 'b-tab' }))).toBe('ERR_BROWSER_NO_TAB');
  });

  it('needs a tab id once the Pane has several tabs, and says which', async () => {
    const fixture = setup([browserTab('person-1', 'pane-a'), browserTab('person-2', 'pane-a')]);
    await expect(call(fixture, 'snapshot', {})).rejects.toMatchObject({ code: 'ERR_BROWSER_TAB_REQUIRED', next: expect.stringMatching(/person-1.*person-2/) });
    expect(await code(call(setup(), 'snapshot', {}))).toBe('ERR_BROWSER_NO_TAB');
  });

  it('acts on the agent\'s own tab when it names none, even beside the person\'s tabs', async () => {
    const fixture = setup([browserTab('person-1', 'pane-a'), browserTab('mine', 'pane-a', 'claude-a')]);
    expect(await call(fixture, 'snapshot', {})).toMatchObject({ tab: 'mine' });
  });

  it('lets another agent read a tab but not act on it, and lets both act on the person\'s tab', async () => {
    const fixture = setup([browserTab('claudes', 'pane-a', 'claude-a'), browserTab('persons', 'pane-a')]);
    expect(await call(fixture, 'snapshot', { tab: 'claudes' }, codexInA)).toMatchObject({ snapshot: expect.stringContaining('[ref=e2]') });
    expect(await code(call(fixture, 'click', { tab: 'claudes', ref: 'e2' }, codexInA))).toBe('ERR_BROWSER_NOT_YOURS');
    for (const caller of [claudeInA, codexInA]) {
      await call(fixture, 'snapshot', { tab: 'persons' }, caller);
      expect(await call(fixture, 'click', { tab: 'persons', ref: 'e2' }, caller)).toMatchObject({ ok: true, tab: 'persons' });
    }
  });

  it('closes only the agent\'s own tabs', async () => {
    const fixture = setup([browserTab('persons', 'pane-a'), browserTab('claudes', 'pane-a', 'claude-a')]);
    expect(await code(call(fixture, 'close', { tab: 'persons' }))).toBe('ERR_BROWSER_NOT_YOURS');
    expect(await call(fixture, 'close', { tab: 'claudes' })).toEqual({ ok: true, tab: 'claudes' });
    expect(fixture.tabs.some(tab => tab.id === 'claudes')).toBe(false);
  });

  it('opens a tab owned by the agent, and reuses it for the same origin', async () => {
    const fixture = setup();
    const first = await call(fixture, 'open', { url: 'http://localhost:4173/signup' });
    expect(first).toMatchObject({ ok: true, reused: false });
    const second = await call(fixture, 'open', { url: 'http://localhost:4173/dashboard' });
    expect(second).toMatchObject({ ok: true, reused: true, url: 'http://localhost:4173/dashboard' });
    expect(fixture.tabs.filter(tab => tab.type === 'browser')).toHaveLength(1);
  });
});

describe('browser tools: what an agent may load and upload', () => {
  it('loads only http and https pages', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')]);
    for (const url of ['file:///etc/hosts', 'javascript:alert(1)', 'chrome://settings', 'data:text/html,hi']) {
      expect(await code(call(fixture, 'navigate', { url }))).toBe('ERR_BROWSER_URL_REFUSED');
      expect(await code(call(fixture, 'open', { url }))).toBe('ERR_BROWSER_URL_REFUSED');
    }
  });

  it('reads nothing on a file: page in a tab, but lets the agent load a web page there', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a', 'file:///Users/me/report.html')]);
    expect(await code(call(fixture, 'snapshot', {}))).toBe('ERR_BROWSER_URL_REFUSED');
    expect(await call(fixture, 'navigate', { url: 'http://localhost:4173/' })).toMatchObject({ ok: true, url: 'http://localhost:4173/' });
  });

  it('uploads worktree files only, and never a credential', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')]);
    writeFileSync(path.join(fixture.worktree, 'report.pdf'), 'pdf');
    writeFileSync(path.join(fixture.worktree, '.env'), 'SECRET=1');
    writeFileSync(path.join(fixture.worktree, '.npmrc'), '//registry:_authToken=1');
    mkdirSync(path.join(fixture.worktree, '.ssh'));
    writeFileSync(path.join(fixture.worktree, '.ssh', 'config'), 'Host x');
    const outside = path.join(os.tmpdir(), `pane-outside-${Date.now()}.txt`);
    writeFileSync(outside, 'x');
    symlinkSync(outside, path.join(fixture.worktree, 'escape.txt'));
    for (const file of [outside, '.env', '.ssh/config', '../etc', 'escape.txt', '.npmrc']) {
      expect(await code(call(fixture, 'upload', { ref: 'e1', paths: [file] }))).toBe('ERR_BROWSER_PATH_REFUSED');
    }
    await call(fixture, 'snapshot', {});
    expect(await call(fixture, 'upload', { ref: 'e1', paths: ['report.pdf'] })).toMatchObject({ ok: true, note: 'Set report.pdf.' });
  });
});

describe('browser tools: the person takes over', () => {
  it('makes the agent\'s next call wait while the person touches the page, then run', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')]);
    await call(fixture, 'snapshot', {});
    await call(fixture, 'click', { ref: 'e2' });
    const page = fixture.pages.get('mine');
    // The agent's chip lingers after its call; the person clicks into the page.
    await new Promise(resolve => setTimeout(resolve, 400));
    page?.emit('input-event', {}, { type: 'mouseDown' });
    await vi.waitFor(() => expect(JSON.stringify(fixture.tabs.find(tab => tab.id === 'mine')?.state.customState)).toContain('"by":"person"'));
    const started = Date.now();
    // The person's touch revoked the agent's refs.
    expect(await code(call(fixture, 'click', { ref: 'e2' }))).toBe('ERR_BROWSER_STALE_REF');
    expect(Date.now() - started).toBeGreaterThanOrEqual(TOUCH_HOLD_MS - 100);
    await call(fixture, 'snapshot', {});
    expect(await call(fixture, 'click', { ref: 'e2' })).toMatchObject({ ok: true });
  });
});

describe('browser tabs: downloads', () => {
  it('saves the person\'s download in their Downloads folder, without asking, and the tab says so', async () => {
    const fixture = setup([browserTab('persons', 'pane-a')]);
    const first = await fixture.download('persons', 'report.pdf', 'one');
    const second = await fixture.download('persons', 'report.pdf', 'two');
    expect([first, second]).toEqual([path.join(fixture.worktree, 'Downloads', 'report.pdf'), path.join(fixture.worktree, 'Downloads', 'report (2).pdf')]);
    await vi.waitFor(() => expect(fixture.shownDownloads).toEqual([['persons', first], ['persons', second]]));
    expect(JSON.stringify(await call(fixture, 'tabs', {}))).not.toContain('downloads');
  });

  it('saves a download the agent\'s click caused in the Pane\'s scratch folder, and browser_tabs lists it', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')]);
    await call(fixture, 'snapshot', {});
    await call(fixture, 'click', { ref: 'e2' });
    await fixture.download('mine', 'report.pdf', 'pdf bytes');
    const saved = path.join(fixture.worktree, '.scratch', 'browser-downloads', 'report.pdf');
    await vi.waitFor(() => expect(fixture.shownDownloads).toEqual([['mine', saved]]));
    expect(readFileSync(saved, 'utf8')).toBe('pdf bytes');
    expect(await call(fixture, 'tabs', {})).toMatchObject({ tabs: [{ id: 'mine', downloads: [saved] }] });
  });
});

describe('browser tools: opening a slow page', () => {
  it('returns once the page registered, even when it is still loading', async () => {
    // A page still loading gets WAIT_DEFAULT_MS (10 s) before browser_open answers with it as it is; a fake clock runs that wait.
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const fixture = setup([], { loading: true });
    const opening = call(fixture, 'open', { url: 'http://localhost:4173/slow' });
    await vi.advanceTimersByTimeAsync(WAIT_DEFAULT_MS + 1_000);
    expect(await opening).toMatchObject({ ok: true, url: 'http://localhost:4173/slow' });
  });
});

describe('browser tools: tabs an agent holds (P4)', () => {
  it('holds up to four tabs per agent, putting the longest idle to sleep for a fifth', async () => {
    const held: string[] = [];
    const fixture = setup([], { held });
    const opened: string[] = [];
    for (let site = 1; site <= 4; site += 1) opened.push(JSON.parse(JSON.stringify(await call(fixture, 'open', { url: `http://site-${site}.test/` }))).tab);
    // The first tab opened is used again, a moment later, so the second is now the one idle longest.
    await new Promise(resolve => setTimeout(resolve, 10));
    await call(fixture, 'snapshot', { tab: opened[0] });
    const fifth = await call(fixture, 'open', { url: 'http://site-5.test/' });
    expect(fifth).toMatchObject({ note: expect.stringContaining(`tab ${opened[1]} went to sleep`) });
    expect(held).not.toContain(opened[1]);
    expect(held).toHaveLength(4);
    const listed = JSON.parse(JSON.stringify(await call(fixture, 'tabs', {}))).tabs;
    expect(listed.find((tab: { id: string }) => tab.id === opened[1])).toMatchObject({ held: false, asleep: true });
  });

  it('puts the held tabs to sleep at once when the agent\'s Pane is archived', async () => {
    const held: string[] = [];
    const agentTerminal: ToolPanel = { id: 'claude-a', sessionId: 'pane-a', type: 'terminal', title: 'Claude Code', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a'), agentTerminal], { held });
    await call(fixture, 'snapshot', { tab: 'mine' });
    expect(held).toEqual(['mine']);
    fixture.archive('pane-a');
    expect(held).toEqual([]);
  });

  it('puts a tab to sleep after the idle time with no agent action, and says so when the agent wakes it', async () => {
    const held: string[] = [];
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { held, holds: { limit: 4, idleMs: 600, sweepMs: 40 } });
    await call(fixture, 'snapshot', {});
    expect(held).toEqual(['mine']);
    // Several sweeps later, still inside the idle time: still held.
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(held).toEqual(['mine']);
    await vi.waitFor(() => expect(held).toEqual([]), { timeout: 3_000 });
    expect(await call(fixture, 'snapshot', {})).toMatchObject({ note: expect.stringContaining('was asleep') });
    expect(held).toEqual(['mine']);
  });

  it('forgets the hold of a tab the person closed, so it counts toward no limit', async () => {
    const held: string[] = [];
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { held, holds: { limit: 4, idleMs: 60_000, sweepMs: 40 } });
    await call(fixture, 'snapshot', {});
    expect(held).toEqual(['mine']);
    fixture.tabs.splice(fixture.tabs.findIndex(tab => tab.id === 'mine'), 1);
    await vi.waitFor(() => expect(held).toEqual([]), { timeout: 2_000 });
  });

  // #1961: Pane's window showed another computer, so its renderer never mounted a local agent's tab.
  it("loads a tab's page itself, at once, when the window does not mount this computer's tabs", async () => {
    const mounted: string[] = [];
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { mounted, window: { open: true, mountsTabs: false, neverMounts: true } });
    fixture.pages.delete('mine');
    const started = Date.now();
    expect(await call(fixture, 'snapshot', {})).toMatchObject({ ok: true, snapshot: expect.stringContaining('textbox "Email"') });
    expect(mounted).toEqual(['mine']);
    // No wait on the window: the call is not held back by it.
    expect(Date.now() - started).toBeLessThan(2_000);
    // The page main mounted stays the tab's page for the next call.
    expect(await call(fixture, 'click', { ref: 'e2' })).toMatchObject({ ok: true });
    expect(mounted).toEqual(['mine']);
  });

  it('loads the page itself when the window said it mounts tabs and then does not (a frozen or throttled renderer)', async () => {
    const mounted: string[] = [];
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { mounted, window: { open: true, mountsTabs: true, neverMounts: true }, holds: { pageWaitMs: 150 } });
    fixture.pages.delete('mine');
    expect(await call(fixture, 'snapshot', {})).toMatchObject({ ok: true });
    expect(mounted).toEqual(['mine']);
  });

  it("leaves the page to a window that mounts it, so the person keeps the tab's own view", async () => {
    const mounted: string[] = [];
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { mounted, held: [] });
    fixture.pages.delete('mine');
    expect(await call(fixture, 'snapshot', {})).toMatchObject({ ok: true });
    expect(mounted).toEqual([]);
  });

  it('gives a window that has not said yet (starting, reloading) a moment to mount the page, so the tab keeps its own view', async () => {
    const mounted: string[] = [];
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { mounted, held: [], window: { open: true, mountsTabs: 'unreported' } });
    fixture.pages.delete('mine');
    expect(await call(fixture, 'snapshot', {})).toMatchObject({ ok: true });
    expect(mounted).toEqual([]);
  });

  it('loads the page itself when a window that has not said yet never mounts it', async () => {
    const mounted: string[] = [];
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { mounted, window: { open: true, mountsTabs: 'unreported', neverMounts: true }, holds: { pageWaitMs: 150 } });
    fixture.pages.delete('mine');
    const started = Date.now();
    expect(await call(fixture, 'snapshot', {})).toMatchObject({ ok: true });
    expect(mounted).toEqual(['mine']);
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
  });

  it('says the tab closed when there is nothing left to load a page for', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { window: { open: true, mountsTabs: false, neverMounts: true } });
    fixture.pages.delete('mine');
    const host = fixture.host;
    host.mount = () => undefined;
    expect(await code(call(fixture, 'snapshot', {}))).toBe('ERR_BROWSER_NOT_SHOWING');
  });

  it('keeps a page awake while an agent uses it and for a while after, then lets it idle until the next call', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { holds: { activeMs: 150, sweepMs: 40 } });
    const page = fixture.pages.get('mine');
    const awake = () => page?.params.get('Emulation.setFocusEmulationEnabled');
    expect(awake()).toBeUndefined();
    await call(fixture, 'snapshot', {});
    // Awake, Chromium runs and paints the page wherever it is: a hidden window, a locked screen.
    expect(awake()).toEqual({ enabled: true });
    await vi.waitFor(() => expect(awake()).toEqual({ enabled: false }), { timeout: 2_000 });
    // The tab's own view in the window idles as a hidden view does; it is never frozen under the person.
    expect(page?.params.has('Page.setWebLifecycleState')).toBe(false);
    await call(fixture, 'snapshot', {});
    expect(awake()).toEqual({ enabled: true });
  });

  it('keeps an agent at four held tabs when its calls to five tabs run at once', async () => {
    const held: string[] = [];
    const tabs = [1, 2, 3, 4, 5].map(n => browserTab(`t${n}`, 'pane-a', 'claude-a', `http://site-${n}.test/`));
    const fixture = setup(tabs, { held });
    await Promise.all(tabs.map(tab => call(fixture, 'snapshot', { tab: tab.id })));
    expect(held).toHaveLength(4);
  });

  it('says a tab was asleep only when its page really went away', async () => {
    const held: string[] = [];
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { held, holds: { limit: 4, idleMs: 100, sweepMs: 40 } });
    await call(fixture, 'snapshot', {});
    await vi.waitFor(() => expect(held).toEqual([]), { timeout: 2_000 });
    // The person selected the tab meanwhile, so its page is back.
    fixture.pages.set('mine', fakePage(50, 'http://localhost:4173/'));
    const listed = JSON.parse(JSON.stringify(await call(fixture, 'tabs', {}))).tabs;
    expect(listed[0]).toMatchObject({ asleep: false });
    expect(JSON.parse(JSON.stringify(await call(fixture, 'snapshot', {}))).note ?? '').not.toContain('was asleep');
  });

  it('keeps a tab an agent typed into ahead of untyped tabs for eviction, until its page loads a new document', async () => {
    const held: string[] = [];
    const ids = ['t1', 't2', 't3', 't4'];
    const fixture = setup(ids.map(id => browserTab(id, 'pane-a', 'claude-a', `http://${id}.test/`)), { held });
    await call(fixture, 'snapshot', { tab: 't1' });
    await new Promise(resolve => setTimeout(resolve, 5));
    await call(fixture, 'type', { tab: 't1', ref: 'e1', text: 'ada@example.com' });
    for (const id of ids.slice(1)) {
      await new Promise(resolve => setTimeout(resolve, 5));
      await call(fixture, 'snapshot', { tab: id });
    }

    const fifth = JSON.parse(JSON.stringify(await call(fixture, 'open', { url: 'http://site-5.test/' })));
    expect(fifth.note).toContain('tab t2 went to sleep');
    expect(held).toContain('t1');

    fixture.pages.get('t1')?.emit('did-navigate');
    // SAFETY: browserTab builds every tab's customState as a BrowserPanelState.
    const use = () => (fixture.tabs.find(tab => tab.id === 't1')?.state.customState as BrowserPanelState | undefined)?.agentUse;
    await vi.waitFor(() => expect(use()).toBe('used'));

    const sixth = JSON.parse(JSON.stringify(await call(fixture, 'open', { url: 'http://site-6.test/' })));
    expect(sixth.note).toContain('tab t1 went to sleep');
    expect(held).not.toContain('t1');
  });

  it('keeps a tab the person typed into ahead of untyped tabs for eviction', async () => {
    const held: string[] = [];
    const ids = ['t1', 't2', 't3', 't4'];
    const fixture = setup(ids.map(id => browserTab(id, 'pane-a', 'claude-a', `http://${id}.test/`)), { held });
    await call(fixture, 'snapshot', { tab: 't1' });
    await fixture.registry.invokeRemote('browser:input', ['t1', 'phone-1', [{ kind: 'text', text: 'ada@example.com' }]], { caller: undefined });
    for (const id of ids.slice(1)) {
      await new Promise(resolve => setTimeout(resolve, 5));
      await call(fixture, 'snapshot', { tab: id });
    }
    await new Promise(resolve => setTimeout(resolve, 5));

    const fifth = JSON.parse(JSON.stringify(await call(fixture, 'open', { url: 'http://site-5.test/' })));
    expect(fifth.note).toContain('tab t2 went to sleep');
    expect(held).toContain('t1');
  });
});

describe('browser tabs: what counts as typed text', () => {
  const ids = ['t1', 't2', 't3', 't4'];
  const tabs = () => ids.map(id => browserTab(id, 'pane-a', 'claude-a', `http://${id}.test/`));

  /** Calls on t2–t4 in order, so t1 is the oldest untyped hold unless its own input marked it typed. */
  async function laterTabs(fixture: Fixture): Promise<void> {
    for (const id of ids.slice(1)) {
      await new Promise(resolve => setTimeout(resolve, 5));
      await call(fixture, 'snapshot', { tab: id });
    }
    await new Promise(resolve => setTimeout(resolve, 5));
  }

  async function fifth(fixture: Fixture): Promise<{ note?: string }> {
    return JSON.parse(JSON.stringify(await call(fixture, 'open', { url: 'http://site-5.test/' })));
  }

  it('does not count a failed browser:input as typed text', async () => {
    const held: string[] = [];
    const fixture = setup(tabs(), { held });
    await call(fixture, 'snapshot', { tab: 't1' });
    const page = fixture.pages.get('t1');
    // Even the page's own input signal, which arrives while the batch is in flight, must not mark it.
    if (page) page.insertText = async () => { fixture.pageInput('t1'); throw new Error('the page went away'); };

    expect(await code(screenInput(fixture, 't1', [{ kind: 'text', text: 'ada@example.com' }]))).toContain('the page went away');
    await laterTabs(fixture);
    expect((await fifth(fixture)).note).toContain('tab t1 went to sleep');
    expect(held).not.toContain('t1');
  });

  it('does not count a timed-out browser:input as typed text', async () => {
    const held: string[] = [];
    const fixture = setup(tabs(), { held });
    await call(fixture, 'snapshot', { tab: 't1' });
    const page = fixture.pages.get('t1');
    if (page) page.insertText = () => { fixture.pageInput('t1'); return new Promise<void>(() => undefined); };

    vi.useFakeTimers();
    try {
      const pending = screenInput(fixture, 't1', [{ kind: 'text', text: 'ada@example.com' }]);
      pending.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await code(pending)).toBe('ERR_BROWSER_INPUT_TIMEOUT');
    } finally {
      vi.useRealTimers();
    }
    await laterTabs(fixture);
    expect((await fifth(fixture)).note).toContain('tab t1 went to sleep');
    expect(held).not.toContain('t1');
  });

  it.each([
    { key: 'Escape', typed: false },
    { key: 'Tab', typed: false },
    { key: 'ArrowLeft', typed: false },
    { key: 'Meta+A', typed: false },
    { key: 'a', typed: true },
    { key: 'Backspace', typed: true },
    { key: 'Delete', typed: true },
    { key: 'Enter', typed: true },
    { key: ' ', typed: true },
    { key: 'Space', typed: true },
    { key: 'Shift+Space', typed: true },
    { key: 'Control+Space', typed: false },
    { key: 'Meta+Space', typed: false },
    { key: 'Alt+Space', typed: false },
  ])('records browser_press $key as typed: $typed', async ({ key, typed }) => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { held: [] });
    await call(fixture, 'press', { tab: 'mine', key });
    // SAFETY: browserTab builds every tab's customState as a BrowserPanelState.
    const state = fixture.tabs.find(tab => tab.id === 'mine')?.state.customState as BrowserPanelState | undefined;
    expect(state?.agentUse).toBe(typed ? 'typed' : 'used');
  });

  it.each([{ key: 'Escape', evicted: 't1', keepsTyped: false }, { key: 'a', evicted: 't2', keepsTyped: true }])('evicts $evicted after browser_press $key', async ({ key, evicted, keepsTyped }) => {
    const held: string[] = [];
    const fixture = setup(tabs(), { held });
    await call(fixture, 'press', { tab: 't1', key });
    await laterTabs(fixture);

    expect((await fifth(fixture)).note).toContain(`tab ${evicted} went to sleep`);
    expect(held.includes('t1')).toBe(keepsTyped);
  });

  it.each([
    { name: 'Delete', input: { type: 'rawKeyDown', key: 'Delete' } },
    { name: 'Backspace', input: { type: 'rawKeyDown', key: 'Backspace' } },
    { name: 'Enter', input: { type: 'rawKeyDown', key: 'Enter' } },
    { name: 'Shift+Insert', input: { type: 'rawKeyDown', key: 'Insert', shift: true } },
  ])('counts a local $name key in a page an agent drives as typed text', async ({ input }) => {
    const held: string[] = [];
    const fixture = setup(tabs(), { held });
    await call(fixture, 'snapshot', { tab: 't1' });
    fixture.pages.get('t1')?.emit('input-event', {}, input);
    await laterTabs(fixture);

    expect((await fifth(fixture)).note).toContain('tab t2 went to sleep');
    expect(held).toContain('t1');
  });

  const pasteCases: { platform: NodeJS.Platform; input: { type: string; key: string; meta?: boolean; control?: boolean }; typed: boolean }[] = [
    { platform: 'darwin', input: { type: 'rawKeyDown', key: 'v', meta: true }, typed: true },
    { platform: 'darwin', input: { type: 'rawKeyDown', key: 'v', control: true }, typed: false },
    { platform: 'linux', input: { type: 'rawKeyDown', key: 'v', control: true }, typed: true },
    { platform: 'linux', input: { type: 'rawKeyDown', key: 'v', meta: true }, typed: false },
  ];
  it.each(pasteCases)('counts local paste on $platform with $input as typed: $typed', async ({ platform, input, typed }) => {
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
    try {
      const held: string[] = [];
      const fixture = setup(tabs(), { held });
      await call(fixture, 'snapshot', { tab: 't1' });
      fixture.pages.get('t1')?.emit('input-event', {}, input);
      await laterTabs(fixture);

      expect((await fifth(fixture)).note).toContain(typed ? 'tab t2 went to sleep' : 'tab t1 went to sleep');
      expect(held.includes('t1')).toBe(typed);
    } finally {
      platformSpy.mockRestore();
    }
  });

  it('counts editing keys in a page before an agent drives it as typed text', async () => {
    const held: string[] = [];
    const fixture = setup(tabs(), { held });
    await fixture.registry.invokeRemote('browser:watch', ['t1', 'phone-1', { kind: 'desktop', onScreen: true, width: 1280, height: 800 }], { caller: undefined });
    fixture.pages.get('t1')?.emit('input-event', {}, { type: 'rawKeyDown', key: 'Delete' });
    await fixture.registry.invokeRemote('browser:watch', ['t1', 'phone-1', null], { caller: undefined });
    await call(fixture, 'snapshot', { tab: 't1' });
    await laterTabs(fixture);

    expect((await fifth(fixture)).note).toContain('tab t2 went to sleep');
    expect(held).toContain('t1');
  });

  it('counts input a page reports from IME or composition as typed text', async () => {
    const held: string[] = [];
    const fixture = setup(tabs(), { held });
    fixture.pageInput('t1');
    await call(fixture, 'snapshot', { tab: 't1' });
    await laterTabs(fixture);

    expect((await fifth(fixture)).note).toContain('tab t2 went to sleep');
    expect(held).toContain('t1');
  });
});

describe('browser tabs: the screens that watch them', () => {
  const holds: BrowserHoldSettings = { limit: 4, idleMs: 60_000, sweepMs: 40, watch: { limit: 2, graceMs: 300, silentMs: 150 } };
  const phone = { kind: 'phone', onScreen: true, width: 390, height: 844, scale: 3 };
  /** A screen on another device (the phone, another desktop) reports over the host channel. */
  const fromAfar = (fixture: Fixture, tab: string, viewer: string, report: JsonObject | null) => fixture.registry.invokeRemote('browser:watch', [tab, viewer, report], { caller: undefined });
  /** This computer's own window reports over local IPC. */
  const fromHere = (fixture: Fixture, tab: string, report: JsonObject | null) => fixture.registry.invoke('browser:watch', [tab, 'host-window', report]);
  type Listed = { asleep?: boolean; watching?: string[]; size?: { width: number; height: number; mobile: boolean } };
  // SAFETY: browser_tabs answers { ok, tabs } with one browserTab object per tab.
  const listed = async (fixture: Fixture) => JSON.parse(JSON.stringify(await call(fixture, 'tabs', {}))).tabs as Listed[];

  it('keeps a page alive while a screen shows it and for the grace time after it leaves, then sleeps it', async () => {
    const held: string[] = [];
    const fixture = setup([browserTab('persons', 'pane-a')], { held, holds });
    await fromAfar(fixture, 'persons', 'phone-1', phone);
    expect(held).toEqual(['persons']);
    await fromAfar(fixture, 'persons', 'phone-1', null);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(held).toEqual(['persons']);
    await vi.waitFor(() => expect(held).toEqual([]), { timeout: 2_000 });
    expect((await listed(fixture))[0]).toMatchObject({ asleep: true, watching: [] });
  });

  it('counts a screen that stopped reporting as gone', async () => {
    const held: string[] = [];
    const fixture = setup([browserTab('persons', 'pane-a')], { held, holds });
    await fromAfar(fixture, 'persons', 'phone-1', phone);
    expect((await listed(fixture))[0]).toMatchObject({ watching: ['phone'] });
    await vi.waitFor(() => expect(held).toEqual([]), { timeout: 2_000 });
  });

  it('keeps at most the limit of watched pages, sleeping the one longest off screen, and agent holds do not count', async () => {
    const held: string[] = [];
    const fixture = setup(['t1', 't2', 't3'].map(id => browserTab(id, 'pane-a')).concat(browserTab('mine', 'pane-a', 'claude-a')), { held, holds });
    await call(fixture, 'snapshot', { tab: 'mine' });
    await fromAfar(fixture, 't1', 'phone-1', phone);
    await fromAfar(fixture, 't1', 'phone-1', { ...phone, onScreen: false });
    await fromAfar(fixture, 't2', 'phone-1', phone);
    await fromAfar(fixture, 'mine', 'phone-1', phone);
    expect([...held].sort()).toEqual(['mine', 't1', 't2']);
    await fromAfar(fixture, 't3', 'phone-1', phone);
    expect([...held].sort()).toEqual(['mine', 't2', 't3']);
  });

  it('gives the page the size of the screen that took control; agent calls keep it, and the person here gives it back', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { holds: { ...holds, watch: { ...holds.watch, silentMs: 60_000 } } });
    const page = fixture.pages.get('mine');
    await fromHere(fixture, 'mine', { kind: 'desktop', onScreen: true, width: 1200, height: 700 });
    await fromAfar(fixture, 'mine', 'phone-1', phone);
    // Watching alone never resizes the page.
    expect(page?.sent).not.toContain('Emulation.setDeviceMetricsOverride');
    expect(await fixture.registry.invokeRemote('browser:driver', ['mine', 'person', 'phone-1'], { caller: undefined })).toEqual({ success: true });
    // A phone's own pixel ratio, so the page is sharp on its screen.
    await vi.waitFor(() => expect(page?.params.get('Emulation.setDeviceMetricsOverride')).toMatchObject({ width: 390, height: 844, mobile: true, deviceScaleFactor: 3 }));
    const [shown] = await listed(fixture);
    expect(shown).toMatchObject({ size: { width: 390, height: 844, mobile: true }, watching: ['host', 'phone'] });
    // Results carry only what the published output schema allows (MCP clients reject the rest).
    expect(Object.keys(shown).filter(key => !(key in RUNPANE_CONTRACT.jsonSchemas.browserTab.properties))).toEqual([]);
    await fixture.registry.invokeRemote('browser:driver', ['mine', 'agent', 'phone-1'], { caller: undefined });
    await call(fixture, 'snapshot', {});
    await call(fixture, 'click', { ref: 'e2' });
    // A 390x844 page captured at the host's 2x scale: the result names the PNG's own size.
    expect(await call(fixture, 'screenshot', {})).toMatchObject({ width: 780, height: 1688 });
    expect(page?.sent).not.toContain('Emulation.clearDeviceMetricsOverride');
    // The person at this computer clicks into the tab.
    await new Promise(resolve => setTimeout(resolve, 400));
    page?.emit('input-event', {}, { type: 'mouseDown' });
    await vi.waitFor(() => expect(page?.sent).toContain('Emulation.clearDeviceMetricsOverride'));
    expect((await listed(fixture))[0].size).toBeUndefined();
  });

  it('keeps the page at the size of the screen in control as that screen changes size', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { holds: { ...holds, watch: { ...holds.watch, silentMs: 60_000 } } });
    const page = fixture.pages.get('mine');
    await fromAfar(fixture, 'mine', 'phone-1', phone);
    await fixture.registry.invokeRemote('browser:driver', ['mine', 'person', 'phone-1'], { caller: undefined });
    await vi.waitFor(() => expect(page?.params.get('Emulation.setDeviceMetricsOverride')).toMatchObject({ width: 390, height: 844 }));
    // Another screen resizing changes nothing; the one in control resizing moves the page with it.
    await fromAfar(fixture, 'mine', 'desktop-1', { kind: 'desktop', onScreen: true, width: 1000, height: 700 });
    await fromAfar(fixture, 'mine', 'phone-1', { ...phone, height: 600 });
    await vi.waitFor(() => expect(page?.params.get('Emulation.setDeviceMetricsOverride')).toMatchObject({ width: 390, height: 600 }));
    expect((await listed(fixture))[0].size).toEqual({ width: 390, height: 600, mobile: true });
  });

  it('runs a page only another device shows unthrottled and silent here, with sound back while this window shows it', async () => {
    const painting: string[] = [];
    const fixture = setup([browserTab('persons', 'pane-a')], { painting, holds: { ...holds, watch: { ...holds.watch, silentMs: 60_000 } } });
    const page = fixture.pages.get('persons');
    await fromAfar(fixture, 'persons', 'phone-1', phone);
    expect(page).toMatchObject({ throttled: false, muted: true });
    expect(painting).toEqual(['persons']);
    await fromHere(fixture, 'persons', { kind: 'desktop', onScreen: true, width: 1200, height: 700 });
    expect(page).toMatchObject({ throttled: false, muted: false });
    await fromAfar(fixture, 'persons', 'phone-1', null);
    await vi.waitFor(() => expect(page).toMatchObject({ throttled: true, muted: false }));
  });

  it('keeps a page main hosts awake while this window draws it, and never turns its throttling off', async () => {
    const mounted: string[] = [];
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { mounted, window: { open: true, mountsTabs: false, neverMounts: true }, holds: { ...holds, activeMs: 100, watch: { ...holds.watch, silentMs: 60_000 } } });
    fixture.pages.delete('mine');
    await call(fixture, 'snapshot', {});
    const page = fixture.pages.get('mine');
    const awake = () => page?.params.get('Emulation.setFocusEmulationEnabled');
    const lifecycle = () => page?.params.get('Page.setWebLifecycleState');
    await vi.waitFor(() => expect(awake()).toEqual({ enabled: false }), { timeout: 2_000 });
    // Idle, a page in main's hidden window is stopped: nothing else would throttle it.
    await vi.waitFor(() => expect(lifecycle()).toEqual({ state: 'frozen' }), { timeout: 2_000 });
    // The person opens the tab here: the window draws the hosted page from frames, so it must run.
    await fromHere(fixture, 'mine', { kind: 'desktop', onScreen: true, width: 1200, height: 700 });
    await vi.waitFor(() => expect(awake()).toEqual({ enabled: true }), { timeout: 2_000 });
    expect(lifecycle()).toEqual({ state: 'active' });
    // An agent's call on a stopped page wakes it before anything else is asked of it.
    await fromHere(fixture, 'mine', null);
    await vi.waitFor(() => expect(lifecycle()).toEqual({ state: 'frozen' }), { timeout: 2_000 });
    expect(await call(fixture, 'snapshot', {})).toMatchObject({ ok: true });
    expect(lifecycle()).toEqual({ state: 'active' });
    await fromAfar(fixture, 'mine', 'phone-1', phone);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(page).toMatchObject({ throttled: true });
  });

  it("gives a tab its own view back once the agent is done and the window can mount it, so it never stays a stream", async () => {
    const mounted: string[] = [];
    const released: string[] = [];
    const window = { open: true, mountsTabs: false, neverMounts: true };
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { mounted, released, window, holds: { ...holds, idleMs: 300, activeMs: 50, watch: { ...holds.watch, silentMs: 60_000 } } });
    fixture.pages.delete('mine');
    await call(fixture, 'snapshot', {});
    expect(mounted).toEqual(['mine']);
    // The person watches the hosted page as a stream, and switches the window back to this computer.
    await fromHere(fixture, 'mine', { kind: 'desktop', onScreen: true, width: 1200, height: 700 });
    window.mountsTabs = true;
    window.neverMounts = false;
    // While the agent holds the tab its page stays put: moving it would reload it under the agent.
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(released).toEqual([]);
    // The agent's hold ends; the person still looks. The window takes the tab back.
    await vi.waitFor(() => expect(released).toEqual(['mine']), { timeout: 3_000 });
    expect(mounted).toEqual([]);
  });

  it('keeps a page painting for a phone that joins a tab this computer\'s window already shows', async () => {
    const painting: string[] = [];
    const fixture = setup([browserTab('persons', 'pane-a')], { painting, holds: { ...holds, watch: { ...holds.watch, silentMs: 60_000 } } });
    await fromHere(fixture, 'persons', { kind: 'desktop', onScreen: true, width: 1200, height: 700 });
    expect(painting).toEqual([]);
    await fromAfar(fixture, 'persons', 'phone-1', phone);
    expect(painting).toEqual(['persons']);
    await fromAfar(fixture, 'persons', 'phone-1', null);
    expect(painting).toEqual([]);
  });

  it('lets a screen that has the tab off screen neither keep the page running here nor hold it past the grace time', async () => {
    const held: string[] = [];
    const fixture = setup([browserTab('persons', 'pane-a')], { held, holds });
    const page = fixture.pages.get('persons');
    await fromAfar(fixture, 'persons', 'phone-1', phone);
    expect(page).toMatchObject({ throttled: false });
    // The phone's app goes to the background but keeps reporting, off screen.
    const keepReporting = setInterval(() => void fromAfar(fixture, 'persons', 'phone-1', { ...phone, onScreen: false }), 50);
    onTestFinished(() => clearInterval(keepReporting));
    await vi.waitFor(() => expect(page).toMatchObject({ throttled: true }));
    await vi.waitFor(() => expect(held).toEqual([]), { timeout: 2_000 });
  });

  it('paints the page again when a screen comes back to a tab it had off screen', async () => {
    const painting: string[] = [];
    const fixture = setup([browserTab('persons', 'pane-a')], { painting, holds: { ...holds, watch: { ...holds.watch, silentMs: 60_000, graceMs: 60_000 } } });
    await fromAfar(fixture, 'persons', 'web-1', phone);
    expect(painting).toEqual(['persons']);
    await fromAfar(fixture, 'persons', 'web-1', { ...phone, onScreen: false });
    expect(painting).toEqual([]);
    await fromAfar(fixture, 'persons', 'web-1', phone);
    expect(painting).toEqual(['persons']);
    expect(fixture.pages.get('persons')).toMatchObject({ throttled: false });
  });

  it('lets the tabs only this window showed go when it closes, and keeps those another device watches', async () => {
    const held: string[] = [];
    const window = { open: true };
    const fixture = setup([browserTab('mine', 'pane-a'), browserTab('streamed', 'pane-a')], { held, window, holds: { ...holds, watch: { ...holds.watch, silentMs: 60_000, graceMs: 60_000 } } });
    await fromHere(fixture, 'mine', { kind: 'desktop', onScreen: true, width: 1200, height: 700 });
    await fromHere(fixture, 'streamed', { kind: 'desktop', onScreen: false, width: 1200, height: 700 });
    await fromAfar(fixture, 'streamed', 'phone-1', phone);
    expect([...held].sort()).toEqual(['mine', 'streamed']);
    window.open = false;
    await vi.waitFor(() => expect(held).toEqual(['streamed']));
  });

  it('lets a watched tab go at once when its Pane is archived', async () => {
    const held: string[] = [];
    const fixture = setup([browserTab('persons', 'pane-a')], { held, holds: { ...holds, watch: { ...holds.watch, silentMs: 60_000, graceMs: 60_000 } } });
    await fromAfar(fixture, 'persons', 'phone-1', phone);
    expect(held).toEqual(['persons']);
    fixture.archive('pane-a');
    expect(held).toEqual([]);
  });

  it('takes reports only from Pane\'s own screens, never from an agent', async () => {
    const fixture = setup([browserTab('persons', 'pane-a')]);
    expect(await fixture.registry.invokeConnected('browser:watch', ['persons', 'v', phone], signal, claudeInA)).toMatchObject({ success: false });
  });
});

describe('browser tabs: the size of a page main hosts', () => {
  const holds: Partial<BrowserHoldSettings> = { sweepMs: 40, watch: { limit: 8, graceMs: 60_000, silentMs: 60_000 } };
  const phone = { kind: 'phone', onScreen: true, width: 390, height: 844, scale: 3 };
  /** A hosted page; `fill` is this window reporting the room its tab has, `shoot` starts a capture that ends with `paint`. */
  async function hosted(settings: Partial<BrowserHoldSettings> = {}) {
    const sized: string[] = [];
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { mounted: ['mine'], sized, holds: { ...holds, ...settings } });
    const page = fixture.pages.get('mine');
    if (!page) throw new Error('the tab has no page');
    await call(fixture, 'snapshot', {});
    const fill = (width: number, height = 799) => fixture.registry.invoke('browser:watch', ['mine', 'host-window', { kind: 'desktop', onScreen: true, width, height }]);
    const shoot = async () => {
      let paint = () => {};
      page.painted = new Promise(resolve => { paint = resolve; });
      const picture = call(fixture, 'screenshot', { fullPage: true }).catch((cause: unknown) => cause);
      await vi.waitFor(() => expect(page.capturing).toBe(1));
      return { picture, paint: () => { page.painted = undefined; paint(); } };
    };
    return { fixture, page, sized, fill, shoot };
  }

  it('gives the page a size that came while it was being captured', async () => {
    const { page, fill, shoot } = await hosted();
    const { picture, paint } = await shoot();
    await fill(394);
    paint();
    expect(await picture).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(page.laidOut).toEqual({ width: 394, height: 799 }));
  });

  it('gives it only the last size of a drag that ran during a capture, before the next capture', async () => {
    const { fixture, page, sized, fill, shoot } = await hosted();
    const { picture, paint } = await shoot();
    for (let width = 900; width >= 400; width -= 10) await fill(width);
    const next = call(fixture, 'screenshot', { fullPage: true });
    expect(sized).toEqual([]);
    paint();
    await Promise.all([picture, next]);
    expect(sized).toEqual(['400x799']);
    expect(page.laidOut).toEqual({ width: 400, height: 799 });
  });

  it('asks again on the next report when the page did not take the size, and not once it has', async () => {
    const { fixture, page, sized, fill } = await hosted();
    const { sizeHidden } = fixture.host;
    fixture.host.sizeHidden = () => { throw new Error('the window is busy'); };
    await fill(394);
    await new Promise(resolve => setTimeout(resolve, 20));
    fixture.host.sizeHidden = sizeHidden;
    await fill(394);
    await vi.waitFor(() => expect(page.laidOut.width).toBe(394));
    await fill(394);
    expect(sized).toEqual(['394x799']);
    // The page lost a size its window kept.
    page.held = true;
    await fill(500);
    await vi.waitFor(() => expect(sized).toHaveLength(2));
    page.held = false;
    await vi.waitFor(async () => { await fill(500); expect(page.laidOut.width).toBe(500); }, { timeout: 4_000, interval: 200 });
  });

  it('sizes the page within the capture limit when a capture hangs, and again when that capture ends late', async () => {
    const { page, fill, shoot } = await hosted({ screenshotMs: 150 });
    const { picture, paint } = await shoot();
    await fill(394);
    const asked = Date.now();
    // The page has it though the capture never ended, as when it reloaded meanwhile.
    await vi.waitFor(() => expect(page.laidOut).toEqual({ width: 394, height: 799 }));
    expect(Date.now() - asked).toBeLessThan(1_000);
    expect(await picture).toMatchObject({ code: 'ERR_BROWSER_SCREENSHOT_TIMEOUT' });
    paint();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(page.capturing).toBe(0);
    await vi.waitFor(() => expect(page.laidOut).toEqual({ width: 394, height: 799 }));
  });

  it('sizes the page after a capture that fails', async () => {
    const { fixture, page, sized, fill } = await hosted();
    let fail = () => {};
    page.painted = new Promise((_, reject) => { fail = () => reject(new Error('Unable to capture screenshot')); });
    const picture = code(call(fixture, 'screenshot', { fullPage: true }));
    await vi.waitFor(() => expect(page.capturing).toBe(1));
    await fill(394);
    expect(sized).toEqual([]);
    fail();
    expect(await picture).not.toBe('ok');
    await vi.waitFor(() => expect(page.laidOut.width).toBe(394));
  });

  it('gives a page another screen sized its own size back, though a capture runs', async () => {
    const { fixture, page, fill, shoot } = await hosted();
    await fixture.registry.invokeRemote('browser:watch', ['mine', 'phone-1', phone], { caller: undefined });
    const first = await shoot();
    await fixture.registry.invokeRemote('browser:driver', ['mine', 'person', 'phone-1'], { caller: undefined });
    first.paint();
    await first.picture;
    await vi.waitFor(() => expect(page.laidOut).toEqual({ width: 390, height: 844 }));
    await fixture.registry.invokeRemote('browser:driver', ['mine', 'agent', 'phone-1'], { caller: undefined });
    const second = await shoot();
    await fixture.registry.invokeRemote('browser:watch', ['mine', 'phone-1', null], { caller: undefined });
    await new Promise(resolve => setTimeout(resolve, 80));
    second.paint();
    await second.picture;
    await vi.waitFor(() => expect(page.laidOut).toEqual({ width: 1280, height: 800 }));
    await fill(394);
    await vi.waitFor(() => expect(page.laidOut).toEqual({ width: 394, height: 799 }));
  });

  it('stops asking after three tries when the page answers with another size, until a new size or a load', async () => {
    const { page, sized, fill } = await hosted();
    // As a window the system keeps smaller: the page never gets there.
    page.held = true;
    const report = async (width: number, times: number) => {
      for (let sent = 0; sent < times; sent += 1) {
        const before = sized.length;
        await fill(width);
        await new Promise(resolve => setTimeout(resolve, 20));
        if (sized.length > before) await new Promise(resolve => setTimeout(resolve, 2_200));
      }
    };
    await report(394, 5);
    expect(sized).toEqual(['394x799', '394x799', '394x799']);
    await report(500, 1);
    expect(sized.slice(3)).toEqual(['500x799']);
    await report(500, 4);
    expect(sized).toHaveLength(6);
    // The page finished loading: it may take the size now.
    page.held = false;
    page.emit('did-stop-loading');
    await fill(500);
    await vi.waitFor(() => expect(page.laidOut.width).toBe(500));
  }, 25_000);

  it('asks a page that does not answer once, with one read, however many sizes and reports come', async () => {
    const { page, sized, fill } = await hosted();
    let answer = () => {};
    page.answers = new Promise(resolve => { answer = resolve; });
    for (let width = 500; width >= 400; width -= 20) { await fill(width); await new Promise(resolve => setTimeout(resolve, 10)); }
    const asked = sized.length;
    for (let sent = 0; sent < 3; sent += 1) { await new Promise(resolve => setTimeout(resolve, 800)); await fill(400); }
    expect(sized).toHaveLength(asked);
    expect(page.reads).toBe(1);
    page.answers = undefined;
    answer();
    await new Promise(resolve => setTimeout(resolve, 100));
    await fill(400);
    expect(sized).toHaveLength(asked);
    expect(page.laidOut.width).toBe(400);
  });

  it('takes one picture for a drag, of its last size, for the screens that stream the page', async () => {
    const { fixture, page, fill } = await hosted();
    const frame = (after: number) => fixture.registry.invoke('browser:frame', ['mine', 'host-window', after]);
    await frame(0);
    await new Promise(resolve => setTimeout(resolve, 400));
    const captures = () => page.sent.filter(method => method === 'Page.captureScreenshot').length;
    const before = captures();
    for (let width = 900; width >= 400; width -= 20) { await fill(width); await new Promise(resolve => setTimeout(resolve, 10)); }
    await vi.waitFor(() => expect(captures()).toBe(before + 1));
    expect(page.laidOut.width).toBe(400);
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(captures()).toBe(before + 1);
  });

  it('does nothing for a page that closed while its resize waited, though its tab is still there', async () => {
    const { page, sized, fill, shoot } = await hosted();
    const { picture, paint } = await shoot();
    await fill(394);
    Object.assign(page, { isDestroyed: () => true });
    page.emit('destroyed');
    const listeners = page.listenerCount('input-event');
    paint();
    await picture;
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(sized).toEqual([]);
    // No new driver listens to the closed page.
    expect(page.listenerCount('input-event')).toBe(listeners);
  });

  it('drops a resize whose tab closed while it waited', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const { fixture, page, sized, fill, shoot } = await hosted();
    const { picture, paint } = await shoot();
    await fill(394);
    fixture.tabs.splice(fixture.tabs.findIndex(tab => tab.id === 'mine'), 1);
    fixture.pages.delete('mine');
    Object.assign(page, { isDestroyed: () => true });
    page.emit('destroyed');
    paint();
    await picture;
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(sized).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('browser tabs: streaming a page to another screen', () => {
  const holds: BrowserHoldSettings = { limit: 4, idleMs: 60_000, sweepMs: 40, watch: { limit: 8, graceMs: 60_000, silentMs: 60_000 } };
  const phone = { kind: 'phone', onScreen: true, width: 390, height: 844, scale: 3 };
  type FrameAnswer = { frame?: { seq: number; data: string; width: number }; unchanged?: boolean; seq?: number; stopped?: string };
  // SAFETY: browser:frame answers a BrowserFrameAnswer.
  const frame = async (fixture: Fixture, tab: string, after: number) => (await fixture.registry.invokeRemote('browser:frame', [tab, 'phone-1', after], { caller: undefined })) as FrameAnswer;
  const input = (fixture: Fixture, tab: string, batch: JsonObject[]) => fixture.registry.invokeRemote('browser:input', [tab, 'phone-1', batch], { caller: undefined });
  /** Chromium paints: the screencast sends a frame. */
  const paint = (fixture: Fixture, tab: string, data: string) => fixture.pages.get(tab)?.debugger.emit('message', {}, 'Page.screencastFrame', { data, sessionId: 1, metadata: { deviceWidth: 390, deviceHeight: 844 } });

  it('starts a new screen with a still, then waits on the host for the next frame, or answers unchanged', async () => {
    const fixture = setup([browserTab('persons', 'pane-a')], { holds });
    await fixture.registry.invokeRemote('browser:watch', ['persons', 'phone-1', phone], { caller: undefined });
    const first = await frame(fixture, 'persons', 0);
    expect(decodeBoundary(first, browserFrameAnswerSchema)).toEqual(first);
    expect(first.frame).toMatchObject({ data: `data:image/jpeg;base64,${pngOf(780, 1688).toString('base64')}`, width: 800 });
    const page = fixture.pages.get('persons');
    expect(page?.params.get('Page.startScreencast')).toMatchObject({ format: 'jpeg', maxWidth: 1170, maxHeight: 2532 });
    const seq = first.frame?.seq ?? 0;
    // A still page sends nothing: the read waits about a second, then says so.
    const started = Date.now();
    expect(await frame(fixture, 'persons', seq)).toEqual({ unchanged: true, seq });
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    // A paint during the wait answers at once with the new frame, and acks it so Chromium paints on.
    const waiting = frame(fixture, 'persons', seq);
    setTimeout(() => paint(fixture, 'persons', 'bmV3'), 100);
    expect((await waiting).frame).toMatchObject({ data: 'data:image/jpeg;base64,bmV3', width: 390 });
    expect(page?.sent).toContain('Page.screencastFrameAck');
  });

  it('gives a screen that holds a frame number from before a host restart the newest frame at once', async () => {
    const fixture = setup([browserTab('persons', 'pane-a')], { holds });
    await fixture.registry.invokeRemote('browser:watch', ['persons', 'phone-1', phone], { caller: undefined });
    const first = await frame(fixture, 'persons', 0);
    const started = Date.now();
    const again = await frame(fixture, 'persons', (first.frame?.seq ?? 0) + 1_000_000_000);
    expect(again.frame?.seq).toBe(first.frame?.seq);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('captures a new screen\'s still no larger than the frames, where the page is scrolled to', async () => {
    const fixture = setup([browserTab('persons', 'pane-a')], { holds });
    await fixture.registry.invokeRemote('browser:watch', ['persons', 'phone-1', phone], { caller: undefined });
    await frame(fixture, 'persons', 0);
    // An 800x600 page at 2x is 1600 px wide; the phone needs 1170.
    expect(fixture.pages.get('persons')?.params.get('Page.captureScreenshot')).toMatchObject({ format: 'jpeg', clip: { x: 0, y: 120, width: 800, height: 600, scale: 1170 / 1600 } });
  });

  it('refuses the screen channels to agents', async () => {
    const fixture = setup([browserTab('persons', 'pane-a')], { holds });
    for (const channel of ['browser:frame', 'browser:view']) {
      expect(await code(fixture.registry.invokeConnected(channel, ['persons', 'v', 0], signal, claudeInA))).toBe('ERR_BROWSER_SCREENS_ONLY');
    }
    expect(await code(fixture.registry.invokeConnected('browser:input', ['persons', 'v', []], signal, claudeInA))).toBe('ERR_BROWSER_SCREENS_ONLY');
  });

  it('acks each frame a screen reads, so Chromium keeps painting between reads', async () => {
    const fixture = setup([browserTab('persons', 'pane-a')], { holds });
    await fixture.registry.invokeRemote('browser:watch', ['persons', 'phone-1', phone], { caller: undefined });
    let seq = (await frame(fixture, 'persons', 0)).frame?.seq ?? 0;
    const acks = () => (fixture.pages.get('persons')?.sent ?? []).filter(method => method === 'Page.screencastFrameAck').length;
    // Each frame paints while no read waits; the next read takes it and acks it.
    for (const data of ['b25l', 'dHdv']) {
      paint(fixture, 'persons', data);
      const read = await frame(fixture, 'persons', seq);
      expect(read.frame?.data).toBe(`data:image/jpeg;base64,${data}`);
      seq = read.frame?.seq ?? seq;
    }
    expect(acks()).toBe(2);
  });

  it('sends a fresh still after the page loads, when the screencast stays quiet', async () => {
    const fixture = setup([browserTab('persons', 'pane-a')], { holds });
    await fixture.registry.invokeRemote('browser:watch', ['persons', 'phone-1', phone], { caller: undefined });
    const seq = (await frame(fixture, 'persons', 0)).frame?.seq ?? 0;
    const waiting = frame(fixture, 'persons', seq);
    fixture.pages.get('persons')?.emit('did-stop-loading');
    expect((await waiting).frame?.seq).toBeGreaterThan(seq);
  });

  it('pauses the screencast while an agent takes a screenshot, never capturing twice at once', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { holds });
    await fixture.registry.invokeRemote('browser:watch', ['mine', 'phone-1', phone], { caller: undefined });
    await frame(fixture, 'mine', 0);
    const page = fixture.pages.get('mine');
    page?.sent.splice(0, Infinity);
    // The agent's screenshot uses the page's own capture once the size is set.
    await fixture.registry.invokeRemote('browser:driver', ['mine', 'person', 'phone-1'], { caller: undefined });
    await fixture.registry.invokeRemote('browser:driver', ['mine', 'agent', 'phone-1'], { caller: undefined });
    await call(fixture, 'screenshot', {});
    const sent = page?.sent ?? [];
    const shot = sent.lastIndexOf('Page.captureScreenshot');
    expect(sent.lastIndexOf('Page.stopScreencast')).toBeLessThan(shot);
    expect(sent.lastIndexOf('Page.startScreencast')).toBeGreaterThan(shot);
  });

  it('applies a screen\'s input in order, as the person\'s: the agent waits and its refs go stale', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { holds });
    await fixture.registry.invokeRemote('browser:watch', ['mine', 'phone-1', phone], { caller: undefined });
    await call(fixture, 'snapshot', {});
    await call(fixture, 'click', { ref: 'e2' });
    const page = fixture.pages.get('mine');
    page?.sent.splice(0, Infinity);
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(await input(fixture, 'mine', [
      { kind: 'touch', action: 'start', x: 10, y: 20 },
      { kind: 'touch', action: 'end', x: 10, y: 20 },
      { kind: 'wheel', x: 10, y: 20, dx: 0, dy: 300 },
    ])).toEqual({ field: null });
    const sent = page?.sent ?? [];
    const inputs = sent.filter(method => method.startsWith('Input.'));
    expect(inputs).toEqual(['Input.dispatchTouchEvent', 'Input.dispatchTouchEvent', 'Input.dispatchMouseEvent']);
    // The page keeps its focus (a typeahead list stays open), and takes the screen's size only after the input landed.
    expect(page?.params.get('Emulation.setFocusEmulationEnabled')).toEqual({ enabled: true });
    expect(sent.indexOf('Emulation.setDeviceMetricsOverride')).toBeGreaterThan(sent.lastIndexOf('Input.dispatchMouseEvent'));
    expect(JSON.stringify(fixture.tabs.find(tab => tab.id === 'mine')?.state.customState)).toContain('"by":"person"');
    // Taking control gave the page the phone's size.
    expect(page?.params.get('Emulation.setDeviceMetricsOverride')).toMatchObject({ width: 390, height: 844, mobile: true });
    const started = Date.now();
    expect(await code(call(fixture, 'click', { ref: 'e2' }))).toBe('ERR_BROWSER_STALE_REF');
    expect(Date.now() - started).toBeGreaterThanOrEqual(TOUCH_HOLD_MS - 300);
  });

  it('zooms the page from another screen, sized to it first, and every screen reads the zoom', async () => {
    const fixture = setup([browserTab('persons', 'pane-a')], { holds });
    await fixture.registry.invokeRemote('browser:watch', ['persons', 'phone-1', { ...phone, kind: 'desktop' }], { caller: undefined });
    const view = async () => decodeBoundary(await fixture.registry.invokeRemote('browser:view', ['persons', 0], { caller: undefined }), browserTabViewSchema);
    expect((await view()).zoom).toBe(1);
    await input(fixture, 'persons', [{ kind: 'zoom', step: 'in' }]);
    expect((await view()).zoom).toBe(1.25);
    const sent = fixture.pages.get('persons')?.sent ?? [];
    expect(sent.indexOf('Emulation.setPageScaleFactor')).toBeGreaterThan(sent.indexOf('Emulation.setDeviceMetricsOverride'));
    await input(fixture, 'persons', [{ kind: 'pinch', x: 10, y: 20, factor: 2 }]);
    expect((await view()).zoom).toBe(2.5);
    await input(fixture, 'persons', [{ kind: 'zoom', step: 'reset' }]);
    expect((await view()).zoom).toBe(1);
  });

  it('answers a page\'s dialog from a screen with the browser-side command alone, as the page stays blocked until then', async () => {
    const fixture = setup([browserTab('persons', 'pane-a')], { holds });
    await fixture.registry.invokeRemote('browser:watch', ['persons', 'phone-1', phone], { caller: undefined });
    await fixture.registry.invokeRemote('browser:view', ['persons', 0], { caller: undefined });
    const page = fixture.pages.get('persons');
    page?.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Delete it?' });
    page?.sent.splice(0, Infinity);
    expect(await input(fixture, 'persons', [{ kind: 'dialog', accept: true }])).toMatchObject({ field: null });
    expect(page?.sent).toEqual(['Page.handleJavaScriptDialog']);
    expect(page?.params.get('Page.handleJavaScriptDialog')).toEqual({ accept: true });
  });

  it('sizes the page to the screen whose click takes control, and follows that screen as it resizes', async () => {
    const fixture = setup([browserTab('persons', 'pane-a')], { holds: { ...holds, watch: { ...holds.watch, silentMs: 60_000 } } });
    const page = fixture.pages.get('persons');
    const desktop = { kind: 'desktop', onScreen: true, width: 344, height: 748, scale: 2 };
    await fixture.registry.invokeRemote('browser:watch', ['persons', 'phone-1', desktop], { caller: undefined });
    await input(fixture, 'persons', [{ kind: 'mouse', action: 'down', x: 5, y: 5, button: 'left', clicks: 1, modifiers: 0 }, { kind: 'mouse', action: 'up', x: 5, y: 5, button: 'left', clicks: 1, modifiers: 0 }]);
    expect(page?.params.get('Emulation.setDeviceMetricsOverride')).toMatchObject({ width: 344, height: 748, mobile: false });
    // The viewer's sidebar closes: its box grows, and the page grows with it.
    await fixture.registry.invokeRemote('browser:watch', ['persons', 'phone-1', { ...desktop, width: 524 }], { caller: undefined });
    await vi.waitFor(() => expect(page?.params.get('Emulation.setDeviceMetricsOverride')).toMatchObject({ width: 524, height: 748 }));
    // The screen goes back to its own copy: the page fills its tab on the host again.
    await fixture.registry.invokeRemote('browser:watch', ['persons', 'phone-1', null], { caller: undefined });
    await vi.waitFor(() => expect(page?.sent).toContain('Emulation.clearDeviceMetricsOverride'));
    expect(JSON.stringify(fixture.tabs.find(tab => tab.id === 'persons')?.state.customState)).not.toContain('pageSize');
  });

  it('gives the page its own size back once the screen that sized it is gone, even after Pane restarted', async () => {
    // Pane restarted with a size a screen gave the tab before: no screen controls it now.
    const sized = browserTab('persons', 'pane-a', 'claude-a');
    sized.state.customState = { currentUrl: 'http://localhost:4173/', pageSize: { width: 344, height: 720, mobile: false, scale: 2 } };
    const fixture = setup([sized], { holds });
    expect(await call(fixture, 'screenshot', {})).toMatchObject({ ok: true });
    expect(JSON.stringify(fixture.tabs.find(tab => tab.id === 'persons')?.state.customState)).not.toContain('pageSize');
    expect(fixture.pages.get('persons')?.sent).not.toContain('Emulation.setDeviceMetricsOverride');
  });

  it('moves the pointer over the page on the read channel, taking nothing over and waking no state read', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { holds });
    await call(fixture, 'snapshot', {});
    await call(fixture, 'click', { ref: 'e2' });
    const page = fixture.pages.get('mine');
    page?.sent.splice(0, Infinity);
    // SAFETY: browser:view answers a BrowserTabView.
    const before = (await fixture.registry.invokeRemote('browser:view', ['mine', 0], { caller: undefined })) as { version: number };
    expect(await fixture.registry.invokeRemote('browser:pointer', ['mine', 'phone-1', 12, 34], { caller: undefined })).toBeNull();
    expect(page?.params.get('Input.dispatchMouseEvent')).toEqual({ type: 'mouseMoved', x: 12, y: 34, button: 'none' });
    expect(JSON.stringify(fixture.tabs.find(tab => tab.id === 'mine')?.state.customState)).not.toContain('"by":"person"');
    // SAFETY: browser:view answers a BrowserTabView.
    expect(((await fixture.registry.invokeRemote('browser:view', ['mine', 0], { caller: undefined })) as { version: number }).version).toBe(before.version);
  });

  it('lets a pointer pass over the stream without taking the page from the agent', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { holds });
    await fixture.registry.invokeRemote('browser:watch', ['mine', 'phone-1', phone], { caller: undefined });
    await call(fixture, 'snapshot', {});
    await call(fixture, 'click', { ref: 'e2' });
    await input(fixture, 'mine', [{ kind: 'mouse', action: 'move', x: 5, y: 5, button: 'none', clicks: 0, modifiers: 0 }]);
    expect(JSON.stringify(fixture.tabs.find(tab => tab.id === 'mine')?.state.customState)).not.toContain('"by":"person"');
    expect(fixture.pages.get('mine')?.sent).not.toContain('Emulation.setDeviceMetricsOverride');
    expect(await call(fixture, 'click', { ref: 'e2' })).toMatchObject({ ok: true });
  });

  it('gives the screen the tab\'s state, and wakes a waiting read when it changes', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { holds });
    // SAFETY: browser:view answers a BrowserTabView.
    const first = (await fixture.registry.invokeRemote('browser:view', ['mine', 0], { caller: undefined })) as { version: number; url: string; host: string };
    expect(first).toMatchObject({ url: 'http://localhost:4173/', host: 'studio-mac' });
    const started = Date.now();
    const waiting = fixture.registry.invokeRemote('browser:view', ['mine', first.version], { caller: undefined });
    await call(fixture, 'snapshot', {});
    await call(fixture, 'click', { ref: 'e2' });
    expect(await waiting).toMatchObject({ version: expect.any(Number) });
    expect(Date.now() - started).toBeLessThan(5_000);
    // What screens decode (shared/validation/browserStreamSchemas.ts) is what the host sends.
    expect(decodeBoundary(await fixture.registry.invokeRemote('browser:view', ['mine', 0], { caller: undefined }), browserTabViewSchema)).toMatchObject({ driver: { by: 'agent' }, agentCursor: { x: 40, y: 80 } });
    expect(decodeBoundary(await fixture.registry.invokeRemote('browser:view', ['closed', 0], { caller: undefined }), browserTabViewSchema)).toMatchObject({ stopped: 'gone' });
  });

  it('marks a tab an agent typed into, so other screens keep streaming it, until its page loads a new document', async () => {
    const fixture = setup([browserTab('form', 'pane-a', 'claude-a'), browserTab('browsed', 'pane-a', 'claude-a')], { holds });
    // SAFETY: browserTab builds every tab's customState as a BrowserPanelState.
    const use = (id: string) => (fixture.tabs.find(tab => tab.id === id)?.state.customState as BrowserPanelState | undefined)?.agentUse;
    await call(fixture, 'snapshot', { tab: 'form' });
    await call(fixture, 'snapshot', { tab: 'browsed' });
    expect(use('form')).toBeUndefined();
    await call(fixture, 'click', { tab: 'browsed', ref: 'e2' });
    expect(use('browsed')).toBe('used');
    await call(fixture, 'type', { tab: 'form', ref: 'e1', text: 'ada@example.com' });
    expect(use('form')).toBe('typed');
    await call(fixture, 'click', { tab: 'form', ref: 'e2' });
    expect(use('form')).toBe('typed');
    fixture.pages.get('form')?.emit('did-navigate');
    await vi.waitFor(() => expect(use('form')).toBe('used'));
    // Typing that submits the form (Enter) loads the next document during the call itself.
    const page = fixture.pages.get('form');
    if (!page) throw new Error('The form tab has no page.');
    Object.assign(page, { insertText: async () => { page.emit('did-navigate'); } });
    await call(fixture, 'type', { tab: 'form', ref: 'e1', text: 'ada@example.com' });
    expect(use('form')).toBe('used');
    // A page that goes (the tab slept) reloads from its URL later, without what was typed.
    await call(fixture, 'type', { tab: 'browsed', ref: 'e1', text: 'ada@example.com' });
    expect(use('browsed')).toBe('typed');
    fixture.pages.get('browsed')?.emit('destroyed');
    await vi.waitFor(() => expect(use('browsed')).toBe('used'));
  });

  it('tells other screens about a sign-in the tab stopped, until its page moves on', async () => {
    const fixture = setup([browserTab('mine', 'pane-a')], { holds });
    const view = async () => decodeBoundary(await fixture.registry.invokeRemote('browser:view', ['mine', 0], { caller: undefined }), browserTabViewSchema);
    const before = await view();
    expect(before.signIn).toBeUndefined();
    const waiting = fixture.registry.invokeRemote('browser:view', ['mine', before.version], { caller: undefined });
    fixture.refuseSignIn('mine', 'Google', 'https://accounts.google.com/v3/signin/identifier');
    expect(decodeBoundary(await waiting, browserTabViewSchema).signIn).toEqual({ site: 'Google', url: 'https://accounts.google.com/v3/signin/identifier' });
    fixture.pages.get('mine')?.emit('did-navigate');
    expect((await view()).signIn).toBeUndefined();
  });

  it('ends a sign-in line when the page moves on before any screen looked at the tab', async () => {
    const fixture = setup([browserTab('mine', 'pane-a')], { holds });
    fixture.refuseSignIn('mine', 'Google', 'https://accounts.google.com/');
    fixture.pages.get('mine')?.emit('did-navigate');
    const view = decodeBoundary(await fixture.registry.invokeRemote('browser:view', ['mine', 0], { caller: undefined }), browserTabViewSchema);
    expect(view.signIn).toBeUndefined();
  });

  it('says a tab is asleep, so the screen offers to wake it', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { held: [], holds: { ...holds, idleMs: 50 } });
    await call(fixture, 'snapshot', {});
    await vi.waitFor(() => expect(fixture.pages.has('mine')).toBe(false), { timeout: 2_000 });
    expect(await frame(fixture, 'mine', 0)).toEqual({ stopped: 'asleep' });
  });
});

describe('browser tools: every call answers by a deadline', () => {
  it('fails a screenshot of a page that gives no picture (a minimized window) quickly, saying why', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { holds: { screenshotMs: 200 } });
    const page = fixture.pages.get('mine');
    const paints = page?.capturePage;
    Object.assign(page ?? {}, { capturePage: () => new Promise(() => undefined) });
    const started = Date.now();
    await expect(call(fixture, 'screenshot', {})).rejects.toMatchObject({ code: 'ERR_BROWSER_SCREENSHOT_TIMEOUT', message: expect.stringContaining('minimized or covered') });
    expect(Date.now() - started).toBeLessThan(2_000);
    // Other calls go on, and once the window is back the next screenshot isn't stuck behind the lost one.
    expect(await call(fixture, 'snapshot', {})).toMatchObject({ ok: true });
    Object.assign(page ?? {}, { capturePage: paints });
    expect(await call(fixture, 'screenshot', {})).toMatchObject({ ok: true, mimeType: 'image/png' });
  });

  it('fails any other call that stops answering, saying it may still finish', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')], { holds: { callMs: 200 } });
    Object.assign(fixture.pages.get('mine') ?? {}, { executeJavaScriptInIsolatedWorld: () => new Promise(() => undefined) });
    await expect(call(fixture, 'snapshot', {})).rejects.toMatchObject({ code: 'ERR_BROWSER_CALL_TIMEOUT' });
  });
});

describe('browser tools: a dialog open on the page', () => {
  it('refuses a screenshot at once instead of waiting on the blocked page', async () => {
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')]);
    await call(fixture, 'snapshot', {});
    fixture.pages.get('mine')?.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'alert', message: 'Saved' });
    await expect(call(fixture, 'screenshot', {})).rejects.toMatchObject({ code: 'ERR_BROWSER_DIALOG_PENDING', message: expect.stringContaining('an alert dialog') });
  });
});

describe('browser tools: Take over pressed during a call', () => {
  it('keeps the person driving after the call ends, shows it, and holds the agent\'s next call until Hand to', async () => {
    // The chip's 2 s linger, the gate's 250 ms poll and each click's settle time run on a fake clock.
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a')]);
    const page = fixture.pages.get('mine');
    await call(fixture, 'snapshot', {});
    // A slow click: the person presses Take over while it runs.
    let finish = () => {};
    const sendCommand = page?.debugger.sendCommand;
    if (!page || !sendCommand) throw new Error('no page');
    page.debugger.sendCommand = async (method, params) => {
      if (method === 'Input.dispatchMouseEvent') await new Promise<void>(resolve => { finish = resolve; });
      return sendCommand(method, params);
    };
    let clicked = false;
    const clicking = call(fixture, 'click', { x: 5, y: 5 }).finally(() => { clicked = true; });
    await vi.waitFor(() => expect(JSON.stringify(fixture.tabs.find(tab => tab.id === 'mine')?.state.customState)).toContain('"by":"agent"'));
    expect(await fixture.registry.invokeRemote('browser:driver', ['mine', 'person', 'phone-1'], { caller: undefined })).toEqual({ success: true });
    page.debugger.sendCommand = sendCommand;
    finish();
    // The click lets the page settle before it answers.
    while (!clicked) await vi.advanceTimersByTimeAsync(50);
    await clicking;
    // The chip still says the person drives, after the agent's chip would have lingered out.
    await vi.advanceTimersByTimeAsync(2_300);
    expect(JSON.stringify(fixture.tabs.find(tab => tab.id === 'mine')?.state.customState)).toContain('"by":"person"');
    let settled = false;
    const next = call(fixture, 'click', { x: 5, y: 5 }).finally(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(600);
    expect(settled).toBe(false);
    expect(JSON.stringify(fixture.tabs.find(tab => tab.id === 'mine')?.state.customState)).toContain('"agentWaiting"');
    await fixture.registry.invokeRemote('browser:driver', ['mine', 'agent', 'phone-1'], { caller: undefined });
    // The held call sees the hand-back on its next poll, then clicks and lets the page settle.
    while (!settled) await vi.advanceTimersByTimeAsync(50);
    expect(await next).toMatchObject({ ok: true });
  });
});

describe('browser tools: filling a secret', () => {
  const VALUE = 'canary-9f31-login';
  const SITE = 'https://bank.example';

  function savedLogins(overrides: Partial<BrowserLogins> = {}) {
    const used: PaneLoginUse[] = [];
    const logins: BrowserLogins = {
      sites: (project, name) => (project === 'bank' && name === 'PIN' ? { sites: [SITE] } : null),
      read: async () => ({ value: VALUE, sites: [SITE] }),
      record: async use => { used.push(use); },
      ...overrides,
    };
    return { logins, used };
  }
  const request = { ref: 'e1', project: 'bank', name: 'PIN' };

  it('fills it, and shows and records the login, site, agent, Pane and time, with the value in none of it', async () => {
    const { logins, used } = savedLogins();
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a', `${SITE}/pin`)], { logins });
    const before = Date.now();
    const result = await call(fixture, 'fill', request);
    expect(result).toMatchObject({ ok: true, tab: 'mine', note: expect.stringContaining('Filled bank/PIN.') });
    expect(used).toEqual([{ project: 'bank', name: 'PIN', site: SITE, agent: 'Claude', pane: 'pane-a', at: expect.any(String) }]);
    expect(Date.parse(used[0].at)).toBeGreaterThanOrEqual(before);
    expect(fixture.shownLogins).toEqual([{ panelId: 'mine', login: 'bank/PIN', site: SITE, agent: 'Claude' }]);
    // Another screen's copy of the tab's state, and everything the tab keeps.
    const view = decodeBoundary(await fixture.registry.invokeRemote('browser:view', ['mine', 0]), browserTabViewSchema);
    expect(view.logins).toEqual([{ login: 'bank/PIN', site: SITE, agent: 'Claude', at: expect.any(Number) }]);
    expect(JSON.stringify([result, used, fixture.shownLogins, view, fixture.tabs])).not.toContain(VALUE);
  });

  it('reads no value for another site, a malformed request or a call that names no agent tab, and passes on a name with no secret', async () => {
    let reads = 0;
    const { logins, used } = savedLogins({ read: async (_project, name) => {
      if (name === 'MISSING') throw new PaneError('SECRET_NOT_FOUND', 'x', 'y');
      reads += 1;
      return { value: VALUE, sites: [SITE] };
    } });
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a', 'https://evil.test/')], { logins });
    expect(await code(call(fixture, 'fill', request))).toBe('ERR_BROWSER_LOGIN_SITE');
    expect(await code(call(fixture, 'fill', { ...request, name: 'MISSING' }))).toBe('SECRET_NOT_FOUND');
    expect(await code(call(fixture, 'fill', { ref: 'e1', project: 'bank' }))).toBe('ERR_BROWSER_INVALID_REQUEST');
    // Sites, origins and values in the request are ignored: they come only from the saved secret.
    expect(await code(call(fixture, 'fill', { ...request, sites: ['https://evil.test'], site: 'https://evil.test', value: 'x' }))).toBe('ERR_BROWSER_LOGIN_SITE');
    expect(await code(call(fixture, 'fill', request, { paneId: 'pane-a' }))).toBe('ERR_BROWSER_NO_PANE');
    expect([reads, used]).toEqual([0, []]);
  });

  it('asks the agent to confirm a site a normal secret isn\'t saved for, then fills and records it there', async () => {
    const { logins, used } = savedLogins({ sites: () => ({ sites: [SITE], anySite: true }), read: async () => ({ value: VALUE, sites: [SITE], anySite: true }) });
    const fixture = setup([browserTab('mine', 'pane-a', 'claude-a', 'https://login.bank.example/')], { logins });
    expect(await code(call(fixture, 'fill', request))).toBe('ERR_BROWSER_CONFIRM_SITE');
    expect(used).toEqual([]);
    expect(await call(fixture, 'fill', { ...request, confirmSite: true })).toMatchObject({ ok: true });
    expect(used).toMatchObject([{ site: 'https://login.bank.example' }]);
    // A confirmation counts once.
    expect(await code(call(fixture, 'fill', { ...request, confirmSite: true }))).toBe('ERR_BROWSER_CONFIRM_SITE');
  });

  it('takes no agent\'s confirmation for a question another agent was asked in the person\'s tab', async () => {
    const { logins, used } = savedLogins({ sites: () => ({ sites: [SITE], anySite: true }), read: async () => ({ value: VALUE, sites: [SITE], anySite: true }) });
    const fixture = setup([browserTab('persons', 'pane-a', undefined, 'https://login.bank.example/')], { logins });
    expect(await code(call(fixture, 'fill', request))).toBe('ERR_BROWSER_CONFIRM_SITE');
    expect(await code(call(fixture, 'fill', { ...request, confirmSite: true }, codexInA))).toBe('ERR_BROWSER_CONFIRM_SITE');
    expect(used).toEqual([]);
    expect(await call(fixture, 'fill', { ...request, confirmSite: true }, codexInA)).toMatchObject({ ok: true });
  });

  it('is only for agents that may act on the tab, in its own Pane, while the tools are on, and never for a teammate', async () => {
    const { logins, used } = savedLogins();
    const fixture = setup([browserTab('claudes', 'pane-a', 'claude-a', SITE), browserTab('others', 'pane-b', undefined, SITE)], { logins });
    expect(await code(call(fixture, 'fill', { ...request, tab: 'claudes' }, codexInA))).toBe('ERR_BROWSER_NOT_YOURS');
    expect(await code(call(fixture, 'fill', { ...request, tab: 'others' }))).toBe('ERR_BROWSER_NO_TAB');
    expect(await code(call(fixture, 'fill', request, null))).toBe('ERR_BROWSER_NO_PANE');
    expect(await code(fixture.registry.invokeRemote('runpane:browser:fill', [request], { caller: claudeInA }))).toBe('ERR_BROWSER_LOCAL_ONLY');
    const claude = fixture.tabs.find(tab => tab.id === 'claude-a');
    if (claude) claude.metadata.teammate = 'teammate@example.com';
    expect(await code(call(fixture, 'fill', request))).toBe('SECRET_OWNER_REQUIRED');
    if (claude) delete claude.metadata.teammate;
    fixture.setTools(false);
    expect(await code(call(fixture, 'fill', request))).toBe('ERR_BROWSER_TOOLS_OFF');
    expect(used).toEqual([]);
  });

  it('passes on a lease that ended, and fills nothing when the use can\'t be recorded', async () => {
    for (const [overrides, expected] of [
      [{ read: async () => { throw new PaneError('SECRET_LEASE_ENDED', 'ended', 'lease it'); } }, 'SECRET_LEASE_ENDED'],
      [{ record: async () => { throw new PaneError('SECRET_WRITE_FAILED', 'disk full', 'free space'); } }, 'SECRET_WRITE_FAILED'],
    ] as const) {
      const fixture = setup([browserTab('mine', 'pane-a', 'claude-a', SITE)], { logins: savedLogins(overrides).logins });
      expect(await code(call(fixture, 'fill', request))).toBe(expected);
      expect(JSON.stringify([...(fixture.pages.get('mine')?.params ?? [])])).not.toContain(VALUE);
    }
  });

  it('keeps logins out of sign-in popups, and out of a page an agent\'s script in its popup can reach', async () => {
    const popup = browserTab('popup', 'pane-a', undefined, SITE);
    popup.state.customState = { currentUrl: SITE, signInPopup: true };
    const { logins, used } = savedLogins();
    const fixture = setup([browserTab('opener', 'pane-a', undefined, SITE), popup], { logins, openers: { popup: 'opener' } });
    expect(await code(call(fixture, 'fill', { ...request, tab: 'popup' }))).toBe('ERR_BROWSER_LOGIN_POPUP');
    await call(fixture, 'evaluate', { tab: 'popup', expression: '1' });
    expect(await code(call(fixture, 'fill', { ...request, tab: 'opener' }))).toBe('ERR_BROWSER_LOGIN_SCRIPTED');
    expect(used).toEqual([]);
  });

  it('runs no script in a popup of a page that holds a login', async () => {
    const fixture = setup([browserTab('opener', 'pane-a', undefined, SITE), browserTab('popup', 'pane-a', undefined, SITE)], { logins: savedLogins().logins, openers: { popup: 'opener' } });
    await call(fixture, 'fill', { ...request, tab: 'opener' });
    expect(await code(call(fixture, 'evaluate', { tab: 'popup', expression: 'opener.document.title' }))).toBe('ERR_BROWSER_LOGIN_ON_PAGE');
  });
});
