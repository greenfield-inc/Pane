import { EventEmitter } from 'events';
import { BrowserWindow, session } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../../shared/types/panels';
import { resetPaneRuntimeForTests, setPaneRuntime, type PaneRuntime, type PaneWebviewContext } from '../../core/runtime';
import { PaneCommandRegistry } from '../../daemon/commandRegistry';
import { panelManager } from '../panelManager';
import { SHARED_BROWSER_PARTITION } from '../../../../shared/constants/browserPartitions';
import { closeHostedPagesWithWindow, electronBrowserHost, isBrowserPageHost, popupTabFor, reportWindowMounts, resumeHostingPages, setBrowserTabsQuitting } from './browserHost';

type PermissionRule = Parameters<Electron.Session['setPermissionRequestHandler']>[0];
type AskedPermission = Parameters<NonNullable<PermissionRule>>[1];

interface HeldTab { panelId: string; hosted: boolean }

/** Stands in for an object of Electron's or Pane's that the host reads only a few members of. */
function partial<Contract>(fake: Partial<Contract>): Contract {
  // SAFETY: each fake has every member the host reads of the object it stands in for.
  return fake as Contract;
}

/** A window as Electron makes one: its page is gone once it is destroyed. */
class FakeWindow extends EventEmitter {
  static made: FakeWindow[] = [];
  private gone = false;
  readonly held: HeldTab[][] = [];
  readonly webContents = Object.assign(new EventEmitter(), {
    id: 100 + FakeWindow.made.length,
    isDestroyed: () => this.gone,
    isCrashed: () => false,
    getURL: () => 'about:blank',
    getType: () => 'window',
    setWindowOpenHandler: () => undefined,
    setBackgroundThrottling: () => undefined,
    send: (channel: string, payload: { tabs: HeldTab[] }) => { if (channel === 'browser-panel:held') this.held.push(payload.tabs.map(({ panelId, hosted }) => ({ panelId, hosted }))); },
  });
  constructor(readonly options: Electron.BrowserWindowConstructorOptions = {}) {
    super();
    FakeWindow.made.push(this);
  }
  loadURL = async () => undefined;
  /** Every size it was given; one it already has does nothing, as in Electron. */
  readonly sizes: Array<[number, number]> = [];
  setContentSize = (width: number, height: number) => {
    const [hasWidth, hasHeight] = this.getContentSize();
    if (hasWidth !== width || hasHeight !== height) this.sizes.push([width, height]);
  };
  getContentSize = () => this.sizes.at(-1) ?? [this.options.width ?? 0, this.options.height ?? 0];
  isDestroyed(): boolean { return this.gone; }
  destroy(): void {
    if (this.gone) return;
    this.gone = true;
    this.webContents.emit('destroyed');
    this.emit('closed');
  }
  asWindow(): BrowserWindow { return partial<BrowserWindow>(this); }
}

const tab: ToolPanel = { id: 'mine', sessionId: 'pane-a', type: 'browser', title: 'mine', state: { isActive: true, customState: { currentUrl: 'http://localhost:4173/' } }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };

/** A host beside Pane's window, whose renderer has said nothing yet. */
function hostBesideWindow() {
  const appWindow = new FakeWindow();
  FakeWindow.made = [];
  const commands = new PaneCommandRegistry();
  const deleted: string[] = [];
  commands.register('panels:delete', async (panelId: string) => { deleted.push(panelId); return { success: true }; });
  const host = electronBrowserHost(() => (appWindow.isDestroyed() ? null : appWindow.asWindow()), commands, new EventEmitter());
  return { host, appWindow, deleted };
}

describe('the pages main hosts for browser tabs (#1961)', () => {
  beforeEach(() => {
    FakeWindow.made = [];
    vi.mocked(BrowserWindow).mockImplementation(function (options?: Electron.BrowserWindowConstructorOptions) { return new FakeWindow(options).asWindow(); });
    const pages = new Map<number, PaneWebviewContext>();
    setPaneRuntime(partial<PaneRuntime>({ getWebviewContextMap: () => pages }));
    vi.spyOn(panelManager, 'getPanel').mockImplementation(id => (id === tab.id ? tab : undefined));
    vi.spyOn(panelManager, 'onPanelDeleted').mockReturnValue(() => undefined);
    resumeHostingPages();
  });

  afterEach(() => {
    for (const window of FakeWindow.made) window.destroy();
    vi.mocked(BrowserWindow).mockReset();
    vi.restoreAllMocks();
    resetPaneRuntimeForTests();
    resumeHostingPages();
  });

  it('hosts a page in a window that is never shown, and paints so a capture gets a picture', () => {
    const { host } = hostBesideWindow();
    const page = host.mount(tab);
    expect(page).toBeDefined();
    expect(FakeWindow.made).toHaveLength(1);
    expect(FakeWindow.made[0].options).toMatchObject({ show: false, paintWhenInitiallyHidden: true });
    expect(host.page('mine')).toBe(page);
    expect(host.hosts('mine')).toBe(true);
    expect(isBrowserPageHost(FakeWindow.made[0].asWindow())).toBe(true);
  });

  it('gives a hidden page the browser tabs\' permission rules, though no tab was open in the window yet', () => {
    let rule: PermissionRule = null;
    vi.mocked(session.fromPartition).mockReturnValue(partial<Electron.Session>({ setPermissionRequestHandler: given => { rule = given; }, setPermissionCheckHandler: () => undefined }));
    const { host } = hostBesideWindow();
    const page = host.mount(tab);
    expect(session.fromPartition).toHaveBeenCalledWith(SHARED_BROWSER_PARTITION);
    const granted = (permission: AskedPermission) => {
      const answer = vi.fn();
      if (page) rule?.(page, permission, answer, { isMainFrame: true, requestingUrl: 'http://localhost:4173/' });
      return answer.mock.calls;
    };
    for (const permission of ['media', 'geolocation', 'clipboard-read', 'notifications', 'openExternal'] as const) expect(granted(permission)).toEqual([[false]]);
    expect(granted('fullscreen')).toEqual([[true]]);
  });

  it('asks the person in the tab when a page drawn as a picture wants to open an app', async () => {
    let rule: PermissionRule = null;
    vi.mocked(session.fromPartition).mockReturnValue(partial<Electron.Session>({ setPermissionRequestHandler: given => { rule = given; }, setPermissionCheckHandler: () => undefined }));
    const { host, appWindow } = hostBesideWindow();
    const notices = vi.fn();
    Object.assign(appWindow.webContents, { send: notices });
    let openHandler: Parameters<Electron.WebContents['setWindowOpenHandler']>[0] | undefined;
    vi.mocked(BrowserWindow).mockImplementation(function (options?: Electron.BrowserWindowConstructorOptions) {
      const made = new FakeWindow(options);
      Object.assign(made.webContents, { setWindowOpenHandler: (given: typeof openHandler) => { openHandler = given; } });
      return made.asWindow();
    });
    const page = host.mount(tab);
    if (page) rule?.(page, 'openExternal', vi.fn(), partial<Electron.OpenExternalPermissionRequest>({ externalURL: 'zoommtg://zoom.us/join' }));
    openHandler?.(partial<Electron.HandlerDetails>({ url: 'slack://open', disposition: 'foreground-tab' }));
    const asked = notices.mock.calls.filter(([channel]) => channel === 'browser-panel:notice').map(([, payload]) => payload);
    expect(asked).toMatchObject([{ panelId: 'mine', notice: { kind: 'app', scheme: 'zoommtg' } }, { panelId: 'mine', notice: { kind: 'app', scheme: 'slack' } }]);
  });

  it.each(['win32', 'linux'] as const)("closes the pages it hosts when Pane's window closes on %s, so Pane quits and can open again", (platform) => {
    const { host, appWindow } = hostBesideWindow();
    host.mount(tab);
    const hidden = FakeWindow.made[0];
    appWindow.destroy();
    closeHostedPagesWithWindow(platform);
    // No hidden window is left to keep the app running without its window.
    expect(hidden.isDestroyed()).toBe(true);
    expect(isBrowserPageHost(hidden.asWindow())).toBe(false);
    // The sweep that follows hosts nothing new while Pane quits.
    host.setHeld(['mine'], []);
    expect(host.mount(tab)).toBeUndefined();
    expect(FakeWindow.made).toHaveLength(1);
  });

  it("keeps the pages it hosts when Pane's window closes on macOS, where Pane keeps running", () => {
    const { host, appWindow } = hostBesideWindow();
    const page = host.mount(tab);
    appWindow.destroy();
    closeHostedPagesWithWindow('darwin');
    expect(FakeWindow.made[0].isDestroyed()).toBe(false);
    expect(host.page('mine')).toBe(page);
  });

  it('hosts pages again once Pane has a window again', () => {
    const { host } = hostBesideWindow();
    closeHostedPagesWithWindow('linux');
    expect(host.mount(tab)).toBeUndefined();
    resumeHostingPages();
    expect(host.mount(tab)).toBeDefined();
  });

  it('resizes the window again when asked for the size it has, as its page may have missed it', () => {
    const { host } = hostBesideWindow();
    host.mount(tab);
    const size = { width: 394, height: 799, mobile: false };
    host.sizeHidden('mine', size);
    expect(FakeWindow.made[0].sizes).toEqual([[394, 799]]);
    host.sizeHidden('mine', size);
    expect(FakeWindow.made[0].sizes).toEqual([[394, 799], [394, 800], [394, 799]]);
    host.sizeHidden('mine', undefined);
    expect(FakeWindow.made[0].sizes.at(-1)).toEqual([1280, 800]);
  });

  it('replaces a hosted page whose process died on the next call', () => {
    const { host, appWindow } = hostBesideWindow();
    host.setHeld(['mine'], []);
    const first = host.mount(tab);
    FakeWindow.made[0].webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(FakeWindow.made[0].isDestroyed()).toBe(true);
    expect(host.page('mine')).toBeUndefined();
    expect(host.hosts('mine')).toBe(false);
    // The window hears the tab has no hosted page, so it may mount the tab's own view.
    expect(appWindow.held.at(-1)).toEqual([{ panelId: 'mine', hosted: false }]);
    const second = host.mount(tab);
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(host.page('mine')).toBe(second);
  });

  it('knows a window that has not said yet from one that shows another computer', () => {
    const { host, appWindow } = hostBesideWindow();
    const renderer = appWindow.asWindow().webContents;
    // Starting or reloading: the renderer has said nothing.
    expect(host.windowMountsTabs()).toBeUndefined();
    // The window shows another computer.
    reportWindowMounts(renderer, false);
    expect(host.windowMountsTabs()).toBe(false);
    // The person switches back to this computer.
    reportWindowMounts(renderer, true);
    expect(host.windowMountsTabs()).toBe(true);
    // The window reloads: it has said nothing again.
    appWindow.webContents.emit('did-start-navigation', {}, 'app://index.html', false, true);
    expect(host.windowMountsTabs()).toBeUndefined();
    // A page in a tab, or any other window, is never believed.
    reportWindowMounts(new FakeWindow().asWindow().webContents, true);
    expect(host.windowMountsTabs()).toBeUndefined();
    appWindow.destroy();
    expect(host.windowMountsTabs()).toBe(false);
  });

  it('opens a new tab as a tab of this computer, saving where its page went while the tab was being made', async () => {
    const { deleted } = hostBesideWindow();
    // Another computer's tab, shown in this window: its page never goes there.
    expect(popupTabFor({ panelId: 'elsewhere' }, true)).toBeUndefined();
    // A sign-in popup the person can see stays a window.
    expect(popupTabFor({ panelId: 'mine' }, false)).toBeUndefined();
    const made: ToolPanel = { ...tab, id: 'new', state: { isActive: true, customState: { currentUrl: 'about:blank', signInPopup: true } } };
    vi.spyOn(panelManager, 'createPanel').mockResolvedValue(made);
    vi.mocked(panelManager.getPanel).mockImplementation(id => (id === 'new' ? made : tab));
    const update = vi.spyOn(panelManager, 'updatePanel').mockResolvedValue(undefined);
    const openTab = () => popupTabFor({ panelId: 'mine' }, true)?.({ url: 'about:blank', options: {}, opener: { panelId: 'mine', sessionId: 'pane-a' }, openerUrl: 'https://example.com/', asTab: true });
    expect(openTab()).toBe(FakeWindow.made[0].webContents);
    expect(FakeWindow.made[0].options.show).toBe(false);
    FakeWindow.made[0].webContents.getURL = () => 'https://pay.example/';
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith('new', { state: { isActive: true, customState: { currentUrl: 'https://pay.example/', signInPopup: true } } }));
    // Quitting closes its window and keeps the tab; a page that closes itself takes its tab along.
    setBrowserTabsQuitting(true);
    FakeWindow.made[0].destroy();
    setBrowserTabsQuitting(false);
    expect(deleted).toEqual([]);
    openTab();
    await vi.waitFor(() => expect(isBrowserPageHost(FakeWindow.made[1].asWindow())).toBe(true));
    FakeWindow.made[1].destroy();
    await vi.waitFor(() => expect(deleted).toEqual(['new']));
  });

  it('tells a window that switches back to this computer which tabs main hosts, so it draws them as streams', () => {
    const { host, appWindow } = hostBesideWindow();
    const renderer = appWindow.asWindow().webContents;
    reportWindowMounts(renderer, false);
    host.setHeld(['mine'], []);
    host.mount(tab);
    reportWindowMounts(renderer, true);
    expect(appWindow.held.at(-1)).toEqual([{ panelId: 'mine', hosted: true }]);
    // The agent is done and the window can mount the tab: its own view comes back.
    host.release('mine');
    expect(FakeWindow.made[0].isDestroyed()).toBe(true);
    expect(appWindow.held.at(-1)).toEqual([{ panelId: 'mine', hosted: false }]);
  });
});
